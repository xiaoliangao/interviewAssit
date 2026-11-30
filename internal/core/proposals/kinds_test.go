package proposals

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"

	"cv/internal/store"
	"cv/internal/tasks"
)

func TestScheduleApprovalPersistsAndQueuesOnce(t *testing.T) {
	ctx := context.Background()
	clock := time.Date(2026, 1, 1, 7, 59, 0, 0, time.UTC)
	var decisions []Decision
	s, db, queue := openService(t, &clock, func(_ context.Context, d Decision) error {
		decisions = append(decisions, d)
		return nil
	})
	var queued []tasks.Task
	queue.Register("jobs.collect", func(_ context.Context, task tasks.Task) error {
		queued = append(queued, task)
		return nil
	})
	card := newCard(t, s, Draft{Kind: "schedule", Items: []DraftItem{
		{Payload: json.RawMessage(`{"rule":"daily 09:00","task_kind":"jobs.collect","params":{"platform":"example"}}`)},
	}})
	if rows, err := db.EnabledSchedules(ctx); err != nil || len(rows) != 0 {
		t.Fatalf("提出卡片时不可创建规则：%+v，%v", rows, err)
	}
	var changes []store.Change
	defer db.Subscribe(func(c store.Change) { changes = append(changes, c) })()
	req := Approval{UpdatedAt: card.UpdatedAt, Edits: []ItemEdit{
		{Index: 0, Payload: json.RawMessage(`{"rule":"daily 99:00","task_kind":"jobs.collect"}`)},
	}}
	if _, err := s.Approve(ctx, card.ID, req); err == nil || !strings.Contains(err.Error(), "未通过闸门") ||
		getCard(t, s, card.ID).Status != "pending" || len(changes) != 0 {
		t.Fatalf("非法规则应拦在提交前：%v，%+v", err, changes)
	}
	req.Edits[0].Payload = json.RawMessage(`{"rule":"daily 08:00","task_kind":"jobs.collect","params":{"platform":"example"}}`)
	done, err := s.Approve(ctx, card.ID, req)
	if err != nil || done.Status != "done" || !done.Items[0].Edited || done.Items[0].Result.ScheduleID <= 0 {
		t.Fatalf("同意后应创建规则：%+v，%v", done, err)
	}
	id := done.Items[0].Result.ScheduleID
	if len(decisions) != 1 || !strings.Contains(decisions[0].Text, fmt.Sprintf("定时规则 #%d", id)) ||
		!slices.Equal(changes, []store.Change{{Table: "schedules", ID: id}, {Table: "proposals", ID: card.ID}}) {
		t.Fatalf("规则及卡片应同时发布变更，并回写结果：%+v，%+v", changes, decisions)
	}
	if _, err := s.Approve(ctx, card.ID, req); !errors.Is(err, ErrNotPending) || len(decisions) != 1 {
		t.Fatalf("重复同意不可重加规则：%v", err)
	}
	rows, err := db.EnabledSchedules(ctx)
	if err != nil || len(rows) != 1 || rows[0].ID != id || rows[0].Rule != "daily 08:00" {
		t.Fatalf("定时规则错误：%+v，%v", rows, err)
	}
	clock = clock.Add(time.Minute)
	for _, want := range []bool{true, false} {
		ran, err := queue.RunOne(ctx)
		if err != nil || ran != want {
			t.Fatalf("定时任务应仅入队执行一次：%t，%v", ran, err)
		}
	}
	if len(queued) != 1 || queued[0].ScheduleID.Int64 != id || queued[0].Kind != "jobs.collect" || queued[0].Platform.String != "example" {
		t.Fatalf("定时任务载荷错误：%+v", queued)
	}
}

func TestOutwardActionDedupe(t *testing.T) {
	ctx := context.Background()
	clock := time.Date(2026, 1, 1, 9, 0, 0, 0, time.UTC)
	for _, tc := range []struct {
		kind   string
		first  string
		second string
		dedupe bool
	}{
		{"outward.greet", `{"target_ref":"job:1","text":"您好"}`, `{"target_ref":"job:1","text":"你好"}`, true},
		{"outward.apply", `{"target_ref":"job:1"}`, `{"target_ref":"job:1"}`, true},
		{"outward.send_resume", `{"target_ref":"thread:1","resume_version_id":3}`, `{"target_ref":"thread:1","resume_version_id":3}`, true},
		{"outward.send_resume", `{"target_ref":"thread:1","resume_version_id":3}`, `{"target_ref":"thread:1","resume_version_id":4}`, false},
		{"outward.chat", `{"target_ref":"thread:1","text":"谢谢"}`, `{"target_ref":"thread:1","text":"谢谢"}`, false},
	} {
		t.Run(tc.kind+"/"+tc.second, func(t *testing.T) {
			s, db, _ := openService(t, &clock, nil)
			cards := []Proposal{
				newCard(t, s, Draft{Kind: tc.kind, Items: []DraftItem{{Payload: json.RawMessage(tc.first)}}}),
				newCard(t, s, Draft{Kind: tc.kind, Items: []DraftItem{{Payload: json.RawMessage(tc.second)}}}),
			}
			type outcome struct {
				card Proposal
				err  error
			}
			results := make(chan outcome, len(cards))
			for _, card := range cards {
				go func() {
					result, err := s.Approve(ctx, card.ID, Approval{UpdatedAt: card.UpdatedAt})
					results <- outcome{result, err}
				}()
			}
			var reserved, duplicate int
			for range cards {
				result := <-results
				if result.err != nil {
					t.Fatal(result.err)
				}
				item := result.card.Items[0].Result
				switch {
				case result.card.Status == "done" && item.Status == "reserved" && item.OutwardActionID > 0:
					reserved++
				case result.card.Status == "partial" && item.Status == "duplicate" && item.OutwardActionID == 0:
					duplicate++
				default:
					t.Fatalf("对外动作结果错误：%+v，%+v", result.card, item)
				}
			}
			want := 2
			if tc.dedupe {
				want = 1
			}
			var count int
			err := db.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
				return nil, tx.QueryRowContext(ctx, `SELECT count(*) FROM outward_actions WHERE state = 'intended' AND length(payload_hash) = 64`).Scan(&count)
			})
			if err != nil || count != want || reserved != want || duplicate != 2-want {
				t.Fatalf("意图数 %d，登记 %d 条，已存在 %d 条，期望登记 %d 条：%v", count, reserved, duplicate, want, err)
			}
		})
	}
}
