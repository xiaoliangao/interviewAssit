package llmcall

import (
	"context"
	"encoding/json"
	"errors"
	"regexp"
	"slices"

	"cv/internal/llm"
	"cv/internal/llm/redact"
)

func (s *Service) redactOptions(ctx context.Context) (redact.Options, error) {
	var names []string
	err := s.readSetting(ctx, "models.redact_names", &names)
	// 这一批的字符串数组暂不区分公司和学校。
	return redact.Options{Organizations: names, Schools: names}, err
}

func maskRequest(ctx context.Context, session *redact.Session, call *llm.CallRequest) error {
	var err error
	call.SystemPrompt, err = session.Mask(ctx, call.SystemPrompt)
	if err != nil {
		return err
	}
	call.AboutYou, err = session.Mask(ctx, call.AboutYou)
	if err != nil {
		return err
	}
	call.Messages = slices.Clone(call.Messages)
	for i := range call.Messages {
		msg := &call.Messages[i]
		if msg.Event != nil {
			event := *msg.Event
			event.Text, err = session.Mask(ctx, event.Text)
			if err != nil {
				return err
			}
			msg.Event = &event
		}
		msg.Parts = slices.Clone(msg.Parts)
		for j := range msg.Parts {
			part := &msg.Parts[j]
			part.Text, err = session.Mask(ctx, part.Text)
			if err != nil {
				return err
			}
			if part.ToolResult != nil {
				tool := *part.ToolResult
				tool.Text, err = session.Mask(ctx, tool.Text)
				if err != nil {
					return err
				}
				part.ToolResult = &tool
			}
			// 签名的思考块必须原样回放，改写会使服务商拒绝历史。
		}
	}
	return nil
}

var jsonString = regexp.MustCompile(`"(?:[^"\\]|\\.)*"`)

func restoreJSON(session *redact.Session, raw json.RawMessage) (json.RawMessage, error) {
	var restoreErr error
	// 先解开 JSON 字符串转义，再恢复、重新编码，数字和其余字段原样保留。
	restored := jsonString.ReplaceAllFunc(raw, func(token []byte) []byte {
		var value string
		if err := json.Unmarshal(token, &value); err != nil {
			restoreErr = errors.Join(restoreErr, err)
			return token
		}
		out, err := session.Restore(value)
		if err != nil {
			restoreErr = errors.Join(restoreErr, err)
		}
		if out == value {
			return token
		}
		encoded, _ := json.Marshal(out)
		return encoded
	})
	return restored, restoreErr
}
