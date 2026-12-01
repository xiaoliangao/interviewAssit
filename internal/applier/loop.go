package applier

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"

	"cv/internal/apply"
	"cv/internal/browser"
	"cv/internal/browser/page"
	"cv/internal/core/llmcall"
	"cv/internal/jobs"
	"cv/internal/tasks"
)

var (
	errLogin  = errors.New("请在浏览器登录后继续")
	errWait   = errors.New("页面暂未稳定")
	errAction = errors.New("操作与当前页面或可用字段不符")
	errReview = errors.New("请先审阅叙事稿")
	errReady  = errors.New("表单已停在提交前")
	errCost   = errors.New("本份网申已达花费上限")
	errManual = errors.New("请在网页继续操作")
)

type flowState struct {
	uploaded        bool
	parsing         bool
	jobLocated      bool
	missing         int
	pageNumber      int
	added           map[string]int
	experiences     map[string]int
	replay          playbook
	replayAttempted bool
	replayIndex     int
	narrativeLabels map[string]bool
	fieldKeys       map[string]string
	fieldProb       map[string]float64
	stageKey        string
	pageStage       string
	editToken       string
	editIndices     map[string]int
	editFields      []fieldEdit
	editsSaved      bool
}

type run struct {
	*checkpoint
	slot      *runSlot
	app       apply.Application
	job       jobs.JobView
	tools     *page.Tools
	snapshots *page.Tools
	values    localValues
	level     apply.Level
	cap       int64
	task      tasks.Task
}

func (s *Service) Handle(ctx context.Context, task tasks.Task) error {
	var params apply.ApplyParams
	if json.Unmarshal([]byte(task.Params), &params) != nil || params.ApplicationID <= 0 {
		return errors.New("网申任务缺少投递编号")
	}
	slot := s.slot(params.ApplicationID)
	slot.mu.Lock()
	defer slot.mu.Unlock()
	r, err := s.load(ctx, params.ApplicationID)
	if err != nil {
		return err
	}
	if r.Automatic && r.Status == "submission_inflight" {
		return s.recoverAutomatic(ctx, &r, slot)
	}
	if r.Status == "complete" || r.Status == "submission_pending" || r.Status == "ready" ||
		r.Status == "waiting_user" && r.TaskID != task.ID {
		return nil
	}
	r.TaskID = task.ID
	if r.Trace == "" {
		r.Trace = task.TraceID
	}
	app, job, err := s.getJob(ctx, params.ApplicationID)
	if err != nil || app.Status == apply.StatusApplied {
		return err
	}
	setting, err := s.deps.Policy.Automation(ctx)
	if err != nil {
		return err
	}
	level := setting.Apply
	if app.ResumeVersionID == nil || *app.ResumeVersionID <= 0 {
		return s.pause(ctx, &r, "resume_missing", "请为这份网申选择定稿简历", true)
	}
	if r.ActionID == 0 {
		s.startMu.Lock()
		err = s.planStart(ctx, &r, params, app)
		s.startMu.Unlock()
		if err != nil || r.Status == "scheduled" {
			return err
		}
	}
	if s.deps.Tools == nil || s.deps.Open == nil || s.deps.Caller == nil {
		return errors.New("网申缺少浏览器或模型配置")
	}
	cap, err := s.costCap(ctx)
	if err != nil {
		return err
	}
	values, err := s.sources(ctx, app, job)
	if err != nil {
		return err
	}
	if r.ResumeID == 0 {
		r.ResumeID = *app.ResumeVersionID
	}
	if r.ResumeID != *app.ResumeVersionID {
		return s.pause(ctx, &r, "resume_changed", "这一份网申的简历版本已变，请核对原定稿简历", true)
	}
	tools := s.deps.Tools.WithSources(values, runPDF{s.deps.Resumes, r.ResumeID, &slot.resume})
	active := &run{
		checkpoint: &r, slot: slot, app: app, job: job, tools: tools,
		snapshots: tools.WithSources(values.forSnapshot(), nil), values: values, level: level, cap: cap, task: task,
	}
	if slot.page == nil {
		if slot.start == "" {
			slot.start, err = s.startURL(ctx, task, job, params.StartURL)
			if err != nil {
				return err
			}
			if slot.start == "" {
				return s.pause(ctx, &r, "entry_missing", "请从浏览器打开这家公司的岗位链接", true)
			}
		}
		if slot.fence == nil {
			slot.fence = newFence(slot.start, s.deps.TestMode)
		}
		p, closer, err := s.deps.Open(ctx, params.ApplicationID, slot.start, slot.fence.permit)
		if err != nil {
			return s.stop(ctx, active, err)
		}
		if p == nil || closer == nil {
			return errors.New("网申浏览器未返回可管理的页面")
		}
		if !slot.fence.permit(p.URL()) {
			closer()
			return s.stop(ctx, active, browser.ErrLeaveSite)
		}
		slot.close, slot.page = closer, fencedPage{Page: p, fence: slot.fence, tools: s.deps.Tools}
		slot.flow = flowState{
			jobLocated: params.StartURL != "" || job.URL != "",
			pageNumber: 1, added: make(map[string]int), narrativeLabels: make(map[string]bool),
		}
		if r.FieldsByID != nil && len(r.FieldsByID) > 0 {
			// 重新打开的表单需要重新填写和逐格读回。
			clear(r.FieldsByID)
			r.Fields = nil
			r.Page, r.TotalPages, r.Entries = 1, 0, nil
		}
		slot.flow.experiences, err = s.experienceCounts(ctx)
		if err != nil {
			slot.release()
			return err
		}
		r.PlaybookKey = browser.PlatformOf(p.URL())
		slot.flow.replay, err = s.loadPlaybook(ctx, r.PlaybookKey)
		if err != nil {
			slot.release()
			return err
		}
	}
	r.Status, r.Mode, r.Reason, r.Message, r.NextAt, r.NarrativeID = "running", "form", "", "", 0, 0
	if err := s.save(ctx, &r); err != nil {
		return err
	}
	return s.loop(ctx, active)
}

func (s *Service) planStart(ctx context.Context, r *checkpoint, params apply.ApplyParams, app apply.Application) error {
	if s.deps.Windows == nil {
		return errors.New("网申时段策略未配置")
	}
	now := s.deps.Now()
	quota, err := s.deps.Policy.Quota(ctx, "apply")
	if err != nil {
		return err
	}
	next, err := s.deps.Windows.NextApplyWindow(ctx)
	if err != nil {
		return err
	}
	if quota.Remaining <= 0 && !next.After(now) {
		next = time.Date(now.Year(), now.Month(), now.Day()+1, 0, 0, 0, 0, now.Location())
	}
	if next.After(now) {
		r.Status, r.Reason, r.Message, r.NextAt = "scheduled", "quota", "已排到下个网申时段", next.UnixMilli()
		key := fmt.Sprintf("applier.window:%d:%d", r.ApplicationID, r.NextAt)
		if err := s.queueAt(ctx, params, r, next, key); err != nil {
			return err
		}
		return s.save(ctx, r)
	}
	r.Status = "queued"
	return s.reserve(ctx, r, app)
}

// loop 每一步只取当前结构、选一项工具、执行，再按结构和读回判断进展。
func (s *Service) loop(ctx context.Context, r *run) error {
	p, flow := r.slot.page, &r.slot.flow
	var previous string
	lastIssue := ""
	for {
		if err := ctx.Err(); err != nil {
			return err
		}
		if r.slot.fence.pending() != "" || !r.slot.fence.permit(p.URL()) {
			return s.stop(ctx, r, browser.ErrLeaveSite)
		}
		if err := r.tools.Detect(ctx, p); err != nil {
			return s.stop(ctx, r, err)
		}
		snap, err := r.snapshot(ctx, p)
		if err != nil {
			return s.stop(ctx, r, err)
		}
		if err := checkState(snap, p.URL()); err != nil {
			return s.stop(ctx, r, err)
		}
		if r.Steps >= maxSteps {
			return s.pause(ctx, r.checkpoint, "step_limit", "已用完本份网申的 40 步，请继续手动填写", true)
		}
		if err := s.spend(ctx, r.checkpoint); err != nil || r.CostMicroCNY >= r.cap {
			if err != nil && !errors.Is(err, llmcall.ErrUnknownPrice) {
				return err
			}
			return s.stop(ctx, r, errCost)
		}
		visible := r.updateFields(snap)
		if err := s.learnedProgress(ctx, r, &previous, p.URL()+"\n"+stableSnapshot(snap)); err != nil {
			return err
		}
		if flow.missing >= 3 {
			return s.pause(ctx, r.checkpoint, "stalled", "连续三步没有进展，请继续手动填写", true)
		}
		if r.level == apply.LevelDraft && len(visible) == 0 {
			return s.pause(ctx, r.checkpoint, "draft_only", "草稿模式，请先在网页打开表单", true)
		}
		if finished := r.finalPage(snap); finished && r.fieldsResolved(visible) && !r.needsPreparation(snap) {
			return s.beforeSubmit(ctx, r)
		}
		tasks.SetProgress(ctx, fmt.Sprintf("网申第 %d 页，第 %d 步", r.Page, r.Steps+1))
		r.Steps++
		if err := s.save(ctx, r.checkpoint); err != nil {
			return err
		}
		selected, learned := s.preferred(ctx, r, snap, visible)
		if selected.Tool == "" {
			var probability *float64
			op, probability, decided := s.jevStep(ctx, r, snap, visible, lastIssue)
			if decided {
				r.recordDecision("step", r.values.mask(decisionAction(op)), "jev", probability)
			} else {
				op, err = s.choose(ctx, r, snap, visible, lastIssue)
				r.recordDecision("step", r.values.mask(decisionAction(op)), "llm", probability)
				if err != nil {
					return s.stop(ctx, r, err)
				}
				if f := visible[op.Element]; f != nil && op.Tool == "fill" && fieldValueKey(f) == "" && r.values.canFill(f.Label, op.Key) {
					var probability *float64
					if p, ok := r.slot.flow.fieldProb[f.id]; ok {
						probability = &p
					}
					r.recordDecision("field", op.Key, "llm", probability)
				}
			}
			if err := s.save(ctx, r.checkpoint); err != nil {
				return err
			}
			selected = op
		}
		op := selected
		progress, err := s.execute(ctx, r, snap, visible, op)
		if errors.Is(err, errReady) || r.level == apply.LevelAutomat &&
			(errors.Is(err, errManual) && r.finalPage(snap) || errors.Is(err, browser.ErrSubmitBlocked) && r.finalReady()) {
			return s.beforeSubmit(ctx, r)
		}
		if s.deps.Log != nil {
			outcome := "unchanged"
			if progress {
				outcome = "progress"
			}
			if err != nil {
				outcome = "rejected"
			}
			s.deps.Log.DebugContext(ctx, "网申步骤", "page", r.Page, "step", r.Steps, "tool", op.Tool,
				"result", outcome, "visible_fields", len(visible))
		}
		if learned && err == nil && op.Tool == "click" {
			flow.replayIndex++
		}
		if learned && err != nil && retryableAction(err) {
			s.rejectPlaybook(ctx, r)
		}
		if err != nil && !retryableAction(err) {
			return s.stop(ctx, r, err)
		}
		if err != nil {
			lastIssue = "上一步未成功，请按当前快照检查元素、页面阶段和允许的键。"
		} else {
			lastIssue = ""
		}
		flow.missing++
		if progress {
			flow.missing = 0
		}
	}
}

func (r *run) snapshot(ctx context.Context, p browser.Page) (page.Snapshot, error) {
	if r.snapshots != nil {
		return r.snapshots.Snapshot(ctx, p)
	}
	return r.tools.Snapshot(ctx, p)
}

func (s *Service) learnedProgress(ctx context.Context, r *run, previous *string, current string) error {
	if *previous != "" && *previous != current {
		r.slot.flow.missing = 0
	}
	*previous = current
	return s.save(ctx, r.checkpoint)
}

func retryableAction(err error) bool {
	for _, retry := range []error{errAction, errWait, page.ErrValueMissing, page.ErrValueRef, page.ErrUnavailable, page.ErrUnsupported, page.ErrUnmatched, page.ErrJobField, browser.ErrNotClicked} {
		if errors.Is(err, retry) {
			return true
		}
	}
	return false
}

func (s *Service) stop(ctx context.Context, r *run, err error) error {
	if errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) ||
		errors.Is(err, browser.ErrPaused) || errors.Is(err, browser.ErrOffline) {
		return err
	}
	if r.slot.fence != nil && r.slot.fence.pending() != "" {
		err = browser.ErrLeaveSite
	}
	var blocked *browser.BlockedError
	switch {
	case errors.Is(err, browser.ErrLeaveSite):
		r.Domain = siteDomain(r.slot.fence.pending())
		return s.pause(ctx, r.checkpoint, "leave_domain", "需要你确认前往另一域名："+r.Domain, false)
	case errors.As(err, &blocked):
		message := "请在网页处理" + browser.BlockedLabel(blocked.Kind)
		if blocked.Kind == "assessment" {
			message = blocked.Detail
		}
		if saveErr := s.pause(ctx, r.checkpoint, blocked.Kind, message, true); saveErr != nil {
			return saveErr
		}
		return blocked
	case errors.Is(err, errLogin):
		return s.pause(ctx, r.checkpoint, "login", "请在浏览器登录后继续", false)
	case errors.Is(err, errReady), errors.Is(err, browser.ErrSubmitBlocked) && r.finalReady():
		r.Status, r.Reason, r.Message = "ready", "before_submit", "请核对表单并在网页提交"
		if r.level == apply.LevelDraft {
			r.Mode = "copy"
		}
		if _, listenErr := r.tools.ObserveApplySubmission(ctx, r.slot.page, r.slot.flow.editToken); listenErr != nil && s.deps.Log != nil {
			s.deps.Log.Warn("暂时无法监听网申提交")
		}
		return s.save(ctx, r.checkpoint)
	case errors.Is(err, errManual), errors.Is(err, browser.ErrSubmitBlocked):
		return s.pause(ctx, r.checkpoint, "manual_action", "请在网页打开投递入口或继续填写", true)
	case errors.Is(err, errReview):
		return s.save(ctx, r.checkpoint)
	case errors.Is(err, errCost), errors.Is(err, llmcall.ErrBudgetExceeded), errors.Is(err, llmcall.ErrUnknownPrice):
		return s.pause(ctx, r.checkpoint, "cost_limit", "无法继续使用网申模型额度，请手动填写", true)
	case errors.Is(err, apply.ErrNotFinal):
		return s.pause(ctx, r.checkpoint, "resume_not_final", "简历尚未定稿，请处理后继续", true)
	case errors.Is(err, browser.ErrPageClosed):
		r.slot.release()
		return s.pause(ctx, r.checkpoint, "page_closed", "网页已关闭，请打开后继续", true)
	default:
		if s.deps.Log != nil {
			s.deps.Log.Warn("网申已切换到复制模式", "application_id", r.ApplicationID)
		}
		return s.pause(ctx, r.checkpoint, "page_or_model_error", "页面或模型暂不可用，请继续手动填写", true)
	}
}

func (s *Service) experienceCounts(ctx context.Context) (map[string]int, error) {
	counts := make(map[string]int)
	if s.deps.Experiences == nil {
		return counts, nil
	}
	entries, err := s.deps.Experiences.Experiences(ctx)
	if err != nil {
		return nil, err
	}
	for _, entry := range entries {
		counts[string(entry.Kind)]++
		counts["all"]++
	}
	return counts, nil
}

func experienceKind(name string) string {
	n := label(name)
	terms := []struct {
		kind  string
		names []string
	}{
		{"education", []string{"教育", "学校", "education"}},
		{"work", []string{"工作", "实习", "work", "employment", "internship"}},
		{"project", []string{"项目", "project"}},
		{"award", []string{"获奖", "奖项", "award"}},
	}
	for _, group := range terms {
		if slices.ContainsFunc(group.names, func(word string) bool { return strings.Contains(n, word) }) {
			return group.kind
		}
	}
	return "all"
}

func (s *Service) Resume(ctx context.Context, applicationID int64) error {
	slot := s.slot(applicationID)
	slot.mu.Lock()
	defer slot.mu.Unlock()
	r, err := s.load(ctx, applicationID)
	if err != nil {
		return err
	}
	if r.Reason == "leave_domain" || r.NarrativeID != 0 && r.Reason == "narrative_review" {
		return errors.New("请先处理待确认内容")
	}
	return s.continueRun(ctx, &r, slot)
}

func (s *Service) continueRun(ctx context.Context, r *checkpoint, slot *runSlot) error {
	if r.Status != "waiting_user" {
		return errors.New("这份网申当前无需继续")
	}
	r.Status, r.Reason, r.Message, r.Domain, r.NarrativeID = "queued", "", "", "", 0
	slot.flow.missing = 0
	key := fmt.Sprintf("applier.resume:%d:%d:%d", r.ApplicationID, r.TaskID, r.Steps)
	// 保留原任务来源和花费追踪。新任务从同一浏览器页面继续。
	err := s.queueAt(ctx, apply.ApplyParams{ApplicationID: r.ApplicationID}, r, s.deps.Now(), key)
	if err != nil {
		return err
	}
	return s.save(ctx, r)
}

func (s *Service) ApproveDomain(ctx context.Context, applicationID int64, domain string) error {
	slot := s.slot(applicationID)
	slot.mu.Lock()
	defer slot.mu.Unlock()
	r, err := s.load(ctx, applicationID)
	if err != nil {
		return err
	}
	if r.Reason != "leave_domain" || r.Domain != domain || slot.fence == nil {
		return errors.New("没有匹配的待确认域名")
	}
	address, err := slot.fence.approve(domain)
	if err != nil {
		return err
	}
	if address != "" && slot.page == nil {
		slot.start = address
	} else if address != "" {
		if err := slot.page.Navigate(ctx, address); err != nil {
			r.Domain = siteDomain(slot.fence.pending())
			if r.Domain != "" {
				return s.pause(ctx, &r, "leave_domain", "需要你确认前往另一域名："+r.Domain, false)
			}
			return err
		}
	}
	return s.continueRun(ctx, &r, slot)
}
