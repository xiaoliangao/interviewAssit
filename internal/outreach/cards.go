package outreach

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"

	"cv/internal/apply"
	"cv/internal/browser"
	"cv/internal/core/proposals"
	"cv/internal/outward"
	"cv/internal/store"
	"cv/internal/store/sqlitegen"
	"cv/internal/tasks"
)

type CardItem struct {
	DraftID         string      `json:"draft_id"`
	TargetRef       string      `json:"target_ref"`
	Text            string      `json:"text"`
	AttachImage     bool        `json:"attach_image,omitempty"`
	ResumeVersionID int64       `json:"resume_version_id,omitempty"`
	Quota           apply.Quota `json:"quota"`
}

type approvedItem struct {
	ActionID int64
	Payload  CardItem
}

func cardItem(d savedDraft, quota apply.Quota) CardItem {
	return CardItem{DraftID: d.ID, TargetRef: jobRef(d.JobID), Text: d.Text,
		AttachImage: d.AttachImage, ResumeVersionID: d.ResumeVersionID, Quota: quota}
}

func (s *Service) CardHandlers() map[string]proposals.Handler {
	return map[string]proposals.Handler{
		CardGreet: {Check: s.checkCard},
		CardDraft: {Execute: func(context.Context, *sql.Tx, proposals.Item) (proposals.Execution, error) {
			return proposals.Execution{Message: "已保留招呼语草稿"}, nil
		}},
	}
}

func (s *Service) checkCard(ctx context.Context, tx *sql.Tx, item proposals.Item) error {
	var edited CardItem
	if err := json.Unmarshal(item.Payload, &edited); err != nil {
		return err
	}
	q := sqlitegen.New(tx)
	var d savedDraft
	if err := loadJSON(ctx, q, draftKey(edited.DraftID), &d); err != nil {
		return err
	}
	expect := cardItem(d, edited.Quota)
	expect.Text = edited.Text
	if edited != expect || item.Target != expect.TargetRef ||
		d.JobUpdatedAt != item.TargetUpdatedAt || d.Status != "queued" {
		return errors.New("只可修改原条目的招呼语")
	}
	job, err := q.OutreachJob(ctx, d.JobID)
	if err != nil {
		return err
	}
	claims, err := readClaims(ctx, q, d.TargetID, d.ClaimCodes)
	if err != nil {
		return err
	}
	if len(s.checkText(ctx, d.ID, cleanText(edited.Text), job.JdText.String, claims)) != 0 {
		return errGreetingFindings
	}
	return nil
}

func (s *Service) createGreetingCard(ctx context.Context, taskID int64, drafts []savedDraft, quota apply.Quota) (int64, error) {
	items := make([]proposals.DraftItem, 0, len(drafts))
	for _, d := range drafts {
		raw, _ := json.Marshal(cardItem(d, quota))
		job, err := s.job(ctx, d.Recipient)
		if err != nil {
			return 0, err
		}
		items = append(items, proposals.DraftItem{Summary: job.Company + " · " + job.Title, Payload: raw,
			Target: jobRef(d.JobID), TargetUpdatedAt: d.JobUpdatedAt})
	}
	return s.deps.Proposals.Create(ctx, proposals.Draft{
		Kind: CardGreet, Title: fmt.Sprintf("BOSS 打招呼，今日剩余 %d 条", quota.Remaining),
		Source: proposals.FromTask, SourceID: taskID, Items: items, DedupeKey: fmt.Sprintf("outreach.greet:%d", taskID),
	})
}

func (s *Service) createDraftCard(ctx context.Context, taskID int64, drafts []savedDraft) (int64, error) {
	items := make([]proposals.DraftItem, 0, len(drafts))
	for _, d := range drafts {
		raw, _ := json.Marshal(d.Draft)
		items = append(items, proposals.DraftItem{Summary: fmt.Sprintf("岗位 #%d · 招呼语草稿", d.JobID), Payload: raw})
	}
	return s.deps.Proposals.Create(ctx, proposals.Draft{
		Kind: CardDraft, Title: "BOSS 招呼语草稿", Source: proposals.FromTask,
		SourceID: taskID, Items: items, DedupeKey: fmt.Sprintf("outreach.copy:%s", drafts[0].ID),
	})
}

func (s *Service) dispatchApproved(ctx context.Context) error {
	var waiting []sqlitegen.OutreachApprovedGreetingsRow
	if err := s.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error {
		var err error
		waiting, err = sqlitegen.New(tx).OutreachApprovedGreetings(ctx)
		return err
	}); err != nil {
		return err
	}
	for _, row := range waiting {
		in, valid := approvedPayload(row)
		if !valid {
			// 兼容其他来源的卡片，只有本服务的草稿有可复核的发送基线。
			continue
		}
		if err := s.enqueueApproved(ctx, row, in); err != nil {
			return err
		}
	}
	return nil
}

func approvedPayload(row sqlitegen.OutreachApprovedGreetingsRow) (approvedItem, bool) {
	var saved struct {
		Items []proposals.Item `json:"items"`
	}
	if json.Unmarshal([]byte(row.Items), &saved) != nil {
		return approvedItem{}, false
	}
	for _, item := range saved.Items {
		if !item.Checked || item.Result == nil || item.Result.OutwardActionID != row.ID {
			continue
		}
		var payload CardItem
		if json.Unmarshal(item.Payload, &payload) == nil && payload.DraftID != "" &&
			payload.TargetRef == row.TargetRef && item.Target == row.TargetRef &&
			fmt.Sprintf("%x", sha256.Sum256(item.Payload)) == row.PayloadHash {
			return approvedItem{row.ID, payload}, true
		}
	}
	return approvedItem{}, false
}

func (s *Service) enqueueApproved(ctx context.Context, row sqlitegen.OutreachApprovedGreetingsRow, in approvedItem) error {
	return s.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		task, err := s.deps.Queue.EnqueueTx(ctx, tx, tasks.Spec{
			Kind: taskApproved, Platform: platform, TraceID: row.TraceID, IdempotencyKey: fmt.Sprintf("outreach.approved:%d", row.ID),
		})
		if err != nil {
			return nil, err
		}
		if err := saveJSON(ctx, sqlitegen.New(tx), requestKey(task.ID), in, s.deps.Now()); err != nil {
			return nil, err
		}
		return []store.Change{{Table: "tasks", ID: task.ID}, {Table: "settings"}}, nil
	})
}

func (s *Service) runApproved(ctx context.Context, task tasks.Task) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	var in approvedItem
	if err := s.load(ctx, requestKey(task.ID), &in); err != nil {
		return errors.New("缺少已批准的招呼意图")
	}
	var d savedDraft
	if err := s.load(ctx, draftKey(in.Payload.DraftID), &d); err != nil {
		return err
	}
	policy, err := s.deps.Policy.Automation(ctx)
	if err != nil {
		return err
	}
	if d.ActionID == 0 && (policy.Greet < apply.LevelQueue || d.Status != "queued") {
		a, err := s.deps.Outward.Run(ctx, in.ActionID, task, func(context.Context, outward.Action) error {
			return browser.ErrNotClicked
		}, unreachableVerify)
		if a.State != outward.Failed {
			return err
		}
		d.Status, d.ActionID = "stopped", in.ActionID
		return s.saveDraft(ctx, &d)
	}
	d.Text = cleanText(in.Payload.Text)
	tasks.SetProgress(ctx, "发送并核对已确认的招呼语")
	return s.sendGreeting(ctx, task, &d, in.ActionID)
}
