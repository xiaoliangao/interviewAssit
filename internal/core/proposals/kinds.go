package proposals

import (
	"context"
	"crypto/sha256"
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

type schedulePayload struct {
	Rule     string          `json:"rule"`
	TaskKind string          `json:"task_kind"`
	Params   json.RawMessage `json:"params"`
}

func scheduleInput(raw json.RawMessage) (schedulePayload, error) {
	var input schedulePayload
	if err := json.Unmarshal(raw, &input); err != nil {
		return input, errors.New("定时卡片条目无效")
	}
	at, ok := strings.CutPrefix(input.Rule, "daily ")
	if _, err := time.Parse("15:04", at); !ok || len(at) != len("00:00") || err != nil {
		return input, errors.New("定时规则格式为 daily HH:MM")
	}
	if input.TaskKind == "" || input.TaskKind == "backup" || input.TaskKind != strings.TrimSpace(input.TaskKind) {
		return input, errors.New("定时任务种类无效")
	}
	if len(input.Params) > 0 {
		var fields *struct {
			Platform string `json:"platform"`
		}
		if err := json.Unmarshal(input.Params, &fields); err != nil || fields == nil {
			return input, errors.New("定时任务参数须为 JSON 对象，platform 须为字符串")
		}
	}
	return input, nil
}

func (s *Service) addSchedule(ctx context.Context, tx *sql.Tx, item Item) (*ItemResult, []store.Change, error) {
	var input schedulePayload
	if err := json.Unmarshal(item.Payload, &input); err != nil {
		return nil, nil, err
	}
	row, err := s.queue.AddDailyTx(ctx, tx, input.Rule, input.TaskKind, input.Params)
	if err != nil {
		return nil, nil, err
	}
	return &ItemResult{Status: "done", ScheduleID: row.ID, Message: fmt.Sprintf("已创建定时规则 #%d", row.ID)},
		[]store.Change{{Table: "schedules", ID: row.ID}}, nil
}

func outwardKind(kind string) string {
	switch kind {
	case "outward.greet", "outward.apply", "outward.send_resume", "outward.chat":
		return strings.TrimPrefix(kind, "outward.")
	default:
		return ""
	}
}

func reserveAction(ctx context.Context, q *sqlitegen.Queries, card Proposal, index int, action string, now int64) (*ItemResult, []store.Change, error) {
	item := card.Items[index]
	var payload struct {
		TargetRef       string `json:"target_ref"`
		ResumeVersionID int64  `json:"resume_version_id"`
	}
	if err := json.Unmarshal(item.Payload, &payload); err != nil {
		return nil, nil, fmt.Errorf("第 %d 条对外动作的参数无效", index+1)
	}
	target := strings.TrimSpace(payload.TargetRef)
	if target == "" || ((action == "greet" || action == "apply") && item.Target != "") {
		target = item.Target
	}
	if target == "" {
		return nil, nil, fmt.Errorf("第 %d 条对外动作缺少对象", index+1)
	}
	if id, ok := jobID(target); ok {
		target = "jobs/" + strconv.FormatInt(id, 10)
	}
	key := target
	switch action {
	case "send_resume":
		if payload.ResumeVersionID <= 0 {
			return nil, nil, fmt.Errorf("第 %d 条发简历缺少简历版本编号", index+1)
		}
		key = fmt.Sprintf("%s:%d", target, payload.ResumeVersionID)
	case "chat":
		key = fmt.Sprintf("proposal:%d:%d", card.ID, index)
	}
	traceID := fmt.Sprintf("proposal:%d", card.ID)
	if card.Source == FromTask {
		task, err := q.TaskByID(ctx, card.SourceID)
		switch {
		case err == nil:
			traceID = task.TraceID
		case !errors.Is(err, sql.ErrNoRows):
			return nil, nil, err
		}
	}
	id, err := q.ReserveProposalAction(ctx, sqlitegen.ReserveProposalActionParams{
		Kind: action, TargetRef: target, PayloadHash: fmt.Sprintf("%x", sha256.Sum256(item.Payload)),
		DedupeKey: key, ProposalID: sql.NullInt64{Int64: card.ID, Valid: true}, TraceID: traceID, NowMs: now,
	})
	if errors.Is(err, sql.ErrNoRows) {
		return &ItemResult{Status: "duplicate", Message: "已有相同的对外动作记录"}, nil, nil
	}
	if err != nil {
		return nil, nil, err
	}
	return &ItemResult{Status: "reserved", OutwardActionID: id, Message: "已登记对外动作意图"},
		[]store.Change{{Table: "outward_actions", ID: id}}, nil
}
