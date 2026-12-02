package proposals

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"time"

	"cv/internal/store"
	"cv/internal/store/sqlitegen"
)

type Approval struct {
	UpdatedAt int64      `json:"updated_at"`
	Edits     []ItemEdit `json:"edits"`
}

type ItemEdit struct {
	Index   int             `json:"index"`
	Checked *bool           `json:"checked,omitempty"`
	Payload json.RawMessage `json:"payload,omitempty"`
}

type Handler struct {
	// Skip 只处理仍与出卡版本相符的未勾选条目。
	Skip       func(context.Context, *sql.Tx, Item) ([]store.Change, error)
	DefaultTTL time.Duration
	// Exclusive 为真时这类卡片的条目是互斥的选项（如记忆冲突的「保留原来的 / 换成新的」），同意时必须恰好选一项。
	Exclusive bool
	// 闸门和执行共用事务。执行可以写本地记录，网络动作由提交后的队列处理。
	Check   func(context.Context, *sql.Tx, Item) error
	Execute func(context.Context, *sql.Tx, Item) (Execution, error)
}

type Execution struct {
	Message string
	Changes []store.Change
}

func (s *Service) Register(kind string, handler Handler) error {
	if kind == "" || kind == "schedule" || isSystem(kind, "") || handler.DefaultTTL < 0 {
		return errors.New("不能注册该卡片处理函数")
	}
	if outwardKind(kind) != "" {
		if handler.Check == nil || handler.Execute != nil {
			return errors.New("对外动作卡片只注册闸门")
		}
	} else if handler.Execute == nil || (strings.HasPrefix(kind, "outward.") && kind != "outward.unknown") {
		// outward.unknown 是「提交结果不明」的核实卡片（第 6 步，outward.CardUnknown），在本机执行、不往外发
		return errors.New("卡片种类需要本地执行函数")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, exists := s.handlers[kind]; exists {
		return errors.New("已注册该卡片处理函数")
	}
	s.handlers[kind] = handler
	return nil
}

func (s *Service) handler(kind string) Handler {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.handlers[kind]
}

func (s *Service) Approve(ctx context.Context, id int64, approval Approval) (Proposal, error) {
	return s.decide(ctx, id, &approval)
}

func (s *Service) Reject(ctx context.Context, id int64) (Proposal, error) {
	return s.decide(ctx, id, nil)
}

func (s *Service) decide(ctx context.Context, id int64, approval *Approval) (Proposal, error) {
	var card Proposal
	err := s.db.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		q := sqlitegen.New(tx)
		row, err := q.ProposalByID(ctx, id)
		if err != nil {
			return nil, err
		}
		if isSystem(row.Kind, Source(row.Source)) {
			return nil, ErrSystemCard
		}
		if row.Status != "pending" {
			return nil, ErrNotPending
		}
		var saved storedItems
		card, saved, err = decodeProposal(row)
		if err != nil {
			return nil, err
		}
		now := s.now().UnixMilli()
		due, err := isExpired(ctx, q, card, now)
		if err != nil {
			return nil, err
		}
		status := "rejected"
		changes := []store.Change{proposalChange(id)}
		switch {
		case due:
			status = "expired"
		case approval != nil:
			if approval.UpdatedAt != card.UpdatedAt {
				return nil, ErrCardChanged
			}
			status, changes, err = s.execute(ctx, tx, q, card, *approval, now)
			if err != nil {
				return nil, err
			}
			changes = append(changes, proposalChange(id))
		}
		card, err = finish(ctx, q, card, saved, status, now)
		return changes, err
	})
	if err != nil {
		return Proposal{}, err
	}
	eventErr := s.notifyAll(ctx, []Proposal{card})
	if card.Status == "expired" {
		return card, errors.Join(ErrExpired, eventErr)
	}
	return card, eventErr
}

func finish(ctx context.Context, q *sqlitegen.Queries, card Proposal, saved storedItems, status string, now int64) (Proposal, error) {
	saved.Items = card.Items
	raw, err := json.Marshal(saved)
	if err != nil {
		return Proposal{}, err
	}
	row, err := q.DecidePendingProposal(ctx, sqlitegen.DecidePendingProposalParams{
		ID: card.ID, Items: string(raw), Status: status,
		DecidedAt: sql.NullInt64{Int64: now, Valid: true}, UpdatedAt: max(card.UpdatedAt+1, now),
	})
	if err != nil {
		return Proposal{}, err
	}
	result, _, err := decodeProposal(row)
	return result, err
}

func applyEdits(items []Item, edits []ItemEdit) error {
	seen := make(map[int]bool, len(edits))
	for _, edit := range edits {
		if edit.Index < 0 || edit.Index >= len(items) || seen[edit.Index] {
			return errors.New("条目编号无效或重复")
		}
		seen[edit.Index] = true
		item := &items[edit.Index]
		if edit.Checked != nil {
			item.Checked = *edit.Checked
		}
		if len(edit.Payload) > 0 {
			var compact bytes.Buffer
			if err := json.Compact(&compact, edit.Payload); err != nil {
				return fmt.Errorf("第 %d 条内容无效：%w", edit.Index+1, err)
			}
			if !bytes.Equal(compact.Bytes(), item.Payload) {
				item.Payload = compact.Bytes()
				item.Edited = true
			}
		}
	}
	return nil
}

func (s *Service) execute(ctx context.Context, tx *sql.Tx, q *sqlitegen.Queries, card Proposal, approval Approval, now int64) (string, []store.Change, error) {
	handler := s.handler(card.Kind)
	action := outwardKind(card.Kind)
	if card.Kind != "schedule" && action == "" && handler.Execute == nil {
		return "", nil, fmt.Errorf("%w（%s）", ErrUnregistered, card.Kind)
	}
	if card.Kind == "schedule" && s.queue == nil {
		return "", nil, fmt.Errorf("%w（%s）", ErrUnregistered, card.Kind)
	}
	for i := range card.Items {
		card.Items[i].OriginalPayload = card.Items[i].Payload
		card.Items[i].ProposalID = card.ID
	}
	if err := applyEdits(card.Items, approval.Edits); err != nil {
		return "", nil, err
	}
	selected := 0
	for i, item := range card.Items {
		if !item.Checked {
			continue
		}
		selected++
		var err error
		switch {
		case card.Kind == "schedule":
			_, err = scheduleInput(item.Payload)
		case item.Edited && handler.Check == nil:
			err = errors.New("此类卡片尚未接入修改后的闸门")
		case item.Edited:
			err = handler.Check(ctx, tx, item)
		}
		if err != nil {
			return "", nil, fmt.Errorf("第 %d 条未通过闸门：%w", i+1, err)
		}
	}
	if selected == 0 && handler.Skip == nil {
		return "", nil, errors.New("请至少选择一个条目")
	}
	if handler.Exclusive && selected != 1 {
		return "", nil, errors.New("这张卡片只能选一项")
	}

	var changes []store.Change
	status := "done"
	for i := range card.Items {
		item := &card.Items[i]
		if !item.Checked {
			if handler.Skip != nil {
				current, err := targetIsCurrent(ctx, q, *item)
				if err != nil {
					return "", nil, err
				}
				if current {
					skipped, err := handler.Skip(ctx, tx, *item)
					if err != nil {
						return "", nil, err
					}
					changes = append(changes, skipped...)
				}
			}
			item.Result = &ItemResult{Status: "skipped", Message: "已取消勾选"}
			continue
		}
		current, err := targetIsCurrent(ctx, q, *item)
		if err != nil {
			return "", nil, err
		}
		if current && followsJobExpiry(card.Kind) {
			expired, err := jobIsExpired(ctx, q, *item)
			if err != nil {
				return "", nil, err
			}
			current = !expired
		}
		if !current {
			status = "partial"
			item.Result = &ItemResult{Status: "stale", Message: "目标记录已变化，需要重出此条卡片"}
			continue
		}

		var itemChanges []store.Change
		switch {
		case action != "":
			item.Result, itemChanges, err = reserveAction(ctx, q, card, i, action, now)
		case card.Kind == "schedule":
			item.Result, itemChanges, err = s.addSchedule(ctx, tx, *item)
		default:
			item.Result, itemChanges, err = executeItem(ctx, tx, handler, *item)
		}
		if err != nil {
			return "", nil, err
		}
		if item.Result.Status != "done" && item.Result.Status != "reserved" {
			status = "partial"
		}
		changes = append(changes, itemChanges...)
	}
	return status, changes, nil
}

func targetIsCurrent(ctx context.Context, q *sqlitegen.Queries, item Item) (bool, error) {
	if item.Target == "" {
		return true, nil
	}
	table, key, ok := strings.Cut(item.Target, "/")
	if !ok || key == "" {
		return false, nil
	}
	version, err := q.ProposalTargetVersion(ctx, sqlitegen.ProposalTargetVersionParams{TargetTable: table, TargetKey: key})
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	return version == item.TargetUpdatedAt, err
}

func executeItem(ctx context.Context, tx *sql.Tx, handler Handler, item Item) (*ItemResult, []store.Change, error) {
	// 单条执行失败时，已成功的条目仍可提交。
	if _, err := tx.ExecContext(ctx, "SAVEPOINT proposal_item"); err != nil {
		return nil, nil, err
	}
	result, runErr := handler.Execute(ctx, tx, item)
	if runErr != nil {
		if _, err := tx.ExecContext(ctx, "ROLLBACK TO proposal_item"); err != nil {
			return nil, nil, errors.Join(runErr, err)
		}
	}
	if _, err := tx.ExecContext(ctx, "RELEASE proposal_item"); err != nil {
		return nil, nil, err
	}
	if runErr != nil {
		return &ItemResult{Status: "failed", Message: "执行失败"}, nil, nil
	}
	return &ItemResult{Status: "done", Message: result.Message}, result.Changes, nil
}

// DecisionEventError 表示决定已提交，追加对话事件时失败。
type DecisionEventError struct {
	ProposalID int64
	Err        error
}

func (e *DecisionEventError) Error() string {
	return fmt.Sprintf("卡片 #%d 已处理，追加对话事件失败：%v", e.ProposalID, e.Err)
}

func (e *DecisionEventError) Unwrap() error { return e.Err }

func (s *Service) notifyAll(ctx context.Context, cards []Proposal) error {
	if s.decided == nil {
		return nil
	}
	var result error
	for _, card := range cards {
		if card.Source != FromConversation {
			continue
		}
		decision := Decision{
			ProposalID: card.ID, Kind: card.Kind, Source: card.Source, SourceID: card.SourceID,
			Status: card.Status, Text: decisionText(card),
		}
		if err := s.decided(context.WithoutCancel(ctx), decision); err != nil {
			result = errors.Join(result, &DecisionEventError{ProposalID: card.ID, Err: err})
		}
	}
	return result
}

func decisionText(card Proposal) string {
	prefix := fmt.Sprintf("确认卡片 #%d ", card.ID)
	switch card.Status {
	case "rejected":
		return prefix + "已拒绝。"
	case "expired":
		return prefix + "已过期。"
	}
	var schedules []string
	var completed, reserved, stale, duplicate, failed int
	for _, item := range card.Items {
		switch item.Result.Status {
		case "done":
			completed++
		case "reserved":
			reserved++
		case "stale":
			stale++
		case "duplicate":
			duplicate++
		case "failed":
			failed++
		}
		if item.Result.ScheduleID != 0 {
			schedules = append(schedules, "#"+strconv.FormatInt(item.Result.ScheduleID, 10))
		}
	}
	var details []string
	for _, entry := range []struct {
		count int
		label string
	}{
		{completed, "已完成"}, {reserved, "已登记对外动作意图"}, {stale, "目标有变化，需要重出"},
		{duplicate, "已有对外动作记录"}, {failed, "执行失败"},
	} {
		if entry.count > 0 {
			details = append(details, fmt.Sprintf("%d 条%s", entry.count, entry.label))
		}
	}
	if len(schedules) > 0 {
		details = append(details, "定时规则 "+strings.Join(schedules, "、"))
	}
	return prefix + "已确认，" + strings.Join(details, "，") + "。"
}
