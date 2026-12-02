package outreach

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"reflect"

	"cv/internal/apply"
	"cv/internal/browser"
	"cv/internal/core/proposals"
	"cv/internal/outward"
	"cv/internal/store"
	"cv/internal/store/sqlitegen"
	"cv/internal/tasks"
)

type CardItem struct {
	Alternatives    []GreetingAlternative `json:"alternatives,omitempty"`
	DraftID         string                `json:"draft_id"`
	TargetRef       string                `json:"target_ref"`
	Text            string                `json:"text"`
	AttachImage     bool                  `json:"attach_image,omitempty"`
	ResumeVersionID int64                 `json:"resume_version_id,omitempty"`
	Quota           apply.Quota           `json:"quota"`
}

type approvedItem struct {
	ActionID int64
	Payload  CardItem
}

func cardItem(d savedDraft, quota apply.Quota) CardItem {
	return CardItem{DraftID: d.ID, TargetRef: jobRef(d.JobID), Text: d.Text, Alternatives: d.Alternatives,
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
	if !reflect.DeepEqual(edited, expect) || item.Target != expect.TargetRef ||
		d.JobUpdatedAt != item.TargetUpdatedAt || d.Status != "queued" {
		return errors.New("只可修改原条目的招呼语")
	}
	job, err := q.OutreachJob(ctx, d.JobID)
	if err != nil {
		return err
	}
	claims, err := s.readClaims(ctx, tx, &d, nil)
	if err != nil {
		return err
	}
	text := cleanText(edited.Text)
	if len(s.checkText(ctx, d.ID, text, job.JdText.String, claims, d.codesForText(text, claims))) != 0 {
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
	return s.draftCard(ctx, taskID, drafts, "BOSS 招呼语草稿", fmt.Sprintf("outreach.copy:%s", drafts[0].ID))
}

func (s *Service) draftCard(ctx context.Context, taskID int64, drafts []savedDraft, title, key string) (int64, error) {
	items := make([]proposals.DraftItem, 0, len(drafts))
	for _, d := range drafts {
		raw, _ := json.Marshal(d.Draft)
		summary := fmt.Sprintf("岗位 #%d · 招呼语草稿", d.JobID)
		if job, err := s.job(ctx, d.Recipient); err == nil {
			summary = job.Company + " · " + job.Title
		}
		items = append(items, proposals.DraftItem{Summary: summary, Payload: raw})
	}
	return s.deps.Proposals.Create(ctx, proposals.Draft{
		Kind: CardDraft, Title: title, Source: proposals.FromTask,
		SourceID: taskID, Items: items, DedupeKey: key,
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
		if d.Status != "quota" {
			d.Status = "stopped"
		}
		d.ActionID = in.ActionID
		return s.saveDraft(ctx, &d)
	}
	if err := s.applyCardText(ctx, &d, in.Payload.Text); err != nil {
		return err
	}
	tasks.SetProgress(ctx, "发送并核对已确认的招呼语")
	err = s.sendGreeting(ctx, task, &d, in.ActionID, false)
	return s.holdOnQuota(ctx, &d, err)

}

// 只把本批勾选且尚未发送的条目留在卡片里。已点但结果未知的岗位由独立的核实卡处理。
func (s *Service) holdOnQuota(ctx context.Context, d *savedDraft, sendErr error) error {
	reason := ErrQuota.Error()
	if d.Status == "quota" && d.Reason == greetingAccessLimitReason {
		reason = d.Reason
	} else if b := greetingBlock(sendErr); b != nil && b.Kind == "quota" {
		reason = "BOSS 已提示今日沟通额度受限"
	} else if d.Status != "quota" {
		return sendErr
	}
	var result taskResult
	if err := s.load(ctx, resultKey(d.TaskID), &result); err != nil {
		return errors.Join(sendErr, err)
	}
	if result.HoldCardID != 0 {
		return sendErr
	}
	var approved map[string]CardItem
	if result.ProposalID != 0 {
		approved = make(map[string]CardItem)
		err := s.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error {
			row, err := sqlitegen.New(tx).ProposalByID(ctx, result.ProposalID)
			if err != nil {
				return err
			}
			var saved struct {
				Items []proposals.Item `json:"items"`
			}
			if err := json.Unmarshal([]byte(row.Items), &saved); err != nil {
				return err
			}
			for _, item := range saved.Items {
				if item.Checked && item.Result != nil && item.Result.OutwardActionID != 0 {
					var payload CardItem
					if err := json.Unmarshal(item.Payload, &payload); err != nil {
						return err
					}
					approved[payload.DraftID] = payload
				}
			}
			return nil
		})
		if err != nil {
			return errors.Join(sendErr, err)
		}
	}
	var pending []savedDraft
	for _, id := range result.DraftIDs {
		edit, checked := approved[id]
		if approved != nil && !checked {
			continue
		}
		var item savedDraft
		if err := s.load(ctx, draftKey(id), &item); err != nil {
			return errors.Join(sendErr, err)
		}
		switch item.Status {
		case "ready", "queued", "quota":
		case "failed":
			if item.ID != d.ID {
				continue
			}
		default:
			continue
		}
		if checked {
			if err := s.applyCardText(ctx, &item, edit.Text); err != nil {
				return errors.Join(sendErr, err)
			}
		}
		item.Status, item.Reason = "quota", reason
		if err := s.saveDraft(ctx, &item); err != nil {
			return errors.Join(sendErr, err)
		}
		pending = append(pending, item)
	}
	if len(pending) == 0 {
		return sendErr
	}
	title := fmt.Sprintf("%s，剩余 %d 条未发", reason, len(pending))
	id, err := s.draftCard(ctx, d.TaskID, pending, title, fmt.Sprintf("outreach.quota:%d", d.TaskID))
	if err != nil {
		return errors.Join(sendErr, err)
	}
	result.HoldCardID = id
	quota, err := s.deps.Policy.Quota(ctx, "greet")
	if err != nil {
		return errors.Join(sendErr, err)
	}
	result.Quota = &quota
	return errors.Join(sendErr, s.save(ctx, resultKey(d.TaskID), &result))
}
