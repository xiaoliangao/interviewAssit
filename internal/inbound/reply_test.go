package inbound

import (
	"context"
	"database/sql"
	"fmt"
	"testing"
	"time"

	"cv/internal/browser"
	"cv/internal/browser/boss"
	"cv/internal/jobs"
	"cv/internal/store"
	"cv/internal/tasks"
)

func TestReplyArchiveBoundaryAndLateReply(t *testing.T) {
	ctx := t.Context()
	greeted := time.UnixMilli(86400000)
	for _, tc := range []struct {
		age           time.Duration
		status, state string
	}{
		{72*time.Hour - time.Millisecond, "open", "waiting"},
		{72 * time.Hour, "open", "waiting"},
		{72*time.Hour + time.Millisecond, "archived", "no_reply"},
	} {
		t.Run(tc.age.String(), func(t *testing.T) {
			now := greeted.Add(tc.age)
			db, err := store.Open(ctx, t.TempDir())
			if err != nil {
				t.Fatal(err)
			}
			defer db.Close()
			seedRecentBossJob(t, db, greeted)
			s := New(Deps{DB: db, Now: func() time.Time { return now }})
			check := func(obs boss.ReplyObservation) {
				t.Helper()
				pending, err := s.replyJobs(ctx, true)
				if err != nil || len(pending) != 1 {
					t.Fatalf("待查岗位 %v %v", pending, err)
				}
				if err := s.recordReply(ctx, pending[0], obs); err != nil {
					t.Fatal(err)
				}
			}
			library := jobs.New(jobs.Deps{DB: db})
			check(boss.ReplyObservation{})
			detail, err := library.Get(ctx, 1)
			if err != nil || detail.Status != tc.status || detail.ReplyState != tc.state {
				t.Fatal(detail, err)
			}
			if tc.status != "archived" {
				return
			}
			if detail.ArchiveReason != noReplyReason {
				t.Fatal(detail.ArchiveReason)
			}
			archived := true
			rows, err := library.List(ctx, jobs.Filter{Archived: &archived, ReplyState: "no_reply"})
			if err != nil || len(rows) != 1 {
				t.Fatal(rows, err)
			}
			rows, err = library.List(ctx, jobs.Filter{})
			if err != nil || len(rows) != 0 {
				t.Fatal(rows, err)
			}
			now = now.Add(time.Hour)
			check(boss.ReplyObservation{Replied: true, At: now.UnixMilli() - 1})
			detail, err = library.Get(ctx, 1)
			if err != nil || detail.Status != "open" || detail.ReplyState != "replied" || detail.ArchiveReason != "" || detail.RepliedAt == nil || *detail.RepliedAt != now.UnixMilli()-1 {
				t.Fatal(detail, err)
			}
			if err := db.ReadTx(ctx, func(tx *sql.Tx) error {
				var n int
				if err := tx.QueryRow("SELECT count(*) FROM job_marks WHERE mark IN ('archived','no_reply')").Scan(&n); err != nil {
					return err
				}
				if n != 0 {
					return fmt.Errorf("遗留归档标记 %d", n)
				}
				return nil
			}); err != nil {
				t.Fatal(err)
			}
		})
	}
}

type checkingBoss struct {
	fakeBoss
	checks int
}

func (b *checkingBoss) CheckReply(context.Context, browser.Page, boss.GreetingJob, string, string) (boss.ReplyObservation, error) {
	b.checks++
	return boss.ReplyObservation{}, nil
}

func TestReplySharesPollAndRecentChatGate(t *testing.T) {
	ctx := t.Context()
	now := time.Now()
	db, err := store.Open(ctx, t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	queue := tasks.New(db, tasks.Options{Now: func() time.Time { return now }, Probe: func(context.Context) bool { return true }})
	queue.SetPlatformInterval("boss", 0)
	b := &checkingBoss{}
	s := New(Deps{DB: db, Queue: queue, Now: func() time.Time { return now }, Boss: b, TestMode: true, BossURL: "http://127.0.0.1/collect/B-chat.html"})
	seedRecentBossJob(t, db, now)
	tick := func(force, want bool) {
		t.Helper()
		if err := s.schedule(ctx, bossTask, "boss"); err != nil {
			t.Fatal(err)
		}
		if force {
			if err := s.QueueBossCheck(ctx); err != nil {
				t.Fatal(err)
			}
		}
		if ran, err := queue.RunOne(ctx); err != nil || ran != want {
			t.Fatalf("执行 %v %v", ran, err)
		}
		if ran, err := queue.RunOne(ctx); err != nil || ran {
			t.Fatalf("重复开页任务 %v %v", ran, err)
		}
	}
	tick(false, true)
	now = now.Add(BossInterval)
	tick(false, true)
	tick(true, true)
	now = now.Add(6 * time.Hour)
	tick(false, true)
	if b.opened != 4 || b.checks != 3 {
		t.Fatalf("打开页面 %d 次，核对回复 %d 次", b.opened, b.checks)
	}
	if err := jobs.New(jobs.Deps{DB: db}).Dismiss(ctx, 1); err != nil {
		t.Fatal(err)
	}
	tick(true, false)
	if err := jobs.New(jobs.Deps{DB: db}).Restore(ctx, 1); err != nil {
		t.Fatal(err)
	}
	now = now.Add(14 * 24 * time.Hour)
	tick(false, false)
	if b.opened != 4 {
		t.Fatal("没有近期未归档会话仍然开页")
	}
}
