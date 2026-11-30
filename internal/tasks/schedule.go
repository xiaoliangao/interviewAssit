package tasks

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"cv/internal/store/sqlitegen"
)

const (
	backupKind = "backup"
	backupRule = "daily 00:00"
)

func randomTraceID() string {
	var id [16]byte
	rand.Read(id[:])
	return hex.EncodeToString(id[:])
}

// RegisterBackup 装上备份处理函数，并且只创建一条内置规则。
func (q *Queue) RegisterBackup(ctx context.Context) error {
	q.Register(backupKind, func(ctx context.Context, task Task) error {
		// 重跑同一任务时仍使用原来的备份目录名。
		_, err := q.db.Backup(ctx, time.UnixMilli(task.CreatedAt))
		return err
	})
	now := q.now()
	first := startOfDay(now)
	_, err := q.db.EnsureSchedule(ctx, sqlitegen.InsertScheduleParams{
		Rule: backupRule, TaskKind: backupKind, Params: "{}",
		CreatedAt: first.UnixMilli(), UpdatedAt: now.UnixMilli(),
	})
	return err
}

func (q *Queue) AddDaily(ctx context.Context, rule, kind string, params json.RawMessage) (sqlitegen.Schedule, error) {
	input, err := q.dailyInput(rule, kind, params)
	if err != nil {
		return sqlitegen.Schedule{}, err
	}
	return q.db.InsertSchedule(ctx, input)
}

// AddDailyTx 把卡片决定和定时规则放进同一事务。调用方提交后发布 schedules 变更。
func (q *Queue) AddDailyTx(ctx context.Context, tx *sql.Tx, rule, kind string, params json.RawMessage) (sqlitegen.Schedule, error) {
	input, err := q.dailyInput(rule, kind, params)
	if err != nil {
		return sqlitegen.Schedule{}, err
	}
	return sqlitegen.New(tx).InsertSchedule(ctx, input)
}

func (q *Queue) dailyInput(rule, kind string, params json.RawMessage) (sqlitegen.InsertScheduleParams, error) {
	if _, err := parseDaily(rule); err != nil {
		return sqlitegen.InsertScheduleParams{}, err
	}
	if kind == "" || kind == backupKind {
		return sqlitegen.InsertScheduleParams{}, errors.New("定时任务种类无效")
	}
	if len(params) == 0 {
		params = json.RawMessage("{}")
	}
	if _, err := scheduledPlatform(string(params)); err != nil {
		return sqlitegen.InsertScheduleParams{}, err
	}
	now := q.now().UnixMilli()
	return sqlitegen.InsertScheduleParams{
		Rule: rule, TaskKind: kind, Params: string(params), CreatedAt: now, UpdatedAt: now,
	}, nil
}

func (q *Queue) SetScheduleEnabled(ctx context.Context, id int64, enabled bool) error {
	return q.db.SetScheduleEnabled(ctx, id, q.now().UnixMilli(), enabled)
}

func (q *Queue) enqueueDue(ctx context.Context, now time.Time) error {
	rules, err := q.db.EnabledSchedules(ctx)
	if err != nil {
		return err
	}
	for _, rule := range rules {
		at, err := parseDaily(rule.Rule)
		if err != nil {
			return fmt.Errorf("定时规则 %d：%w", rule.ID, err)
		}
		due := occurrence(now, at)
		if rule.TaskKind == backupKind {
			due, err = q.backupDue(ctx, rule)
			if err != nil {
				return err
			}
		}
		if due.IsZero() || due.After(now) || due.UnixMilli() < rule.CreatedAt {
			continue
		}
		key := fmt.Sprintf("%s%d:%d", scheduledPrefix, rule.ID, due.UnixMilli())
		if _, err := q.db.TaskByKey(ctx, key); err == nil {
			continue
		} else if !errors.Is(err, sql.ErrNoRows) {
			return err
		}

		platform, err := scheduledPlatform(rule.Params)
		if err != nil {
			return fmt.Errorf("定时规则 %d：%w", rule.ID, err)
		}
		spec := Spec{Kind: rule.TaskKind, Params: json.RawMessage(rule.Params), Platform: platform, IdempotencyKey: key, RunAt: due}
		if _, err := q.enqueue(ctx, spec, rule.ID, now); err != nil && !errors.Is(err, sql.ErrNoRows) {
			return err
		}
	}
	return nil
}

func scheduledPlatform(params string) (string, error) {
	var fields struct {
		Platform string `json:"platform"`
	}
	if !strings.HasPrefix(strings.TrimSpace(params), "{") || json.Unmarshal([]byte(params), &fields) != nil {
		return "", errors.New("定时任务参数须为 JSON 对象，platform 须为字符串")
	}
	return fields.Platform, nil
}

func parseDaily(rule string) (time.Time, error) {
	value, ok := strings.CutPrefix(rule, "daily ")
	if !ok || len(value) != len("00:00") {
		return time.Time{}, errors.New("定时规则格式为 daily HH:MM")
	}
	at, err := time.Parse("15:04", value)
	if err != nil {
		return time.Time{}, errors.New("定时规则时间无效")
	}
	return at, nil
}

func occurrence(now, at time.Time) time.Time {
	due := time.Date(now.Year(), now.Month(), now.Day(), at.Hour(), at.Minute(), 0, 0, now.Location())
	if now.Before(due) {
		previous := now.AddDate(0, 0, -1)
		due = time.Date(previous.Year(), previous.Month(), previous.Day(), at.Hour(), at.Minute(), 0, 0, now.Location())
	}
	return due
}

func startOfDay(t time.Time) time.Time {
	return time.Date(t.Year(), t.Month(), t.Day(), 0, 0, 0, 0, t.Location())
}

func (q *Queue) backupDue(ctx context.Context, rule sqlitegen.Schedule) (time.Time, error) {
	last, err := q.db.LatestScheduledTask(ctx, rule.ID)
	if errors.Is(err, sql.ErrNoRows) {
		return time.UnixMilli(rule.CreatedAt), nil
	}
	if err != nil {
		return time.Time{}, err
	}
	if last.State == "queued" || last.State == "running" {
		return time.Time{}, nil
	}
	prev := time.UnixMilli(last.UpdatedAt).In(q.startedAt.Location())
	startDay := startOfDay(q.startedAt)
	if startDay.After(startOfDay(prev)) {
		return startDay, nil
	}
	return prev.Add(24 * time.Hour), nil
}
