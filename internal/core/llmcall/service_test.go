package llmcall

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"sync"
	"testing"
	"time"

	"cv/internal/core/proposals"
	"cv/internal/llm"
	"cv/internal/llm/faux"
	"cv/internal/llm/redact"
	"cv/internal/secrets"
	"cv/internal/store"
	"cv/internal/store/sqlitegen"
	"cv/internal/tasks"
)

const (
	providerName = "faux"
	canaryName   = "金丝雀甲"
	canaryMail   = "canary@example.invalid"
	canaryPhone  = "199 0000 0001"
)

var (
	mainModel  = llm.ModelRef{Provider: providerName, Model: "test-main"}
	spareModel = llm.ModelRef{Provider: "second", Model: "test-spare"}
)

type testCards struct {
	mu      sync.Mutex
	pending map[string]proposals.Draft
	created int
}

func (c *testCards) Create(_ context.Context, draft proposals.Draft) (int64, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.pending[draft.DedupeKey] = draft
	c.created++
	return int64(c.created), nil
}

func (c *testCards) Withdraw(_ context.Context, key string) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	delete(c.pending, key)
	return nil
}

func (c *testCards) card(key string) (proposals.Draft, int) {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.pending[key], c.created
}

type testApp struct {
	s     *Service
	db    *store.DB
	queue *tasks.Queue
	cards *testCards
	now   time.Time
}

func newTestApp(t *testing.T, providers map[string]*faux.Provider) *testApp {
	t.Helper()
	ctx := t.Context()
	db, err := store.Open(ctx, t.TempDir())
	must(t, err)
	t.Cleanup(func() { must(t, db.Close()) })
	file, err := secrets.Open(db.Layout.Root)
	must(t, err)
	key, err := file.MasterKey()
	must(t, err)
	sealer, err := secrets.NewSealer(key)
	clear(key)
	must(t, err)

	now := time.Date(2026, 11, 1, 0, 30, 0, 0, time.FixedZone("测试本地时区", 8*60*60))
	clock := func() time.Time { return now }
	queue := tasks.New(db, tasks.Options{Now: clock})
	cards := &testCards{pending: make(map[string]proposals.Draft)}
	s, err := New(Deps{
		DB: db, Secrets: file, Sealer: sealer, Queue: queue, Proposals: cards, Withdrawer: cards, Now: clock,
		Providers: func(name string, _ llm.ProviderConfig) (llm.Provider, error) {
			provider, ok := providers[name]
			if !ok {
				return nil, errors.New("未配置测试服务商")
			}
			return provider, nil
		}, RetryBase: time.Millisecond,
	})
	must(t, err)
	app := &testApp{s: s, db: db, queue: queue, cards: cards, now: now}
	t.Cleanup(func() { app.s.Close() })
	for name := range providers {
		must(t, s.Settings().SaveProvider(ctx, ProviderInput{Name: name, Kind: llm.ProviderOpenAI, APIKey: "test-key-1234"}))
	}
	must(t, s.Settings().SetTier(ctx, llm.TierFast, mainModel))
	return app
}

func must(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

func modelRequest(task llm.Task, trace string) Request {
	return Request{
		Scope: redact.Scope{Kind: redact.ScopeTask, ID: 1},
		Call: llm.CallRequest{Task: task, TraceID: trace, PromptVersion: "test-v1",
			Messages: []llm.Message{{Role: llm.RoleUser, Parts: []llm.Part{{Text: "合成输入"}}}}},
	}
}

func TestSchemaErrorInTaskLog(t *testing.T) {
	const output = `{"experiences":[{"kind":"金丝雀甲"},{"kind":"金丝雀甲"},{"kind":"金丝雀甲"},{"kind":"金丝雀甲"}]}`
	app := newTestApp(t, map[string]*faux.Provider{providerName: faux.New(faux.Step{Deltas: []string{output}})})
	req := modelRequest(llm.TaskReadWeb, "trace-schema")
	req.Call.NoRetry = true
	req.Call.OutputSchema = json.RawMessage(`{"properties":{"experiences":{"items":{"properties":{"kind":{"enum":["work"]}}}}}}`)
	_, err := app.s.Call(t.Context(), req)
	var invalid *llm.StructuredOutputError
	if !errors.As(err, &invalid) || len(invalid.Locations) != 3 {
		t.Fatalf("结构化错误 = %v", err)
	}
	logs, err := os.ReadFile(filepath.Join(app.db.Layout.Logs, app.now.Format("2006-01-02")+".jsonl"))
	must(t, err)
	for _, text := range []string{invalid.Error(), string(logs)} {
		if !strings.Contains(text, "/experiences/0/kind: enum") || strings.Contains(text, canaryName) || strings.Contains(text, "/experiences/3") {
			t.Errorf("结构化错误和日志应只含前三处位置与规则：%s", text)
		}
	}
}

func TestCallOrderRedactionAndAccounting(t *testing.T) {
	usage := llm.TokenUsage{Reported: true, InputTokens: 10_000, OutputTokens: 2_000, CacheReadTokens: 1_000, CacheWriteTokens: 1_000}
	model := faux.New(
		faux.Step{Deltas: []string{`{"reply":42}`}, Usage: usage},
		faux.Step{Deltas: []string{`{"reply":"\u27e6NAME_1\u27e7","count":9007199254740993}`}, Usage: usage},
	)
	app := newTestApp(t, map[string]*faux.Provider{providerName: model})
	ctx := t.Context()
	registry := app.db.Registry(app.s.deps.Sealer)
	must(t, registry.Put(ctx, "name", canaryName, "test"))
	must(t, app.s.putSetting(ctx, "models.redact_names", []string{"测试大学"}))

	rejected := errors.New("测试拒绝")
	req := modelRequest(llm.TaskReadWeb, "trace-order")
	req.Call.OutputSchema = json.RawMessage(`{"type":"object","required":["reply"],"properties":{"reply":{"type":"string"},"count":{"type":"integer"}}}`)
	req.Call.SystemPrompt = "系统提示 " + canaryName
	req.Call.AboutYou = "关于你 " + canaryPhone
	req.Call.Messages = []llm.Message{
		{Role: llm.RoleUser, Parts: []llm.Part{{Text: canaryMail + " ⟦NAME_1⟧"}}},
		{Role: llm.RoleTool, Parts: []llm.Part{{ToolResult: &llm.ToolResult{CallID: "tool1", Text: "来自测试大学的 " + canaryName}}}},
		{Role: llm.RoleEvent, Event: &llm.ConversationEvent{Text: canaryMail}},
	}
	gated := false
	req.Gate = func(ctx context.Context, restored string) error {
		gated = true
		if restored != `{"reply":"金丝雀甲","count":9007199254740993}` {
			t.Fatalf("闸门收到 %q", restored)
		}
		if _, count := app.usage(t, req.Call.TraceID); count != 2 {
			t.Fatalf("闸门执行前应有两条用量，实际 %d", count)
		}
		return rejected
	}

	result, err := app.s.Call(ctx, req)
	var gate *GateError
	if !gated || !errors.As(err, &gate) || !errors.Is(err, rejected) {
		t.Fatalf("预期闸门拒绝，结果为 %v", err)
	}
	if result.Model != mainModel ||
		result.PromptVersion != "test-v1" || result.Usage != usage || result.Text != string(result.JSON) {
		t.Fatalf("调用结果未保留元数据和用量 %+v", result)
	}
	if text := result.Masked.Parts[0].Text; !strings.Contains(text, "NAME_1") || strings.Contains(text, canaryName) {
		t.Fatalf("模型原始结果 %q", text)
	}
	if !strings.Contains(req.Call.Messages[1].Parts[0].ToolResult.Text, canaryName) {
		t.Fatal("调用修改了调用方的历史")
	}
	requests := model.Requests()
	if len(requests) != 2 || !strings.Contains(requests[1].SystemPrompt, "上一次输出未通过校验") {
		t.Fatalf("假模型收到 %d 次请求", len(requests))
	}
	for _, sent := range requests {
		wire, err := json.Marshal(sent)
		must(t, err)
		for _, secret := range []string{canaryName, canaryMail, canaryPhone, "测试大学"} {
			if strings.Contains(string(wire), secret) {
				t.Fatalf("请求含有未脱敏值 %q", secret)
			}
		}
		if !strings.Contains(string(wire), "⟦NAME_1⟧") || sent.Model != mainModel {
			t.Fatalf("请求未保留占位符或路由错误 %s", wire)
		}
	}

	history, err := app.s.SentLog().Recent(10)
	must(t, err)
	if len(history) != len(requests) {
		t.Fatalf("发出了 %d 次，发送记录 %d 条", len(requests), len(history))
	}
	for i, record := range history {
		actual := requests[len(requests)-i-1]
		if record.Model != actual.Model.Model || record.Provider != actual.Model.Provider || record.Replacements != 7 ||
			record.InputTokens == nil || *record.InputTokens != usage.InputTokens || record.OutputTokens == nil || *record.OutputTokens != usage.OutputTokens ||
			len(record.Parts) == 0 || record.Parts[0].Role != "system" || record.Parts[0].Text != actual.SystemPrompt+"\n\n"+actual.AboutYou {
			t.Fatalf("发送记录与该次请求不符：%+v", record)
		}
	}
	file := filepath.Join(app.db.Layout.Logs, app.now.Format("2006-01-02")+".jsonl")
	logs, err := os.ReadFile(file)
	must(t, err)
	var messages []string
	for _, line := range strings.Split(strings.TrimSpace(string(logs)), "\n") {
		var record struct {
			Trace   string `json:"trace_id"`
			Message string `json:"msg"`
		}
		must(t, json.Unmarshal([]byte(line), &record))
		if record.Trace == "trace-order" {
			messages = append(messages, record.Message)
		}
	}
	expected := []string{"脱敏", "发送", "校验结构", "还原占位符", "过闸门"}
	if !reflect.DeepEqual(messages, expected) {
		t.Fatalf("阶段记录 %q", messages)
	}
	for _, value := range []string{canaryName, canaryPhone, canaryMail, "test-key-1234"} {
		if strings.Contains(string(logs), value) {
			t.Fatalf("日志含有未脱敏值 %q", value)
		}
	}
	must(t, registry.Put(ctx, "name", "金丝雀乙", "test"))
	session, err := app.s.Session(ctx, req.Scope)
	must(t, err)
	masked, err := session.Mask(ctx, "金丝雀乙")
	must(t, err)
	restored, err := session.Restore("⟦NAME_1⟧")
	must(t, err)
	if masked != "⟦NAME_1⟧" || restored != "金丝雀乙" {
		t.Fatalf("登记值刷新后得到 %q、%q", masked, restored)
	}
	// Jev 是单独的用量类别。
	_, err = app.db.InsertUsage(ctx, sqlitegen.InsertUsageParams{Kind: "llm", Task: "applier.step", Provider: "typesafe",
		TraceID: "jev", CreatedAt: app.now.UnixMilli()})
	must(t, err)
	view, err := app.s.Settings().View(ctx)
	must(t, err)
	if view.MonthlyCalls != 2 || len(view.Tasks) != 22 ||
		view.Main != mainModel {
		t.Fatalf("设置页调用次数或任务列表错误 %+v", view)
	}
	var draftLabel string
	for _, row := range view.Tasks {
		if row.Task == llm.TaskReadWeb && row.MonthlyCalls != 2 {
			t.Fatalf("读网页的调用次数错误 %+v", row)
		}
		if row.Task == llm.TaskAbilityDraft {
			draftLabel = row.Label
		}
	}
	if draftLabel != "起草能力标准" {
		t.Fatalf("能力起草任务显示名 = %q", draftLabel)
	}
}

func (a *testApp) usage(t *testing.T, trace string) (input, rows int64) {
	t.Helper()
	err := a.db.Write(t.Context(), func(tx *sql.Tx) ([]store.Change, error) {
		row := tx.QueryRowContext(t.Context(), "SELECT COALESCE(SUM(input_tokens), 0), count(*) FROM usage WHERE trace_id = ?", trace)
		return nil, row.Scan(&input, &rows)
	})
	must(t, err)
	return input, rows
}

func TestBackgroundCallWithoutPrice(t *testing.T) {
	model := faux.New(faux.Step{Deltas: []string{"已识别。"}})
	app := newTestApp(t, map[string]*faux.Provider{providerName: model})
	req := modelRequest(llm.TaskParseMail, "trace-background")
	req.Background = true
	result, err := app.s.Call(t.Context(), req)
	must(t, err)
	if len(model.Requests()) != 1 || result.Text != "已识别。" {
		t.Fatalf("邮件后台请求未执行：%+v", result)
	}
}

func TestUsageRecordsTokensWithoutCosts(t *testing.T) {
	usage := llm.TokenUsage{Reported: true, InputTokens: 20, OutputTokens: 4, CacheReadTokens: 8, CacheWriteTokens: 2}
	model := faux.New(faux.Step{Deltas: []string{"回答。"}, Usage: usage})
	app := newTestApp(t, map[string]*faux.Provider{providerName: model})
	ctx := t.Context()
	req := modelRequest(llm.TaskReadWeb, "trace-usage")
	_, err := app.s.Call(ctx, req)
	must(t, err)
	var input, output, read, write int64
	var original, cny sql.NullInt64
	must(t, app.db.ReadTx(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, `SELECT input_tokens, output_tokens, cache_read_tokens, cache_write_tokens,
 cost_micro, cost_micro_cny FROM usage WHERE trace_id = ?`, req.Call.TraceID).
			Scan(&input, &output, &read, &write, &original, &cny)
	}))
	if input != 20 || output != 4 || read != 8 || write != 2 || original.Valid || cny.Valid {
		t.Fatalf("用量 = %d/%d/%d/%d，旧金额列 = %+v/%+v", input, output, read, write, original, cny)
	}
}

func TestProviderBlockAndRecovery(t *testing.T) {
	for _, kind := range []llm.ErrorKind{llm.ErrorKey, llm.ErrorBalance} {
		t.Run(string(kind), func(t *testing.T) {
			model := faux.New(
				faux.Step{Err: &llm.ProviderError{Kind: kind}},
				faux.Step{Err: &llm.ProviderError{Kind: llm.ErrorRateLimit, RetryAfter: time.Minute}},
				faux.Step{Err: &llm.IncompleteOutputError{}},
			)
			app := newTestApp(t, map[string]*faux.Provider{providerName: model})
			ctx := t.Context()
			queue := app.queue
			gate := make(chan struct{})
			seen := make(chan error, 1)
			queue.Register("model", func(ctx context.Context, job tasks.Task) error {
				req := modelRequest(llm.TaskReadWeb, job.TraceID)
				req.Call.TaskID = &job.ID
				_, err := app.s.Call(ctx, req)
				return err
			})
			queue.Register("late", func(ctx context.Context, job tasks.Task) error {
				req := modelRequest(llm.TaskReadWeb, job.TraceID)
				req.Call.TaskID = &job.ID
				_, err := app.s.Call(ctx, req)
				seen <- err
				select {
				case <-gate:
				case <-ctx.Done():
				}
				return err
			})

			first, err := queue.Enqueue(ctx, tasks.Spec{Kind: "model", TraceID: "trace-blocked-send"})
			must(t, err)
			ran, err := queue.RunOne(ctx)
			must(t, err)
			if !ran {
				t.Fatal("未运行第一个任务")
			}
			if task, err := app.db.TaskByID(ctx, first.ID); err != nil || task.State != "waiting_user" {
				t.Fatalf("第一次错误后队列状态 %s，错误 %v", task.State, err)
			}
			card, created := app.cards.card(providerCardKey(providerName))
			if card.Kind != "system.provider" || card.Source != proposals.FromSystem ||
				created != 1 || !strings.Contains(card.Title, providerReason(kind)) {
				t.Fatalf("服务商卡片 %+v，累计创建 %d 张", card, created)
			}

			deps := app.s.deps
			app.s.Close()
			app.s, err = New(deps)
			must(t, err)
			view, err := app.s.Settings().View(ctx)
			must(t, err)
			if len(view.Providers) != 1 || !view.Providers[0].Blocked || view.Providers[0].BlockKind != kind ||
				view.Providers[0].KeyHint != "••••1234" {
				t.Fatalf("重启后服务商状态 %+v", view.Providers)
			}
			late, err := queue.Enqueue(ctx, tasks.Spec{Kind: "late", TraceID: "trace-blocked-before-send"})
			must(t, err)
			completed := make(chan error, 1)
			go func() {
				_, err := queue.RunOne(ctx)
				completed <- err
			}()
			select {
			case err := <-seen:
				var blocked *ProviderBlockedError
				if !errors.As(err, &blocked) || blocked.Provider != providerName || blocked.Kind != kind {
					t.Fatalf("重启后调用返回 %v", err)
				}
			case <-time.After(5 * time.Second):
				t.Fatal("没有收到仍在运行的任务的结果")
			}
			if len(model.Requests()) != 1 {
				t.Fatal("服务商被阻断后仍收到了请求")
			}
			if _, n := app.usage(t, "trace-blocked-before-send"); n != 0 {
				t.Fatalf("未发送的请求写了 %d 笔账", n)
			}

			if kind == llm.ErrorKey {
				fields := map[string]json.RawMessage{
					"bailian": json.RawMessage(`{"api_key":"test-other-voice-key"}`),
					"chat":    json.RawMessage(`{"model":"compat"}`),
				}
				must(t, app.s.deps.Secrets.Update(func(raw map[string]json.RawMessage) error {
					for k, v := range fields {
						raw[k] = v
					}
					return nil
				}))
				input := ProviderInput{Name: providerName, Kind: llm.ProviderOpenAI, APIKey: "test-new-9876"}
				must(t, app.s.Settings().SaveProvider(ctx, input))
				saved, err := app.s.deps.Secrets.Read()
				must(t, err)
				for k, v := range fields {
					if string(saved[k]) != string(v) {
						t.Fatalf("写入服务商配置改变了 %s 段", k)
					}
				}
				view, err := app.s.Settings().View(ctx)
				must(t, err)
				data, err := json.Marshal(view)
				must(t, err)
				if strings.Contains(string(data), input.APIKey) || view.Providers[0].KeyHint != "••••9876" {
					t.Fatal("服务商设置的密钥回显不正确")
				}
			} else {
				if err := app.s.Settings().RetryConnection(ctx, providerName, ""); err == nil || len(model.Requests()) != 2 {
					t.Fatalf("失败的连接测试应只发送一次，得到 %v", err)
				}
				if pending, _ := app.cards.card(providerCardKey(providerName)); pending.Kind == "" {
					t.Fatal("失败的连接测试撤掉了卡片")
				}
				must(t, app.s.Settings().RetryConnection(ctx, providerName, ""))
				sent := model.Requests()
				if len(sent) != 3 || sent[2].MaxTokens != 1 || sent[2].Model != mainModel {
					t.Fatalf("连接测试的请求不正确，累计 %d 次", len(sent))
				}
			}
			if pending, count := app.cards.card(providerCardKey(providerName)); pending.Kind != "" || count != 1 {
				t.Fatalf("恢复后卡片 %+v，累计创建 %d 张", pending, count)
			}
			if task, err := app.db.TaskByID(ctx, first.ID); err != nil || task.State != "queued" {
				t.Fatalf("恢复后的队列状态 %s，错误 %v", task.State, err)
			}
			close(gate)
			select {
			case err := <-completed:
				must(t, err)
			case <-time.After(5 * time.Second):
				t.Fatal("队列未完成被拦截任务")
			}
			wait, cancel := context.WithTimeout(ctx, 5*time.Second)
			defer cancel()
			for {
				task, err := app.db.TaskByID(wait, late.ID)
				must(t, err)
				if task.State == "queued" {
					break
				}
				time.Sleep(10 * time.Millisecond)
			}
		})
	}
}

func TestCanceledRequestKeepsUsageAndOldSettings(t *testing.T) {
	started := make(chan struct{})
	never := make(chan struct{})
	old := faux.New(faux.Step{
		Deltas: []string{"⟦NA", "ME_1⟧。还没结束"}, Wait: never,
		Usage: llm.TokenUsage{Reported: true, InputTokens: 100, OutputTokens: 10},
	})
	next := faux.New(faux.Step{Deltas: []string{"新模型。"}, Usage: llm.TokenUsage{Reported: true, InputTokens: 100}})
	app := newTestApp(t, map[string]*faux.Provider{providerName: old, spareModel.Provider: next})
	ctx := t.Context()
	must(t, app.db.Registry(app.s.deps.Sealer).Put(ctx, "name", canaryName, "test"))
	settings := app.s.Settings()

	req := modelRequest(llm.TaskReadWeb, "trace-cancel")
	req.Call.SystemPrompt = canaryName
	var spoken []string
	req.Call.OnSentence = func(sentence llm.Sentence) error {
		spoken = append(spoken, sentence.Text)
		if len(spoken) == 1 {
			close(started)
		}
		return sentence.RestoreError
	}
	type outcome struct {
		result Result
		err    error
	}
	entered, cancel := context.WithCancel(ctx)
	defer cancel()
	done := make(chan outcome, 1)
	go func() {
		answer, err := app.s.Call(entered, req)
		done <- outcome{answer, err}
	}()
	select {
	case <-started:
	case <-time.After(5 * time.Second):
		t.Fatal("没有发出请求")
	}
	must(t, settings.SetTier(ctx, llm.TierFast, spareModel))
	cancel()
	select {
	case got := <-done:
		if !errors.Is(got.err, context.Canceled) || got.result.Usage.InputTokens != 100 || got.result.Model != mainModel {
			t.Fatalf("取消后应保留原模型的用量，得到 %+v", got)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("取消没有结束调用")
	}
	if !reflect.DeepEqual(spoken, []string{canaryName + "。"}) {
		t.Fatalf("分句还原不正确 %q", spoken)
	}
	if input, rows := app.usage(t, req.Call.TraceID); input != 100 || rows != 1 {
		t.Fatalf("取消的请求写入 %d 行，输入 token 合计 %d", rows, input)
	}
	answer, err := app.s.Call(ctx, modelRequest(llm.TaskReadWeb, "trace-new-settings"))
	must(t, err)
	if answer.Model != spareModel || answer.Usage.InputTokens != 100 {
		t.Fatalf("下一次调用未采用修改后的档位 %+v", answer)
	}
}

func TestMaskToolArguments(t *testing.T) {
	app := newTestApp(t, nil)
	ctx := t.Context()
	must(t, app.db.Registry(app.s.deps.Sealer).Put(ctx, "name", canaryName, "test"))
	session, err := app.s.Session(ctx, redact.Scope{Kind: redact.ScopeTask, ID: 1})
	must(t, err)
	for _, tc := range []struct{ input, want string }{
		{`{"金丝雀甲" : ["\u91d1丝雀甲", {"name":"金丝雀甲"}], "id":9007199254740993}`, `{"金丝雀甲" : ["⟦NAME_1⟧", {"name":"⟦NAME_1⟧"}], "id":9007199254740993}`},
		{`{"name":"金丝雀甲"`, `{"name":"金丝雀甲"`},
		{`{"n":1e+12,"ok":true}`, `{"n":1e+12,"ok":true}`},
	} {
		original := &llm.ToolCall{Arguments: tc.input}
		req := llm.CallRequest{Messages: []llm.Message{{Role: llm.RoleAssistant, Parts: []llm.Part{{ToolCall: original}}}}}
		must(t, maskRequest(ctx, session, &req))
		if got := req.Messages[0].Parts[0].ToolCall.Arguments; got != tc.want || original.Arguments != tc.input {
			t.Errorf("%s 改为 %s，原值 %s", tc.input, got, original.Arguments)
		}
	}
}
