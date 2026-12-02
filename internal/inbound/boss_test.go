package inbound

import (
	"context"
	"database/sql"
	"errors"
	"net"
	"slices"
	"testing"
	"time"

	"cv/internal/browser"
	"cv/internal/browser/boss"
	"cv/internal/followup"
	"cv/internal/store"
	"cv/internal/tasks"
)

type fakeBoss struct {
	thread       boss.Thread
	chat         boss.Chat
	opened, read int
	openErr      error
}

func (b *fakeBoss) OpenChat(context.Context, string) (browser.Page, func(), error) {
	b.opened++
	return nil, func() {}, b.openErr
}

func (b *fakeBoss) Threads(context.Context, browser.Page) ([]boss.Thread, error) {
	return []boss.Thread{b.thread, {Key: "quiet-thread"}}, nil
}

func (b *fakeBoss) Read(_ context.Context, _ browser.Page, key string) (boss.Chat, error) {
	b.read++
	if key != b.chat.ThreadKey {
		return boss.Chat{}, errors.New("不该轮询无更新的会话")
	}
	return b.chat, nil
}

func TestBossPollKeepsLegacyOutgoingAndMarksPeerRead(t *testing.T) {
	ctx := t.Context()
	now := time.Date(2026, 11, 30, 12, 0, 0, 0, time.UTC)
	db, err := store.Open(ctx, t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	err = db.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		for _, stmt := range []string{
			"INSERT INTO companies(id, name, updated_at) VALUES (1, '示例公司', 1)",
			"INSERT INTO jobs(id, platform, external_id, company_id, title, dedupe_key, fetched_at, created_at, updated_at) VALUES (1, 'boss', 'fixture-job', 1, '开发', '测试', 1, 1, 1)",
			"INSERT INTO targets(id, name, job_type, created_at, updated_at) VALUES (1, '方向', 'social', 1, 1)",
			"INSERT INTO applications(id, job_id, target_id, channel, status, created_at, updated_at) VALUES (1, 1, 1, 'boss', 'greeted', 1, 1)",
			`INSERT INTO messages(channel, thread_key, direction, application_id, body, parsed, received_at, created_at)
			 VALUES ('boss', 'fixture-thread', 'out', 1, '您好。', '{"boss_key":"id:m1","kind":"text"}', 1, 1)`,
		} {
			if _, err := tx.ExecContext(ctx, stmt); err != nil {
				return nil, err
			}
		}
		_, err := tx.ExecContext(ctx, "UPDATE messages SET received_at=?", now.UnixMilli())
		return nil, err
	})
	if err != nil {
		t.Fatal(err)
	}
	fixture := &fakeBoss{
		thread: boss.Thread{Key: "fixture-thread", JobKey: "fixture-job", Unread: 5, LastMessageID: "m6"},
		chat: boss.Chat{
			ThreadKey: "fixture-thread", JobKey: "fixture-job",
			Messages: []boss.Message{
				{ID: "m1", Text: "您好。", Direction: "out"},
				{ID: "m2", Text: "方便发简历吗？", Direction: "in"},
				{ID: "m3", Text: "周三下午三点？", Direction: "in"},
				{ID: "m4", Text: "方便留一个微信吗？", Direction: "in"},
				{ID: "m5", Text: "自动回复：您好。", Direction: "system"},
				{ID: "m6", Text: "打招呼已发送", Direction: "system"},
			},
			Signals: map[string]boss.MessageSignal{"m3": {Kind: followup.FlagInterviewCard}},
		},
	}
	queue := tasks.New(db, tasks.Options{Now: func() time.Time { return now }, Probe: func(context.Context) bool { return true }})
	queue.SetPlatformInterval("boss", 0)
	signals := &fakeSignals{db: db}
	s := New(Deps{DB: db, Queue: queue, Boss: fixture, Signals: signals, TestMode: true,
		BossURL: "http://127.0.0.1:9999/collect/B-inbound.html", Now: func() time.Time { return now },
	})

	if err := queue.SetPausedAll(ctx, true); err != nil {
		t.Fatal(err)
	}
	s.schedule(ctx, bossTask, "boss")
	s.schedule(ctx, bossTask, "boss")
	if ran, err := queue.RunOne(ctx); err != nil || ran || fixture.opened != 0 {
		t.Fatalf("护盾暂停时不应打开 BOSS：%v %v %d", ran, err, fixture.opened)
	}
	if err := queue.SetPausedAll(ctx, false); err != nil {
		t.Fatal(err)
	}
	run := func() {
		t.Helper()
		if ran, err := queue.RunOne(ctx); err != nil || !ran {
			t.Fatalf("轮询任务：%v %v", ran, err)
		}
	}
	run()
	if fixture.read != 1 || len(signals.calls) != 5 {
		t.Fatalf("首次轮询：read=%d, calls=%v", fixture.read, signals.calls)
	}

	fixture.thread.Unread = 0
	fixture.chat.Signals["m1"] = boss.MessageSignal{PeerRead: true}
	now = now.Add(BossInterval)
	s.schedule(ctx, bossTask, "boss")
	run()

	rows := readTestMessages(t, db)
	flags := []string{followup.FlagPeerRead, followup.FlagResumeRequest, followup.FlagInterviewCard,
		followup.FlagContactRequest, followup.FlagAutoReply, followup.FlagGreetingReceipt}
	if len(rows) != len(flags) || rows[0].id != 1 || fixture.read != 2 || len(signals.calls) != 5 {
		t.Fatalf("聊天去重和识别：rows=%+v, read=%d, calls=%v", rows, fixture.read, signals.calls)
	}
	for i, row := range rows {
		if !slices.Equal(row.flags, []string{flags[i]}) || !row.application.Valid || row.application.Int64 != 1 {
			t.Errorf("聊天记录 %d 标记或归属错误：%+v", i, row)
		}
	}
	if rows[0].direction != "out" || rows[0].signaled.Valid {
		t.Fatalf("已读标记应在发出的一行：%+v", rows[0])
	}

	now = now.Add(BossInterval)
	s.schedule(ctx, bossTask, "boss")
	run()
	if fixture.read != 2 {
		t.Fatal("无更新且已收到已读回执的会话应跳过")
	}
	if New(Deps{Boss: fixture, TestMode: true, BossURL: defaultBossURL}).canPollBoss() {
		t.Fatal("自检模式不得连真站")
	}
}

func seedRecentBossJob(t *testing.T, db *store.DB, now time.Time) {
	t.Helper()
	if err := db.Write(t.Context(), func(tx *sql.Tx) ([]store.Change, error) {
		if _, err := tx.Exec("INSERT INTO companies(id,name,updated_at) VALUES(1,'示例公司',1)"); err != nil {
			return nil, err
		}
		_, err := tx.Exec("INSERT INTO jobs(platform,external_id,company_id,title,dedupe_key,fetched_at,created_at,updated_at,greeted_at,reply_state) VALUES('boss','fixture-job',1,'开发','fixture',1,1,1,?,'waiting')", now.UnixMilli())
		return nil, err
	}); err != nil {
		t.Fatal(err)
	}
}

func TestPeriodicCollectionRequiresAccountOrBossHistory(t *testing.T) {
	ctx := t.Context()
	now := time.Date(2026, 11, 30, 12, 0, 0, 0, time.UTC)
	db, err := store.Open(ctx, t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	queue := tasks.New(db, tasks.Options{Now: func() time.Time { return now }, Probe: func(context.Context) bool { return true }})
	queue.SetPlatformInterval("boss", 0)
	fixture := &fakeBoss{openErr: boss.ErrLoginRequired}
	deps := Deps{
		DB: db, Queue: queue, TestMode: true, Boss: fixture, BossURL: "http://127.0.0.1/collect/B-inbound.html",
		Now: func() time.Time { return now },
		Dial: func(context.Context, string) (net.Conn, error) {
			return nil, errors.New("没有邮箱账号时不应连接 IMAP")
		},
	}
	s := New(deps)
	check := func(want bool) {
		t.Helper()
		if ran, err := queue.RunOne(ctx); err != nil || ran != want {
			t.Fatalf("RunOne = %v, %v, want ran=%v", ran, err, want)
		}
	}
	if err := db.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		_, err := tx.ExecContext(ctx, `INSERT INTO messages
			(channel, thread_key, direction, body, received_at, created_at, source_key)
			VALUES ('email', 'sample', 'in', '面试邀请', 1, 1, 'email:sample')`)
		return nil, err
	}); err != nil {
		t.Fatal(err)
	}
	s.schedule(ctx, mailTask, "imap")
	s.schedule(ctx, bossTask, "boss")
	check(false)
	if _, err := queue.Enqueue(ctx, tasks.Spec{Kind: bossTask, Platform: "boss"}); err != nil {
		t.Fatal(err)
	}
	check(true)
	if fixture.opened != 0 {
		t.Fatal("旧队列里遗留的 BOSS 任务也要重新检查门槛")
	}

	if err := db.PutSetting(ctx, "outreach.draft:fixture", []byte(`{"thread":{"key":"fixture"}}`)); err != nil {
		t.Fatal(err)
	}
	s.schedule(ctx, bossTask, "boss")
	check(false)
	seedRecentBossJob(t, db, now)
	s.schedule(ctx, bossTask, "boss")
	check(true)
	if fixture.opened != 1 {
		t.Fatalf("第 9 步会话应允许轮询，打开次数 %d", fixture.opened)
	}

	s = New(deps)
	now = now.Add(bossLoginBackoff - BossInterval)
	s.schedule(ctx, bossTask, "boss")
	check(false)
	if _, err := queue.Enqueue(ctx, tasks.Spec{Kind: bossTask, Platform: "boss"}); err != nil {
		t.Fatal(err)
	}
	check(true)
	if fixture.opened != 1 {
		t.Fatal("退避期间，队列里的旧任务也不能打开页面")
	}

	now = now.Add(BossInterval)
	fixture.openErr = nil
	s.schedule(ctx, bossTask, "boss")
	check(true)
	if fixture.opened != 2 {
		t.Fatalf("6 小时后应恢复轮询，打开次数 %d", fixture.opened)
	}
}

type waitingBossPage struct {
	browser.Page
	started chan struct{}
}

func (p waitingBossPage) WaitIdle(ctx context.Context, _ time.Duration) error {
	close(p.started)
	<-ctx.Done()
	return ctx.Err()
}

func TestBossTaskStopsAfterCancel(t *testing.T) {
	for _, stage := range []string{"OpenChat", "WaitIdle", "平台节流"} {
		t.Run(stage, func(t *testing.T) {
			ctx, cancel := context.WithCancel(t.Context())
			defer cancel()
			db, err := store.Open(ctx, t.TempDir())
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() { _ = db.Close() })
			seedRecentBossJob(t, db, time.Now())
			queue := tasks.New(db, tasks.Options{Probe: func(context.Context) bool { return true }})
			queue.SetPlatformInterval("boss", 0)
			started := make(chan struct{})
			released := make(chan struct{})
			sessions := browser.ProbeSessions("inbound-cancel")
			client := boss.New(boss.Deps{TestMode: true, Gate: queue,
				Open: func(ctx context.Context, kind browser.SessionKind, addr string, mode bool) (browser.Page, func(), error) {
					if stage == "OpenChat" {
						close(started)
						return sessions.OpenHidden(ctx, kind, addr, mode)
					}
					return waitingBossPage{started: started}, func() { close(released) }, nil
				},
			})
			s := New(Deps{DB: db, Queue: queue, Boss: client, TestMode: true,
				BossURL: "http://127.0.0.1/collect/B-inbound.html",
			})
			done := make(chan error, 1)
			if stage == "平台节流" {
				queue.SetPlatformInterval("boss", time.Hour)
				if err := queue.Wait(ctx, "boss"); err != nil {
					t.Fatal(err)
				}
				s = New(Deps{Queue: queue})
				go func() {
					close(started)
					done <- s.wait(ctx, "boss")
				}()
			} else {
				s.schedule(ctx, bossTask, "boss")
				go func() {
					_, err := queue.RunOne(ctx)
					done <- err
				}()
			}
			select {
			case <-started:
			case <-time.After(time.Second):
				t.Fatal("测试没有进入等待阶段")
			}
			select {
			case err := <-done:
				t.Fatalf("取消前就退出了：%v", err)
			case <-time.After(25 * time.Millisecond):
			}
			cancel()
			select {
			case err := <-done:
				if !errors.Is(err, context.Canceled) {
					t.Fatalf("期望取消，实际：%v", err)
				}
			case <-time.After(time.Second):
				t.Fatal("取消后一秒内未退出")
			}
			if stage == "WaitIdle" {
				select {
				case <-released:
				default:
					t.Fatal("取消等待后未释放页面")
				}
			}
		})
	}
}
