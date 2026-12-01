package agent

import (
	"context"
	"database/sql"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"unicode"
	"unicode/utf8"

	"cv/internal/core/llmcall"
	"cv/internal/llm"
	"cv/internal/llm/redact"
	"cv/internal/store"
	"cv/internal/store/sqlitegen"
	"cv/internal/tasks"
)

const (
	defaultTitle       = "新对话"
	titleKind          = "agent_title"
	titlePromptVersion = "assistant-title-v1"
	titleLimit         = 16
)

//go:embed prompt/assistant-title-v1.md
var titlePrompt string

var titleSchema = json.RawMessage(`{
  "type":"object","additionalProperties":false,"required":["title"],
  "properties":{"title":{"type":"string","minLength":1,"maxLength":16}}
}`)

var titleIdentity = regexp.MustCompile(`⟦(?:NAME|PHONE|EMAIL|ID|ADDRESS|ACCOUNT|MEETING)_\d+⟧`)

type titleTask struct {
	ConversationID int64 `json:"conversation_id"`
	AnswerID       int64 `json:"answer_id"`
	Started        bool  `json:"started,omitempty"`
}

func (m *mutation) enqueueTitle(answerID int64) error {
	if m.c.Title != defaultTitle {
		return nil
	}
	first, err := m.q.AgentFirstFinalAnswer(m.ctx, m.c.ID)
	if err != nil || answerID != first {
		return err
	}
	body, err := json.Marshal(titleTask{ConversationID: m.c.ID, AnswerID: answerID})
	if err != nil {
		return err
	}
	task, err := m.a.deps.Queue.EnqueueTx(m.ctx, m.tx, tasks.Spec{
		Kind: titleKind, Params: body, IdempotencyKey: fmt.Sprintf("agent:title:%d", m.c.ID),
	})
	if err == nil {
		m.changes = append(m.changes, store.Change{Table: "tasks", ID: task.ID})
	}
	return err
}

func (a *Agent) runTitle(ctx context.Context, task tasks.Task) error {
	var p titleTask
	if err := json.Unmarshal([]byte(task.Params), &p); err != nil {
		return err
	}
	var items []sqlitegen.ConversationItem
	var useModel bool
	err := a.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		q := sqlitegen.New(tx)
		c, err := q.AgentConversation(ctx, p.ConversationID)
		if errors.Is(err, sql.ErrNoRows) || (err == nil && c.Title != defaultTitle) {
			return nil, nil
		}
		if err != nil {
			return nil, err
		}
		items, err = q.AgentTitleItems(ctx, sqlitegen.AgentTitleItemsParams{ConversationID: c.ID, AnswerID: p.AnswerID})
		if err != nil || p.Started || len(items) != 2 {
			return nil, err
		}
		// 断电后若不知道请求是否发出，恢复任务时直接用第一句话。
		claimed, err := q.AgentClaimTitle(ctx, sqlitegen.AgentClaimTitleParams{
			ID: task.ID, NowMs: sql.NullInt64{Int64: a.deps.Now().UnixMilli(), Valid: true},
		})
		useModel = claimed != 0
		return nil, err
	})
	if err != nil || len(items) != 2 || (!p.Started && !useModel) {
		return err
	}
	first := userText(items[0])
	title := limitTitleText(strings.ReplaceAll(strings.ReplaceAll(first, "\r", ""), "\n", ""), titleLimit)
	if useModel {
		var msg llm.Message
		if json.Unmarshal([]byte(items[1].Content), &msg) == nil {
			answer := llm.ProviderResponse{Message: msg}.Text()
			if named := a.generateTitle(ctx, p.ConversationID, task, first, answer); named != "" {
				title = named
			}
		}
	}
	if title == "" || title == defaultTitle {
		return nil
	}
	return a.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		count, err := sqlitegen.New(tx).AgentSetGeneratedTitle(ctx, sqlitegen.AgentSetGeneratedTitleParams{
			ID: p.ConversationID, Title: title, DefaultTitle: defaultTitle,
		})
		if err != nil || count == 0 {
			return nil, err
		}
		return []store.Change{{Table: "conversations", ID: p.ConversationID}}, nil
	})
}

func (a *Agent) generateTitle(ctx context.Context, id int64, task tasks.Task, user, answer string) string {
	input, err := json.Marshal(struct {
		User   string `json:"user"`
		Answer string `json:"answer"`
	}{limitTitleText(user, 1000), limitTitleText(answer, 1000)})
	if err != nil {
		return ""
	}
	result, err := a.deps.Caller.Call(ctx, llmcall.Request{
		Scope: scope(id), Background: true,
		Call: llm.CallRequest{
			Task: llm.TaskAssistantTitle, PromptVersion: titlePromptVersion, SystemPrompt: titlePrompt,
			OutputSchema: titleSchema, Messages: []llm.Message{textMessage(llm.RoleUser, string(input))},
			ConversationID: &id, TaskID: &task.ID, TraceID: task.TraceID, NoRetry: true,
		},
	})
	if err != nil {
		return ""
	}
	var output struct {
		Title string `json:"title"`
	}
	if json.Unmarshal([]byte(llm.ProviderResponse{Message: result.Masked}.Text()), &output) != nil {
		return ""
	}
	title := strings.TrimSpace(output.Title)
	last, _ := utf8.DecodeLastRuneInString(title)
	if title == "" || title == defaultTitle || strings.ContainsAny(title, "\r\n\"'“”‘’「」『』") || (last != '⟧' && unicode.IsPunct(last)) {
		return ""
	}
	session, err := a.deps.Caller.Session(ctx, scope(id))
	if err != nil {
		return ""
	}
	// 先拦住模型意外返回的身份原值，保留会话里已经存在的占位符。
	if redact.MaskForLog(title) != title {
		return ""
	}
	title, err = session.Mask(ctx, title)
	if err != nil || utf8.RuneCountInString(title) > titleLimit || titleIdentity.MatchString(title) {
		return ""
	}
	return title
}

func limitTitleText(text string, limit int) string {
	text = strings.TrimSpace(text)
	for i := range text {
		if limit == 0 {
			text = text[:i]
			// 半个占位符无法还原，截到它前面。
			if open := strings.LastIndex(text, "⟦"); open > strings.LastIndex(text, "⟧") {
				text = text[:open]
			}
			return strings.TrimSpace(text)
		}
		limit--
	}
	return text
}
