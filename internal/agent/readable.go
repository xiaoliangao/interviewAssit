package agent

import (
	"bytes"
	"encoding/json"
	"strings"
	"time"

	"cv/internal/agent/agentapi"
	"cv/internal/tasks"
)

// 只读工具的结果分两份：界面那份（Data）照原样；给模型的那份换成人读的写法（12-01 加）。
// 毫秒时间戳换成本机时间带星期，模型不用自己换算（实测 qwen-max 把 03:25 算成了 14:25）；
// 后台任务的种类换成中文名、状态换成中文，模型不再照抄 agent_turn 这类内部名。

var weekdays = [...]string{"周日", "周一", "周二", "周三", "周四", "周五", "周六"}

var taskStates = map[string]string{
	"queued": "排队中", "running": "运行中", "done": "已完成", "failed": "失败",
	"canceled": "已取消", "waiting_user": "等你处理",
}

func localTime(ms int64) string {
	t := time.UnixMilli(ms).In(time.Local)
	return t.Format("2006-01-02 15:04") + " " + weekdays[t.Weekday()]
}

// readable 递归处理一行：键名以 _at 结尾、像毫秒时间戳的数字换成本机时间
func readable(value any, key string) any {
	switch v := value.(type) {
	case map[string]any:
		for k, item := range v {
			v[k] = readable(item, k)
		}
		return v
	case []any:
		for i, item := range v {
			v[i] = readable(item, key)
		}
		return v
	case json.Number:
		if ms, err := v.Int64(); err == nil && strings.HasSuffix(key, "_at") && ms > 100_000_000_000 {
			return localTime(ms)
		}
	}
	return value
}

// readableRows 给模型看的那份；解析不了就原样返回
func readableRows(tool string, rows []json.RawMessage, fallback string) string {
	out := make([]any, 0, len(rows))
	for _, row := range rows {
		decoder := json.NewDecoder(bytes.NewReader(row))
		decoder.UseNumber()
		var item any
		if decoder.Decode(&item) != nil {
			return fallback
		}
		item = readable(item, "")
		if m, ok := item.(map[string]any); ok && tool == agentapi.TasksList {
			if kind, ok := m["kind"].(string); ok {
				m["kind"] = tasks.KindLabel(kind)
			}
			if state, ok := m["state"].(string); ok && taskStates[state] != "" {
				m["state"] = taskStates[state]
			}
		}
		out = append(out, item)
	}
	var buf bytes.Buffer
	encoder := json.NewEncoder(&buf)
	encoder.SetEscapeHTML(false)
	if encoder.Encode(out) != nil {
		return fallback
	}
	return strings.TrimSpace(buf.String())
}
