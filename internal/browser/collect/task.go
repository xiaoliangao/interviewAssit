package collect

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"slices"
	"strconv"

	"cv/internal/browser"
	"cv/internal/browser/boss"
	"cv/internal/jobs"
	"cv/internal/profile"
	"cv/internal/tasks"
)

type PlatformResult struct {
	SkippedMarked int    `json:"skipped_marked"`
	Platform      string `json:"platform"`
	Read          int    `json:"read"`
	Added         int    `json:"added"`
	Stopped       string `json:"stopped"`
	Note          string `json:"note,omitempty"`
	At            string `json:"at,omitempty"`
	ListPages     *int   `json:"list_pages,omitempty"`
	DetailJobs    *int   `json:"detail_jobs,omitempty"`
	BackfillJobs  *int   `json:"backfill_jobs,omitempty"`
	JobsLeft      *int   `json:"jobs_left,omitempty"`
	PagesToday    *int   `json:"pages_today,omitempty"`
	DetailFull    *int   `json:"detail_full,omitempty"`
	BackfillFull  *int   `json:"backfill_full,omitempty"`
}

type Result struct {
	TaskID    int64            `json:"task_id"`
	Platforms []PlatformResult `json:"platforms"`
}

func resultKey(id int64) string { return "collect.result." + strconv.FormatInt(id, 10) }

func (s *Service) Result(ctx context.Context, taskID int64) (Result, error) {
	raw, err := s.deps.DB.GetSetting(ctx, resultKey(taskID))
	if err != nil {
		return Result{}, err
	}
	var result Result
	err = json.Unmarshal(raw, &result)
	return result, err
}

func (s *Service) Queries(ctx context.Context) ([]boss.Query, error) {
	return s.queries(ctx, 0)
}

func (s *Service) SetQueries(ctx context.Context, queries []boss.Query) error {
	return s.boss.SetQueries(ctx, queries)
}

func (s *Service) DailyJobs(ctx context.Context) (int, error) { return s.boss.DailyJobs(ctx) }

func (s *Service) SetDailyJobs(ctx context.Context, count int) error {
	return s.boss.SetDailyJobs(ctx, count)
}

func (s *Service) queries(ctx context.Context, id int64) ([]boss.Query, error) {
	queries, explicit, err := s.boss.SavedQueries(ctx)
	if err != nil || explicit {
		return queries, err
	}
	if s.deps.Targets == nil {
		return []boss.Query{}, nil
	}
	if id == 0 {
		id, err = s.deps.Targets.CurrentTarget(ctx)
		if err != nil {
			return nil, err
		}
		if id == 0 {
			return []boss.Query{}, nil
		}
	}
	targets, err := s.deps.Targets.Targets(ctx)
	if err != nil {
		return nil, err
	}
	for _, target := range targets {
		if target.ID == id {
			queries := boss.DefaultQueries(target)
			if queries == nil {
				queries = []boss.Query{}
			}
			return queries, nil
		}
	}
	return nil, errors.New("找不到采集目标")
}

func (s *Service) runTask(ctx context.Context, task tasks.Task) error {
	var params jobs.CollectParams
	if err := json.Unmarshal([]byte(task.Params), &params); err != nil {
		return err
	}
	_, err := s.Collect(ctx, task.ID, params)
	return err
}

func selected(params jobs.CollectParams, platform string) bool {
	return len(params.Platforms) == 0 || slices.Contains(params.Platforms, platform) ||
		platform != jobs.PlatformBOSS && slices.Contains(params.Platforms, jobs.PlatformOfficial)
}

func stopReason(err error) string {
	var blocked *browser.BlockedError
	var structure *browser.StructureError
	switch {
	case err == nil:
		return "done"
	case errors.As(err, &blocked):
		return "blocked"
	case errors.As(err, &structure):
		return "structure"
	case errors.Is(err, boss.ErrLoginRequired):
		return "login_required"
	case errors.Is(err, boss.ErrDailyLimit):
		return "daily_limit"
	case errors.Is(err, boss.ErrDetailsStopped):
		return "details_incomplete"
	case errors.Is(err, browser.ErrPaused):
		return "paused"
	case errors.Is(err, jobs.ErrNotJobPage):
		return "no_job_page"
	case errors.Is(err, browser.ErrOffline):
		return "offline"
	case errors.Is(err, context.DeadlineExceeded):
		return "timeout"
	default:
		return "error"
	}
}

func (s *Service) report(ctx context.Context, taskID int64, cause error) error {
	var blocked *browser.BlockedError
	var structure *browser.StructureError
	if !errors.As(cause, &blocked) && !errors.As(cause, &structure) {
		return nil
	}
	if s.deps.Report == nil {
		return cause
	}
	return s.deps.Report(ctx, taskID, cause)
}

func (s *Service) savePostings(ctx context.Context, taskID int64, rows []jobs.Posting, result *PlatformResult) error {
	if len(rows) == 0 {
		return nil
	}
	for i := range rows {
		rows[i].Source = jobs.FromCollect
		rows[i].SourceRef = fmt.Sprintf("task:%d", taskID)
	}
	update, err := s.deps.Store.Upsert(ctx, rows)
	if err != nil {
		return err
	}
	result.SkippedMarked += update.SkippedMarked
	result.Added += len(update.Added)
	return nil
}

func (s *Service) collectBOSS(ctx context.Context, taskID int64, targetID int64, result *PlatformResult) (err error) {
	run := s.boss.NewSearchRun()
	result.ListPages, result.DetailJobs, result.BackfillJobs = &run.ListPages, &run.DetailAttempted, &run.BackfillAttempted
	result.DetailFull, result.BackfillFull = &run.DetailFull, &run.BackfillFull
	defer func() {
		result.SkippedMarked += run.SkippedMarked
		left, pages := -1, -1
		budget, budgetErr := s.boss.Budget(context.WithoutCancel(ctx))
		if budgetErr != nil {
			err = errors.Join(err, budgetErr)
		} else {
			left, pages = budget.JobsLeft(), budget.Pages
			result.JobsLeft, result.PagesToday = &left, &pages
		}
		if err != nil && result.Stopped == "done" {
			result.Stopped = stopReason(err)
		}
		if budgetErr == nil && (budget.CollectJobsLeft() == 0 || budget.PagesExhausted()) && (result.Stopped == "done" || result.Stopped == "empty") {
			result.Stopped = "daily_limit"
		}
		s.deps.Log.InfoContext(ctx, "BOSS 采集小结", "list_pages", run.ListPages, "list_rows", run.ListRows,
			"skipped_marked", result.SkippedMarked, "detail_known_skipped", run.DetailKnownSkipped, "detail_attempted", run.DetailAttempted,
			"detail_full", run.DetailFull, "detail_incomplete", run.DetailIncomplete,
			"backfill_attempted", run.BackfillAttempted, "backfill_full", run.BackfillFull,
			"detail_jobs", run.DetailAttempted, "backfill_jobs", run.BackfillAttempted,
			"jobs_left", left, "pages_today", pages, "stopped", result.Stopped)
	}()
	if err := s.boss.RestoreStoredSalaries(ctx); err != nil {
		return err
	}
	configured, err := s.queries(ctx, targetID)
	if err != nil {
		return err
	}
	if len(configured) == 0 {
		result.Stopped = "no_queries"
		return nil
	}
	progress := func(text string) {
		result.At = text
		tasks.SetProgress(ctx, text)
	}
	rows, stop := run.Search(ctx, configured, func(page int) {
		progress(fmt.Sprintf("BOSS 列表第 %d 屏", page))
	}, func(i, n int) {
		progress(fmt.Sprintf("BOSS 岗位详情 %d/%d", i, n))
	})
	result.Read = run.ListRows
	if err := s.savePostings(ctx, taskID, run.ReadyToSave(rows), result); err != nil {
		result.Stopped = stopReason(err)
		return errors.Join(err, s.report(ctx, taskID, stop))
	}
	if stop == nil {
		var filled []jobs.Posting
		filled, stop = run.Backfill(ctx, rows, func(i, n int) {
			progress(fmt.Sprintf("BOSS 补读岗位 %d/%d", i, n))
		})
		if err := s.savePostings(ctx, taskID, filled, result); err != nil {
			result.Stopped = stopReason(err)
			return errors.Join(err, s.report(ctx, taskID, stop))
		}
	}
	result.Stopped = stopReason(stop)
	switch result.Stopped {
	case "done":
		if result.Read == 0 && run.BackfillAttempted == 0 {
			result.Stopped = "empty"
		}
	case "details_incomplete":
		result.Note = stop.Error()
	case "offline", "error":
		return stop
	}
	return s.report(ctx, taskID, stop)
}

// Collect 执行一次采集，任务编号用于记来源、结果和站点暂停卡片。
func (s *Service) Collect(ctx context.Context, taskID int64, params jobs.CollectParams) (Result, error) {
	result := Result{TaskID: taskID, Platforms: []PlatformResult{}}
	if s.deps.DB == nil || s.deps.Store == nil || taskID <= 0 {
		return result, errors.New("采集任务需要数据库、岗位库和任务编号")
	}
	ctx = context.WithValue(ctx, modelTaskKey{}, taskID)
	var firstErr error
	getResult := func(platform string) *PlatformResult {
		for i := range result.Platforms {
			if result.Platforms[i].Platform == platform {
				return &result.Platforms[i]
			}
		}
		result.Platforms = append(result.Platforms, PlatformResult{Platform: platform, Stopped: "done"})
		return &result.Platforms[len(result.Platforms)-1]
	}
	if selected(params, jobs.PlatformBOSS) {
		firstErr = s.collectBOSS(ctx, taskID, params.TargetID, getResult(jobs.PlatformBOSS))
	}
	var sites []Site
	if len(params.Platforms) != 1 || params.Platforms[0] != jobs.PlatformBOSS {
		var err error
		sites, err = s.Sites(ctx)
		if err != nil {
			return result, errors.Join(firstErr, err)
		}
	}
	sites = slices.DeleteFunc(sites, func(site Site) bool {
		return !selected(params, detectPlatform(site.URL, ""))
	})
	stopped := make(map[string]bool)
	for i, site := range sites {
		if err := ctx.Err(); err != nil {
			return result, err
		}
		key := platformKey(site.URL)
		if stopped[key] {
			continue
		}
		progress := fmt.Sprintf("官网 %d/%d", i+1, len(sites))
		tasks.SetProgress(ctx, progress)
		rows, err := s.ReadPostings(ctx, site.URL, math.MaxInt)
		platform := detectPlatform(site.URL, "")
		if len(rows) != 0 {
			platform = rows[0].Platform
		}
		stats := getResult(platform)
		stats.Read += len(rows)
		reason := stopReason(err)
		if stats.Stopped == "done" || reason == "blocked" || reason == "structure" {
			stats.At = progress
			stats.Stopped = reason
		}
		var blocked *browser.BlockedError
		var structure *browser.StructureError
		switch {
		case errors.As(err, &blocked):
			stopped[key], stopped[blocked.Platform] = true, true
		case errors.As(err, &structure):
			stopped[key], stopped[structure.Platform] = true, true
			rows = nil
		case errors.Is(err, browser.ErrPaused):
			stopped[key] = true
		case errors.Is(err, browser.ErrOffline):
			if firstErr == nil {
				firstErr = err
			}
		}
		if reportErr := s.report(ctx, taskID, err); reportErr != nil && firstErr == nil {
			firstErr = reportErr
		}
		if saveErr := s.savePostings(ctx, taskID, rows, stats); saveErr != nil {
			stats.Stopped = stopReason(saveErr)
			if firstErr == nil {
				firstErr = saveErr
			}
		}
	}
	raw, err := json.Marshal(result)
	if err == nil {
		err = s.deps.DB.PutSetting(ctx, resultKey(taskID), raw)
	}
	if params.Manual && s.deps.AfterManual != nil && ctx.Err() == nil {
		err = errors.Join(err, s.deps.AfterManual(ctx))
	}
	return result, errors.Join(firstErr, err)
}

var _ TargetSource = (*profile.Service)(nil)
