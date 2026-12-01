package offers

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"time"

	"cv/internal/apply"
	"cv/internal/browser"
	"cv/internal/browser/boss"
	"cv/internal/outward"
	"cv/internal/store"
	"cv/internal/store/sqlitegen"
	"cv/internal/tasks"
)

const ChatTask = "offers.closeout_chat"

type closeoutChatInput struct {
	PlanID int64 `json:"plan_id"`
	Index  int   `json:"index"`
}

func chatKey(cardID int64, index int) string {
	return "proposal:" + integer(cardID) + ":" + integer(int64(index))
}

func (s *Service) saveCloseoutResult(ctx context.Context, item CloseoutItem, result CloseoutItemResult) error {
	return s.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		q := sqlitegen.New(tx)
		changes := []store.Change{{Table: "settings"}}
		if result.Status == "done" {
			switch item.Delivery {
			case copyReply:
				result.Text, result.Status = item.Text, "copy"
			case openMessage:
				result.Status = "open_message"
			case chatReply:
				if s.deps.Boss == nil || s.deps.Outward == nil {
					result.Text, result.Status = item.Text, "copy"
					break
				}
				cardID, err := q.OfferCardForPlan(ctx, cardKey(item.PlanID))
				if err != nil {
					return nil, err
				}
				raw, err := encode(closeoutChatInput{PlanID: item.PlanID, Index: item.Index})
				if err != nil {
					return nil, err
				}
				task, err := s.deps.Queue.EnqueueTx(ctx, tx, tasks.Spec{
					Kind: ChatTask, Params: raw, Platform: "boss", IdempotencyKey: "offers.closeout_chat." + chatKey(cardID, item.Index),
				})
				if err != nil {
					return nil, err
				}
				result.TaskID, result.Status = task.ID, "queued"
				changes = append(changes, store.Change{Table: "tasks", ID: task.ID})
			}
		}
		return changes, putJSON(ctx, q, resultKey(item.PlanID, item.Index), result, s.deps.Now().UnixMilli())
	})
}

func readChatStatus(ctx context.Context, q *sqlitegen.Queries, cardID int64, result *CloseoutItemResult) error {
	action, err := q.OfferExistingChatAction(ctx, chatKey(cardID, result.Index))
	if err == nil {
		result.ActionID, result.Status = action.ID, action.State
		if action.State != string(outward.Intended) || action.TaskID.Valid {
			return nil
		}
	} else if !errors.Is(err, sql.ErrNoRows) {
		return err
	}
	task, err := q.TaskByID(ctx, result.TaskID)
	if err == nil {
		result.Status = task.State
	}
	return err
}

func (s *Service) sendChat(ctx context.Context, task tasks.Task) error {
	var input closeoutChatInput
	if err := parseRaw(task.Params, &input); err != nil {
		return err
	}
	s.chatMu.Lock()
	defer s.chatMu.Unlock()
	var item CloseoutItem
	var cardID int64
	var jobKey string
	err := s.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error {
		q := sqlitegen.New(tx)
		var stored CloseoutItemResult
		if err := getJSON(ctx, q, resultKey(input.PlanID, input.Index), &stored); err != nil {
			return err
		}
		if stored.TaskID != task.ID {
			return errors.New("BOSS 消息缺少本条确认记录")
		}
		var selected []CloseoutItem
		if err := getJSON(ctx, q, pickKey(input.PlanID), &selected); err != nil {
			return err
		}
		index := slices.IndexFunc(selected, func(v CloseoutItem) bool { return v.Index == input.Index })
		if index <= 0 {
			return errors.New("BOSS 消息缺少本条确认记录")
		}
		item = selected[index]
		if item.Delivery != chatReply || item.ThreadKey == "" || !validReply(item.Text) {
			return errors.New("BOSS 消息或会话无效")
		}
		root, err := q.OfferApplication(ctx, selected[0].ApplicationID)
		if err != nil {
			return err
		}
		if root.TargetID != item.TargetID || root.Status != string(apply.StatusAccepted) {
			return errCloseoutStale
		}
		app, err := q.OfferApplication(ctx, item.ApplicationID)
		if err != nil {
			return err
		}
		if app.TargetID != item.TargetID || item.Kind == declineOffer && app.Status != string(apply.StatusDeclined) {
			return errCloseoutStale
		}
		if item.Kind == cancelInterview {
			if app.Status == string(apply.StatusAccepted) {
				return errCloseoutStale
			}
			interview, err := q.OfferInterview(ctx, item.InterviewID)
			if err != nil {
				return err
			}
			var meta cancellation
			if err := parseRaw(interview.Meta.String, &meta); err != nil || meta.PlanID != item.PlanID {
				return errCloseoutStale
			}
		}
		current := CloseoutItem{ApplicationID: item.ApplicationID}
		if err := setDelivery(ctx, q, &current); err != nil {
			return err
		}
		if current.Delivery != chatReply || current.ThreadKey != item.ThreadKey {
			return errCloseoutStale
		}
		jobKey = app.ExternalID
		if app.Platform != "boss" {
			jobKey = ""
		}
		cardID, err = q.OfferCardForPlan(ctx, cardKey(input.PlanID))
		return err
	})
	if err != nil {
		return err
	}
	key := chatKey(cardID, input.Index)
	var existing sqlitegen.OutwardAction
	err = s.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error {
		var err error
		existing, err = sqlitegen.New(tx).OfferExistingChatAction(ctx, key)
		return err
	})
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return err
	}
	if existing.ID != 0 && (existing.State != string(outward.Intended) || existing.TaskID.Valid) {
		return nil
	}
	b := s.deps.Boss
	p, release, err := b.OpenChat(ctx, bossChatURL)
	if err != nil {
		return err
	}
	defer release()
	if selector, ok := b.(interface {
		SelectThread(context.Context, browser.Page, string) error
	}); ok {
		if err := selector.SelectThread(ctx, p, item.ThreadKey); err != nil {
			return err
		}
	}
	read := func(ctx context.Context) (boss.Chat, error) {
		chat, err := b.Read(ctx, p, item.ThreadKey)
		if err == nil && (chat.ThreadKey != item.ThreadKey || jobKey != "" && chat.JobKey != "" && chat.JobKey != jobKey) {
			err = errCloseoutStale
		}
		return chat, err
	}
	before, err := read(ctx)
	if err != nil {
		return err
	}
	content := boss.Content{Kind: boss.ChatText, Text: item.Text}
	if err := b.Stage(ctx, p, before, content); err != nil {
		return err
	}
	actionID := existing.ID
	if actionID == 0 {
		payload, err := encode(struct{ Text string }{Text: item.Text})
		if err != nil {
			return err
		}
		action, err := s.deps.Outward.Reserve(ctx, outward.Intent{
			Kind: outward.Chat, DedupeKey: key, TargetRef: "boss/" + item.ThreadKey, ProposalID: cardID,
			Payload: payload, TraceID: task.TraceID,
		})
		if err != nil {
			return err
		}
		actionID = action.ID
	}
	_, err = s.deps.Outward.Run(ctx, actionID, task,
		func(ctx context.Context, action outward.Action) error { return b.Send(ctx, p, before, content, action) },
		func(ctx context.Context, _ outward.Action) (json.RawMessage, bool, error) {
			return verifyChat(ctx, before.Messages, content.Text, read)
		})
	return err
}

func verifyChat(ctx context.Context, before []boss.Message, text string, read func(context.Context) (boss.Chat, error)) (json.RawMessage, bool, error) {
	ctx, cancel := context.WithTimeout(ctx, 6*time.Second)
	defer cancel()
	tick := time.NewTicker(300 * time.Millisecond)
	defer tick.Stop()
	for {
		after, err := read(ctx)
		if err != nil {
			return nil, false, err
		}
		if len(after.Messages) < len(before) || !slices.Equal(before, after.Messages[:len(before)]) {
			return nil, false, nil
		}
		var sent []boss.Message
		for _, message := range after.Messages[len(before):] {
			if message.Direction == "out" {
				sent = append(sent, message)
			}
		}
		if len(sent) == 1 && sent[0].Kind == boss.ChatText && strings.TrimSpace(sent[0].Text) == text {
			receipt, err := encode(struct {
				MessageID string `json:"message_id,omitempty"`
			}{MessageID: sent[0].ID})
			return receipt, err == nil, err
		}
		if len(sent) > 0 {
			return nil, false, nil
		}
		select {
		case <-ctx.Done():
			return nil, false, nil
		case <-tick.C:
		}
	}
}
