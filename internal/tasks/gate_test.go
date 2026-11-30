package tasks

import (
	"context"
	"errors"
	"fmt"
	"net"
	"sync/atomic"
	"syscall"
	"testing"
	"time"

	"cv/internal/browser"
)

func expectBlockedWait(t *testing.T, wait func(context.Context) error) {
	t.Helper()
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Millisecond)
	defer cancel()
	if err := wait(ctx); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("等待应持续到上下文到期：%v", err)
	}
}

func TestPageYieldAndSharedActionIntervals(t *testing.T) {
	ctx := t.Context()
	now := time.Unix(1000, 0)
	db, q := openQueue(t, Options{Now: func() time.Time { return now }})
	waitBoss := func(ctx context.Context) error { return q.Wait(ctx, "BOSS") }
	waitOther := func(ctx context.Context) error { return q.Wait(ctx, "other") }

	q.Yield("boss", browser.YieldFor)
	if err := q.WaitForeground(ctx, "boss"); err != nil {
		t.Fatal(err)
	}
	if err := waitOther(ctx); err != nil {
		t.Fatal(err)
	}
	expectBlockedWait(t, waitBoss)
	expectBlockedWait(t, waitOther)
	if raw, err := db.GetSetting(ctx, SettingPlatformIntervals); err != nil || string(raw) != defaultIntervals {
		t.Fatalf("限频设置 = %s, %v", raw, err)
	}
	now = now.Add(time.Second)
	if err := waitOther(ctx); err != nil {
		t.Fatal(err)
	}
	now = now.Add(58 * time.Second)
	expectBlockedWait(t, waitBoss)
	now = now.Add(time.Second)
	if err := waitBoss(ctx); err != nil {
		t.Fatal(err)
	}

	foreground := func(ctx context.Context) error { return q.WaitForeground(ctx, "boss") }
	now = now.Add(2999 * time.Millisecond)
	expectBlockedWait(t, foreground)
	now = now.Add(time.Millisecond)
	if err := foreground(ctx); err != nil {
		t.Fatal(err)
	}
	expectBlockedWait(t, waitBoss)

	if err := db.PutSetting(ctx, SettingPlatformIntervals, []byte(`{"boss":"5s","*":"1s"}`)); err != nil {
		t.Fatal(err)
	}
	now = now.Add(4 * time.Second)
	expectBlockedWait(t, waitBoss)
	now = now.Add(time.Second)
	if err := waitBoss(ctx); err != nil {
		t.Fatal(err)
	}
}

func TestOfflineProbeAndRecovery(t *testing.T) {
	for _, networkErr := range []error{
		browser.ErrOffline, &net.DNSError{Err: "夹具 DNS 错误"}, syscall.ECONNREFUSED,
	} {
		t.Run(fmt.Sprintf("%T", networkErr), func(t *testing.T) {
			ctx := t.Context()
			now := time.Unix(1000, 0)
			probes := 0
			db, q := openQueue(t, Options{
				Now: func() time.Time { return now },
				Probe: func(context.Context) bool {
					probes++
					return probes == 2
				},
			})
			calls := 0
			q.RegisterWith("net", func(context.Context, Task) error {
				calls++
				if calls == 1 {
					return fmt.Errorf("夹具：%w", networkErr)
				}
				return nil
			}, TaskOptions{Network: true})
			local := 0
			q.Register("local", func(context.Context, Task) error { local++; return nil })
			first, err := q.Enqueue(ctx, Spec{Kind: "net"})
			if err != nil {
				t.Fatal(err)
			}
			if _, err := q.Enqueue(ctx, Spec{Kind: "local"}); err != nil {
				t.Fatal(err)
			}
			var notifications atomic.Int32
			off := q.OnStatus(func() { notifications.Add(1) })
			defer off()
			if ran, err := q.RunOne(ctx); !ran || err != nil {
				t.Fatalf("断网任务 = %v, %v", ran, err)
			}
			row, err := db.TaskByID(ctx, first.ID)
			if err != nil || row.State != "queued" || row.Attempts != 0 || row.LastError.Valid {
				t.Fatalf("任务消耗了次数或保留错误：%+v, %v", row, err)
			}
			if status, err := q.Status(ctx); err != nil || !status.Offline || notifications.Load() == 0 {
				t.Fatalf("离线状态 = %+v, %v", status, err)
			}
			if err := q.Wait(ctx, "boss"); !errors.Is(err, browser.ErrOffline) {
				t.Fatalf("页面闸门离线错误 = %v", err)
			}
			if ran, err := q.RunOne(ctx); !ran || err != nil || calls != 1 || local != 1 {
				t.Fatalf("离线时本地任务 = %v, %v，网络/本地次数 %d/%d", ran, err, calls, local)
			}
			for _, tt := range []struct {
				elapsed time.Duration
				probes  int
				online  bool
			}{
				{59 * time.Second, 0, false}, {time.Second, 1, false},
				{59 * time.Second, 1, false}, {time.Second, 2, true},
			} {
				now = now.Add(tt.elapsed)
				ran, err := q.RunOne(ctx)
				if err != nil || ran != tt.online || probes != tt.probes {
					t.Fatalf("探测次数 = %d，任务有执行 = %t，错误 = %v", probes, ran, err)
				}
			}
			row, err = db.TaskByID(ctx, first.ID)
			if err != nil || row.State != "done" || row.Attempts != 1 || calls != 2 {
				t.Fatalf("恢复后的网络任务 = %+v, %v，执行 %d 次", row, err, calls)
			}
			if status, err := q.Status(ctx); err != nil || status.Offline {
				t.Fatalf("联网状态 = %+v, %v", status, err)
			}
		})
	}
}

func TestPauseAllStopsRunningAtNextAction(t *testing.T) {
	ctx := t.Context()
	db, q := openQueue(t, Options{})
	q.SetPlatformInterval("boss", 0)
	started := make(chan struct{})
	resume := make(chan struct{})
	q.Register("jobs.collect", func(ctx context.Context, _ Task) error {
		SetProgress(ctx, "第 6 页")
		close(started)
		<-resume
		return q.Wait(ctx, "boss")
	})
	first, err := q.Enqueue(ctx, Spec{Kind: "jobs.collect", Platform: "boss"})
	if err != nil {
		t.Fatal(err)
	}
	var updates atomic.Int32
	off := q.OnStatus(func() { updates.Add(1) })
	done := make(chan error, 1)
	go func() {
		_, err := q.RunOne(ctx)
		done <- err
	}()
	<-started
	defer func() {
		select {
		case <-resume:
		default:
			close(resume)
			<-done
		}
	}()
	status, err := q.Status(ctx)
	if err != nil || len(status.Running) != 1 || status.Running[0].ID != first.ID ||
		status.Running[0].KindLabel != "采集岗位" || status.Running[0].Progress != "第 6 页" {
		t.Fatalf("进行中状态 = %+v, %v", status, err)
	}
	if updates.Load() < 2 {
		t.Fatal("未收到租约或进度变化通知")
	}
	if err := q.SetPausedAll(ctx, true); err != nil {
		t.Fatal(err)
	}
	if _, err := q.Enqueue(ctx, Spec{Kind: "local"}); err != nil {
		t.Fatal(err)
	}
	if ran, err := q.RunOne(ctx); ran || err != nil {
		t.Fatalf("全部暂停后发出了新租约：%v, %v", ran, err)
	}
	close(resume)
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	row, err := db.TaskByID(ctx, first.ID)
	if err != nil || row.State != "queued" || row.Attempts != 0 {
		t.Fatalf("在跑任务没有无损返回队列：%+v, %v", row, err)
	}

	off()
	previous := updates.Load()
	restarted := New(db, Options{})
	status, err = restarted.Status(ctx)
	if err != nil || !status.PausedAll || len(status.Running) != 0 {
		t.Fatalf("重启后全部暂停 = %+v, %v", status, err)
	}
	if err := restarted.SetPausedAll(ctx, false); err != nil {
		t.Fatal(err)
	}
	q.Register("jobs.collect", func(context.Context, Task) error { return nil })
	if ran, err := q.RunOne(ctx); !ran || err != nil {
		t.Fatalf("恢复全部后无任务执行：%v, %v", ran, err)
	}
	if updates.Load() != previous {
		t.Fatal("退出订阅后仍有通知")
	}
}
