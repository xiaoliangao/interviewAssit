package rank

import (
	"context"
	"encoding/json"
	"errors"
	"testing"
	"time"

	"cv/internal/core/llmcall"
	"cv/internal/core/proposals"
	"cv/internal/jobs"
	"cv/internal/llm"
	"cv/internal/llm/faux"
	"cv/internal/secrets"
	"cv/internal/tasks"
)

type budgetCards struct{ card proposals.Draft }

func (c *budgetCards) Create(_ context.Context, draft proposals.Draft) (int64, error) {
	c.card = draft
	return 1, nil
}
func (c *budgetCards) Withdraw(context.Context, string) error { return nil }

type inspectCaller struct {
	llmcall.Caller
	calls []llmcall.Request
	err   error
}

func (c *inspectCaller) Call(ctx context.Context, req llmcall.Request) (llmcall.Result, error) {
	c.calls = append(c.calls, req)
	reply, err := c.Caller.Call(ctx, req)
	c.err = err
	return reply, err
}

func TestRankTaskUsesFastTierAndMonthlyAccounting(t *testing.T) {
	f := newFixture(t)
	ctx := t.Context()
	usage := llm.TokenUsage{Reported: true, InputTokens: 100}
	backend := faux.New(
		faux.Step{Deltas: []string{`{"skills":{"value":["Go"],"quote":"熟练 Go"}}`}, Usage: usage},
		faux.Step{Deltas: []string{`{"dimensions":{"skills":{"score":80,"claims":["E05"],"quote":"熟练 Go"}}}`}, Usage: usage},
	)
	file, err := secrets.Open(f.db.Layout.Root)
	must(t, err)
	cards := &budgetCards{}
	core, err := llmcall.New(llmcall.Deps{
		DB: f.db, Secrets: file, Sealer: f.model.sealer, Proposals: cards, Withdrawer: cards,
		Queue: f.queue, Now: func() time.Time { return f.now },
		Providers: func(string, llm.ProviderConfig) (llm.Provider, error) { return backend, nil },
	})
	must(t, err)
	t.Cleanup(core.Close)
	settings := core.Settings()
	must(t, settings.SaveProvider(ctx, llmcall.ProviderInput{Name: testModel.Provider, Kind: llm.ProviderOpenAI, APIKey: "test-key-1234"}))
	must(t, settings.SetTier(ctx, llm.TierFast, testModel))
	must(t, settings.SetPrice(ctx, testModel, &llm.Price{Currency: "CNY", InputMicroPerMillion: 1_000_000}))
	must(t, settings.SetMonthlyBudget(ctx, .0002))
	caller := &inspectCaller{Caller: core}
	f.s.caller = caller

	f.addJob(t, 1, jobs.Full, "熟练 Go", nil, "open")
	f.addJob(t, 2, jobs.Full, "熟练 Rust", nil, "open")
	task, err := f.queue.Enqueue(ctx, tasks.Spec{Kind: jobs.RankTask, Params: json.RawMessage(`{"job_ids":[1,2],"target_id":1}`)})
	must(t, err)
	ran, err := f.queue.RunOne(ctx)
	must(t, err)
	state, err := f.db.TaskByID(ctx, task.ID)
	must(t, err)
	if !ran || state.State != "waiting_user" || !errors.Is(caller.err, llmcall.ErrBudgetExceeded) || cards.card.Kind != "system.budget" {
		t.Fatalf("任务状态=%s，模型预算错误=%v，卡片=%s", state.State, caller.err, cards.card.Kind)
	}
	if len(caller.calls) != 3 || len(backend.Requests()) != 2 {
		t.Fatalf("调用 %d 次，发出 %d 次", len(caller.calls), len(backend.Requests()))
	}
	for _, request := range caller.calls {
		if !request.Background || request.Call.TaskID == nil || *request.Call.TaskID != task.ID || len(request.Call.OutputSchema) == 0 {
			t.Fatalf("打分请求 %+v", request)
		}
	}
	for _, request := range backend.Requests() {
		if request.Model != testModel {
			t.Fatalf("使用了快档外的模型 %v", request.Model)
		}
	}
	cost, err := f.db.MonthlyUsage(ctx, f.now)
	must(t, err)
	if cost != 200 {
		t.Fatalf("月度累计=%d 微元，预期 200", cost)
	}
	first, err := f.s.History(ctx, 1, 1)
	must(t, err)
	second, err := f.s.History(ctx, 2, 1)
	must(t, err)
	if len(first) != 1 || !sameScore(first[0].ResumeScore, scoreValue(80)) || len(second) != 0 {
		t.Fatalf("到上限后保留的历史 %+v / %+v", first, second)
	}
}
