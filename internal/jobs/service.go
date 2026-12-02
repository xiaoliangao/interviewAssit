package jobs

import (
	"context"
	"database/sql"
	"errors"
	"time"

	"cv/internal/applog"
	"cv/internal/core/proposals"
	"cv/internal/profile"
	"cv/internal/store"
	"cv/internal/tasks"
)

type Deps struct {
	DB        *store.DB
	Queue     *tasks.Queue
	Proposals *proposals.Service
	Checker   Checker
	Now       func() time.Time
	Log       *applog.Logger
}

type Service struct {
	db        *store.DB
	queue     *tasks.Queue
	proposals *proposals.Service
	checker   Checker
	now       func() time.Time
	log       *applog.Logger
	profile   *profile.Service
}

var _ Store = (*Service)(nil)

func New(deps Deps) *Service {
	if deps.Now == nil {
		deps.Now = time.Now
	}
	return &Service{
		db: deps.DB, queue: deps.Queue, proposals: deps.Proposals, checker: deps.Checker,
		now: deps.Now, log: deps.Log, profile: profile.New(profile.Deps{DB: deps.DB}),
	}
}

// 采集要先有岗位库才能入库，队列启动前把过期检查接回采集。
func (s *Service) SetChecker(checker Checker) { s.checker = checker }

// Register 安装岗位库自己的处理器。采集和打分分别由 S、R 注册。
func (s *Service) Register() error {
	if s.queue == nil || s.proposals == nil {
		return errors.New("岗位任务和确认卡片尚未接入")
	}
	if err := s.proposals.Register(WatchCard, proposals.Handler{
		Execute: func(context.Context, *sql.Tx, proposals.Item) (proposals.Execution, error) {
			return proposals.Execution{Message: "已知悉"}, nil
		},
	}); err != nil {
		return err
	}
	// 过期检查夹带本地截止和归档，离线时也要跑。
	s.queue.Register(CheckTask, s.dailyCheck)
	return nil
}

func optional(text string) sql.NullString {
	return sql.NullString{String: text, Valid: text != ""}
}

func timestamp(ms int64) sql.NullInt64 {
	return sql.NullInt64{Int64: ms, Valid: true}
}

func msPtr(value sql.NullInt64) *int64 {
	if !value.Valid {
		return nil
	}
	return &value.Int64
}

func changedRow(table string, id int64, count int64, err error) ([]store.Change, error) {
	if err != nil {
		return nil, err
	}
	if count == 0 {
		return nil, sql.ErrNoRows
	}
	return []store.Change{{Table: table, ID: id}}, nil
}
