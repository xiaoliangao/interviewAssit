package main

import (
	"context"
	"errors"

	"cv/internal/memory"
)

// Memories 是记忆页（资料 · 记忆，MEM-26）给界面的方法：查看、改、忘掉、确认候选。
// 记忆库（internal/memory，第 5 步 M）接上之前 store 为 nil，每个方法都返回同一句错误。
type Memories struct{ store memory.Store }

var errMemoryNotReady = errors.New("记忆库尚未接入")

// List 每个事实一条（当前版本）：生效的、待确认的、有争议的。被替代、过期、冲突里没选的不列，
// 它们留在各自事实的「历史版本」里。
func (m Memories) List(ctx context.Context) ([]memory.Memory, error) {
	if m.store == nil {
		return nil, errMemoryNotReady
	}
	return m.store.List(ctx, memory.ListFilter{Statuses: []memory.Status{memory.Active, memory.Candidate, memory.Disputed}})
}

// Get 一条的详情：当前版本、历史版本、证据（原话、出处、时间）。
func (m Memories) Get(ctx context.Context, id int64) (memory.Detail, error) {
	if m.store == nil {
		return memory.Detail{}, errMemoryNotReady
	}
	return m.store.Read(ctx, id)
}

// Confirm 确认一条候选。
func (m Memories) Confirm(ctx context.Context, factID int64) (memory.Memory, error) {
	if m.store == nil {
		return memory.Memory{}, errMemoryNotReady
	}
	return m.store.Confirm(ctx, factID)
}

// Update 改一条，生成新版本。
func (m Memories) Update(ctx context.Context, e memory.Edit) (memory.Memory, error) {
	if m.store == nil {
		return memory.Memory{}, errMemoryNotReady
	}
	return m.store.Update(ctx, e)
}

// Forget 忘掉一条：立刻不再使用，后台清掉内容和原话。
func (m Memories) Forget(ctx context.Context, factID int64) error {
	if m.store == nil {
		return errMemoryNotReady
	}
	return m.store.Forget(ctx, factID, nil)
}
