package extract

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"time"

	"cv/internal/core/llmcall"
	"cv/internal/memory"
	"cv/internal/tasks"
)

type Action string

const (
	Add       Action = "add"
	Update    Action = "update"
	Unchanged Action = "unchanged"
)

type Fact struct {
	ID        int64  `json:"id"`
	Content   string `json:"content"`
	Condition string `json:"condition,omitempty"`
	ValidFrom string `json:"valid_from,omitempty"`
	ValidTo   string `json:"valid_to,omitempty"`
}

type ExistingMemory struct {
	FactID    int64         `json:"fact_id"`
	TargetID  int64         `json:"target_id"`
	Content   string        `json:"content"`
	Condition string        `json:"condition,omitempty"`
	ValidFrom string        `json:"valid_from,omitempty"`
	ValidTo   string        `json:"valid_to,omitempty"`
	Source    memory.Source `json:"source"`
	Status    memory.Status `json:"status"`
}

type Comparison struct {
	Attr     memory.Attr      `json:"attr"`
	TargetID int64            `json:"target_id"`
	Facts    []Fact           `json:"facts"`
	Existing []ExistingMemory `json:"existing"`
}

type Decision struct {
	ID     int64  `json:"id"`
	Action Action `json:"action"`
	FactID int64  `json:"fact_id"`
}

func compare(ctx context.Context, caller llmcall.Caller, call modelCall, groups []Comparison) ([]Decision, error) {
	body, err := json.Marshal(struct {
		Groups []Comparison `json:"groups"`
	}{Groups: groups})
	if err != nil {
		return nil, err
	}
	res, err := caller.Call(ctx, call.request(UpdatePromptVersion, updatePrompt, updateSchema, body))
	if err != nil {
		return nil, err
	}
	var output struct {
		Decisions []Decision `json:"decisions"`
	}
	if json.Unmarshal(res.JSON, &output) != nil || output.Decisions == nil {
		return nil, errors.New("无法读取记忆比对结果")
	}
	return output.Decisions, nil
}

func indexDecisions(groups []Comparison, decisions []Decision) (map[int64]Decision, error) {
	pending := make(map[int64]bool)
	for _, group := range groups {
		for _, fact := range group.Facts {
			pending[fact.ID] = true
		}
	}
	index := make(map[int64]Decision, len(decisions))
	for _, d := range decisions {
		if !pending[d.ID] {
			return nil, fmt.Errorf("比对结果含陌生或重复的新事实编号 %d", d.ID)
		}
		delete(pending, d.ID)
		index[d.ID] = d
	}
	if len(pending) != 0 {
		return nil, errors.New("比对结果缺少部分新事实的判断")
	}
	return index, nil
}

// checkDecision 另外标出企图直接修改用户提供条目的模型结果。
func checkDecision(group Comparison, d Decision) (protected bool, err error) {
	switch d.Action {
	case Add:
		if d.FactID == 0 {
			return false, nil
		}
		return false, errors.New("新增判断不能指定已有事实编号")
	case Update, Unchanged:
		for _, item := range group.Existing {
			if d.FactID <= 0 || d.FactID != item.FactID {
				continue
			}
			protected = d.Action == Update && item.Source == memory.Stated
			if item.TargetID != group.TargetID || item.Status == memory.Deleted ||
				(d.Action == Unchanged && item.Status == memory.Retired) {
				return protected, errors.New("比对指定的记忆不适用于该判断")
			}
			return protected, nil
		}
		return false, fmt.Errorf("比对指定了本组未提供的事实编号 %d", d.FactID)
	default:
		return false, errors.New("比对返回了不支持的动作")
	}
}

type groupKey struct {
	attr     memory.Attr
	targetID int64
}

type comparisonPlan struct {
	groupKey
	index    int
	facts    []Fact
	existing map[int64]memory.Memory
}

func (e *Extractor) loadComparison(ctx context.Context, key groupKey, facts []Fact) (Comparison, map[int64]memory.Memory, error) {
	current, err := e.deps.Store.Existing(ctx, key.attr, key.targetID)
	if err != nil {
		return Comparison{}, nil, err
	}
	group := Comparison{
		Attr: key.attr, TargetID: key.targetID, Facts: facts,
		Existing: make([]ExistingMemory, 0, len(current)),
	}
	local := e.deps.Now().Location()
	byID := make(map[int64]memory.Memory, len(current))
	for _, m := range current {
		if m.Status == memory.Deleted {
			continue
		}
		byID[m.FactID] = m
		text := m.SendForm
		if text == "" {
			text = m.Content
		}
		group.Existing = append(group.Existing, ExistingMemory{
			FactID: m.FactID, TargetID: m.TargetID, Content: text, Condition: m.Condition,
			Source: m.Source, Status: m.Status,
			ValidFrom: day(m.ValidFrom, local), ValidTo: day(m.ValidTo, local),
		})
	}
	return group, byID, nil
}

func day(at *time.Time, local *time.Location) string {
	if at == nil {
		return ""
	}
	return at.In(local).Format(time.DateOnly)
}

func (e *Extractor) compareAndWrite(ctx context.Context, call modelCall, task tasks.Task, facts []candidate, check func() error) error {
	plans := make(map[groupKey]*comparisonPlan)
	var ordered []*comparisonPlan
	for _, item := range facts {
		key := groupKey{attr: item.write.Attr, targetID: item.write.TargetID}
		plan := plans[key]
		if plan == nil {
			plan = &comparisonPlan{groupKey: key, index: len(ordered)}
			plans[key] = plan
			ordered = append(ordered, plan)
		}
		plan.facts = append(plan.facts, item.fact)
	}
	groups := make([]Comparison, len(ordered))
	for _, plan := range ordered {
		group, current, err := e.loadComparison(ctx, plan.groupKey, plan.facts)
		if err != nil {
			return err
		}
		groups[plan.index], plan.existing = group, current
	}
	if err := check(); err != nil {
		return err
	}
	decisions, err := compare(ctx, e.deps.Caller, call, groups)
	if err != nil {
		return queueModelError(err)
	}
	index, err := indexDecisions(groups, decisions)
	if err != nil {
		return err
	}
	for _, group := range groups {
		for _, fact := range group.Facts {
			decision, err := safeDecision(group, index[fact.ID])
			if err != nil {
				return err
			}
			index[fact.ID] = decision
		}
	}
	for i, item := range facts {
		if err := check(); err != nil {
			return err
		}
		key := groupKey{attr: item.write.Attr, targetID: item.write.TargetID}
		err := e.commit(ctx, task, item, index[item.fact.ID], plans[key].existing)
		if errors.Is(err, memory.ErrStale) {
			err = e.recompare(ctx, call, task, key, item, check)
		}
		if err != nil {
			return err
		}
		if i == 0 && e.deps.Fault != nil {
			if err := e.deps.Fault("memory.extract_mid", task); err != nil {
				return &tasks.LeaseInterrupted{Cause: err}
			}
		}
	}
	return nil
}

func safeDecision(group Comparison, d Decision) (Decision, error) {
	protected, err := checkDecision(group, d)
	if protected && err == nil {
		// 交给 Commit 裁决冲突，推断不能直接替换用户提供的版本。
		d.Action, d.FactID = Add, 0
	}
	return d, err
}

func (e *Extractor) recompare(ctx context.Context, call modelCall, task tasks.Task, key groupKey, item candidate, check func() error) error {
	group, existing, err := e.loadComparison(ctx, key, []Fact{item.fact})
	if err != nil {
		return err
	}
	if err := check(); err != nil {
		return err
	}
	groups := []Comparison{group}
	decisions, err := compare(ctx, e.deps.Caller, call, groups)
	if err != nil {
		return queueModelError(err)
	}
	index, err := indexDecisions(groups, decisions)
	if err != nil {
		return err
	}
	d, err := safeDecision(group, index[item.fact.ID])
	if err != nil {
		return err
	}
	if err := check(); err != nil {
		return err
	}
	return e.commit(ctx, task, item, d, existing)
}

func (e *Extractor) commit(ctx context.Context, task tasks.Task, item candidate, d Decision, existing map[int64]memory.Memory) error {
	write := item.write
	if d.Action != Add {
		old := existing[d.FactID]
		write.FactID, write.BaseVersion = old.FactID, old.Version
		if d.Action == Unchanged {
			// 同义事实沿用现版原文，Commit 只补证据。
			write.Content, write.SendForm, write.Condition = old.Content, old.SendForm, old.Condition
			write.ValidFrom, write.ValidTo, write.Uses = old.ValidFrom, old.ValidTo, old.Uses
		}
	}
	outcome, err := e.deps.Store.Commit(ctx, write, memory.Origin{Kind: "task", ID: task.ID})
	if err != nil {
		return err
	}
	if e.deps.Log != nil {
		message := fmt.Sprintf("记忆抽取：%s（事实 %d，卡片 %d）", outcome.Action, outcome.Memory.FactID, outcome.ProposalID)
		_ = e.deps.Log(ctx, task.TraceID, slog.LevelInfo, message)
	}
	return nil
}
