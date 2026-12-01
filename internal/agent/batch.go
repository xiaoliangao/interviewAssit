package agent

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"sync"
	"unicode/utf8"

	"cv/internal/llm"
	"cv/internal/store"
	"cv/internal/store/sqlitegen"
)

type batchCall struct {
	call    llm.ToolCall
	entry   *tool
	startID int64
	done    bool
	result  toolOutput
	err     error
	state   string
}

type batch struct {
	responseID int64
	calls      []batchCall
}

func loadBatch(rows []sqlitegen.ConversationItem, responseID int64) (batch, error) {
	b := batch{responseID: responseID}
	index := map[string]int{}
	for _, row := range rows {
		if row.ID == responseID {
			var assistant llm.Message
			if err := json.Unmarshal([]byte(row.Content), &assistant); err != nil {
				return b, err
			}
			for _, call := range toolCalls(assistant) {
				index[call.ID] = len(b.calls)
				b.calls = append(b.calls, batchCall{call: call})
			}
			continue
		}
		if row.Kind != "tool" || row.ID < responseID {
			continue
		}
		meta := metadata(row)
		i, ok := index[meta.CallID]
		if !ok || meta.ResponseID != responseID {
			continue
		}
		if meta.Journal {
			b.calls[i].startID = row.ID
		} else {
			b.calls[i].done = true
		}
	}
	return b, nil
}

func (t *turn) executeBatch(ctx context.Context) error {
	session, err := t.a.deps.Caller.Session(ctx, scope(t.p.ConversationID))
	if err != nil {
		return err
	}
	t.session = session
	h, err := t.a.history(ctx, t.p.ConversationID)
	if err != nil {
		return err
	}
	b, err := loadBatch(h.branch, t.p.ResponseID)
	if err != nil {
		return err
	}
	parallel, end := true, false
	for i := range b.calls {
		call := &b.calls[i]
		call.entry = t.a.tool(call.call.Name)
		if call.entry != nil {
			parallel = parallel && call.entry.parallel
			end = end || call.entry.end
		}
	}
	if parallel {
		if err := t.runCalls(ctx, b, 0, len(b.calls)); err != nil {
			return err
		}
	} else {
		for i := range b.calls {
			if err := t.runCalls(ctx, b, i, i+1); err != nil {
				return err
			}
		}
	}
	// 提卡片的工具只有真提出了卡片才结束本轮（12-01 改）：全都失败时再请求一次，让助手说明原因或改正，
	// 不然界面上只剩一个「✕ 提修改」、没有回答。崩溃后续跑时已做完的调用不知成败，照旧算结束
	end = false
	for _, call := range b.calls {
		if call.entry != nil && call.entry.end && (call.state == "done" || (call.done && call.state == "")) {
			end = true
		}
	}
	return t.change(ctx, func(m *mutation) error {
		rows, err := m.q.AgentItems(ctx, m.c.ID)
		if err != nil {
			return err
		}
		current := inspectHistory(rows, m.c.LeafID.Int64)
		switch {
		case t.p.AfterBatch == phaseRetry:
			t.p.Phase = phaseRetry
		case t.p.AfterBatch != "":
			return t.finish(m, t.p.AfterBatch, statusStopped)
		case current.waitingBackground() || (end && current.waitingProposals()):
			return t.finish(m, "", statusWaiting)
		case end:
			return t.finish(m, "", statusDone)
		case t.p.ToolCalls >= maxToolCalls:
			return t.finish(m, toolsNotice, statusStopped)
		default:
			t.p.Phase = phaseAfterTools
		}
		return m.checkpoint(t.task.ID, t.p)
	})
}

func (t *turn) runCalls(ctx context.Context, b batch, start, end int) error {
	args := make([]json.RawMessage, end-start)
	for i := start; i < end; i++ {
		call := &b.calls[i]
		switch {
		case call.done:
			continue
		case i >= t.p.AllowedCalls && (t.p.AfterBatch != "" || t.p.ToolCalls < maxToolCalls):
			call.state = "interrupted"
		case i >= t.p.AllowedCalls:
			call.err = errors.New("本轮已达到 20 次工具调用上限")
		case call.entry == nil:
			call.err = errors.New("没有这个工具")
		case call.startID != 0 && !call.entry.rerun:
			call.state = "interrupted"
		default:
			args[i-start], call.err = call.entry.prepare(ctx, json.RawMessage(call.call.Arguments), t.session)
		}
	}
	if err := t.change(ctx, func(m *mutation) error {
		inserted := false
		for i := start; i < end; i++ {
			call := &b.calls[i]
			if args[i-start] == nil || call.startID != 0 {
				continue
			}
			meta := itemMeta{Journal: true, ResponseID: b.responseID, CallID: call.call.ID}
			message := llm.Message{Role: llm.RoleAssistant, Parts: []llm.Part{{ToolCall: &call.call}}}
			item, err := m.insert("tool", message, meta, "", "started", "")
			if err != nil {
				return err
			}
			call.startID = item.ID
			inserted = true
		}
		if inserted {
			return m.update(statusActive, false)
		}
		return nil
	}); err != nil {
		return err
	}
	var hasCalls bool
	for _, raw := range args {
		hasCalls = hasCalls || raw != nil
	}
	if hasCalls {
		if err := t.fault("agent.tool_started"); err != nil {
			return err
		}
	}
	var running sync.WaitGroup
	for i := start; i < end; i++ {
		if args[i-start] == nil {
			continue
		}
		call := &b.calls[i]
		input := invocation{
			ConversationID: t.p.ConversationID, CallKey: fmt.Sprintf("agent:tool:%d:%d:%s", t.p.ConversationID, b.responseID, call.call.ID),
			Args: args[i-start], UserItemID: t.p.UserItemID,
			TaskID: t.task.ID, TraceID: t.task.TraceID,
		}
		running.Go(func() { call.result, call.err = call.entry.run(ctx, t.a, input) })
	}
	running.Wait()
	if ctx.Err() != nil {
		return ctx.Err()
	}
	for i := start; i < end; i++ {
		call := &b.calls[i]
		if call.done {
			continue
		}
		if call.err != nil {
			call.state = "error"
			call.result = toolOutput{Text: call.err.Error()}
		}
		if call.state == "interrupted" {
			call.result = toolOutput{Text: "工具调用已中断。"}
		}
		if call.state == "" {
			call.state = "done"
		}
		masked, err := t.session.Mask(ctx, call.result.Text)
		if err != nil {
			return err
		}
		call.result.Text = masked
		if call.result.MemoryUpdate != nil {
			update := call.result.MemoryUpdate
			update.Text, err = t.session.Mask(ctx, update.Text)
			if err != nil {
				return err
			}
		}
		if len(call.result.MemoryVersionIDs) != 0 && len(call.result.Data) != 0 {
			call.result.Data, err = transformJSON(call.result.Data, func(text string) (string, error) {
				return t.session.Mask(ctx, text)
			})
			if err != nil {
				return err
			}
		}
	}
	return t.change(ctx, func(m *mutation) error {
		changed := false
		for i := start; i < end; i++ {
			call := &b.calls[i]
			if call.done {
				continue
			}
			if err := appendToolResult(m, b.responseID, i, call); err != nil {
				return err
			}
			changed = true
		}
		if changed {
			return m.update(statusActive, false)
		}
		return nil
	})
}

func appendToolResult(m *mutation, responseID int64, index int, call *batchCall) error {
	raw := call.result.Text
	meta := itemMeta{ResponseID: responseID, CallID: call.call.ID, FullText: raw, Data: call.result.Data,
		ProposalID: call.result.ProposalID, MemoryVersionIDs: call.result.MemoryVersionIDs}
	text := raw
	if call.result.Background != nil {
		spec := *call.result.Background
		spec.IdempotencyKey = fmt.Sprintf("agent:background:%d:%d:%s", m.c.ID, responseID, call.call.ID)
		task, err := m.a.deps.Queue.EnqueueTx(m.ctx, m.tx, spec)
		if err != nil {
			return err
		}
		meta.BackgroundTaskID = task.ID
		m.changes = append(m.changes, store.Change{Table: "tasks", ID: task.ID})
		if text == "" {
			text = fmt.Sprintf("后台任务 #%d 已排队。", task.ID)
			meta.FullText = text
		}
	}
	if utf8.RuneCountInString(text) > 4000 {
		meta.Reference = fmt.Sprintf("%d.%d", responseID, index+1)
		text = truncateResult(text, meta.Reference)
	}
	if call.startID != 0 {
		if err := m.q.AgentToolState(m.ctx, sqlitegen.AgentToolStateParams{
			ID: call.startID, State: nullString(call.state),
		}); err != nil {
			return err
		}
		m.changes = append(m.changes, store.Change{Table: "conversation_items", ID: call.startID})
	}
	message := llm.Message{Role: llm.RoleTool, Parts: []llm.Part{{ToolResult: &llm.ToolResult{
		CallID: call.call.ID, Text: text, IsError: call.state != "done",
	}}}}
	if _, err := m.insert("tool", message, meta, "", call.state, ""); err != nil {
		return err
	}
	if update := call.result.MemoryUpdate; update != nil {
		meta := itemMeta{Status: update.Status}
		if update.VersionID != 0 {
			meta.MemoryVersionIDs = []int64{update.VersionID}
		}
		_, err := m.insert("memory_update", notice(update.Text), meta, "", "", "")
		return err
	}
	return nil
}

func truncateResult(text, reference string) string {
	runes := []rune(text)
	suffix := []rune("…（全文引用 #" + reference + "）")
	prefix := string(runes[:4000-len(suffix)])
	if begin := strings.LastIndex(prefix, "⟦"); begin > strings.LastIndex(prefix, "⟧") {
		prefix = prefix[:begin]
	}
	return prefix + string(suffix)
}

func interruptBatch(m *mutation, responseID int64) error {
	if responseID == 0 {
		return nil
	}
	rows, err := m.q.AgentItems(m.ctx, m.c.ID)
	if err != nil {
		return err
	}
	b, err := loadBatch(inspectHistory(rows, m.c.LeafID.Int64).branch, responseID)
	if err != nil {
		return err
	}
	for i, call := range b.calls {
		if call.done {
			continue
		}
		call.result = toolOutput{Text: "工具调用已中断。"}
		call.state = "interrupted"
		if err := appendToolResult(m, responseID, i, &call); err != nil {
			return err
		}
	}
	return nil
}

type StopResult struct {
	Pending []SendRequest `json:"pending"`
}

func (a *Agent) Stop(ctx context.Context, id int64) (StopResult, error) {
	stopped := StopResult{Pending: []SendRequest{}}
	session, err := a.deps.Caller.Session(ctx, scope(id))
	if err != nil {
		return stopped, err
	}
	var taskID int64
	err = a.mutate(ctx, id, session, func(m *mutation) error {
		if m.c.Status != statusActive && m.c.Status != statusWaiting && len(m.inbox) == 0 {
			return nil
		}
		row, err := m.latestTurn()
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		taskID = row.ID
		var progress turnProgress
		if row.ID != 0 {
			if err := json.Unmarshal([]byte(row.Params), &progress); err != nil {
				return err
			}
		}
		if err := interruptBatch(m, progress.ResponseID); err != nil {
			return err
		}
		rows, err := m.q.AgentItems(ctx, id)
		if err != nil {
			return err
		}
		for _, pending := range m.inbox {
			blocks, err := pendingExternal(rows, pending.ExternalID)
			if err != nil {
				return err
			}
			stopped.Pending = append(stopped.Pending, SendRequest{ClientID: pending.ClientID, Mode: pending.Mode, Text: pending.Text,
				External: blocks})
			if _, err := m.insert("event", notice(""), itemMeta{Withdrawn: true}, "", "", pending.ClientID); err != nil {
				return err
			}
		}
		m.inbox = nil
		if _, err := m.insert("event", notice("你已停止助手。"), itemMeta{RequestID: progress.RequestID}, "", "", ""); err != nil {
			return err
		}
		if taskID != 0 && m.c.Status == statusActive && a.deps.Extractor != nil {
			if err := m.q.AgentMarkExtractionPending(ctx, sqlitegen.AgentMarkExtractionPendingParams{
				ID: taskID, ExtractAt: a.deps.Now().Add(extractionIdle).UnixMilli(),
			}); err != nil {
				return err
			}
		}
		return m.update(statusStopped, true)
	})
	if err != nil || taskID == 0 {
		return stopped, err
	}
	a.mu.Lock()
	if current := a.cancel[taskID]; current != nil {
		current.cancel()
	}
	a.mu.Unlock()
	if err := a.deps.Queue.Cancel(ctx, taskID); err != nil && !errors.Is(err, sql.ErrNoRows) {
		return stopped, err
	}
	if a.deps.Extractor != nil {
		if err := a.scheduleFinishedExtractions(ctx); err != nil {
			return stopped, err
		}
	}
	if fresh, err := a.deps.Caller.Session(ctx, scope(id)); err == nil {
		session = fresh
	}
	for i := range stopped.Pending {
		stopped.Pending[i].Text, _ = session.Restore(stopped.Pending[i].Text)
	}
	return stopped, nil
}

func (a *Agent) backgroundCompleted(ctx context.Context) error {
	var finishes []sqlitegen.AgentFinishedBackgroundRow
	if err := a.read(ctx, func(q *sqlitegen.Queries) error {
		var err error
		finishes, err = q.AgentFinishedBackground(ctx)
		return err
	}); err != nil {
		return err
	}
	for _, finished := range finishes {
		task, err := a.deps.DB.TaskByID(ctx, finished.ID)
		if err != nil {
			return err
		}
		text := fmt.Sprintf("后台任务 #%d 已完成。", finished.ID)
		if task.State == "canceled" {
			text = fmt.Sprintf("后台任务 #%d 已取消。", finished.ID)
		}
		err = a.mutate(ctx, finished.ConversationID, nil, func(m *mutation) error {
			if m.c.Status == statusActive {
				// 让工具批先落定等待状态，再写完成事件和后续任务。
				return nil
			}
			key := fmt.Sprintf("agent:background:%d", finished.ID)
			seen, err := m.hasClient(key)
			if err != nil || seen {
				return err
			}
			records, err := m.q.AgentItems(ctx, m.c.ID)
			if err != nil {
				return err
			}
			h := inspectHistory(records, m.c.LeafID.Int64)
			// 只有当前分支的任务可以让助手继续。
			resume := m.c.Status == statusWaiting && h.background[finished.ID] && len(h.background) == 1 && !h.waitingProposals()
			if _, err = m.insert("event", notice(text), itemMeta{BackgroundTaskID: finished.ID, Status: task.State}, "", "", key); err != nil {
				return err
			}
			if resume {
				_, err := m.startTurn(fmt.Sprintf("background:%d", finished.ID))
				return err
			}
			return m.update(m.c.Status, false)
		})
		if errors.Is(err, sql.ErrNoRows) {
			continue // 读取任务结果后，对话可能已经被删除。
		}
		if err != nil {
			return err
		}
	}
	return nil
}
