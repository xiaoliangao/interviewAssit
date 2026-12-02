package llm_test

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"
	"time"

	"cv/internal/llm"
	"cv/internal/llm/faux"
)

func TestGatewayStructuredOutput(t *testing.T) {
	schema := json.RawMessage(`{"type":"object","properties":{"n":{"$ref":"#/$defs/count"}},"required":["n"],"additionalProperties":false,"$defs":{"count":{"type":"integer"}}}`)
	for _, test := range []struct {
		name, second string
		valid        bool
	}{
		{"corrected", `{"n":9007199254740993}`, true},
		{"invalid twice", `{"n":2} {"n":3}`, false},
	} {
		t.Run(test.name, func(t *testing.T) {
			provider := faux.New(faux.Step{Deltas: []string{`{"n":"3"}`}}, faux.Step{Deltas: []string{test.second}})
			model := llm.ModelRef{Provider: "fake", Model: "small"}
			var records []llm.UsageRecord
			gateway := llm.Gateway{
				Providers: map[string]llm.Provider{"fake": provider},
				Routing:   llm.Routing{Tiers: map[llm.Tier]llm.ModelRef{llm.TierFast: model}},
				Record: func(_ context.Context, record llm.UsageRecord) error {
					records = append(records, record)
					return nil
				},
			}
			got, err := gateway.Call(t.Context(), llm.CallRequest{
				Task: llm.TaskParseJob, PromptVersion: "job-v2", OutputSchema: schema,
				OnSentence: func(llm.Sentence) error {
					t.Error("结构化内容在校验前流出")
					return nil
				},
			})
			if test.valid {
				if err != nil || string(got.JSON) != test.second {
					t.Fatalf("结构化结果 = %s, %v", got.JSON, err)
				}
			} else {
				var outputErr *llm.StructuredOutputError
				if !errors.As(err, &outputErr) || outputErr.Model != model || got.JSON != nil {
					t.Fatalf("未返回结构化错误: %s, %v", got.JSON, err)
				}
			}
			if got.Model != model || got.PromptVersion != "job-v2" || got.Attempt != 2 || len(records) != 2 {
				t.Fatalf("结果和账单 = %+v, %+v", got, records)
			}
			requests := provider.Requests()
			if len(requests) != 2 || !strings.Contains(requests[0].SystemPrompt, string(schema)) ||
				!strings.Contains(requests[1].SystemPrompt, "上一次输出未通过校验") {
				t.Fatalf("发送提示词 = %+v", requests)
			}
		})
	}
}

func TestGatewayJSONFence(t *testing.T) {
	const raw = `{"n":1}`
	for _, tc := range []struct {
		text  string
		valid bool
	}{
		{raw, true},
		{"```json\n" + raw + "\n```", true},
		{"```\n" + raw + "\n```", true},
		{" \n```JSON\r\n " + raw + " \r\n```\t", true},
		{"示例：\n```json\n" + raw + "\n```", false},
		{"```json\n" + raw + "\n```\n结束", false},
		{"```go\n" + raw + "\n```", false},
	} {
		model := llm.ModelRef{Provider: "faux", Model: "test"}
		gateway := llm.Gateway{
			Routing:   llm.Routing{Main: model},
			Providers: map[string]llm.Provider{"faux": faux.New(faux.Step{Deltas: []string{tc.text}})},
		}
		result, err := gateway.Call(t.Context(), llm.CallRequest{Task: llm.TaskParseJob, OutputSchema: json.RawMessage(`{"type":"object"}`), NoRetry: true})
		if tc.valid && (err != nil || string(result.JSON) != raw) || !tc.valid && (err == nil || result.JSON != nil) {
			t.Errorf("输入 %q 得到 %s, %v", tc.text, result.JSON, err)
		}
	}
}

func TestGatewayFallbackAndAccounting(t *testing.T) {
	primary := llm.ModelRef{Provider: "a", Model: "main"}
	fallback := llm.ModelRef{Provider: "b", Model: "other"}
	a := faux.New(
		faux.Step{Err: &llm.ProviderError{Kind: llm.ErrorRateLimit, Status: 429}},
		faux.Step{Err: &llm.ProviderError{Kind: llm.ErrorService, Status: 503}},
		faux.Step{Err: &llm.ProviderError{Kind: llm.ErrorRateLimit, Status: 429}},
	)
	b := faux.New(faux.Step{Deltas: []string{"完成。"}, Usage: llm.TokenUsage{
		Reported: true, InputTokens: 50, OutputTokens: 3, CacheReadTokens: 10, CacheWriteTokens: 10,
	}})
	var records []llm.UsageRecord
	gateway := llm.Gateway{
		Providers: map[string]llm.Provider{"a": a, "b": b},
		Routing: llm.Routing{
			Tiers: map[llm.Tier]llm.ModelRef{llm.TierStrong: primary},
			Tasks: map[llm.Task]llm.TaskRoute{llm.TaskAssistant: {Fallback: fallback}},
		},
		RetryBase: time.Millisecond,
		Record: func(_ context.Context, record llm.UsageRecord) error {
			records = append(records, record)
			return nil
		},
	}
	got, err := gateway.Call(t.Context(), llm.CallRequest{Task: llm.TaskAssistant, PreviousModel: primary,
		PromptVersion: "assistant-v1", TraceID: "trace-example",
		Messages: []llm.Message{
			{Role: llm.RoleUser, Parts: []llm.Part{{Text: "开始"}}},
			{Role: llm.RoleAssistant, Parts: []llm.Part{
				{Thinking: &llm.Thinking{Model: primary, Text: "原模型思考"}},
				{Text: "已经回答"},
				{ToolCall: &llm.ToolCall{ID: "one", Name: "web.fetch", Arguments: "{}"}},
			}},
			{Role: llm.RoleTool, Parts: []llm.Part{{ToolResult: &llm.ToolResult{CallID: "one", Text: "结果"}}}},
			{Role: llm.RoleEvent, Event: &llm.ConversationEvent{Text: "采集完成"}},
			{Role: llm.RoleUser, Parts: []llm.Part{{Text: "继续"}}},
		}})
	if err != nil || got.Model != fallback || got.PromptVersion != "assistant-v1" || got.Attempt != 4 ||
		got.ModelChange == nil || *got.ModelChange != (llm.ModelChange{From: primary, To: fallback}) {
		t.Fatalf("未按预期切换：%+v，%v", got, err)
	}
	if len(a.Requests()) != 3 || len(b.Requests()) != 1 || len(records) != 4 {
		t.Fatalf("主用、备用、账单次数 = %d, %d, %d", len(a.Requests()), len(b.Requests()), len(records))
	}
	for _, record := range records[:3] {
		if record.Provider != "a" || record.Reported {
			t.Fatalf("失败请求的用量错误：%+v", record)
		}
	}
	final := records[3]
	if final.Provider != "b" || final.Model != "other" || final.InputTokens != 50 || final.Kind != "llm" || final.Task != llm.TaskAssistant || final.TraceID != "trace-example" {
		t.Fatalf("备用模型用量错误：%+v", final)
	}
	oldHistory, newHistory := a.Requests()[0].Messages, b.Requests()[0].Messages
	if len(newHistory) != 3 || len(newHistory[1].Parts) != 2 || newHistory[1].Parts[1].ToolCall == nil ||
		oldHistory[1].Parts[0].Thinking == nil || newHistory[1].Parts[0].Text != "已经回答" {
		t.Fatalf("切换模型后的历史错误：%+v", newHistory)
	}
	last := newHistory[2]
	if last.Role != llm.RoleUser || len(last.Parts) != 4 || last.Parts[1].Text != "[App 通知] 采集完成" ||
		last.Parts[3].Text != "[App 通知] 换模型：a/main → b/other" {
		t.Fatalf("事件未与用户消息合并：%+v", last)
	}
}

func TestGatewayProviderErrorsAndCanceledUsage(t *testing.T) {
	for _, test := range []struct {
		name   string
		err    error
		cancel bool
	}{
		{"invalid key", &llm.ProviderError{Kind: llm.ErrorKey, Status: 401}, false},
		{"balance", &llm.ProviderError{Kind: llm.ErrorBalance, Status: 402}, false},
		{"transport after sentence", &llm.ProviderError{Kind: llm.ErrorTransport}, false},
		{"service after sentence", &llm.ProviderError{Kind: llm.ErrorService, Status: 503}, false},
		{"rate limit after sentence", &llm.ProviderError{Kind: llm.ErrorRateLimit, Status: 429}, false},
		{"truncated", &llm.IncompleteOutputError{Reason: "length"}, false},
		{"canceled", nil, true},
	} {
		t.Run(test.name, func(t *testing.T) {
			ctx, cancel := context.WithCancel(t.Context())
			defer cancel()
			primary := llm.ModelRef{Provider: "first", Model: "a"}
			alternate := llm.ModelRef{Provider: "second", Model: "b"}
			provider := faux.New(faux.Step{Deltas: []string{"已完成。", "未完成"}, Err: test.err,
				Usage: llm.TokenUsage{Reported: true, InputTokens: 9}})
			var records int
			gateway := llm.Gateway{
				Providers: map[string]llm.Provider{"first": provider, "second": faux.New()},
				Routing: llm.Routing{Tasks: map[llm.Task]llm.TaskRoute{
					llm.TaskAssistant: {Model: primary, Fallback: alternate},
				}},
				Record: func(ctx context.Context, record llm.UsageRecord) error {
					if ctx.Err() != nil || record.InputTokens != 9 {
						t.Errorf("记录上下文或部分用量错误：%v, %+v", ctx.Err(), record)
					}
					records++
					return nil
				},
			}
			var streamed []string
			result, err := gateway.Call(ctx, llm.CallRequest{
				Task: llm.TaskAssistant, OnSentence: func(sentence llm.Sentence) error {
					streamed = append(streamed, sentence.Text)
					if test.cancel {
						cancel()
					}
					return nil
				},
			})
			if records != 1 || result.Attempt != 1 || !reflect.DeepEqual(streamed, []string{"已完成。"}) {
				t.Fatalf("错误流处理异常：账单 %d，结果 %+v，已发 %v", records, result, streamed)
			}
			switch expected := test.err.(type) {
			case *llm.ProviderError:
				var got *llm.ProviderError
				if !errors.As(err, &got) || got.Kind != expected.Kind || got.Provider != "first" {
					t.Fatalf("服务商错误 = %v", err)
				}
			case *llm.IncompleteOutputError:
				var got *llm.IncompleteOutputError
				if !errors.As(err, &got) || got.Model != primary {
					t.Fatalf("截断错误 = %v", err)
				}
			default:
				if !errors.Is(err, context.Canceled) {
					t.Fatalf("取消错误 = %v", err)
				}
			}
		})
	}
}

func TestGatewayTransportRetry(t *testing.T) {
	disconnected := faux.Step{Err: &llm.ProviderError{Kind: llm.ErrorTransport}}
	success := faux.Step{Deltas: []string{"完成"}}
	for _, tc := range []struct {
		name    string
		steps   []faux.Step
		noRetry bool
		wantErr bool
	}{
		{"第三次成功", []faux.Step{disconnected, disconnected, success}, false, false},
		{"三次均失败", []faux.Step{disconnected, disconnected, disconnected}, false, true},
		{"只尝试一次", []faux.Step{disconnected}, true, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			p := faux.New(tc.steps...)
			g := llm.Gateway{
				Routing:   llm.Routing{Main: llm.ModelRef{Provider: "faux", Model: "test"}},
				Providers: map[string]llm.Provider{"faux": p}, RetryBase: time.Millisecond,
			}
			answer, err := g.Call(t.Context(), llm.CallRequest{Task: llm.TaskAssistant, NoRetry: tc.noRetry})
			if answer.Attempt != len(tc.steps) || len(p.Requests()) != len(tc.steps) {
				t.Fatalf("尝试 %d 次，调用 %d 次", answer.Attempt, len(p.Requests()))
			}
			var cause *llm.ProviderError
			if tc.wantErr {
				if !errors.As(err, &cause) || cause.Kind != llm.ErrorTransport {
					t.Fatalf("连接错误 = %v", err)
				}
			} else if err != nil || answer.Text() != "完成" {
				t.Fatalf("回答 = %q，错误 = %v", answer.Text(), err)
			}
		})
	}
}

func TestGatewayTransportAtHTTPBoundary(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if _, err := io.Copy(io.Discard, r.Body); err != nil {
			t.Error(err)
		}
		conn, _, err := http.NewResponseController(w).Hijack()
		if err != nil {
			t.Error(err)
			return
		}
		_ = conn.Close()
	}))
	defer server.Close()
	for _, kind := range []llm.ProviderKind{llm.ProviderOpenAI, llm.ProviderAnthropic} {
		g := testGateway(t, kind, server)
		answer, err := g.Call(t.Context(), llm.CallRequest{Task: llm.TaskAssistant})
		var cause *llm.ProviderError
		if answer.Attempt != 1 || !errors.As(err, &cause) || cause.Kind != llm.ErrorTransport {
			t.Errorf("%s 已收到请求并断开，尝试 %d 次，错误 = %v", kind, answer.Attempt, err)
		}
	}

	const private = "test-key-1234 canary@example.invalid"
	server.Client().Transport = &http.Transport{DialContext: func(context.Context, string, string) (net.Conn, error) {
		return nil, errors.New(private)
	}}
	g := testGateway(t, llm.ProviderOpenAI, server)
	answer, err := g.Call(t.Context(), llm.CallRequest{Task: llm.TaskAssistant})
	var cause *llm.ProviderError
	if answer.Attempt != 3 || !errors.As(err, &cause) || cause.Kind != llm.ErrorTransport ||
		cause.Cause == "" || strings.Contains(err.Error(), private) {
		t.Errorf("拨号失败，尝试 %d 次，错误 = %v", answer.Attempt, err)
	}
}

type trackingRestorer struct{ inputs []string }

func (restorer *trackingRestorer) Restore(text string) (string, error) {
	restorer.inputs = append(restorer.inputs, text)
	return strings.ReplaceAll(text, "⟦NAME_1⟧", "姓名"), nil
}

func TestGatewayRestoresOnlyCompleteSentences(t *testing.T) {
	fragments := []string{"我的名字是⟦NA", "ME_1⟧。", "分数是 3.", "14。", "谢谢"}
	restorer := new(trackingRestorer)
	provider := faux.New(faux.Step{Deltas: fragments})
	gateway := llm.Gateway{
		Providers: map[string]llm.Provider{"fake": provider},
		Routing: llm.Routing{Tiers: map[llm.Tier]llm.ModelRef{
			llm.TierStandard: {Provider: "fake", Model: "interview"},
		}},
	}
	var sent []string
	result, err := gateway.Call(t.Context(), llm.CallRequest{
		Task: llm.TaskInterviewer, Restorer: restorer,
		OnSentence: func(sentence llm.Sentence) error {
			sent = append(sent, sentence.Text)
			return sentence.RestoreError
		},
	})
	if err != nil || result.Text() != strings.Join(fragments, "") ||
		!reflect.DeepEqual(restorer.inputs, []string{"我的名字是⟦NAME_1⟧。", "分数是 3.14。", "谢谢"}) ||
		!reflect.DeepEqual(sent, []string{"我的名字是姓名。", "分数是 3.14。", "谢谢"}) {
		t.Fatalf("整句还原错误：%+v，%v，%v，%v", result, err, restorer.inputs, sent)
	}
}

func TestGatewayAccountingErrorStopsRetries(t *testing.T) {
	provider := faux.New(faux.Step{Err: &llm.ProviderError{Kind: llm.ErrorService}})
	gateway := llm.Gateway{
		Providers: map[string]llm.Provider{"fake": provider},
		Routing: llm.Routing{Tiers: map[llm.Tier]llm.ModelRef{
			llm.TierFast: {Provider: "fake", Model: "a"},
		}},
		Record: func(context.Context, llm.UsageRecord) error { return io.ErrClosedPipe },
	}
	_, err := gateway.Call(t.Context(), llm.CallRequest{Task: llm.TaskParseJob})
	var accounting *llm.AccountingError
	if !errors.As(err, &accounting) || !errors.Is(err, io.ErrClosedPipe) || len(provider.Requests()) != 1 {
		t.Fatalf("记账失败后未停止：%v", err)
	}
}

func TestRoutingTaskTiersAndOverrides(t *testing.T) {
	fast := llm.ModelRef{Provider: "fake", Model: "fast"}
	standard := llm.ModelRef{Provider: "fake", Model: "standard"}
	strong := llm.ModelRef{Provider: "fake", Model: "strong"}
	routing := llm.Routing{Tiers: map[llm.Tier]llm.ModelRef{
		llm.TierFast: fast, llm.TierStandard: standard, llm.TierStrong: strong,
	}, Tasks: map[llm.Task]llm.TaskRoute{
		llm.TaskGreeting: {Model: strong, Fallback: fast},
	}}
	for _, test := range []struct {
		task              llm.Task
		primary, fallback llm.ModelRef
	}{
		{llm.TaskReadWeb, fast, llm.ModelRef{}},
		{llm.TaskAgentCompact, fast, llm.ModelRef{}},
		{llm.TaskInterviewer, standard, llm.ModelRef{}},
		{llm.TaskAssistant, strong, llm.ModelRef{}},
		{llm.TaskGreeting, strong, fast},
	} {
		primary, fallback, err := routing.Resolve(test.task)
		if err != nil || primary != test.primary || fallback != test.fallback {
			t.Errorf("%s: %v %v %v", test.task, primary, fallback, err)
		}
	}
}
