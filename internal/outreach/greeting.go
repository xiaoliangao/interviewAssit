package outreach

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"time"

	"cv/internal/apply"
	"cv/internal/browser"
	"cv/internal/browser/boss"
	"cv/internal/outward"
	"cv/internal/store/sqlitegen"
	"cv/internal/tasks"
)

func (s *Service) runGreeting(ctx context.Context, task tasks.Task) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	var in GreetParams
	if err := s.load(ctx, requestKey(task.ID), &in); err != nil {
		return errors.New("缺少本机打招呼请求")
	}
	policy, err := s.deps.Policy.Automation(ctx)
	if err != nil {
		return err
	}
	quota, err := s.deps.Policy.Quota(ctx, "greet")
	if err != nil {
		return err
	}
	tasks.SetProgress(ctx, "起草招呼语")
	result := taskResult{Result: Result{TaskID: task.ID}}
	if err := s.load(ctx, resultKey(task.ID), &result); err != nil && !errors.Is(err, sql.ErrNoRows) {
		return err
	}
	result.Quota = &quota
	var readBlock *browser.BlockedError
	for i, item := range in.Items {
		id := newDraftID(task.ID, i)
		var d savedDraft
		if readBlock == nil {
			var err error
			d, err = s.prepareDraft(ctx, task, i, item, policy.Greet)
			if err != nil {
				readBlock = greetingBlock(err)
				if readBlock == nil || !item.FromJob || d.Status != "skipped" {
					return err
				}
				if readBlock.Kind == "quota" {
					d.Status = "quota"
				}
				if err := s.saveDraft(ctx, &d); err != nil {
					return err
				}
			}
		} else {
			// 补读详情时 BOSS 已提示限额，其余岗位只记本地结果。
			_, reason, err := s.selectedJob(ctx, item.JobID)
			if err != nil {
				return err
			}
			d = savedDraft{Draft: Draft{ID: id, GreetItem: item, Status: "quota", Reason: "BOSS 已提示今日沟通额度受限"}, TaskID: task.ID}
			if reason != "" {
				d.Status, d.Reason = "skipped", reason
			}
			if err := s.saveDraft(ctx, &d); err != nil {
				return err
			}
		}
		if !slices.Contains(result.DraftIDs, id) {
			result.DraftIDs = append(result.DraftIDs, id)
		}
		if err := s.save(ctx, resultKey(task.ID), &result); err != nil {
			return err
		}
		if readBlock != nil && readBlock.Kind != "quota" {
			return readBlock
		}
	}
	if readBlock != nil {
		return s.holdOnQuota(ctx, &savedDraft{TaskID: task.ID}, readBlock)
	}

	var selected, copyOnly []savedDraft
	for i := range in.Items {
		var current savedDraft
		d := &current
		// 额度卡一次更新剩余整批，之后的条目以持久状态为准。
		if err := s.load(ctx, draftKey(newDraftID(task.ID, i)), d); err != nil {
			return err
		}
		if d.FromJob && policy.Greet != apply.LevelDraft && quota.Remaining == 0 && d.Status == "ready" {
			d.Status, d.Reason = "quota", ErrQuota.Error()
			if err := s.saveDraft(ctx, d); err != nil {
				return err
			}
		}
		if d.Status == "quota" {
			if err := s.holdOnQuota(ctx, d, nil); err != nil {
				return err
			}
			continue
		}
		if d.Status == "draft" || d.Status == "needs_edit" {
			copyOnly = append(copyOnly, *d)
		} else if d.Status == "queued" {
			selected = append(selected, *d)
		} else if d.Status == "ready" {
			switch policy.Greet {
			case apply.LevelDraft:
				d.Status = "draft"
				if err := s.saveDraft(ctx, d); err != nil {
					return err
				}
				copyOnly = append(copyOnly, *d)
			case apply.LevelQueue:
				d.Status = "queued"
				if err := s.saveDraft(ctx, d); err != nil {
					return err
				}
				selected = append(selected, *d)
			case apply.LevelAutomat, apply.LevelFill:
				if d.FromJob || policy.Greet == apply.LevelAutomat {
					tasks.SetProgress(ctx, "准备并核对招呼语")
					sendErr := s.sendGreeting(ctx, task, d, 0, policy.Greet == apply.LevelFill)
					if err := s.holdOnQuota(ctx, d, sendErr); err != nil {
						return err
					}
					continue
				}
				d.Status = "ready_to_fill"
				if err := s.saveDraft(ctx, d); err != nil {
					return err
				}
			}
		} else if d.Status == "confirmed" && !d.GreetingFrozen {
			if err := s.finishGreeting(ctx, d); err != nil {
				return err
			}
		}
	}
	var draftCardID int64
	if len(copyOnly) > 0 {
		draftCardID, err = s.createDraftCard(ctx, task.ID, copyOnly)
		if err != nil {
			return err
		}
	}
	if err := s.load(ctx, resultKey(task.ID), &result); err != nil {
		return err
	}
	result.DraftCardID = draftCardID
	if len(selected) != 0 && result.ProposalID == 0 {
		id, err := s.createGreetingCard(ctx, task.ID, selected, quota)
		if err != nil {
			return err
		}
		result.ProposalID = id
	}
	return s.save(ctx, resultKey(task.ID), &result)
}

func (s *Service) prepareDraft(ctx context.Context, task tasks.Task, index int, item GreetItem, level apply.Level) (savedDraft, error) {
	id := newDraftID(task.ID, index)
	var d savedDraft
	if err := s.load(ctx, draftKey(id), &d); !errors.Is(err, sql.ErrNoRows) {
		return d, err
	}
	d = savedDraft{Draft: Draft{ID: id, GreetItem: item}, TaskID: task.ID}
	if item.FromJob {
		if err := s.prepareJob(ctx, &d, level); err != nil {
			return d, err
		}
		if d.Status != "" {
			return d, s.saveDraft(ctx, &d)
		}
	}
	job, err := s.job(ctx, item.Recipient)
	if err != nil {
		return d, err
	}
	if item.FromJob && cleanText(job.JdText.String) == "" {
		d.Status, d.Reason = "skipped", "岗位库中仍缺少完整职位描述"
		return d, s.saveDraft(ctx, &d)
	}
	d.JobUpdatedAt = job.UpdatedAt
	if item.AttachImage {
		if err := s.validateVersion(ctx, item.Recipient, item.ResumeVersionID); err != nil {
			return d, err
		}
	}
	if item.Thread != nil && level != apply.LevelDraft {
		chat, err := s.readByAddress(ctx, item.Recipient, job)
		if err != nil {
			return d, err
		}
		d.Baseline = chatDigest(chat.Messages)
	}
	if err := s.generate(ctx, task, &d, job.JdText.String); err != nil {
		return d, err
	}
	if len(d.Findings) == 0 && (d.Baseline != "" || item.FromJob) {
		d.Status = "ready"
	}
	return d, s.saveDraft(ctx, &d)
}

func (s *Service) readByAddress(ctx context.Context, in Recipient, job sqlitegen.OutreachJobRow) (boss.Chat, error) {
	p, closePage, err := s.open(ctx, in.Thread)
	if err != nil {
		return boss.Chat{}, err
	}
	defer closePage()
	chat, err := s.chat(ctx, p, in.Thread, job)
	if err == nil {
		err = s.storeMessages(ctx, chat, in.ApplicationID)
	}
	return chat, err
}

func (s *Service) remaining(ctx context.Context, approved bool) (int, error) {
	quota, err := s.deps.Policy.Quota(ctx, "greet")
	if err != nil {
		return 0, err
	}
	// 同一张卡会预登记多条意图。执行时只计算已认领或直接登记的动作。
	now := s.deps.Now()
	today := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, now.Location())
	var used int64
	err = s.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error {
		var err error
		used, err = sqlitegen.New(tx).OutreachGreetUsed(ctx, sqlitegen.OutreachGreetUsedParams{
			StartMs: today.UnixMilli(), EndMs: today.AddDate(0, 0, 1).UnixMilli(),
		})
		return err
	})
	available := quota.Limit - int(used)
	if !approved {
		available = min(available, quota.Remaining)
	}
	return max(0, available), err
}

func (s *Service) sendGreeting(ctx context.Context, task tasks.Task, d *savedDraft, approvedID int64, manual bool) error {
	if d.ActionID != 0 {
		action, err := s.deps.Outward.Get(ctx, d.ActionID)
		if err != nil {
			return err
		}
		if action.State == outward.Confirmed {
			d.Status = string(action.State)
			return s.finishGreeting(ctx, d)
		}
		if action.State != outward.Intended {
			return nil
		}
		approvedID = d.ActionID
	}
	approved := d.ActionID == 0 && approvedID != 0
	reject := func(state string, cause error) error {
		d.Status = state
		d.Reason = cause.Error()
		if approvedID != 0 {
			a, err := s.deps.Outward.Run(ctx, approvedID, task, func(context.Context, outward.Action) error {
				return browser.ErrNotClicked
			}, unreachableVerify)
			if a.State != outward.Failed && !errors.Is(err, outward.ErrNotRunnable) {
				return err
			}
			d.ActionID = approvedID
		}
		return errors.Join(s.saveDraft(ctx, d), s.report(ctx, task.ID, cause))
	}
	if d.FromJob {
		if err := s.paceGreeting(ctx); err != nil {
			return err
		}
		policy, err := s.deps.Policy.Automation(ctx)
		if err != nil {
			return err
		}
		if manual && policy.Greet != apply.LevelFill || !manual && (policy.Greet < apply.LevelQueue || approvedID == 0 && policy.Greet != apply.LevelAutomat) {
			return reject("stopped", ErrManualOnly)
		}
	}
	remaining, err := s.remaining(ctx, approved)
	if err != nil {
		return err
	}
	if remaining <= 0 {
		return reject("quota", ErrQuota)
	}
	job, err := s.job(ctx, d.Recipient)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return reject("stale", ErrStale)
		}
		return err
	}
	if d.JobUpdatedAt != job.UpdatedAt {
		if err := reject("stale", ErrStale); err != nil {
			return err
		}
		return s.refresh(ctx, task, d, job, d.Baseline)
	}
	claims, err := s.claims(ctx, d, nil)
	if err != nil {
		return err
	}
	d.Findings = s.checkText(ctx, d.ID, d.Text, job.JdText.String, claims, d.ClaimCodes)
	if len(d.Findings) != 0 {
		if err := reject("needs_edit", errGreetingFindings); err != nil {
			return err
		}
		_, err := s.createDraftCard(ctx, task.ID, []savedDraft{*d})
		return err
	}
	if d.FromJob {
		row, reason, err := s.selectedJob(ctx, d.JobID)
		if err != nil {
			return err
		}
		if reason != "" {
			return reject("skipped", errors.New(reason))
		}
		return s.greetFromJob(ctx, task, d, job, row.Url.String, approvedID, manual)
	}
	p, release, err := s.open(ctx, d.Thread)
	if err != nil {
		return reject("stopped", err)
	}
	defer release()
	before, err := s.chat(ctx, p, d.Thread, job)
	if err != nil {
		return reject("stopped", err)
	}
	if err := s.storeMessages(ctx, before, d.ApplicationID); err != nil {
		return err
	}
	if chatDigest(before.Messages) != d.Baseline {
		if err := reject("stale", ErrStale); err != nil {
			return err
		}
		return s.refresh(ctx, task, d, job, chatDigest(before.Messages))
	}

	actionID := approvedID
	content := boss.Content{Kind: boss.ChatText, Text: d.Text, Greeting: true}
	if actionID == 0 {
		raw, _ := json.Marshal(apply.Greeting{Text: d.Text})
		action, err := s.deps.Outward.Reserve(ctx, outward.Intent{
			Kind: outward.Greet, TargetRef: jobRef(d.JobID), Payload: raw, TraceID: task.TraceID,
		})
		if errors.Is(err, outward.ErrDuplicate) {
			return reject("duplicate", err)
		}
		if err != nil {
			return err
		}
		actionID = action.ID
	}
	d.ActionID = actionID
	if err := s.saveDraft(ctx, d); err != nil {
		return err
	}
	a, after, runErr := s.runOutward(ctx, task, actionID, d.Recipient, job, p, before, content)
	d.Status = string(a.State)
	if err := s.saveDraft(context.WithoutCancel(ctx), d); err != nil {
		return errors.Join(runErr, err)
	}
	if errors.Is(runErr, boss.ErrChatChanged) && a.State == outward.Failed {
		latest, err := s.chat(ctx, p, d.Thread, job)
		if err != nil {
			return err
		}
		return s.refresh(ctx, task, d, job, chatDigest(latest.Messages))
	}
	if a.State == outward.Confirmed {
		if err := s.finishGreeting(ctx, d); err != nil {
			return err
		}
		if d.AttachImage && d.ImageState == "" {
			return s.afterGreeting(ctx, task, d, after)
		}
	}
	if a.State == outward.Failed {
		return s.report(ctx, task.ID, runErr)
	}
	return runErr
}

func (s *Service) refresh(ctx context.Context, task tasks.Task, old *savedDraft, job sqlitegen.OutreachJobRow, baseline string) error {
	next := savedDraft{
		Draft:  Draft{ID: fmt.Sprintf("%s.r%d", old.ID, task.ID), GreetItem: old.GreetItem},
		TaskID: old.TaskID, Baseline: baseline, JobUpdatedAt: job.UpdatedAt,
	}
	next.ClaimCodes = nil
	if old.ClaimSource == "requested" {
		next.ClaimCodes = old.CandidateClaimCodes
	}
	if err := s.generate(ctx, task, &next, job.JdText.String); err != nil {
		return err
	}
	if err := s.saveDraft(ctx, &next); err != nil {
		return err
	}
	var result taskResult
	if err := s.load(ctx, resultKey(old.TaskID), &result); err != nil {
		return err
	}
	if !slices.Contains(result.DraftIDs, next.ID) {
		result.DraftIDs = append(result.DraftIDs, next.ID)
	}
	if err := s.save(ctx, resultKey(old.TaskID), &result); err != nil {
		return err
	}
	if old.Status != "stale" {
		old.Status = "stale"
		if err := s.saveDraft(ctx, old); err != nil {
			return err
		}
	}
	_, err := s.createDraftCard(ctx, task.ID, []savedDraft{next})
	return err
}

func (s *Service) finishGreeting(ctx context.Context, d *savedDraft) error {
	app, err := s.deps.Apps.Ensure(ctx, d.JobID, d.TargetID, platform)
	if err != nil {
		return err
	}
	if app.Channel != platform {
		return errors.New("投递记录渠道和 BOSS 不符")
	}
	d.ApplicationID = app.ID
	text := d.Text
	basis := text
	if d.FromJob && !d.CustomGreeting {
		text = ""
		basis = "已核实岗位沟通，招呼语原文未知"
	}
	if app.Status == apply.StatusDraft {
		if err := s.deps.Apps.Transition(ctx, app.ID, apply.StatusGreeted, apply.BasisChat, basis); err != nil {
			return err
		}
	}
	if !d.GreetingFrozen {
		if err := s.deps.Apps.Freeze(ctx, apply.FreezeInput{
			ApplicationID: app.ID, Greeting: &apply.Greeting{Text: text},
		}); err != nil {
			return err
		}
		d.GreetingFrozen = true
	}
	if d.Thread != nil {
		if err := s.linkMessages(ctx, d.Thread.Key, app.ID); err != nil {
			return err
		}
	}
	return s.saveDraft(ctx, d)
}

func unreachableVerify(context.Context, outward.Action) (json.RawMessage, bool, error) {
	return nil, false, nil
}

func (s *Service) StageGreeting(ctx context.Context, p browser.Page, draftID string) (Draft, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	var d savedDraft
	if err := s.load(ctx, draftKey(draftID), &d); err != nil {
		return Draft{}, err
	}
	policy, err := s.deps.Policy.Automation(ctx)
	if err != nil {
		return d.Draft, err
	}
	if policy.Greet != apply.LevelFill || d.Thread == nil || d.Baseline == "" ||
		(d.Status != "ready_to_fill" && d.Status != "draft") {
		return d.Draft, ErrManualOnly
	}
	if left, err := s.remaining(ctx, false); err != nil || left <= 0 {
		return d.Draft, errors.Join(ErrQuota, err)
	}
	job, err := s.job(ctx, d.Recipient)
	if err != nil {
		return d.Draft, err
	}
	before, err := s.chat(ctx, p, d.Thread, job)
	if err != nil {
		return d.Draft, errors.Join(err, s.report(ctx, d.TaskID, err))
	}
	if job.UpdatedAt != d.JobUpdatedAt || chatDigest(before.Messages) != d.Baseline {
		task, err := s.greetingTask(ctx, d.TaskID)
		if err != nil {
			return d.Draft, err
		}
		return d.Draft, errors.Join(ErrStale, s.refresh(ctx, task, &d, job, chatDigest(before.Messages)))
	}
	claims, err := s.claims(ctx, &d, nil)
	if err != nil {
		return d.Draft, err
	}
	if len(s.checkText(ctx, d.ID, d.Text, job.JdText.String, claims, d.ClaimCodes)) > 0 {
		return d.Draft, errGreetingFindings
	}
	err = s.deps.Boss.Stage(ctx, p, before, boss.Content{Kind: boss.ChatText, Text: d.Text, Greeting: true})
	if errors.Is(err, boss.ErrChatChanged) {
		latest, readErr := s.chat(ctx, p, d.Thread, job)
		if readErr != nil {
			return d.Draft, errors.Join(err, readErr)
		}
		task, taskErr := s.greetingTask(ctx, d.TaskID)
		if taskErr != nil {
			return d.Draft, errors.Join(err, taskErr)
		}
		return d.Draft, errors.Join(ErrStale, s.refresh(ctx, task, &d, job, chatDigest(latest.Messages)))
	}
	if err != nil {
		return d.Draft, errors.Join(err, s.report(ctx, d.TaskID, err))
	}
	d.Status = "staged"
	return d.Draft, s.saveDraft(ctx, &d)
}

func (s *Service) greetingTask(ctx context.Context, id int64) (tasks.Task, error) {
	var task tasks.Task
	err := s.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error {
		var err error
		task, err = sqlitegen.New(tx).TaskByID(ctx, id)
		return err
	})
	return task, err
}
