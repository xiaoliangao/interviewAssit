package agent

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"sync"
	"time"

	"cv/internal/agent/compact"
	"cv/internal/core/llmcall"
	"cv/internal/core/proposals"
	"cv/internal/jobs"
	"cv/internal/llm"
	"cv/internal/llm/redact"
	"cv/internal/memory"
	"cv/internal/store"
	"cv/internal/store/sqlitegen"
	"cv/internal/tasks"
)

const TurnKind = "agent_turn"

const (
	EventSentence = "agent:sentence"
	EventItem     = "agent:item"
	EventStatus   = "agent:status"

	statusActive  = "active"
	statusWaiting = "waiting"
	statusDone    = "done"
	statusStopped = "stopped"
)

type Deps struct {
	Shielded  func(context.Context) bool
	DB        *store.DB
	Queue     *tasks.Queue
	Caller    llmcall.Caller
	Compactor compact.Compactor
	Proposals proposals.Creator
	Publish   func(name string, payload any)
	Log       func(ctx context.Context, traceID string, level slog.Level, message string) error
	Now       func() time.Time
	Fault     func(point string, task tasks.Task) error

	// ContextWindow 返回当前助手路由可用的上下文窗口。未知时返回 0。
	ContextWindow func(context.Context) (int, error)
	// Direction 返回当前求职方向的显示名称。没有方向时返回空字符串。
	Direction func(context.Context) (string, error)
	Memory    memory.Store
	Extractor memory.Extractor
	Web       WebTools
	Library   LibraryTools
	JobScorer jobs.Scorer

	Ability         AbilityReader
	Recommendations RecommendationReader
	Registry        redact.Registry

	// CurrentTarget 返回当前求职方向编号。没有方向时返回 0。
	CurrentTarget        func(context.Context) (int64, error)
	HasMainModel         func(context.Context) (bool, error)
	Applications         ApplicationTools
	EnqueueGreetingDraft func(context.Context, GreetingRequest, string) (int64, error)
}

type Agent struct {
	deps  Deps
	tools []tool

	mu     sync.Mutex
	cancel map[int64]*runningTurn
	// compacting：正在压缩的对话（12-01 加），界面据此显示「正在整理较早的对话」；只在内存里，重启就没了
	compacting map[int64]int
}

func New(deps Deps) (*Agent, error) {
	if deps.DB == nil || deps.Queue == nil || deps.Caller == nil || deps.Compactor == nil || deps.Proposals == nil {
		return nil, errors.New("助手需要数据库、任务队列、模型调用、压缩和确认卡片")
	}
	if deps.Now == nil {
		deps.Now = time.Now
	}
	tools := toolTable
	if deps.Library != nil {
		tools = buildToolTable(true)
	}
	agent := &Agent{deps: deps, tools: tools, cancel: make(map[int64]*runningTurn), compacting: make(map[int64]int)}
	deps.Queue.Register(TurnKind, agent.run)
	deps.Queue.Register(titleKind, agent.runTitle)
	deps.Queue.Register(suggestionsKind, agent.runSuggestions)
	if deps.Extractor != nil {
		deps.Queue.ObserveCompletion(agent.scheduleFinishedExtractions)
	}
	deps.Queue.ObserveCompletion(agent.backgroundCompleted)
	return agent, nil
}

type Conversation struct {
	ID           int64  `json:"id"`
	Title        string `json:"title"`
	Status       string `json:"status"`
	LeafID       int64  `json:"leaf_id"`
	PendingCount int    `json:"pending_count"`
	MemoryOptOut bool   `json:"memory_opt_out"`
	CreatedAt    int64  `json:"created_at"`
	UpdatedAt    int64  `json:"updated_at"`
}

type Item struct {
	ID             int64           `json:"id"`
	ConversationID int64           `json:"conversation_id"`
	ParentID       int64           `json:"parent_id,omitempty"`
	Kind           string          `json:"kind"`
	Content        json.RawMessage `json:"content"`
	Details        json.RawMessage `json:"details"`
	Model          string          `json:"model,omitempty"`
	ToolState      string          `json:"tool_state,omitempty"`
	ClientID       string          `json:"client_id,omitempty"`
	CreatedAt      int64           `json:"created_at"`
}

type ConversationView struct {
	Conversation Conversation `json:"conversation"`
	Items        []Item       `json:"items"`
	// Compacting：正在把较早的对话总结成摘要（自动压缩或「整理对话」）
	Compacting bool `json:"compacting,omitempty"`
}

// setCompacting 记下这段对话开始或结束压缩，并通知界面重取
func (a *Agent) setCompacting(id int64, on bool) {
	a.mu.Lock()
	if on {
		a.compacting[id]++
	} else if a.compacting[id]--; a.compacting[id] <= 0 {
		delete(a.compacting, id)
	}
	a.mu.Unlock()
	a.deps.DB.Notify(store.Change{Table: "conversations", ID: id})
}

func (a *Agent) isCompacting(id int64) bool {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.compacting[id] > 0
}

type SendMode string

const (
	SendMessage SendMode = "send"
	Append      SendMode = "append"
	Interrupt   SendMode = "interrupt"
)

type SendRequest struct {
	External []ExternalBlock `json:"external,omitempty"`
	ClientID string          `json:"client_id"`
	Mode     SendMode        `json:"mode"`
	Text     string          `json:"text"`
}

type SendResult struct {
	TaskID    int64 `json:"task_id,omitempty"`
	Duplicate bool  `json:"duplicate"`
}

type SentenceEvent struct {
	ConversationID int64        `json:"conversation_id"`
	ItemID         int64        `json:"item_id"`
	RequestID      string       `json:"request_id"`
	Attempt        int          `json:"attempt"`
	Model          llm.ModelRef `json:"model"`
	Text           string       `json:"text"`
}

type inboxMessage struct {
	ExternalID int64    `json:"external_id,omitempty"`
	ClientID   string   `json:"client_id"`
	Mode       SendMode `json:"mode"`
	Text       string   `json:"text"`
}

type mutation struct {
	a       *Agent
	ctx     context.Context
	tx      *sql.Tx
	q       *sqlitegen.Queries
	c       sqlitegen.Conversation
	inbox   []inboxMessage
	changes []store.Change
	items   []sqlitegen.ConversationItem
	status  bool
}

func (a *Agent) read(ctx context.Context, fn func(*sqlitegen.Queries) error) error {
	return a.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error {
		return fn(sqlitegen.New(tx))
	})
}

func (a *Agent) mutate(ctx context.Context, id int64, s *redact.Session, fn func(*mutation) error) error {
	m := &mutation{a: a, ctx: ctx}
	err := a.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		m.tx, m.q = tx, sqlitegen.New(tx)
		var err error
		m.c, err = m.q.AgentConversation(ctx, id)
		if err != nil {
			return nil, err
		}
		if err := json.Unmarshal([]byte(m.c.Inbox), &m.inbox); err != nil {
			return nil, err
		}
		if err := fn(m); err != nil {
			return nil, err
		}
		return m.changes, nil
	})
	if err == nil && a.deps.Publish != nil {
		for _, row := range m.items {
			if row.Kind == "user" {
				if fresh, err := a.deps.Caller.Session(ctx, scope(id)); err == nil {
					s = fresh
				}
				break
			}
		}
		for _, row := range m.items {
			a.deps.Publish(EventItem, viewItem(row, s))
		}
		if m.status {
			a.deps.Publish(EventStatus, viewConversation(m.c))
		}
	}
	return err
}

func (m *mutation) update(status string, notify bool) error {
	inbox := m.inbox
	if inbox == nil {
		inbox = []inboxMessage{}
	}
	raw, err := json.Marshal(inbox)
	if err != nil {
		return err
	}
	m.c, err = m.q.AgentUpdateConversation(m.ctx, sqlitegen.AgentUpdateConversationParams{
		ID: m.c.ID, Status: status, LeafID: m.c.LeafID, Inbox: string(raw), UpdatedAt: m.a.deps.Now().UnixMilli(),
	})
	if err == nil {
		m.status = m.status || notify
		m.conversationChanged()
	}
	return err
}

func (m *mutation) conversationChanged() {
	m.changes = append(m.changes, store.Change{Table: "conversations", ID: m.c.ID})
}

func (m *mutation) insert(kind string, content, details any, model, state, clientID string) (sqlitegen.ConversationItem, error) {
	data, err := json.Marshal(content)
	if err != nil {
		return sqlitegen.ConversationItem{}, err
	}
	var detail sql.NullString
	if details != nil {
		raw, err := json.Marshal(details)
		if err != nil {
			return sqlitegen.ConversationItem{}, err
		}
		detail = nullString(string(raw))
	}
	row, err := m.q.AgentInsertItem(m.ctx, sqlitegen.AgentInsertItemParams{
		ConversationID: m.c.ID, ParentID: m.c.LeafID, Kind: kind, Content: string(data), Details: detail,
		Model: nullString(model), ToolState: nullString(state), ClientID: nullString(clientID),
		CreatedAt: m.a.deps.Now().UnixMilli(),
	})
	if err == nil {
		m.c.LeafID = sql.NullInt64{Int64: row.ID, Valid: true}
		m.items = append(m.items, row)
		m.changes = append(m.changes, store.Change{Table: "conversation_items", ID: row.ID})
	}
	return row, err
}

func nullString(value string) sql.NullString {
	return sql.NullString{String: value, Valid: value != ""}
}

func viewConversation(row sqlitegen.Conversation) Conversation {
	var inbox []json.RawMessage
	_ = json.Unmarshal([]byte(row.Inbox), &inbox)
	return Conversation{
		ID: row.ID, Title: row.Title, Status: row.Status, LeafID: row.LeafID.Int64, PendingCount: len(inbox),
		MemoryOptOut: row.MemoryOptOut != 0, CreatedAt: row.CreatedAt, UpdatedAt: row.UpdatedAt,
	}
}

func viewItem(row sqlitegen.ConversationItem, s *redact.Session) Item {
	raw := json.RawMessage(row.Content)
	if s != nil {
		restored, err := transformJSON(raw, func(text string) (string, error) {
			value, _ := s.Restore(text)
			return value, nil
		})
		if err == nil {
			raw = restored
		}
	}
	var details json.RawMessage
	if row.Details.Valid {
		details = json.RawMessage(row.Details.String)
	}
	return Item{
		ID: row.ID, ConversationID: row.ConversationID, ParentID: row.ParentID.Int64, Kind: row.Kind,
		Content: raw, Details: details, Model: row.Model.String, ToolState: row.ToolState.String,
		ClientID: row.ClientID.String, CreatedAt: row.CreatedAt,
	}
}

func scope(id int64) redact.Scope { return redact.Scope{Kind: redact.ScopeConversation, ID: id} }

func textMessage(role llm.Role, text string) llm.Message {
	return llm.Message{Role: role, Parts: []llm.Part{{Text: text}}}
}

func notice(text string) llm.Message {
	return llm.Message{Role: llm.RoleEvent, Event: &llm.ConversationEvent{Text: text}}
}

func (a *Agent) List(ctx context.Context) ([]Conversation, error) {
	result := []Conversation{}
	err := a.read(ctx, func(q *sqlitegen.Queries) error {
		rows, err := q.AgentConversations(ctx)
		for _, row := range rows {
			result = append(result, viewConversation(row))
		}
		return err
	})
	if err != nil {
		return result, err
	}
	for i := range result {
		c := &result[i]
		if !strings.Contains(c.Title, "⟦") {
			continue
		}
		session, err := a.deps.Caller.Session(ctx, scope(c.ID))
		if err != nil {
			return nil, err
		}
		c.Title, _ = session.Restore(c.Title)
	}
	return result, nil
}

func (a *Agent) Create(ctx context.Context, title string) (Conversation, error) {
	title = strings.TrimSpace(title)
	if title == "" {
		title = defaultTitle
	}
	var result Conversation
	snapshot, err := a.memorySnapshot(ctx)
	if err != nil {
		return result, err
	}
	err = a.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		row, err := sqlitegen.New(tx).AgentCreateConversation(ctx, sqlitegen.AgentCreateConversationParams{
			Title: title, NowMs: a.deps.Now().UnixMilli(),
		})
		if err != nil {
			return nil, err
		}
		m := mutation{a: a, ctx: ctx, q: sqlitegen.New(tx), c: row}
		if _, err := m.insert("memory_snapshot", snapshot, nil, "", "", ""); err != nil {
			return nil, err
		}
		if err := m.update(statusDone, true); err != nil {
			return nil, err
		}
		result = viewConversation(m.c)
		return m.changes, nil
	})
	if err == nil && a.deps.Publish != nil {
		a.deps.Publish(EventStatus, result)
	}
	return result, err
}

func (a *Agent) Show(ctx context.Context, id int64) (ConversationView, error) {
	view := ConversationView{Items: []Item{}}
	var rows []sqlitegen.ConversationItem
	err := a.read(ctx, func(q *sqlitegen.Queries) error {
		row, err := q.AgentConversation(ctx, id)
		if err != nil {
			return err
		}
		view.Conversation = viewConversation(row)
		rows, err = q.AgentItems(ctx, id)
		return err
	})
	if err != nil {
		return view, err
	}
	session, err := a.deps.Caller.Session(ctx, scope(id))
	if err != nil {
		return view, err
	}
	view.Conversation.Title, _ = session.Restore(view.Conversation.Title)
	view.Compacting = a.isCompacting(id)
	for _, row := range rows {
		if len(externalDetails(row).Blocks) != 0 {
			continue
		}
		view.Items = append(view.Items, viewItem(row, session))
	}
	return view, nil
}

func (a *Agent) Send(ctx context.Context, id int64, input SendRequest) (SendResult, error) {
	if err := a.checkShield(ctx); err != nil {
		return SendResult{}, err
	}
	input.ClientID = strings.TrimSpace(input.ClientID)
	if input.ClientID == "" || strings.HasPrefix(input.ClientID, "agent:") || len(input.ClientID) > 200 {
		return SendResult{}, errors.New("发送编号无效")
	}
	if strings.TrimSpace(input.Text) == "" && len(input.External) == 0 {
		return SendResult{}, errors.New("消息不能为空")
	}
	switch input.Mode {
	case "", SendMessage, Append, Interrupt:
	default:
		return SendResult{}, errors.New("消息发送方式无效")
	}
	session, err := a.deps.Caller.Session(ctx, scope(id))
	if err != nil {
		return SendResult{}, err
	}
	masked, err := session.Mask(ctx, input.Text)
	if err != nil {
		return SendResult{}, err
	}
	var result SendResult
	err = a.mutate(ctx, id, session, func(m *mutation) error {
		duplicate, err := m.hasClient(input.ClientID)
		if err != nil {
			return err
		}
		result.Duplicate = duplicate
		if duplicate {
			return nil
		}
		if m.c.Status == statusActive {
			if input.Mode != Interrupt {
				input.Mode = Append
			}
		} else {
			input.Mode = SendMessage
		}

		externalID, err := m.stageExternal(input.External)
		if err != nil {
			return err
		}
		m.inbox = append(m.inbox, inboxMessage{ClientID: input.ClientID, Mode: input.Mode, Text: masked,
			ExternalID: externalID})
		if m.c.Status == statusActive {
			turn, err := m.latestTurn()
			if err != nil {
				return err
			}
			result.TaskID = turn.ID
			return m.update(statusActive, true)
		}
		result.TaskID, err = m.startTurn("send:" + input.ClientID)
		return err
	})
	return result, err
}

func (m *mutation) hasClient(clientID string) (bool, error) {
	for _, pending := range m.inbox {
		if pending.ClientID == clientID {
			return true, nil
		}
	}
	_, err := m.q.AgentItemByClient(m.ctx, sqlitegen.AgentItemByClientParams{
		ConversationID: m.c.ID, ClientID: nullString(clientID),
	})
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	return err == nil, err
}

func (m *mutation) latestTurn() (tasks.Task, error) {
	return m.q.AgentLatestTurn(m.ctx, m.c.ID)
}

func (m *mutation) startTurn(key string) (int64, error) {
	return m.enqueueTurn(turnProgress{ConversationID: m.c.ID}, key)
}

func (a *Agent) AppendEvent(ctx context.Context, id int64, text string) error {
	return a.appendEvent(ctx, id, text, "", nil)
}

func (a *Agent) ProposalDecided(ctx context.Context, decision proposals.Decision) error {
	if decision.Source != proposals.FromConversation || decision.SourceID == 0 {
		return nil
	}
	err := a.appendEvent(ctx, decision.SourceID, decision.Text, fmt.Sprintf("agent:proposal:%d:%s", decision.ProposalID, decision.Status),
		map[string]any{"proposal_id": decision.ProposalID, "status": decision.Status})
	if errors.Is(err, sql.ErrNoRows) {
		return nil // 卡片处理期间会话可能被删除。
	}
	return err
}

func (a *Agent) appendEvent(ctx context.Context, id int64, text, key string, details any) error {
	session, err := a.deps.Caller.Session(ctx, scope(id))
	if err != nil {
		return err
	}
	masked, err := session.Mask(ctx, text)
	if err != nil {
		return err
	}
	return a.mutate(ctx, id, session, func(m *mutation) error {
		if key != "" {
			exists, err := m.hasClient(key)
			if err != nil || exists {
				return err
			}
		}
		if _, err := m.insert("event", notice(masked), details, "", "", key); err != nil {
			return err
		}
		if err := m.update(m.c.Status, false); err != nil {
			return err
		}
		// 卡片结果只写回。如果正在等该卡片，面板恢复到可继续状态。
		if key != "" && m.c.Status == statusWaiting {
			rows, err := m.q.AgentItems(ctx, id)
			if err != nil {
				return err
			}
			inspection := inspectHistory(rows, m.c.LeafID.Int64)
			if !inspection.waitingBackground() && !inspection.waitingProposals() {
				return m.update(statusDone, true)
			}
		}
		return nil
	})
}

var ErrShielded error = shieldError{}

type shieldError struct{}

func (shieldError) Error() string        { return "面试护盾开启中，助手暂停" }
func (e shieldError) TaskReason() string { return e.Error() }
func (a *Agent) checkShield(ctx context.Context) error {
	if a.deps.Shielded != nil && a.deps.Shielded(ctx) {
		return ErrShielded
	}
	return nil
}
