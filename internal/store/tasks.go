package store

import (
	"context"
	"database/sql"
	"errors"

	"cv/internal/store/sqlitegen"
)

func nullID(id int64) sql.NullInt64 {
	return sql.NullInt64{Int64: id, Valid: id != 0}
}

func (db *DB) EnqueueTask(ctx context.Context, spec sqlitegen.EnqueueTaskParams) (sqlitegen.Task, error) {
	row, err := db.write.EnqueueTask(ctx, spec)
	if errors.Is(err, sql.ErrNoRows) && spec.IdempotencyKey.Valid {
		return db.TaskByKey(ctx, spec.IdempotencyKey.String)
	}
	db.taskChanged(row, err)
	return row, err
}

func (db *DB) TaskByID(ctx context.Context, id int64) (sqlitegen.Task, error) {
	return db.read.TaskByID(ctx, id)
}

func (db *DB) TaskByKey(ctx context.Context, key string) (sqlitegen.Task, error) {
	return db.read.TaskByKey(ctx, NullString(key))
}

func (db *DB) RecoverExpiredTasks(ctx context.Context, now int64) error {
	return db.Write(ctx, func(tx *sql.Tx) ([]Change, error) {
		rows, err := sqlitegen.New(tx).RecoverExpiredTasks(ctx, now)
		if err != nil {
			return nil, err
		}
		changes := make([]Change, 0, len(rows))
		for _, row := range rows {
			changes = append(changes, Change{Table: "tasks", ID: row.ID})
		}
		return changes, nil
	})
}

func (db *DB) LeaseNextTask(ctx context.Context, now, deadline int64) (sqlitegen.Task, error) {
	row, err := db.write.LeaseNextTask(ctx, sqlitegen.LeaseNextTaskParams{
		NowMs: now, Deadline: sql.NullInt64{Int64: deadline, Valid: true},
	})
	db.taskChanged(row, err)
	return row, err
}

func (db *DB) RenewTask(ctx context.Context, prev sqlitegen.Task, now, deadline int64) (sql.NullInt64, error) {
	lease, err := db.write.RenewTask(ctx, sqlitegen.RenewTaskParams{
		ID: prev.ID, PreviousDeadline: prev.LeaseUntil, NowMs: now,
		Deadline: sql.NullInt64{Int64: deadline, Valid: true},
	})
	db.taskChanged(prev, err)
	return lease, err
}

func (db *DB) FinishTask(ctx context.Context, prev sqlitegen.Task, now, next int64, state, diagnostic string) error {
	row, err := db.write.FinishTask(ctx, sqlitegen.FinishTaskParams{
		ID: prev.ID, PreviousDeadline: prev.LeaseUntil, NowMs: now,
		State: state, NextRunAt: next, LastError: NullString(diagnostic),
	})
	db.taskChanged(row, err)
	return err
}

func (db *DB) ResumeTask(ctx context.Context, id, now int64) error {
	row, err := db.write.ResumeTask(ctx, sqlitegen.ResumeTaskParams{ID: id, NowMs: now})
	db.taskChanged(row, err)
	return err
}

func (db *DB) CancelTask(ctx context.Context, id, now int64) error {
	row, err := db.write.CancelTask(ctx, sqlitegen.CancelTaskParams{ID: id, NowMs: now})
	db.taskChanged(row, err)
	return err
}

func (db *DB) taskChanged(row sqlitegen.Task, err error) {
	if err == nil {
		db.publish(Change{Table: "tasks", ID: row.ID})
	}
}

func (db *DB) EnabledSchedules(ctx context.Context) ([]sqlitegen.Schedule, error) {
	return db.read.EnabledSchedules(ctx)
}

func (db *DB) InsertSchedule(ctx context.Context, input sqlitegen.InsertScheduleParams) (sqlitegen.Schedule, error) {
	row, err := db.write.InsertSchedule(ctx, input)
	if err == nil {
		db.publish(Change{Table: "schedules", ID: row.ID})
	}
	return row, err
}

func (db *DB) EnsureSchedule(ctx context.Context, input sqlitegen.InsertScheduleParams) (sqlitegen.Schedule, error) {
	var row sqlitegen.Schedule
	err := db.Write(ctx, func(tx *sql.Tx) ([]Change, error) {
		q := sqlitegen.New(tx)
		var err error
		row, err = q.ScheduleByKind(ctx, input.TaskKind)
		if errors.Is(err, sql.ErrNoRows) {
			row, err = q.InsertSchedule(ctx, input)
			if err == nil {
				return []Change{{Table: "schedules", ID: row.ID}}, nil
			}
		}
		return nil, err
	})
	return row, err
}

func (db *DB) SetScheduleEnabled(ctx context.Context, id, now int64, enabled bool) error {
	var flag int64
	if enabled {
		flag = 1
	}
	row, err := db.write.SetScheduleEnabled(ctx, sqlitegen.SetScheduleEnabledParams{
		ID: id, Enabled: flag, NowMs: now,
	})
	if err == nil {
		db.publish(Change{Table: "schedules", ID: row.ID})
	}
	return err
}

func (db *DB) LatestScheduledTask(ctx context.Context, scheduleID int64) (sqlitegen.Task, error) {
	return db.read.LatestScheduledTask(ctx, nullID(scheduleID))
}
