package outreach

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"slices"

	"cv/internal/apply"
	"cv/internal/browser"
	"cv/internal/browser/boss"
	"cv/internal/outward"
	"cv/internal/store"
	"cv/internal/store/sqlitegen"
	"cv/internal/tasks"
)

func (s *Service) runResume(ctx context.Context, task tasks.Task) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	var in ResumeParams
	if err := s.load(ctx, requestKey(task.ID), &in); err != nil {
		return errors.New("发送简历须由用户触发")
	}
	job, err := s.job(ctx, in.Recipient)
	if err != nil {
		return err
	}
	if err := s.validateVersion(ctx, in.Recipient, in.ResumeVersionID); err != nil {
		return err
	}
	policy, err := s.deps.Policy.Automation(ctx)
	if err != nil {
		return err
	}
	result := taskResult{Result: Result{TaskID: task.ID, Resume: &SendResult{}}}
	if err := s.load(ctx, resultKey(task.ID), &result); err != nil && !errors.Is(err, sql.ErrNoRows) {
		return err
	}
	if result.Resume.ActionID != 0 {
		a, err := s.deps.Outward.Get(ctx, result.Resume.ActionID)
		if err != nil {
			return err
		}
		if a.State != outward.Intended {
			if a.State == outward.Confirmed && result.Resume.ApplicationID == 0 {
				return s.finishResume(ctx, in, &result)
			}
			return nil
		}
	}
	if policy.SendResume != apply.LevelAutomat {
		result.Resume.Status = "ready_to_fill"
		if policy.SendResume == apply.LevelDraft {
			result.Resume.Status = "manual"
		}
		return s.save(ctx, resultKey(task.ID), &result)
	}
	p, release, err := s.open(ctx, in.Thread)
	if err != nil {
		return err
	}
	defer release()
	before, err := s.chat(ctx, p, in.Thread, job)
	if err != nil {
		return err
	}
	if result.ResumeBaseline == "" {
		result.ResumeBaseline = chatDigest(before.Messages)
		if err := s.save(ctx, resultKey(task.ID), &result); err != nil {
			return err
		}
	}
	tasks.SetProgress(ctx, "准备并核对定制简历")
	pdf, err := s.finalPDF(ctx, in.ResumeVersionID)
	if err != nil {
		return err
	}
	before, err = s.chat(ctx, p, in.Thread, job)
	if err != nil {
		return err
	}
	if result.ResumeBaseline != chatDigest(before.Messages) {
		result.Resume.Status = "stale"
		return s.save(ctx, resultKey(task.ID), &result)
	}
	if result.Resume.ActionID == 0 {
		raw, _ := json.Marshal(struct {
			VersionID int64 `json:"resume_version_id"`
		}{in.ResumeVersionID})
		a, err := s.deps.Outward.Reserve(ctx, outward.Intent{
			Kind: outward.SendResume, TargetRef: jobRef(in.JobID), Payload: raw, TraceID: task.TraceID,
		})
		if errors.Is(err, outward.ErrDuplicate) {
			result.Resume.Status = "duplicate"
			return s.save(ctx, resultKey(task.ID), &result)
		}
		if err != nil {
			return err
		}
		result.Resume.ActionID, result.ResumeFileHash = a.ID, digest(pdf.PDF)
		if err := s.save(ctx, resultKey(task.ID), &result); err != nil {
			return err
		}
	}
	a, _, runErr := s.runOutward(ctx, task, result.Resume.ActionID, in.Recipient, job, p, before,
		boss.Content{Kind: boss.ChatResume, VersionID: in.ResumeVersionID, Bytes: pdf.PDF})
	result.Resume.Status = string(a.State)
	if err := s.save(context.WithoutCancel(ctx), resultKey(task.ID), &result); err != nil {
		return errors.Join(runErr, err)
	}
	if a.State == outward.Confirmed {
		return s.commitResume(ctx, in, pdf, &result)
	}
	if a.State == outward.Failed {
		return s.report(ctx, task.ID, runErr)
	}
	return runErr
}

func (s *Service) finalPDF(ctx context.Context, version int64) (apply.ResumeFile, error) {
	pdf, err := s.deps.Resumes.Final(ctx, version)
	if err == nil && (pdf.VersionID != version || len(pdf.PDF) == 0) {
		err = apply.ErrNotFinal
	}
	return pdf, err
}

func (s *Service) finishResume(ctx context.Context, in ResumeParams, result *taskResult) error {
	pdf, err := s.finalPDF(ctx, in.ResumeVersionID)
	if err != nil {
		return err
	}
	if result.ResumeFileHash != "" && digest(pdf.PDF) != result.ResumeFileHash {
		return ErrStale
	}
	return s.commitResume(ctx, in, pdf, result)
}

func (s *Service) commitResume(ctx context.Context, in ResumeParams, pdf apply.ResumeFile, result *taskResult) error {
	id, err := s.applied(ctx, in.Recipient, pdf)
	if err != nil {
		return err
	}
	result.Resume.Status, result.Resume.ApplicationID = "confirmed", id
	return s.save(ctx, resultKey(result.TaskID), result)
}

func (s *Service) resumeStageInfo(ctx context.Context, taskID int64) (ResumeParams, taskResult, error) {
	var in ResumeParams
	var result taskResult
	if err := s.load(ctx, requestKey(taskID), &in); err != nil {
		return in, result, err
	}
	err := s.load(ctx, resultKey(taskID), &result)
	if err == nil && (result.Resume == nil || in.Thread == nil || in.ResumeVersionID <= 0) {
		err = errors.New("缺少用户触发的发送简历请求")
	}
	return in, result, err
}

func (s *Service) StageResume(ctx context.Context, p browser.Page, taskID int64) (SendResult, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	in, result, err := s.resumeStageInfo(ctx, taskID)
	if err != nil {
		return SendResult{}, err
	}
	state := result.Resume
	policy, err := s.deps.Policy.Automation(ctx)
	if err != nil {
		return *state, err
	}
	if state.Status != "ready_to_fill" || (policy.SendResume != apply.LevelFill && policy.SendResume != apply.LevelQueue) {
		return *state, ErrManualOnly
	}
	job, err := s.job(ctx, in.Recipient)
	if err != nil {
		return *state, err
	}
	if err := s.validateVersion(ctx, in.Recipient, in.ResumeVersionID); err != nil {
		return *state, err
	}
	before, err := s.chat(ctx, p, in.Thread, job)
	if err != nil {
		return *state, errors.Join(err, s.report(ctx, taskID, err))
	}
	pdf, err := s.finalPDF(ctx, in.ResumeVersionID)
	if err != nil {
		return *state, err
	}
	if err := s.deps.Boss.Stage(ctx, p, before, boss.Content{Kind: boss.ChatResume, VersionID: in.ResumeVersionID, Bytes: pdf.PDF}); err != nil {
		return *state, errors.Join(err, s.report(ctx, taskID, err))
	}
	state.Status = "staged"
	result.ResumeBaseline = chatDigest(before.Messages)
	result.ResumeFileHash = digest(pdf.PDF)
	return *state, s.save(ctx, resultKey(taskID), &result)
}

func (s *Service) ConfirmResume(ctx context.Context, p browser.Page, taskID int64) (SendResult, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	in, result, err := s.resumeStageInfo(ctx, taskID)
	if err != nil {
		return SendResult{}, err
	}
	state := result.Resume
	if state.Status != "staged" {
		return *state, ErrManualOnly
	}
	job, err := s.job(ctx, in.Recipient)
	if err != nil {
		return *state, err
	}
	c, err := s.chat(ctx, p, in.Thread, job)
	if err != nil {
		return *state, errors.Join(err, s.report(ctx, taskID, err))
	}
	if !matchesDigest(result.ResumeBaseline, c.Messages, boss.Content{Kind: boss.ChatResume}) {
		return *state, outward.ErrUnknownOutcome
	}
	pdf, err := s.finalPDF(ctx, in.ResumeVersionID)
	if err != nil {
		return *state, err
	}
	if digest(pdf.PDF) != result.ResumeFileHash {
		return *state, ErrStale
	}
	if err := s.storeMessages(ctx, c, in.ApplicationID); err != nil {
		return *state, err
	}
	err = s.commitResume(ctx, in, pdf, &result)
	return *state, err
}

func (s *Service) afterGreeting(ctx context.Context, task tasks.Task, d *savedDraft, chat boss.Chat) error {
	d.ImageAutomatic = true
	d.ImageState = "queued"
	d.ImageBaseline = chatDigest(chat.Messages)
	if chat.ImageLocked {
		d.ImageState = "waiting_reply"
		return s.saveDraft(ctx, d)
	}
	return s.enqueueImage(ctx, d, task.TraceID)
}

func (s *Service) scheduleWaitingImages(ctx context.Context, c boss.Chat) error {
	if c.ImageLocked {
		return nil
	}
	var raw []string
	if err := s.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error {
		var err error
		raw, err = sqlitegen.New(tx).OutreachWaitingImages(ctx, c.ThreadKey)
		return err
	}); err != nil {
		return err
	}
	for _, encoded := range raw {
		var d savedDraft
		if err := json.Unmarshal([]byte(encoded), &d); err != nil {
			return err
		}
		if !hasReplyAfter(d.ImageBaseline, c.Messages) {
			continue
		}
		d.ImageState = "queued"
		d.ImageBaseline = chatDigest(c.Messages)
		if err := s.enqueueImage(ctx, &d, ""); err != nil {
			return err
		}
	}
	return nil
}

func hasReplyAfter(baseline string, rows []boss.Message) bool {
	i, found := matchingPrefix(baseline, rows)
	return found && slices.ContainsFunc(rows[i:], func(row boss.Message) bool { return row.Direction == "in" })
}

func (s *Service) enqueueImage(ctx context.Context, d *savedDraft, trace string) error {
	return s.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		task, err := s.deps.Queue.EnqueueTx(ctx, tx, tasks.Spec{
			Kind: taskImage, Platform: platform, TraceID: trace, IdempotencyKey: "outreach.image:" + d.ID + ":" + d.ImageBaseline,
		})
		if err != nil {
			return nil, err
		}
		q := sqlitegen.New(tx)
		if err := saveJSON(ctx, q, requestKey(task.ID), d.ID, s.deps.Now()); err != nil {
			return nil, err
		}
		d.UpdatedAt = s.deps.Now().UnixMilli()
		err = saveJSON(ctx, q, draftKey(d.ID), d, s.deps.Now())
		return []store.Change{{Table: "tasks", ID: task.ID}, {Table: "settings"}}, err
	})
}

func (s *Service) runImage(ctx context.Context, task tasks.Task) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	var id string
	if err := s.load(ctx, requestKey(task.ID), &id); err != nil {
		return err
	}
	var d savedDraft
	if err := s.load(ctx, draftKey(id), &d); err != nil {
		return err
	}
	if !d.GreetingFrozen || d.Status != "confirmed" || d.ImageState != "queued" {
		return nil
	}
	policy, err := s.deps.Policy.Automation(ctx)
	if err != nil {
		return err
	}
	if !d.ImageAutomatic || policy.Greet < apply.LevelQueue {
		d.ImageState = "ready_for_user"
		return s.saveDraft(ctx, &d)
	}
	job, err := s.job(ctx, d.Recipient)
	if err != nil {
		return err
	}
	p, release, err := s.open(ctx, d.Thread)
	if err != nil {
		return err
	}
	defer release()
	before, err := s.chat(ctx, p, d.Thread, job)
	if err != nil {
		return err
	}
	if before.ImageLocked {
		d.ImageState, d.ImageBaseline = "waiting_reply", chatDigest(before.Messages)
		return s.saveDraft(ctx, &d)
	}
	image, err := s.firstPage(ctx, d)
	if err != nil {
		return err
	}
	if d.ImageActionID != 0 {
		a, err := s.deps.Outward.Get(ctx, d.ImageActionID)
		if err != nil {
			return err
		}
		switch a.State {
		case outward.Confirmed:
			return s.freezeImage(ctx, &d, image)
		case outward.Intended:
		default:
			d.ImageState = string(a.State)
			return s.saveDraft(ctx, &d)
		}
	} else {
		payload, _ := json.Marshal(struct {
			VersionID int64 `json:"resume_version_id"`
		}{d.ResumeVersionID})
		a, err := s.deps.Outward.Reserve(ctx, outward.Intent{
			Kind: outward.SendResume, TargetRef: fmt.Sprintf("greeting-images/%d", d.JobID), Payload: payload, TraceID: task.TraceID,
		})
		if errors.Is(err, outward.ErrDuplicate) {
			d.ImageState = "duplicate"
			return s.saveDraft(ctx, &d)
		}
		if err != nil {
			return err
		}
		d.ImageActionID, d.ImageResumeHash = a.ID, digest(image)
		if err := s.saveDraft(ctx, &d); err != nil {
			return err
		}
	}
	a, _, runErr := s.runOutward(ctx, task, d.ImageActionID, d.Recipient, job, p, before,
		boss.Content{Kind: boss.ChatImage, VersionID: d.ResumeVersionID, Bytes: image})
	if a.State == outward.Failed && errors.Is(runErr, boss.ErrImageLocked) {
		d.ImageState, d.ImageBaseline, d.ImageActionID = "waiting_reply", chatDigest(before.Messages), 0
		return s.saveDraft(ctx, &d)
	}
	if a.State == outward.Confirmed {
		return s.freezeImage(ctx, &d, image)
	}
	d.ImageState = string(a.State)
	if err := s.saveDraft(context.WithoutCancel(ctx), &d); err != nil {
		return errors.Join(runErr, err)
	}
	if a.State == outward.Failed {
		return s.report(ctx, task.ID, runErr)
	}
	return runErr
}

func (s *Service) firstPage(ctx context.Context, d savedDraft) ([]byte, error) {
	if err := s.validateVersion(ctx, d.Recipient, d.ResumeVersionID); err != nil {
		return nil, err
	}
	image, err := s.deps.Resumes.FirstPage(ctx, d.ResumeVersionID, true)
	if err == nil && len(image) == 0 {
		err = apply.ErrNotFinal
	}
	if err == nil && d.ImageResumeHash != "" && digest(image) != d.ImageResumeHash {
		err = ErrStale
	}
	return image, err
}

func (s *Service) freezeImage(ctx context.Context, d *savedDraft, image []byte) error {
	if err := s.deps.Apps.Freeze(ctx, apply.FreezeInput{
		ApplicationID: d.ApplicationID, Greeting: &apply.Greeting{Text: d.Text, Image: image},
	}); err != nil {
		return err
	}
	d.ImageState = "confirmed"
	return s.saveDraft(ctx, d)
}

func (s *Service) StageGreetingImage(ctx context.Context, p browser.Page, draftID string) (Draft, error) {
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
	if d.ImageState != "ready_for_user" || policy.Greet == apply.LevelDraft {
		return d.Draft, ErrManualOnly
	}
	job, err := s.job(ctx, d.Recipient)
	if err != nil {
		return d.Draft, err
	}
	before, err := s.chat(ctx, p, d.Thread, job)
	if err != nil {
		return d.Draft, errors.Join(err, s.report(ctx, d.TaskID, err))
	}
	if before.ImageLocked {
		d.ImageState, d.ImageBaseline = "waiting_reply", chatDigest(before.Messages)
		return d.Draft, errors.Join(boss.ErrImageLocked, s.saveDraft(ctx, &d))
	}
	image, err := s.firstPage(ctx, d)
	if err != nil {
		return d.Draft, err
	}
	if err := s.deps.Boss.Stage(ctx, p, before, boss.Content{Kind: boss.ChatImage, VersionID: d.ResumeVersionID, Bytes: image}); err != nil {
		return d.Draft, errors.Join(err, s.report(ctx, d.TaskID, err))
	}
	d.ImageState, d.ImageBaseline, d.ImageResumeHash = "staged", chatDigest(before.Messages), digest(image)
	return d.Draft, s.saveDraft(ctx, &d)
}

func (s *Service) ConfirmGreetingImage(ctx context.Context, p browser.Page, draftID string) (Draft, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	var d savedDraft
	if err := s.load(ctx, draftKey(draftID), &d); err != nil {
		return Draft{}, err
	}
	if d.ImageState != "staged" {
		return d.Draft, ErrManualOnly
	}
	job, err := s.job(ctx, d.Recipient)
	if err != nil {
		return d.Draft, err
	}
	c, err := s.chat(ctx, p, d.Thread, job)
	if err != nil {
		return d.Draft, errors.Join(err, s.report(ctx, d.TaskID, err))
	}
	if !matchesDigest(d.ImageBaseline, c.Messages, boss.Content{Kind: boss.ChatImage}) {
		return d.Draft, outward.ErrUnknownOutcome
	}
	image, err := s.firstPage(ctx, d)
	if err != nil {
		return d.Draft, err
	}
	if err := s.storeMessages(ctx, c, d.ApplicationID); err != nil {
		return d.Draft, err
	}
	err = s.freezeImage(ctx, &d, image)
	return d.Draft, err
}
