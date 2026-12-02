package agent

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"log/slog"
	"slices"
	"time"

	"cv/internal/agent/compact"
	"cv/internal/llm"
	"cv/internal/store"
	"cv/internal/store/sqlitegen"
)

const extractionIdle = 10 * time.Minute
const deletedMemoryNotice = "这条记忆已被删除"

type memorySnapshot struct {
	VersionIDs []int64 `json:"version_ids"`
}

func (a *Agent) currentTarget(ctx context.Context) (int64, error) {
	if a.deps.CurrentTarget == nil {
		return 0, nil
	}
	return a.deps.CurrentTarget(ctx)
}

func (a *Agent) memorySnapshot(ctx context.Context) (memorySnapshot, error) {
	snapshot := memorySnapshot{VersionIDs: []int64{}}
	if a.deps.Memory == nil {
		return snapshot, nil
	}
	target, err := a.currentTarget(ctx)
	if err != nil {
		return snapshot, err
	}
	ids, err := a.deps.Memory.Snapshot(ctx, target)
	snapshot.VersionIDs = append(snapshot.VersionIDs, ids...)
	return snapshot, err
}

func (t *turn) renderMemories(ctx context.Context, h history) (string, []int64, error) {
	s := t.a.deps.Memory
	if s == nil {
		return "", nil, nil
	}
	ids := h.snapshot.VersionIDs
	used := []int64{}
	if len(ids) > 1 {
		// Render 同时过滤删除和到期，逐条探测才能知道这次快照实际带了哪些编号。
		for _, id := range ids {
			entry, err := s.Render(ctx, []int64{id})
			if err != nil {
				return "", nil, err
			}
			if entry != "" {
				used = append(used, id)
			}
		}
	}
	text, err := s.Render(ctx, ids)
	if err != nil {
		return "", nil, err
	}
	if text == "" {
		used = used[:0]
	} else if len(ids) == 1 {
		used = append(used, ids[0])
	}
	for _, row := range h.branch {
		if row.ID <= t.p.StartAfterID || row.Kind != "tool" {
			continue
		}
		if _, edited := h.edits[row.ID]; !edited {
			used = append(used, metadata(row).MemoryVersionIDs...)
		}
	}
	seen := make(map[int64]bool, len(used))
	used = slices.DeleteFunc(used, func(id int64) bool {
		duplicate := seen[id]
		seen[id] = true
		return duplicate
	})
	return text, used, nil
}

func (t *turn) editDeletedMemories(ctx context.Context, h history) (history, error) {
	if t.a.deps.Memory == nil {
		return h, nil
	}
	type memoryReference struct {
		edit contextEdit
		ids  []int64
	}
	var refs []memoryReference
	var ids []int64
	for _, row := range h.branch {
		meta := metadata(row)
		if len(meta.MemoryVersionIDs) == 0 {
			continue
		}
		var replacement llm.Message
		switch row.Kind {
		case "tool":
			replacement = llm.Message{Role: llm.RoleTool, Parts: []llm.Part{{ToolResult: &llm.ToolResult{
				CallID: meta.CallID, Text: deletedMemoryNotice,
			}}}}
		case "memory_update":
			if meta.Status == "forgotten" {
				continue
			}
			replacement = notice(deletedMemoryNotice)
		default:
			continue
		}
		raw, err := json.Marshal(replacement)
		if err != nil {
			return h, err
		}
		if prior := h.edits[row.ID]; bytes.Equal(prior, raw) || string(prior) == "null" {
			continue
		}
		refs = append(refs, memoryReference{edit: contextEdit{TargetID: row.ID, Replacement: raw}, ids: meta.MemoryVersionIDs})
		ids = append(ids, meta.MemoryVersionIDs...)
	}
	if len(ids) == 0 {
		return h, nil
	}
	gone, err := t.a.deps.Memory.Gone(ctx, ids)
	if err != nil {
		return h, err
	}
	var edits []contextEdit
	for _, ref := range refs {
		if slices.ContainsFunc(ref.ids, func(id int64) bool { return gone[id] }) {
			edits = append(edits, ref.edit)
		}
	}
	if len(edits) == 0 {
		return h, nil
	}
	err = t.change(ctx, func(m *mutation) error {
		for _, edit := range edits {
			if _, err := m.insert("context_edit", edit, nil, "", "", ""); err != nil {
				return err
			}
		}
		if err := m.update(m.c.Status, false); err != nil {
			return err
		}
		rows, err := m.q.AgentItems(ctx, m.c.ID)
		if err == nil {
			h = inspectHistory(rows, m.c.LeafID.Int64)
		}
		return err
	})
	return h, err
}

type compactionResult struct {
	summary  compact.Summary
	snapshot memorySnapshot
}

func (t *turn) insertCompaction(m *mutation, result compactionResult) error {
	if err := t.fault("compaction.before_write"); err != nil {
		return err
	}
	if _, err := m.insert("compaction", result.summary, nil, "", "", ""); err != nil {
		return err
	}
	if m.a.deps.Memory != nil {
		_, err := m.insert("memory_snapshot", result.snapshot, nil, "", "", "")
		return err
	}
	return nil
}

func (a *Agent) scheduleFinishedExtractions(ctx context.Context) error {
	var pending []sqlitegen.AgentPendingExtractionsRow
	if err := a.read(ctx, func(q *sqlitegen.Queries) error {
		var err error
		pending, err = q.AgentPendingExtractions(ctx)
		return err
	}); err != nil {
		return err
	}
	for _, item := range pending {
		if err := a.deps.Extractor.Schedule(ctx, item.ConversationID, time.UnixMilli(item.ExtractAt)); err != nil {
			if a.deps.Log != nil {
				_ = a.deps.Log(ctx, "agent", slog.LevelWarn, "暂时无法安排记忆抽取，将重试。")
			}
			continue
		}
		// 调度成功后再清标记。崩溃或并发观察时，抽取按消息范围去重。
		if err := a.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
			return nil, sqlitegen.New(tx).AgentClearPendingExtraction(ctx, sqlitegen.AgentClearPendingExtractionParams{
				ID: item.ID, ExtractAt: item.ExtractAt,
			})
		}); err != nil {
			return err
		}
	}
	return nil
}
