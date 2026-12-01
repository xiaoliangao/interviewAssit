package ability

import (
	"context"
	"database/sql"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"

	"cv/internal/core/llmcall"
	"cv/internal/llm"
	"cv/internal/llm/redact"
	"cv/internal/store"
	"cv/internal/store/sqlitegen"
	"cv/internal/tasks"
)

const draftPromptVersion = "ability-draft-v1"

//go:embed prompt/ability-draft-v1.md
var draftPrompt string

//go:embed prompt/ability-draft-v1.schema.json
var draftSchema json.RawMessage

type draftTaskParams struct {
	TargetID int64 `json:"target_id"`
	Revision int64 `json:"revision"`
}

type modelDraftInput struct {
	Single    bool          `json:"single_item,omitempty"`
	Sources   []draftSource `json:"sources"`
	Documents []string      `json:"doc_keys"`
}

func (s *Service) hasDraftModel(ctx context.Context) bool {
	if s.deps.Caller == nil {
		return false
	}
	if s.deps.HasModel != nil {
		enabled, err := s.deps.HasModel(ctx)
		return err == nil && enabled
	}
	configured, ok := s.deps.Caller.(interface {
		HasModelForTask(context.Context, llm.Task) (bool, error)
	})
	if ok {
		enabled, err := configured.HasModelForTask(ctx, llm.TaskAbilityDraft)
		return err == nil && enabled
	}
	return true
}

func (s *Service) Draft(ctx context.Context, req DraftRequest) (DraftResult, error) {
	wantModel := s.hasDraftModel(ctx)
	var result DraftResult
	err := s.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		q := sqlitegen.New(tx)
		target, err := resolveTarget(ctx, q, req.TargetID)
		if err != nil {
			return nil, err
		}
		draft, err := loadDraft(ctx, q, target.ID)
		if err != nil {
			return nil, err
		}
		if wantModel && draft.body.SkillID == req.SkillID {
			pending, err := pendingDraftTask(ctx, q, draft)
			if err != nil {
				return nil, err
			}
			if pending {
				result = DraftResult{TaskID: draft.body.TaskID, Revision: draft.Revision}
				return nil, nil
			}
		}
		skills, err := readSkills(ctx, q, target.ID)
		if err != nil {
			return nil, err
		}
		now := s.deps.Now()
		var key string
		if req.SkillID != 0 {
			index := skillIndex(skills, req.SkillID)
			if index < 0 || skills[index].Disabled {
				return nil, sql.ErrNoRows
			}
			key = skills[index].Key
			draft.body.Suppressed = slices.DeleteFunc(draft.body.Suppressed, func(item string) bool { return item == key })
		}
		inputs, err := collectDraftInputs(ctx, q, target, skills, draft.body, now)
		if err != nil {
			return nil, err
		}
		if key != "" {
			for _, candidate := range inputs.candidates {
				if candidate.entry.Key != key {
					continue
				}
				index := draftIndex(draft.body.Items, key)
				if index < 0 {
					draft.body.Items = append(draft.body.Items, candidate.entry)
				} else if !draft.body.Items[index].Edited {
					draft.body.Items[index] = candidate.entry
				}
				break
			}
		} else {
			draft.body.Items = mergeRuleDraft(draft.body.Items, inputs.candidates)
		}
		draft.invalidate()
		draft.Model = ""
		draft.PromptVersion = CatalogVersion
		changes := draftChanges(target.ID, false)
		if req.SkillID != 0 && draft.body.Items[draftIndex(draft.body.Items, key)].Edited {
			wantModel = false
		}
		if wantModel && len(inputs.forModel(key).Sources) > 0 {
			params, err := json.Marshal(draftTaskParams{TargetID: target.ID, Revision: draft.Revision})
			if err != nil {
				return nil, err
			}
			task, err := s.deps.Queue.EnqueueTx(ctx, tx, tasks.Spec{
				Kind: DraftTask, Params: params, IdempotencyKey: fmt.Sprintf("%s:%d:%d", DraftTask, target.ID, draft.Revision),
			})
			if err != nil {
				return nil, err
			}
			draft.body.TaskID, draft.body.SkillID = task.ID, req.SkillID
			changes = append(changes, store.Change{Table: "tasks", ID: task.ID})
		}
		if err := draft.save(ctx, q, now.UnixMilli()); err != nil {
			return nil, err
		}
		result = DraftResult{TaskID: draft.body.TaskID, Revision: draft.Revision}
		return changes, nil
	})
	return result, err
}

func mergeRuleDraft(previous []draftEntry, candidates []candidate) []draftEntry {
	items := make([]draftEntry, 0, draftLimit)
	for _, item := range previous {
		if item.Edited {
			items = append(items, item)
		}
	}
	for _, candidate := range candidates {
		if len(items) >= draftLimit {
			break
		}
		if draftIndex(items, candidate.entry.Key) < 0 {
			items = append(items, candidate.entry)
		}
	}
	return items
}

func (input draftInputs) forModel(key string) modelDraftInput {
	out := modelDraftInput{Single: key != "", Documents: []string{}}
	for _, source := range input.sources {
		if key == "" || slices.Contains(source.keys, key) {
			out.Sources = append(out.Sources, source)
		}
	}
	for _, item := range catalog.Skills {
		if key == "" || item.Key == key {
			out.Documents = append(out.Documents, item.DocKey)
		}
	}
	return out
}

func (s *Service) runDraft(ctx context.Context, task tasks.Task) error {
	var params draftTaskParams
	if err := json.Unmarshal([]byte(task.Params), &params); err != nil {
		return errors.New("能力草稿任务参数无效")
	}
	var inputs draftInputs
	var skills []Skill
	var stored storedDraft
	var onlyKey string
	var started bool
	modelAvailable := s.hasDraftModel(ctx)
	err := s.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		q := sqlitegen.New(tx)
		target, err := resolveTarget(ctx, q, params.TargetID)
		if errors.Is(err, ErrNoTarget) {
			return nil, nil
		}
		if err != nil {
			return nil, err
		}
		stored, err = loadDraft(ctx, q, target.ID)
		if err != nil || stored.Revision != params.Revision || stored.body.TaskID != task.ID {
			return nil, err
		}
		now := s.deps.Now()
		active, err := draftLease(ctx, q, task, now)
		if err != nil || !active {
			return nil, err
		}
		if stored.body.Started || !modelAvailable {
			clearDraftTask(&stored)
			return draftChanges(target.ID, false), stored.save(ctx, q, now.UnixMilli())
		}
		skills, err = readSkills(ctx, q, target.ID)
		if err != nil {
			return nil, err
		}
		if stored.body.SkillID > 0 {
			index := skillIndex(skills, stored.body.SkillID)
			if index < 0 || skills[index].Disabled {
				clearDraftTask(&stored)
				return draftChanges(target.ID, false), stored.save(ctx, q, now.UnixMilli())
			}
			onlyKey = skills[index].Key
		}
		inputs, err = collectDraftInputs(ctx, q, target, skills, stored.body, now)
		if err != nil {
			return nil, err
		}
		// 进程中断后无法确定请求是否发出，恢复时继续使用规则草稿。
		stored.body.Started = true
		started = true
		return nil, stored.save(ctx, q, now.UnixMilli())
	})
	if err != nil || !started {
		return err
	}
	modelInput := inputs.forModel(onlyKey)
	var proposals []draftEntry
	if len(modelInput.Sources) > 0 {
		proposals = s.generateDraft(ctx, task, modelInput, inputs.matcher, skills, stored, onlyKey)
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	return s.finishDraft(ctx, task, params, proposals, onlyKey)
}

func draftLease(ctx context.Context, q *sqlitegen.Queries, task tasks.Task, now time.Time) (bool, error) {
	row, err := q.TaskByID(ctx, task.ID)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	ms := now.UnixMilli()
	return row.State == "running" && row.Attempts == task.Attempts &&
		row.LeaseUntil.Valid && row.LeaseUntil.Int64 >= task.LeaseUntil.Int64 && task.LeaseUntil.Int64 > ms, err
}

func clearDraftTask(draft *storedDraft) {
	draft.body.TaskID, draft.body.SkillID, draft.body.Started = 0, 0, false
}

func (s *Service) finishDraft(ctx context.Context, task tasks.Task, params draftTaskParams, proposals []draftEntry, onlyKey string) error {
	return s.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		q := sqlitegen.New(tx)
		target, err := resolveTarget(ctx, q, params.TargetID)
		if errors.Is(err, ErrNoTarget) {
			return nil, nil
		}
		if err != nil {
			return nil, err
		}
		draft, err := loadDraft(ctx, q, target.ID)
		if err != nil || draft.Revision != params.Revision || draft.body.TaskID != task.ID {
			return nil, err
		}
		now := s.deps.Now()
		active, err := draftLease(ctx, q, task, now)
		if err != nil || !active {
			return nil, err
		}
		clearDraftTask(&draft)
		if mergeModelDraft(&draft.body, proposals, onlyKey) {
			draft.Revision++
			draft.Model = proposals[0].Model
			draft.PromptVersion = draftPromptVersion
		}
		return draftChanges(target.ID, false), draft.save(ctx, q, now.UnixMilli())
	})
}

func mergeModelDraft(body *draftBody, proposals []draftEntry, onlyKey string) bool {
	changed := false
	for _, proposal := range proposals {
		index := draftIndex(body.Items, proposal.Key)
		if index >= 0 {
			old := body.Items[index]
			if old.Edited {
				continue
			}
			proposal = enrichDraft(old, proposal)
			body.Items[index] = proposal
			changed = true
		} else if onlyKey == "" && len(body.Items) < draftLimit {
			body.Items = append(body.Items, proposal)
			changed = true
		} else if onlyKey == "" {
			for i := len(body.Items) - 1; i >= 0; i-- {
				old := body.Items[i]
				if old.Edited || old.SkillID != 0 || slices.ContainsFunc(old.Refs, func(ref string) bool {
					return !strings.HasPrefix(ref, "P")
				}) {
					continue
				}
				// 有具体来源的新提议可替换预置补位项。
				body.Items[i] = proposal
				changed = true
				break
			}
		}
	}
	return changed
}

func enrichDraft(old, proposal draftEntry) draftEntry {
	proposal.SkillID = old.SkillID
	if old.SkillID != 0 || catalogIndex(old.Key) >= 0 {
		// 模型提议保留为别名，默认显示名和已有别名继续可用。
		aliases := append(slices.Clone(old.Aliases), proposal.Name)
		proposal.Name = old.Name
		proposal.Aliases, _ = cleanAliases(old.Name, append(aliases, proposal.Aliases...))
	}
	if len(proposal.PracticeQuestionIDs) == 0 {
		proposal.PracticeQuestionIDs = old.PracticeQuestionIDs
	}
	if proposal.ProjectTask == "" {
		proposal.ProjectTask = old.ProjectTask
	}
	if proposal.DocKey == "" {
		proposal.DocKey = old.DocKey
	}
	return proposal
}

func (s *Service) generateDraft(ctx context.Context, task tasks.Task, input modelDraftInput, matcher Matcher, skills []Skill, draft storedDraft, onlyKey string) []draftEntry {
	raw, err := json.Marshal(input)
	if err != nil {
		return nil
	}
	cutoff := time.Duration(task.LeaseUntil.Int64-s.deps.Now().UnixMilli()) * time.Millisecond
	callCtx, cancel := context.WithTimeout(ctx, min(105*time.Second, cutoff))
	defer cancel()
	gate := func(_ context.Context, restored string) error {
		_, err := validateModelDraft(restored, input.Sources, matcher, skills, draft.body.Suppressed, onlyKey)
		return err
	}
	result, err := s.deps.Caller.Call(callCtx, llmcall.Request{
		Scope: redact.Scope{Kind: redact.ScopeTask, ID: task.ID}, Background: true, Gate: gate,
		Call: llm.CallRequest{
			Task: llm.TaskAbilityDraft, PromptVersion: draftPromptVersion, SystemPrompt: draftPrompt,
			OutputSchema: draftSchema, TaskID: &task.ID, TraceID: task.TraceID, MaxTokens: 4500,
			Messages: []llm.Message{{Role: llm.RoleUser, Parts: []llm.Part{{Text: string(raw)}}}},
		},
	})
	if err != nil {
		return nil
	}
	response := (llm.ProviderResponse{Message: result.Masked}).Text()
	if response == "" {
		response = string(result.JSON)
	}
	entries, err := validateModelDraft(response, input.Sources, matcher, skills, draft.body.Suppressed, onlyKey)
	if err != nil {
		return nil
	}
	for i := range entries {
		entries[i].PromptVersion = draftPromptVersion
		entries[i].Model = result.Model.Model
		if result.Model.Provider != "" {
			entries[i].Model = result.Model.Provider + "/" + result.Model.Model
		}
	}
	return entries
}
