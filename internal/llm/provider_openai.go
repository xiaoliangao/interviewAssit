package llm

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"slices"
	"strings"

	"github.com/openai/openai-go/v3"
	"github.com/openai/openai-go/v3/option"
	"github.com/openai/openai-go/v3/packages/ssestream"
	"github.com/openai/openai-go/v3/shared"
)

type openAIProvider struct{ service openai.ChatCompletionService }

func (provider *openAIProvider) Generate(ctx context.Context, request ProviderRequest, emit func(string) error) (ProviderResponse, error) {
	var raw *http.Response
	stream := provider.service.NewStreaming(ctx, openAIParams(request), option.WithResponseInto(&raw))
	defer stream.Close()

	result := ProviderResponse{Message: Message{Role: RoleAssistant}}
	var text, thinking strings.Builder
	calls := map[int64]*ToolCall{}
	var emitErr error
	for stream.Next() {
		chunk := stream.Current()
		if chunk.Model != "" {
			result.ReportedModel = chunk.Model
		}
		if chunk.JSON.Usage.Valid() {
			result.Usage = openAIUsage(chunk.Usage)
		}
		for _, choice := range chunk.Choices {
			if choice.Index != 0 {
				continue
			}
			delta := choice.Delta
			var extra struct {
				ReasoningContent string `json:"reasoning_content"`
			}
			_ = json.Unmarshal([]byte(delta.RawJSON()), &extra)
			thinking.WriteString(extra.ReasoningContent)
			for _, tool := range delta.ToolCalls {
				call := calls[tool.Index]
				if call == nil {
					call = &ToolCall{}
					calls[tool.Index] = call
				}
				if tool.ID != "" {
					call.ID = tool.ID
				}
				call.Name += tool.Function.Name
				call.Arguments += tool.Function.Arguments
			}
			if choice.FinishReason != "" {
				result.StopReason = choice.FinishReason
			}
			text.WriteString(delta.Content)
			if delta.Content != "" && emit != nil {
				if emitErr = emit(delta.Content); emitErr != nil {
					break
				}
			}
		}
		if emitErr != nil {
			break
		}
	}
	if thinking.Len() > 0 {
		result.Message.Parts = append(result.Message.Parts, Part{Thinking: &Thinking{Model: request.Model, Text: thinking.String()}})
	}
	if text.Len() > 0 {
		result.Message.Parts = append(result.Message.Parts, Part{Text: text.String()})
	}
	names := toolNames(request.Tools)
	indices := make([]int64, 0, len(calls))
	for index := range calls {
		indices = append(indices, index)
	}
	slices.Sort(indices)
	for _, index := range indices {
		call := calls[index]
		if call.ID != "" {
			call.Name = localToolName(names, call.Name)
			result.Message.Parts = append(result.Message.Parts, Part{ToolCall: call})
		}
	}

	if emitErr != nil {
		return result, emitErr
	}
	if err := openAIStreamError(ctx, request.Model.Provider, raw, stream.Err()); err != nil {
		return result, err
	}
	switch result.StopReason {
	case "stop", "tool_calls":
		return result, nil
	case "length", "content_filter":
		return result, &IncompleteOutputError{Model: request.Model, Reason: result.StopReason}
	default:
		return result, &IncompleteOutputError{Model: request.Model, Reason: "missing_or_unknown_stop"}
	}
}

func openAIParams(request ProviderRequest) openai.ChatCompletionNewParams {
	params := openai.ChatCompletionNewParams{
		Model:         request.Model.Model,
		StreamOptions: openai.ChatCompletionStreamOptionsParam{IncludeUsage: openai.Bool(true)},
	}
	if request.MaxTokens > 0 {
		params.MaxTokens = openai.Int(request.MaxTokens)
	}
	if system := strings.TrimSpace(request.SystemPrompt + "\n\n" + request.AboutYou); system != "" {
		params.Messages = append(params.Messages, openai.SystemMessage(system))
	}
	for _, turn := range request.Messages {
		if turn.Role == RoleAssistant {
			params.Messages = append(params.Messages, openAIAssistant(turn))
			continue
		}
		var text []string
		for _, part := range turn.Parts {
			if result := part.ToolResult; result != nil {
				content := result.Text
				if result.IsError {
					content = "[工具出错] " + content
				}
				// 兼容接口要求每个工具调用编号有一条独立的 tool 消息。
				params.Messages = append(params.Messages, openai.ToolMessage(content, result.CallID))
			}
			if part.Text != "" {
				text = append(text, part.Text)
			}
		}
		if len(text) > 0 {
			params.Messages = append(params.Messages, openai.UserMessage(strings.Join(text, "\n\n")))
		}
	}
	for _, tool := range request.Tools {
		name := wireToolName(tool.Name)
		parameters := tool.InputSchema
		if parameters == nil {
			parameters = map[string]any{"type": "object"}
		}
		params.Tools = append(params.Tools, openai.ChatCompletionFunctionTool(shared.FunctionDefinitionParam{
			Name: name, Description: openai.String(toolDescription(tool, name)), Parameters: parameters,
		}))
	}
	return params
}

func openAIAssistant(turn Message) openai.ChatCompletionMessageParamUnion {
	var assistant openai.ChatCompletionAssistantMessageParam
	var text, thoughts []string
	for _, part := range turn.Parts {
		if part.Text != "" {
			text = append(text, part.Text)
		}
		if thought := part.Thinking; thought != nil && thought.Text != "" {
			thoughts = append(thoughts, thought.Text)
		}
		if call := part.ToolCall; call != nil {
			assistant.ToolCalls = append(assistant.ToolCalls, openai.ChatCompletionMessageToolCallUnionParam{
				OfFunction: &openai.ChatCompletionMessageFunctionToolCallParam{
					ID: call.ID,
					Function: openai.ChatCompletionMessageFunctionToolCallFunctionParam{
						Name: wireToolName(call.Name), Arguments: call.Arguments,
					},
				},
			})
		}
	}
	if len(text) > 0 || len(assistant.ToolCalls) == 0 {
		assistant.Content.OfString = openai.String(strings.Join(text, "\n\n"))
	}
	if len(thoughts) > 0 {
		assistant.SetExtraFields(map[string]any{"reasoning_content": strings.Join(thoughts, "\n\n")})
	}
	return openai.ChatCompletionMessageParamUnion{OfAssistant: &assistant}
}

func openAIUsage(usage openai.CompletionUsage) TokenUsage {
	result := TokenUsage{
		Reported:    usage.JSON.PromptTokens.Valid() || usage.JSON.CompletionTokens.Valid(),
		InputTokens: usage.PromptTokens, OutputTokens: usage.CompletionTokens,
		CacheReadTokens:  usage.PromptTokensDetails.CachedTokens,
		CacheWriteTokens: usage.PromptTokensDetails.CacheWriteTokens,
	}
	var extra struct {
		CacheHit      *int64 `json:"prompt_cache_hit_tokens"`
		CacheMiss     *int64 `json:"prompt_cache_miss_tokens"`
		CacheRead     *int64 `json:"cache_read_input_tokens"`
		CacheWrite    *int64 `json:"prompt_cache_write_tokens"`
		CacheCreation *int64 `json:"cache_creation_input_tokens"`
	}
	_ = json.Unmarshal([]byte(usage.RawJSON()), &extra)
	if !usage.PromptTokensDetails.JSON.CachedTokens.Valid() {
		if extra.CacheHit != nil {
			result.CacheReadTokens = *extra.CacheHit
		} else if extra.CacheRead != nil {
			result.CacheReadTokens = *extra.CacheRead
		}
	}
	if !usage.PromptTokensDetails.JSON.CacheWriteTokens.Valid() {
		if extra.CacheWrite != nil {
			result.CacheWriteTokens = *extra.CacheWrite
		} else if extra.CacheCreation != nil {
			result.CacheWriteTokens = *extra.CacheCreation
		}
	}
	if !usage.JSON.PromptTokens.Valid() && extra.CacheMiss != nil {
		result.InputTokens = *extra.CacheMiss + result.CacheReadTokens + result.CacheWriteTokens
		result.Reported = true
	}
	return result
}

func openAIStreamError(ctx context.Context, provider string, response *http.Response, err error) error {
	if ctx.Err() != nil {
		return ctx.Err()
	}
	var apiErr *openai.Error
	if errors.As(err, &apiErr) {
		code := apiErr.Code
		if code == "" {
			code = apiErr.Type
		}
		return providerError(provider, apiErr.StatusCode, code, apiErr.Message, apiErr.Response)
	}
	var streamErr *ssestream.StreamError
	if errors.As(err, &streamErr) {
		var data struct {
			Error struct {
				Code    string `json:"code"`
				Type    string `json:"type"`
				Message string `json:"message"`
			} `json:"error"`
		}
		_ = json.Unmarshal(streamErr.Event.Data, &data)
		code := data.Error.Code
		if code == "" {
			code = data.Error.Type
		}
		return providerError(provider, 0, code, data.Error.Message, response)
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
