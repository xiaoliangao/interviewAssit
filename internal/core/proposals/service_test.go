package proposals

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"testing"
	"time"

	"cv/internal/store"
	"cv/internal/tasks"
)

func openService(t *testing.T, clock *time.Time, decided DecidedFunc) (*Service, *store.DB, *tasks.Queue) {
	t.Helper()
	db, err := store.Open(context.Background(), t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	now := func() time.Time { return *clock }
	queue := tasks.New(db, tasks.Options{Now: now})
	return New(Deps{DB: db, Queue: queue, Now: now, Decided: decided}), db, queue
}

func newCard(t *testing.T, service *Service, draft Draft) Proposal {
	t.Helper()
	if draft.Title == "" {
		draft.Title = "测试卡片"
	}
	if draft.Source == "" {
		draft.Source, draft.SourceID = FromConversation, 7
	}
	if len(draft.Items) == 0 {
		draft.Items = []DraftItem{{Summary: "测试条目", Payload: json.RawMessage("{}")}}
	}
	id, err := service.Create(context.Background(), draft)
	if err != nil {
		t.Fatal(err)
	}
	return getCard(t, service, id)
}

func getCard(t *testing.T, service *Service, id int64) Proposal {
	t.Helper()
	card, err := service.Get(context.Background(), id)
	if err != nil {
		t.Fatal(err)
	}
	return card
}

func writeSQL(t *testing.T, db *store.DB, query string, args ...any) {
	t.Helper()
	err := db.Write(context.Background(), func(tx *sql.Tx) ([]store.Change, error) {
		_, err := tx.ExecContext(context.Background(), query, args...)
		return nil, err
	})
	if err != nil {
		t.Fatal(err)
	}
}

func TestPendingIdentityAndSystemWithdrawal(t *testing.T) {
	ctx := context.Background()
	clock := time.Date(2026, 1, 1, 9, 0, 0, 0, time.UTC)
	var decisions []Decision
	s, db, _ := openService(t, &clock, func(_ context.Context, d Decision) error {
		decisions = append(decisions, d)
		return nil
	})
	draft := Draft{Kind: "system.provider", Source: FromSystem, DedupeKey: "provider:test"}
	system := newCard(t, s, draft)
	clock = clock.Add(time.Second)
	dialog := newCard(t, s, Draft{Kind: "progress"})
	clock = clock.Add(time.Second)
	task := newCard(t, s, Draft{Kind: "progress", Source: FromTask, SourceID: 9})

	draft.Title = "需要更新服务商设置"
	draft.Items = []DraftItem{{Summary: "去设置", Payload: json.RawMessage(`{"action":"models.settings"}`)}}
	updated := newCard(t, s, draft)
	if updated.ID != system.ID || updated.CreatedAt != system.CreatedAt || updated.UpdatedAt <= system.UpdatedAt ||
		updated.Title != draft.Title || updated.Items[0].Summary != "去设置" || updated.ExpiresAt != nil {
		t.Fatalf("去重应刷新原卡片：%+v", updated)
	}
	cards, err := s.ListPending(ctx)
	if err != nil || len(cards) != 3 || cards[0].ID != system.ID || cards[1].ID != task.ID ||
		cards[1].Source != FromTask || cards[1].SourceID != 9 || cards[2].ID != dialog.ID || cards[2].SourceID != 7 {
		t.Fatalf("列表顺序或来源错误：%+v，%v", cards, err)
	}
	for _, err := range []error{
		func() error { _, err := s.Approve(ctx, system.ID, Approval{UpdatedAt: updated.UpdatedAt}); return err }(),
		func() error { _, err := s.Reject(ctx, system.ID); return err }(),
	} {
		if !errors.Is(err, ErrSystemCard) {
			t.Fatalf("系统卡片应去设置处理：%v", err)
		}
	}

	var changes []store.Change
	defer db.Subscribe(func(c store.Change) { changes = append(changes, c) })()
	if err := s.Withdraw(ctx, draft.DedupeKey); err != nil {
		t.Fatal(err)
	}
	if err := s.Withdraw(ctx, draft.DedupeKey); err != nil {
		t.Fatal(err)
	}
	if got := getCard(t, s, system.ID); got.Status != "done" || len(decisions) != 0 || !slices.Equal(changes, []store.Change{{Table: "proposals", ID: got.ID}}) {
		t.Fatalf("结束系统卡片应只发数据变更：%+v，%+v，%+v", got, decisions, changes)
	}

	rejected, err := s.Reject(ctx, dialog.ID)
	if err != nil || rejected.Status != "rejected" || len(decisions) != 1 || decisions[0].SourceID != 7 ||
		decisions[0].ProposalID != dialog.ID || !strings.Contains(decisions[0].Text, "已拒绝") {
		t.Fatalf("拒绝结果错误：%+v，%+v，%v", rejected, decisions, err)
	}
	if _, err := s.Reject(ctx, dialog.ID); !errors.Is(err, ErrNotPending) || len(decisions) != 1 {
		t.Fatalf("重复拒绝应保留已处理结果：%v，%+v", err, decisions)
	}
}

func TestSweepExpiry(t *testing.T) {
	ctx := context.Background()
	clock := time.Date(2026, 1, 1, 9, 0, 0, 0, time.UTC)
	start := clock
	var decisions []Decision
	s, db, _ := openService(t, &clock, func(_ context.Context, d Decision) error {
		decisions = append(decisions, d)
		return nil
	})
	greet := newCard(t, s, Draft{Kind: "outward.greet"})
	change := newCard(t, s, Draft{Kind: "change.rule"})
	system := newCard(t, s, Draft{Kind: "system.provider", Source: FromSystem})
	if greet.ExpiresAt == nil || *greet.ExpiresAt != start.Add(24*time.Hour).UnixMilli() ||
		change.ExpiresAt == nil || *change.ExpiresAt != start.Add(7*24*time.Hour).UnixMilli() ||
		system.ExpiresAt != nil {
		t.Fatalf("默认到期时间错误：%+v，%+v，%+v", greet, change, system)
	}
	writeSQL(t, db, `INSERT INTO companies (id, name, updated_at) VALUES (1, '示例公司', 1)`)
	writeSQL(t, db, `INSERT INTO jobs (id, platform, external_id, company_id, title, dedupe_key, fetched_at, created_at, updated_at)
		VALUES (1, 'manual', 'one', 1, '示例岗位', 'one', 1, 1, 1)`)
	application := newCard(t, s, Draft{Kind: "application", Items: []DraftItem{{Target: "jobs/1", TargetUpdatedAt: 1}}})
	writeSQL(t, db, `UPDATE jobs SET status = 'expired', updated_at = 2 WHERE id = 1`)
	for _, step := range []struct {
		elapsed time.Duration
		ids     []int64
	}{
		{24*time.Hour - time.Millisecond, []int64{application.ID}},
		{24 * time.Hour, []int64{greet.ID}},
		{7 * 24 * time.Hour, []int64{change.ID}},
		{8 * 24 * time.Hour, nil},
	} {
		clock = start.Add(step.elapsed)
		decisions = nil
		count, err := s.SweepExpired(ctx)
		if err != nil || count != len(step.ids) || len(decisions) != count {
			t.Fatalf("经过 %s 后的过期卡片错误：%+v，%v", step.elapsed, decisions, err)
		}
		for i, id := range step.ids {
			if decisions[i].Status != "expired" || decisions[i].ProposalID != id || getCard(t, s, id).Status != "expired" {
				t.Fatalf("过期结果错误：%+v", decisions)
			}
		}
	}
	if card := getCard(t, s, system.ID); card.Status != "pending" {
		t.Fatalf("系统卡片需在设置中处理：%+v", card)
	}

	now := clock
	due := newCard(t, s, Draft{Kind: "progress", Expires: &now, Source: FromTask, SourceID: 10})
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	defer db.Subscribe(func(c store.Change) {
		if c == (store.Change{Table: "proposals", ID: due.ID}) {
			cancel()
		}
	})()
	if err := s.Run(ctx); !errors.Is(err, context.Canceled) || getCard(t, s, due.ID).Status != "expired" || len(decisions) != 0 {
		t.Fatalf("启动扫描应处理已到期的任务卡片：%v，%+v", err, decisions)
	}
}

func TestApprovalRequiresCurrentCardAndGate(t *testing.T) {
	ctx := context.Background()
	clock := time.Date(2026, 1, 1, 9, 0, 0, 0, time.UTC)
	var decisions []Decision
	var s *Service
	s, db, _ := openService(t, &clock, func(_ context.Context, d Decision) error {
		card, err := s.Get(ctx, d.ProposalID)
		if err != nil || card.Status != d.Status {
			t.Fatalf("应先提交再追加事件：%s，%v", card.Status, err)
		}
		decisions = append(decisions, d)
		return nil
	})

	writeSQL(t, db, `INSERT INTO targets (id,name,job_type,created_at,updated_at) VALUES (1,'示例方向','campus',1,1)`)
	writeSQL(t, db, `INSERT INTO targets (id,name,job_type,created_at,updated_at) VALUES (2,'示例方向二','campus',1,1)`)
	draft := Draft{Kind: "change.target", DedupeKey: "same", Items: []DraftItem{
		{Summary: "可修改条目", Payload: json.RawMessage(`{"name":"示例方向"}`), Target: "targets/2", TargetUpdatedAt: 1},
		{Summary: "旧目标", Target: "targets/1", TargetUpdatedAt: 1},
		{Summary: "取消勾选"},
	}}
	initial := newCard(t, s, draft)
	if _, err := s.Approve(ctx, initial.ID, Approval{UpdatedAt: initial.UpdatedAt}); !errors.Is(err, ErrUnregistered) {
		t.Fatalf("未注册种类必须留在待处理：%v", err)
	}
	refreshed := newCard(t, s, draft)
	if _, err := s.Approve(ctx, initial.ID, Approval{UpdatedAt: initial.UpdatedAt}); !errors.Is(err, ErrCardChanged) {
		t.Fatalf("同一毫秒刷新也应保护旧界面：%v", err)
	}
	checks, runs := 0, 0
	if err := s.Register("change.target", Handler{
		Check: func(_ context.Context, _ *sql.Tx, item Item) error {
			checks++
			if !item.Edited || string(item.Payload) != `{"name":"新方向"}` {
				return errors.New("方向不合格")
			}
			return nil
		},
		Execute: func(_ context.Context, _ *sql.Tx, _ Item) (Execution, error) {
			runs++
			return Execution{Message: "已更新"}, nil
		},
	}); err != nil {
		t.Fatal(err)
	}
	req := Approval{UpdatedAt: refreshed.UpdatedAt, Edits: []ItemEdit{{Index: 0, Payload: json.RawMessage(`{"name":""}`)}}}
	if _, err := s.Approve(ctx, refreshed.ID, req); err == nil || !strings.Contains(err.Error(), "未通过闸门") {
		t.Fatalf("不合格修改应被拦下：%v", err)
	}
	if got := getCard(t, s, refreshed.ID); got.Status != "pending" || got.Items[0].Edited || runs != 0 || len(decisions) != 0 {
		t.Fatalf("闸门失败时保留原卡，且没有执行：%+v，已执行 %d 次", got, runs)
	}
	writeSQL(t, db, `UPDATE targets SET updated_at = 2 WHERE id = 1`)
	unchecked := false
	req.Edits = []ItemEdit{{Index: 0, Payload: json.RawMessage(`{"name":"新方向"}`)}, {Index: 2, Checked: &unchecked}}
	card, err := s.Approve(ctx, refreshed.ID, req)
	if err != nil || card.Status != "partial" || !card.Items[0].Edited || card.Items[0].Result.Status != "done" ||
		card.Items[1].Result.Status != "stale" || !strings.Contains(card.Items[1].Result.Message, "需要重出") ||
		card.Items[2].Checked || card.Items[2].Result.Status != "skipped" || checks != 2 || runs != 1 ||
		len(decisions) != 1 || !strings.Contains(decisions[0].Text, "需要重出") {
		t.Fatalf("检查与部分执行结果错误：%+v，闸门 %d 次，执行 %d 次，事件 %+v，%v", card, checks, runs, decisions, err)
	}
}

func TestApprovalRollsBackFailedItem(t *testing.T) {
	ctx := context.Background()
	clock := time.Date(2026, 1, 1, 9, 0, 0, 0, time.UTC)
	s, db, _ := openService(t, &clock, nil)
	if err := s.Register("progress", Handler{Execute: func(ctx context.Context, tx *sql.Tx, item Item) (Execution, error) {
		_, err := tx.ExecContext(ctx, `INSERT INTO settings (key, value, updated_at) VALUES (?, '{}', 1)`, item.Summary)
		if item.Summary == "failed" {
			return Execution{}, errors.New("未完成写入")
		}
		return Execution{}, err
	}}); err != nil {
		t.Fatal(err)
	}
	card := newCard(t, s, Draft{Kind: "progress", Items: []DraftItem{{Summary: "done"}, {Summary: "failed"}}})
	card, err := s.Approve(ctx, card.ID, Approval{UpdatedAt: card.UpdatedAt})
	if err != nil || card.Status != "partial" || card.Items[0].Result.Status != "done" || card.Items[1].Result.Status != "failed" {
		t.Fatalf("应保留成功条目：%+v，%v", card, err)
	}
	if _, err := db.GetSetting(ctx, "done"); err != nil {
		t.Fatal(err)
	}
	if _, err := db.GetSetting(ctx, "failed"); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("失败条目的写入应回滚：%v", err)
	}
}
