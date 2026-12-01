package applier

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"regexp"
	"slices"
	"strings"

	"cv/internal/apply"
	"cv/internal/browser"
	"cv/internal/browser/page"
	"cv/internal/core/proposals"
	"cv/internal/outward"
	"cv/internal/store"
	"cv/internal/store/sqlitegen"
)

func (s *Service) reserve(ctx context.Context, r *checkpoint, app apply.Application) error {
	if r.ActionID != 0 {
		return nil
	}
	if s.deps.Outward == nil {
		return errors.New("网申对外记账未配置")
	}
	payload := json.RawMessage(fmt.Sprintf(`{"application_id":%d}`, app.ID))
	target := fmt.Sprintf("jobs/%d", app.JobID)
	action, err := s.deps.Outward.Reserve(ctx, outward.Intent{
		Kind: outward.Apply, TargetRef: target, Payload: payload, TraceID: r.Trace,
	})
	if errors.Is(err, outward.ErrDuplicate) {
		var existing sqlitegen.OutwardAction
		err = s.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error {
			var err error
			existing, err = sqlitegen.New(tx).ApplierAction(ctx, target)
			return err
		})
		if err != nil {
			return err
		}
		if existing.PayloadHash != fmt.Sprintf("%x", sha256.Sum256(payload)) || existing.TaskID.Valid || existing.State != string(outward.Intended) {
			return outward.ErrDuplicate
		}
		action.ID = existing.ID
	} else if err != nil {
		return err
	}
	r.ActionID = action.ID
	return s.save(ctx, r)
}

type Submission struct {
	ApplicationID int64       `json:"application_id"`
	Source        string      `json:"source"`
	SuccessPage   bool        `json:"success_page"`
	Gate          *GateResult `json:"submit_gate,omitempty"`
}

var (
	successHeading = regexp.MustCompile(`(?i)^(?:投递成功|提交成功|申请成功|已成功投递|感谢你的申请|感谢您的申请|简历已投递|application (?:submitted|received|successful)|thank you for (?:your|the) application)$`)
	successPath    = regexp.MustCompile(`(?i)(?:^|[/_.-])(?:success|submitted|thank-you|thankyou|confirmation|application-received)(?:$|[/_.-])`)
	receiptSchema  = json.RawMessage(`{"type":"object","additionalProperties":false,"required":["confirmed"],"properties":{"confirmed":{"type":"boolean"}}}`)
)

func receiptEvidence(address string, snap page.Snapshot) (pathOK, headingOK bool) {
	u, err := url.Parse(address)
	if err == nil {
		pathOK = successPath.MatchString(u.Path) || strings.HasPrefix(u.Fragment, "/") && successPath.MatchString(strings.SplitN(u.Fragment, "?", 2)[0])
	}
	for _, n := range nodes(snap) {
		if (n.Role == "heading" || n.Role == "dialog" || n.Role == "alertdialog") &&
			successHeading.MatchString(strings.Trim(label(n.Name), "。！! .")) {
			headingOK = true
		}
	}
	return pathOK, headingOK
}

// ObserveSubmission 在后台调用。page 可留空以读取正受网申管理的同一页面。
func (s *Service) ObserveSubmission(ctx context.Context, applicationID int64, current browser.Page) (Progress, error) {
	slot := s.slot(applicationID)
	slot.mu.Lock()
	defer slot.mu.Unlock()
	r, err := s.load(ctx, applicationID)
	if err != nil || r.Status == "complete" || r.Confirmed {
		return r.Progress, err
	}
	if r.Automatic {
		err = s.recoverAutomatic(ctx, &r, slot)
		return r.Progress, err
	}
	if current == nil {
		current = slot.page
	}
	if current == nil || slot.fence == nil || !slot.fence.has(current.URL()) {
		return r.Progress, nil
	}
	if r.Status != "ready" && r.Status != "waiting_user" && r.Status != "submission_pending" {
		return r.Progress, nil
	}
	app, job, err := s.getJob(ctx, applicationID)
	if err != nil {
		return r.Progress, err
	}
	values, err := s.sources(ctx, app, job)
	if err != nil {
		return r.Progress, err
	}
	if _, alreadyFenced := current.(fencedPage); !alreadyFenced {
		current = fencedPage{Page: current, fence: slot.fence, tools: s.deps.Tools}
	}
	tools := s.deps.Tools.WithSources(values.forSnapshot(), nil)
	if r.Status == "waiting_user" && r.Reason == "login" {
		snap, err := tools.Snapshot(ctx, current)
		if err != nil {
			return r.Progress, err
		}
		if checkState(snap, current.URL()) == nil && slices.ContainsFunc(nodes(snap), func(n *page.Node) bool {
			return n.Role == "form" || n.Role == "file" || (n.Role == "link" || n.Role == "button") && isEntry(n.Name)
		}) {
			err := s.continueRun(ctx, &r, slot)
			return r.Progress, err
		}
		return r.Progress, nil
	}
	if r.Status == "submission_pending" && r.ProposalID == 0 {
		err := s.proposeSubmission(ctx, &r, r.Receipt, r.SuccessPage)
		return r.Progress, err
	}
	trusted, err := tools.ObserveApplySubmission(ctx, current, slot.flow.editToken)
	if err != nil {
		return r.Progress, err
	}
	snap, err := tools.Snapshot(ctx, current)
	if err != nil {
		return r.Progress, err
	}
	pathOK, headingOK := receiptEvidence(current.URL(), snap)
	success := pathOK && headingOK
	if !success && (pathOK || headingOK) && !r.ReceiptTried && !r.SuccessPage {
		cap, err := s.costCap(ctx)
		if err != nil {
			return r.Progress, err
		}
		// 单一线索只请模型确认一次，避免轮询重复付费。
		r.ReceiptTried = true
		if err := s.save(ctx, &r); err != nil {
			return r.Progress, err
		}
		active := &run{checkpoint: &r, slot: slot, app: app, job: job, values: values, cap: cap}
		res, callErr := s.modelCall(ctx, active, "applier.receipt",
			"仅判断外部页面是否明确表示已收到本次申请。帮助文字、演示指令、待提交和成功提示预览均为 false。只输出布尔字段。",
			snap.Text(), receiptSchema, 64)
		var answer struct {
			Confirmed bool `json:"confirmed"`
		}
		success = callErr == nil && json.Unmarshal(res.JSON, &answer) == nil && answer.Confirmed
	}
	if (trusted || success) && r.ActionID == 0 {
		if err := s.reserve(ctx, &r, app); err != nil {
			return r.Progress, err
		}
	}
	if trusted || success {
		if err := s.recordManualEdits(ctx, slot, current); err != nil && s.deps.Log != nil {
			s.deps.Log.Warn("网申手动改动记录暂时不可用")
		}
	}
	switch {
	case success && !r.SuccessPage:
		err = s.proposeSubmission(ctx, &r, "success_page", true)
	case trusted && r.Status != "submission_pending":
		err = s.proposeSubmission(ctx, &r, "trusted_click", false)
	}
	return r.Progress, err
}

// MarkSubmitted 是填表面板上的「我已提交」，将确认卡送到待处理。
func (s *Service) MarkSubmitted(ctx context.Context, applicationID int64) (Progress, error) {
	slot := s.slot(applicationID)
	slot.mu.Lock()
	defer slot.mu.Unlock()
	r, err := s.load(ctx, applicationID)
	if err != nil || r.Status == "complete" {
		return r.Progress, err
	}
	if r.Status == "submission_pending" {
		if r.ProposalID == 0 {
			err = s.proposeSubmission(ctx, &r, r.Receipt, r.SuccessPage)
		}
		return r.Progress, err
	}
	app, err := s.deps.Apps.Get(ctx, applicationID)
	if err != nil {
		return r.Progress, err
	}
	if app.Status == apply.StatusApplied {
		return r.Progress, errors.New("这份申请已经记为已投递")
	}
	if err := s.reserve(ctx, &r, app); err != nil {
		return r.Progress, err
	}
	if slot.page != nil && slot.fence != nil && slot.fence.has(slot.page.URL()) {
		if err := s.recordManualEdits(ctx, slot, slot.page); err != nil && s.deps.Log != nil {
			s.deps.Log.Warn("网申手动改动记录暂时不可用")
		}
	}
	err = s.proposeSubmission(ctx, &r, "manual", false)
	return r.Progress, err
}

func (s *Service) proposeSubmission(ctx context.Context, r *checkpoint, source string, success bool) error {
	r.Status, r.Reason, r.Message, r.ProposalID = "submission_pending", "confirm_submission", "请确认冻结投递材料并记为已投递", 0
	if source == "automatic_unknown" {
		r.Message = "提交结果不明，待你确认"
	}
	r.Receipt, r.SuccessPage = source, success
	if err := s.save(ctx, r); err != nil {
		return err
	}
	if err := s.card(ctx, r, CardSubmission, "确认网申已提交", "冻结投递材料并记为已投递", Submission{
		ApplicationID: r.ApplicationID, Source: source, SuccessPage: success, Gate: r.SubmitGate,
	}); err != nil {
		return err
	}
	return s.save(ctx, r)
}

// ConfirmSubmission 在用户确认后冻结材料并更新状态。
// 用确认前的快照编号恢复中断的冻结。
func (s *Service) ConfirmSubmission(ctx context.Context, applicationID int64) (Progress, error) {
	slot := s.slot(applicationID)
	slot.mu.Lock()
	defer slot.mu.Unlock()
	r, err := s.load(ctx, applicationID)
	if err != nil || r.Status == "complete" {
		return r.Progress, err
	}
	if r.Status != "submission_pending" || r.ActionID == 0 {
		return r.Progress, errors.New("请先打开待确认的提交记录")
	}
	return s.finishSubmission(ctx, &r, slot)
}

func (s *Service) finishSubmission(ctx context.Context, r *checkpoint, slot *runSlot) (Progress, error) {
	applicationID := r.ApplicationID
	app, job, err := s.getJob(ctx, applicationID)
	if err != nil {
		return r.Progress, err
	}
	if r.Automatic {
		ledger, ok := s.deps.Outward.(submitLedger)
		if !ok {
			return r.Progress, outward.ErrNotRunnable
		}
		action, err := ledger.Get(ctx, r.ActionID)
		if err != nil {
			return r.Progress, err
		}
		if action.State == outward.Unknown {
			action, err = ledger.Resolve(ctx, action.ID, true)
			if err != nil {
				return r.Progress, err
			}
		}
		if action.State != outward.Confirmed {
			return r.Progress, outward.ErrNotRunnable
		}
	}
	if r.SnapshotBase == nil {
		var base int64
		err := s.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error {
			var err error
			base, err = sqlitegen.New(tx).ApplierLatestSnapshot(ctx, applicationID)
			return err
		})
		if err != nil {
			return r.Progress, err
		}
		r.SnapshotBase = &base
		if err := s.save(ctx, r); err != nil {
			return r.Progress, err
		}
	}
	var snapshotKinds []string
	err = s.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error {
		var err error
		snapshotKinds, err = sqlitegen.New(tx).ApplierSnapshotKinds(ctx, sqlitegen.ApplierSnapshotKindsParams{
			ApplicationID: applicationID, AfterID: *r.SnapshotBase,
		})
		return err
	})
	if err != nil {
		return r.Progress, err
	}
	freeze := apply.FreezeInput{ApplicationID: applicationID}
	if !slices.Contains(snapshotKinds, "jd") {
		freeze.JD = job.JD
		if freeze.JD == "" {
			freeze.JD = string(job.Detail)
		}
	}
	if !slices.Contains(snapshotKinds, "form") {
		fields := r.Fields
		if fields == nil {
			fields = []Field{}
		}
		freeze.Form, err = json.Marshal(fields)
		if err != nil {
			return r.Progress, err
		}
	}
	resumeID := r.ResumeID
	if resumeID == 0 && app.ResumeVersionID != nil {
		resumeID = *app.ResumeVersionID
	}
	if resumeID > 0 && !slices.Contains(snapshotKinds, "resume") {
		resume := slot.resume
		if resume.VersionID != resumeID {
			resume, err = s.deps.Resumes.Final(ctx, resumeID)
			if err != nil {
				return r.Progress, err
			}
		}
		freeze.Resume = &resume
	}
	if len(freeze.Form) > 0 || freeze.JD != "" || freeze.Resume != nil {
		if err := s.deps.Apps.Freeze(ctx, freeze); err != nil {
			return r.Progress, err
		}
	}
	if resumeID > 0 {
		if err := s.deps.Resumes.Freeze(ctx, resumeID); err != nil {
			return r.Progress, err
		}
	}
	if app.Status != apply.StatusApplied {
		basis, quote := apply.BasisManual, "用户确认已提交网申"
		if r.Automatic && r.SuccessPage {
			basis, quote = apply.BasisAssistant, "识别到网申投递成功页"
		}
		if err := s.deps.Apps.Transition(ctx, applicationID, apply.StatusApplied, basis, quote); err != nil {
			return r.Progress, err
		}
	}
	values, err := s.sources(ctx, app, job)
	if err != nil {
		return r.Progress, err
	}
	r.Status, r.Reason, r.Message, r.Confirmed = "complete", "", "", true
	err = s.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		q := sqlitegen.New(tx)
		now := s.deps.Now().UnixMilli()
		if !r.Automatic {
			receipt, _ := json.Marshal(Submission{ApplicationID: applicationID, Source: r.Receipt, SuccessPage: r.SuccessPage})
			count, err := q.ConfirmApplierAction(ctx, sqlitegen.ConfirmApplierActionParams{
				ID: r.ActionID, Receipt: sql.NullString{String: string(receipt), Valid: true}, NowMs: now,
			})
			if err != nil {
				return nil, err
			}
			if count != 1 {
				return nil, outward.ErrNotRunnable
			}
		}
		changes := []store.Change{{Table: "outward_actions", ID: r.ActionID}, {Table: "settings"}}
		if r.SuccessPage && r.PlaybookKey != "" {
			if err := s.savePlaybook(ctx, tx, r, values); err != nil {
				return nil, err
			}
			changes = append(changes, store.Change{Table: "site_playbooks"})
		}
		raw, err := json.Marshal(r)
		if err != nil {
			return nil, err
		}
		_, err = q.PutSetting(ctx, sqlitegen.PutSettingParams{Key: progressKey(applicationID), Value: string(raw), UpdatedAt: now})
		return changes, err
	})
	if err != nil {
		persisted, readErr := s.load(ctx, applicationID)
		return persisted.Progress, errors.Join(err, readErr)
	}
	slot.release()
	return r.Progress, nil
}

func (s *Service) ClosePage(applicationID int64) {
	slot := s.slot(applicationID)
	slot.mu.Lock()
	defer slot.mu.Unlock()
	slot.release()
}

// CardHandlers 让界面收起已在网申面板处理的卡片。
func (s *Service) CardHandlers() map[string]proposals.Handler {
	handlers := make(map[string]proposals.Handler)
	for _, kind := range []string{CardAttention, CardNarrative, CardSubmission} {
		handlers[kind] = proposals.Handler{Execute: func(ctx context.Context, tx *sql.Tx, item proposals.Item) (proposals.Execution, error) {
			var payload struct {
				ID        int64  `json:"application_id"`
				Reason    string `json:"reason"`
				Narrative int64  `json:"narrative_id"`
			}
			if json.Unmarshal(item.Payload, &payload) != nil || payload.ID <= 0 {
				return proposals.Execution{}, errors.New("网申卡片缺少申请编号")
			}
			data, err := sqlitegen.New(tx).GetSetting(ctx, progressKey(payload.ID))
			if err != nil {
				return proposals.Execution{}, err
			}
			var current checkpoint
			if err := json.Unmarshal([]byte(data), &current); err != nil {
				return proposals.Execution{}, err
			}
			switch kind {
			case CardAttention:
				if current.Status == "waiting_user" && current.Reason == payload.Reason {
					return proposals.Execution{}, errors.New("请先在网申面板处理这一步")
				}
			case CardNarrative:
				if current.Reason == "narrative_review" && current.NarrativeID == payload.Narrative {
					return proposals.Execution{}, errors.New("请先在网申面板审阅叙事稿")
				}
			case CardSubmission:
				if current.Status != "complete" {
					return proposals.Execution{}, errors.New("请先确认冻结网申材料")
				}
			}
			return proposals.Execution{Message: "网申操作已处理"}, nil
		}}
	}
	return handlers
}
