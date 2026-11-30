package memory

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"log/slog"
	"time"

	"cv/internal/core/proposals"
	"cv/internal/store"
	"cv/internal/store/sqlitegen"
	"cv/internal/tasks"
)

type Deps struct {
	DB        *store.DB
	Queue     *tasks.Queue
	Proposals proposals.Creator
	Now       func() time.Time
	Fault     func(point string, task tasks.Task) error
	Log       func(ctx context.Context, traceID string, level slog.Level, message string) error
}

type Service struct {
	deps Deps
}

var _ Store = (*Service)(nil)

func New(deps Deps) *Service {
	if deps.Now == nil {
		deps.Now = time.Now
	}
	return &Service{deps: deps}
}

func targetValue(id int64) sql.NullInt64 {
	return sql.NullInt64{Int64: id, Valid: id != 0}
}

func millisValue(at *time.Time) sql.NullInt64 {
	if at == nil {
		return sql.NullInt64{}
	}
	return sql.NullInt64{Int64: at.UnixMilli(), Valid: true}
}

func timeValue(value sql.NullInt64) *time.Time {
	if !value.Valid {
		return nil
	}
	at := time.UnixMilli(value.Int64).UTC()
	return &at
}

func textValue(value string) sql.NullString {
	return sql.NullString{String: value, Valid: value != ""}
}

func decodeMemory(row sqlitegen.MemoryVersionsRow) (Memory, error) {
	uses := []Use{}
	if err := json.Unmarshal([]byte(row.Uses), &uses); err != nil {
		return Memory{}, err
	}
	return Memory{
		ID: row.ID, FactID: row.FactID, Version: row.Version,
		Attr: Attr(row.Attr), Type: Type(row.Type), TargetID: row.TargetID.Int64,
		Condition: row.Condition.String, Content: row.Content, SendForm: row.SendForm.String,
		Source: Source(row.SourceClass), Status: Status(row.Status), Uses: uses, InCore: row.InCore != 0,
		ValidFrom: timeValue(row.ValidFrom), ValidTo: timeValue(row.ValidTo),
		RecordedAt: time.UnixMilli(row.RecordedAt).UTC(), SupersededAt: timeValue(row.SupersededAt),
		UpdatedAt: row.UpdatedAt, EvidenceCount: int(row.EvidenceCount),
	}, nil
}

func currentMemory(ctx context.Context, q *sqlitegen.Queries, factID int64) (Memory, error) {
	deleted, err := q.HasMemoryTombstone(ctx, factID)
	if err != nil {
		return Memory{}, err
	}
	if deleted != 0 {
		return Memory{}, ErrDeleted
	}
	rows, err := q.MemoryVersions(ctx, sqlitegen.MemoryVersionsParams{
		FactID: factID, VersionIds: "[]", CurrentOnly: 1,
	})
	if err != nil {
		return Memory{}, err
	}
	if len(rows) == 0 {
		return Memory{}, ErrNotFound
	}
	if rows[0].Status == string(Deleted) {
		return Memory{}, ErrDeleted
	}
	return decodeMemory(rows[0])
}

func memoriesByID(ctx context.Context, q *sqlitegen.Queries, ids []int64) ([]Memory, error) {
	if len(ids) == 0 {
		return []Memory{}, nil
	}
	raw, err := json.Marshal(ids)
	if err != nil {
		return nil, err
	}
	rows, err := q.MemoryVersions(ctx, sqlitegen.MemoryVersionsParams{VersionIds: string(raw)})
	if err != nil {
		return nil, err
	}
	byID := make(map[int64]Memory, len(rows))
	for _, row := range rows {
		m, err := decodeMemory(row)
		if err != nil {
			return nil, err
		}
		byID[m.ID] = m
	}
	found := make([]Memory, 0, len(rows))
	for _, id := range ids {
		if m, ok := byID[id]; ok {
			found = append(found, m)
		}
	}
	return found, nil
}

func existingMemories(ctx context.Context, q *sqlitegen.Queries, attr Attr, targetID int64) ([]Memory, error) {
	ids, err := q.MemoryExistingIDs(ctx, sqlitegen.MemoryExistingIDsParams{
		Attr: string(attr), TargetID: targetValue(targetID),
	})
	if err != nil {
		return nil, err
	}
	return memoriesByID(ctx, q, ids)
}

func sendText(m Memory) string {
	if m.SendForm != "" {
		return m.SendForm
	}
	return m.Content
}

func memoryChange(id int64) store.Change {
	return store.Change{Table: "memories", ID: id}
}

func memoryChanges(ids []int64) []store.Change {
	changes := make([]store.Change, 0, len(ids))
	for _, id := range ids {
		changes = append(changes, memoryChange(id))
	}
	return changes
}

func setStatus(ctx context.Context, q *sqlitegen.Queries, m Memory, status Status, now int64) (Memory, error) {
	updated, err := q.SetMemoryStatus(ctx, sqlitegen.SetMemoryStatusParams{
		ID: m.ID, BaseUpdatedAt: m.UpdatedAt, Status: string(status), NowMs: now,
	})
	if errors.Is(err, sql.ErrNoRows) {
		return Memory{}, ErrStale
	}
	if err != nil {
		return Memory{}, err
	}
	m.Status, m.UpdatedAt = status, updated
	return m, nil
}
