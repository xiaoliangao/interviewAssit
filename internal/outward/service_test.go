package outward

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"cv/internal/applog"
	"cv/internal/browser"
	"cv/internal/core/proposals"
	"cv/internal/store"
	"cv/internal/store/sqlitegen"
	"cv/internal/tasks"
)

func openDB(t *testing.T, dir string) *store.DB {
	t.Helper()
	db, err := store.Open(t.Context(), dir)
	if err != nil {
		t.Fatal(err)
	}
	return db
}

func setup(t *testing.T, db *store.DB, now func() time.Time, deps Deps) (*tasks.Queue, *proposals.Service, *Service) {
	t.Helper()
	queue := tasks.New(db, tasks.Options{Now: now})
	cards := proposals.New(proposals.Deps{DB: db, Queue: queue, Now: now})
	deps.DB, deps.Queue, deps.Now = db, queue, now
	if deps.Proposals == nil {
		deps.Proposals = cards
	}
	s := New(deps)
	for kind, handler := range s.CardHandlers() {
		if err := cards.Register(kind, handler); err != nil {
			t.Fatal(err)
		}
	}
	return queue, cards, s
}

func reserve(t *testing.T, s *Service, in Intent) Action {
	t.Helper()
	a, err := s.Reserve(t.Context(), in)
	if err != nil {
		t.Fatal(err)
	}
	return a
}

func readAction(t *testing.T, s *Service, id int64) Action {
	t.Helper()
	a, err := s.Get(t.Context(), id)
	if err != nil {
		t.Fatal(err)
	}
	return a
}

func approveChoice(t *testing.T, cards *proposals.Service, card proposals.Proposal, index int) proposals.Proposal {
	t.Helper()
	var edits []proposals.ItemEdit
	for i := range card.Items {
		if i != index {
			checked := false
			edits = append(edits, proposals.ItemEdit{Index: i, Checked: &checked})
		}
	}
	card, err := cards.Approve(t.Context(), card.ID, proposals.Approval{UpdatedAt: card.UpdatedAt, Edits: edits})
	if err != nil || card.Status != "done" {
		t.Fatalf("处理卡片 = %+v, %v", card, err)
	}
	return card
}

func onlyCard(t *testing.T, cards *proposals.Service, kind string) proposals.Proposal {
	t.Helper()
	pending, err := cards.ListPending(t.Context())
	if err != nil || len(pending) != 1 || pending[0].Kind != kind {
		t.Fatalf("待处理卡片 = %+v, %v", pending, err)
	}
	return pending[0]
}

func TestOutwardCrashRecovery(t *testing.T) {
	for _, tt := range []struct {
		point string
		state State
		calls int
		sent  bool
	}{
		{FaultAfterIntent, Intended, 0, false},
		{FaultAfterClick, Clicked, 1, true},
	} {
		t.Run(tt.point, func(t *testing.T) {
			ctx := t.Context()
			dir := t.TempDir()
			db := openDB(t, dir)
			defer func() { _ = db.Close() }()
			now := time.Unix(10000, 0)
			clock := func() time.Time { return now }
			crash := errors.New("注入崩溃")
			q, _, s := setup(t, db, clock, Deps{Fault: func(point string) error {
				if point == tt.point {
					return crash
				}
				return nil
			}})
			in := Intent{Kind: Apply, TargetRef: "jobs/12", TraceID: "proposal:5"}
			a := reserve(t, s, in)
			unclaimed := reserve(t, s, Intent{Kind: Greet, TargetRef: "jobs/99"})
			calls := 0
			handler := func(ctx context.Context, task tasks.Task) error {
				_, err := s.Run(ctx, a.ID, task, func(ctx context.Context, action Action) error {
					got, err := s.Get(ctx, action.ID)
					if err != nil {
						t.Errorf("点击前读取动作：%v", err)
						return err
					}
					if got.State != Intended || got.TaskID != task.ID || got.TraceID != task.TraceID {
						t.Errorf("点击前的记账 = %+v", got)
					}
					calls++
					return nil
				}, func(context.Context, Action) (json.RawMessage, bool, error) {
					t.Error("崩溃后仍核对回执")
					return nil, false, nil
				})
				return err
			}
			q.Register("test", handler)
			task, err := q.Enqueue(ctx, tasks.Spec{Kind: "test"})
			if err != nil {
				t.Fatal(err)
			}
			if ran, err := q.RunOne(ctx); !ran || !errors.Is(err, crash) {
				t.Fatalf("注入崩溃 = %v, %v", ran, err)
			}
			if got := readAction(t, s, a.ID); got.State != tt.state || got.TaskID != task.ID || calls != tt.calls {
				t.Fatalf("崩溃后记录 = %+v，点击 %d 次", got, calls)
			}
			if running, err := db.TaskByID(ctx, task.ID); err != nil || running.State != "running" {
				t.Fatalf("崩溃后任务 = %+v, %v", running, err)
			}

			if err := db.Close(); err != nil {
				t.Fatal(err)
			}
			db = openDB(t, dir)
			q, cards, s := setup(t, db, clock, Deps{})
			q.Register("test", func(context.Context, tasks.Task) error {
				t.Error("任务被重新执行")
				return nil
			})
			if err := q.Tick(ctx); err != nil {
				t.Fatal(err)
			}
			if got := readAction(t, s, a.ID); got.State != tt.state {
				t.Fatalf("租约到期前状态 = %s", got.State)
			}
			now = now.Add(2 * time.Minute)
			if ran, err := q.RunOne(ctx); ran || err != nil {
				t.Fatalf("恢复时发送了新租约：%v, %v", ran, err)
			}
			got := readAction(t, s, a.ID)
			waiting, err := db.TaskByID(ctx, task.ID)
			if err != nil || got.State != Unknown || waiting.State != "waiting_user" || waiting.LeaseUntil.Valid || calls != tt.calls {
				t.Fatalf("恢复后动作 = %+v，任务 = %+v，点击 = %d，错误 = %v", got, waiting, calls, err)
			}
			if got := readAction(t, s, unclaimed.ID); got.State != Intended || got.TaskID != 0 {
				t.Fatalf("没有任务的卡片意图被误恢复：%+v", got)
			}
			if err := q.Resume(ctx, task.ID); !errors.Is(err, sql.ErrNoRows) {
				t.Fatalf("人工核实前可重跑任务：%v", err)
			}

			card := onlyCard(t, cards, CardUnknown)
			if card.Title != "投递 · jobs/12 结果不明" || len(card.Items) != 2 ||
				card.Items[0].Summary != "确认已发出" || card.Items[1].Summary != "确认没发出" {
				t.Fatalf("卡片选项 = %+v", card)
			}
			if err := q.Tick(ctx); err != nil {
				t.Fatal(err)
			}
			if next := onlyCard(t, cards, CardUnknown); next.ID != card.ID || next.UpdatedAt != card.UpdatedAt {
				t.Fatalf("重复恢复刷新了卡片：%+v", next)
			}
			if _, err := cards.Approve(ctx, card.ID, proposals.Approval{UpdatedAt: card.UpdatedAt}); err == nil {
				t.Fatal("卡片同时接受了两个互斥选项")
			}
			index, state := 1, Canceled
			if tt.sent {
				index, state = 0, Confirmed
			}
			approveChoice(t, cards, card, index)
			resolved := readAction(t, s, a.ID)
			task, err = db.TaskByID(ctx, task.ID)
			if err != nil || task.State != "canceled" || resolved.State != state {
				t.Fatalf("核实后动作 = %+v，任务 = %+v，错误 = %v", resolved, task, err)
			}
			if _, err := s.Resolve(ctx, a.ID, !tt.sent); !errors.Is(err, ErrNotRunnable) {
				t.Fatalf("已核实动作仍可更改：%v", err)
			}
			next, err := s.Reserve(ctx, in)
			if tt.sent && !errors.Is(err, ErrDuplicate) || !tt.sent && (err != nil || next.ID == a.ID) {
				t.Fatalf("核实后的重复登记 = %+v, %v", next, err)
			}
		})
	}
}

func TestOutwardRunOutcomes(t *testing.T) {
	for _, tt := range []struct {
		name      string
		click     error
		confirmed bool
		verifyErr error
		state     State
	}{
		{"没点", fmt.Errorf("夹具：%w", browser.ErrNotClicked), true, nil, Failed},
		{"点击结果异常", errors.New("夹具中断"), true, nil, Unknown},
		{"无回执", nil, false, nil, Unknown},
		{"回读失败", nil, true, errors.New("夹具中断"), Unknown},
		{"核对成功", nil, true, nil, Confirmed},
	} {
		t.Run(tt.name, func(t *testing.T) {
			ctx := t.Context()
			db := openDB(t, t.TempDir())
			defer db.Close()
			q, cards, s := setup(t, db, time.Now, Deps{})
			in := Intent{Kind: Greet, TargetRef: "name@example.com", Payload: json.RawMessage(`{"text":"好的，谢谢"}`)}
			a := reserve(t, s, in)
			receipt := json.RawMessage(`{"receipt_id":123}`)
			var runErr error
			var result Action
			var clicks, reads int
			q.Register("test", func(ctx context.Context, task tasks.Task) error {
				act := func(context.Context, Action) error { clicks++; return tt.click }
				verify := func(ctx context.Context, action Action) (json.RawMessage, bool, error) {
					reads++
					got, err := s.Get(ctx, action.ID)
					if err != nil {
						t.Errorf("回读前读取动作：%v", err)
						return nil, false, err
					}
					if got.State != Clicked {
						t.Errorf("回读前动作未提交 clicked：%+v", got)
					}
					return receipt, tt.confirmed, tt.verifyErr
				}
				result, runErr = s.Run(ctx, a.ID, task, act, verify)
				if _, err := s.Run(ctx, a.ID, task, act, verify); !errors.Is(err, ErrNotRunnable) {
					t.Errorf("同一动作再次执行 = %v", err)
				}
				return runErr
			})
			task, err := q.Enqueue(ctx, tasks.Spec{Kind: "test"})
			if err != nil {
				t.Fatal(err)
			}
			if ran, err := q.RunOne(ctx); !ran || err != nil {
				t.Fatalf("任务执行 = %v, %v", ran, err)
			}
			got := readAction(t, s, a.ID)
			if result.State != tt.state || got.State != tt.state || clicks != 1 ||
				(tt.click == nil && reads != 1) || (tt.click != nil && reads != 0) {
				t.Fatalf("动作 = %+v，落库 = %+v，点击/回读 = %d/%d，错误 = %v", result, got, clicks, reads, runErr)
			}
			switch tt.state {
			case Confirmed:
				if runErr != nil || string(got.Receipt) != string(receipt) {
					t.Fatalf("回执 = %s, %v", got.Receipt, runErr)
				}
			case Unknown:
				waiting, err := db.TaskByID(ctx, task.ID)
				if err != nil || waiting.State != "waiting_user" || !errors.Is(runErr, ErrUnknownOutcome) {
					t.Fatalf("结果不明 = %+v, %v, %v", waiting, runErr, err)
				}
				card := onlyCard(t, cards, CardUnknown)
				if strings.Contains(card.Title, in.TargetRef) {
					t.Fatalf("卡片包含对象原文：%s", card.Title)
				}
			case Failed:
				if !errors.Is(runErr, browser.ErrNotClicked) || reserve(t, s, in).ID == a.ID {
					t.Fatalf("明确没点的动作无法重新登记：%v", runErr)
				}
			}
		})
	}
}

func TestOutwardDedupe(t *testing.T) {
	ctx := t.Context()
	db := openDB(t, t.TempDir())
	defer db.Close()
	q, cards, s := setup(t, db, time.Now, Deps{})
	text := json.RawMessage(`{"text":"好的，谢谢","target_ref":"chats/7"}`)
	draft := proposals.Draft{
		Kind: "outward.chat", Title: "发送消息", Source: proposals.FromConversation, SourceID: 1,
		Items: []proposals.DraftItem{{Summary: "好的，谢谢", Payload: text}},
	}
	card1, err := cards.Create(ctx, draft)
	if err != nil {
		t.Fatal(err)
	}
	card2, err := cards.Create(ctx, draft)
	if err != nil {
		t.Fatal(err)
	}
	card, err := cards.Get(ctx, card1)
	if err != nil {
		t.Fatal(err)
	}
	approved := approveChoice(t, cards, card, 0)
	firstChat := readAction(t, s, approved.Items[0].Result.OutwardActionID)
	chat := func(cardID int64) Intent {
		return Intent{Kind: Chat, TargetRef: "chats/7", DedupeKey: fmt.Sprintf("proposal:%d:0", cardID), ProposalID: cardID, Payload: text}
	}
	for _, in := range []Intent{
		{Kind: Greet, TargetRef: "jobs/012"},
		{Kind: Apply, TargetRef: "jobs/012"},
		{Kind: SendResume, TargetRef: "chats/7", Payload: json.RawMessage(`{"resume_version_id":1}`)},
	} {
		reserve(t, s, in)
		in.TargetRef = strings.Replace(in.TargetRef, "012", "12", 1)
		if _, err := s.Reserve(ctx, in); !errors.Is(err, ErrDuplicate) {
			t.Errorf("同对象的 %s 没有被拦：%v", in.Kind, err)
		}
	}
	reserve(t, s, Intent{Kind: SendResume, TargetRef: "chats/7", Payload: json.RawMessage(`{"resume_version_id":2}`)})
	secondChat := reserve(t, s, chat(card2))
	for _, id := range []int64{card1, card2} {
		if _, err := s.Reserve(ctx, chat(id)); !errors.Is(err, ErrDuplicate) {
			t.Fatalf("重复聊天 %d = %v", id, err)
		}
	}
	clicks := 0
	q.Register("chat", func(ctx context.Context, task tasks.Task) error {
		for _, action := range []Action{firstChat, secondChat} {
			if _, err := s.Run(ctx, action.ID, task, func(context.Context, Action) error {
				clicks++
				return nil
			}, func(context.Context, Action) (json.RawMessage, bool, error) { return nil, true, nil }); err != nil {
				t.Errorf("聊天动作 %d = %v", action.ID, err)
				return err
			}
		}
		return nil
	})
	if _, err := q.Enqueue(ctx, tasks.Spec{Kind: "chat"}); err != nil {
		t.Fatal(err)
	}
	if ran, err := q.RunOne(ctx); !ran || err != nil || clicks != 2 {
		t.Fatalf("两张卡片的同一句消息 = %v, %v, 点击 %d 次", ran, err, clicks)
	}
}

func TestOutwardTaskTrace(t *testing.T) {
	ctx := t.Context()
	db := openDB(t, t.TempDir())
	defer db.Close()
	now := time.Date(2026, 1, 1, 8, 0, 0, 0, time.UTC)
	clock := func() time.Time { return now }
	logs := t.TempDir()
	logger, err := applog.New(logs, func(s string) string { return s }, clock)
	if err != nil {
		t.Fatal(err)
	}
	q, _, s := setup(t, db, clock, Deps{Log: logger.Log})
	a := reserve(t, s, Intent{Kind: Apply, TargetRef: "jobs/12", TraceID: "proposal:5"})
	task, err := q.Enqueue(ctx, tasks.Spec{Kind: "test"})
	if err != nil {
		t.Fatal(err)
	}
	q.Register("test", func(ctx context.Context, task tasks.Task) error {
		_, err := s.Run(ctx, a.ID, task, func(ctx context.Context, _ Action) error {
			_, err := db.InsertUsage(ctx, sqlitegen.InsertUsageParams{
				Kind: "llm", Task: "test", Provider: "fixture", TraceID: task.TraceID, TaskID: optionalID(task.ID),
			})
			return err
		}, func(context.Context, Action) (json.RawMessage, bool, error) { return nil, true, nil })
		return err
	})
	if ran, err := q.RunOne(ctx); !ran || err != nil {
		t.Fatalf("执行任务 = %v, %v", ran, err)
	}
	var usageTrace string
	if err := db.ReadTx(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, "SELECT trace_id FROM usage WHERE task_id = ?", task.ID).Scan(&usageTrace)
	}); err != nil {
		t.Fatal(err)
	}
	got := readAction(t, s, a.ID)
	if got.State != Confirmed || got.TraceID != task.TraceID || usageTrace != task.TraceID {
		t.Fatalf("动作 trace = %s，usage trace = %s，任务 trace = %s", got.TraceID, usageTrace, task.TraceID)
	}
	raw, err := os.ReadFile(filepath.Join(logs, "2026-01-01.jsonl"))
	if err != nil {
		t.Fatal(err)
	}
	lines := strings.Split(strings.TrimSpace(string(raw)), "\n")
	if len(lines) != 3 {
		t.Fatalf("日志行数 = %d", len(lines))
	}
	for _, line := range lines {
		var event struct {
			TraceID string `json:"trace_id"`
		}
		if err := json.Unmarshal([]byte(line), &event); err != nil || event.TraceID != usageTrace {
			t.Fatalf("日志 trace = %s，usage trace = %s，错误 = %v", event.TraceID, usageTrace, err)
		}
	}
}
