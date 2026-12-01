package llm

import (
	"context"
	"encoding/json"
	"errors"
	"maps"
	"net/http"
	"strings"

	"github.com/anthropics/anthropic-sdk-go"
	"github.com/anthropics/anthropic-sdk-go/option"
)

type anthropicProvider struct{ service anthropic.MessageService }

func (provider *anthropicProvider) Generate(ctx context.Context, request ProviderRequest, emit func(string) error) (ProviderResponse, error) {
	var raw *http.Response
	stream := provider.service.NewStreaming(ctx, anthropicParams(request), option.WithResponseInto(&raw))
	defer stream.Close()

	var message anthropic.Message
	var reported, stopped bool
	var localErr error
	arguments := map[int64]*strings.Builder{}
	for stream.Next() {
		event := stream.Current()
		if message.Accumulate(event) != nil {
			localErr = &IncompleteOutputError{Model: request.Model, Reason: "invalid_stream"}
			break
		}
		var text string
		switch event.Type {
		case "message_start":
			reported = event.Message.Usage.JSON.InputTokens.Valid() || event.Message.Usage.JSON.OutputTokens.Valid()
		case "message_delta":
			reported = reported || event.Usage.JSON.InputTokens.Valid() || event.Usage.JSON.OutputTokens.Valid()
		case "content_block_start":
			text = event.ContentBlock.Text
		case "content_block_delta":
			switch event.Delta.Type {
			case "text_delta":
				text = event.Delta.Text
			case "input_json_delta":
				// SDK 收到截断的参数后可能换成空对象，助手需要原片段来识别未完成的调用。
				partial := arguments[event.Index]
				if partial == nil {
					partial = &strings.Builder{}
					arguments[event.Index] = partial
				}
				partial.WriteString(event.Delta.PartialJSON)
			}
		case "message_stop":
			stopped = true
		}
		if text != "" && emit != nil {
			if localErr = emit(text); localErr != nil {
				break
			}
		}
		if stopped {
			break
		}
	}

	result := anthropicResponse(message, request, reported, arguments)
	if localErr != nil {
		return result, localErr
	}
	if err := anthropicStreamError(ctx, request.Model.Provider, raw, stream.Err()); err != nil {
		return result, err
	}
	if !stopped {
		return result, &IncompleteOutputError{Model: request.Model, Reason: "missing_stop"}
	}
	switch result.StopReason {
	case "end_turn", "tool_use", "stop_sequence":
		return result, nil
	case "max_tokens", "model_context_window_exceeded", "refusal", "pause_turn":
		return result, &IncompleteOutputError{Model: request.Model, Reason: result.StopReason}
	default:
		return result, &IncompleteOutputError{Model: request.Model, Reason: "unknown_stop"}
	}
}

func anthropicResponse(message anthropic.Message, request ProviderRequest, reported bool, arguments map[int64]*strings.Builder) ProviderResponse {
	result := ProviderResponse{
		Message: Message{Role: RoleAssistant}, ReportedModel: string(message.Model), StopReason: string(message.StopReason),
		Usage: TokenUsage{
			Reported:        reported,
			InputTokens:     message.Usage.InputTokens + message.Usage.CacheReadInputTokens + message.Usage.CacheCreationInputTokens,
			OutputTokens:    message.Usage.OutputTokens,
			CacheReadTokens: message.Usage.CacheReadInputTokens, CacheWriteTokens: message.Usage.CacheCreationInputTokens,
		},
	}
	names := toolNames(request.Tools)
	for index, block := range message.Content {
		var part Part
		switch block.Type {
		case "text":
			part.Text = block.Text
		case "thinking":
			part.Thinking = &Thinking{Model: request.Model, Text: block.Thinking, Signature: block.Signature}
		case "redacted_thinking":
			part.Thinking = &Thinking{Model: request.Model, RedactedData: block.Data}
		case "tool_use":
			args := string(block.Input)
			if partial := arguments[int64(index)]; partial != nil {
				args = partial.String()
			}
			part.ToolCall = &ToolCall{ID: block.ID, Name: localToolName(names, block.Name), Arguments: args}
		default:
			continue
		}
		result.Message.Parts = append(result.Message.Parts, part)
	}
	return result
}

func anthropicParams(request ProviderRequest) anthropic.MessageNewParams {
	const defaultMaxTokens = 4096
	params := anthropic.MessageNewParams{Model: anthropic.Model(request.Model.Model), MaxTokens: request.MaxTokens}
	if params.MaxTokens == 0 {
		params.MaxTokens = defaultMaxTokens
	}
	cache := anthropic.NewCacheControlEphemeralParam()
	for _, text := range []string{request.SystemPrompt, request.AboutYou} {
		if text != "" {
			params.System = append(params.System, anthropic.TextBlockParam{Text: text, CacheControl: cache})
		}
	}
	for _, tool := range request.Tools {
		name := wireToolName(tool.Name)
		schema := maps.Clone(tool.InputSchema)
		delete(schema, "type")
		params.Tools = append(params.Tools, anthropic.ToolUnionParam{OfTool: &anthropic.ToolParam{
			Name: name, Description: anthropic.String(toolDescription(tool, name)),
			InputSchema: anthropic.ToolInputSchemaParam{ExtraFields: schema},
		}})
	}
	if len(params.Tools) > 0 {
		params.Tools[len(params.Tools)-1].OfTool.CacheControl = cache
	}
	for _, turn := range request.Messages {
		content := anthropicBlocks(turn)
		if len(content) > 0 {
			params.Messages = append(params.Messages, anthropic.MessageParam{
				Role: anthropic.MessageParamRole(turn.Role), Content: content,
			})
		}
	}
	if len(params.Messages) > 0 {
		blocks := params.Messages[len(params.Messages)-1].Content
		for index := len(blocks) - 1; index >= 0; index-- {
			block := blocks[index]
			switch {
			case block.OfText != nil:
				block.OfText.CacheControl = cache
			case block.OfToolResult != nil:
				block.OfToolResult.CacheControl = cache
			case block.OfToolUse != nil:
				block.OfToolUse.CacheControl = cache
			default:
				// API 不允许把缓存标记放在思考块上。
				continue
			}
			break
		}
	}
	return params
}

func anthropicBlocks(turn Message) []anthropic.ContentBlockParamUnion {
	var content []anthropic.ContentBlockParamUnion
	// 同一条用户消息有工具结果和插话时，API 要求结果块排在文字之前。
	for _, part := range turn.Parts {
		if result := part.ToolResult; result != nil {
			content = append(content, anthropic.NewToolResultBlock(result.CallID, result.Text, result.IsError))
		}
	}
	for _, part := range turn.Parts {
		switch {
		case part.Text != "":
			content = append(content, anthropic.NewTextBlock(part.Text))
		case part.Thinking != nil:
			thought := part.Thinking
			if thought.RedactedData != "" {
				content = append(content, anthropic.NewRedactedThinkingBlock(thought.RedactedData))
			} else if thought.Signature != "" {
				content = append(content, anthropic.NewThinkingBlock(thought.Signature, thought.Text))
			}
		case part.ToolCall != nil:
			call := part.ToolCall
			args := strings.TrimSpace(call.Arguments)
			if !strings.HasPrefix(args, "{") || !json.Valid([]byte(args)) {
				// 截断的调用仍保留编号，让助手补的「已中断」结果能发回服务商。
				args = "{}"
			}
			content = append(content, anthropic.NewToolUseBlock(call.ID, json.RawMessage(args), wireToolName(call.Name)))
		}
	}
	return content
}

func anthropicStreamError(ctx context.Context, provider string, response *http.Response, err error) error {
	if ctx.Err() != nil {
		return ctx.Err()
	}
	var apiErr *anthropic.Error
	if errors.As(err, &apiErr) {
		var data struct {
			Error struct {
				Message string `json:"message"`
			} `json:"error"`
		}
		_ = json.Unmarshal([]byte(apiErr.RawJSON()), &data)
		return providerError(provider, apiErr.StatusCode, string(apiErr.Type()), data.Error.Message, apiErr.Response)
	}
	if response != nil && response.StatusCode >= 300 {
		return providerError(provider, response.StatusCode, "", "", response)
	}
	if err != nil {
		result := providerError(provider, 0, "", "", response)
		if result.Kind == ErrorTransport {
			result.Cause = transportCause(err)
		}
		return result
	}
	return nil
}
