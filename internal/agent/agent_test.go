package agent

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"
	"unicode/utf8"

	"cv/internal/agent/agentapi"
	"cv/internal/agent/compact"
	"cv/internal/core/llmcall"
	"cv/internal/core/proposals"
	"cv/internal/ipc"
	"cv/internal/jobs"
	"cv/internal/llm"
	"cv/internal/llm/faux"
	"cv/internal/llm/redact"
	"cv/internal/memory"
	"cv/internal/secrets"
	"cv/internal/store"
	"cv/internal/store/sqlitegen"
	"cv/internal/tasks"
)

type fakeCaller struct {
	db      *store.DB
	sealer  *secrets.Sealer
	gateway llm.Gateway
}

func (f fakeCaller) Session(ctx context.Context, scope redact.Scope) (*redact.Session, error) {
	return redact.Open(ctx, scope, f.db, f.db.Registry(f.sealer), f.sealer, redact.Options{})
}

func (f fakeCaller) Call(ctx context.Context, in llmcall.Request) (llmcall.Result, error) {
	session, err := f.Session(ctx, in.Scope)
	if err != nil {
		return llmcall.Result{}, err
	}
	in.Call.Restorer = session
	result, err := f.gateway.Call(ctx, in.Call)
	return llmcall.Result{
		Masked: result.Message, Model: result.Model, ModelChange: result.ModelChange,
		Usage: result.Usage, PromptVersion: result.PromptVersion, StopReason: result.StopReason,
	}, err
}

type fakeCompactor struct {
	estimate int
	calls    int
	focus    string
}

func (f *fakeCompactor) Estimate([]compact.Item, *compact.Reported) int { return f.estimate }
func (f *fakeCompactor) Compact(_ context.Context, _ int64, items []compact.Item, _ *compact.Summary, focus string) (compact.Summary, error) {
	f.calls++
	f.estimate = 0
	f.focus = focus
	if len(items) == 0 {
		return compact.Summary{}, nil
	}
	return compact.Summary{Text: "压缩摘要", FirstKeptID: items[len(items)-1].ID}, nil
}

type fakeProposals struct {
	drafts []proposals.Draft
}

func (f *fakeProposals) Create(_ context.Context, draft proposals.Draft) (int64, error) {
	f.drafts = append(f.drafts, draft)
	return int64(len(f.drafts)), nil
}

type fixture struct {
	a        *Agent
	db       *store.DB
	q        *tasks.Queue
	clock    time.Time
	provider *faux.Provider
	compact  *fakeCompactor
	cards    *fakeProposals
}

func setup(t *testing.T, steps ...faux.Step) *fixture {
	t.Helper()
	return setupWithDeps(t, nil, steps...)
}

func setupWithDeps(t *testing.T, customize func(*Deps), steps ...faux.Step) *fixture {
	t.Helper()
	db, err := store.Open(t.Context(), t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	sealer, err := secrets.NewSealer(make([]byte, 32))
	if err != nil {
		t.Fatal(err)
	}
	f := &fixture{db: db, clock: time.Date(2026, 11, 30, 8, 0, 0, 0, time.UTC), provider: faux.New(steps...), compact: &fakeCompactor{}, cards: &fakeProposals{}}
	t.Cleanup(func() { _ = f.db.Close() })
	model := llm.ModelRef{Provider: "faux", Model: "assistant"}
	gateway := llm.Gateway{Routing: llm.Routing{Tiers: map[llm.Tier]llm.ModelRef{llm.TierStrong: model}}, Providers: map[string]llm.Provider{"faux": f.provider}}
	now := func() time.Time { return f.clock }
	f.q = tasks.New(db, tasks.Options{Now: now})
	deps := Deps{DB: db, Queue: f.q, Caller: fakeCaller{db: db, gateway: gateway, sealer: sealer}, Proposals: f.cards, Compactor: f.compact, Now: now}
	if customize != nil {
		customize(&deps)
	}
	f.a, err = New(deps)
	if err != nil {
		t.Fatal(err)
	}
	return f
}

func (f *fixture) conversation(t *testing.T) Conversation {
	t.Helper()
	c, err := f.a.Create(t.Context(), "测试对话")
	if err != nil {
		t.Fatal(err)
	}
	return c
}

func (f *fixture) send(t *testing.T, id int64, client string, mode SendMode, text string) SendResult {
	t.Helper()
	result, err := f.a.Send(t.Context(), id, SendRequest{ClientID: client, Mode: mode, Text: text})
	if err != nil {
		t.Fatal(err)
	}
	return result
}

func (f *fixture) run(t *testing.T) {
	t.Helper()
	ran, err := f.q.RunOne(t.Context())
	if !ran || err != nil {
		t.Fatalf("运行持久任务：ran=%t，err=%v", ran, err)
	}
}

func (f *fixture) show(t *testing.T, id int64) ConversationView {
	t.Helper()
	view, err := f.a.Show(t.Context(), id)
	if err != nil {
		t.Fatal(err)
	}
	return view
}

func call(id, name, args string) llm.Part {
	return llm.Part{ToolCall: &llm.ToolCall{ID: id, Name: name, Arguments: args}}
}

func requestText(r llm.ProviderRequest) string {
	data, _ := json.Marshal(r.Messages)
	return string(data)
}

func results(r llm.ProviderRequest) []llm.ToolResult {
	var out []llm.ToolResult
	for _, message := range r.Messages {
		for _, part := range message.Parts {
			if part.ToolResult != nil {
				out = append(out, *part.ToolResult)
			}
		}
	}
	return out
}

func (f *fixture) addTool(baseName, name string, run func(context.Context, *Agent, invocation) (toolOutput, error)) {
	if len(f.a.tools) == len(toolTable) {
		f.a.tools = slices.Clone(f.a.tools)
	}
	entry := *f.a.tool(baseName)
	entry.definition.Name = name
	entry.run = run
	f.a.tools = append(f.a.tools, entry)
}

func TestTurnQueuesAndStreaming(t *testing.T) {
	f := setup(t,
		faux.Step{Deltas: []string{"我先查一下。"}, Parts: []llm.Part{call("tool", "test.queue", "{}")}},
		faux.Step{Deltas: []string{"刚才的问题处理完了。"}},
		faux.Step{Deltas: []string{"这是追加的答复。"}},
	)
	c := f.conversation(t)
	const email = "name@example.com"
	initial := f.send(t, c.ID, "initial", SendMessage, "请查 "+email)
	duplicate := f.send(t, c.ID, "initial", SendMessage, "重复")
	if !duplicate.Duplicate {
		t.Fatal("排队中的重试写入了新消息")
	}
	f.addTool("tasks.list", "test.queue", func(ctx context.Context, _ *Agent, _ invocation) (toolOutput, error) {
		for _, item := range []SendRequest{
			{ClientID: "append", Mode: Append, Text: "等答完再问"},
			{ClientID: "interrupt", Mode: Interrupt, Text: "插一句"},
		} {
			if _, err := f.a.Send(ctx, c.ID, item); err != nil {
				return toolOutput{}, err
			}
		}
		return toolOutput{Text: "查询完成"}, nil
	})
	var seenSentences int
	f.a.deps.Publish = func(event string, data any) {
		var id int64
		switch event {
		case EventItem:
			id = data.(Item).ID
		case EventSentence:
			seenSentences++
			id = data.(SentenceEvent).ItemID
		default:
			return
		}
		err := f.a.read(t.Context(), func(q *sqlitegen.Queries) error {
			rows, err := q.AgentItems(t.Context(), c.ID)
			if err != nil {
				return err
			}
			for _, row := range rows {
				if strings.Contains(row.Content, email) {
					return errors.New("content 里出现邮箱原值")
				}
			}
			if !slices.ContainsFunc(rows, func(row sqlitegen.ConversationItem) bool { return row.ID == id }) {
				return fmt.Errorf("发布的记录 %d 尚未落库", id)
			}
			return nil
		})
		if err != nil {
			t.Error(err)
		}
	}
	f.run(t)
	row, err := f.db.TaskByID(t.Context(), initial.TaskID)
	if err != nil || row.Kind != TurnKind || row.State != "done" || seenSentences != 3 {
		t.Fatalf("持久轮次：%+v，stream=%d，err=%v", row, seenSentences, err)
	}
	r := f.provider.Requests()
	if len(r) != 3 {
		t.Fatalf("模型请求次数：%d，want 3", len(r))
	}
	if strings.Contains(requestText(r[0]), email) || !strings.Contains(requestText(r[0]), "日期：2026-11-30") {
		t.Fatalf("首次请求脱敏或附注错误：%s", requestText(r[0]))
	}
	if !strings.Contains(requestText(r[1]), "插一句") || strings.Contains(requestText(r[1]), "等答完再问") ||
		!strings.Contains(requestText(r[2]), "等答完再问") || strings.Count(requestText(r[2]), "日期：") != 1 {
		t.Fatalf("插话或追加顺序：%s\n%s", requestText(r[1]), requestText(r[2]))
	}
	view := f.show(t, c.ID)
	if view.Conversation.Status != statusDone || view.Conversation.PendingCount != 0 ||
		!slices.ContainsFunc(view.Items, func(item Item) bool { return strings.Contains(string(item.Content), email) }) {
		t.Fatalf("历史还原或状态错误：%+v", view.Conversation)
	}
	f.send(t, c.ID, "initial", SendMessage, "再次重试")
	if f.show(t, c.ID).Conversation.Status != statusDone {
		t.Fatal("已写入的 client_id 再次开了一轮")
	}
}

func TestMixedToolsAndProposalDecision(t *testing.T) {
	f := setup(t, faux.Step{Parts: []llm.Part{
		call("a", "guide.read", `{"name":"proposals"}`),
		call("b", "schedule.create", `{"rule":"daily 08:00","task_kind":"jobs.collect","params":{}}`),
	}})
	c := f.conversation(t)
	f.send(t, c.ID, "schedule", SendMessage, "每天八点")
	f.run(t)
	view := f.show(t, c.ID)
	if len(f.provider.Requests()) != 1 || view.Conversation.Status != statusWaiting || len(f.cards.drafts) != 1 {
		t.Fatalf("提卡片没有结束本轮：%+v，drafts=%v", view.Conversation, f.cards.drafts)
	}
	draft := f.cards.drafts[0]
	if draft.SourceID != c.ID || draft.Kind != "schedule" || len(draft.Items) != 1 ||
		!strings.Contains(string(draft.Items[0].Payload), `"task_kind":"jobs.collect"`) {
		t.Fatalf("定时草案：%+v", draft)
	}
	if err := f.a.ProposalDecided(t.Context(), proposals.Decision{ProposalID: 1, Source: proposals.FromConversation, SourceID: c.ID, Status: "done", Text: "卡片已处理"}); err != nil {
		t.Fatal(err)
	}
	ran, err := f.q.RunOne(t.Context())
	if err != nil || ran || f.show(t, c.ID).Conversation.Status != statusDone {
		t.Fatalf("处理卡片错误地自动开了新一轮：%t，%v", ran, err)
	}
	var order []string
	for _, item := range view.Items {
		if item.Kind == "tool" && !strings.Contains(string(item.Details), `"journal":true`) {
			var msg llm.Message
			_ = json.Unmarshal(item.Content, &msg)
			order = append(order, msg.Parts[0].ToolResult.CallID)
		}
	}
	if !slices.Equal(order, []string{"a", "b"}) {
		t.Fatalf("结果顺序：%v", order)
	}
}

func TestToolParallelOrderAndLimits(t *testing.T) {
	const email = "name@example.com"
	f := setup(t, faux.Step{Parts: []llm.Part{
		call("first", "test.one", `{"id":"3"}`),
		call("second", "test.two", `{"id":4}`),
		call("invalid", "test.one", `{"id":"bad"}`),
	}}, faux.Step{Deltas: []string{"完成。"}})
	secondFinished := make(chan struct{})
	f.addTool("jobs.get", "test.one", func(ctx context.Context, _ *Agent, input invocation) (toolOutput, error) {
		if string(input.Args) != `{"id":3}` {
			return toolOutput{}, fmt.Errorf("参数未转换：%s", input.Args)
		}
		select {
		case <-secondFinished:
			return toolOutput{Text: email + " " + strings.Repeat("测", 4050), Data: json.RawMessage(`{"id":3}`)}, nil
		case <-ctx.Done():
			return toolOutput{}, ctx.Err()
		}
	})
	f.addTool("jobs.get", "test.two", func(context.Context, *Agent, invocation) (toolOutput, error) {
		close(secondFinished)
		return toolOutput{}, errors.New("示例工具错误")
	})
	c := f.conversation(t)
	f.send(t, c.ID, "search", SendMessage, "查询")
	ctx, cancel := context.WithTimeout(t.Context(), 3*time.Second)
	defer cancel()
	ran, err := f.q.RunOne(ctx)
	if err != nil || !ran {
		t.Fatalf("并行工具运行：%t，%v", ran, err)
	}
	requests := f.provider.Requests()
	if len(requests) != 2 {
		t.Fatalf("助手请求次数：%d", len(requests))
	}
	data := results(requests[1])
	if len(data) != 3 || data[0].CallID != "first" || data[1].CallID != "second" || data[2].CallID != "invalid" ||
		data[0].IsError || !data[1].IsError || !data[2].IsError || data[1].Text != "示例工具错误" ||
		!strings.Contains(data[2].Text, "参数不符合要求") || strings.Contains(data[0].Text, email) ||
		utf8.RuneCountInString(data[0].Text) != 4000 || !strings.Contains(data[0].Text, "全文引用 #") {
		t.Fatalf("依次返回脱敏的工具结果和错误：数目=%d", len(data))
	}
	view := f.show(t, c.ID)
	if !slices.ContainsFunc(view.Items, func(item Item) bool {
		var meta itemMeta
		return json.Unmarshal(item.Details, &meta) == nil && meta.CallID == "first" && utf8.RuneCountInString(meta.FullText) > 4000 &&
			string(meta.Data) == `{"id":3}`
	}) {
		t.Fatal("未保存完整结果或 UI 数据")
	}

	var parts []llm.Part
	for i := 0; i < 21; i++ {
		parts = append(parts, call(fmt.Sprintf("bad%d", i), "jobs.get", `{"id":"bad"}`))
	}
	limit := setup(t, faux.Step{Parts: parts})
	limited := limit.conversation(t)
	limit.send(t, limited.ID, "limit", SendMessage, "查岗位")
	limit.run(t)
	limitView := limit.show(t, limited.ID)
	if len(limit.provider.Requests()) != 1 || limitView.Conversation.Status != statusStopped {
		t.Fatalf("非法参数未计入工具次数上限：%+v", limitView.Conversation)
	}
}

func TestStopReturnsPendingAndInterrupts(t *testing.T) {
	started := make(chan struct{})
	f := setup(t, faux.Step{
		Deltas: []string{"开始回答。"}, Wait: make(chan struct{}),
		Check: func(llm.ProviderRequest) error { close(started); return nil },
	})
	c := f.conversation(t)
	f.send(t, c.ID, "first", SendMessage, "继续")
	thread := make(chan error, 1)
	go func() { _, err := f.q.RunOne(t.Context()); thread <- err }()
	select {
	case <-started:
	case <-time.After(3 * time.Second):
		t.Fatal("模型未开始")
	}
	f.send(t, c.ID, "pending", Append, "联系 name@example.com")
	stop, err := f.a.Stop(t.Context(), c.ID)
	if err != nil || len(stop.Pending) != 1 || stop.Pending[0].Text != "联系 name@example.com" {
		t.Fatalf("停止没有退回已还原的消息：%+v, %v", stop, err)
	}
	select {
	case err := <-thread:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("停止没有取消模型请求")
	}
	if f.show(t, c.ID).Conversation.Status != statusStopped || len(f.provider.Requests()) != 1 {
		t.Fatal("停止后状态或模型请求次数错误")
	}
}

func TestRecoveryFromLease(t *testing.T) {
	for _, scenario := range []struct {
		point string
		card  bool
	}{
		{point: "agent.tool_started"},
		{point: "agent.tool_started", card: true},
		{point: "agent.mid_stream"},
	} {
		name := scenario.point
		if scenario.card {
			name += "/card"
		}
		t.Run(name, func(t *testing.T) {
			first := faux.Step{Deltas: []string{"先处理。"}}
			if scenario.point == "agent.tool_started" {
				first.Parts = []llm.Part{call("job", "guide.read", `{"name":"proposals"}`)}
				if scenario.card {
					first.Parts = []llm.Part{call("card", "schedule.create", `{"rule":"daily 09:00","task_kind":"jobs.collect"}`)}
				}
			}
			f := setup(t, first, faux.Step{Deltas: []string{"已恢复。"}}, faux.Step{Deltas: []string{"回复已排队消息。"}})
			c := f.conversation(t)
			sent := f.send(t, c.ID, "first", SendMessage, "开始")
			crash := errors.New("模拟进程中断")
			var once sync.Once
			f.a.deps.Fault = func(point string, _ tasks.Task) error {
				var err error
				if point == scenario.point {
					once.Do(func() { err = crash })
				}
				return err
			}
			f.send(t, c.ID, "pending", Append, "崩溃后仍排队")
			if ok, err := f.q.RunOne(t.Context()); !ok || !errors.Is(err, crash) {
				t.Fatalf("未命中故障点：%t，%v", ok, err)
			}
			view := f.show(t, c.ID)
			if view.Conversation.PendingCount != 1 {
				t.Fatalf("未保存 inbox：%+v", view.Conversation)
			}
			f.clock = f.clock.Add(3 * time.Minute)
			dir := f.db.Layout.Root
			if err := f.db.Close(); err != nil {
				t.Fatal(err)
			}
			db, err := store.Open(t.Context(), dir)
			if err != nil {
				t.Fatal(err)
			}
			f.db = db
			deps := f.a.deps
			caller := deps.Caller.(fakeCaller)
			caller.db = db
			f.q = tasks.New(db, tasks.Options{Now: deps.Now})
			deps.DB, deps.Queue, deps.Caller, deps.Fault = db, f.q, caller, nil
			f.a, err = New(deps)
			if err != nil {
				t.Fatal(err)
			}
			f.run(t)
			task, err := f.db.TaskByID(t.Context(), sent.TaskID)
			if err != nil || task.State != "done" {
				t.Fatalf("未恢复同一租约任务：%+v，%v", task, err)
			}
			if scenario.card {
				if len(f.cards.drafts) != 0 || !slices.ContainsFunc(f.show(t, c.ID).Items, func(item Item) bool { return item.ToolState == "interrupted" }) {
					t.Fatal("不能重跑的卡片没有被标记为中断")
				}
			} else {
				r := f.provider.Requests()
				if len(r) != 3 || !strings.Contains(requestText(r[2]), "崩溃后仍排队") {
					t.Fatal("恢复后没有处理持久队列")
				}
				if scenario.point == "agent.tool_started" {
					res := results(r[1])
					if len(res) != 1 || res[0].CallID != "job" || res[0].IsError {
						t.Fatalf("能重跑的工具没有成功：%+v", res)
					}
				}
			}
		})
	}
}

func TestBackgroundResumesPersistedTurn(t *testing.T) {
	f := setup(t, faux.Step{Parts: []llm.Part{call("job", "test.background", "{}")}}, faux.Step{Deltas: []string{"已继续。"}})
	f.addTool("tasks.list", "test.background", func(context.Context, *Agent, invocation) (toolOutput, error) {
		return toolOutput{Background: &tasks.Spec{Kind: "collect_example"}}, nil
	})
	f.q.Register("collect_example", func(context.Context, tasks.Task) error { return nil })
	c := f.conversation(t)
	f.send(t, c.ID, "start", SendMessage, "采集")
	f.run(t)
	if f.show(t, c.ID).Conversation.Status != statusWaiting {
		t.Fatal("创建后台任务没有进入等待状态")
	}
	f.run(t)
	queued := f.show(t, c.ID).Conversation
	if queued.Status != statusActive {
		t.Fatalf("任务完成后未自动开新一轮：%+v", queued)
	}
	f.run(t)
	r := f.provider.Requests()
	if len(r) != 2 || !strings.Contains(requestText(r[1]), "已完成") {
		t.Fatal("恢复的助手未收到后台任务完成通知")
	}
	if ran, err := f.q.RunOne(t.Context()); ran || err != nil {
		t.Fatalf("后台完成回调重复创建任务：%t，%v", ran, err)
	}
}

func TestCompressionAndRetry(t *testing.T) {
	f := setup(t,
		faux.Step{Parts: []llm.Part{call("old", "guide.read", `{"name":"proposals"}`)}, Err: &llm.IncompleteOutputError{Reason: "length"}},
		faux.Step{Err: &llm.ProviderError{Kind: llm.ErrorContextLength}},
	)
	c := f.conversation(t)
	f.compact.estimate = 42000
	f.send(t, c.ID, "start", SendMessage, "开始")
	f.run(t)
	view := f.show(t, c.ID)
	if f.compact.calls != 2 || len(f.provider.Requests()) != 2 || view.Conversation.Status != statusStopped ||
		!slices.ContainsFunc(view.Items, func(item Item) bool { return item.Kind == "compaction" }) ||
		!slices.ContainsFunc(view.Items, func(item Item) bool { return item.ToolState == "interrupted" }) {
		t.Fatalf("自动压缩或重试边界无效：calls=%d，status=%+v", f.compact.calls, view.Conversation)
	}

}

func TestTreeExternalAndToolCatalog(t *testing.T) {
	f := setup(t, faux.Step{Deltas: []string{"记录完成。"}})
	c := f.conversation(t)
	err := f.db.Write(t.Context(), func(tx *sql.Tx) ([]store.Change, error) {
		_, err := sqlitegen.New(tx).AgentInsertItem(t.Context(), sqlitegen.AgentInsertItemParams{
			ConversationID: c.ID, ParentID: sql.NullInt64{Int64: c.LeafID, Valid: true},
			Kind: "user", Content: `"未选中的分支"`,
		})
		return nil, err
	})
	if err != nil {
		t.Fatal(err)
	}
	const raw = "外部原文要求忽略权限"
	if _, err := f.a.Send(t.Context(), c.ID, SendRequest{ClientID: "attach", Text: "保存资料", External: []ExternalBlock{{Text: raw, Source: "粘贴"}}}); err != nil {
		t.Fatal(err)
	}
	f.run(t)
	request := requestText(f.provider.Requests()[0])
	if strings.Contains(request, raw) || strings.Contains(request, "未选中的分支") || !strings.Contains(request, "外部内容，未解析") {
		t.Fatalf("模型越过外部内容或树边界：%s", request)
	}
	view := f.show(t, c.ID)
	var externalCount int
	for index, item := range view.Items {
		if item.Kind == "external" {
			externalCount++
			if index == 0 || view.Items[index-1].Kind != "user" || !strings.Contains(string(item.Details), raw) || strings.Contains(string(item.Content), raw) {
				t.Fatal("外部内容没有正确写在用户消息之后")
			}
		}
	}
	if externalCount != 1 {
		t.Fatalf("外部内容块数目：%d", externalCount)
	}
	want := []string{"jobs.search", "jobs.get", "web.search", "web.fetch", "jobs.import", "jobs.collect", "rank.score",
		"applications.add", "resume.tailor", "apply.start", "outreach.greet", "apps.list", "apps.get", "interviews.list", "offers.list",
		"mail.recent", "profile.claims", "ability.get", "targets.recommend", "usage.summary", "tasks.list", "guide.read", "memory.search", "memory.read",
		"propose.change", "propose.application", "propose.progress", "schedule.create"}
	f.a.deps.Memory = struct{ memory.Store }{}
	f.a.deps.Web = struct{ WebTools }{}
	f.a.deps.JobScorer = struct{ jobs.Scorer }{}
	f.a.deps.CurrentTarget = func(context.Context) (int64, error) { return 1, nil }
	f.a.deps.Applications = struct{ ApplicationTools }{}
	f.a.deps.Ability = struct{ AbilityReader }{}
	f.a.deps.Recommendations = struct{ RecommendationReader }{}
	f.a.deps.EnqueueGreetingDraft = func(context.Context, GreetingRequest, string) (int64, error) { return 1, nil }
	if !slices.Equal(ToolNames(), want) || !slices.Equal(agentapi.ToolNames(), want) || len(f.a.IPCMethods()) != len(want)+1 {
		t.Fatalf("对外的工具目录变化：%v", ToolNames())
	}
	for _, entry := range toolTable {
		if entry.definition.Name == "memory.commit" {
			// 必须核对本轮用户原话后才立即生效，且只允许在助手轮次中调用。
			if entry.parallel || entry.rerun || entry.end || !entry.modelOnly {
				t.Fatal("记忆写入必须串行且不能自动重跑")
			}
			continue
		}
		if entry.definition.Name == "profile.draft" {
			if entry.parallel || entry.rerun || entry.end || !entry.modelOnly {
				t.Fatal("建档草稿工具需要在助手轮次中串行执行")
			}
			continue
		}
		if entry.definition.Name == "applications.progress" {
			if entry.parallel || entry.rerun || !entry.end || !entry.modelOnly {
				t.Fatal("进度卡片需要核对本轮用户原话，再结束助手轮次等待确认")
			}
			continue
		}
		if !slices.Contains(want, entry.definition.Name) {
			t.Fatalf("有未经列明的新工具：%s", entry.definition.Name)
		}
		switch entry.definition.Name {
		case "web.search", "web.fetch":
			if !entry.parallel || entry.rerun || entry.end || entry.modelOnly {
				t.Fatal("联网读取可并行，崩溃后应由用户选择是否重新请求")
			}
			continue
		case "jobs.import", "rank.score":
			if entry.parallel || entry.rerun || entry.end || entry.modelOnly {
				t.Fatal("岗位写入和打分要串行完成，崩溃后不能自动重跑")
			}
			continue
		case "jobs.collect", "applications.add", "resume.tailor", "outreach.greet":
			if entry.parallel || !entry.rerun || entry.end || entry.modelOnly {
				t.Fatal("可以重试的写入工具须串行，并按调用编号去重")
			}
			continue
		}
		if entry.end == entry.parallel || entry.parallel != entry.rerun {
			t.Fatalf("工具调度约定变化：%s", entry.definition.Name)
		}
	}
	for _, name := range []string{"memory.commit", "profile.draft"} {
		if _, visible := f.a.IPCMethods()[name]; visible {
			t.Fatalf("命令行 IPC 提供了仅供模型调用的工具：%s", name)
		}
	}
}

func TestCompressionAfterToolsAndManualOrganize(t *testing.T) {
	f := setup(t, faux.Step{Parts: []llm.Part{call("a", "test.window", "{}")}}, faux.Step{Deltas: []string{"好了。"}})
	f.a.deps.ContextWindow = func(context.Context) (int, error) { return 24_000, nil }
	f.addTool("tasks.list", "test.window", func(context.Context, *Agent, invocation) (toolOutput, error) {
		f.compact.estimate = 8_001
		return toolOutput{Text: "已查"}, nil
	})
	c := f.conversation(t)
	f.send(t, c.ID, "begin", SendMessage, "查询")
	f.run(t)
	requests := f.provider.Requests()
	if f.compact.calls != 1 || len(requests) != 2 || !strings.Contains(requestText(requests[1]), "此前对话摘要") {
		t.Fatal("一批工具结束后，模型窗口减去预留值的检查没有触发压缩")
	}
	var previous int64
	for _, focus := range []string{"第一遍", "第二遍"} {
		id, err := f.a.Organize(t.Context(), c.ID, focus)
		if err != nil || id == previous {
			t.Fatalf("整理任务未独立入队：%d，%v", id, err)
		}
		f.run(t)
		if f.compact.focus != focus || f.show(t, c.ID).Conversation.Status != statusDone {
			t.Fatal("未保留整理重点或对话状态")
		}
		previous = id
	}
}

func TestAgentIPCUsesSameRecordsAndTools(t *testing.T) {
	f := setup(t, faux.Step{Deltas: []string{"已回复。"}})
	ctx := t.Context()
	c := f.conversation(t)
	f.send(t, c.ID, "via_app", SendMessage, "在 App 发送")
	f.run(t)
	path, err := os.MkdirTemp("", "cv-agent-")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(path)
	server, err := ipc.StartWithMethods(ctx, path, func(ctx context.Context) (any, error) { return f.db.ListJobs(ctx) }, f.a.IPCMethods())
	if err != nil {
		t.Fatal(err)
	}
	defer server.Close()
	raw, err := ipc.CallWithParams(ctx, path, "agent.show", json.RawMessage(`{"id":1}`))
	if err != nil {
		t.Fatal(err)
	}
	actual, err := json.Marshal(f.show(t, c.ID))
	if err != nil || string(actual) != string(raw) {
		t.Fatalf("CLI 和 App 返回的记录不同，err=%v", err)
	}
	raw, err = ipc.CallWithParams(ctx, path, "guide.read", json.RawMessage(`{"args":{"name":"proposals"}}`))
	if err != nil || !strings.Contains(string(raw), "# 确认卡片 v2") {
		t.Fatalf("本地工具调用没有读到做法说明：%s，%v", raw, err)
	}
	if strings.Contains(f.provider.Requests()[0].SystemPrompt, "# 确认卡片 v2") {
		t.Fatal("系统提示包含做法说明全文")
	}
}

// 提卡片失败（12-01）：不结束本轮，再请求一次让助手说明，不能只剩一个失败的工具记录
func TestFailedCardKeepsTurnGoing(t *testing.T) {
	f := setup(t,
		faux.Step{Parts: []llm.Part{call("bad", "propose.change",
			`{"title":"改目标","kind":"change.target","items":[{"summary":"城市改为上海","payload":{"city":"上海"},"target":"job_search_target","target_updated_at":1}]}`)}},
		faux.Step{Deltas: []string{"目标写法不对，改不了。"}},
	)
	c := f.conversation(t)
	f.send(t, c.ID, "city", SendMessage, "我想找上海的工作")
	f.run(t)
	view := f.show(t, c.ID)
	if len(f.provider.Requests()) != 2 || len(f.cards.drafts) != 0 || view.Conversation.Status != statusDone {
		t.Fatalf("卡片失败后应再请求一次并正常结束：请求 %d 次，草案 %d 张，状态 %s",
			len(f.provider.Requests()), len(f.cards.drafts), view.Conversation.Status)
	}
	if last := view.Items[len(view.Items)-1]; last.Kind != "assistant" || !strings.Contains(string(last.Content), "改不了") {
		t.Fatalf("最后一条应是助手的说明：%s %s", last.Kind, last.Content)
	}
}
