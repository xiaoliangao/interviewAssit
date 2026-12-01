package agent

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"cv/internal/store"
	"cv/internal/store/sqlitegen"
	"cv/internal/tasks"
)

const (
	suggestionsKind    = "agent_suggest"
	suggestionsSetting = "assistant.suggestions"
	suggestionsChanged = "assistant_suggestions"
)

type suggestionState struct {
	Claims     int64 `json:"claims"`
	HasTarget  bool  `json:"has_target"`
	Interviews int64 `json:"interviews_next_7_days"`
	Unanswered int64 `json:"unanswered_over_7_days"`
	NewJobs    int64 `json:"new_jobs_last_3_days"`
	Jobs       int64 `json:"jobs"`
}

func (s suggestionState) fallback() []string {
	questions := make([]string, 0, 5)
	if s.Claims == 0 {
		questions = append(questions, "帮我整理贴出的简历经历")
	}
	if !s.HasTarget {
		questions = append(questions, "帮我梳理求职方向")
	}
	if s.HasTarget && s.Jobs == 0 {
		questions = append(questions, "帮我收集一批符合方向的岗位")
	}
	if s.NewJobs > 0 {
		questions = append(questions, "帮我按关键词查找岗位")
	}
	if s.Interviews > 0 {
		questions = append(questions, "未来一周有哪些面试安排")
	}
	if s.Unanswered > 0 {
		questions = append(questions, "哪些已投递的岗位超过一周")
	}
	if len(questions) == 0 {
		questions = append(questions, "我有哪些已确认的经历要点")
	}
	if len(questions) < 3 {
		questions = append(questions, "本月模型调用了多少次", "后台正在运行哪些任务")
	}
	return questions[:min(len(questions), 5)]
}

type suggestionsCache struct {
	Fingerprint string   `json:"fingerprint"`
	Day         string   `json:"day"`
	Questions   []string `json:"questions"`
	TaskID      int64    `json:"task_id"`
}

type suggestionsTask struct {
	Fingerprint string `json:"fingerprint"`
	Started     bool   `json:"started,omitempty"`
	Failed      bool   `json:"failed,omitempty"`
}

func (a *Agent) readSuggestionState(ctx context.Context, now time.Time) (suggestionState, int64, error) {
	target, err := a.currentTarget(ctx)
	if err != nil {
		return suggestionState{}, 0, err
	}
	var state suggestionState
	err = a.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error {
		q := sqlitegen.New(tx)
		counts, err := q.AssistantSuggestionCounts(ctx, sqlitegen.AssistantSuggestionCountsParams{
			NowMs: now.UnixMilli(), InterviewEnd: now.AddDate(0, 0, 7).UnixMilli(),
			JobStart: now.AddDate(0, 0, -3).UnixMilli(),
		})
		if err != nil {
			return err
		}
		state = suggestionState{Claims: counts.Claims, HasTarget: target > 0,
			Interviews: counts.Interviews, NewJobs: counts.NewJobs, Jobs: counts.Jobs}
		// 与进度提醒使用同一口径，推荐问题用七天阈值。
		state.Unanswered, err = q.AssistantUnansweredApplications(ctx, now.AddDate(0, 0, -7).UnixMilli())
		return err
	})
	return state, target, err
}

func (a *Agent) suggestionFingerprint(ctx context.Context, state suggestionState, target int64) (string, []int64, error) {
	var versions []int64
	if a.deps.Memory != nil {
		var err error
		versions, err = a.deps.Memory.Snapshot(ctx, target)
		if err != nil {
			return "", nil, err
		}
	}
	// 能力清单也算进指纹：筛选规则或可用工具变了，旧推荐就作废
	input, err := json.Marshal(struct {
		PromptVersion string
		Target        int64
		Versions      []int64
		State         suggestionState
		Capabilities  []suggestionCapability
	}{PromptVersion: suggestionsPromptVersion, Target: target, Versions: versions, State: state,
		Capabilities: a.suggestionCapabilities(state)})
	if err != nil {
		return "", nil, err
	}
	return fmt.Sprintf("%x", sha256.Sum256(input)), versions, nil
}

func readSuggestionsCache(ctx context.Context, q *sqlitegen.Queries) (suggestionsCache, error) {
	var cached suggestionsCache
	raw, err := q.GetSetting(ctx, suggestionsSetting)
	if errors.Is(err, sql.ErrNoRows) {
		return cached, nil
	}
	if err != nil {
		return cached, err
	}
	if json.Unmarshal([]byte(raw), &cached) != nil || len(cached.Questions) < 3 || len(cached.Questions) > 5 {
		return suggestionsCache{}, nil
	}
	return cached, nil
}

// Suggestions 只用本地资料和缓存回答，模型调用交给队列。
func (a *Agent) Suggestions(ctx context.Context) ([]string, error) {
	now := a.deps.Now()
	state, target, err := a.readSuggestionState(ctx, now)
	if err != nil {
		return nil, err
	}
	fallback := state.fallback()
	if a.deps.HasMainModel == nil {
		return fallback, nil
	}
	enabled, err := a.deps.HasMainModel(ctx)
	if err != nil || !enabled {
		return fallback, err
	}
	fingerprint, _, err := a.suggestionFingerprint(ctx, state, target)
	if err != nil {
		return fallback, err
	}
	day := now.Format(time.DateOnly)
	// 键里带日期：同一指纹失败过当天不再试，第二天再试一次；成功的第二天也照常重新生成
	key := nullString(suggestionsSetting + ":" + fingerprint + ":" + day)
	var cached suggestionsCache
	var queued, failed bool
	err = a.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error {
		q := sqlitegen.New(tx)
		var err error
		cached, err = readSuggestionsCache(ctx, q)
		if err != nil || cached.Fingerprint == fingerprint && cached.Day == day {
			return err
		}
		task, err := q.TaskByKey(ctx, key)
		if errors.Is(err, sql.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}
		var pending suggestionsTask
		if err := json.Unmarshal([]byte(task.Params), &pending); err != nil {
			return err
		}
		queued = true
		failed = pending.Failed || task.State == "canceled" || task.State == "waiting_user"
		return nil
	})
	if err != nil {
		return fallback, err
	}
	if failed {
		// 当天重新生成失败：指纹没变的旧推荐照用
		if cached.Fingerprint == fingerprint {
			return cached.Questions, nil
		}
		return fallback, nil
	}
	if !queued && (cached.Fingerprint != fingerprint || cached.Day != day) {
		err = a.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
			q := sqlitegen.New(tx)
			// 生成可能在读写之间完成，先复查缓存再排队。
			var err error
			cached, err = readSuggestionsCache(ctx, q)
			if err != nil || cached.Fingerprint == fingerprint && cached.Day == day {
				return nil, err
			}
			if _, err := q.TaskByKey(ctx, key); !errors.Is(err, sql.ErrNoRows) {
				return nil, err
			}
			params, err := json.Marshal(suggestionsTask{Fingerprint: fingerprint})
			if err != nil {
				return nil, err
			}
			task, err := a.deps.Queue.EnqueueTx(ctx, tx, tasks.Spec{Kind: suggestionsKind, Params: params, IdempotencyKey: key.String})
			return []store.Change{{Table: "tasks", ID: task.ID}}, err
		})
	}
	if cached.Fingerprint == fingerprint {
		return cached.Questions, err
	}
	return fallback, err
}

func (a *Agent) runSuggestions(ctx context.Context, task tasks.Task) error {
	var pending suggestionsTask
	if err := json.Unmarshal([]byte(task.Params), &pending); err != nil {
		return err
	}
	// 租约恢复时无法确定模型请求是否已经发出，继续用规则兜底。
	if pending.Started {
		return a.finishSuggestions(ctx, task, suggestionsCache{}, true)
	}
	if a.deps.HasMainModel == nil {
		return a.finishSuggestions(ctx, task, suggestionsCache{}, false)
	}
	enabled, err := a.deps.HasMainModel(ctx)
	if err != nil {
		return err
	}
	if !enabled {
		return a.finishSuggestions(ctx, task, suggestionsCache{}, false)
	}
	startedAt := a.deps.Now()
	state, target, err := a.readSuggestionState(ctx, startedAt)
	if err != nil {
		return err
	}
	fingerprint, versions, err := a.suggestionFingerprint(ctx, state, target)
	if err != nil {
		return err
	}
	if fingerprint != pending.Fingerprint {
		return a.finishSuggestions(ctx, task, suggestionsCache{}, false)
	}
	var started int64
	err = a.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		var err error
		started, err = sqlitegen.New(tx).AssistantStartSuggestions(ctx, sqlitegen.AssistantStartSuggestionsParams{
			ID: task.ID, NowMs: a.deps.Now().UnixMilli(),
		})
		return nil, err
	})
	if err != nil || started == 0 {
		return err
	}
	questions := a.generateSuggestions(ctx, task, state, versions)
	if ctx.Err() != nil {
		return ctx.Err()
	}
	if len(questions) < 3 {
		return a.finishSuggestions(ctx, task, suggestionsCache{}, true)
	}

	now := a.deps.Now()
	state, target, err = a.readSuggestionState(ctx, now)
	if err != nil {
		return err
	}
	current, _, err := a.suggestionFingerprint(ctx, state, target)
	if err != nil {
		return err
	}
	if current != fingerprint {
		return a.finishSuggestions(ctx, task, suggestionsCache{}, false)
	}
	return a.finishSuggestions(ctx, task, suggestionsCache{
		Fingerprint: fingerprint, Day: now.Format(time.DateOnly), Questions: questions, TaskID: task.ID,
	}, false)
}

func (a *Agent) finishSuggestions(ctx context.Context, task tasks.Task, result suggestionsCache, failed bool) error {
	return a.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		q := sqlitegen.New(tx)
		now := a.deps.Now().UnixMilli()
		params := sqlitegen.AssistantFinishSuggestionsParams{ID: task.ID, NowMs: now}
		if failed {
			params.Failed = 1
		}
		// 失败保留幂等键；成功与释放幂等键一同提交。
		count, err := q.AssistantFinishSuggestions(ctx, params)
		if err != nil || count == 0 {
			return nil, err
		}
		changed := []store.Change{{Table: suggestionsChanged}}
		if failed || result.Fingerprint == "" {
			return changed, nil
		}
		cached, err := readSuggestionsCache(ctx, q)
		if err != nil || cached.TaskID > task.ID {
			return changed, err
		}
		raw, err := json.Marshal(result)
		if err != nil {
			return nil, err
		}
		_, err = q.PutSetting(ctx, sqlitegen.PutSettingParams{Key: suggestionsSetting, Value: string(raw), UpdatedAt: now})
		return changed, err
	})
}
