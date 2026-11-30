package agent

import (
	"context"
	"database/sql"
	"encoding/json"
	"strings"
	"time"

	"cv/internal/llm"
	"cv/internal/memory"
	"cv/internal/store"
	"cv/internal/store/sqlitegen"
)

const externalOnlyText = "已附外部内容。"

// Transcript 供后台记忆抽取读取当前分支中的用户原话。
func Transcript(db *store.DB) memory.Transcript { return transcript{db: db} }

type transcript struct{ db *store.DB }

func (t transcript) branch(ctx context.Context, id int64) (rows []sqlitegen.ConversationItem, excluded bool, err error) {
	err = t.db.ReadTx(ctx, func(tx *sql.Tx) error {
		q := sqlitegen.New(tx)
		c, err := q.AgentConversation(ctx, id)
		if err != nil {
			return err
		}
		excluded = c.MemoryOptOut != 0
		items, err := q.AgentItems(ctx, id)
		if err == nil {
			rows = conversationBranch(items, c.LeafID.Int64)
		}
		return err
	})
	return
}

func (t transcript) UserItems(ctx context.Context, conversationID, afterID int64) (memory.TranscriptPage, error) {
	rows, excluded, err := t.branch(ctx, conversationID)
	page := memory.TranscriptPage{Excluded: excluded}
	if err != nil {
		return page, err
	}
	for _, row := range rows {
		if row.ID <= afterID || row.Kind != "user" {
			continue
		}
		if text := userText(row); strings.TrimSpace(text) != "" {
			page.Items = append(page.Items, memory.TranscriptItem{ID: row.ID, Text: text, At: time.UnixMilli(row.CreatedAt)})
		}
	}
	return page, nil
}

func (t transcript) OnBranch(ctx context.Context, conversationID int64, itemIDs []int64) (map[int64]bool, error) {
	rows, _, err := t.branch(ctx, conversationID)
	if err != nil {
		return nil, err
	}
	wanted := make(map[int64]bool, len(itemIDs))
	for _, id := range itemIDs {
		wanted[id] = true
	}
	onBranch := make(map[int64]bool)
	for _, row := range rows {
		if wanted[row.ID] {
			onBranch[row.ID] = true
		}
	}
	return onBranch, nil
}

func userText(row sqlitegen.ConversationItem) string {
	meta := metadata(row)
	if meta.Withdrawn || (meta.NoUserText != nil && *meta.NoUserText) {
		return ""
	}
	var text string
	if json.Unmarshal([]byte(row.Content), &text) == nil {
		return text
	}
	var message llm.Message
	if json.Unmarshal([]byte(row.Content), &message) != nil || message.Role != llm.RoleUser {
		return ""
	}
	parts := message.Parts
	if len(parts) > 1 && meta.Date != "" && strings.HasPrefix(parts[0].Text, "[当前对话附注]") {
		parts = parts[1:]
	}
	var body strings.Builder
	for _, part := range parts {
		body.WriteString(part.Text)
	}
	// 兼容加上 no_user_text 标记前只附了外部内容的消息。
	if meta.NoUserText == nil && body.String() == externalOnlyText && meta.Date != "" {
		return ""
	}
	return body.String()
}

func (a *Agent) SetMemoryOptOut(ctx context.Context, id int64, excluded bool) (Conversation, error) {
	var result Conversation
	err := a.mutate(ctx, id, nil, func(m *mutation) error {
		var value int64
		if excluded {
			value = 1
		}
		if m.c.MemoryOptOut != value {
			row, err := m.q.AgentSetMemoryOptOut(ctx, sqlitegen.AgentSetMemoryOptOutParams{
				ID: id, MemoryOptOut: value, UpdatedAt: a.deps.Now().UnixMilli(),
			})
			if err != nil {
				return err
			}
			m.c = row
			m.status = true
			m.conversationChanged()
		}
		result = viewConversation(m.c)
		return nil
	})
	return result, err
}
