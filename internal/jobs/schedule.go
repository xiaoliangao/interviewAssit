package jobs

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"strings"
	"time"

	"cv/internal/store"
	"cv/internal/store/sqlitegen"
	"cv/internal/tasks"
)

const defaultCollectTime = "08:00"
const defaultCheckTime = "09:00"

type Schedule struct {
	ID      int64  `json:"id"`
	Time    string `json:"time"`
	Rule    string `json:"rule"`
	Enabled bool   `json:"enabled"`
}

func (s *Service) EnsureSchedules(ctx context.Context) error {
	now := s.now()
	if err := s.updateCollectSchedule(ctx, defaultCollectTime, nil, true); err != nil {
		return err
	}
	_, err := s.db.EnsureSchedule(ctx, sqlitegen.InsertScheduleParams{
		Rule: "daily " + defaultCheckTime, TaskKind: CheckTask, Params: "{}",
		CreatedAt: dayStart(now).UnixMilli(), UpdatedAt: now.UnixMilli(),
	})
	return err
}

func (s *Service) CollectNow(ctx context.Context) (int64, error) {
	if s.queue == nil {
		return 0, errors.New("岗位采集任务队列尚未接入")
	}
	params, _ := json.Marshal(CollectParams{Manual: true})
	row, err := s.queue.Enqueue(ctx, tasks.Spec{Kind: CollectTask, Params: params})
	return row.ID, err
}

func (s *Service) SetCollectTime(ctx context.Context, at string) error {
	return s.updateCollectSchedule(ctx, at, nil, false)
}

type CollectScheduleInput struct {
	Enabled bool   `json:"enabled"`
	Time    string `json:"time"`
}

func (s *Service) SetCollectSchedule(ctx context.Context, in CollectScheduleInput) error {
	return s.updateCollectSchedule(ctx, in.Time, &in.Enabled, false)
}

func (s *Service) updateCollectSchedule(ctx context.Context, at string, enabled *bool, ensure bool) error {
	if _, err := time.Parse("15:04", at); len(at) != len("08:00") || err != nil {
		return errors.New("采集时间须为 24 小时制的 HH:MM")
	}
	now := s.now()
	return s.db.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		q := sqlitegen.New(tx)
		rule := "daily " + at
		row, err := q.ScheduleByKind(ctx, CollectTask)
		if errors.Is(err, sql.ErrNoRows) {
			row, err = q.InsertSchedule(ctx, sqlitegen.InsertScheduleParams{
				Rule: rule, TaskKind: CollectTask, Params: "{}", CreatedAt: dayStart(now).UnixMilli(), UpdatedAt: now.UnixMilli(),
			})
			if enabled == nil {
				enabled = new(bool)
			}
		} else if err == nil && ensure {
			return nil, nil
		}
		if err != nil {
			return nil, err
		}
		flag := row.Enabled
		if enabled != nil {
			flag = 0
			if *enabled {
				flag = 1
			}
		}
		row, err = q.JobsSetCollectRule(ctx, sqlitegen.JobsSetCollectRuleParams{ID: row.ID, Rule: rule, Enabled: flag, NowMs: now.UnixMilli()})
		if err == nil && flag == 0 {
			_, err = tx.ExecContext(ctx, "UPDATE tasks SET state='canceled', updated_at=? WHERE schedule_id=? AND state='queued'", now.UnixMilli(), row.ID)
		}
		return []store.Change{{Table: "schedules", ID: row.ID}}, err
	})
}

func (s *Service) CollectSchedule(ctx context.Context) (Schedule, error) {
	var view Schedule
	err := s.db.ReadTx(ctx, func(tx *sql.Tx) error {
		row, err := sqlitegen.New(tx).ScheduleByKind(ctx, CollectTask)
		if err != nil {
			return err
		}
		view = Schedule{
			ID: row.ID, Time: strings.TrimPrefix(row.Rule, "daily "), Rule: row.Rule, Enabled: row.Enabled != 0,
		}
		return nil
	})
	return view, err
}
