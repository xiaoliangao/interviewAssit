package llm

import (
	"crypto/sha256"
	"fmt"
	"strings"
)

func prepareHistory(messages []Message, model, previous ModelRef) ([]Message, *ModelChange, error) {
	history := make([]Message, 0, len(messages)+1)
	var change *ModelChange
	if previous != (ModelRef{}) && model != previous {
		change = &ModelChange{From: previous, To: model}
	}
	for _, message := range messages {
		turn, err := prepareMessage(message, model)
		if err != nil {
			return nil, nil, err
		}
		history = appendTurn(history, turn)
	}
	if change != nil {
		history = appendTurn(history, eventTurn(ConversationEvent{ModelChange: change}))
	}
	return history, change, nil
}

func prepareMessage(message Message, model ModelRef) (Message, error) {
	switch message.Role {
	case RoleEvent:
		if message.Event == nil {
			return Message{}, fmt.Errorf("对话事件缺少内容")
		}
		return eventTurn(*message.Event), nil
	case RoleTool, RoleUser, RoleAssistant:
	default:
		return Message{}, fmt.Errorf("对话记录的角色不受支持")
	}

	turn := Message{Role: message.Role}
	if turn.Role == RoleTool {
		turn.Role = RoleUser
	}
	for _, part := range message.Parts {
		if part.Thinking != nil && part.Thinking.Model != model {
			continue
		}
		turn.Parts = append(turn.Parts, part)
	}
	return turn, nil
}

func eventTurn(event ConversationEvent) Message {
	text := event.Text
	if change := event.ModelChange; change != nil {
		text = fmt.Sprintf("换模型：%s/%s → %s/%s", change.From.Provider, change.From.Model, change.To.Provider, change.To.Model)
	}
	return Message{Role: RoleUser, Parts: []Part{{Text: "[App 通知] " + text}}}
}

func appendTurn(history []Message, turn Message) []Message {
	if len(turn.Parts) == 0 {
		return history
	}
	if last := len(history) - 1; last >= 0 && history[last].Role == turn.Role {
		history[last].Parts = append(history[last].Parts, turn.Parts...)
		return history
	}
	return append(history, turn)
}

// 两类 API 的函数名都限制字符集，应用内的 web.fetch 等名称仍保留原样。
// wireToolName 把工具名换成服务商接受的写法（两家都只收 [a-zA-Z0-9_-]，不收「.」）。
// 换成可读的名字（jobs.search → jobs_search）：模型很依赖工具名来选工具，散列名会让它只能靠说明猜。
// 换完仍不合规（太长、和保留前缀撞上）才用散列。工具表里的名字换完之后要互不相同。
func wireToolName(name string) string {
	const prefix = "cv_tool_"
	valid := func(r rune) bool {
		return r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z' || r >= '0' && r <= '9' || r == '_' || r == '-'
	}
	readable := strings.Map(func(r rune) rune {
		if valid(r) {
			return r
		}
		return '_'
	}, name)
	if len(readable) > 0 && len(readable) <= 64 && !strings.HasPrefix(readable, prefix) && strings.Trim(readable, "_") != "" {
		return readable
	}
	digest := sha256.Sum256([]byte(name))
	return fmt.Sprintf("%s%x", prefix, digest[:24])
}

func toolNames(tools []ToolDefinition) map[string]string {
	names := make(map[string]string, len(tools))
	for _, tool := range tools {
		names[wireToolName(tool.Name)] = tool.Name
	}
	return names
}

func localToolName(names map[string]string, name string) string {
	if original, ok := names[name]; ok {
		return original
	}
	return name
}

func toolDescription(tool ToolDefinition, wireName string) string {
	if tool.Name == wireName {
		return tool.Description
	}
	return strings.TrimSpace(tool.Description + "\n\n应用中的工具名称为 " + tool.Name + "。")
}
