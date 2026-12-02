package jobs

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"time"

	"cv/internal/browser"
	"cv/internal/store"
	"cv/internal/store/sqlitegen"
	"cv/internal/tasks"
)

const (
	CheckTask        = "jobs.check"
	bossCheckLimit   = 10
	otherCheckLimit  = 20
	bossCheckReserve = 5
)

// PageCheckError 只存可写入日志的诊断，不接收网址、页面文字或个人资料。
type PageCheckError string

func (e PageCheckError) Error() string { return string(e) }

type dailyChecker interface {
	CheckDaily(context.Context, JobRef) (CheckState, error)
	BOSSJobsLeft(context.Context) (int, error)
}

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
	if job.Deadline.Valid && job.Deadline.Int64 <= s.now().UnixMilli() {
		return s.recordCheck(ctx, job, CheckDeadline)
	}
	var err error
	var state CheckState
	switch {
	case !job.Url.Valid || job.Url.String == "":
		err = PageCheckError("地址：缺少岗位链接")
	case s.checker == nil:
		err = PageCheckError("页面：岗位检查器未初始化")
	default:
		state, err = probeJob(ctx, job, s.checker.Check)
	}
	if err != nil {
		if s.log != nil {
			_ = s.log.Log(ctx, traceID, slog.LevelWarn, fmt.Sprintf("岗位 %d 的页面暂时无法检查，%s", job.ID, checkReason(err)))
		}
		return "", err
	}
	return s.recordCheck(ctx, job, state)
}

func probeJob(ctx context.Context, job sqlitegen.Job, probe func(context.Context, JobRef) (CheckState, error)) (CheckState, error) {
	state, err := probe(ctx, JobRef{ID: job.ID, Platform: job.Platform, ExternalID: job.ExternalID, URL: job.Url.String})
	if ctx.Err() != nil {
		return "", ctx.Err()
	}
	if err != nil {
		return "", err
	}
	switch state {
	case CheckOK, CheckClosed, CheckDeadline, CheckUnreachable:
		return state, nil
	default:
		return "", PageCheckError("页面：未取得有效的岗位状态")
	}
}

func (s *Service) recordCheck(ctx context.Context, job sqlitegen.Job, state CheckState) (CheckState, error) {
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
		return "", err
	}
	return state, nil
}

func dayStart(now time.Time) time.Time {
	return time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, now.Location())
}

func (s *Service) dailyCheck(ctx context.Context, task tasks.Task) error {
	err := s.checkDailyPages(ctx, task)
	if ctx.Err() != nil {
		return ctx.Err()
	}
	return errors.Join(err, s.dailyMaintenance(ctx, task.ID, s.now()))
}

func (s *Service) checkDailyPages(ctx context.Context, task tasks.Task) error {
	if s.checker == nil {
		return nil
	}
	now := s.now()
	var candidates []sqlitegen.Job
	err := s.db.ReadTx(ctx, func(tx *sql.Tx) error {
		var err error
		candidates, err = sqlitegen.New(tx).JobsDailyPageCandidates(ctx, sqlitegen.JobsDailyPageCandidatesParams{
			TodayMs: timestamp(dayStart(now).UnixMilli()), NowMs: timestamp(now.UnixMilli()),
			BossLimit: bossCheckLimit, OtherLimit: otherCheckLimit,
		})
		return err
	})
	if err != nil {
		return err
	}
	probe := s.checker.Check
	checker, hasDaily := s.checker.(dailyChecker)
	if hasDaily {
		probe = checker.CheckDaily
	}
	failures := 0
	skipBoss := !hasDaily // 无法读取剩余额度时不给后台检查开 BOSS 页。
	for _, job := range candidates {
		if err := ctx.Err(); err != nil {
			return err
		}
		now := s.now()
		if job.Deadline.Valid && job.Deadline.Int64 <= now.UnixMilli() {
			continue
		}
		// 手动录入或导入的 BOSS 链接也要经过 BOSS 会话和扣费。
		if browser.PlatformOf(job.Url.String) == PlatformBOSS {
			job.Platform = PlatformBOSS
		}
		var probeErr error
		if job.Platform == PlatformBOSS {
			if skipBoss {
				continue
			}
			left, err := checker.BOSSJobsLeft(ctx)
			if err == nil && left <= bossCheckReserve {
				skipBoss = true
				continue
			}
			if err != nil {
				probeErr = PageCheckError(fmt.Sprintf("额度：读取 BOSS 剩余额度失败（%T）", err))
			}
		}
		if probeErr == nil {
			reserved, err := s.reserveDailyCheck(ctx, job, now)
			if err != nil {
				return err
			}
			if !reserved {
				continue
			}
			probeErr, err = s.probeDailyJob(ctx, job, probe)
			if err != nil {
				return err
			}
		}
		if probeErr == nil {
			failures = 0
			continue
		}
		failures++
		reason := checkReason(probeErr)
		if s.log != nil {
			_ = s.log.Log(ctx, task.TraceID, slog.LevelWarn, fmt.Sprintf("岗位 %d 的页面暂时无法检查，%s", job.ID, reason))
			if failures == 3 {
				_ = s.log.Log(ctx, task.TraceID, slog.LevelWarn, "过期检查连续失败，已停止，"+reason)
			}
		}
		var blocked *browser.BlockedError
		var structure *browser.StructureError
		if errors.As(probeErr, &blocked) || errors.As(probeErr, &structure) {
			// 同一批可能还要查其他平台，先暂停出问题的平台。
			if err := s.queue.ReportPlatformIssue(ctx, task.ID, probeErr); err != nil {
				return err
			}
		}
		if failures == 3 {
			break
		}
	}
	return nil
}

// 页面失败参与熔断；任务被取消或无法写入检查结果时，交给队列处理。
func (s *Service) probeDailyJob(ctx context.Context, job sqlitegen.Job, probe func(context.Context, JobRef) (CheckState, error)) (probeErr, recordErr error) {
	state, probeErr := probeJob(ctx, job, probe)
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if probeErr != nil {
		return probeErr, nil
	}
	_, recordErr = s.recordCheck(ctx, job, state)
	if errors.Is(recordErr, errJobChanged) || errors.Is(recordErr, sql.ErrNoRows) {
		recordErr = nil
	}
	// 站点报错页有可保存的结论，连续遇到时仍要停下批量访问。
	if state == CheckUnreachable {
		probeErr = PageCheckError("页面：站点明确提示页面暂时不可用")
	}
	return probeErr, recordErr
}

func (s *Service) reserveDailyCheck(ctx context.Context, job sqlitegen.Job, now time.Time) (bool, error) {
	params := sqlitegen.JobsReserveDailyCheckParams{
		Key: "jobs.check.other_attempts", MaxChecks: otherCheckLimit,
		JobID: job.ID, JobUpdatedAt: job.UpdatedAt, CheckedAt: job.CheckedAt,
		NowMs: now.UnixMilli(), TodayMs: dayStart(now).UnixMilli(),
	}
	if job.Platform == PlatformBOSS {
		params.Key, params.MaxChecks = "jobs.check.boss_attempts", bossCheckLimit
	}
	// 在开页前占用次数，同日重跑或租约重试也共用上限。
	var count int64
	err := s.db.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		var err error
		count, err = sqlitegen.New(tx).JobsReserveDailyCheck(ctx, params)
		return nil, err
	})
	return count > 0, err
}

func checkReason(err error) string {
	var blocked *browser.BlockedError
	var structure *browser.StructureError
	var network net.Error
	var httpStatus interface{ HTTPStatusCode() int }
	var safe PageCheckError
	switch {
	case errors.Is(err, context.DeadlineExceeded), errors.As(err, &network) && network.Timeout():
		return "超时：等待页面响应超时"
	case errors.Is(err, context.Canceled):
		return "取消：页面检查已取消"
	case errors.Is(err, browser.ErrPaused):
		return "闸门：" + browser.ErrPaused.Error()
	case errors.Is(err, browser.ErrOffline):
		return "网络：" + browser.ErrOffline.Error()
	case errors.As(err, &blocked):
		return "闸门：" + browser.BlockedLabel(blocked.Kind)
	case errors.As(err, &structure):
		return "结构：页面缺少预期元素"
	case errors.Is(err, browser.ErrScriptResult):
		return "结构：" + browser.ErrScriptResult.Error()
	case errors.Is(err, browser.ErrPageClosed):
		return "页面：" + browser.ErrPageClosed.Error()
	case errors.Is(err, browser.ErrPublicAddress):
		return "地址：" + browser.ErrPublicAddress.Error()
	case errors.As(err, &httpStatus):
		return fmt.Sprintf("网络：HTTP %d", httpStatus.HTTPStatusCode())
	case errors.As(err, &safe):
		return safe.Error()
	case err == nil:
		return "页面：未取得有效的岗位状态"
	default:
		return fmt.Sprintf("页面：岗位检查失败（%T）", err)
	}
}

func (s *Service) dailyMaintenance(ctx context.Context, taskID int64, now time.Time) error {
	return s.db.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		q := sqlitegen.New(tx)
		var changes []store.Change
		expired, err := q.JobsExpireDue(ctx, timestamp(now.UnixMilli()))
		if err != nil {
			return nil, err
		}
		for _, id := range expired {
			changes = append(changes, store.Change{Table: "jobs", ID: id})
		}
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
			NowMs: now.UnixMilli(), ArchiveReason: "30 天无操作", BeforeMs: now.AddDate(0, 0, -30).UnixMilli(),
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
