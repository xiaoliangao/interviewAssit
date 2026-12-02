// Package inbound 将邮箱和 BOSS 聊天中的求职消息保存在本机。
package inbound

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"log/slog"
	"net"
	"sync"
	"time"

	"cv/internal/browser"
	"cv/internal/browser/boss"
	"cv/internal/followup"
	"cv/internal/secrets"
	"cv/internal/store"
	"cv/internal/store/sqlitegen"
	"cv/internal/tasks"
)

const (
	mailTask       = "inbound.mail"
	bossTask       = "inbound.boss"
	defaultBossURL = "https://www.zhipin.com/web/geek/chat"
	MailInterval   = 15 * time.Minute
	BossInterval   = 30 * time.Minute
)

type BossReader interface {
	OpenChat(context.Context, string) (browser.Page, func(), error)
	Threads(context.Context, browser.Page) ([]boss.Thread, error)
	Read(context.Context, browser.Page, string) (boss.Chat, error)
}

// DialFunc 返回已完成 TLS 握手的连接。测试可注入本机 IMAP 连接。
type DialFunc func(context.Context, string) (net.Conn, error)

type Deps struct {
	DB       *store.DB
	Secrets  *secrets.File
	Queue    *tasks.Queue
	Signals  followup.Signals
	Boss     BossReader
	Now      func() time.Time
	Log      *slog.Logger
	Dial     DialFunc
	TestMode bool
	BossURL  string
}

type Service struct {
	startedAt  int64
	deps       Deps
	accountsMu sync.Mutex
}

func New(deps Deps) *Service {
	if deps.Now == nil {
		deps.Now = time.Now
	}
	if deps.BossURL == "" && !deps.TestMode {
		deps.BossURL = defaultBossURL
	}
	if deps.Dial == nil && !deps.TestMode {
		deps.Dial = dialTLS
	}
	s := &Service{deps: deps, startedAt: deps.Now().UnixMilli()}
	if deps.Queue != nil {
		opts := tasks.TaskOptions{Network: !deps.TestMode}
		deps.Queue.RegisterWith(mailTask, s.runMail, opts)
		deps.Queue.RegisterWith(bossTask, s.runBoss, opts)
	}
	return s
}

// Run 由宿主和任务队列一起启动。定时器只排任务，具体收取仍受队列管控。
func (s *Service) Run(ctx context.Context) error {
	var pollers sync.WaitGroup
	for _, timer := range []struct {
		kind, platform string
		interval       time.Duration
	}{{mailTask, "imap", MailInterval}, {bossTask, "boss", BossInterval}} {
		pollers.Go(func() {
			var delay tasks.RetryDelay
			for ctx.Err() == nil {
				if err := s.schedule(ctx, timer.kind, timer.platform); err != nil {
					delay.Wait(ctx, s.deps.Log, "收信任务排程失败", err)
					continue
				}
				delay = 0
				select {
				case <-ctx.Done():
					return
				case <-time.After(timer.interval):
				}
			}
		})
	}
	pollers.Wait()
	return ctx.Err()
}

func (s *Service) schedule(ctx context.Context, kind, platform string) error {
	return s.schedulePoll(ctx, kind, platform, false)
}

func (s *Service) QueueBossCheck(ctx context.Context) error {
	return s.schedulePoll(ctx, bossTask, "boss", true)
}

func (s *Service) schedulePoll(ctx context.Context, kind, platform string, force bool) error {
	if s.deps.Queue == nil {
		return errors.New("收信任务队列未配置")
	}
	if (kind == mailTask && s.deps.Dial == nil) || (kind == bossTask && !s.canPollBoss()) {
		return nil
	}
	return s.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		q := sqlitegen.New(tx)
		var due bool
		var err error
		if kind == mailTask {
			due, err = q.InboundHasMailAccounts(ctx)
		} else {
			due, err = s.bossPollDue(ctx, q)
		}
		if err != nil || !due {
			return nil, err
		}
		if force {
			if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM jobs j WHERE `+pendingReplies+`)`, noReplyReason).Scan(&due); err != nil || !due {
				return nil, err
			}
		}
		id, err := q.InboundScheduledTask(ctx, kind)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return nil, err
		}
		params := json.RawMessage(`{"periodic":true}`)
		if force {
			params = json.RawMessage(`{"periodic":true,"check_replies":true}`)
			if id != 0 {
				row, err := q.TaskByID(ctx, id)
				if err != nil {
					return nil, err
				}
				switch row.State {
				case "queued":
					_, err = tx.ExecContext(ctx, "UPDATE tasks SET params=? WHERE id=?", string(params), id)
					return nil, err
				case "waiting_user":
					return nil, nil
				}
			}
		} else if id != 0 {
			return nil, nil
		}
		task, err := s.deps.Queue.EnqueueTx(ctx, tx, tasks.Spec{
			Kind: kind, Platform: platform, Params: params,
		})
		return []store.Change{{Table: "tasks", ID: task.ID}}, err
	})
}

var errSignal = errors.New("消息已保存，识别会在下次收取时重试")

func (s *Service) ingest(ctx context.Context, ids []int64) error {
	if s.deps.Signals == nil {
		return nil
	}
	var failed bool
	for _, id := range ids {
		if err := s.wait(ctx, ""); err != nil {
			return err
		}
		if err := s.deps.Signals.Ingest(ctx, id); err != nil {
			failed = true
		}
	}
	if failed {
		if s.deps.Log != nil {
			s.deps.Log.Warn(errSignal.Error())
		}
		return errSignal
	}
	return nil
}

func (s *Service) retrySignals(ctx context.Context, channel string) error {
	if s.deps.Signals == nil {
		return nil
	}
	var afterID int64
	var failed bool
	for {
		var ids []int64
		err := s.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error {
			var err error
			ids, err = sqlitegen.New(tx).InboundPendingSignals(ctx, sqlitegen.InboundPendingSignalsParams{
				Channel: channel, AfterID: afterID,
			})
			return err
		})
		if err != nil {
			return err
		}
		if len(ids) == 0 {
			if failed {
				return errSignal
			}
			return nil
		}
		err = s.ingest(ctx, ids)
		if err != nil && !errors.Is(err, errSignal) {
			return err
		}
		failed = failed || err != nil
		afterID = ids[len(ids)-1]
	}
}

func (s *Service) wait(ctx context.Context, platform string) error {
	if s.deps.Queue != nil {
		if s.deps.TestMode {
			platform = ""
		}
		return s.deps.Queue.Wait(ctx, platform)
	}
	return ctx.Err()
}

func stringOrNull(v string) sql.NullString {
	return sql.NullString{String: v, Valid: v != ""}
}
