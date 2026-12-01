// Package interview 提供投递备面、文字和语音共用的模拟面试。
package interview

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"sync"
	"time"

	"cv/internal/applications"
	"cv/internal/applog"
	"cv/internal/apply"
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

type Applications interface {
	Get(context.Context, int64) (apply.Application, error)
	Versions(context.Context, int64, string) (applications.Versions, error)
	SnapshotBytes(context.Context, int64, int64, string) ([]byte, error)
}

type Profile interface {
	Experiences(context.Context) ([]profile.Experience, error)
	CurrentTarget(context.Context) (int64, error)
}

type Jobs interface {
	Get(context.Context, int64) (jobs.JobView, error)
}

type Search interface {
	Search(context.Context, string, web.SearchOptions) (web.Results, error)
	Fetch(context.Context, string) (web.Page, error)
}

type Deps struct {
	DB        *store.DB
	Layout    store.Layout
	Queue     *tasks.Queue
	Caller    llmcall.Caller
	Proposals proposals.Creator
	Apps      Applications
	Profile   Profile
	Jobs      Jobs
	Library   followup.Library
	Search    Search
	Now       func() time.Time
	Log       *applog.Logger
	// RecordVoiceBrief 供自检把已脱敏的开场指令写入统一请求记录。
	RecordVoiceBrief func(context.Context, followup.Brief) error
}

type Service struct {
	deps Deps

	// 锁只保护同一场的状态和文件写入，不跨模型调用或回调持有。
	mu        sync.Mutex
	active    map[int64]*activeTurn
	ending    map[int64]bool
	voice     map[int64]map[int]*activeTurn
	examining map[int64]bool
	locks     [32]sync.Mutex

	backgroundMu sync.Mutex
	background   sync.WaitGroup
	groups       map[int64]*backgroundGroup
	lifetime     context.Context
	stop         context.CancelFunc
}

var (
	_                 followup.Prep        = (*Service)(nil)
	_                 followup.Interviewer = (*Service)(nil)
	ErrTurnInProgress                      = errors.New("这一场模拟面试已有一轮正在进行")
)

const (
	TaskBrief   = "interview.brief"
	TaskDebrief = "interview.debrief"
	CardClaim   = "interview.claim"
)

func New(deps Deps) (*Service, error) {
	if deps.DB == nil || deps.Caller == nil || deps.Apps == nil || deps.Profile == nil || deps.Jobs == nil {
		return nil, errors.New("备面需要数据库、模型、投递、资料和岗位服务")
	}
	if deps.Layout.Transcripts == "" {
		deps.Layout = deps.DB.Layout
	}
	if deps.Now == nil {
		deps.Now = time.Now
	}
	lifetime, stop := context.WithCancel(context.Background())
	s := &Service{deps: deps, active: make(map[int64]*activeTurn), voice: make(map[int64]map[int]*activeTurn), examining: make(map[int64]bool),
		ending: make(map[int64]bool), groups: make(map[int64]*backgroundGroup), lifetime: lifetime, stop: stop}
	if deps.Queue != nil {
		deps.Queue.RegisterWith(TaskBrief, s.runBrief, tasks.TaskOptions{Network: true})
		deps.Queue.RegisterWith(TaskDebrief, s.runDebrief, tasks.TaskOptions{Network: true})
	}
	return s, nil
}

// Close 停止面试中途的补搜和评证，待记账落盘后再返回。
func (s *Service) Close() {
	s.backgroundMu.Lock()
	s.stop()
	s.backgroundMu.Unlock()
	s.background.Wait()
}

type backgroundGroup struct {
	ctx    context.Context
	cancel context.CancelFunc
	tasks  sync.WaitGroup
}

// group 在 backgroundMu 内调用，避免 End 和新的工作同时登记。
func (s *Service) group(id int64) *backgroundGroup {
	group := s.groups[id]
	if group == nil {
		ctx, cancel := context.WithCancel(s.lifetime)
		group = &backgroundGroup{ctx: ctx, cancel: cancel}
		s.groups[id] = group
	}
	return group
}

func (s *Service) startBackground(parent context.Context, id int64, timeout time.Duration, work func(context.Context)) {
	s.backgroundMu.Lock()
	defer s.backgroundMu.Unlock()
	if s.lifetime.Err() != nil {
		return
	}
	group := s.group(id)
	if group.ctx.Err() != nil {
		return
	}
	s.background.Add(1)
	group.tasks.Go(func() {
		defer s.background.Done()
		ctx, cancel := context.WithTimeout(context.WithoutCancel(parent), timeout)
		defer cancel()
		stop := context.AfterFunc(group.ctx, cancel)
		defer stop()
		work(ctx)
	})
}

func (s *Service) stopBackground(id int64) {
	s.backgroundMu.Lock()
	group := s.group(id)
	group.cancel()
	s.backgroundMu.Unlock()
	group.tasks.Wait()
}

func (s *Service) dropBackground(id int64) {
	s.backgroundMu.Lock()
	delete(s.groups, id)
	s.backgroundMu.Unlock()
}

func (s *Service) read(ctx context.Context, fn func(*sqlitegen.Queries) error) error {
	return s.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error { return fn(sqlitegen.New(tx)) })
}

func (s *Service) row(ctx context.Context, id int64) (row sqlitegen.Interview, err error) {
	err = s.read(ctx, func(q *sqlitegen.Queries) error {
		row, err = q.InterviewGet(ctx, id)
		return err
	})
	return row, err
}

func intValue(value *int64) sql.NullInt64 {
	if value == nil {
		return sql.NullInt64{}
	}
	return sql.NullInt64{Int64: *value, Valid: true}
}

func valuePtr(value sql.NullInt64) *int64 {
	if value.Valid {
		return &value.Int64
	}
	return nil
}

func lockFor(s *Service, id int64) *sync.Mutex {
	return &s.locks[uint64(id)%uint64(len(s.locks))]
}

type ScheduleItem struct {
	ID            int64  `json:"id"`
	ApplicationID *int64 `json:"application_id,omitempty"`
	Kind          string `json:"kind"`
	Round         string `json:"round,omitempty"`
	Format        string `json:"format"`
	Company       string `json:"company,omitempty"`
	JobTitle      string `json:"job_title,omitempty"`
	StartsAt      int64  `json:"starts_at"`
	EndsAt        *int64 `json:"ends_at,omitempty"`
}

func (s *Service) Upcoming(ctx context.Context, fromMs, untilMs int64) ([]ScheduleItem, error) {
	if fromMs >= untilMs {
		return nil, errors.New("结束时间须晚于开始时间")
	}
	items := []ScheduleItem{}
	err := s.read(ctx, func(q *sqlitegen.Queries) error {
		rows, err := q.InterviewUpcoming(ctx, sqlitegen.InterviewUpcomingParams{FromMs: intValue(&fromMs), UntilMs: intValue(&untilMs)})
		for _, r := range rows {
			item := ScheduleItem{ID: r.ID, ApplicationID: valuePtr(r.ApplicationID), Kind: r.Kind, Round: r.Round.String, Format: r.Format,
				Company: r.Company, JobTitle: r.JobTitle, StartsAt: r.ScheduledAt.Int64}
			if r.DurationS.Int64 > 0 {
				end := item.StartsAt + r.DurationS.Int64*1000
				item.EndsAt = &end
			}
			items = append(items, item)
		}
		return err
	})
	return items, err
}

func (s *Service) SaveRecap(ctx context.Context, id int64, recap followup.Recap) error {
	if recap.Asked == nil {
		recap.Asked = []string{}
	}
	if recap.Weak == nil {
		recap.Weak = []string{}
	}
	seen := make(map[int]bool)
	for _, answer := range recap.Answers {
		if recap.Skipped || answer.AskedIndex < 0 || answer.AskedIndex >= len(recap.Asked) ||
			strings.TrimSpace(recap.Asked[answer.AskedIndex]) == "" || strings.TrimSpace(answer.Answer) == "" || seen[answer.AskedIndex] {
			return errors.New("补录的答法必须对应一道不同的已问题目")
		}
		seen[answer.AskedIndex] = true
	}
	raw, err := json.Marshal(recap)
	if err != nil {
		return err
	}
	return s.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		count, err := sqlitegen.New(tx).InterviewSaveRecap(ctx, sqlitegen.InterviewSaveRecapParams{
			ID: id, Recap: jsonText(raw), NowMs: s.deps.Now().UnixMilli(),
		})
		if err == nil && count == 0 {
			err = sql.ErrNoRows
		}
		return []store.Change{{Table: "interviews", ID: id}}, err
	})
}

func (s *Service) Recap(ctx context.Context, id int64) (*followup.Recap, error) {
	row, err := s.row(ctx, id)
	if err != nil || !row.Recap.Valid {
		return nil, err
	}
	return decodeRecap(row.Recap.String)
}

func decodeRecap(raw string) (*followup.Recap, error) {
	var recap followup.Recap
	if err := json.Unmarshal([]byte(raw), &recap); err != nil {
		return nil, err
	}
	return &recap, nil
}

func jsonText(raw []byte) sql.NullString {
	return sql.NullString{String: string(raw), Valid: len(raw) > 0}
}

func taskTrace(id int64) string { return fmt.Sprintf("interview-%d", id) }
