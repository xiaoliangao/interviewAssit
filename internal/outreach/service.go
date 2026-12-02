// Package outreach 实现 BOSS 招呼、人工确认与发送回执。
package outreach

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"slices"
	"strings"
	"sync"
	"time"

	"cv/internal/apply"
	"cv/internal/browser"
	"cv/internal/browser/boss"
	"cv/internal/core/llmcall"
	"cv/internal/core/proposals"
	"cv/internal/jobs"
	"cv/internal/outward"
	"cv/internal/store"
	"cv/internal/store/sqlitegen"
	"cv/internal/tasks"
)

type Boss interface {
	Threads(context.Context, browser.Page) ([]boss.Thread, error)
	SelectThread(context.Context, browser.Page, string) error
	Read(context.Context, browser.Page, string) (boss.Chat, error)
	Stage(context.Context, browser.Page, boss.Chat, boss.Content) error
	Send(context.Context, browser.Page, boss.Chat, boss.Content, outward.Action) error
}

type JobChat interface {
	OpenGreeting(context.Context, boss.GreetingJob, boss.PageOpener) (browser.Page, func(), error)
	EnterGreeting(context.Context, browser.Page, boss.GreetingJob, outward.Action) error
	GreetingDestination(context.Context, browser.Page, boss.GreetingJob) (*boss.Thread, bool, error)
	GreetingDetail(context.Context, string) (jobs.Posting, error)
}

type Deps struct {
	Registry *store.Registry
	JobChat  JobChat
	Jobs     jobs.Store
	Visible  boss.PageOpener
	DB       *store.DB
	Queue    *tasks.Queue
	Caller   interface {
		Call(context.Context, llmcall.Request) (llmcall.Result, error)
	}
	Boss      Boss
	Open      func(context.Context, string) (browser.Page, func(), error)
	Apps      apply.Applications
	Resumes   apply.Resumes
	Policy    apply.Policy
	Gate      apply.Gate
	Proposals proposals.Creator
	Outward   outward.Ledger
	Now       func() time.Time
	Log       *slog.Logger
}

type Service struct {
	deps Deps
	mu   sync.Mutex
}

const (
	CardGreet    = "outward.greet"
	CardDraft    = "outreach.draft"
	taskApproved = "outreach.approved_greet"
	taskImage    = "outreach.greeting_image"
	platform     = "boss"
)

func New(deps Deps) *Service {
	if deps.Now == nil {
		deps.Now = time.Now
	}
	s := &Service{deps: deps}
	if deps.Queue != nil {
		options := tasks.TaskOptions{Network: true}
		deps.Queue.RegisterWith(apply.GreetTask, s.runGreeting, options)
		deps.Queue.RegisterWith(apply.SendResumeTask, s.runResume, options)
		deps.Queue.RegisterWith(taskApproved, s.runApproved, options)
		deps.Queue.RegisterWith(taskImage, s.runImage, options)
		deps.Queue.ObserveCompletion(s.dispatchApproved)
		deps.Queue.ObserveCompletion(s.reconcileConfirmed)
	}
	return s
}

type Recipient struct {
	ApplicationID int64        `json:"application_id,omitempty"`
	JobID         int64        `json:"job_id"`
	TargetID      int64        `json:"target_id"`
	Thread        *boss.Thread `json:"thread,omitempty"`
}

type GreetItem struct {
	Recipient
	FromJob         bool     `json:"from_job,omitempty"`
	ClaimCodes      []string `json:"claim_codes,omitempty"`
	ResumeVersionID int64    `json:"resume_version_id,omitempty"`
	AttachImage     bool     `json:"attach_image,omitempty"`
}

type GreetParams struct {
	Items []GreetItem `json:"items"`
}

type ResumeParams struct {
	Recipient
	ResumeVersionID int64 `json:"resume_version_id"`
}

type Draft struct {
	ID string `json:"id"`
	GreetItem
	Score         *GreetingScore        `json:"score,omitempty"`
	Alternatives  []GreetingAlternative `json:"alternatives,omitempty"`
	Reason        string                `json:"reason,omitempty"`
	Text          string                `json:"text"`
	Findings      []apply.Finding       `json:"findings,omitempty"`
	Status        string                `json:"status"`
	ActionID      int64                 `json:"action_id,omitempty"`
	ImageActionID int64                 `json:"image_action_id,omitempty"`
	ImageState    string                `json:"image_state,omitempty"`
	UpdatedAt     int64                 `json:"updated_at"`
}

type savedDraft struct {
	Draft
	TaskID              int64    `json:"task_id"`
	Baseline            string   `json:"baseline,omitempty"`
	JobUpdatedAt        int64    `json:"job_updated_at"`
	ClaimSource         string   `json:"claim_source,omitempty"`
	CandidateClaimCodes []string `json:"candidate_claim_codes,omitempty"`
	// 岗位按钮本身可能触发平台默认消息，只有实际写入后才冻结自拟文本。
	CustomGreeting  bool   `json:"custom_greeting,omitempty"`
	GreetingFrozen  bool   `json:"greeting_frozen,omitempty"`
	ImageBaseline   string `json:"image_baseline,omitempty"`
	ImageAutomatic  bool   `json:"image_automatic,omitempty"`
	ImageResumeHash string `json:"image_resume_hash,omitempty"`
}

type SendResult struct {
	Status        string `json:"status"`
	ActionID      int64  `json:"action_id,omitempty"`
	ApplicationID int64  `json:"application_id,omitempty"`
}

type Result struct {
	TaskID      int64        `json:"task_id"`
	Drafts      []Draft      `json:"drafts,omitempty"`
	ProposalID  int64        `json:"proposal_id,omitempty"`
	DraftCardID int64        `json:"draft_card_id,omitempty"`
	HoldCardID  int64        `json:"hold_card_id,omitempty"`
	Quota       *apply.Quota `json:"quota,omitempty"`
	Resume      *SendResult  `json:"resume,omitempty"`
}

type taskResult struct {
	Result
	DraftIDs       []string `json:"draft_ids,omitempty"`
	ResumeBaseline string   `json:"resume_baseline,omitempty"`
	ResumeFileHash string   `json:"resume_file_hash,omitempty"`
}

var (
	ErrStale      = errors.New("聊天或岗位已更新，请使用新草稿")
	ErrQuota      = errors.New("今天的打招呼额度已用完")
	ErrManualOnly = errors.New("当前自动化级别需要你在浏览器操作")
)

func (s *Service) RequestGreet(ctx context.Context, in GreetParams) (tasks.Task, error) {
	return s.requestGreeting(ctx, in, "", false)
}

// RequestGreetDraft 供助手的草稿工具使用。输入中的会话不能授权任何页面操作。
func (s *Service) RequestGreetDraft(ctx context.Context, in GreetParams, idempotencyKey string) (tasks.Task, error) {
	return s.requestGreeting(ctx, in, idempotencyKey, true)
}

func (s *Service) requestGreeting(ctx context.Context, in GreetParams, idempotencyKey string, draftOnly bool) (tasks.Task, error) {
	in.Items = slices.Clone(in.Items)
	for i := range in.Items {
		in.Items[i].FromJob = !draftOnly && in.Items[i].Thread == nil
	}
	if draftOnly {
		for i := range in.Items {
			in.Items[i].Thread = nil
		}
		if idempotencyKey != "" {
			idempotencyKey = "outreach.draft_request:" + idempotencyKey
		}
	}
	if len(in.Items) == 0 {
		return tasks.Task{}, errors.New("请选择要打招呼的岗位")
	}
	seen := make(map[int64]bool, len(in.Items))
	for _, item := range in.Items {
		if err := validateRecipient(item.Recipient); err != nil {
			return tasks.Task{}, err
		}
		if seen[item.JobID] || item.AttachImage && item.ResumeVersionID <= 0 {
			return tasks.Task{}, errors.New("岗位重复或缺少定制简历版本")
		}
		if item.FromJob {
			row, _, err := s.selectedJob(ctx, item.JobID)
			if err != nil {
				return tasks.Task{}, err
			}
			if row.Platform != platform {
				return tasks.Task{}, errors.New("只能选择 BOSS 岗位")
			}
		}
		seen[item.JobID] = true
	}
	return s.enqueueRequest(ctx, apply.GreetTask, in, idempotencyKey)
}

// RequestResume 由用户点击发送简历时调用。通用队列参数不构成发送授权。
func (s *Service) RequestResume(ctx context.Context, in ResumeParams) (tasks.Task, error) {
	if err := validateRecipient(in.Recipient); err != nil {
		return tasks.Task{}, err
	}
	if in.Thread == nil || in.ResumeVersionID <= 0 {
		return tasks.Task{}, errors.New("请选择 BOSS 会话和定制简历版本")
	}
	return s.enqueueRequest(ctx, apply.SendResumeTask, in, "")
}

func validateRecipient(in Recipient) error {
	if in.JobID <= 0 || in.TargetID <= 0 || in.ApplicationID < 0 ||
		in.Thread != nil && (in.Thread.Key == "" || in.Thread.URL == "") {
		return errors.New("岗位、求职方向或会话参数无效")
	}
	return nil
}

func (s *Service) enqueueRequest(ctx context.Context, kind string, input any, idempotencyKey string) (tasks.Task, error) {
	var task tasks.Task
	err := s.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		var err error
		task, err = s.deps.Queue.EnqueueTx(ctx, tx, tasks.Spec{Kind: kind, Platform: platform, IdempotencyKey: idempotencyKey})
		if err != nil {
			return nil, err
		}
		q := sqlitegen.New(tx)
		_, err = q.GetSetting(ctx, requestKey(task.ID))
		if err == nil {
			return nil, nil
		}
		if !errors.Is(err, sql.ErrNoRows) {
			return nil, err
		}
		if err := saveJSON(ctx, q, requestKey(task.ID), input, s.deps.Now()); err != nil {
			return nil, err
		}
		if kind == apply.GreetTask {
			if err := saveJSON(ctx, q, resultKey(task.ID), taskResult{Result: Result{TaskID: task.ID}}, s.deps.Now()); err != nil {
				return nil, err
			}
		}
		return []store.Change{{Table: "tasks", ID: task.ID}, {Table: "settings"}}, nil
	})
	return task, err
}

func (s *Service) Result(ctx context.Context, taskID int64) (Result, error) {
	result := taskResult{}
	err := s.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error {
		q := sqlitegen.New(tx)
		if err := loadJSON(ctx, q, resultKey(taskID), &result); err != nil {
			return err
		}
		for _, id := range result.DraftIDs {
			var draft savedDraft
			if err := loadJSON(ctx, q, draftKey(id), &draft); err != nil {
				return err
			}
			draft.Status = currentActionStatus(ctx, q, draft.Status, draft.ActionID)
			draft.ImageState = currentActionStatus(ctx, q, draft.ImageState, draft.ImageActionID)
			result.Drafts = append(result.Drafts, draft.Draft)
		}
		if result.Resume != nil {
			result.Resume.Status = currentActionStatus(ctx, q, result.Resume.Status, result.Resume.ActionID)
		}
		return nil
	})
	return result.Result, err
}

func requestKey(id int64) string { return fmt.Sprintf("outreach.request:%d", id) }
func resultKey(id int64) string  { return fmt.Sprintf("outreach.result:%d", id) }
func draftKey(id string) string  { return "outreach.draft:" + id }

func saveJSON(ctx context.Context, q *sqlitegen.Queries, key string, v any, now time.Time) error {
	raw, err := json.Marshal(v)
	if err != nil {
		return err
	}
	_, err = q.PutSetting(ctx, sqlitegen.PutSettingParams{Key: key, Value: string(raw), UpdatedAt: now.UnixMilli()})
	return err
}

func loadJSON(ctx context.Context, q *sqlitegen.Queries, key string, dest any) error {
	raw, err := q.GetSetting(ctx, key)
	if err != nil {
		return err
	}
	return json.Unmarshal([]byte(raw), dest)
}

func (s *Service) save(ctx context.Context, key string, v any) error {
	return s.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		return []store.Change{{Table: "settings"}}, saveJSON(ctx, sqlitegen.New(tx), key, v, s.deps.Now())
	})
}

func (s *Service) load(ctx context.Context, key string, dest any) error {
	return s.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error {
		return loadJSON(ctx, sqlitegen.New(tx), key, dest)
	})
}

func (s *Service) saveDraft(ctx context.Context, d *savedDraft) error {
	d.UpdatedAt = s.deps.Now().UnixMilli()
	return s.save(ctx, draftKey(d.ID), d)
}

func (s *Service) job(ctx context.Context, in Recipient) (sqlitegen.OutreachJobRow, error) {
	if in.ApplicationID > 0 {
		app, err := s.deps.Apps.Get(ctx, in.ApplicationID)
		if err != nil {
			return sqlitegen.OutreachJobRow{}, err
		}
		if app.JobID != in.JobID || app.TargetID != in.TargetID || app.Channel != platform {
			return sqlitegen.OutreachJobRow{}, errors.New("投递记录和 BOSS 岗位不符")
		}
	}
	var job sqlitegen.OutreachJobRow
	err := s.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error {
		var err error
		job, err = sqlitegen.New(tx).OutreachJob(ctx, in.JobID)
		return err
	})
	return job, err
}

func (s *Service) validateVersion(ctx context.Context, in Recipient, version int64) error {
	return s.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error {
		ok, err := sqlitegen.New(tx).OutreachResumeMatches(ctx, sqlitegen.OutreachResumeMatchesParams{
			ID: version, JobID: sql.NullInt64{Int64: in.JobID, Valid: true}, TargetID: in.TargetID,
		})
		if err == nil && !ok {
			err = errors.New("这份定制简历不属于所选岗位和求职方向")
		}
		return err
	})
}

func (s *Service) chat(ctx context.Context, p browser.Page, t *boss.Thread, job sqlitegen.OutreachJobRow) (boss.Chat, error) {
	if t == nil || (t.JobKey != "" && t.JobKey != job.ExternalID) {
		return boss.Chat{}, boss.ErrWrongThread
	}
	c, err := s.deps.Boss.Read(ctx, p, t.Key)
	if err == nil && (c.ThreadKey != t.Key || (c.JobKey != "" && c.JobKey != job.ExternalID)) {
		err = boss.ErrWrongThread
	}
	return c, err
}

func (s *Service) open(ctx context.Context, thread *boss.Thread) (browser.Page, func(), error) {
	if s.deps.Open == nil || thread == nil {
		return nil, nil, errors.New("请先选择 BOSS 会话")
	}
	p, release, err := s.deps.Open(ctx, thread.URL)
	if err != nil {
		return nil, nil, err
	}
	if err := s.deps.Boss.SelectThread(ctx, p, thread.Key); err != nil {
		release()
		return nil, nil, err
	}
	return p, release, nil
}

// 平台验证卡可以暂停其余任务，已明确失败或结果不明的这条动作不自动重做。
func (s *Service) report(ctx context.Context, id int64, issue error) error {
	var blocked *browser.BlockedError
	var structure *browser.StructureError
	if s.deps.Queue != nil && (errors.As(issue, &blocked) || errors.As(issue, &structure)) {
		return s.deps.Queue.ReportPlatformIssue(context.WithoutCancel(ctx), id, issue)
	}
	return nil
}

func jobRef(id int64) string { return fmt.Sprintf("jobs/%d", id) }

func cleanText(t string) string { return strings.TrimSpace(t) }
