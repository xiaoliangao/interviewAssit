package agent

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"strings"

	"cv/internal/llm"
	"cv/internal/llm/redact"
	"cv/internal/store"
	"cv/internal/store/sqlitegen"
	"cv/internal/tasks"
)

const (
	phaseBegin       = ""
	phaseReady       = "ready"
	phaseCalling     = "calling"
	phaseTools       = "tools"
	phaseAfterTools  = "after_tools"
	phaseAfterAnswer = "after_answer"
	phaseRetry       = "retry"
	phaseOrganize    = "organize"
	phaseFinished    = "finished"

	maxToolCalls = 20
)

var errReplacedTurn = errors.New("当前助手任务已结束或被接替")

type turnProgress struct {
	ConversationID int64  `json:"conversation_id"`
	Phase          string `json:"phase,omitempty"`
	RunToken       string `json:"run_token,omitempty"`
	RequestID      string `json:"request_id,omitempty"`
	ResponseID     int64  `json:"response_id,omitempty"`
	ToolCalls      int    `json:"tool_calls,omitempty"`
	AllowedCalls   int    `json:"allowed_calls,omitempty"`
	Retried        bool   `json:"retried,omitempty"`
	AfterBatch     string `json:"after_batch,omitempty"`
	Focus          string `json:"focus,omitempty"`
	ResumeStatus   string `json:"resume_status,omitempty"`
	StartAfterID   int64  `json:"start_after_id,omitempty"`
	UserItemID     int64  `json:"user_item_id,omitempty"`
	ExtractAt      *int64 `json:"extract_at,omitempty"`
}

func (m *mutation) enqueueTurn(p turnProgress, key string) (int64, error) {
	p.StartAfterID = m.c.LeafID.Int64
	raw, err := json.Marshal(p)
	if err != nil {
		return 0, err
	}
	task, err := m.a.deps.Queue.EnqueueTx(m.ctx, m.tx, tasks.Spec{
		Kind: TurnKind, Params: raw, IdempotencyKey: fmt.Sprintf("agent:turn:%d:%s", m.c.ID, key),
	})
	if err != nil {
		return 0, err
	}
	m.changes = append(m.changes, store.Change{Table: "tasks", ID: task.ID})
	return task.ID, m.update(statusActive, true)
}

func (m *mutation) checkpoint(taskID int64, p turnProgress) error {
	raw, err := json.Marshal(p)
	if err != nil {
		return err
	}
	count, err := m.q.AgentSaveTurn(m.ctx, sqlitegen.AgentSaveTurnParams{
		ID: taskID, Params: string(raw), NowMs: sql.NullInt64{Int64: m.a.deps.Now().UnixMilli(), Valid: true},
	})
	if err == nil && count == 0 {
		return errReplacedTurn
	}
	return err
}

type runningTurn struct{ cancel context.CancelFunc }

type turn struct {
	a       *Agent
	task    tasks.Task
	p       turnProgress
	session *redact.Session
}

func (a *Agent) run(parent context.Context, task tasks.Task) error {
	if err := a.checkShield(parent); err != nil {
		return err
	}
	t := &turn{a: a, task: task}
	if err := json.Unmarshal([]byte(task.Params), &t.p); err != nil {
		return err
	}
	ctx, cancel := context.WithCancel(parent)
	a.mu.Lock()
	if previous := a.cancel[task.ID]; previous != nil {
		previous.cancel()
	}
	currentRun := &runningTurn{cancel: cancel}
	a.cancel[task.ID] = currentRun
	a.mu.Unlock()
	defer func() {
		a.mu.Lock()
		// 租约被接管时，旧处理器不能移除新处理器的取消函数。
		if a.cancel[task.ID] == currentRun {
			delete(a.cancel, task.ID)
		}
		a.mu.Unlock()
		cancel()
	}()

	err := a.mutate(ctx, t.p.ConversationID, nil, func(m *mutation) error {
		current, err := m.latestTurn()
		if err != nil {
			return err
		}
		if !m.ownsTurn(current, task.ID) {
			return errReplacedTurn
		}
		if err := json.Unmarshal([]byte(current.Params), &t.p); err != nil {
			return err
		}
		t.p.RunToken = rand.Text()
		return m.checkpoint(task.ID, t.p)
	})
	if errors.Is(err, errReplacedTurn) || ctx.Err() != nil {
		return nil
	}
	if err != nil {
		return err
	}
	t.session, err = a.deps.Caller.Session(ctx, scope(t.p.ConversationID))
	if err == nil {
		err = t.loop(ctx)
	}
	if errors.Is(err, errReplacedTurn) || ctx.Err() != nil {
		return nil
	}
	var lost *tasks.LeaseInterrupted
	if errors.As(err, &lost) {
		return lost
	}
	if err == nil {
		return nil
	}
	if a.deps.Log != nil {
		_ = a.deps.Log(ctx, task.TraceID, slog.LevelError, "助手轮次发生本机错误")
	}
	if stopErr := t.stop(ctx, "助手遇到本机错误，当前一轮已停止。", statusStopped); stopErr != nil && !errors.Is(stopErr, errReplacedTurn) {
		return errors.Join(err, stopErr)
	}
	return nil
}

func (t *turn) change(ctx context.Context, fn func(*mutation) error) error {
	return t.a.mutate(ctx, t.p.ConversationID, t.session, func(m *mutation) error {
		current, err := m.latestTurn()
		if err != nil {
			return err
		}
		if !m.ownsTurn(current, t.task.ID) {
			return errReplacedTurn
		}
		var progress turnProgress
		if err := json.Unmarshal([]byte(current.Params), &progress); err != nil {
			return err
		}
		if progress.RunToken != t.p.RunToken {
			return errReplacedTurn
		}
		return fn(m)
	})
}

func (m *mutation) ownsTurn(current tasks.Task, id int64) bool {
	return current.ID == id && m.c.Status == statusActive &&
		current.State == "running" && current.LeaseUntil.Int64 > m.a.deps.Now().UnixMilli()
}

func (t *turn) loop(ctx context.Context) error {
	for {
		if err := ctx.Err(); err != nil {
			return err
		}
		switch t.p.Phase {
		case phaseBegin, phaseAfterTools, phaseAfterAnswer:
			if err := t.advance(ctx); err != nil {
				return err
			}
		case phaseReady, phaseRetry:
			if err := t.request(ctx); err != nil {
				return err
			}
		case phaseCalling:
			if err := t.recoverStream(ctx); err != nil {
				return err
			}
		case phaseTools:
			if err := t.executeBatch(ctx); err != nil {
				return err
			}
		case phaseOrganize:
			if err := t.organize(ctx); err != nil {
				return err
			}
		case phaseFinished:
			return nil
		default:
			return errors.New("助手任务的保存状态无效")
		}
	}
}

func (t *turn) advance(ctx context.Context) error {
	date := t.a.deps.Now().Format("2006-01-02")
	var direction string
	if t.a.deps.Direction != nil {
		value, err := t.a.deps.Direction(ctx)
		if err != nil {
			return err
		}
		direction, err = t.session.Mask(ctx, value)
		if err != nil {
			return err
		}
	}
	return t.change(ctx, func(m *mutation) error {
		rows, err := m.q.AgentItems(ctx, m.c.ID)
		if err != nil {
			return err
		}
		h := inspectHistory(rows, m.c.LeafID.Int64)
		var selected []inboxMessage
		for _, pending := range m.inbox {
			if pending.Mode == Interrupt && t.p.Phase != phaseBegin {
				selected = append(selected, pending)
			}
		}
		rest := make([]inboxMessage, 0, len(m.inbox))
		for _, pending := range m.inbox {
			if pending.Mode == Interrupt && t.p.Phase != phaseBegin {
				continue
			}
			if t.p.Phase == phaseAfterTools || (t.p.Phase == phaseBegin && pending.Mode != SendMessage) {
				rest = append(rest, pending)
				continue
			}
			selected = append(selected, pending)
		}
		m.inbox = rest
		if t.p.Phase == phaseAfterAnswer && len(selected) == 0 {
			status := statusDone
			if h.waitingBackground() || h.waitingProposals() {
				status = statusWaiting
			}
			return t.finish(m, "", status)
		}
		for _, pending := range selected {
			text := pending.Text
			noUserText := strings.TrimSpace(text) == ""
			if noUserText {
				text = externalOnlyText
			}
			message := textMessage(llm.RoleUser, text)
			if h.date != date || h.direction != direction {
				var note strings.Builder
				note.WriteString("[当前对话附注]")
				if h.date != date {
					fmt.Fprintf(&note, "\n日期：%s", date)
				}
				if h.direction != direction {
					value := direction
					if value == "" {
						value = "未选择"
					}
					fmt.Fprintf(&note, "\n求职方向：%s", value)
				}
				message.Parts = append([]llm.Part{{Text: note.String() + "\n\n"}}, message.Parts...)
			}
			h.date, h.direction = date, direction
			meta := itemMeta{Date: date, Direction: direction, NoUserText: &noUserText}
			row, err := m.insert("user", message, meta, "", "", pending.ClientID)
			if err != nil {
				return err
			}
			t.p.UserItemID = row.ID
			if err := m.appendExternal(rows, pending.ExternalID); err != nil {
				return err
			}
		}
		t.p.Phase = phaseReady
		t.p.Retried = false
		if err := m.update(statusActive, len(selected) != 0); err != nil {
			return err
		}
		return m.checkpoint(t.task.ID, t.p)
	})
}

func (t *turn) organize(ctx context.Context) error {
	h, err := t.a.history(ctx, t.p.ConversationID)
	if err != nil {
		return err
	}
	compaction, err := t.compactHistory(ctx, h, t.p.Focus)
	if err != nil {
		return err
	}
	return t.change(ctx, func(m *mutation) error {
		if hasSummary(compaction.summary) {
			if err := t.insertCompaction(m, compaction); err != nil {
				return err
			}
		} else if _, err := m.insert("event", notice("对话还不长，不需要整理。"), nil, "", "", ""); err != nil {
			// 手动整理时对话还在保留原文的范围内：给一句说明，免得点了没反应（12-01 加）
			return err
		}
		if len(m.inbox) > 0 {
			t.p.Phase = phaseBegin
			if err := m.update(statusActive, false); err != nil {
				return err
			}
			return m.checkpoint(t.task.ID, t.p)
		}
		status := t.p.ResumeStatus
		if status == statusWaiting && !h.waitingBackground() && !h.waitingProposals() {
			status = statusDone
		}
		return t.finish(m, "", status)
	})
}

func (t *turn) stop(ctx context.Context, text, status string) error {
	return t.change(ctx, func(m *mutation) error {
		if err := interruptBatch(m, t.p.ResponseID); err != nil {
			return err
		}
		return t.finish(m, text, status)
	})
}

func (t *turn) finish(m *mutation, text, status string) error {
	if text != "" {
		if _, err := m.insert("event", notice(text), itemMeta{RequestID: t.p.RequestID}, "", "", ""); err != nil {
			return err
		}
	}
	if t.a.deps.Extractor != nil && t.p.Phase != phaseOrganize {
		extractAt := t.a.deps.Now().Add(extractionIdle).UnixMilli()
		t.p.ExtractAt = &extractAt
	}
	t.p.Phase = phaseFinished
	if err := m.update(status, true); err != nil {
		return err
	}
	return m.checkpoint(t.task.ID, t.p)
}
