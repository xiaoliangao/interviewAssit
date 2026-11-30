package memory

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"

	"cv/internal/store"
	"cv/internal/store/sqlitegen"
	"cv/internal/tasks"
)

func blockedByTombstones(ctx context.Context, q *sqlitegen.Queries, m Memory, evidence []Evidence) (string, error) {
	markers, err := q.MemoryTombstonesForScope(ctx, sqlitegen.MemoryTombstonesForScopeParams{
		Attr: string(m.Attr), TargetID: targetValue(m.TargetID),
	})
	if err != nil || len(markers) == 0 {
		return "", err
	}
	latest := markers[0].DeletedAt
	allOlder := true
	for _, item := range evidence {
		if item.At.UnixMilli() >= latest {
			allOlder = false
			break
		}
	}
	if allOlder {
		return "已被你删除，证据早于删除时间", nil
	}

	excluded := map[string]bool{}
	for _, marker := range markers {
		var refs []string
		if err := json.Unmarshal([]byte(marker.ExcludedSources), &refs); err != nil {
			return "", err
		}
		for _, ref := range refs {
			excluded[ref] = true
		}
	}
	for _, item := range evidence {
		if !excluded[item.SourceRef] {
			return "", nil
		}
	}
	return "已被你删除，证据来自已排除的来源", nil
}

type purgeParams struct {
	FactID int64 `json:"fact_id"`
}

func (s *Service) Forget(ctx context.Context, factID int64, excludeSources []string) error {
	return s.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		q := sqlitegen.New(tx)
		m, err := currentMemory(ctx, q, factID)
		if errors.Is(err, ErrDeleted) {
			return nil, nil
		}
		if err != nil {
			return nil, err
		}
		if s.deps.Queue == nil {
			return nil, errors.New("记忆清理任务队列未接入")
		}
		refs, err := q.MemorySourceRefs(ctx, factID)
		if err != nil {
			return nil, err
		}
		for _, ref := range excludeSources {
			ref = strings.TrimSpace(ref)
			if ref == "" {
				continue
			}
			if privateText(ref) {
				return nil, errors.New("排除来源需要记录编号")
			}
			refs = append(refs, ref)
		}
		slices.Sort(refs)
		raw, err := json.Marshal(slices.Compact(refs))
		if err != nil {
			return nil, err
		}
		now := s.deps.Now()
		tombstoneID, err := q.AddMemoryTombstone(ctx, sqlitegen.AddMemoryTombstoneParams{
			FactID: factID, Attr: string(m.Attr), TargetID: targetValue(m.TargetID),
			ExcludedSources: string(raw), NowMs: now.UnixMilli(),
		})
		if err != nil {
			return nil, err
		}
		ids, err := q.MarkMemoryDeleted(ctx, sqlitegen.MarkMemoryDeletedParams{FactID: factID, NowMs: now.UnixMilli()})
		if err != nil {
			return nil, err
		}
		params, err := json.Marshal(purgeParams{FactID: factID})
		if err != nil {
			return nil, err
		}
		task, err := s.deps.Queue.EnqueueTx(ctx, tx, tasks.Spec{
			Kind: TaskPurge, Params: params, IdempotencyKey: fmt.Sprintf("%s:%d", TaskPurge, factID), RunAt: now,
		})
		if err != nil {
			return nil, err
		}
		return append(memoryChanges(ids),
			store.Change{Table: "memory_tombstones", ID: tombstoneID}, store.Change{Table: "tasks", ID: task.ID}), nil
	})
}

func (s *Service) RegisterTasks(ctx context.Context) error {
	if s.deps.Queue == nil {
		return errors.New("记忆任务队列未接入")
	}
	s.deps.Queue.Register(TaskPurge, s.purge)
	s.deps.Queue.Register(TaskExpire, s.expire)
	now := s.deps.Now()
	start := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, now.Location())
	_, err := s.deps.DB.EnsureSchedule(ctx, sqlitegen.InsertScheduleParams{
		Rule: "daily 00:00", TaskKind: TaskExpire, Params: "{}",
		CreatedAt: start.UnixMilli(), UpdatedAt: now.UnixMilli(),
	})
	return err
}

func (s *Service) purge(ctx context.Context, task tasks.Task) error {
	var params purgeParams
	if err := json.Unmarshal([]byte(task.Params), &params); err != nil {
		return err
	}
	if params.FactID <= 0 {
		return ErrNotFound
	}
	err := s.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		q := sqlitegen.New(tx)
		marker, err := q.HasMemoryTombstone(ctx, params.FactID)
		if err != nil {
			return nil, err
		}
		if marker == 0 {
			return nil, ErrNotFound
		}
		if err := q.PurgeMemoryContent(ctx, params.FactID); err != nil {
			return nil, err
		}
		if s.deps.Fault != nil {
			if err := s.deps.Fault("memory.purge_mid", task); err != nil {
				return nil, err
			}
		}
		if err := q.PurgeMemoryQuotes(ctx, params.FactID); err != nil {
			return nil, err
		}
		return nil, q.MarkMemoryPurged(ctx, sqlitegen.MarkMemoryPurgedParams{
			FactID: params.FactID, NowMs: s.deps.Now().UnixMilli(),
		})
	})
	if err != nil {
		return err
	}
	// 即使事务已在上一次执行提交，仍要完成 WAL 清理。
	return s.deps.DB.CheckpointWAL(ctx)
}

func (s *Service) expire(ctx context.Context, _ tasks.Task) error {
	return s.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		ids, err := sqlitegen.New(tx).ExpireMemoryVersions(ctx, s.deps.Now().UnixMilli())
		return memoryChanges(ids), err
	})
}
