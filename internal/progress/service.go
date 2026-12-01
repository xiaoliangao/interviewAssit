// Package progress 处理收信进度、日程与面试护盾。
package progress

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"log/slog"
	"strconv"
	"sync"
	"time"

	"cv/internal/applications"
	"cv/internal/apply"
	"cv/internal/core/llmcall"
	"cv/internal/core/proposals"
	"cv/internal/followup"
	"cv/internal/jobs"
	"cv/internal/store"
	"cv/internal/store/sqlitegen"
	"cv/internal/tasks"
)

const (
	IngestTask  = "progress.ingest"
	StaleTask   = "progress.stale"
	EffectsTask = "progress.followup"
	CardSignal  = "progress.signal"
	CardStale   = "progress.stale"
)

type Queue interface {
	Register(string, tasks.Handler)
	RegisterWith(string, tasks.Handler, tasks.TaskOptions)
	Resume(context.Context, int64) error
	Enqueue(context.Context, tasks.Spec) (tasks.Task, error)
	EnqueueTx(context.Context, *sql.Tx, tasks.Spec) (tasks.Task, error)
}

type Applications interface {
	apply.Applications
	Add(context.Context, applications.AddInput) (applications.AddResult, error)
	CanTransition(apply.Application, apply.Status) error
	TransitionTx(context.Context, *sql.Tx, int64, apply.Status, apply.Basis, string, int64) ([]store.Change, error)
}

type Jobs interface {
	Get(context.Context, int64) (jobs.JobView, error)
}

type Deps struct {
	DB        *store.DB
	Queue     Queue
	Caller    llmcall.Caller
	Proposals proposals.Creator
	Apps      Applications
	Jobs      Jobs
	Offers    followup.Offers
	Library   followup.Library
	Prep      followup.Prep
	Notifier  followup.Notifier
	Triage    Triage // 邮件分拣（Jev）；nil 时所有收进来的邮件都交给主模型
	Now       func() time.Time
	Log       func(context.Context, string, slog.Level, string) error
}

type Service struct {
	deps Deps

	shieldMu        sync.Mutex
	shieldListeners map[uint64]func(followup.ShieldState)
	shieldNext      uint64
	shieldEvents    []followup.ShieldState
	shieldEmitting  bool
}

var (
	_ followup.Signals = (*Service)(nil)
	_ followup.Agenda  = (*Service)(nil)
	_ followup.Shield  = (*Service)(nil)
)

func New(deps Deps) *Service {
	if deps.Now == nil {
		deps.Now = time.Now
	}
	s := &Service{deps: deps, shieldListeners: make(map[uint64]func(followup.ShieldState))}
	if deps.Queue != nil {
		deps.Queue.RegisterWith(IngestTask, s.runIngest, tasks.TaskOptions{Network: true})
		deps.Queue.Register(StaleTask, func(ctx context.Context, task tasks.Task) error {
			return s.RunStale(ctx, task.ID)
		})
		deps.Queue.Register(EffectsTask, s.runEffect)
	}
	return s
}

func (s *Service) EnsureSchedules(ctx context.Context) error {
	now := s.deps.Now()
	midnight := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, now.Location())
	_, err := s.deps.DB.EnsureSchedule(ctx, sqlitegen.InsertScheduleParams{
		Rule: "daily 09:00", TaskKind: StaleTask, Params: "{}", CreatedAt: midnight.UnixMilli(), UpdatedAt: now.UnixMilli(),
	})
	return err
}

// Run 用宿主的退出上下文驱动自动护盾和提醒。
func (s *Service) Run(ctx context.Context) error {
	ticker := time.NewTicker(time.Second)
	defer ticker.Stop()
	var nextReminder time.Time
	for {
		err := s.TickShield(ctx)
		now := s.deps.Now()
		if nextReminder.IsZero() || !now.Before(nextReminder) || now.Before(nextReminder.Add(-time.Minute)) {
			err = errors.Join(err, s.RunReminders(ctx))
			nextReminder = now.Add(time.Minute)
		}
		if err != nil && ctx.Err() == nil && s.deps.Log != nil {
			_ = s.deps.Log(ctx, "progress", slog.LevelError, "更新日程或护盾失败")
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-ticker.C:
		}
	}
}

func intValue(n int64) sql.NullInt64 { return sql.NullInt64{Int64: n, Valid: true} }

func nullableInt(n *int64) sql.NullInt64 {
	if n == nil {
		return sql.NullInt64{}
	}
	return intValue(*n)
}

func optionalID(n int64) sql.NullInt64 {
	return sql.NullInt64{Int64: n, Valid: n > 0}
}

func intPtr(n sql.NullInt64) *int64 {
	if !n.Valid {
		return nil
	}
	return &n.Int64
}

func optionalText(text string) sql.NullString {
	return sql.NullString{String: text, Valid: text != ""}
}

func keyFor(prefix string, id int64) string {
	return prefix + strconv.FormatInt(id, 10)
}

func readSetting(ctx context.Context, q *sqlitegen.Queries, key string, dest any) error {
	value, err := q.GetSetting(ctx, key)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	return json.Unmarshal([]byte(value), dest)
}

func saveSetting(ctx context.Context, q *sqlitegen.Queries, key string, value any, now int64) error {
	raw, err := json.Marshal(value)
	if err != nil {
		return err
	}
	_, err = q.PutSetting(ctx, sqlitegen.PutSettingParams{Key: key, Value: string(raw), UpdatedAt: now})
	return err
}
