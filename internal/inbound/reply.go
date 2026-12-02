package inbound

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"log/slog"
	"time"

	"cv/internal/browser"
	"cv/internal/browser/boss"
	"cv/internal/store"
	"cv/internal/tasks"
)

const noReplyReason = "3 天未回复"

type replyJob struct {
	id, greeted, version int64
	job                  boss.GreetingJob
	thread, greeting     string
}

const pendingReplies = "j.platform='boss' AND j.reply_state IN ('waiting','no_reply') AND (j.status<>'archived' OR j.archive_reason=?)"

func (s *Service) replyJobs(ctx context.Context, force bool) ([]replyJob, error) {
	var result []replyJob
	err := s.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `WITH drafts AS MATERIALIZED (
            SELECT a.target_ref, json_extract(s.value,'$.thread.key') AS thread,
                CASE WHEN coalesce(json_extract(s.value,'$.from_job'),0)=0 OR json_extract(s.value,'$.custom_greeting')=1
                     THEN json_extract(s.value,'$.text') END AS greeting
            FROM settings s JOIN outward_actions a ON a.id=json_extract(s.value,'$.action_id')
            WHERE s.key GLOB 'outreach.draft:*' AND a.kind='greet' AND a.state='confirmed'
        )
        SELECT j.id,j.external_id,j.title,c.name,j.greeted_at,j.updated_at,
            coalesce(d.thread,(SELECT CASE WHEN count(DISTINCT m.thread_key)>1 THEN '!' ELSE min(m.thread_key) END
                FROM applications a JOIN messages m ON m.application_id=a.id
                WHERE a.job_id=j.id AND m.channel='boss' AND a.channel='boss'),''), coalesce(d.greeting,'')
        FROM jobs j JOIN companies c ON c.id=j.company_id LEFT JOIN drafts d ON d.target_ref='jobs/'||j.id
        WHERE `+pendingReplies+` AND (? OR j.reply_checked_at IS NULL OR j.reply_checked_at < ? OR j.reply_checked_at <= ?)
        ORDER BY j.reply_checked_at NULLS FIRST, j.id`, noReplyReason, force, s.startedAt, s.deps.Now().Add(-6*time.Hour).UnixMilli())
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var j replyJob
			if err := rows.Scan(&j.id, &j.job.Key, &j.job.Title, &j.job.Company, &j.greeted, &j.version, &j.thread, &j.greeting); err != nil {
				return err
			}
			result = append(result, j)
		}
		return rows.Err()
	})
	return result, err
}

// 与收信共用本轮持有的页面，未到六小时的会话只在手动采集后复核。
func (s *Service) checkReplies(ctx context.Context, p browser.Page, force bool) error {
	reader, ok := s.deps.Boss.(interface {
		CheckReply(context.Context, browser.Page, boss.GreetingJob, string, string) (boss.ReplyObservation, error)
	})
	if !ok {
		return nil
	}
	pending, err := s.replyJobs(ctx, force)
	if err != nil {
		return err
	}
	for i, j := range pending {
		tasks.SetProgress(ctx, fmt.Sprintf("核对 BOSS 回复 %d/%d", i+1, len(pending)))
		observed, err := reader.CheckReply(ctx, p, j.job, j.thread, j.greeting)
		if err != nil {
			var structure *browser.StructureError
			if errors.Is(err, boss.ErrWrongThread) || errors.Is(err, boss.ErrGreetingUnrecognized) ||
				errors.Is(err, browser.ErrScriptResult) || errors.As(err, &structure) {
				logger := s.deps.Log
				if logger == nil {
					logger = slog.Default()
				}
				boss.LogGreetingOutline(ctx, logger, p, fmt.Sprintf("回复检查：岗位 %d", j.id))
				if err := s.noteReplyCheck(ctx, j); err != nil {
					return err
				}
				continue
			}
			return err
		}
		if err := s.recordReply(ctx, j, observed); err != nil {
			return err
		}
	}
	return nil
}

func (s *Service) noteReplyCheck(ctx context.Context, j replyJob) error {
	return s.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		_, err := tx.ExecContext(ctx, "UPDATE jobs SET reply_checked_at=? WHERE id=? AND updated_at=?", s.deps.Now().UnixMilli(), j.id, j.version)
		return nil, err
	})
}

func (s *Service) recordReply(ctx context.Context, j replyJob, obs boss.ReplyObservation) error {
	now := s.deps.Now()
	if !obs.Replied && j.greeted >= now.Add(-72*time.Hour).UnixMilli() {
		return s.noteReplyCheck(ctx, j)
	}
	return s.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		var change sql.Result
		var err error
		if obs.Replied {
			at := obs.At
			if at < j.greeted || at > now.UnixMilli() || at == 0 {
				at = now.UnixMilli()
			}
			change, err = tx.ExecContext(ctx, `UPDATE jobs SET reply_checked_at=?,reply_state='replied',replied_at=?,
                status=CASE WHEN status='archived' AND archive_reason=? THEN 'open' ELSE status END,
                archive_reason=CASE WHEN status='archived' AND archive_reason=? THEN '' ELSE archive_reason END,
                updated_at=max(updated_at+1,?)
                WHERE id=? AND greeted_at=? AND updated_at=? AND reply_state IN ('waiting','no_reply')`, now.UnixMilli(), at, noReplyReason, noReplyReason, now.UnixMilli(), j.id, j.greeted, j.version)
		} else {
			change, err = tx.ExecContext(ctx, `UPDATE jobs SET reply_checked_at=?,reply_state='no_reply',status='archived',archive_reason=?,updated_at=max(updated_at+1,?)
                WHERE id=? AND greeted_at=? AND updated_at=? AND reply_state='waiting' AND status='open'
                AND NOT EXISTS(SELECT 1 FROM applications WHERE job_id=jobs.id AND status NOT IN ('draft','greeted'))`, now.UnixMilli(), noReplyReason, now.UnixMilli(), j.id, j.greeted, j.version)
		}
		if err != nil {
			return nil, err
		}
		n, err := change.RowsAffected()
		if err == nil && n == 0 {
			_, err = tx.ExecContext(ctx, "UPDATE jobs SET reply_checked_at=? WHERE id=? AND updated_at=?", now.UnixMilli(), j.id, j.version)
			return nil, err
		}
		if err != nil {
			return nil, err
		}
		return []store.Change{{Table: "jobs", ID: j.id}}, nil
	})
}
