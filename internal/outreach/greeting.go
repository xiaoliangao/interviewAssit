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
	result := taskResult{Result: Result{TaskID: task.ID, Quota: &quota}}
	if err := s.load(ctx, resultKey(task.ID), &result); err != nil && !errors.Is(err, sql.ErrNoRows) {
		return err
	}
	drafts := make([]savedDraft, 0, len(in.Items))
	for i, item := range in.Items {
		d, err := s.prepareDraft(ctx, task, i, item, policy.Greet)
		if err != nil {
			return err
		}
		if !slices.Contains(result.DraftIDs, d.ID) {
			result.DraftIDs = append(result.DraftIDs, d.ID)
		}
		if err := s.save(ctx, resultKey(task.ID), &result); err != nil {
			return err
		}
		drafts = append(drafts, d)
	}

	var selected, copyOnly []savedDraft
	for i := range drafts {
		d := &drafts[i]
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
			case apply.LevelAutomat:
				tasks.SetProgress(ctx, "发送并核对招呼语")
				if err := s.sendGreeting(ctx, task, d, 0); err != nil {
					return err
				}
			default:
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
	if len(copyOnly) > 0 {
		if _, err := s.createDraftCard(ctx, task.ID, copyOnly); err != nil {
			return err
		}
	}
	if err := s.load(ctx, resultKey(task.ID), &result); err != nil {
		return err
	}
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
	job, err := s.job(ctx, item.Recipient)
	if err != nil {
		return d, err
	}
	item.ClaimCodes, err = s.claimCodes(ctx, item)
	if err != nil {
		return d, err
	}
	d = savedDraft{Draft: Draft{ID: id, GreetItem: item}, TaskID: task.ID, JobUpdatedAt: job.UpdatedAt}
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
	if len(d.Findings) == 0 && d.Baseline != "" {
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

func (s *Service) sendGreeting(ctx context.Context, task tasks.Task, d *savedDraft, approvedID int64) error {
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
	claims, err := s.claims(ctx, d.TargetID, d.ClaimCodes)
	if err != nil {
		return err
	}
	d.Findings = s.checkText(ctx, d.ID, d.Text, job.JdText.String, claims)
	if len(d.Findings) != 0 {
		if err := reject("needs_edit", errGreetingFindings); err != nil {
			return err
		}
		_, err := s.createDraftCard(ctx, task.ID, []savedDraft{*d})
		return err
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
	content := boss.Content{Kind: boss.ChatText, Text: d.Text}
	if actionID == 0 {
		raw, _ := json.Marshal(greetingOutput{Text: d.Text})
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
	if app.Status == apply.StatusDraft {
		if err := s.deps.Apps.Transition(ctx, app.ID, apply.StatusGreeted, apply.BasisChat, d.Text); err != nil {
			return err
		}
	}
	if !d.GreetingFrozen {
		if err := s.deps.Apps.Freeze(ctx, apply.FreezeInput{
			ApplicationID: app.ID, Greeting: &apply.Greeting{Text: d.Text},
		}); err != nil {
			return err
		}
		d.GreetingFrozen = true
	}
	if err := s.linkMessages(ctx, d.Thread.Key, app.ID); err != nil {
		return err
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
	claims, err := s.claims(ctx, d.TargetID, d.ClaimCodes)
	if err != nil {
		return d.Draft, err
	}
	if len(s.checkText(ctx, d.ID, d.Text, job.JdText.String, claims)) > 0 {
		return d.Draft, errGreetingFindings
	}
	err = s.deps.Boss.Stage(ctx, p, before, boss.Content{Kind: boss.ChatText, Text: d.Text})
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
