// Package applications 保存投递、投递快照和用户确认过的投递规则。
package applications

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"log/slog"
	"strconv"
	"strings"
	"sync"
	"time"

	"cv/internal/apply"
	"cv/internal/core/llmcall"
	"cv/internal/core/proposals"
	"cv/internal/intake"
	"cv/internal/jobs"
	"cv/internal/llm/redact"
	"cv/internal/profile"
	"cv/internal/resume"
	"cv/internal/store"
	"cv/internal/store/sqlitegen"
	"cv/internal/tasks"
	"cv/internal/web"
)

type Queue interface {
	Register(string, tasks.Handler)
	RegisterWith(string, tasks.Handler, tasks.TaskOptions)
	Enqueue(context.Context, tasks.Spec) (tasks.Task, error)
	EnqueueTx(context.Context, *sql.Tx, tasks.Spec) (tasks.Task, error)
}

type Caller interface {
	Call(context.Context, llmcall.Request) (llmcall.Result, error)
	Session(context.Context, redact.Scope) (*redact.Session, error)
}

type Jobs interface {
	jobs.Store
	Get(context.Context, int64) (jobs.JobView, error)
}

type Profile interface {
	CurrentTarget(context.Context) (int64, error)
	Experiences(context.Context) ([]profile.Experience, error)
	AttachmentPath(context.Context, int64) (string, error)
}

type Fetch interface {
	Fetch(context.Context, string) (web.Page, error)
}

type Intake interface {
	ImportFile(context.Context, string) (intake.Import, error)
	Get(context.Context, int64) (intake.ImportView, error)
}

type Deps struct {
	DB                *store.DB
	Queue             Queue
	Proposals         proposals.Creator
	Caller            Caller
	Jobs              Jobs
	Profile           Profile
	Postings          jobs.PostingReader
	Fetch             Fetch
	Intake            Intake
	ReadPDF           resume.ReadPDF
	Resumes           apply.Resumes
	ProgressConfirmed func(context.Context, *sql.Tx, ProgressCard, proposals.Item, int64) ([]store.Change, error)
	Now               func() time.Time
	Log               func(context.Context, string, slog.Level, string) error
}

type Service struct {
	deps       Deps
	addMu      sync.Mutex
	reminderMu sync.Mutex
}

var (
	_ apply.Applications = (*Service)(nil)
	_ apply.Policy       = (*Service)(nil)
	_ apply.Rules        = (*Service)(nil)

	ErrTransition = errors.New("当前状态不能进行这项变更")
)

func New(deps Deps) *Service {
	if deps.Now == nil {
		deps.Now = time.Now
	}
	s := &Service{deps: deps}
	if deps.Queue != nil {
		deps.Queue.Register(RemindersTask, s.reminderTask)
		deps.Queue.RegisterWith(TailorTask, s.runTailor, tasks.TaskOptions{Network: true})
		deps.Queue.RegisterWith(CompanyRulesTask, s.runCompanyRules, tasks.TaskOptions{Network: true})
	}
	return s
}

// 进度服务依赖投递记录；队列启动前接回它的处理函数，让进度卡和面试日程在同一事务中确认。
func (s *Service) SetProgressConfirmed(confirm func(context.Context, *sql.Tx, ProgressCard, proposals.Item, int64) ([]store.Change, error)) {
	s.deps.ProgressConfirmed = confirm
}

func (s *Service) Ensure(ctx context.Context, jobID, targetID int64, channel string) (apply.Application, error) {
	channel = strings.TrimSpace(channel)
	if jobID <= 0 || targetID <= 0 || channel == "" {
		return apply.Application{}, errors.New("投递需要岗位、方向和渠道")
	}
	var row sqlitegen.Application
	err := s.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		var changed bool
		var err error
		row, changed, err = ensure(ctx, sqlitegen.New(tx), jobID, targetID, channel, s.deps.Now().UnixMilli())
		if err != nil || !changed {
			return nil, err
		}
		return []store.Change{{Table: "applications", ID: row.ID}}, nil
	})
	return view(row), err
}

func ensure(ctx context.Context, q *sqlitegen.Queries, jobID, targetID int64, channel string, now int64) (sqlitegen.Application, bool, error) {
	count, err := q.ApplicationInsert(ctx, sqlitegen.ApplicationInsertParams{
		JobID: jobID, TargetID: targetID, Channel: channel, NowMs: now,
	})
	if err != nil {
		return sqlitegen.Application{}, false, err
	}
	row, err := q.ApplicationByJob(ctx, sqlitegen.ApplicationByJobParams{JobID: jobID, TargetID: targetID})
	return row, count != 0, err
}

func (s *Service) Get(ctx context.Context, id int64) (apply.Application, error) {
	var row sqlitegen.Application
	err := s.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error {
		var err error
		row, err = sqlitegen.New(tx).ApplicationGet(ctx, id)
		return err
	})
	return view(row), err
}

func view(row sqlitegen.Application) apply.Application {
	return apply.Application{
		ID: row.ID, JobID: row.JobID, TargetID: row.TargetID, Channel: row.Channel,
		Status: apply.Status(row.Status), ResumeVersionID: intPtr(row.ResumeVersionID),
		AppliedAt: intPtr(row.AppliedAt), CreatedAt: row.CreatedAt, UpdatedAt: row.UpdatedAt,
	}
}

func intPtr(n sql.NullInt64) *int64 {
	if !n.Valid {
		return nil
	}
	return &n.Int64
}

func optional(text string) sql.NullString {
	return sql.NullString{String: text, Valid: text != ""}
}

var transitions = map[apply.Status][]apply.Status{
	apply.StatusDraft:        {apply.StatusGreeted, apply.StatusApplied},
	apply.StatusGreeted:      {apply.StatusApplied, apply.StatusClosed},
	apply.StatusApplied:      {apply.StatusAssessment, apply.StatusInterviewing, apply.StatusRejected, apply.StatusClosed},
	apply.StatusAssessment:   {apply.StatusInterviewing, apply.StatusRejected},
	apply.StatusInterviewing: {apply.StatusAssessment, apply.StatusIntent, apply.StatusOffer, apply.StatusRejected},
	apply.StatusIntent:       {apply.StatusOffer, apply.StatusDeclined},
	apply.StatusOffer:        {apply.StatusAccepted, apply.StatusDeclined},
	apply.StatusRejected:     {apply.StatusInterviewing},
	apply.StatusAccepted:     {},
	apply.StatusDeclined:     {},
	apply.StatusClosed:       {},
}

func (s *Service) Transition(ctx context.Context, id int64, to apply.Status, basis apply.Basis, quote string) error {
	return s.changeStatus(ctx, id, to, basis, quote, 0, false)
}

func (s *Service) CanTransition(app apply.Application, to apply.Status) error {
	return checkTransition(sqlitegen.Application{Status: string(app.Status), Channel: app.Channel}, to, false)
}

// TransitionTx 将外部进度及其来源放在确认卡片的同一个事务里。
func (s *Service) TransitionTx(ctx context.Context, tx *sql.Tx, id int64, to apply.Status, basis apply.Basis, quote string, messageID int64) ([]store.Change, error) {
	q := sqlitegen.New(tx)
	row, err := q.ApplicationGet(ctx, id)
	if err != nil {
		return nil, err
	}
	return setStatus(ctx, q, row, to, basis, quote, 0, s.deps.Now().UnixMilli(), false, messageID)
}

// UpdateStatus 是用户在投递页纠正状态的入口，仍保留前后状态与原话。
func (s *Service) UpdateStatus(ctx context.Context, id int64, to apply.Status, quote string, appliedAt int64) error {
	return s.changeStatus(ctx, id, to, apply.BasisManual, quote, appliedAt, true)
}

func (s *Service) changeStatus(ctx context.Context, id int64, to apply.Status, basis apply.Basis, quote string, at int64, manual bool) error {
	return s.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		q := sqlitegen.New(tx)
		row, err := q.ApplicationGet(ctx, id)
		if err != nil {
			return nil, err
		}
		return setStatus(ctx, q, row, to, basis, quote, at, s.deps.Now().UnixMilli(), manual)
	})
}

func checkTransition(row sqlitegen.Application, to apply.Status, manual bool) error {
	if _, known := transitions[to]; !known || (to == apply.StatusGreeted && row.Channel != "boss") {
		return ErrTransition
	}
	if manual || row.Status == string(to) {
		return nil
	}
	for _, next := range transitions[apply.Status(row.Status)] {
		if next == to {
			return nil
		}
	}
	return ErrTransition
}

func setStatus(ctx context.Context, q *sqlitegen.Queries, row sqlitegen.Application, to apply.Status, basis apply.Basis, quote string, at, now int64, manual bool, sourceMessage ...int64) ([]store.Change, error) {
	switch basis {
	case apply.BasisManual, apply.BasisAssistant, apply.BasisEmail, apply.BasisChat:
	default:
		return nil, errors.New("状态变更缺少有效依据")
	}
	if err := checkTransition(row, to, manual); err != nil {
		return nil, err
	}
	if at < 0 || at > now || (at != 0 && to == apply.StatusDraft) {
		return nil, errors.New("投递日期无效")
	}
	applied := row.AppliedAt
	switch {
	case at != 0:
		applied = sql.NullInt64{Int64: at, Valid: true}
	case manual && (to == apply.StatusDraft || to == apply.StatusGreeted):
		applied = sql.NullInt64{}
	case !applied.Valid && (to == apply.StatusApplied ||
		to == apply.StatusAssessment || to == apply.StatusInterviewing ||
		to == apply.StatusIntent || to == apply.StatusOffer || to == apply.StatusAccepted ||
		to == apply.StatusDeclined || to == apply.StatusRejected):
		applied = sql.NullInt64{Int64: now, Valid: true}
	}
	// 对外回执重试可能重复通知；状态和日期相同就不会多写一条事件。
	if row.Status == string(to) && applied == row.AppliedAt {
		return nil, nil
	}
	if err := q.ApplicationUpdateStatus(ctx, sqlitegen.ApplicationUpdateStatusParams{
		ID: row.ID, Status: string(to), AppliedAt: applied, NowMs: now,
	}); err != nil {
		return nil, err
	}
	var eventID int64
	var err error
	if len(sourceMessage) != 0 && sourceMessage[0] > 0 {
		eventID, err = q.ProgressAppendEvent(ctx, sqlitegen.ProgressAppendEventParams{
			ApplicationID: row.ID, FromStatus: optional(row.Status), ToStatus: string(to),
			Basis: string(basis), Quote: optional(quote), NowMs: now,
			MessageID: sql.NullInt64{Int64: sourceMessage[0], Valid: true},
		})
	} else {
		eventID, err = q.ApplicationAppendEvent(ctx, sqlitegen.ApplicationAppendEventParams{
			ApplicationID: row.ID, FromStatus: optional(row.Status), ToStatus: string(to),
			Basis: string(basis), Quote: optional(quote), NowMs: now,
		})
	}
	if err != nil {
		return nil, err
	}
	return []store.Change{{Table: "applications", ID: row.ID}, {Table: "app_events", ID: eventID}}, nil
}

func appRef(id int64) string { return "applications/" + strconv.FormatInt(id, 10) }

func putSetting(ctx context.Context, q *sqlitegen.Queries, key, value string, now int64) error {
	_, err := q.PutSetting(ctx, sqlitegen.PutSettingParams{Key: key, Value: value, UpdatedAt: now})
	return err
}

func settingKey(prefix string, id int64) string {
	return fmt.Sprintf("%s.%d", prefix, id)
}
