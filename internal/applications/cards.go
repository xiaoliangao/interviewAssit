package applications

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"reflect"
	"strings"
	"time"

	"cv/internal/apply"
	"cv/internal/core/proposals"
	"cv/internal/store"
	"cv/internal/store/sqlitegen"
	"cv/internal/tasks"
)

const (
	CardProgress   = "application.progress"
	CardApplyStart = "application.apply_start"
)

type InterviewPlan struct {
	At    int64  `json:"at,omitempty"`
	Round string `json:"round,omitempty"`
	Place string `json:"place,omitempty"`
	Note  string `json:"note,omitempty"`
}

type ProgressInput struct {
	ApplicationID int64          `json:"application_id"`
	Status        apply.Status   `json:"status,omitempty"`
	Quote         string         `json:"quote,omitempty"`
	Interview     *InterviewPlan `json:"interview,omitempty"`
	Brief         *bool          `json:"brief,omitempty"`
}

type ProgressCard struct {
	ProgressInput
	FromStatus     apply.Status `json:"from_status"`
	RequiresManual bool         `json:"requires_manual,omitempty"`
}

func (s *Service) CardHandlers() map[string]proposals.Handler {
	acknowledge := proposals.Handler{Execute: func(context.Context, *sql.Tx, proposals.Item) (proposals.Execution, error) {
		return proposals.Execution{Message: "已知悉"}, nil
	}}
	return map[string]proposals.Handler{
		CardProgress:         {DefaultTTL: 7 * 24 * time.Hour, Check: checkProgressEdit, Execute: s.confirmProgress},
		CardApplyStart:       {DefaultTTL: 24 * time.Hour, Execute: s.confirmApplyStart},
		CardCompanyRules:     {DefaultTTL: 7 * 24 * time.Hour, Execute: s.approveRules},
		CardStale:            acknowledge,
		CardReferralExpiring: acknowledge,
	}
}

func (s *Service) ProposeProgress(ctx context.Context, in ProgressInput, conversationID int64, requestKey string) (int64, error) {
	if s.deps.Proposals == nil || conversationID <= 0 {
		return 0, errors.New("进度卡片需要对话和卡片服务")
	}
	if err := validateProgress(in); err != nil {
		return 0, err
	}
	app, err := s.Get(ctx, in.ApplicationID)
	if err != nil {
		return 0, err
	}
	manual := in.Status != "" && checkTransition(sqlitegen.Application{Status: string(app.Status), Channel: app.Channel}, in.Status, false) != nil
	payload, err := json.Marshal(ProgressCard{ProgressInput: in, FromStatus: app.Status, RequiresManual: manual})
	if err != nil {
		return 0, err
	}
	title, summary := "确认投递进度", "保存这条进度"
	if manual {
		title, summary = "投递进度需要手动更正", "查看投递详情"
	}
	if requestKey != "" {
		requestKey = CardProgress + ":" + requestKey
	}
	return s.deps.Proposals.Create(ctx, proposals.Draft{
		Kind: CardProgress, Title: title, Source: proposals.FromConversation, SourceID: conversationID,
		DedupeKey: requestKey,
		Items: []proposals.DraftItem{{
			Summary: summary, Payload: payload, Target: appRef(app.ID), TargetUpdatedAt: app.UpdatedAt,
		}},
	})
}

func validateProgress(in ProgressInput) error {
	if in.ApplicationID <= 0 || strings.TrimSpace(in.Quote) == "" || len(in.Quote) > 400_000 ||
		(in.Status == "" && in.Interview == nil && in.Brief == nil) {
		return errors.New("进度卡片需要投递、用户原话及进度内容")
	}
	if in.Status != "" {
		if _, known := transitions[in.Status]; !known {
			return ErrTransition
		}
	}
	if meeting := in.Interview; meeting != nil {
		if meeting.At < 0 || (meeting.At == 0 && meeting.Round == "" && meeting.Place == "" && meeting.Note == "") {
			return errors.New("请提供面试安排")
		}
	}
	return nil
}

func checkProgressEdit(_ context.Context, _ *sql.Tx, item proposals.Item) error {
	var original, submitted ProgressCard
	decoder := json.NewDecoder(bytes.NewReader(item.Payload))
	decoder.DisallowUnknownFields()
	if json.Unmarshal(item.OriginalPayload, &original) != nil || decoder.Decode(&submitted) != nil {
		return errors.New("投递进度条目无效")
	}
	if err := validateProgress(submitted.ProgressInput); err != nil {
		return err
	}
	original.Brief, submitted.Brief = nil, nil
	if !reflect.DeepEqual(original, submitted) {
		return errors.New("只可修改是否生成备面简报")
	}
	return nil
}

func (s *Service) confirmProgress(ctx context.Context, tx *sql.Tx, item proposals.Item) (proposals.Execution, error) {
	var card ProgressCard
	if json.Unmarshal(item.Payload, &card) != nil || item.Target != appRef(card.ApplicationID) {
		return proposals.Execution{}, errors.New("投递进度条目无效")
	}
	if err := validateProgress(card.ProgressInput); err != nil {
		return proposals.Execution{}, err
	}
	q := sqlitegen.New(tx)
	row, err := q.ApplicationGet(ctx, card.ApplicationID)
	if err != nil {
		return proposals.Execution{}, err
	}
	if card.Status != "" && checkTransition(row, card.Status, false) != nil {
		return proposals.Execution{Message: "请打开投递详情手动更正状态"}, nil
	}
	now := s.deps.Now().UnixMilli()
	var changes []store.Change
	var eventID int64
	if card.Status != "" && card.Status != apply.Status(row.Status) {
		changes, err = setStatus(ctx, q, row, card.Status, apply.BasisAssistant, card.Quote, 0, now, false)
		if err == nil {
			eventID = changes[len(changes)-1].ID
		}
	} else {
		eventID, err = q.ApplicationAppendEvent(ctx, sqlitegen.ApplicationAppendEventParams{
			ApplicationID: row.ID, FromStatus: optional(row.Status), ToStatus: row.Status,
			Basis: string(apply.BasisAssistant), Quote: optional(card.Quote), NowMs: now,
		})
		changes = []store.Change{{Table: "app_events", ID: eventID}}
	}
	if err != nil {
		return proposals.Execution{}, err
	}
	if s.deps.ProgressConfirmed != nil {
		followup, err := s.deps.ProgressConfirmed(ctx, tx, card, item, eventID)
		if err != nil {
			return proposals.Execution{}, err
		}
		changes = append(changes, followup...)
	}
	return proposals.Execution{Message: "已记录投递进度", Changes: changes}, nil
}

func (s *Service) ProposeApplyStart(ctx context.Context, in apply.ApplyParams, conversationID int64, requestKey string) (int64, error) {
	if s.deps.Proposals == nil || s.deps.Queue == nil || conversationID <= 0 {
		return 0, errors.New("网申任务需要对话和卡片服务")
	}
	if in.StartURL != "" {
		var err error
		in.StartURL, err = webURL(in.StartURL)
		if err != nil {
			return 0, err
		}
	}
	app, err := s.Get(ctx, in.ApplicationID)
	if err != nil {
		return 0, err
	}
	if !canStartApply(app.Status) {
		return 0, errors.New("这条投递已有进度，请在投递详情查看")
	}
	payload, err := json.Marshal(in)
	if err != nil {
		return 0, err
	}
	if requestKey != "" {
		requestKey = CardApplyStart + ":" + requestKey
	}
	return s.deps.Proposals.Create(ctx, proposals.Draft{
		Kind: CardApplyStart, Title: "确认准备网申", Source: proposals.FromConversation, SourceID: conversationID,
		DedupeKey: requestKey,
		Items: []proposals.DraftItem{{
			Summary: "加入网申任务", Payload: payload, Target: appRef(app.ID), TargetUpdatedAt: app.UpdatedAt,
		}},
	})
}

func canStartApply(status apply.Status) bool {
	return status == apply.StatusDraft || status == apply.StatusGreeted
}

func (s *Service) confirmApplyStart(ctx context.Context, tx *sql.Tx, item proposals.Item) (proposals.Execution, error) {
	var in apply.ApplyParams
	if s.deps.Queue == nil || json.Unmarshal(item.Payload, &in) != nil || item.Target != appRef(in.ApplicationID) {
		return proposals.Execution{}, errors.New("网申条目无效")
	}
	if in.StartURL != "" {
		var err error
		in.StartURL, err = webURL(in.StartURL)
		if err != nil {
			return proposals.Execution{}, err
		}
	}
	row, err := sqlitegen.New(tx).ApplicationGet(ctx, in.ApplicationID)
	if err != nil {
		return proposals.Execution{}, err
	}
	if !canStartApply(apply.Status(row.Status)) {
		return proposals.Execution{}, errors.New("这条投递已有进度")
	}
	raw, err := json.Marshal(in)
	if err != nil {
		return proposals.Execution{}, err
	}
	task, err := s.deps.Queue.EnqueueTx(ctx, tx, tasks.Spec{
		Kind: apply.ApplyTask, Params: raw,
		IdempotencyKey: fmt.Sprintf("%s:%d:%d", CardApplyStart, row.ID, row.UpdatedAt),
	})
	if err != nil {
		return proposals.Execution{}, err
	}
	return proposals.Execution{
		Message: fmt.Sprintf("已加入网申任务 #%d", task.ID),
		Changes: []store.Change{{Table: "tasks", ID: task.ID}},
	}, nil
}
