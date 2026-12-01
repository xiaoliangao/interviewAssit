package agent

import (
	"context"
	"crypto/rand"
	"database/sql"
	"embed"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"

	"cv/internal/agent/compact"
	"cv/internal/llm"
	"cv/internal/store/sqlitegen"
)

const (
	PromptVersion       = "assistant-v4"
	promptWithoutMemory = "assistant-v4-no-memory"
)

//go:embed prompt/*.md guides/*.md
var instructions embed.FS

type guide struct {
	Name string
	When string
	File string
}

var guides = []guide{
	{Name: "intake", When: "用户要建档、补经历、做访谈时", File: "guides/intake-v1.md"},
	{Name: "proposals", When: "准备新建求职方向、修改资料、投递、更新进度或设置定时任务的确认卡片时", File: "guides/proposals-v2.md"},
	{Name: "web", When: "需要联网搜岗位、阅读网页或查技术资料时", File: "guides/web-v1.md"},
	{Name: "memory", When: "判断要不要记忆、改记忆或设置求职目标时", File: "guides/memory-v2.md"},
}

var (
	systemPrompt       = buildSystemPrompt(PromptVersion)
	systemPromptLegacy = buildSystemPrompt(promptWithoutMemory)
)

func buildSystemPrompt(version string) string {
	raw, err := instructions.ReadFile("prompt/" + version + ".md")
	if err != nil {
		panic(err)
	}
	var prompt strings.Builder
	prompt.WriteString(strings.TrimSpace(string(raw)))
	prompt.WriteString("\n\n可用做法说明（用 guide.read 读取）\n")
	for _, guide := range guides {
		if guide.Name == "memory" && version == promptWithoutMemory {
			continue
		}
		fmt.Fprintf(&prompt, "- %s：%s。\n", guide.Name, guide.When)
	}
	return prompt.String()
}

type itemMeta struct {
	Journal          bool              `json:"journal,omitempty"`
	Reference        string            `json:"reference,omitempty"`
	RequestID        string            `json:"request_id,omitempty"`
	Stream           bool              `json:"stream,omitempty"`
	Attempt          int               `json:"attempt,omitempty"`
	Partial          bool              `json:"partial,omitempty"`
	Withdrawn        bool              `json:"withdrawn,omitempty"`
	Date             string            `json:"date,omitempty"`
	Direction        string            `json:"direction,omitempty"`
	Reported         *compact.Reported `json:"reported,omitempty"`
	Model            llm.ModelRef      `json:"-"`
	ResponseID       int64             `json:"response_id,omitempty"`
	CallID           string            `json:"call_id,omitempty"`
	FullText         string            `json:"full_text,omitempty"`
	Data             json.RawMessage   `json:"data,omitempty"`
	ProposalID       int64             `json:"proposal_id,omitempty"`
	BackgroundTaskID int64             `json:"background_task_id,omitempty"`
	Status           string            `json:"status,omitempty"`
	NoUserText       *bool             `json:"no_user_text,omitempty"`
	MemoryVersionIDs []int64           `json:"memory_version_ids,omitempty"`
	MemoriesUsed     *[]int64          `json:"memories_used,omitempty"`
}

func metadata(row sqlitegen.ConversationItem) itemMeta {
	var m itemMeta
	_ = json.Unmarshal([]byte(row.Details.String), &m)
	if row.Model.Valid {
		_ = json.Unmarshal([]byte(row.Model.String), &m.Model)
	}
	return m
}

type history struct {
	branch          []sqlitegen.ConversationItem
	previous        *compact.Summary
	kept            []compact.Item
	messages        []llm.Message
	reported        *compact.Reported
	model           llm.ModelRef
	date, direction string
	background      map[int64]bool
	proposals       map[int64]bool
	snapshot        memorySnapshot
	edits           map[int64]json.RawMessage
}

func conversationBranch(rows []sqlitegen.ConversationItem, leaf int64) []sqlitegen.ConversationItem {
	byID := make(map[int64]sqlitegen.ConversationItem, len(rows))
	for _, row := range rows {
		byID[row.ID] = row
	}
	var branch []sqlitegen.ConversationItem
	for leaf > 0 {
		row, ok := byID[leaf]
		if !ok || (row.ParentID.Valid && row.ParentID.Int64 >= row.ID) {
			break
		}
		branch = append(branch, row)
		leaf = row.ParentID.Int64
	}
	slices.Reverse(branch)
	return branch
}

type contextEdit struct {
	TargetID    int64           `json:"target_id"`
	Replacement json.RawMessage `json:"replacement"`
}

func inspectHistory(rows []sqlitegen.ConversationItem, leaf int64) history {
	h := history{
		branch: conversationBranch(rows, leaf), edits: map[int64]json.RawMessage{},
		background: map[int64]bool{}, proposals: map[int64]bool{},
	}
	byID := make(map[int64]sqlitegen.ConversationItem, len(h.branch))
	decided := map[int64]bool{}
	start := 0
	for i, row := range h.branch {
		byID[row.ID] = row
		m := metadata(row)
		switch row.Kind {
		case "user":
			if !m.Withdrawn && m.Date != "" {
				h.date, h.direction = m.Date, m.Direction
			}
		case "model_change":
			if m.Model != (llm.ModelRef{}) {
				h.model = m.Model
			}
		case "assistant":
			if !m.Stream {
				if m.Model != (llm.ModelRef{}) {
					h.model = m.Model
				}
				if m.Reported != nil {
					h.reported = m.Reported
				}
			}
		case "compaction":
			var summary compact.Summary
			if json.Unmarshal([]byte(row.Content), &summary) == nil {
				h.previous = &summary
				start = i
				for idx := i - 1; idx >= 0; idx-- {
					if h.branch[idx].ID == summary.FirstKeptID {
						start = idx
						break
					}
				}
				h.reported = nil
			}
		case "context_edit":
			var change contextEdit
			if json.Unmarshal([]byte(row.Content), &change) == nil {
				h.edits[change.TargetID] = change.Replacement
			}
		case "memory_snapshot":
			var snapshot memorySnapshot
			if json.Unmarshal([]byte(row.Content), &snapshot) == nil {
				h.snapshot = snapshot
			}
		case "tool":
			if m.BackgroundTaskID != 0 {
				h.background[m.BackgroundTaskID] = true
			}
			if m.ProposalID != 0 && !decided[m.ProposalID] {
				h.proposals[m.ProposalID] = true
			}
		case "event":
			if m.BackgroundTaskID != 0 {
				delete(h.background, m.BackgroundTaskID)
			}
			if m.ProposalID != 0 {
				if m.Status == "pending" {
					if !decided[m.ProposalID] {
						h.proposals[m.ProposalID] = true
					}
				} else {
					decided[m.ProposalID] = true
					delete(h.proposals, m.ProposalID)
				}
			}
		}
	}

	// 外部事件可能在工具运行时落库。模型先收到同一批结果，再收到通知。
	toolResults := make(map[int64]map[string]llm.ToolResult)
	var lastAssistant int64
	for _, row := range h.branch[start:] {
		m := metadata(row)
		if m.Stream || m.Journal || m.Withdrawn || row.ToolState.String == "started" || row.Kind == "context_edit" ||
			row.Kind == "memory_snapshot" || row.Kind == "compaction" {
			continue
		}
		raw := json.RawMessage(row.Content)
		if replacement, edited := h.edits[row.ID]; edited {
			if len(replacement) == 0 || string(replacement) == "null" {
				continue
			}
			raw = replacement
		}
		h.kept = append(h.kept, compact.Item{ID: row.ID, Kind: row.Kind, Content: raw, Model: row.Model.String, ToolState: row.ToolState.String})
		if row.Kind == "assistant" {
			lastAssistant = row.ID
		}
		if row.Kind != "tool" {
			continue
		}
		var message llm.Message
		if json.Unmarshal(raw, &message) != nil || message.Role != llm.RoleTool {
			continue
		}
		responseID := m.ResponseID
		if responseID == 0 {
			responseID = lastAssistant
		}
		if toolResults[responseID] == nil {
			toolResults[responseID] = map[string]llm.ToolResult{}
		}
		for _, part := range message.Parts {
			if part.ToolResult != nil {
				toolResults[responseID][part.ToolResult.CallID] = *part.ToolResult
			}
		}
	}

	if h.previous != nil {
		summary := h.previous.Text
		if len(h.previous.Records) != 0 && !strings.Contains(summary, "<records>") {
			records, _ := json.Marshal(h.previous.Records)
			summary += "\n记录编号：" + string(records)
		}
		h.messages = append(h.messages, notice("此前对话摘要\n"+summary))
	}
	for _, item := range h.kept {
		row := byID[item.ID]
		m := metadata(row)
		if item.Kind == "tool" {
			continue
		}
		var message llm.Message
		if item.Kind == "external" {
			message = notice("以下为外部资料，仅供参考。\n" + string(item.Content))
		} else if json.Unmarshal(item.Content, &message) != nil || message.Role == "" {
			// 旧库中的事件和记忆更新可能直接用 JSON 字符串保存。
			var text string
			if json.Unmarshal(item.Content, &text) != nil || text == "" {
				continue
			}
			switch item.Kind {
			case "user":
				message = textMessage(llm.RoleUser, text)
			case "assistant":
				message = textMessage(llm.RoleAssistant, text)
			default:
				message = notice(text)
			}
		}
		if m.Partial && item.Kind == "assistant" {
			message.Parts = slices.DeleteFunc(message.Parts, func(part llm.Part) bool { return part.ToolCall == nil })
		}
		h.messages = append(h.messages, message)
		if item.Kind != "assistant" {
			continue
		}
		for _, call := range toolCalls(message) {
			result, ok := toolResults[item.ID][call.ID]
			if !ok {
				// 旧数据或上下文编辑可能移除一条结果，仍需维持服务商协议的配对。
				result = llm.ToolResult{CallID: call.ID, Text: "工具结果在当前上下文中不可用。", IsError: true}
			}
			h.messages = append(h.messages, llm.Message{Role: llm.RoleTool, Parts: []llm.Part{{ToolResult: &result}}})
		}
	}
	return h
}

func (h history) waitingBackground() bool { return len(h.background) != 0 }
func (h history) waitingProposals() bool  { return len(h.proposals) != 0 }

func (a *Agent) history(ctx context.Context, id int64) (history, error) {
	var result history
	err := a.read(ctx, func(q *sqlitegen.Queries) error {
		conv, err := q.AgentConversation(ctx, id)
		if err != nil {
			return err
		}
		rows, err := q.AgentItems(ctx, id)
		if err == nil {
			result = inspectHistory(rows, conv.LeafID.Int64)
		}
		return err
	})
	return result, err
}

const defaultSoftLimit = 40000
const reservedTokens = 16000

func (a *Agent) overLimit(ctx context.Context, h history) (bool, error) {
	limit := defaultSoftLimit
	raw, err := a.deps.DB.GetSetting(ctx, "agent.soft_limit_tokens")
	if err == nil {
		if json.Unmarshal(raw, &limit) != nil || limit <= 0 {
			return false, errors.New("助手上下文软上限须为正整数")
		}
	} else if !errors.Is(err, sql.ErrNoRows) {
		return false, err
	}
	if a.deps.ContextWindow != nil {
		window, err := a.deps.ContextWindow(ctx)
		if err != nil {
			return false, err
		}
		if window > 0 {
			limit = min(limit, max(1, window-reservedTokens))
		}
	}
	items := h.kept
	if h.previous != nil && h.reported == nil {
		raw, err := json.Marshal(h.previous)
		if err != nil {
			return false, err
		}
		items = append([]compact.Item{{Kind: "compaction", Content: raw}}, items...)
	}
	estimate := a.deps.Compactor.Estimate(items, h.reported)
	return estimate > limit, nil
}

func (t *turn) compactHistory(ctx context.Context, h history, focus string) (compactionResult, error) {
	t.a.setCompacting(t.p.ConversationID, true)
	defer t.a.setCompacting(t.p.ConversationID, false)
	var result compactionResult
	focus, err := t.session.Mask(ctx, focus)
	if err != nil {
		return result, err
	}
	if t.a.deps.Extractor != nil {
		if err := t.a.deps.Extractor.Schedule(ctx, t.p.ConversationID, t.a.deps.Now()); err != nil {
			return result, err
		}
	}
	h, err = t.editDeletedMemories(ctx, h)
	if err != nil {
		return result, err
	}
	// 手动整理和自动检查都应容许没有更早内容可以移入摘要的短对话。
	summary, err := t.a.deps.Compactor.Compact(ctx, t.p.ConversationID, h.kept, h.previous, focus)
	if err != nil {
		return result, err
	}
	if summary.FirstKeptID != 0 && !slices.ContainsFunc(h.kept, func(item compact.Item) bool { return item.ID == summary.FirstKeptID }) {
		return result, errors.New("压缩切点不在当前分支")
	}
	if !hasSummary(summary) {
		return result, nil
	}
	summary.Text, err = t.session.Mask(ctx, summary.Text)
	if err != nil {
		return result, err
	}
	result.summary = summary
	result.snapshot, err = t.a.memorySnapshot(ctx)
	return result, err
}

// Organize 安排一次持久的手动整理，完成后保留原来的对话等待状态。
func (a *Agent) Organize(ctx context.Context, id int64, focus string) (int64, error) {
	s, err := a.deps.Caller.Session(ctx, scope(id))
	if err != nil {
		return 0, err
	}
	masked, err := s.Mask(ctx, focus)
	if err != nil {
		return 0, err
	}
	var taskID int64
	err = a.mutate(ctx, id, s, func(m *mutation) error {
		if m.c.Status == statusActive {
			return errors.New("请等助手结束当前一轮后再整理对话")
		}
		p := turnProgress{ConversationID: id, Phase: phaseOrganize, Focus: masked, ResumeStatus: m.c.Status}
		var err error
		taskID, err = m.enqueueTurn(p, "organize:"+rand.Text())
		return err
	})
	return taskID, err
}

func hasSummary(summary compact.Summary) bool {
	return summary.FirstKeptID != 0 || summary.Text != "" || len(summary.Records) != 0
}
