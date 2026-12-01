package agent

import (
	"context"
	"database/sql"
	"errors"
	"strconv"

	"cv/internal/store"
	"cv/internal/store/sqlitegen"
)

var (
	errConversationMissing = errors.New("这段对话不存在")
	errConversationBusy    = errors.New("这段对话正在进行，先停下再删除")
)

func (a *Agent) Delete(ctx context.Context, id int64) error {
	return a.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		q := sqlitegen.New(tx)
		c, err := q.AgentConversation(ctx, id)
		if errors.Is(err, sql.ErrNoRows) {
			return nil, errConversationMissing
		}
		if err != nil {
			return nil, err
		}
		if c.Status == statusActive {
			return nil, errConversationBusy
		}
		linkedTasks, err := q.AgentConversationTasks(ctx, id)
		if err != nil {
			return nil, err
		}
		for _, task := range linkedTasks {
			// 执行中的任务可能还在写用量、证据或引用。
			if task.State == "running" || (task.Kind == TurnKind && task.State == "queued") {
				return nil, errConversationBusy
			}
		}
		now := a.deps.Now().UnixMilli()
		maxItem, err := q.AgentMaxItemID(ctx, id)
		if err != nil {
			return nil, err
		}
		// 避免复用旧编号，把滞后的任务或证据误关联到下一段对话。
		for _, entry := range []struct {
			key string
			id  int64
		}{
			{"agent.deleted_conversation_id", id},
			{"agent.deleted_item_id", maxItem},
		} {
			if err := q.AgentRememberDeletedID(ctx, sqlitegen.AgentRememberDeletedIDParams{
				Key: entry.key, Value: strconv.FormatInt(entry.id, 10), NowMs: now,
			}); err != nil {
				return nil, err
			}
		}
		changes := []store.Change{{Table: "conversations", ID: id}, {Table: "conversation_items"}}
		for _, task := range linkedTasks {
			if err := q.AgentDetachTask(ctx, sqlitegen.AgentDetachTaskParams{ID: task.ID, NowMs: now}); err != nil {
				return nil, err
			}
			changes = append(changes, store.Change{Table: "tasks", ID: task.ID})
		}
		for _, related := range []struct {
			table   string
			cleanup func(context.Context, int64) (int64, error)
		}{
			{"placeholder_map", q.AgentDeletePlaceholders},
			{"web_citations", q.AgentDeleteCitations},
			{"memory_evidence", q.AgentDeleteMemoryEvidence},
			{"memory_tombstones", q.AgentDetachMemoryTombstones},
			{"usage", q.AgentDetachUsage},
			{"imports", q.AgentDetachImports},
			{"proposals", q.AgentDetachProposals},
		} {
			count, err := related.cleanup(ctx, id)
			if err != nil {
				return nil, err
			}
			if count != 0 {
				changes = append(changes, store.Change{Table: related.table})
			}
		}
		return changes, q.AgentDeleteConversation(ctx, id)
	})
}
