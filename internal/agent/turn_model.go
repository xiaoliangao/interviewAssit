package agent

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"

	"cv/internal/agent/compact"
	"cv/internal/core/llmcall"
	"cv/internal/llm"
	"cv/internal/store/sqlitegen"
	"cv/internal/tasks"
)

func (t *turn) request(ctx context.Context) error {
	h, err := t.a.history(ctx, t.p.ConversationID)
	if err != nil {
		return err
	}
	retry := t.p.Phase == phaseRetry
	needsCompact := retry
	if !retry {
		needsCompact, err = t.a.overLimit(ctx, h)
		if err != nil {
			return err
		}
	}
	if needsCompact {
		compaction, err := t.compactHistory(ctx, h, "")
		if err != nil {
			return t.stop(ctx, modelStopNotice(err, "助手无法整理当前上下文，当前一轮已停止。"), statusStopped)
		}
		if hasSummary(compaction.summary) {
			if err := t.change(ctx, func(m *mutation) error {
				if err := t.insertCompaction(m, compaction); err != nil {
					return err
				}
				t.p.Retried = retry
				t.p.Phase = phaseReady
				if err := m.checkpoint(t.task.ID, t.p); err != nil {
					return err
				}
				return m.update(statusActive, false)
			}); err != nil {
				return err
			}
		}
	}
	if err := t.change(ctx, func(m *mutation) error {
		rows, err := m.q.AgentItems(ctx, m.c.ID)
		if err != nil {
			return err
		}
		h = inspectHistory(rows, m.c.LeafID.Int64)
		t.p.RequestID = rand.Text()
		t.p.Phase = phaseCalling
		t.p.Retried = t.p.Retried || retry
		return m.checkpoint(t.task.ID, t.p)
	}); err != nil {
		return err
	}
	h, err = t.editDeletedMemories(ctx, h)
	if err != nil {
		return err
	}
	aboutYou, memoriesUsed, err := t.renderMemories(ctx, h)
	if err != nil {
		return err
	}
	var upTo int64
	if len(h.kept) > 0 {
		upTo = h.kept[len(h.kept)-1].ID
	}
	version, instructions := PromptVersion, systemPrompt
	if t.a.deps.Memory == nil {
		version, instructions = promptWithoutMemory, systemPromptLegacy
	}
	var firstSentence = true
	request := llmcall.Request{
		Scope: scope(t.p.ConversationID),
		Call: llm.CallRequest{
			Task: llm.TaskAssistant, PromptVersion: version, SystemPrompt: instructions, AboutYou: aboutYou,
			Messages: h.messages, Tools: t.a.definitions(), PreviousModel: h.model,
			ConversationID: &t.p.ConversationID, TaskID: &t.task.ID, TraceID: t.task.TraceID,
			OnSentence: func(sentence llm.Sentence) error {
				if err := t.sentence(ctx, sentence); err != nil {
					return err
				}
				if firstSentence {
					firstSentence = false
					return t.fault("agent.mid_stream")
				}
				return nil
			},
		},
	}
	result, callErr := t.a.deps.Caller.Call(ctx, request)
	var lost *tasks.LeaseInterrupted
	if errors.As(callErr, &lost) || ctx.Err() != nil || errors.Is(callErr, errReplacedTurn) {
		return callErr
	}
	return t.saveResponse(ctx, result, callErr, upTo, memoriesUsed)
}

const toolsNotice = "本轮已达到 20 次工具调用上限。请确认是否继续。"

func (t *turn) sentence(ctx context.Context, sentence llm.Sentence) error {
	masked, err := t.session.Mask(ctx, sentence.Text)
	if err != nil {
		return err
	}
	var itemID int64
	err = t.change(ctx, func(m *mutation) error {
		row, err := m.insert("assistant", textMessage(llm.RoleAssistant, masked),
			itemMeta{Stream: true, RequestID: t.p.RequestID, Attempt: sentence.Attempt}, modelString(sentence.Model), "", "")
		if err != nil {
			return err
		}
		itemID = row.ID
		return m.update(statusActive, false)
	})
	if err == nil && t.a.deps.Publish != nil {
		t.a.deps.Publish(EventSentence, SentenceEvent{
			ConversationID: t.p.ConversationID, ItemID: itemID, RequestID: t.p.RequestID, Attempt: sentence.Attempt,
			Model: sentence.Model, Text: sentence.Text,
		})
	}
	return err
}

func modelString(model llm.ModelRef) string {
	if model == (llm.ModelRef{}) {
		return ""
	}
	raw, _ := json.Marshal(model)
	return string(raw)
}

func (t *turn) fault(point string) error {
	if t.a.deps.Fault != nil {
		if err := t.a.deps.Fault(point, t.task); err != nil {
			return &tasks.LeaseInterrupted{Cause: err}
		}
	}
	return nil
}

func (t *turn) recoverStream(ctx context.Context) error {
	return t.change(ctx, func(m *mutation) error {
		if _, err := m.insert("event", notice("上一次助手请求已中断，正在恢复。"),
			itemMeta{RequestID: t.p.RequestID, Partial: true}, "", "", ""); err != nil {
			return err
		}
		t.p.Phase = phaseReady
		if err := m.update(statusActive, false); err != nil {
			return err
		}
		return m.checkpoint(t.task.ID, t.p)
	})
}

func (t *turn) saveResponse(ctx context.Context, result llmcall.Result, callErr error, upTo int64, memoriesUsed []int64) error {
	if callErr == nil {
		switch result.StopReason {
		case "max_tokens", "length", "model_context_window_exceeded":
			callErr = &llm.IncompleteOutputError{Model: result.Model, Reason: result.StopReason}
		}
	}
	message, err := t.maskResponse(ctx, result.Masked, callErr != nil)
	if err != nil {
		return err
	}
	var incomplete *llm.IncompleteOutputError
	var provider *llm.ProviderError
	var next string
	var explanation string
	switch {
	case callErr == nil:
	case errors.As(callErr, &incomplete), errors.As(callErr, &provider) && provider.Kind == llm.ErrorContextLength:
		if t.p.Retried {
			explanation = "整理后上下文或模型输出仍超出限制，当前一轮已停止。"
		} else {
			next = phaseRetry
		}
	default:
		explanation = modelStopNotice(callErr, "模型请求未能完成，当前一轮已停止。")
	}
	return t.change(ctx, func(m *mutation) error {
		if result.ModelChange != nil {
			if _, err := m.insert("model_change", result.ModelChange.Message(), nil, modelString(result.Model), "", ""); err != nil {
				return err
			}
		}
		meta := itemMeta{RequestID: t.p.RequestID, Partial: callErr != nil}
		if memoriesUsed != nil {
			meta.MemoriesUsed = &memoriesUsed
		}
		if result.Usage.Reported && upTo != 0 {
			meta.Reported = &compact.Reported{InputTokens: result.Usage.InputTokens, UpToItemID: upTo}
		}
		if callErr != nil {
			rows, err := m.q.AgentItems(ctx, m.c.ID)
			if err != nil {
				return err
			}
			parts, attempt := partialText(rows, t.p.RequestID)
			meta.Attempt = attempt
			message.Parts = append(parts, message.Parts...)
		}
		if len(message.Parts) != 0 || callErr == nil {
			row, err := m.insert("assistant", message, meta, modelString(result.Model), "", "")
			if err != nil {
				return err
			}
			t.p.ResponseID = row.ID
		}
		calls := toolCalls(message)
		if len(calls) != 0 {
			t.p.AllowedCalls = min(len(calls), max(0, maxToolCalls-t.p.ToolCalls))
			t.p.ToolCalls += t.p.AllowedCalls
			t.p.Phase = phaseTools
			t.p.AfterBatch = explanation
			if callErr != nil || explanation != "" {
				t.p.AllowedCalls = 0
			}
			if explanation == "" {
				t.p.AfterBatch = next
			}
		} else if explanation != "" {
			return t.finish(m, explanation, statusStopped)
		} else if next != "" {
			t.p.Phase = next
		} else {
			t.p.Phase = phaseAfterAnswer
			if err := m.enqueueTitle(t.p.ResponseID); err != nil {
				return err
			}
		}
		if err := m.update(statusActive, false); err != nil {
			return err
		}
		return m.checkpoint(t.task.ID, t.p)
	})
}

func modelStopNotice(err error, fallback string) string {
	var blocked *llmcall.ProviderBlockedError
	switch {
	case errors.As(err, &blocked):
		return "模型服务商的密钥或余额需要处理，当前一轮已停止。"
	default:
		return fallback
	}
}

func partialText(rows []sqlitegen.ConversationItem, requestID string) ([]llm.Part, int) {
	var parts []llm.Part
	var attempt int
	for _, row := range rows {
		meta := metadata(row)
		if !meta.Stream || meta.RequestID != requestID || meta.Attempt < attempt {
			continue
		}
		if meta.Attempt > attempt {
			parts = nil
			attempt = meta.Attempt
		}
		var sentence llm.Message
		if json.Unmarshal([]byte(row.Content), &sentence) == nil {
			parts = append(parts, sentence.Parts...)
		}
	}
	return parts, attempt
}

var safeToolID = regexp.MustCompile(`^[a-zA-Z0-9_-]{1,100}$`)

func (t *turn) maskResponse(ctx context.Context, message llm.Message, partial bool) (llm.Message, error) {
	message.Role = llm.RoleAssistant
	parts := make([]llm.Part, 0, len(message.Parts))
	callIDs := map[string]bool{}
	mask := func(text string) (string, error) { return t.session.Mask(ctx, text) }
	for index, part := range message.Parts {
		switch {
		case part.ToolCall != nil:
			call := *part.ToolCall
			maskedID, err := mask(call.ID)
			if err != nil {
				return llm.Message{}, err
			}
			if maskedID != call.ID || !safeToolID.MatchString(call.ID) || callIDs[call.ID] {
				call.ID = fmt.Sprintf("%s_%d", t.p.RequestID, index)
			}
			callIDs[call.ID] = true
			// 不完整的 JSON 仅留作中断标记，避免片段中的个人信息进入对话库。
			raw := []byte(call.Arguments)
			if !json.Valid(raw) {
				call.Arguments = "null"
			} else {
				masked, err := transformJSON(raw, mask)
				if errors.Is(err, errDuplicateKey) {
					call.Arguments = "null"
				} else if err != nil {
					return llm.Message{}, err
				} else {
					call.Arguments = string(masked)
				}
			}
			if t.a.tool(call.Name) == nil {
				// 未知名称仍能以错误结果返回给模型。
				call.Name = "unknown_tool"
			}
			part.ToolCall = &call
		case part.Thinking != nil:
			if partial {
				continue
			}
			text, err := mask(part.Thinking.Text)
			if err != nil {
				return llm.Message{}, err
			}
			if text != part.Thinking.Text {
				// 改过的思考文本不能继续使用原签名。
				continue
			}
		case part.ToolResult != nil:
			continue
		default:
			if partial {
				// 部分回答只保留已发布的整句，避免回显未完成的占位符。
				continue
			}
			text, err := mask(part.Text)
			if err != nil {
				return llm.Message{}, err
			}
			part.Text = text
		}
		parts = append(parts, part)
	}
	message.Parts = parts
	message.Event = nil
	return message, nil
}

func toolCalls(message llm.Message) []llm.ToolCall {
	var calls []llm.ToolCall
	for _, part := range message.Parts {
		if part.ToolCall != nil {
			calls = append(calls, *part.ToolCall)
		}
	}
	return calls
}
