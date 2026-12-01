package recommend

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"time"

	"cv/internal/core/llmcall"
	"cv/internal/llm"
	"cv/internal/memory"
	"cv/internal/memory/ability"
	"cv/internal/profile"
	"cv/internal/store"
	"cv/internal/store/sqlitegen"
	"cv/internal/tasks"
)

const cacheKey = "target.recommend.cache"

type AbilityReader interface {
	SkillSignals(ctx context.Context, targetID int64) (map[string]ability.SkillSignal, error)
}

type MemoryReader interface {
	Existing(ctx context.Context, attr memory.Attr, targetID int64) ([]memory.Memory, error)
}

type Caller interface {
	Call(ctx context.Context, req llmcall.Request) (llmcall.Result, error)
}

type Deps struct {
	DB        *store.DB
	Queue     *tasks.Queue
	Abilities AbilityReader
	Memory    MemoryReader
	Caller    Caller
	HasModel  func(context.Context) (bool, error)
	Now       func() time.Time
}

type Service struct {
	deps Deps
}

type Reference struct {
	Kind  string `json:"kind"`
	ID    int64  `json:"id"`
	Label string `json:"label"`
}

type Prefill struct {
	Name    string          `json:"name"`
	JobType profile.JobType `json:"job_type"`
	Prefs   map[string]any  `json:"prefs"`
}

type Item struct {
	Key            string          `json:"key"`
	Name           string          `json:"name"`
	JobType        profile.JobType `json:"job_type"`
	SourceTargetID int64           `json:"source_target_id"`
	SharedSkills   []string        `json:"shared_skills"`
	Reasons        []string        `json:"reasons"`
	Refs           []Reference     `json:"refs"`
	Score          float64         `json:"score"`
	Prefill        Prefill         `json:"prefill"`
}

type Result struct {
	SourceTargetID int64  `json:"source_target_id"`
	State          string `json:"state"`
	Fingerprint    string `json:"fingerprint"`
	Items          []Item `json:"items"`
}

func New(deps Deps) (*Service, error) {
	if deps.DB == nil {
		return nil, errors.New("相关方向需要本地数据库")
	}
	if deps.Now == nil {
		deps.Now = time.Now
	}
	s := &Service{deps: deps}
	if deps.Queue != nil {
		deps.Queue.Register(TaskKind, s.run)
	}
	return s, nil
}

// Get 立即返回本机结果，只有存在待命名分组时才排模型任务。
func (s *Service) Get(ctx context.Context, sourceTargetID int64) (Result, error) {
	return s.get(ctx, sourceTargetID, true)
}

// Read 供助手读取同一份推荐而不排模型任务。
func (s *Service) Read(ctx context.Context, sourceTargetID int64) (Result, error) {
	return s.get(ctx, sourceTargetID, false)
}

type cachedBatch struct {
	Fingerprint string           `json:"fingerprint"`
	Day         string           `json:"day"`
	TaskID      int64            `json:"task_id"`
	Selections  []labelSelection `json:"selections"`
}

type modelTask struct {
	Fingerprint string `json:"fingerprint"`
	Day         string `json:"day"`
	Started     bool   `json:"started,omitempty"`
	Finished    bool   `json:"finished,omitempty"`
}

func (data snapshot) taskKey() sql.NullString {
	return sql.NullString{String: cacheKey + ":" + data.fingerprint + ":" + data.day, Valid: true}
}

func readCache(ctx context.Context, q *sqlitegen.Queries) (cachedBatch, error) {
	var cached cachedBatch
	value, err := q.GetSetting(ctx, cacheKey)
	if errors.Is(err, sql.ErrNoRows) {
		return cached, nil
	}
	if err != nil {
		return cached, err
	}
	if json.Unmarshal([]byte(value), &cached) != nil || len(cached.Selections) > 12 {
		return cachedBatch{}, nil
	}
	return cached, nil
}

func readTask(ctx context.Context, q *sqlitegen.Queries, data snapshot) (task tasks.Task, pending bool, err error) {
	task, err = q.TaskByKey(ctx, data.taskKey())
	if errors.Is(err, sql.ErrNoRows) {
		return task, false, nil
	}
	if err != nil {
		return task, false, err
	}
	var args modelTask
	if json.Unmarshal([]byte(task.Params), &args) != nil {
		return task, false, nil
	}
	return task, !args.Finished && (task.State == "running" || task.State == "queued"), nil
}

func (s *Service) get(ctx context.Context, sourceID int64, enqueue bool) (Result, error) {
	result := Result{State: "no_target", Items: []Item{}}
	var data snapshot
	var cached cachedBatch
	var pending bool
	var task tasks.Task
	now := s.deps.Now()
	err := s.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error {
		var err error
		data, err = readLocalSnapshot(ctx, sqlitegen.New(tx), now)
		return err
	})
	if err != nil {
		return result, err
	}
	source, found := data.target(sourceID)
	if !found {
		return result, nil
	}
	// 能力和记忆读口会取得读连接，并发读取时不能持有另一个读连接等它们。
	if err := s.completeSnapshot(ctx, &data, now); err != nil {
		return result, err
	}
	source, _ = data.target(source.ID)
	err = s.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error {
		q := sqlitegen.New(tx)
		var err error
		cached, err = readCache(ctx, q)
		if err != nil {
			return err
		}
		task, pending, err = readTask(ctx, q, data)
		return err
	})
	if err != nil {
		return result, err
	}
	result.SourceTargetID = source.ID
	result.Fingerprint, err = digest([2]string{data.fingerprint, data.day})
	if err != nil {
		return result, err
	}

	batch := buildBatch(data)
	matching := cached.Fingerprint == data.fingerprint
	today := matching && cached.Day == data.day
	canRefresh := batch.affected[source.ID] && !today
	if canRefresh && task.ID == 0 && enqueue && s.modelEnabled(ctx) {
		cached, pending, err = s.enqueue(ctx, data)
		if err != nil {
			return result, err
		}
		matching = cached.Fingerprint == data.fingerprint
		today = matching && cached.Day == data.day
	}

	var choices map[int64]labelChoice
	if today || !pending && matching && cached.Day == now.AddDate(0, 0, -1).Format(time.DateOnly) {
		_, choices = batch.checkedLabels(cached.Selections)
	}
	result.Items = rank(data, source, choices)
	switch {
	case pending && canRefresh && !today:
		result.State = "refreshing"
	case len(result.Items) == 0:
		result.State = "empty"
	default:
		result.State = "ready"
	}
	return result, nil
}

func (s *Service) snapshotForWrite(ctx context.Context, q *sqlitegen.Queries, now time.Time) (snapshot, error) {
	data, err := readLocalSnapshot(ctx, q, now)
	if err == nil {
		err = s.completeSnapshot(ctx, &data, now)
	}
	return data, err
}

func (s *Service) modelEnabled(ctx context.Context) bool {
	if s.deps.Queue == nil || s.deps.Caller == nil {
		return false
	}
	if s.deps.HasModel != nil {
		enabled, err := s.deps.HasModel(ctx)
		return enabled && err == nil
	}
	if checker, ok := s.deps.Caller.(interface {
		HasModelForTask(context.Context, llm.Task) (bool, error)
	}); ok {
		enabled, err := checker.HasModelForTask(ctx, llm.TaskTargetRecommend)
		return enabled && err == nil
	}
	return true
}

func (s *Service) enqueue(ctx context.Context, data snapshot) (cached cachedBatch, pending bool, err error) {
	err = s.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		q := sqlitegen.New(tx)
		var err error
		cached, err = readCache(ctx, q)
		if err != nil || cached.Fingerprint == data.fingerprint && cached.Day == data.day {
			return nil, err
		}
		task, existingPending, err := readTask(ctx, q, data)
		if err != nil || task.ID != 0 {
			pending = existingPending
			return nil, err
		}
		params, err := json.Marshal(modelTask{Fingerprint: data.fingerprint, Day: data.day})
		if err != nil {
			return nil, err
		}
		task, err = s.deps.Queue.EnqueueTx(ctx, tx, tasks.Spec{
			Kind: TaskKind, Params: params, IdempotencyKey: data.taskKey().String,
		})
		pending = err == nil
		return []store.Change{{Table: "tasks", ID: task.ID}}, err
	})
	return cached, pending, err
}

func (s *Service) run(ctx context.Context, task tasks.Task) error {
	var args modelTask
	if err := json.Unmarshal([]byte(task.Params), &args); err != nil {
		return err
	}
	if args.Finished {
		return nil
	}
	// 恢复运行时，请求可能已经送达；本批继续使用规则结果。
	if args.Started || !s.modelEnabled(ctx) {
		return s.finish(ctx, task, args, nil, false)
	}
	var batch modelBatch
	var started int64
	err := s.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		q := sqlitegen.New(tx)
		now := s.deps.Now()
		data, err := s.snapshotForWrite(ctx, q, now)
		if err != nil || data.fingerprint != args.Fingerprint || data.day != args.Day {
			return nil, err
		}
		batch = buildBatch(data)
		if len(batch.groups) == 0 {
			return nil, nil
		}
		started, err = q.TargetRecommendStart(ctx, sqlitegen.TargetRecommendStartParams{
			ID: task.ID, LeasedAt: task.UpdatedAt, NowMs: s.deps.Now().UnixMilli(),
		})
		return nil, err
	})
	if err != nil {
		return err
	}
	if started == 0 {
		return s.finish(ctx, task, args, nil, false)
	}
	selections, ok := s.chooseLabels(ctx, task, batch)
	if ctx.Err() != nil {
		return ctx.Err()
	}
	return s.finish(ctx, task, args, selections, ok)
}

func (s *Service) finish(ctx context.Context, task tasks.Task, args modelTask, selections []labelSelection, ok bool) error {
	return s.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		q := sqlitegen.New(tx)
		now := s.deps.Now()
		changes := []store.Change{{Table: "settings"}}
		writeResult := false
		if ok {
			data, err := s.snapshotForWrite(ctx, q, now)
			if err != nil {
				return nil, err
			}
			writeResult = data.fingerprint == args.Fingerprint && data.day == args.Day
		}
		// 续租不变更领取时刻。过期或已重新分配的租约不能发布结果。
		count, err := q.TargetRecommendFinish(ctx, sqlitegen.TargetRecommendFinishParams{
			ID: task.ID, LeasedAt: task.UpdatedAt, NowMs: s.deps.Now().UnixMilli(),
		})
		if err != nil || count == 0 {
			return nil, err
		}
		if !writeResult || s.deps.Now().Format(time.DateOnly) != args.Day {
			return changes, nil
		}
		cached, err := readCache(ctx, q)
		if err != nil || cached.TaskID > task.ID {
			return changes, err
		}
		raw, err := json.Marshal(cachedBatch{Fingerprint: args.Fingerprint, Day: args.Day, TaskID: task.ID, Selections: selections})
		if err != nil {
			return nil, err
		}
		_, err = q.PutSetting(ctx, sqlitegen.PutSettingParams{Key: cacheKey, Value: string(raw), UpdatedAt: now.UnixMilli()})
		return changes, err
	})
}
