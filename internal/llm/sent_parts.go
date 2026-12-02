package llm

import (
	"encoding/json"

	"cv/internal/llm/sentlog"
)

// SentParts 使用适配器最终的消息，包含结构化重试提示、工具结果和该型号实际回放的历史。
func SentParts(kind ProviderKind, request ProviderRequest) ([]sentlog.Part, error) {
	parts := []sentlog.Part{}
	add := func(role, text string) { parts = append(parts, sentlog.Part{Role: role, Text: text}) }
	if kind == ProviderAnthropic {
		params := anthropicParams(request)
		for _, block := range params.System {
			add("system", block.Text)
		}
		for _, msg := range params.Messages {
			role := string(msg.Role)
			for _, block := range msg.Content {
				switch {
				case block.OfText != nil:
					add(role, block.OfText.Text)
				case block.OfThinking != nil:
					add(role, block.OfThinking.Thinking)
				case block.OfToolUse != nil:
					call := block.OfToolUse
					args, err := json.Marshal(call.Input)
					if err != nil {
						return nil, err
					}
					add(role, call.Name+" "+string(args))
				case block.OfToolResult != nil:
					for _, content := range block.OfToolResult.Content {
						if content.OfText != nil {
							add(role, content.OfText.Text)
						}
					}
				}
			}
		}
		return parts, nil
	}
	// 由 SDK 展开 role 默认值和 reasoning_content 扩展字段。
	data, err := json.Marshal(openAIParams(request).Messages)
	if err != nil {
		return nil, err
	}
	var messages []struct {
		Role      string  `json:"role"`
		Content   *string `json:"content"`
		Reasoning string  `json:"reasoning_content"`
		Calls     []struct {
			Function struct {
				Name      string
				Arguments string
			}
		} `json:"tool_calls"`
	}
	if err := json.Unmarshal(data, &messages); err != nil {
		return nil, err
	}
	for _, m := range messages {
		if m.Reasoning != "" {
			add(m.Role, m.Reasoning)
		}
		if m.Content != nil {
			add(m.Role, *m.Content)
		}
		for _, call := range m.Calls {
			add(m.Role, call.Function.Name+" "+call.Function.Arguments)
		}
	}
	return parts, nil
}
