package tasks

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"

	"cv/internal/store"
)

func openQueue(t *testing.T, opts Options) (*store.DB, *Queue) {
	t.Helper()
	db, err := store.Open(t.Context(), t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	return db, New(db, opts)
}

func TestTaskLeaseRecovery(t *testing.T) {
	ctx := t.Context()
	now := time.Date(2026, 1, 1, 8, 0, 0, 0, time.UTC)
	fault := errors.New("模拟进程退出")
	var abandoned Task
	db, q := openQueue(t, Options{
		Now: func() time.Time { return now },
		Fault: func(point string, task Task) error {
			if point != "task.leased" {
				t.Fatalf("故障点 = %q", point)
			}
			abandoned = task
			return fault
		},
	})
	first, err := q.Enqueue(ctx, Spec{Kind: "test", IdempotencyKey: "same"})
	if err != nil {
		t.Fatal(err)
	}
	second, err := q.Enqueue(ctx, Spec{Kind: "test", IdempotencyKey: "same"})
	if err != nil || first.ID != second.ID || first.TraceID != second.TraceID {
		t.Fatalf("幂等键返回不同的任务：%v, %v", second, err)
	}
	q.Register("test", func(context.Context, Task) error {
		t.Error("故障注入后处理函数仍执行")
		return nil
	})
	if ran, err := q.RunOne(ctx); !ran || !errors.Is(err, fault) {
		t.Fatalf("执行故障点 = %t, %v", ran, err)
	}

	q = New(db, Options{Now: func() time.Time { return now }})
	for _, tt := range []struct {
		elapsed time.Duration
		state   string
	}{
		{time.Minute, "running"},
		{time.Minute, "queued"},
	} {
		now = now.Add(tt.elapsed)
		if err := q.Tick(ctx); err != nil {
			t.Fatal(err)
		}
		row, err := db.TaskByID(ctx, first.ID)
		if err != nil || row.State != tt.state {
			t.Fatalf("恢复后状态 = %q, %v，期望 %q", row.State, err, tt.state)
		}
	}
	lease, err := q.lease(ctx)
	if err != nil {
		t.Fatal(err)
	}
	now = now.Add(renewEvery)
	if err := q.renew(ctx, &lease); err != nil || !lease.LeaseUntil.Valid || lease.LeaseUntil.Int64 != now.Add(leaseDuration).UnixMilli() {
		t.Fatalf("续约 = %v, %v", lease.LeaseUntil, err)
	}
	if err := q.finish(ctx, abandoned, nil); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("失效租约仍可更新任务：%v", err)
	}
	if err := q.finish(ctx, lease, nil); err != nil {
		t.Fatal(err)
	}
}

func TestTaskRetry(t *testing.T) {
	for _, tt := range []struct {
		name        string
		taskError   error
		wantedDelay []time.Duration
	}{
		{"网络错误", io.ErrUnexpectedEOF, []time.Duration{30 * time.Second, 2 * time.Minute, 10 * time.Minute}},
		{"服务端错误", HTTPError(503), []time.Duration{30 * time.Second, 2 * time.Minute, 10 * time.Minute}},
		{"非重试错误", HTTPError(401), nil},
	} {
		t.Run(tt.name, func(t *testing.T) {
			ctx := t.Context()
			now := time.Date(2026, 1, 1, 8, 0, 0, 0, time.UTC)
			db, q := openQueue(t, Options{Now: func() time.Time { return now }})
			q.Register("test", func(context.Context, Task) error { return tt.taskError })
			first, err := q.Enqueue(ctx, Spec{Kind: "test"})
			if err != nil {
				t.Fatal(err)
			}
			for i, delay := range tt.wantedDelay {
				if ran, err := q.RunOne(ctx); err != nil || !ran {
					t.Fatalf("处理任务 = %t, %v", ran, err)
				}
				task, err := db.TaskByID(ctx, first.ID)
				if err != nil || task.State != "queued" || task.Attempts != int64(i+1) || task.NextRunAt != now.Add(delay).UnixMilli() {
					t.Fatalf("尝试 %d：%+v, %v", i+1, task, err)
				}
				now = now.Add(delay).Add(-time.Millisecond)
				if ran, err := q.RunOne(ctx); err != nil || ran {
					t.Fatalf("未到重试时间已执行：%t, %v", ran, err)
				}
				now = now.Add(time.Millisecond)
			}
			if ran, err := q.RunOne(ctx); err != nil || !ran {
				t.Fatalf("最后一次处理 = %t, %v", ran, err)
			}
			task, err := db.TaskByID(ctx, first.ID)
			if err != nil || task.State != "waiting_user" || task.Attempts != int64(len(tt.wantedDelay)+1) {
				t.Fatalf("最终状态：%+v, %v", task, err)
			}
		})
	}
}

func TestPlatformLeaseIsSerial(t *testing.T) {
	ctx := t.Context()
	_, q := openQueue(t, Options{})
	for _, platform := range []string{"BOSS", "boss", "other"} {
		if _, err := q.Enqueue(ctx, Spec{Kind: "test", Platform: platform}); err != nil {
			t.Fatal(err)
		}
	}
	first, err := q.lease(ctx)
	if err != nil || first.Platform.String != "boss" {
		t.Fatalf("首个平台：%+v, %v", first, err)
	}
	other, err := q.lease(ctx)
	if err != nil || other.Platform.String != "other" {
		t.Fatalf("其他平台无法并行：%+v, %v", other, err)
	}
	if _, err := q.lease(ctx); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("同一平台可重复拿租约：%v", err)
	}
	if err := q.finish(ctx, first, nil); err != nil {
		t.Fatal(err)
	}
	next, err := q.lease(ctx)
	if err != nil || next.Platform.String != "boss" || next.ID == first.ID {
		t.Fatalf("同一平台后续任务：%+v, %v", next, err)
	}
}

func TestScheduleEnqueuesOnce(t *testing.T) {
	ctx := t.Context()
	now := time.Date(2026, 1, 1, 7, 59, 0, 0, time.UTC)
	_, q := openQueue(t, Options{Now: func() time.Time { return now }})
	rule, err := q.AddDaily(ctx, "daily 08:00", "test", json.RawMessage(`{"platform":"demo"}`))
	if err != nil {
		t.Fatal(err)
	}
	calls := 0
	q.Register("test", func(_ context.Context, task Task) error {
		calls++
		if !task.ScheduleID.Valid || task.ScheduleID.Int64 != rule.ID || task.Platform.String != "demo" {
			t.Error("任务没有继承规则的来源和平台")
		}
		return nil
	})
	q.SetPlatformInterval("demo", 0)
	for _, tt := range []struct {
		elapsed time.Duration
		ran     bool
	}{
		{0, false}, {time.Minute, true}, {time.Minute, false}, {24 * time.Hour, true},
	} {
		now = now.Add(tt.elapsed)
		if ran, err := q.RunOne(ctx); err != nil || ran != tt.ran {
			t.Fatalf("%s：执行 = %t, %v，期望 %t", now, ran, err, tt.ran)
		}
	}
	if calls != 2 {
		t.Fatalf("任务运行了 %d 次", calls)
	}
}

func TestDailyBackupStartsWithQueue(t *testing.T) {
	ctx := t.Context()
	now := time.Date(2026, 1, 1, 16, 0, 0, 0, time.UTC)
	db, q := openQueue(t, Options{Now: func() time.Time { return now }})
	for range 2 {
		if err := q.RegisterBackup(ctx); err != nil {
			t.Fatal(err)
		}
	}
	for _, tt := range []struct {
		elapsed time.Duration
		ran     bool
	}{
		{0, true}, {time.Hour, false}, {12 * time.Hour, false}, {11 * time.Hour, true},
	} {
		now = now.Add(tt.elapsed)
		if ran, err := q.RunOne(ctx); err != nil || ran != tt.ran {
			t.Fatalf("备份执行 = %t, %v，期望 %t", ran, err, tt.ran)
		}
	}
	now = now.Add(10 * time.Hour)
	q = New(db, Options{Now: func() time.Time { return now }})
	if err := q.RegisterBackup(ctx); err != nil {
		t.Fatal(err)
	}
	if ran, err := q.RunOne(ctx); err != nil || !ran {
		t.Fatalf("新的一天首次启动应立即备份：%t, %v", ran, err)
	}
	backups, err := filepath.Glob(filepath.Join(db.Layout.Backups, "cv-daily-*", "app.db"))
	if err != nil || len(backups) != 3 {
		t.Fatalf("备份数量 = %d, %v", len(backups), err)
	}
	for _, path := range backups {
		if _, err := os.Stat(path); err != nil {
			t.Fatal(err)
		}
	}
}

func TestLeaseSurvivesSIGKILL(t *testing.T) {
	ctx := t.Context()
	now := time.Date(2026, 1, 1, 8, 0, 0, 0, time.UTC)
	if dir := os.Getenv("CV_TEST_KILL_LEASE_DIR"); dir != "" {
		db, err := store.Open(ctx, dir)
		if err != nil {
			t.Fatal(err)
		}
		q := New(db, Options{
			Now: func() time.Time { return now },
			Fault: func(point string, _ Task) error {
				if point != "task.leased" {
					return errors.New("错误的注入点")
				}
				self, err := os.FindProcess(os.Getpid())
				if err != nil {
					return err
				}
				return self.Kill()
			},
		})
		_, err = q.RunOne(ctx)
		t.Fatalf("子进程没有在故障点退出：%v", err)
	}
	dir := t.TempDir()
	db, err := store.Open(ctx, dir)
	if err != nil {
		t.Fatal(err)
	}
	q := New(db, Options{Now: func() time.Time { return now }})
	task, err := q.Enqueue(ctx, Spec{Kind: "test"})
	if err != nil {
		t.Fatal(err)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	child := exec.CommandContext(ctx, os.Args[0], "-test.run=^TestLeaseSurvivesSIGKILL$")
	child.Env = append(os.Environ(), "CV_TEST_KILL_LEASE_DIR="+dir)
	output, err := child.CombinedOutput()
	var exit *exec.ExitError
	if !errors.As(err, &exit) || exit.ExitCode() != -1 {
		t.Fatalf("子进程未被杀死：%s, %v", output, err)
	}
	reopened, err := store.Open(ctx, dir)
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.Close()
	q = New(reopened, Options{Now: func() time.Time { return now }})
	running, err := reopened.TaskByID(ctx, task.ID)
	if err != nil || running.State != "running" {
		t.Fatalf("租约未在崩溃前落盘：%+v, %v", running, err)
	}
	now = now.Add(leaseDuration)
	if err := q.Tick(ctx); err != nil {
		t.Fatal(err)
	}
	requeued, err := reopened.TaskByID(ctx, task.ID)
	if err != nil || requeued.State != "queued" || requeued.LeaseUntil.Valid {
		t.Fatalf("过期租约恢复失败：%+v, %v", requeued, err)
	}
}

// 单个租约失败与观察者故障均不能阻断后续任务。
func TestRunContinuesAfterFailure(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), 6*time.Second)
	defer cancel()
	backoff := make(chan struct{}, 1)
	logger := slog.New(slog.NewTextHandler(io.Discard, &slog.HandlerOptions{ReplaceAttr: func(_ []string, a slog.Attr) slog.Attr {
		if a.Key == "retry_in" {
			backoff <- struct{}{}
		}
		return a
	}}))
	_, q := openQueue(t, Options{Log: logger, Fault: func(_ string, task Task) error {
		if task.Kind == "bad" {
			return errors.New("诊断故障")
		}
		return nil
	}})
	q.ObserveCompletion(func(context.Context) error { return errors.New("观察者故障") })
	ran := make(chan struct{})
	q.Register("good", func(context.Context, Task) error { close(ran); return nil })
	if _, err := q.Enqueue(ctx, Spec{Kind: "bad"}); err != nil {
		t.Fatal(err)
	}
	done := make(chan error, 1)
	go func() { done <- q.Run(ctx) }()
	defer func() { cancel(); <-done }()
	select {
	case <-backoff:
	case <-ctx.Done():
		t.Fatal("未触发租约故障")
	}
	if _, err := q.Enqueue(ctx, Spec{Kind: "good"}); err != nil {
		t.Fatal(err)
	}
	select {
	case <-ran:
	case <-ctx.Done():
		t.Fatal("没有继续调度")
	}
}
