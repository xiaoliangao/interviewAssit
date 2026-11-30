package compact

import (
	"bytes"
	"encoding/json"
	"fmt"
	"slices"
	"strings"

	"cv/internal/llm"
)

type historyItem struct {
	kind       string
	tokens     int
	safeBefore bool
	message    llm.Message
	external   string
}

func readHistory(items []Item) ([]historyItem, error) {
	history := make([]historyItem, 0, len(items))
	pending := make(map[string]bool)
	for _, item := range items {
		entry := historyItem{
			kind:       item.Kind,
			tokens:     estimateText(string(item.Content)),
			safeBefore: len(pending) == 0,
		}
		switch item.Kind {
		case "user", "assistant", "tool", "event", "model_change", "memory_update":
			if err := decodeMessage(item.Content, &entry.message); err != nil {
				return nil, fmt.Errorf("对话记录 #%d 的消息格式无效", item.ID)
			}
		case "external":
			fields, err := externalFields(item.Content)
			if err != nil {
				return nil, fmt.Errorf("外部内容记录 #%d 的解析字段格式无效", item.ID)
			}
			entry.external = fields
		}
		for _, part := range entry.message.Parts {
			if call := part.ToolCall; call != nil {
				pending[call.ID] = true
			}
			if result := part.ToolResult; result != nil {
				delete(pending, result.CallID)
			}
		}
		history = append(history, entry)
	}
	return history, nil
}

func decodeMessage(raw json.RawMessage, message *llm.Message) error {
	raw = bytes.TrimSpace(raw)
	if len(raw) != 0 && raw[0] == '"' {
		var text string
		if err := json.Unmarshal(raw, &text); err != nil {
			return err
		}
		message.Parts = []llm.Part{{Text: text}}
		return nil
	}
	return json.Unmarshal(raw, message)
}

func externalFields(raw json.RawMessage) (string, error) {
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(raw, &fields); err != nil {
		return "", err
	}
	// 界面原文放在 details 列。若已有记录用 fields 包住解析结果，取其中的字段。
	if nested, ok := fields["fields"]; ok && len(nested) > 0 && nested[0] == '{' {
		return string(nested), nil
	}
	for _, key := range []string{"details", "raw", "raw_text", "original", "original_text"} {
		delete(fields, key)
	}
	if len(fields) == 0 {
		return "", nil
	}
	parsed, err := json.Marshal(fields)
	return string(parsed), err
}

func chooseCut(history []historyItem, keepTokens int) (cut, turnStart int) {
	if len(history) < 2 {
		return 0, 0
	}
	target := len(history) - 1
	remaining := keepTokens
	for i := target; i >= 0; i-- {
		if history[i].tokens > remaining {
			break
		}
		remaining -= history[i].tokens
		target = i
	}
	if target == 0 || isBoundary(history[target], "user") {
		return target, target
	}

	start := target
	for start > 0 && !isBoundary(history[start], "user") {
		start--
	}
	end := target + 1
	for end < len(history) && !isBoundary(history[end], "user") {
		end++
	}
	remaining = keepTokens
	for _, item := range history[start:end] {
		remaining -= item.tokens
		if remaining < 0 {
			break
		}
	}
	if remaining >= 0 && end < len(history) {
		return end, end
	}
	for i := target; i < end; i++ {
		if isBoundary(history[i], "assistant") {
			return i, start
		}
	}
	if end < len(history) {
		return end, end
	}
	// 尾部的大批工具结果可能单独就超预算，仍要从对应的助手回答保留整批。
	for i := target - 1; i > start; i-- {
		if isBoundary(history[i], "assistant") {
			return i, start
		}
	}
	return start, start
}

func isBoundary(item historyItem, kind string) bool {
	return item.safeBefore && item.kind == kind
}

func (records recordSet) transcript(history []historyItem, toolResultLimit int) string {
	var transcript strings.Builder
	tools := make(map[string]string)
	for _, item := range history {
		if item.external != "" {
			fmt.Fprintf(&transcript, "[外部内容]：%s\n", item.external)
		}
		if item.kind == "memory_update" {
			transcript.WriteString("[App 通知]：本轮有记忆更新。\n")
			continue
		}
		if event := item.message.Event; event != nil {
			note := event.Text
			if change := event.ModelChange; change != nil {
				note = fmt.Sprintf("换模型：%s/%s → %s/%s", change.From.Provider, change.From.Model, change.To.Provider, change.To.Model)
			}
			records.addLabels(note)
			fmt.Fprintf(&transcript, "[App 通知]：%s\n", note)
		}
		for _, part := range item.message.Parts {
			switch {
			case part.Thinking != nil:
				continue
			case part.ToolCall != nil:
				call := part.ToolCall
				tools[call.ID] = call.Name
				records.addJSON(call.Arguments, toolCategory(call.Name, false))
				fmt.Fprintf(&transcript, "[助手调用]：%s(%s)\n", call.Name, formatArguments(call.Arguments))
			case part.ToolResult != nil:
				result := part.ToolResult
				name := tools[result.CallID]
				// 记忆从快照或工具按需读取，避免摘要保留日后被删除的说法。
				if !result.IsError && (name == "memory.search" || name == "memory.read") {
					transcript.WriteString("[工具结果]：已查询记忆，细节可重新查询。\n")
					continue
				}
				if !result.IsError {
					records.addResult(result.Text, toolCategory(name, true))
				}
				label := "[工具结果]："
				if result.IsError {
					label += "（出错）"
				}
				fmt.Fprintf(&transcript, "%s%s\n", label, truncateResult(result.Text, toolResultLimit))
			case part.Text != "":
				label := "App 通知"
				switch item.kind {
				case "user":
					label = "你"
				case "assistant":
					label = "助手"
				}
				fmt.Fprintf(&transcript, "[%s]：%s\n", label, part.Text)
			}
		}
	}
	return strings.TrimSuffix(transcript.String(), "\n")
}

func formatArguments(arguments string) string {
	var fields map[string]json.RawMessage
	if err := json.Unmarshal([]byte(arguments), &fields); err != nil {
		return arguments
	}
	keys := make([]string, 0, len(fields))
	for key := range fields {
		keys = append(keys, key)
	}
	slices.Sort(keys)
	pairs := make([]string, 0, len(keys))
	for _, key := range keys {
		value := string(fields[key])
		var text string
		if json.Unmarshal(fields[key], &text) == nil && strings.HasPrefix(value, "\"") && !strings.ContainsAny(text, "\r\n\t,()") {
			value = text
		}
		pairs = append(pairs, key+"="+value)
	}
	return strings.Join(pairs, ", ")
}

func truncateResult(text string, limit int) string {
	for offset := range text {
		if limit == 0 {
			prefix := text[:offset]
			// 避免从脱敏占位符中间截断，模型要靠完整编号接着做。
			if open := strings.LastIndex(prefix, "⟦"); open > strings.LastIndex(prefix, "⟧") {
				return prefix[:open]
			}
			return prefix
		}
		limit--
	}
	return text
}
