package library

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"

	"cv/internal/store"
	"cv/internal/store/sqlitegen"
	"cv/internal/tasks"
)

type collectParams struct {
	ApplicationID int64 `json:"application_id,omitempty"`
	TargetID      int64 `json:"target_id"`
}

func stoppedKey(targetID int64) string { return fmt.Sprintf("library.stopped.%d", targetID) }
func initialKey(appID int64) string    { return fmt.Sprintf("library.initial:%d", appID) }

// StartDaily 随宿主启动。新建方向时补登记，返回的函数在宿主关闭时解除订阅。
func (s *Service) StartDaily(ctx context.Context) (func(), error) {
	if s.deps.Queue == nil {
		return nil, errors.New("面经任务队列尚未接入")
	}
	off := s.deps.DB.Subscribe(func(change store.Change) {
		if change.Table != "targets" || ctx.Err() != nil {
			return
		}
		if err := s.ensureSchedules(ctx); err != nil && s.deps.Log != nil {
			_ = s.deps.Log.Log(ctx, "library", slog.LevelWarn, "无法登记面经采集日程")
		}
	})
	if err := s.ensureSchedules(ctx); err != nil {
		off()
		return nil, err
	}
	return off, nil
}

func (s *Service) ensureSchedules(ctx context.Context) error {
	return s.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		ids, err := sqlitegen.New(tx).LibraryScheduleTargets(ctx)
		if err != nil {
			return nil, err
		}
		var changes []store.Change
		for _, id := range ids {
			params, err := json.Marshal(collectParams{TargetID: id})
			if err != nil {
				return nil, err
			}
			rule, err := s.deps.Queue.AddDailyTx(ctx, tx, DailyRule, DailyTask, params)
			if err != nil {
				return nil, err
			}
			changes = append(changes, store.Change{Table: "schedules", ID: rule.ID})
		}
		return changes, nil
	})
}

func (s *Service) enqueueCollection(ctx context.Context, tx *sql.Tx, app sqlitegen.LibraryApplicationRow, key string) (tasks.Task, error) {
	params, err := json.Marshal(collectParams{ApplicationID: app.ID, TargetID: app.TargetID})
	if err != nil {
		return tasks.Task{}, err
	}
	return s.deps.Queue.EnqueueTx(ctx, tx, tasks.Spec{Kind: CollectTask, Params: params, IdempotencyKey: key})
}

func (s *Service) Refresh(ctx context.Context, appID int64) (int64, error) {
	if s.deps.Queue == nil {
		return 0, errors.New("面经任务队列尚未接入")
	}
	var id int64
	err := s.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		q := sqlitegen.New(tx)
		app, err := application(ctx, q, appID)
		if err != nil || !formallyApplied(app) || app.Stopped {
			return nil, err
		}
		active, err := q.LibraryActiveCollection(ctx, appID)
		if err != nil {
			return nil, err
		}
		if len(active) != 0 {
			id = active[0]
			return nil, nil
		}
		key := initialKey(app.ID)
		if _, err := q.TaskByKey(ctx, nullable(key)); err == nil {
			key = ""
		} else if !errors.Is(err, sql.ErrNoRows) {
			return nil, err
		}
		task, err := s.enqueueCollection(ctx, tx, app, key)
		id = task.ID
		return []store.Change{{Table: "tasks", ID: task.ID}}, err
	})
	return id, err
}

func (s *Service) daily(ctx context.Context, task tasks.Task) error {
	var params collectParams
	if err := json.Unmarshal([]byte(task.Params), &params); err != nil {
		return err
	}
	if params.TargetID <= 0 {
		return errors.New("面经采集日程缺少求职方向")
	}
	return s.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		q := sqlitegen.New(tx)
		ids, err := q.LibraryNewApplications(ctx, params.TargetID)
		if err != nil {
			return nil, err
		}
		var changes []store.Change
		for _, id := range ids {
			app, err := application(ctx, q, id)
			if err != nil {
				return nil, err
			}
			next, err := s.enqueueCollection(ctx, tx, app, initialKey(id))
			if err != nil {
				return nil, err
			}
			changes = append(changes, store.Change{Table: "tasks", ID: next.ID})
		}
		return changes, nil
	})
}

func (*Service) Label() string { return "面经采集" }

func (s *Service) Pending(ctx context.Context, targetID int64) ([]string, error) {
	lines := make([]string, 0)
	err := s.read(ctx, func(q *sqlitegen.Queries) error {
		rows, err := q.LibraryPendingCollections(ctx, targetID)
		if err != nil {
			return err
		}
		for _, row := range rows {
			lines = append(lines, row.Company+" · "+row.Role+"的面经采集任务")
		}
		schedules, err := q.LibraryEnabledSchedules(ctx, targetID)
		if len(schedules) > 0 {
			lines = append(lines, "该方向每天的面经采集排程")
		}
		return err
	})
	return lines, err
}

func (s *Service) Stop(ctx context.Context, targetID int64) error {
	if targetID <= 0 {
		return errors.New("缺少求职方向")
	}
	now := s.deps.Now().UnixMilli()
	err := s.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		q := sqlitegen.New(tx)
		key := stoppedKey(targetID)
		if err := q.LibrarySetMarker(ctx, sqlitegen.LibrarySetMarkerParams{Key: key, Value: "true", UpdatedAt: now}); err != nil {
			return nil, err
		}
		schedules, err := q.LibraryDisableSchedules(ctx, sqlitegen.LibraryDisableSchedulesParams{TargetID: targetID, NowMs: now})
		if err != nil {
			return nil, err
		}
		canceled, err := q.LibraryCancelTasks(ctx, sqlitegen.LibraryCancelTasksParams{TargetID: targetID, NowMs: now})
		if err != nil {
			return nil, err
		}
		changes := []store.Change{{Table: "settings"}}
		for _, id := range schedules {
			changes = append(changes, store.Change{Table: "schedules", ID: id})
		}
		for _, id := range canceled {
			changes = append(changes, store.Change{Table: "tasks", ID: id})
		}
		return changes, nil
	})
	if err != nil {
		return err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, active := range s.active {
		if active.targetID == targetID {
			active.cancel()
		}
	}
	return nil
}
