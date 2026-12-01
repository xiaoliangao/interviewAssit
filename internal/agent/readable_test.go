package agent

import (
	"encoding/json"
	"strings"
	"testing"
	"time"

	"cv/internal/agent/agentapi"
)

// 给模型的那份：任务种类、状态换成中文，毫秒时间换成本机时间带星期；不是 _at 的数字不动
func TestReadableRows(t *testing.T) {
	at := time.Date(2026, 12, 1, 3, 35, 0, 0, time.Local).UnixMilli()
	row := json.RawMessage(`{"id":56,"kind":"agent_turn","state":"queued","next_run_at":` + jsonInt(at) + `}`)
	got := readableRows(agentapi.TasksList, []json.RawMessage{row}, "原样")
	for _, want := range []string{`"kind":"助手回答"`, `"state":"排队中"`, `"next_run_at":"2026-12-01 03:35 周二"`, `"id":56`} {
		if !strings.Contains(got, want) {
			t.Fatalf("%s 里没有 %s", got, want)
		}
	}
	if got := readableRows(agentapi.TasksList, []json.RawMessage{json.RawMessage(`坏的`)}, "原样"); got != "原样" {
		t.Fatalf("解析不了应原样返回，得到 %s", got)
	}
}

func jsonInt(v int64) string {
	raw, _ := json.Marshal(v)
	return string(raw)
}
