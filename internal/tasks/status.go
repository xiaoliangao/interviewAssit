package tasks

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"slices"

	"cv/internal/browser"
	"cv/internal/store"
	"cv/internal/store/sqlitegen"
)

const (
	SettingPausedPlatforms = "tasks.paused_platforms"
	SettingPausedAll       = "tasks.paused_all"
	classifyStructure      = "页面结构不符"
)

type TaskStatus struct {
	ID        int64  `json:"id"`
	Kind      string `json:"kind"`
	KindLabel string `json:"kind_label"`
	Platform  string `json:"platform"`
	Progress  string `json:"progress"`
}

type PlatformStatus struct {
	Reason    string       `json:"reason"`
	Kind      string       `json:"kind"`
	StartedAt int64        `json:"started_at"`
	Tasks     []TaskStatus `json:"tasks"`
}

type Status struct {
	Offline         bool                      `json:"offline"`
	PausedAll       bool                      `json:"paused_all"`
	PausedPlatforms map[string]PlatformStatus `json:"paused_platforms"`
	Running         []TaskStatus              `json:"running"`
}

// PlatformNotice 把持久化的暂停详情交给对外动作服务生成卡片。
type PlatformNotice struct {
	PlatformStatus
	Platform   string
	PauseID    string
	Card       string
	SourceTask int64
	Expected   string
	Outline    string
}

type pausedPlatform struct {
	Reason    string  `json:"reason"`
	Kind      string  `json:"kind"`
	StartedAt int64   `json:"started_at"`
	PauseID   string  `json:"pause_id"`
	Card      string  `json:"card,omitempty"`
	TaskIDs   []int64 `json:"task_ids,omitempty"`
	Expected  string  `json:"expected,omitempty"`
	Outline   string  `json:"outline,omitempty"`
}

func readSetting(ctx context.Context, queries *sqlitegen.Queries, key string, dest any) error {
	value, err := queries.GetSetting(ctx, key)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	return json.Unmarshal([]byte(value), dest)
}

func readPlatformPauses(ctx context.Context, queries *sqlitegen.Queries) (map[string]pausedPlatform, error) {
	pauses := make(map[string]pausedPlatform)
	err := readSetting(ctx, queries, SettingPausedPlatforms, &pauses)
	if pauses == nil {
		pauses = make(map[string]pausedPlatform)
	}
	return pauses, err
}

func (q *Queue) gatePaused(ctx context.Context, platform string) (bool, error) {
	var paused bool
	err := q.db.ReadTx(ctx, func(tx *sql.Tx) error {
		queries := sqlitegen.New(tx)
		if err := readSetting(ctx, queries, SettingPausedAll, &paused); err != nil || paused {
			return err
		}
		pauses, err := readPlatformPauses(ctx, queries)
		_, paused = pauses[platform]
		return err
	})
	return paused, err
}

func (q *Queue) SetPausedAll(ctx context.Context, paused bool) error {
	raw, err := json.Marshal(paused)
	if err != nil {
		return err
	}
	if err := q.db.PutSetting(ctx, SettingPausedAll, raw); err != nil {
		return err
	}
	q.wakeGate()
	return nil
}

func (q *Queue) PausePlatform(ctx context.Context, platform, reason, kind string) error {
	platform = platformName(platform)
	if platform == "" {
		return errors.New("缺少要暂停的平台")
	}
	err := q.db.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		return q.pausePlatformTx(ctx, sqlitegen.New(tx), platform, pausedPlatform{Reason: reason, Kind: kind}, 0)
	})
	if err == nil {
		q.wakeGate()
	}
	return err
}

func (q *Queue) pausePlatformTx(ctx context.Context, queries *sqlitegen.Queries, platform string, issue pausedPlatform, taskID int64) ([]store.Change, error) {
	pauses, err := readPlatformPauses(ctx, queries)
	if err != nil {
		return nil, err
	}
	pause, exists := pauses[platform]
	if !exists {
		pause = issue
		pause.StartedAt = q.now().UnixMilli()
		pause.PauseID = randomTraceID()
	}
	if taskID != 0 && !slices.Contains(pause.TaskIDs, taskID) {
		pause.TaskIDs = append(pause.TaskIDs, taskID)
	} else if exists {
		return nil, nil
	}
	pauses[platform] = pause
	return q.writePauses(ctx, queries, pauses)
}

func (q *Queue) writePauses(ctx context.Context, queries *sqlitegen.Queries, pauses map[string]pausedPlatform) ([]store.Change, error) {
	raw, err := json.Marshal(pauses)
	if err != nil {
		return nil, err
	}
	_, err = queries.PutSetting(ctx, sqlitegen.PutSettingParams{
		Key: SettingPausedPlatforms, Value: string(raw), UpdatedAt: q.now().UnixMilli(),
	})
	return []store.Change{{Table: "settings"}}, err
}

func (q *Queue) ResumePlatform(ctx context.Context, platform string) error {
	err := q.db.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		return q.ResumePlatformTx(ctx, tx, platform, "")
	})
	if err == nil {
		q.wakeGate()
	}
	return err
}

// ResumePlatformTx 供卡片处理器使用。暂停编号防止旧卡片恢复后来发生的暂停。
func (q *Queue) ResumePlatformTx(ctx context.Context, tx *sql.Tx, platform, pauseID string) ([]store.Change, error) {
	platform = platformName(platform)
	queries := sqlitegen.New(tx)
	pauses, err := readPlatformPauses(ctx, queries)
	if err != nil {
		return nil, err
	}
	pause, exists := pauses[platform]
	if !exists || (pauseID != "" && pause.PauseID != pauseID) {
		if pauseID != "" {
			return nil, errors.New("卡片对应的平台暂停已变化")
		}
		return nil, nil
	}
	delete(pauses, platform)
	changes, err := q.writePauses(ctx, queries, pauses)
	if err != nil || len(pause.TaskIDs) == 0 {
		return changes, err
	}
	raw, err := json.Marshal(pause.TaskIDs)
	if err != nil {
		return nil, err
	}
	ids, err := queries.ResumeStructureTasks(ctx, sqlitegen.ResumeStructureTasksParams{
		NowMs: q.now().UnixMilli(), LastError: taskDiagnostic(classifyStructure), TaskIds: string(raw),
	})
	for _, id := range ids {
		changes = append(changes, store.Change{Table: "tasks", ID: id})
	}
	return changes, err
}

func taskDiagnostic(message string) sql.NullString {
	return sql.NullString{String: message, Valid: message != ""}
}

func (q *Queue) suspend(ctx context.Context, task Task, state, diagnostic string) error {
	return q.db.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		return q.suspendTx(ctx, sqlitegen.New(tx), task, state, diagnostic)
	})
}

func (q *Queue) suspendTx(ctx context.Context, queries *sqlitegen.Queries, task Task, state, diagnostic string) ([]store.Change, error) {
	_, err := queries.SuspendTask(ctx, sqlitegen.SuspendTaskParams{
		ID: task.ID, PreviousDeadline: task.LeaseUntil, NowMs: q.now().UnixMilli(),
		State: state, LastError: taskDiagnostic(diagnostic),
	})
	return []store.Change{{Table: "tasks", ID: task.ID}}, err
}

func (q *Queue) finishPlatformIssue(ctx context.Context, task Task, platform string, issue pausedPlatform, state string) error {
	platform = platformName(platform)
	if platform == "" {
		platform = task.Platform.String
	}
	if issue.Reason == "" {
		issue.Reason = browser.BlockedLabel(issue.Kind)
	}
	if platform == "" {
		defer q.clearProgress(task.ID)
		return q.suspend(ctx, task, "waiting_user", issue.Reason)
	}
	diagnostic := issue.Reason
	if state == "queued" {
		diagnostic = browser.BlockedLabel(issue.Kind)
	}
	err := q.db.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		queries := sqlitegen.New(tx)
		changes, err := q.suspendTx(ctx, queries, task, state, diagnostic)
		if errors.Is(err, sql.ErrNoRows) {
			// 点击结果不明时记账已经扣住任务，仍需暂停检测到验证的站点。
			review, readErr := queries.TaskHasUnknownOutwardAction(ctx, sql.NullInt64{Int64: task.ID, Valid: true})
			if readErr != nil {
				return nil, readErr
			}
			if review {
				changes, err = nil, nil
			}
		}
		if err != nil {
			return nil, err
		}
		pauseChanges, err := q.pausePlatformTx(ctx, queries, platform, issue, task.ID)
		return append(changes, pauseChanges...), err
	})
	if err != nil {
		q.clearProgress(task.ID)
		return err
	}
	q.wakeGate()
	q.checkCompletions(ctx)
	return nil
}

func (q *Queue) Status(ctx context.Context) (Status, error) {
	status, _, err := q.collectStatus(ctx)
	return status, err
}

func (q *Queue) PlatformNotices(ctx context.Context) ([]PlatformNotice, error) {
	status, pauses, err := q.collectStatus(ctx)
	if err != nil {
		return nil, err
	}
	var notices []PlatformNotice
	for platform, pause := range pauses {
		if pause.Card == "" || len(pause.TaskIDs) == 0 {
			continue
		}
		notices = append(notices, PlatformNotice{
			PlatformStatus: status.PausedPlatforms[platform], Platform: platform,
			PauseID: pause.PauseID, Card: pause.Card, SourceTask: pause.TaskIDs[0],
			Expected: pause.Expected, Outline: pause.Outline,
		})
	}
	return notices, nil
}

func (q *Queue) collectStatus(ctx context.Context) (Status, map[string]pausedPlatform, error) {
	status := Status{PausedPlatforms: make(map[string]PlatformStatus), Running: []TaskStatus{}}
	var pauses map[string]pausedPlatform
	var rows []Task
	err := q.db.ReadTx(ctx, func(tx *sql.Tx) error {
		queries := sqlitegen.New(tx)
		if err := readSetting(ctx, queries, SettingPausedAll, &status.PausedAll); err != nil {
			return err
		}
		var err error
		pauses, err = readPlatformPauses(ctx, queries)
		if err != nil {
			return err
		}
		rows, err = queries.StatusTasks(ctx)
		return err
	})
	if err != nil {
		return Status{}, nil, err
	}
	q.mu.Lock()
	defer q.mu.Unlock()
	status.Offline = q.offline
	for platform, pause := range pauses {
		status.PausedPlatforms[platform] = PlatformStatus{
			Reason: pause.Reason, Kind: pause.Kind, StartedAt: pause.StartedAt, Tasks: []TaskStatus{},
		}
	}
	for _, row := range rows {
		task := TaskStatus{
			ID: row.ID, Kind: row.Kind, KindLabel: KindLabel(row.Kind),
			Platform: row.Platform.String, Progress: q.progress[row.ID],
		}
		if row.State == "running" {
			status.Running = append(status.Running, task)
		}
		for platform, pause := range pauses {
			if (platform == task.Platform && row.State != "waiting_user") || slices.Contains(pause.TaskIDs, task.ID) {
				entry := status.PausedPlatforms[platform]
				entry.Tasks = append(entry.Tasks, task)
				status.PausedPlatforms[platform] = entry
			}
		}
	}
	return status, pauses, nil
}

// OnStatus 的回调可能从不同线程调用，调用方负责切换到界面线程。
func (q *Queue) OnStatus(fn func()) (off func()) {
	q.mu.Lock()
	q.nextStatusID++
	id := q.nextStatusID
	q.statusHooks[id] = fn
	q.mu.Unlock()
	stopDB := q.db.Subscribe(func(change store.Change) {
		if change.Table == "tasks" || change.Table == "settings" {
			fn()
		}
	})
	return func() {
		stopDB()
		q.mu.Lock()
		delete(q.statusHooks, id)
		q.mu.Unlock()
	}
}

func (q *Queue) notifyStatus() {
	q.mu.Lock()
	hooks := make([]func(), 0, len(q.statusHooks))
	for _, hook := range q.statusHooks {
		hooks = append(hooks, hook)
	}
	q.mu.Unlock()
	for _, hook := range hooks {
		hook()
	}
}

type progressContextKey struct{}

type progressContext struct {
	queue  *Queue
	taskID int64
}

func SetProgress(ctx context.Context, text string) {
	progress, ok := ctx.Value(progressContextKey{}).(progressContext)
	if !ok || ctx.Err() != nil {
		return
	}
	q := progress.queue
	q.mu.Lock()
	changed := q.progress[progress.taskID] != text
	if changed {
		q.progress[progress.taskID] = text
	}
	q.mu.Unlock()
	if changed {
		q.notifyStatus()
	}
}

func (q *Queue) clearProgress(id int64) {
	q.mu.Lock()
	changed := q.progress[id] != ""
	delete(q.progress, id)
	q.mu.Unlock()
	if changed {
		q.notifyStatus()
	}
}

// ReportPlatformIssue 记下一个平台的暂停并出平台暂停卡片，但不挂起当前任务（第 8 步 S 请求）：一个任务跑多个平台
// （采集 BOSS 加官网）时，某个平台遇到验证或页面结构不符，其余平台照常跑完。issue 只能是 *browser.BlockedError
// 或 *browser.StructureError；卡片的来源任务就是 taskID。恢复平台时只会重排处于 waiting_user 的任务，已跑完的不受影响。
func (q *Queue) ReportPlatformIssue(ctx context.Context, taskID int64, issue error) error {
	var blocked *browser.BlockedError
	var structure *browser.StructureError
	var platform string
	var pause pausedPlatform
	switch {
	case errors.As(issue, &blocked):
		platform, pause = blocked.Platform, pausedPlatform{Kind: blocked.Kind, Reason: blocked.Detail, Card: "blocked"}
	case errors.As(issue, &structure):
		platform, pause = structure.Platform, pausedPlatform{
			Kind: "structure", Reason: classifyStructure, Card: "structure",
			Expected: structure.Expected, Outline: structure.Outline,
		}
	default:
		return errors.New("只能报告验证或页面结构问题")
	}
	platform = platformName(platform)
	if platform == "" || taskID == 0 {
		return errors.New("缺少平台或任务编号")
	}
	if pause.Reason == "" {
		pause.Reason = browser.BlockedLabel(pause.Kind)
	}
	err := q.db.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		return q.pausePlatformTx(ctx, sqlitegen.New(tx), platform, pause, taskID)
	})
	if err != nil {
		return err
	}
	q.wakeGate()
	q.checkCompletions(ctx)
	return nil
}
