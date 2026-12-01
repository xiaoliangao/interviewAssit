// Package applier 填写网申表单，并按自动化级别处理提交。

package applier

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/url"
	"sync"
	"time"

	"cv/internal/apply"
	"cv/internal/browser"
	"cv/internal/browser/collect"
	"cv/internal/browser/page"
	"cv/internal/core/llmcall"
	"cv/internal/core/proposals"
	"cv/internal/jev"
	"cv/internal/jobs"
	"cv/internal/memory"
	"cv/internal/outward"
	"cv/internal/profile"
	"cv/internal/store"
	"cv/internal/store/sqlitegen"
	"cv/internal/tasks"
	"cv/internal/web"
)

type Opener func(ctx context.Context, applicationID int64, url string, permit func(string) bool) (browser.Page, func(), error)

type Queue interface {
	RegisterWith(string, tasks.Handler, tasks.TaskOptions)
	Enqueue(context.Context, tasks.Spec) (tasks.Task, error)
}

type WindowPolicy interface {
	NextApplyWindow(context.Context) (time.Time, error)
}

type Presets interface {
	FillValues(targetID, companyID int64) page.ValueSource
}

type Model interface {
	Call(context.Context, llmcall.Request) (llmcall.Result, error)
}

type JobSource interface {
	Get(context.Context, int64) (jobs.JobView, error)
}

type ExperienceSource interface {
	Experiences(context.Context) ([]profile.Experience, error)
}

type SiteSource interface {
	Sites(context.Context) ([]collect.Site, error)
}

type SearchSource interface {
	Search(context.Context, string, web.SearchOptions) (web.Results, error)
}

type Outward interface {
	Reserve(context.Context, outward.Intent) (outward.Action, error)
}

type DecisionModel interface {
	Configured(context.Context) bool
	Decide(context.Context, jev.Request) (jev.Answers, error)
}

type memorySource interface {
	Snapshot(context.Context, int64) ([]int64, error)
	Render(context.Context, []int64) (string, error)
}

var _ memorySource = (*memory.Service)(nil)

type Deps struct {
	DB          *store.DB
	Queue       Queue
	Caller      Model
	Jev         DecisionModel
	Memory      memorySource
	Tools       *page.Tools
	Open        Opener
	Apps        apply.Applications
	Resumes     apply.Resumes
	Policy      apply.Policy
	Windows     WindowPolicy
	Rules       apply.Rules
	Presets     Presets
	Gate        apply.Gate
	Values      page.ValueSource
	Jobs        JobSource
	Experiences ExperienceSource
	Sites       SiteSource
	Search      SearchSource
	Proposals   proposals.Creator
	Outward     Outward
	Now         func() time.Time
	Log         *slog.Logger
	TestMode    bool
}

const (
	CardAttention  = "apply.attention"
	CardNarrative  = "apply.narrative"
	CardSubmission = "apply.submission"
	CostCapSetting = "applier.cost_cap"
	maxSteps       = 40
	defaultCostCap = 500_000
)

type Field struct {
	id          string
	Page        int              `json:"page"`
	Label       string           `json:"label"`
	Role        string           `json:"role"`
	Key         string           `json:"key,omitempty"`
	NarrativeID int64            `json:"narrative_id,omitempty"`
	State       apply.FieldState `json:"state"`
	ReadBack    page.Match       `json:"read_back,omitempty"`
	Required    bool             `json:"required,omitempty"`
}

type Progress struct {
	ApplicationID int64         `json:"application_id"`
	Status        string        `json:"status"`
	Mode          string        `json:"mode"`
	Reason        string        `json:"reason,omitempty"`
	Message       string        `json:"message,omitempty"`
	Domain        string        `json:"domain,omitempty"`
	Page          int           `json:"page"`
	TotalPages    int           `json:"total_pages,omitempty"`
	Steps         int           `json:"steps"`
	MaxSteps      int           `json:"max_steps"`
	CostMicroCNY  int64         `json:"cost_micro_cny"`
	NextAt        int64         `json:"next_at,omitempty"`
	ProposalID    int64         `json:"proposal_id,omitempty"`
	NarrativeID   int64         `json:"narrative_id,omitempty"`
	Fields        []Field       `json:"fields"`
	Decisions     DecisionStats `json:"decisions"`
	SubmitGate    *GateResult   `json:"submit_gate,omitempty"`
}

type checkpoint struct {
	Progress
	Entries      []routeStep       `json:"entries,omitempty"`
	FieldsByID   map[string]*Field `json:"fields_by_id,omitempty"`
	Trace        string            `json:"trace,omitempty"`
	TaskID       int64             `json:"task_id,omitempty"`
	ResumeID     int64             `json:"resume_id,omitempty"`
	ActionID     int64             `json:"action_id,omitempty"`
	SnapshotBase *int64            `json:"snapshot_base,omitempty"`
	Confirmed    bool              `json:"confirmed,omitempty"`
	SuccessPage  bool              `json:"success_page,omitempty"`
	ReceiptTried bool              `json:"receipt_tried,omitempty"`
	Receipt      string            `json:"receipt,omitempty"`
	Automatic    bool              `json:"automatic,omitempty"`
	PlaybookKey  string            `json:"playbook_key,omitempty"`
}

type runSlot struct {
	mu     sync.Mutex
	page   browser.Page
	close  func()
	fence  *domainFence
	start  string
	flow   flowState
	resume apply.ResumeFile
}

type Service struct {
	deps    Deps
	mu      sync.Mutex
	startMu sync.Mutex
	slots   map[int64]*runSlot
}

func New(deps Deps) *Service {
	if deps.Now == nil {
		deps.Now = time.Now
	}
	s := &Service{deps: deps, slots: make(map[int64]*runSlot)}
	if deps.Queue != nil {
		deps.Queue.RegisterWith(apply.ApplyTask, s.Handle, tasks.TaskOptions{Network: true})
		if queue, ok := deps.Queue.(interface {
			ObserveCompletion(func(context.Context) error)
		}); ok {
			queue.ObserveCompletion(s.Recover)
		}
	}
	return s
}

func (s *Service) JevConfigured(ctx context.Context) bool {
	return s.deps.Jev != nil && s.deps.Jev.Configured(ctx)
}

func (s *Service) slot(id int64) *runSlot {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.slots[id] == nil {
		s.slots[id] = &runSlot{}
	}
	return s.slots[id]
}

func (slot *runSlot) release() {
	if slot.close != nil {
		slot.close()
	}
	slot.close, slot.page, slot.fence = nil, nil, nil
	slot.flow = flowState{}
}

func progressKey(id int64) string { return fmt.Sprintf("applier.run.%d", id) }

func (s *Service) load(ctx context.Context, id int64) (checkpoint, error) {
	data, err := s.deps.DB.GetSetting(ctx, progressKey(id))
	r := checkpoint{Progress: Progress{
		ApplicationID: id, Page: 1, MaxSteps: maxSteps, Mode: "form", Status: "queued", Fields: []Field{},
	}}
	if err == nil {
		err = json.Unmarshal(data, &r)
	}
	if r.FieldsByID == nil {
		r.FieldsByID = make(map[string]*Field)
	}
	if errors.Is(err, sql.ErrNoRows) {
		err = nil
	}
	return r, err
}

func (s *Service) save(ctx context.Context, r *checkpoint) error {
	raw, err := json.Marshal(r)
	if err != nil {
		return err
	}
	return s.deps.DB.PutSetting(ctx, progressKey(r.ApplicationID), raw)
}

// Panel 返回填表面板需要的状态和值键。
func (s *Service) Panel(ctx context.Context, applicationID int64) (Progress, error) {
	r, err := s.load(ctx, applicationID)
	return r.Progress, err
}

func (s *Service) card(ctx context.Context, r *checkpoint, kind, title, summary string, payload any) error {
	if s.deps.Proposals == nil {
		return nil
	}
	data, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	source := proposals.FromTask
	if r.TaskID <= 0 {
		source = proposals.FromSystem
	}
	r.ProposalID, err = s.deps.Proposals.Create(ctx, proposals.Draft{
		Kind: kind, Title: title, Source: source, SourceID: r.TaskID,
		DedupeKey: fmt.Sprintf("%s:%d:%s:%d", kind, r.ApplicationID, r.Reason, r.NarrativeID),
		Items:     []proposals.DraftItem{{Summary: summary, Payload: data}},
	})
	return err
}

func (s *Service) pause(ctx context.Context, r *checkpoint, reason, message string, copyMode bool) error {
	r.Status, r.Reason, r.Message, r.ProposalID = "waiting_user", reason, message, 0
	r.Mode = "form"
	if copyMode {
		r.Mode = "copy"
	}
	if err := s.save(ctx, r); err != nil {
		return err
	}
	if err := s.card(ctx, r, CardAttention, "网申需要你处理", message, r.Progress); err != nil {
		return err
	}
	return s.save(ctx, r)
}

func (s *Service) costCap(ctx context.Context) (int64, error) {
	raw, err := s.deps.DB.GetSetting(ctx, CostCapSetting)
	if errors.Is(err, sql.ErrNoRows) {
		return defaultCostCap, nil
	}
	if err != nil {
		return 0, err
	}
	var cap int64
	if json.Unmarshal(raw, &cap) != nil || cap < 0 {
		return 0, errors.New("网申花费上限须为人民币百万分之一的非负整数")
	}
	return cap, nil
}

// spend 读这份网申到目前的人民币花费；有单价未知的模型调用就停。
// Jev 按美元记、不折算，人民币一栏本来就空，ApplierSpend 不把它算作单价未知（provider = 'typesafe'）。
func (s *Service) spend(ctx context.Context, r *checkpoint) error {
	if r.Trace == "" {
		return nil
	}
	return s.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error {
		bill, err := sqlitegen.New(tx).ApplierSpend(ctx, r.Trace)
		if err == nil {
			r.CostMicroCNY = max(r.CostMicroCNY, bill.Cost)
			if bill.Unpriced > 0 {
				return llmcall.ErrUnknownPrice
			}
		}
		return err
	})
}

func (s *Service) getJob(ctx context.Context, id int64) (apply.Application, jobs.JobView, error) {
	app, err := s.deps.Apps.Get(ctx, id)
	if err != nil {
		return app, jobs.JobView{}, err
	}
	job, err := s.deps.Jobs.Get(ctx, app.JobID)
	return app, job, err
}

func (s *Service) startURL(ctx context.Context, task tasks.Task, job jobs.JobView, chosen string) (string, error) {
	if chosen == "" {
		chosen = job.URL
	}
	if chosen != "" {
		return chosen, browser.ValidateURL(chosen, s.deps.TestMode)
	}
	if s.deps.Sites != nil {
		sites, err := s.deps.Sites.Sites(ctx)
		if err != nil {
			return "", err
		}
		for _, site := range sites {
			if sameLabel(site.Name, job.Company) && browser.ValidateURL(site.URL, s.deps.TestMode) == nil {
				return site.URL, nil
			}
		}
	}
	if s.deps.Search == nil || job.Company == "" {
		return "", nil
	}
	hits, err := s.deps.Search.Search(ctx, job.Company, web.SearchOptions{Limit: 6, TaskID: task.ID, TraceID: task.TraceID})
	if err != nil {
		return "", err
	}
	for _, hit := range hits.Items {
		if companySearchHit(hit.Title, hit.URL, job.Company) && browser.ValidateURL(hit.URL, s.deps.TestMode) == nil {
			return hit.URL, nil
		}
	}
	return "", nil
}

func companySearchHit(title, address, company string) bool {
	u, err := url.Parse(address)
	if err != nil || u.Hostname() == "" {
		return false
	}
	return officialTitle(title, company) && browser.PlatformOf(address) != "boss"
}

func (s *Service) queueAt(ctx context.Context, p apply.ApplyParams, r *checkpoint, at time.Time, key string) error {
	raw, err := json.Marshal(p)
	if err != nil {
		return err
	}
	platform := browser.PlatformOf(p.StartURL)
	_, err = s.deps.Queue.Enqueue(ctx, tasks.Spec{
		Kind: apply.ApplyTask, Platform: platform, TraceID: r.Trace, RunAt: at, Params: raw, IdempotencyKey: key,
	})
	return err
}
