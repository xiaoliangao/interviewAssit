package agent

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"math"
	"regexp"
	"strings"

	"cv/internal/agent/compact"
	"cv/internal/core/llmcall"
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

	maxToolCalls      = 20
	defaultTurnBudget = 2_000_000
)

var errReplacedTurn = errors.New("当前助手任务已结束或被接替")

type turnProgress struct {
	AllowUnknownPrice bool   `json:"allow_unknown_price,omitempty"`
	ConversationID    int64  `json:"conversation_id"`
	CompactUsageFloor int64  `json:"compact_usage_floor,omitempty"`
	Phase             string `json:"phase,omitempty"`
	RunToken          string `json:"run_token,omitempty"`
	RequestID         string `json:"request_id,omitempty"`
	ResponseID        int64  `json:"response_id,omitempty"`
	ToolCalls         int    `json:"tool_calls,omitempty"`
	AllowedCalls      int    `json:"allowed_calls,omitempty"`
	CostMicro         int64  `json:"cost_micro_cny,omitempty"`
	Retried           bool   `json:"retried,omitempty"`
	AfterBatch        string `json:"after_batch,omitempty"`
	Focus             string `json:"focus,omitempty"`
	ResumeStatus      string `json:"resume_status,omitempty"`
	StartAfterID      int64  `json:"start_after_id,omitempty"`
	UserItemID        int64  `json:"user_item_id,omitempty"`
	ExtractAt         *int64 `json:"extract_at,omitempty"`
}

func (m *mutation) enqueueTurn(p turnProgress, key string) (int64, error) {
	floor, err := m.q.AgentCompactUsageFloor(m.ctx, sql.NullInt64{Int64: m.c.ID, Valid: true})
	if err != nil {
		return 0, err
	}
	p.CompactUsageFloor = floor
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
	budget, err := t.a.turnBudget(ctx)
	if err != nil {
		return err
	}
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
			if err := t.request(ctx, budget); err != nil {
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

func (a *Agent) turnBudget(ctx context.Context) (int64, error) {
	raw, err := a.deps.DB.GetSetting(ctx, "agent.turn_budget_cny")
	if errors.Is(err, sql.ErrNoRows) {
		return defaultTurnBudget, nil
	}
	if err != nil {
		return 0, err
	}
	var amount float64
	if json.Unmarshal(raw, &amount) != nil || amount < 0 || amount >= float64(math.MaxInt64)/1e6 {
		return 0, errors.New("助手每轮预算须为非负人民币金额")
	}
	return int64(math.Round(amount * 1e6)), nil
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
			t.p.AllowUnknownPrice = t.p.AllowUnknownPrice || pending.AllowUnknownPrice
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

func (t *turn) request(ctx context.Context, budget int64) error {
	spent, err := t.spent(ctx)
	if err != nil {
		return err
	}
	if spent >= budget {
		return t.stop(ctx, budgetNotice, statusStopped)
	}
	h, err := t.a.history(ctx, t.p.ConversationID)
	if err != nil {
		return err
	}
	retry := t.p.Phase == phaseRetry
	needsCompact := retry
	if !retry {
		needsCompact, err = t.a.overLimit(ctx, h)
		if err != nil {
			return err
		}
	}
	if needsCompact {
		compaction, err := t.compactHistory(ctx, h, "")
		if err != nil {
			return t.stop(ctx, modelStopNotice(err, "助手无法整理当前上下文，当前一轮已停止。"), statusStopped)
		}
		if hasSummary(compaction.summary) {
			if err := t.change(ctx, func(m *mutation) error {
				if err := m.insertCompaction(compaction); err != nil {
					return err
				}
				t.p.Retried = retry
				t.p.Phase = phaseReady
				if err := m.checkpoint(t.task.ID, t.p); err != nil {
					return err
				}
				return m.update(statusActive, false)
			}); err != nil {
				return err
			}
		}
		spent, err = t.spent(ctx)
		if err != nil {
			return err
		}
		if spent >= budget {
			return t.stop(ctx, budgetNotice, statusStopped)
		}
	}
	if err := t.change(ctx, func(m *mutation) error {
		rows, err := m.q.AgentItems(ctx, m.c.ID)
		if err != nil {
			return err
		}
		h = inspectHistory(rows, m.c.LeafID.Int64)
		t.p.RequestID = rand.Text()
		t.p.Phase = phaseCalling
		t.p.Retried = t.p.Retried || retry
		return m.checkpoint(t.task.ID, t.p)
	}); err != nil {
		return err
	}
	h, err = t.editDeletedMemories(ctx, h)
	if err != nil {
		return err
	}
	aboutYou, memoriesUsed, err := t.renderMemories(ctx, h)
	if err != nil {
		return err
	}
	var upTo int64
	if len(h.kept) > 0 {
		upTo = h.kept[len(h.kept)-1].ID
	}
	version, instructions := PromptVersion, systemPrompt
	if t.a.deps.Memory == nil {
		version, instructions = promptWithoutMemory, systemPromptLegacy
	}
	var firstSentence = true
	request := llmcall.Request{
		Scope: scope(t.p.ConversationID), Background: !t.p.AllowUnknownPrice,
		Call: llm.CallRequest{
			Task: llm.TaskAssistant, PromptVersion: version, SystemPrompt: instructions, AboutYou: aboutYou,
			Messages: h.messages, Tools: t.a.definitions(), PreviousModel: h.model,
			ConversationID: &t.p.ConversationID, TaskID: &t.task.ID, TraceID: t.task.TraceID,
			OnSentence: func(sentence llm.Sentence) error {
				if err := t.sentence(ctx, sentence); err != nil {
					return err
				}
				if firstSentence {
					firstSentence = false
					return t.fault("agent.mid_stream")
				}
				return nil
			},
		},
	}
	result, callErr := t.a.deps.Caller.Call(ctx, request)
	var lost *tasks.LeaseInterrupted
	if errors.As(callErr, &lost) || ctx.Err() != nil || errors.Is(callErr, errReplacedTurn) {
		return callErr
	}
	return t.saveResponse(ctx, result, callErr, upTo, budget-(spent-t.p.CostMicro), memoriesUsed)
}

func (t *turn) spent(ctx context.Context) (int64, error) {
	var cost int64
	err := t.a.read(ctx, func(q *sqlitegen.Queries) error {
		var err error
		cost, err = q.AgentCompactSpend(ctx, sqlitegen.AgentCompactSpendParams{
			ConversationID: sql.NullInt64{Int64: t.p.ConversationID, Valid: true}, AfterID: t.p.CompactUsageFloor,
		})
		return err
	})
	return t.p.CostMicro + min(max(cost, 0), math.MaxInt64-t.p.CostMicro), err
}

const budgetNotice = "本轮花费已到上限。请确认是否继续。"
const toolsNotice = "本轮已达到 20 次工具调用上限。请确认是否继续。"

func (t *turn) sentence(ctx context.Context, sentence llm.Sentence) error {
	masked, err := t.session.Mask(ctx, sentence.Text)
	if err != nil {
		return err
	}
	var itemID int64
	err = t.change(ctx, func(m *mutation) error {
		row, err := m.insert("assistant", textMessage(llm.RoleAssistant, masked),
			itemMeta{Stream: true, RequestID: t.p.RequestID, Attempt: sentence.Attempt}, modelString(sentence.Model), "", "")
		if err != nil {
			return err
		}
		itemID = row.ID
		return m.update(statusActive, false)
	})
	if err == nil && t.a.deps.Publish != nil {
		t.a.deps.Publish(EventSentence, SentenceEvent{
			ConversationID: t.p.ConversationID, ItemID: itemID, RequestID: t.p.RequestID, Attempt: sentence.Attempt,
			Model: sentence.Model, Text: sentence.Text,
		})
	}
	return err
}

func modelString(model llm.ModelRef) string {
	if model == (llm.ModelRef{}) {
		return ""
	}
	raw, _ := json.Marshal(model)
	return string(raw)
}

func (t *turn) fault(point string) error {
	if t.a.deps.Fault != nil {
		if err := t.a.deps.Fault(point, t.task); err != nil {
			return &tasks.LeaseInterrupted{Cause: err}
		}
	}
	return nil
}

func (t *turn) recoverStream(ctx context.Context) error {
	return t.change(ctx, func(m *mutation) error {
		// 用量记录可能已提交，而模型回答尚未提交。
		cost, err := m.q.AgentTurnUsage(ctx, sql.NullInt64{Int64: t.task.ID, Valid: true})
		if err != nil {
			return err
		}
		t.p.CostMicro = max(t.p.CostMicro, cost)
		if _, err := m.insert("event", notice("上一次助手请求已中断，正在恢复。"),
			itemMeta{RequestID: t.p.RequestID, Partial: true}, "", "", ""); err != nil {
			return err
		}
		t.p.Phase = phaseReady
		if err := m.update(statusActive, false); err != nil {
			return err
		}
		return m.checkpoint(t.task.ID, t.p)
	})
}

func (t *turn) saveResponse(ctx context.Context, result llmcall.Result, callErr error, upTo, budget int64, memoriesUsed []int64) error {
	if callErr == nil {
		switch result.StopReason {
		case "max_tokens", "length", "model_context_window_exceeded":
			callErr = &llm.IncompleteOutputError{Model: result.Model, Reason: result.StopReason}
		}
	}
	message, err := t.maskResponse(ctx, result.Masked, callErr != nil)
	if err != nil {
		return err
	}
	var incomplete *llm.IncompleteOutputError
	var provider *llm.ProviderError
	var next string
	var explanation string
	switch {
	case callErr == nil:
	case errors.As(callErr, &incomplete), errors.As(callErr, &provider) && provider.Kind == llm.ErrorContextLength:
		if t.p.Retried {
			explanation = "整理后上下文或模型输出仍超出限制，当前一轮已停止。"
		} else {
			next = phaseRetry
		}
	default:
		explanation = modelStopNotice(callErr, "模型请求未能完成，当前一轮已停止。")
	}
	if result.CostMicroCNY != nil && *result.CostMicroCNY > 0 {
		t.p.CostMicro += min(*result.CostMicroCNY, math.MaxInt64-t.p.CostMicro)
	}
	if t.p.CostMicro >= budget && explanation == "" {
		explanation = budgetNotice
	}
	return t.change(ctx, func(m *mutation) error {
		if result.ModelChange != nil {
			if _, err := m.insert("model_change", result.ModelChange.Message(), nil, modelString(result.Model), "", ""); err != nil {
				return err
			}
		}
		meta := itemMeta{RequestID: t.p.RequestID, Partial: callErr != nil}
		if memoriesUsed != nil {
			meta.MemoriesUsed = &memoriesUsed
		}
		if result.Usage.Reported && upTo != 0 {
			meta.Reported = &compact.Reported{InputTokens: result.Usage.InputTokens, UpToItemID: upTo}
		}
		if callErr != nil {
			rows, err := m.q.AgentItems(ctx, m.c.ID)
			if err != nil {
				return err
			}
			parts, attempt := partialText(rows, t.p.RequestID)
			meta.Attempt = attempt
			message.Parts = append(parts, message.Parts...)
		}
		if len(message.Parts) != 0 || callErr == nil {
			row, err := m.insert("assistant", message, meta, modelString(result.Model), "", "")
			if err != nil {
				return err
			}
			t.p.ResponseID = row.ID
		}
		calls := toolCalls(message)
		if len(calls) != 0 {
			t.p.AllowedCalls = min(len(calls), max(0, maxToolCalls-t.p.ToolCalls))
			t.p.ToolCalls += t.p.AllowedCalls
			t.p.Phase = phaseTools
			t.p.AfterBatch = explanation
			if callErr != nil || explanation != "" {
				t.p.AllowedCalls = 0
			}
			if explanation == "" {
				t.p.AfterBatch = next
			}
		} else if explanation != "" {
			return t.finish(m, explanation, statusStopped)
		} else if next != "" {
			t.p.Phase = next
		} else {
			t.p.Phase = phaseAfterAnswer
		}
		if err := m.update(statusActive, false); err != nil {
			return err
		}
		return m.checkpoint(t.task.ID, t.p)
	})
}

func modelStopNotice(err error, fallback string) string {
	var blocked *llmcall.ProviderBlockedError
	switch {
	case errors.Is(err, llmcall.ErrBudgetExceeded):
		return "本月模型花费已到上限，当前一轮已停止。"
	case errors.As(err, &blocked):
		return "模型服务商的密钥或余额需要处理，当前一轮已停止。"
	case errors.Is(err, llmcall.ErrUnknownPrice):
		return "当前模型单价未知，不计入上限。请确认是否继续使用。"
	default:
		return fallback
	}
}

func partialText(rows []sqlitegen.ConversationItem, requestID string) ([]llm.Part, int) {
	var parts []llm.Part
	var attempt int
	for _, row := range rows {
		meta := metadata(row)
		if !meta.Stream || meta.RequestID != requestID || meta.Attempt < attempt {
			continue
		}
		if meta.Attempt > attempt {
			parts = nil
			attempt = meta.Attempt
		}
		var sentence llm.Message
		if json.Unmarshal([]byte(row.Content), &sentence) == nil {
			parts = append(parts, sentence.Parts...)
		}
	}
	return parts, attempt
}

var safeToolID = regexp.MustCompile(`^[a-zA-Z0-9_-]{1,100}$`)

func (t *turn) maskResponse(ctx context.Context, message llm.Message, partial bool) (llm.Message, error) {
	message.Role = llm.RoleAssistant
	parts := make([]llm.Part, 0, len(message.Parts))
	callIDs := map[string]bool{}
	mask := func(text string) (string, error) { return t.session.Mask(ctx, text) }
	for index, part := range message.Parts {
		switch {
		case part.ToolCall != nil:
			call := *part.ToolCall
			maskedID, err := mask(call.ID)
			if err != nil {
				return llm.Message{}, err
			}
			if maskedID != call.ID || !safeToolID.MatchString(call.ID) || callIDs[call.ID] {
				call.ID = fmt.Sprintf("%s_%d", t.p.RequestID, index)
			}
			callIDs[call.ID] = true
			// 不完整的 JSON 仅留作中断标记，避免片段中的个人信息进入对话库。
			raw := []byte(call.Arguments)
			if !json.Valid(raw) {
				call.Arguments = "null"
			} else {
				masked, err := transformJSON(raw, mask)
				if errors.Is(err, errDuplicateKey) {
					call.Arguments = "null"
				} else if err != nil {
					return llm.Message{}, err
				} else {
					call.Arguments = string(masked)
				}
			}
			if t.a.tool(call.Name) == nil {
				// 未知名称仍能以错误结果返回给模型。
				call.Name = "unknown_tool"
			}
			part.ToolCall = &call
		case part.Thinking != nil:
			if partial {
				continue
			}
			text, err := mask(part.Thinking.Text)
			if err != nil {
				return llm.Message{}, err
			}
			if text != part.Thinking.Text {
				// 改过的思考文本不能继续使用原签名。
				continue
			}
		case part.ToolResult != nil:
			continue
		default:
			if partial {
				// 部分回答只保留已发布的整句，避免回显未完成的占位符。
				continue
			}
			text, err := mask(part.Text)
			if err != nil {
				return llm.Message{}, err
			}
			part.Text = text
		}
		parts = append(parts, part)
	}
	message.Parts = parts
	message.Event = nil
	return message, nil
}

func toolCalls(message llm.Message) []llm.ToolCall {
	var calls []llm.ToolCall
	for _, part := range message.Parts {
		if part.ToolCall != nil {
			calls = append(calls, *part.ToolCall)
		}
	}
	return calls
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
			if err := m.insertCompaction(compaction); err != nil {
				return err
			}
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
