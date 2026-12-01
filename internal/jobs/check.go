package jobs

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"log/slog"
	"time"

	"cv/internal/browser"
	"cv/internal/store"
	"cv/internal/store/sqlitegen"
	"cv/internal/tasks"
)

const CheckTask = "jobs.check"

var errJobChanged = errors.New("检查时岗位已更新，请重新检查")

func (s *Service) CheckBeforeApply(ctx context.Context, id int64) (CheckState, error) {
	if id <= 0 {
		return "", sql.ErrNoRows
	}
	var job sqlitegen.Job
	err := s.db.ReadTx(ctx, func(tx *sql.Tx) error {
		var err error
		job, err = sqlitegen.New(tx).JobsByID(ctx, id)
		return err
	})
	if err != nil {
		return "", err
	}
	return s.checkJob(ctx, job, fmt.Sprintf("jobs.check:%d", id))
}

func (s *Service) checkJob(ctx context.Context, job sqlitegen.Job, traceID string) (CheckState, error) {
	if err := ctx.Err(); err != nil {
		return "", err
	}
	state := CheckUnreachable
	var blockedErr error
	switch {
	case job.Deadline.Valid && job.Deadline.Int64 <= s.now().UnixMilli():
		state = CheckDeadline
	case job.Url.Valid && job.Url.String != "" && s.checker != nil:
		probed, err := s.checker.Check(ctx, JobRef{
			ID: job.ID, Platform: job.Platform, ExternalID: job.ExternalID, URL: job.Url.String,
		})
		if ctx.Err() != nil {
			return "", ctx.Err()
		}
		var blocked *browser.BlockedError
		var structure *browser.StructureError
		switch {
		case errors.As(err, &blocked), errors.As(err, &structure):
			blockedErr = err
		case err == nil && (probed == CheckOK || probed == CheckClosed || probed == CheckUnreachable || probed == CheckDeadline):
			state = probed
		case s.log != nil:
			_ = s.log.Log(ctx, traceID, slog.LevelWarn, fmt.Sprintf("岗位 %d 的页面暂时无法检查", job.ID))
		}
	}
	err := s.db.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		q := sqlitegen.New(tx)
		current, err := q.JobsByID(ctx, job.ID)
		if err != nil {
			return nil, err
		}
		if current.Url != job.Url || current.Deadline != job.Deadline || current.Status != job.Status || current.CheckedAt != job.CheckedAt {
			return nil, errJobChanged
		}
		now := s.now().UnixMilli()
		if current.Deadline.Valid && current.Deadline.Int64 <= now {
			state = CheckDeadline
		}
		status, updatedAt := current.Status, current.UpdatedAt
		if (state == CheckDeadline || state == CheckClosed) && status != "expired" {
			status, updatedAt = "expired", max(updatedAt+1, now)
		}
		count, err := q.JobsCheckRecord(ctx, sqlitegen.JobsCheckRecordParams{
			ID: job.ID, CheckState: optional(string(state)), NowMs: timestamp(now), Status: status, UpdatedAt: updatedAt,
		})
		return changedRow("jobs", job.ID, count, err)
	})
	if err != nil {
		if blockedErr != nil {
			return "", errors.Join(err, blockedErr)
		}
		return "", err
	}
	return state, blockedErr
}

func dayStart(now time.Time) time.Time {
	return time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, now.Location())
}

func (s *Service) dailyCheck(ctx context.Context, task tasks.Task) error {
	now := s.now()
	var candidates []sqlitegen.Job
	err := s.db.ReadTx(ctx, func(tx *sql.Tx) error {
		var err error
		candidates, err = sqlitegen.New(tx).JobsCheckCandidates(ctx, sqlitegen.JobsCheckCandidatesParams{
			TodayMs: timestamp(dayStart(now).UnixMilli()), NowMs: timestamp(now.UnixMilli()),
		})
		return err
	})
	if err != nil {
		return err
	}
	var probeErr error
	for _, job := range candidates {
		if _, err := s.checkJob(ctx, job, task.TraceID); err != nil {
			if err == errJobChanged || err == sql.ErrNoRows {
				continue
			}
			probeErr = err
			break
		}
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	return errors.Join(probeErr, s.dailyMaintenance(ctx, task.ID, s.now()))
}

func (s *Service) dailyMaintenance(ctx context.Context, taskID int64, now time.Time) error {
	return s.db.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		q := sqlitegen.New(tx)
		var changes []store.Change
		deadlines, err := q.JobsWatchDeadlines(ctx, sqlitegen.JobsWatchDeadlinesParams{
			NowMs: timestamp(now.UnixMilli()), UntilMs: timestamp(now.AddDate(0, 0, 3).UnixMilli()),
		})
		if err != nil {
			return nil, err
		}
		for i := 0; i < len(deadlines); {
			company := deadlines[i]
			var ids []int64
			for i < len(deadlines) && deadlines[i].CompanyID == company.CompanyID {
				ids = append(ids, deadlines[i].JobID)
				i++
			}
			change, err := mergeWatch(ctx, q, company.CompanyID, company.Company, taskID, now, "deadline", ids)
			if err != nil {
				return nil, err
			}
			if change.ID != 0 {
				changes = append(changes, change)
			}
		}
		ids, err := q.JobsArchiveInactive(ctx, sqlitegen.JobsArchiveInactiveParams{
			NowMs: now.UnixMilli(), BeforeMs: now.AddDate(0, 0, -30).UnixMilli(),
		})
		if err != nil {
			return nil, err
		}
		for _, id := range ids {
			changes = append(changes, store.Change{Table: "jobs", ID: id})
		}
		return changes, nil
	})
}
