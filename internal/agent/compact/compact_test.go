package compact

import (
	"context"
	"encoding/json"
	"math"
	"reflect"
	"strings"
	"testing"
	"unicode/utf8"

	"cv/internal/core/llmcall"
	"cv/internal/llm"
	"cv/internal/llm/redact"
)

func TestEstimate(t *testing.T) {
	for _, tc := range []struct {
		text string
		want int
	}{
		{"", 0}, {"1234", 1}, {"12345", 2}, {"中国あカ한ㄅ𠀀。", 8},
		{"ab中cd한e", 4}, {"éα🙂é", 1},
	} {
		if got := estimateText(tc.text); got != tc.want {
			t.Errorf("estimateText(%q) = %d，期望 %d", tc.text, got, tc.want)
		}
	}
	items := []Item{{ID: 3, Content: json.RawMessage(`"中文"`)}, {ID: 6, Content: json.RawMessage(`"abcde"`)}}
	c := New(nil, Options{})
	for _, tc := range []struct {
		name     string
		reported *Reported
		want     int
	}{
		{"从头估算", nil, 5},
		{"跳过已计量的项目", &Reported{InputTokens: 1024, UpToItemID: 3}, 1026},
		{"计量边界未保留", &Reported{InputTokens: 1024, UpToItemID: 4}, 1026},
		{"实际用量为零", &Reported{UpToItemID: 6}, 0},
		{"保留实际上限", &Reported{InputTokens: math.MaxInt64, UpToItemID: 4}, math.MaxInt},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if got := c.Estimate(items, tc.reported); got != tc.want {
				t.Errorf("Estimate = %d，期望 %d", got, tc.want)
			}
		})
	}
}

func TestChooseCut(t *testing.T) {
	user := func(tokens int) historyItem { return historyItem{kind: "user", tokens: tokens, safeBefore: true} }
	assistant := func(tokens int) historyItem { return historyItem{kind: "assistant", tokens: tokens, safeBefore: true} }
	tool := func(tokens int) historyItem { return historyItem{kind: "tool", tokens: tokens} }
	for _, tc := range []struct {
		name          string
		history       []historyItem
		keep          int
		cut, turnFrom int
	}{
		{"短对话", []historyItem{user(4), assistant(3)}, 7, 0, 0},
		{"优先用户消息", []historyItem{user(4), assistant(3), user(5), assistant(4)}, 12, 2, 2},
		{"长轮在助手回答处切开", []historyItem{user(8), assistant(7), user(11), assistant(8), assistant(2)}, 10, 3, 2},
		{"工具批次过后再切", []historyItem{user(9), assistant(3), tool(4), tool(5), assistant(3)}, 8, 4, 0},
		{"尾批过大时保留整批", []historyItem{user(9), assistant(3), tool(4), tool(5)}, 6, 1, 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			cut, from := chooseCut(tc.history, tc.keep)
			if cut != tc.cut || from != tc.turnFrom {
				t.Fatalf("chooseCut = (%d, %d)，期望 (%d, %d)", cut, from, tc.cut, tc.turnFrom)
			}
		})
	}
}

const fakeSummary = `{"goal":"整理 ⟦NAME_1⟧ 的求职计划","requirements":"","completed":"","in_progress":"","blocked":"","decisions":"","next_steps":"","continuation":""}`

type fakeCaller struct {
	requests []llmcall.Request
	outputs  []string
}

func (f *fakeCaller) Call(_ context.Context, req llmcall.Request) (llmcall.Result, error) {
	output := fakeSummary
	if index := len(f.requests); index < len(f.outputs) {
		output = f.outputs[index]
	}
	f.requests = append(f.requests, req)
	return llmcall.Result{
		Masked: llm.Message{Role: llm.RoleAssistant, Parts: []llm.Part{{Text: output}}},
		JSON:   json.RawMessage(strings.ReplaceAll(fakeSummary, "⟦NAME_1⟧", "金丝雀甲")),
	}, nil
}

func (*fakeCaller) Session(context.Context, redact.Scope) (*redact.Session, error) {
	panic("压缩通过 Caller.Call 使用对话的脱敏范围")
}

func record(id int64, kind string, content any) Item {
	raw, err := json.Marshal(content)
	if err != nil {
		panic(err)
	}
	return Item{ID: id, Kind: kind, Content: raw}
}

func modelMessage(role llm.Role, parts ...llm.Part) llm.Message {
	return llm.Message{Role: role, Parts: parts}
}

func TestCompactTranscriptAndRepeat(t *testing.T) {
	tail := []Item{record(9, "user", "保留这条用户消息"), record(10, "assistant", "保留这条助手回答")}
	longResult := strings.Repeat("长", 2000) + "岗位 #812、#815；投递 #57"
	items := append([]Item{
		record(1, "user", "查一下 ⟦NAME_1⟧ 的安排"),
		record(2, "assistant", modelMessage(llm.RoleAssistant,
			llm.Part{Text: "我先查岗位和投递"}, llm.Part{Thinking: &llm.Thinking{Text: "隐藏的思考", Signature: "隐藏的签名"}},
			llm.Part{ToolCall: &llm.ToolCall{ID: "j", Name: "jobs.search", Arguments: `{"城市":"北京"}`}},
			llm.Part{ToolCall: &llm.ToolCall{ID: "a", Name: "apps.get", Arguments: `{"id":"61"}`}})),
		record(3, "tool", modelMessage(llm.RoleTool, llm.Part{ToolResult: &llm.ToolResult{CallID: "j", Text: longResult}})),
		record(4, "tool", modelMessage(llm.RoleTool, llm.Part{ToolResult: &llm.ToolResult{CallID: "a", Text: `{"id":61,"job_id":815,"company":{"id":738}}`}})),
		record(5, "event", llm.Message{Role: llm.RoleEvent, Event: &llm.ConversationEvent{Text: "卡片 #233 已同意"}}),
		record(6, "external", map[string]any{"fields": map[string]string{"城市": "北京"}, "details": "外部原文"}),
	}, tail...)
	ctx := context.Background()
	f := &fakeCaller{}
	c := New(f, Options{KeepTokens: New(nil, Options{}).Estimate(tail, nil)})
	first, err := c.Compact(ctx, 42, items, nil, "保留安排")
	if err != nil || first.FirstKeptID != 9 || len(f.requests) != 1 {
		t.Fatalf("初次压缩切点 %d，调用 %d，错误 %v", first.FirstKeptID, len(f.requests), err)
	}
	req := f.requests[0]
	if req.Scope != (redact.Scope{Kind: redact.ScopeConversation, ID: 42}) || req.Call.ConversationID == nil || *req.Call.ConversationID != 42 ||
		req.Call.Task != llm.TaskAgentCompact || req.Call.PromptVersion != "v1" || req.Call.SystemPrompt == "" || !json.Valid(req.Call.OutputSchema) || len(req.Call.Tools) != 0 {
		t.Fatalf("压缩请求的范围、任务、版本或 schema 不正确：%+v", req)
	}
	text := requestText(t, req)
	for _, want := range []string{"保留安排", "[你]：查一下 ⟦NAME_1⟧ 的安排", "[助手]：我先查岗位和投递",
		"[助手调用]：jobs.search(城市=北京)", "[工具结果]：" + strings.Repeat("长", 2000) + "\n",
		"[App 通知]：卡片 #233 已同意", `[外部内容]：{"城市":"北京"}`} {
		if !strings.Contains(text, want) {
			t.Errorf("总结输入缺少 %q", want)
		}
	}
	for _, unwanted := range []string{"隐藏的思考", "隐藏的签名", "外部原文", "保留这条", "投递 #57"} {
		if strings.Contains(text, unwanted) {
			t.Errorf("总结输入含有 %q", unwanted)
		}
	}
	wantRecords := map[string][]int64{"jobs": {812, 815}, "applications": {57, 61}, "proposals": {233}}
	if !reflect.DeepEqual(first.Records, wantRecords) || !strings.Contains(first.Text, "## 进展\n\n### 已完成") ||
		!strings.Contains(first.Text, "⟦NAME_1⟧") || strings.Contains(first.Text, "金丝雀甲") || !strings.HasSuffix(first.Text, "</records>") {
		t.Fatalf("摘要或累积编号有误：%+v", first)
	}

	newTail := []Item{record(20, "user", "新的原文"), record(21, "assistant", "新的回答")}
	secondItems := append([]Item{tail[0], tail[1],
		record(11, "assistant", modelMessage(llm.RoleAssistant, llm.Part{ToolCall: &llm.ToolCall{
			ID: "p", Name: "propose.progress", Arguments: `{"application_id":57,"items":[{"target":"applications/62"}]}`,
		}})),
		record(12, "tool", modelMessage(llm.RoleTool, llm.Part{ToolResult: &llm.ToolResult{CallID: "p", Text: `{"id":234}`}})),
	}, newTail...)
	c = New(f, Options{KeepTokens: New(nil, Options{}).Estimate(newTail, nil)})
	second, err := c.Compact(ctx, 42, secondItems, &first, "")
	if err != nil || second.FirstKeptID != 20 || len(f.requests) != 2 {
		t.Fatalf("再次压缩切点 %d，累计调用 %d，错误 %v", second.FirstKeptID, len(f.requests), err)
	}
	requested := requestText(t, f.requests[1])
	if !strings.Contains(requested, first.Text) || strings.Contains(requested, "查一下 ⟦NAME_1⟧ 的安排") ||
		second.TokensBefore != c.Estimate(secondItems, nil)+estimateText(first.Text) {
		t.Fatal("再次压缩应带之前的摘要和新移入的记录")
	}
	wantRecords["proposals"] = []int64{233, 234}
	wantRecords["applications"] = []int64{57, 61, 62}
	if !reflect.DeepEqual(second.Records, wantRecords) || !reflect.DeepEqual(first.Records["proposals"], []int64{233}) {
		t.Fatalf("再次压缩的记录编号有误：%v", second.Records)
	}
	nothing, err := c.Compact(ctx, 42, newTail, &second, "")
	if err != nil || nothing.FirstKeptID != 0 || len(f.requests) != 2 {
		t.Fatalf("没有安全切点时应返回空摘要，得到 %+v，错误 %v", nothing, err)
	}
}

func TestRecordIDsFromTruncatedList(t *testing.T) {
	records := newRecordSet(nil)
	records.addResult(`[{"id":812,"external_id":"123","company_id":9},{"id":815},{"id":81`, "jobs")
	if want := (map[string][]int64{"jobs": {812, 815}}); !reflect.DeepEqual(records.sortedIDs(), want) {
		t.Fatalf("截断列表中完整的编号：得到 %v，期望 %v", records.sortedIDs(), want)
	}
}

func TestCompactSplitsLongTurnAndKeepsWholeToolBatch(t *testing.T) {
	items := []Item{
		record(1, "user", "较早的问话"), record(2, "assistant", "较早的回答"),
		record(3, "user", "很长的一轮"),
		record(4, "assistant", modelMessage(llm.RoleAssistant,
			llm.Part{ToolCall: &llm.ToolCall{ID: "a", Name: "apps.get", Arguments: `{"id":41}`}},
			llm.Part{ToolCall: &llm.ToolCall{ID: "b", Name: "apps.get", Arguments: `{"id":42}`}})),
		record(5, "tool", modelMessage(llm.RoleTool, llm.Part{ToolResult: &llm.ToolResult{CallID: "a", Text: strings.Repeat("大", 200)}})),
		record(6, "event", "两条工具结果之间的通知"),
		record(7, "tool", modelMessage(llm.RoleTool, llm.Part{ToolResult: &llm.ToolResult{CallID: "b", Text: "工具尾部"}})),
		record(8, "assistant", "原文继续"),
	}
	f := &fakeCaller{outputs: []string{strings.ReplaceAll(fakeSummary, "求职计划", "前半段的计划")}}
	keep := New(nil, Options{}).Estimate(items[5:], nil)
	c := New(f, Options{KeepTokens: keep})
	summary, err := c.Compact(context.Background(), 42, items, &Summary{Text: "上次摘要"}, "")
	if err != nil || summary.FirstKeptID != 8 || len(f.requests) != 2 {
		t.Fatalf("分段压缩切点 %d，调用 %d，错误 %v", summary.FirstKeptID, len(f.requests), err)
	}
	prefix := requestText(t, f.requests[0])
	merged := requestText(t, f.requests[1])
	if !strings.Contains(prefix, "很长的一轮") || !strings.Contains(prefix, "[工具结果]：工具尾部") || strings.Contains(prefix, "较早的问话") ||
		!strings.Contains(merged, "前半段的计划") || !strings.Contains(merged, "较早的问话") || !strings.Contains(merged, "上次摘要") || strings.Contains(merged, "原文继续") {
		t.Fatal("超长轮前半段须单独总结并与较早历史和旧摘要合并")
	}
	if !reflect.DeepEqual(summary.Records["applications"], []int64{41, 42}) {
		t.Fatalf("并行工具批次编号有误：%v", summary.Records)
	}
}

func TestCompactRejectsInvalidMaskedSummary(t *testing.T) {
	for _, output := range []string{
		`{"goal":"缺少其他字段"}`,
		strings.Replace(fakeSummary, `"blocked":""`, `"blocked":false`, 1),
		strings.Replace(fakeSummary, `"blocked":""`, `"blocked":"","records":{"jobs":[999]}`, 1),
		fakeSummary + ` {}`,
	} {
		f := &fakeCaller{outputs: []string{output}}
		items := []Item{record(1, "user", "旧"), record(2, "user", "新")}
		c := New(f, Options{KeepTokens: 2})
		result, err := c.Compact(context.Background(), 1, items, nil, "")
		if err == nil || len(f.requests) != 1 || result.FirstKeptID != 0 {
			t.Fatalf("无效摘要被接受：%q，结果 %+v，错误 %v", output, result, err)
		}
	}
}

func TestTruncateToolResult(t *testing.T) {
	for _, tc := range []struct {
		text  string
		limit int
		want  string
	}{
		{"中文🙂后", 3, "中文🙂"},
		{"甲⟦NAME_1⟧乙", 5, "甲"},
		{"甲⟦NAME_1⟧乙", 9, "甲⟦NAME_1⟧"},
		{"没有超过上限", 10, "没有超过上限"},
	} {
		if got := truncateResult(tc.text, tc.limit); got != tc.want || utf8.RuneCountInString(got) > tc.limit {
			t.Errorf("truncateResult(%q, %d) = %q，期望 %q", tc.text, tc.limit, got, tc.want)
		}
	}
}

func requestText(t *testing.T, req llmcall.Request) string {
	t.Helper()
	messages := req.Call.Messages
	if len(messages) != 1 || messages[0].Role != llm.RoleUser || len(messages[0].Parts) != 1 {
		t.Fatalf("总结记录应是一条纯文本输入：%+v", messages)
	}
	return messages[0].Parts[0].Text
}

func TestTranscriptDoesNotCopyMemoryToolResults(t *testing.T) {
	items := []Item{
		{Kind: "assistant", Content: json.RawMessage(`{"role":"assistant","parts":[{"tool_call":{"id":"read","name":"memory.read","arguments":"{}"}}]}`)},
		{Kind: "tool", Content: json.RawMessage(`{"role":"tool","parts":[{"tool_result":{"call_id":"read","text":"记忆工具原文"}}]}`)},
		{Kind: "memory_update", Content: json.RawMessage(`{"role":"event","event":{"text":"记忆更新：修改后的说法"}}`)},
		{Kind: "user", Content: json.RawMessage(`"继续协助处理本次对话"`)},
	}
	history, err := readHistory(items)
	if err != nil {
		t.Fatal(err)
	}
	digest := newRecordSet(nil).transcript(history, 100)
	if strings.Contains(digest, "记忆工具原文") || strings.Contains(digest, "修改后的说法") ||
		!strings.Contains(digest, "可重新查询") || !strings.Contains(digest, "继续协助处理本次对话") {
		t.Fatalf("压缩材料保留了记忆内容或丢失了对话内容：%s", digest)
	}
}
