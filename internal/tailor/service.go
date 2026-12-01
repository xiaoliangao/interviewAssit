package tailor

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"sync"
	"time"

	"cv/internal/apply"
	"cv/internal/core/llmcall"
	"cv/internal/jobs"
	"cv/internal/profile"
	"cv/internal/resume"
	"cv/internal/store"
	"cv/internal/store/sqlitegen"
	"cv/internal/tasks"
)

const DraftTask = "tailor.draft"

var (
	ErrFrozen  = errors.New("这版简历已冻结")
	ErrChanged = errors.New("简历已更新，请刷新后重试")
)

type Database interface {
	ReadTx(context.Context, func(*sql.Tx) error) error
	Write(context.Context, func(*sql.Tx) ([]store.Change, error)) error
}

type Queue interface {
	RegisterWith(string, tasks.Handler, tasks.TaskOptions)
	Enqueue(context.Context, tasks.Spec) (tasks.Task, error)
}

type Caller interface {
	Call(context.Context, llmcall.Request) (llmcall.Result, error)
}

type Profile interface {
	Experiences(context.Context) ([]profile.Experience, error)
	CurrentTarget(context.Context) (int64, error)
	ConfirmClaim(context.Context, int64, string, string) error
}

type Jobs interface {
	Get(context.Context, int64) (jobs.JobView, error)
}

type Registry interface {
	Values(context.Context) (map[string]string, error)
}

type Deps struct {
	DB       Database
	Queue    Queue
	Caller   Caller
	Profile  Profile
	Jobs     Jobs
	Gate     apply.Gate
	Renderer *resume.Renderer
	ReadPDF  resume.ReadPDF
	Registry Registry
	Now      func() time.Time
	Log      func(context.Context, string, slog.Level, string) error
}

type Service struct {
	Deps
	editMu    sync.Mutex
	previewMu sync.Mutex
	previews  map[int64]*previewSlot
}

var _ apply.Resumes = (*Service)(nil)

func New(deps Deps) *Service {
	if deps.Now == nil {
		deps.Now = time.Now
	}
	s := &Service{Deps: deps, previews: make(map[int64]*previewSlot)}
	if deps.Queue != nil {
		deps.Queue.RegisterWith(DraftTask, s.runDraft, tasks.TaskOptions{Network: true})
	}
	return s
}

func (s *Service) read(ctx context.Context, fn func(*sqlitegen.Queries) error) error {
	return s.DB.ReadTx(ctx, func(tx *sql.Tx) error {
		return fn(sqlitegen.New(tx))
	})
}

func (s *Service) write(ctx context.Context, fn func(*sqlitegen.Queries) ([]store.Change, error)) error {
	return s.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		return fn(sqlitegen.New(tx))
	})
}

func (s *Service) row(ctx context.Context, id int64) (row sqlitegen.ResumeVersion, err error) {
	err = s.read(ctx, func(q *sqlitegen.Queries) error {
		row, err = q.TailorVersion(ctx, id)
		return err
	})
	return row, err
}

func changes(ids ...int64) []store.Change {
	result := make([]store.Change, 0, len(ids))
	for _, id := range ids {
		result = append(result, store.Change{Table: "resume_versions", ID: id})
	}
	return result
}

func nullID(id int64) sql.NullInt64 {
	return sql.NullInt64{Int64: id, Valid: id != 0}
}

func nullableMS(value sql.NullInt64) *int64 {
	if !value.Valid {
		return nil
	}
	return &value.Int64
}

type DraftParams struct {
	JobID    int64 `json:"job_id"`
	TargetID int64 `json:"target_id,omitempty"`
}

func (s *Service) EnqueueDraft(ctx context.Context, params DraftParams) (int64, error) {
	if s.Queue == nil || params.JobID <= 0 || params.TargetID < 0 {
		return 0, errors.New("无法加入定制简历任务")
	}
	raw, err := json.Marshal(params)
	if err != nil {
		return 0, err
	}
	task, err := s.Queue.Enqueue(ctx, tasks.Spec{Kind: DraftTask, Params: raw})
	return task.ID, err
}

func draftResultKey(taskID int64) string { return fmt.Sprintf("tailor.task.%d", taskID) }

func (s *Service) DraftResult(ctx context.Context, taskID int64) (versionID int64, err error) {
	err = s.read(ctx, func(q *sqlitegen.Queries) error {
		raw, err := q.TailorTaskResult(ctx, draftResultKey(taskID))
		if err != nil {
			return err
		}
		return json.Unmarshal([]byte(raw), &versionID)
	})
	return versionID, err
}

func (s *Service) runDraft(ctx context.Context, task tasks.Task) error {
	if _, err := s.DraftResult(ctx, task.ID); !errors.Is(err, sql.ErrNoRows) {
		return err
	}
	var params DraftParams
	if err := json.Unmarshal([]byte(task.Params), &params); err != nil {
		return errors.New("定制简历任务的参数无效")
	}
	_, err := s.tailor(ctx, params, &task)
	return err
}

func (s *Service) Freeze(ctx context.Context, versionID int64) error {
	s.editMu.Lock()
	defer s.editMu.Unlock()
	return s.write(ctx, func(q *sqlitegen.Queries) ([]store.Change, error) {
		row, err := q.TailorVersion(ctx, versionID)
		if err != nil || row.FrozenAt.Valid {
			return nil, err
		}
		if _, err := q.TailorFreeze(ctx, sqlitegen.TailorFreezeParams{
			ID: row.ID, FrozenAt: sql.NullInt64{Int64: s.Now().UnixMilli(), Valid: true},
		}); err != nil {
			return nil, err
		}
		return changes(row.ID), nil
	})
}
