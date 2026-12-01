package collect

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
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
	Platform string `json:"platform"`
	Read     int    `json:"read"`
	Added    int    `json:"added"`
	Stopped  string `json:"stopped"`
	At       string `json:"at,omitempty"`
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

func (s *Service) DailyPages(ctx context.Context) (int, error) { return s.boss.DailyPages(ctx) }

func (s *Service) SetDailyPages(ctx context.Context, pages int) error {
	return s.boss.SetDailyPages(ctx, pages)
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
	result.Added += len(update.Added)
	return nil
}

func (s *Service) collectBOSS(ctx context.Context, taskID int64, targetID int64, result *PlatformResult) error {
	configured, err := s.queries(ctx, targetID)
	if err != nil {
		result.Stopped = stopReason(err)
		return err
	}
	if len(configured) == 0 {
		result.Stopped = "no_queries"
		return nil
	}
	byID := make(map[string]int)
	var rows []jobs.Posting
	var stop error
	for _, query := range configured {
		read, err := s.boss.Search(ctx, query, func(page int) {
			result.At = boss.Progress(page)
			tasks.SetProgress(ctx, result.At)
		})
		result.Read += len(read)
		for _, row := range read {
			index, seen := byID[row.ExternalID]
			if !seen {
				byID[row.ExternalID] = len(rows)
				rows = append(rows, row)
			} else if row.Detail == jobs.Full && rows[index].Detail == jobs.Summary {
				rows[index] = row
			}
		}
		if err != nil {
			stop = err
			break
		}
	}
	result.Stopped = stopReason(stop)
	if stop == nil && result.Read == 0 {
		result.Stopped = "empty"
	}
	if stop != nil && s.deps.Log != nil {
		s.deps.Log.LogAttrs(ctx, slog.LevelInfo, "BOSS 采集已停止", slog.String("reason", result.Stopped))
	}
	reportErr := s.report(ctx, taskID, stop)
	var structure *browser.StructureError
	if !errors.As(stop, &structure) {
		if err := s.savePostings(ctx, taskID, rows, result); err != nil {
			result.Stopped = stopReason(err)
			return err
		}
	}
	if errors.Is(stop, browser.ErrOffline) {
		return stop
	}
	return reportErr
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
	return result, errors.Join(firstErr, err)
}

var _ TargetSource = (*profile.Service)(nil)
