package tasks

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"log/slog"
	"strings"
	"sync"
	"time"

	"cv/internal/browser"
	"cv/internal/store"
	"cv/internal/store/sqlitegen"
)

const (
	leaseDuration = 2 * time.Minute
	renewEvery    = 30 * time.Second
	maxRunning    = 4
)

const scheduledPrefix = "schedule:"

var retryDelays = [...]time.Duration{30 * time.Second, 2 * time.Minute, 10 * time.Minute}

type Task = sqlitegen.Task
type Handler func(context.Context, Task) error

type Options struct {
	Log   *slog.Logger
	Now   func() time.Time
	Fault func(point string, task Task) error
	Probe func(context.Context) bool
}

type TaskOptions struct{ Network bool }

type registration struct {
	handler Handler
	options TaskOptions
}

type Spec struct {
	Kind           string
	Platform       string
	Params         json.RawMessage
	IdempotencyKey string
	TraceID        string
	RunAt          time.Time
}

type Queue struct {
	wake      chan struct{}
	log       *slog.Logger
	db        *store.DB
	now       func() time.Time
	startedAt time.Time
	fault     func(string, Task) error
	probe     func(context.Context) bool

	mu           sync.Mutex
	handlers     map[string]registration
	observers    []func(context.Context) error
	intervals    map[string]time.Duration
	intervalsSet bool
	lastAction   map[string]time.Time
	lastTask     map[string]time.Time
	yieldUntil   map[string]time.Time
	gateChanged  chan struct{}
	offline      bool
	nextProbe    time.Time
	probing      bool
	progress     map[int64]string
	statusHooks  map[uint64]func()
	nextStatusID uint64
}

func New(db *store.DB, opts Options) *Queue {
	if opts.Now == nil {
		opts.Now = time.Now
	}
	if opts.Probe == nil {
		opts.Probe = probeNetwork
	}
	if opts.Log == nil {
		opts.Log = slog.Default()
	}
	return &Queue{
		wake: make(chan struct{}, 1), log: opts.Log,
		db: db, now: opts.Now, startedAt: opts.Now(), fault: opts.Fault, probe: opts.Probe,
		handlers:  make(map[string]registration),
		intervals: make(map[string]time.Duration), lastAction: make(map[string]time.Time),
		lastTask: make(map[string]time.Time), yieldUntil: make(map[string]time.Time), gateChanged: make(chan struct{}),
		progress: make(map[int64]string), statusHooks: make(map[uint64]func()),
	}
}

func (q *Queue) Register(kind string, handler Handler) {
	q.RegisterWith(kind, handler, TaskOptions{})
}

func (q *Queue) RegisterWith(kind string, handler Handler, options TaskOptions) {
	q.mu.Lock()
	defer q.mu.Unlock()
	q.handlers[kind] = registration{handler, options}
}

// ObserveCompletion 在任务完成和调度启动时检查已经持久化的任务结果。
// 观察者应自行去重，以便恢复提交任务状态后进程意外退出的情况。
func (q *Queue) ObserveCompletion(observer func(context.Context) error) {
	q.mu.Lock()
	defer q.mu.Unlock()
	q.observers = append(q.observers, observer)
}

func (q *Queue) checkCompletions(ctx context.Context) {
	q.mu.Lock()
	observers := append([]func(context.Context) error(nil), q.observers...)
	q.mu.Unlock()
	for _, observe := range observers {
		if err := observe(ctx); err != nil && ctx.Err() == nil {
			q.log.WarnContext(ctx, "任务完成观察者检查失败", "error", err)
		}
	}

}

func platformName(s string) string {
	return strings.ToLower(strings.TrimSpace(s))
}

func (q *Queue) Enqueue(ctx context.Context, spec Spec) (Task, error) {
	if strings.HasPrefix(spec.IdempotencyKey, scheduledPrefix) {
		return Task{}, errors.New("任务幂等键使用了定时任务保留前缀")
	}
	return q.enqueue(ctx, spec, 0, q.now())
}

func (q *Queue) enqueue(ctx context.Context, spec Spec, scheduleID int64, now time.Time) (Task, error) {
	input, err := enqueueInput(spec, scheduleID, now)
	if err != nil {
		return Task{}, err
	}
	return q.db.EnqueueTask(ctx, input)
}

// EnqueueTx 把业务状态和任务写入同一事务。调用方提交后发布 tasks 变更。
func (q *Queue) EnqueueTx(ctx context.Context, tx *sql.Tx, spec Spec) (Task, error) {
	if strings.HasPrefix(spec.IdempotencyKey, scheduledPrefix) {
		return Task{}, errors.New("任务幂等键使用了定时任务保留前缀")
	}
	input, err := enqueueInput(spec, 0, q.now())
	if err != nil {
		return Task{}, err
	}
	query := sqlitegen.New(tx)
	task, err := query.EnqueueTask(ctx, input)
	if errors.Is(err, sql.ErrNoRows) && input.IdempotencyKey.Valid {
		return query.TaskByKey(ctx, input.IdempotencyKey)
	}
	return task, err
}

func enqueueInput(spec Spec, scheduleID int64, now time.Time) (sqlitegen.EnqueueTaskParams, error) {
	if strings.TrimSpace(spec.Kind) == "" {
		return sqlitegen.EnqueueTaskParams{}, errors.New("缺少任务种类")
	}
	params := spec.Params
	if len(params) == 0 {
		params = json.RawMessage("{}")
	}
	if !json.Valid(params) {
		return sqlitegen.EnqueueTaskParams{}, errors.New("任务参数须为有效 JSON")
	}
	if spec.RunAt.IsZero() {
		spec.RunAt = now
	}
	if spec.TraceID == "" {
		spec.TraceID = randomTraceID()
	}
	platform := platformName(spec.Platform)
	return sqlitegen.EnqueueTaskParams{
		Kind: spec.Kind, Params: string(params),
		Platform:       sql.NullString{String: platform, Valid: platform != ""},
		TraceID:        spec.TraceID,
		IdempotencyKey: sql.NullString{String: spec.IdempotencyKey, Valid: spec.IdempotencyKey != ""},
		ScheduleID:     sql.NullInt64{Int64: scheduleID, Valid: scheduleID != 0},
		NextRunAt:      spec.RunAt.UnixMilli(),
		CreatedAt:      now.UnixMilli(), UpdatedAt: now.UnixMilli(),
	}, nil
}

func (q *Queue) Resume(ctx context.Context, id int64) error {
	return q.db.ResumeTask(ctx, id, q.now().UnixMilli())
}

func (q *Queue) Cancel(ctx context.Context, id int64) error {
	if err := q.db.CancelTask(ctx, id, q.now().UnixMilli()); err != nil {
		return err
	}
	q.clearProgress(id)
	return nil
}

func (q *Queue) Tick(ctx context.Context) error {
	now := q.now()
	if err := q.db.RecoverExpiredTasks(ctx, now.UnixMilli()); err != nil {
		return err
	}
	q.checkCompletions(ctx)
	if err := q.ensurePlatformIntervals(ctx); err != nil {
		return err
	}
	q.checkNetwork(ctx, now)
	return q.enqueueDue(ctx, now)
}

func (q *Queue) lease(ctx context.Context) (Task, error) {
	now := q.now()
	kinds := q.offlineKinds()
	if len(kinds) == 0 {
		return q.db.LeaseNextTask(ctx, now.UnixMilli(), now.Add(leaseDuration).UnixMilli())
	}
	raw, err := json.Marshal(kinds)
	if err != nil {
		return Task{}, err
	}
	var task Task
	err = q.db.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		var err error
		task, err = sqlitegen.New(tx).LeaseNextTask(ctx, sqlitegen.LeaseNextTaskParams{
			NowMs: now.UnixMilli(), Deadline: sql.NullInt64{Int64: now.Add(leaseDuration).UnixMilli(), Valid: true},
			OfflineKinds: string(raw),
		})
		return []store.Change{{Table: "tasks", ID: task.ID}}, err
	})
	return task, err
}

func (q *Queue) renew(ctx context.Context, task *Task) error {
	now := q.now()
	deadline := max(task.LeaseUntil.Int64, now.Add(leaseDuration).UnixMilli())
	lease, err := q.db.RenewTask(ctx, *task, now.UnixMilli(), deadline)
	if err == nil {
		task.LeaseUntil = lease
	}
	return err
}

// RunOne 供单步调试和拨时钟测试使用。
func (q *Queue) RunOne(ctx context.Context) (bool, error) {
	if err := q.Tick(ctx); err != nil {
		return false, err
	}
	task, err := q.lease(ctx)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	err = q.execute(ctx, task)
	if errors.Is(err, sql.ErrNoRows) {
		err = nil
	}
	return true, err
}

// Run 启动调度并等待任务退出。处理函数需响应 ctx 取消。
func (q *Queue) Run(ctx context.Context) error {
	ctx, cancel := context.WithCancel(ctx)
	var workers sync.WaitGroup
	defer func() {
		cancel()
		workers.Wait()
	}()
	off := q.db.Subscribe(func(change store.Change) {
		if change.Table == "tasks" || change.Table == "schedules" {
			q.wakeScheduler()
		}
	})
	defer off()
	var delay RetryDelay
	ticker := time.NewTicker(15 * time.Second)
	defer ticker.Stop()
	results := make(chan error, maxRunning)
	running := 0
	for ctx.Err() == nil {
		err := q.Tick(ctx)
		for err == nil && running < maxRunning {
			task, leaseErr := q.lease(ctx)
			if errors.Is(leaseErr, sql.ErrNoRows) {
				break
			}
			if leaseErr != nil {
				err = leaseErr
				break
			}
			running++
			workers.Go(func() { results <- q.execute(ctx, task) })
		}
		if err == nil {
			select {
			case <-ctx.Done():
				return ctx.Err()
			case err = <-results:
				running--
				if errors.Is(err, sql.ErrNoRows) {
					err = nil
				}
			case <-q.wake:
			case <-ticker.C:
			}
		}
		if err != nil {
			delay.Wait(ctx, q.log, "任务调度失败", err)
		} else {
			delay = 0
		}
	}
	return ctx.Err()
}

func (q *Queue) execute(ctx context.Context, task Task) error {
	if q.fault != nil {
		if err := q.fault("task.leased", task); err != nil {
			return err
		}
	}

	q.mu.Lock()
	registered := q.handlers[task.Kind]
	q.mu.Unlock()

	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	q.clearProgress(task.ID)
	ctx = context.WithValue(ctx, progressContextKey{}, progressContext{queue: q, taskID: task.ID})
	result := make(chan error, 1)
	go func(current Task) {
		if registered.handler == nil {
			result <- errMissingHandler
			return
		}
		if err := q.waitTurn(ctx, current.Platform.String, taskStart, registered.options.Network); err != nil {
			result <- err
			return
		}
		result <- registered.handler(ctx, current)
	}(task)
	ticker := time.NewTicker(renewEvery)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			<-result
			q.clearProgress(task.ID)
			return ctx.Err()
		case err := <-result:
			if ctx.Err() != nil {
				q.clearProgress(task.ID)
				return ctx.Err()
			}
			var interrupted *LeaseInterrupted
			if errors.As(err, &interrupted) {
				q.clearProgress(task.ID)
				return interrupted
			}
			return q.finish(ctx, task, err)
		case <-ticker.C:
			if err := q.renew(ctx, &task); err != nil {
				cancel()
				<-result
				q.clearProgress(task.ID)
				return err
			}
		}
	}
}

// LeaseInterrupted 保留租约供故障注入时模拟进程退出。
type LeaseInterrupted struct{ Cause error }

func (e *LeaseInterrupted) Error() string { return e.Cause.Error() }
func (e *LeaseInterrupted) Unwrap() error { return e.Cause }

var errMissingHandler = errors.New("没有注册该任务的处理函数")

// HTTPError 允许 HTTP 调用方只传状态码，避免把响应正文或令牌写入任务记录。
type HTTPError int

func (e HTTPError) Error() string       { return "HTTP 请求失败" }
func (e HTTPError) HTTPStatusCode() int { return int(e) }

func (q *Queue) finish(ctx context.Context, task Task, result error) error {
	var blocked *browser.BlockedError
	var structure *browser.StructureError
	switch {
	case errors.As(result, &blocked):
		return q.finishPlatformIssue(ctx, task, blocked.Platform, pausedPlatform{
			Kind: blocked.Kind, Reason: blocked.Detail, Card: "blocked",
		}, "queued")
	case errors.As(result, &structure):
		return q.finishPlatformIssue(ctx, task, structure.Platform, pausedPlatform{
			Kind: "structure", Reason: classifyStructure, Card: "structure",
			Expected: structure.Expected, Outline: structure.Outline,
		}, "waiting_user")
	case errors.Is(result, browser.ErrPaused):
		if task.Platform.String == "" {
			defer q.clearProgress(task.ID)
		}
		return q.suspend(ctx, task, "queued", "")
	case errors.Is(result, browser.ErrOffline), q.needsNetwork(task.Kind) && isNetworkError(result):
		if q.needsNetwork(task.Kind) {
			q.markOffline()
		}
		defer q.clearProgress(task.ID)
		return q.suspend(ctx, task, "queued", "")
	}

	defer q.clearProgress(task.ID)
	now := q.now()
	next := now
	state := "done"
	var diagnostic string
	if result != nil {
		state = "waiting_user"
		var retry bool
		diagnostic, retry = classify(result)
		if retry && task.Attempts >= 0 && task.Attempts < int64(len(retryDelays)) {
			state = "queued"
			next = now.Add(retryDelays[task.Attempts])
		}
	}
	if err := q.db.FinishTask(ctx, task, now.UnixMilli(), next.UnixMilli(), state, diagnostic); err != nil {
		return err
	}
	if state == "done" {
		q.checkCompletions(ctx)
	}
	return nil
}

func classify(err error) (string, bool) {
	// reason：错误自己带一句给用户看的原因，不必是网络或 HTTP 错误
	var reason interface{ TaskReason() string }
	var status interface{ HTTPStatusCode() int }
	var blocked *browser.BlockedError
	var structure *browser.StructureError
	switch {
	case errors.As(err, &blocked):
		return browser.BlockedLabel(blocked.Kind), false
	case errors.As(err, &structure):
		return classifyStructure, false
	case errors.As(err, &status):
		code := status.HTTPStatusCode()
		return "HTTP 请求失败", code >= 500 && code < 600
	case isNetworkError(err):
		return "网络连接失败", true
	case errors.Is(err, store.ErrCheckpointBusy):
		// 记忆删除后的清理要做 WAL checkpoint，有读事务占着时做不完，稍后重试即可
		return "数据库检查点繁忙", true
	case errors.Is(err, errMissingHandler):
		return errMissingHandler.Error(), false
	case errors.As(err, &reason):
		return reason.TaskReason(), false
	default:
		return "任务执行失败", false
	}
}

func (q *Queue) wakeScheduler() {
	select {
	case q.wake <- struct{}{}:
	default:
	}
}
