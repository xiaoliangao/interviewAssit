package library

import (
	"context"
	"database/sql"
	"errors"
	"sync"
	"time"

	"cv/internal/applications"
	"cv/internal/applog"
	"cv/internal/core/llmcall"
	"cv/internal/core/proposals"
	"cv/internal/followup"
	"cv/internal/jobs"
	"cv/internal/profile"
	"cv/internal/store"
	"cv/internal/store/sqlitegen"
	"cv/internal/tasks"
	"cv/internal/web"
)

const (
	CollectTask = "library.collect"
	DailyTask   = "library.daily"
	DailyRule   = "daily 08:00"
)

type Web interface {
	Search(context.Context, string, web.SearchOptions) (web.Results, error)
	Fetch(context.Context, string) (web.Page, error)
}

type Deps struct {
	DB        *store.DB
	Queue     *tasks.Queue
	Caller    llmcall.Caller
	Proposals *proposals.Service
	Web       Web
	Apps      *applications.Service
	Jobs      *jobs.Service
	Profile   *profile.Service
	Now       func() time.Time
	Log       *applog.Logger
	TestMode  bool
}

type Service struct {
	deps Deps

	modelSlot chan struct{}
	mu        sync.Mutex
	active    map[context.Context]activeCollection
}

type activeCollection struct {
	targetID int64
	cancel   context.CancelFunc
}

var (
	_ followup.Library = (*Service)(nil)
	_ followup.Stopper = (*Service)(nil)
)

func New(deps Deps) *Service {
	if deps.Now == nil {
		deps.Now = time.Now
	}
	if _, real := deps.Web.(*web.Service); deps.TestMode && real {
		deps.Web = nil
	}
	s := &Service{deps: deps, modelSlot: make(chan struct{}, 1), active: make(map[context.Context]activeCollection)}
	if deps.Queue != nil {
		deps.Queue.RegisterWith(CollectTask, s.collect, tasks.TaskOptions{Network: !deps.TestMode})
		deps.Queue.Register(DailyTask, s.daily)
		deps.Queue.RegisterWith(RecordingTask, s.recording, tasks.TaskOptions{Network: true})
	}
	return s
}

func (s *Service) read(ctx context.Context, fn func(*sqlitegen.Queries) error) error {
	return s.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error { return fn(sqlitegen.New(tx)) })
}

func application(ctx context.Context, q *sqlitegen.Queries, id int64) (sqlitegen.LibraryApplicationRow, error) {
	app, err := q.LibraryApplication(ctx, id)
	if errors.Is(err, sql.ErrNoRows) {
		err = errors.New("找不到该投递")
	}
	return app, err
}

func formallyApplied(app sqlitegen.LibraryApplicationRow) bool {
	switch app.Status {
	case "draft", "greeted":
		return false
	case "closed":
		return app.AppliedAt.Valid
	default:
		return true
	}
}

func idValue(id int64) sql.NullInt64 { return sql.NullInt64{Int64: id, Valid: id != 0} }

func nullable(text string) sql.NullString { return sql.NullString{String: text, Valid: text != ""} }

func milliseconds(ms sql.NullInt64) *int64 {
	if !ms.Valid {
		return nil
	}
	return &ms.Int64
}
