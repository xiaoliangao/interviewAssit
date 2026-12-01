package ability

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"sync"
	"time"

	"cv/internal/core/llmcall"
	"cv/internal/llm"
	"cv/internal/llm/redact"
	"cv/internal/store"
	"cv/internal/store/sqlitegen"
	"cv/internal/tasks"
)

const EvaluateTask = "ability.evaluate"

type assessmentState struct {
	mu          sync.Mutex
	reconcile   sync.Mutex
	all         bool
	directions  map[int64]bool
	closed      bool
	unsubscribe func()
}

func (s *Service) startAssessments() {
	s.assess.all = true
	s.assess.directions = make(map[int64]bool)
	s.assess.unsubscribe = s.deps.DB.Subscribe(func(change store.Change) {
		s.assess.mu.Lock()
		defer s.assess.mu.Unlock()
		switch change.Table {
		case "claims", "claim_sources", "interviews", "applications", "questions", "targets", "settings":
			s.assess.all = true
		case "target_skills":
			if change.ID > 0 {
				s.assess.directions[change.ID] = true
			} else {
				s.assess.all = true
			}
		}
	})
	if s.deps.Queue != nil {
		s.deps.Queue.Register(EvaluateTask, s.runAssessment)
		s.deps.Queue.ObserveCompletion(s.Reconcile)
	}
}

func (s *Service) Close() {
	s.assess.mu.Lock()
	s.assess.closed = true
	s.assess.mu.Unlock()
	if s.assess.unsubscribe != nil {
		s.assess.unsubscribe()
	}
}

func (s *Service) hasAssessmentModel(ctx context.Context) bool {
	if s.deps.Caller == nil || s.deps.Queue == nil {
		return false
	}
	if s.deps.HasModel != nil {
		enabled, err := s.deps.HasModel(ctx)
		return err == nil && enabled
	}
	if caller, ok := s.deps.Caller.(interface {
		HasModelForTask(context.Context, llm.Task) (bool, error)
	}); ok {
		enabled, err := caller.HasModelForTask(ctx, llm.TaskAssessment)
		return err == nil && enabled
	}
	return true
}

type assessTaskParams struct {
	TargetID int64  `json:"target_id"`
	SkillID  int64  `json:"skill_id"`
	Version  int64  `json:"rubric_version"`
	Epoch    int64  `json:"eval_epoch"`
	Hash     string `json:"input_hash"`
}

func assessmentKey(skillID, epoch int64) string {
	return fmt.Sprintf("%s:%d:%d", EvaluateTask, skillID, epoch)
}

func assessmentTask(ctx context.Context, q *sqlitegen.Queries, skillID, epoch int64) (tasks.Task, error) {
	return q.TaskByKey(ctx, sql.NullString{String: assessmentKey(skillID, epoch), Valid: true})
}

func (s *Service) Reconcile(ctx context.Context) error {
	s.assess.reconcile.Lock()
	defer s.assess.reconcile.Unlock()
	s.assess.mu.Lock()
	if s.assess.closed {
		s.assess.mu.Unlock()
		return nil
	}
	all := s.assess.all
	directions := make([]int64, 0, len(s.assess.directions))
	for id := range s.assess.directions {
		directions = append(directions, id)
	}
	s.assess.all = false
	clear(s.assess.directions)
	s.assess.mu.Unlock()
	if !all && len(directions) == 0 {
		return nil
	}
	err := s.reconcileTargets(ctx, all, directions)
	if err != nil {
		s.assess.mu.Lock()
		s.assess.all = true
		s.assess.mu.Unlock()
	}
	return err
}

func (s *Service) reconcileTargets(ctx context.Context, all bool, targets []int64) error {
	if all {
		err := s.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error {
			var err error
			targets, err = sqlitegen.New(tx).AbilityActiveTargetIDs(ctx)
			return err
		})
		if err != nil {
			return err
		}
	}
	slices.Sort(targets)
	configured := s.hasAssessmentModel(ctx)
	for _, targetID := range targets {
		if err := s.reconcileTarget(ctx, targetID, configured); err != nil {
			return err
		}
	}
	return nil
}

func (s *Service) reconcileTarget(ctx context.Context, targetID int64, configured bool) error {
	return s.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		q := sqlitegen.New(tx)
		if _, err := resolveTarget(ctx, q, targetID); err != nil {
			if errors.Is(err, ErrNoTarget) {
				return nil, nil
			}
			return nil, err
		}
		skills, err := readSkills(ctx, q, targetID)
		if err != nil {
			return nil, err
		}
		draft, err := loadDraft(ctx, q, targetID)
		if err != nil {
			return nil, err
		}
		set, err := evidenceRows(ctx, q, targetID)
		if err != nil {
			return nil, err
		}
		matcher := matcherForSkills(skills, false)
		now := s.deps.Now().UnixMilli()
		var changes []store.Change
		for _, skill := range skills {
			if skill.Disabled || skill.RubricVersion == 0 {
				continue
			}
			snapshot := set.snapshot(skill, matcher, draft.body.Plans[skill.Key].PracticeQuestionIDs)
			params := assessTaskParams{TargetID: targetID, SkillID: skill.ID, Version: skill.RubricVersion, Epoch: skill.EvalEpoch, Hash: snapshot.hash}
			if skill.EvalHash != snapshot.hash || skill.EvalEpoch == 0 {
				params.Epoch++
				if err := assignSnapshot(ctx, q, params); err != nil {
					return nil, err
				}
				changes = append(changes, store.Change{Table: "skill_grades", ID: skill.ID})
			} else {
				_, err = gradeAt(ctx, q, params)
				if err == nil {
					continue
				}
				if !errors.Is(err, sql.ErrNoRows) {
					return nil, err
				}
			}
			if !snapshot.hasEvidence() {
				if _, err := appendGrade(ctx, q, params, "", "local", assessmentPromptVersion, "no_evidence", unknownChecks(), now); err != nil {
					return nil, err
				}
				continue
			}
			if !configured {
				continue
			}
			key := assessmentKey(skill.ID, params.Epoch)
			task, err := assessmentTask(ctx, q, skill.ID, params.Epoch)
			if errors.Is(err, sql.ErrNoRows) {
				raw, err := json.Marshal(params)
				if err != nil {
					return nil, err
				}
				task, err = s.deps.Queue.EnqueueTx(ctx, tx, tasks.Spec{Kind: EvaluateTask, Params: raw, IdempotencyKey: key,
					Platform: fmt.Sprintf("ability-target-%d", targetID)})
				if err != nil {
					return nil, err
				}
				changes = append(changes, store.Change{Table: "tasks", ID: task.ID})
			} else if err != nil {
				return nil, err
			} else if task.State == "waiting_user" && task.LastError.String == assessmentNotConfigured {
				if err := q.AbilityResumeUnconfigured(ctx, sqlitegen.AbilityResumeUnconfiguredParams{
					ID: task.ID, NowMs: now, Unconfigured: validText(assessmentNotConfigured),
				}); err != nil {
					return nil, err
				}
				changes = append(changes, store.Change{Table: "tasks", ID: task.ID})
			}
		}
		return changes, nil
	})
}

func (snap evidenceSnapshot) hasEvidence() bool {
	return slices.ContainsFunc(snap.candidates, func(c evidenceCandidate) bool { return c.supportsGrade() })
}

func gradeAt(ctx context.Context, q *sqlitegen.Queries, params assessTaskParams) (sqlitegen.SkillGrade, error) {
	return q.AbilityGradeAt(ctx, sqlitegen.AbilityGradeAtParams{
		SkillID: params.SkillID, RubricVersion: validInt(params.Version), EvalEpoch: validInt(params.Epoch),
	})
}

func validInt(n int64) sql.NullInt64 { return sql.NullInt64{Int64: n, Valid: n > 0} }

func validText(value string) sql.NullString { return sql.NullString{String: value, Valid: value != ""} }

func assignSnapshot(ctx context.Context, q *sqlitegen.Queries, params assessTaskParams) error {
	return q.AbilityAssignSnapshot(ctx, sqlitegen.AbilityAssignSnapshotParams{
		SkillID: params.SkillID, EvalEpoch: params.Epoch, EvalHash: validText(params.Hash),
	})
}

func unknownChecks() []GradeCheck {
	checks := make([]GradeCheck, 0, len(grades))
	for _, grade := range grades {
		checks = append(checks, GradeCheck{Grade: grade, State: "unknown", Refs: []EvidenceRef{}})
	}
	return checks
}

func appendGrade(ctx context.Context, q *sqlitegen.Queries, params assessTaskParams, grade, model, prompt, trigger string, checks []GradeCheck, now int64) (int64, error) {
	raw, err := json.Marshal(gradeEvidence{Trigger: trigger, Checks: checks})
	if err != nil {
		return 0, err
	}
	id, err := q.AbilityAppendGrade(ctx, sqlitegen.AbilityAppendGradeParams{
		SkillID: params.SkillID, Grade: validText(grade), Evidence: string(raw), Model: model, PromptVersion: prompt,
		CreatedAt: now, RubricVersion: validInt(params.Version), EvalEpoch: validInt(params.Epoch), InputHash: validText(params.Hash),
	})
	if errors.Is(err, sql.ErrNoRows) {
		return 0, nil
	}
	return id, err
}

const assessmentNotConfigured = "能力评估模型尚未配置"

type assessmentFailure string

func (e assessmentFailure) Error() string      { return string(e) }
func (e assessmentFailure) TaskReason() string { return string(e) }

func activeAssessment(ctx context.Context, q *sqlitegen.Queries, params assessTaskParams) (evidenceSnapshot, bool, error) {
	if _, err := resolveTarget(ctx, q, params.TargetID); err != nil {
		if errors.Is(err, ErrNoTarget) {
			return evidenceSnapshot{}, false, nil
		}
		return evidenceSnapshot{}, false, err
	}
	skills, err := readSkills(ctx, q, params.TargetID)
	if err != nil {
		return evidenceSnapshot{}, false, err
	}
	index := skillIndex(skills, params.SkillID)
	if index < 0 {
		return evidenceSnapshot{}, false, nil
	}
	skill := skills[index]
	if skill.Disabled || skill.RubricVersion != params.Version || skill.EvalEpoch != params.Epoch || skill.EvalHash != params.Hash {
		return evidenceSnapshot{}, false, nil
	}
	draft, err := loadDraft(ctx, q, params.TargetID)
	if err != nil {
		return evidenceSnapshot{}, false, err
	}
	set, err := evidenceRows(ctx, q, params.TargetID)
	if err != nil {
		return evidenceSnapshot{}, false, err
	}
	snapshot := set.snapshot(skill, matcherForSkills(skills, false), draft.body.Plans[skill.Key].PracticeQuestionIDs)
	return snapshot, snapshot.hash == params.Hash, nil
}

func (s *Service) runAssessment(ctx context.Context, task tasks.Task) error {
	var params assessTaskParams
	if json.Unmarshal([]byte(task.Params), &params) != nil || params.TargetID <= 0 || params.SkillID <= 0 ||
		params.Epoch <= 0 || params.Version <= 0 || params.Hash == "" {
		return assessmentFailure("能力评估任务参数无效")
	}
	var snapshot evidenceSnapshot
	var rubric RubricVersion
	var active bool
	err := s.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error {
		q := sqlitegen.New(tx)
		var err error
		snapshot, active, err = activeAssessment(ctx, q, params)
		if err != nil || !active {
			return err
		}
		_, err = gradeAt(ctx, q, params)
		if err == nil {
			active = false
			return nil
		}
		if !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		active, err = draftLease(ctx, q, task, s.deps.Now())
		if err != nil || !active {
			return err
		}
		rubric, err = loadRubric(ctx, q, params.SkillID, params.Version)
		return err
	})
	if err != nil || !active {
		return err
	}
	if !s.hasAssessmentModel(ctx) {
		return assessmentFailure(assessmentNotConfigured)
	}
	scope := redact.Scope{Kind: redact.ScopeTask, ID: task.ID}
	left := time.Duration(task.LeaseUntil.Int64-s.deps.Now().UnixMilli()) * time.Millisecond
	callCtx, cancel := context.WithTimeout(ctx, min(100*time.Second, left))
	defer cancel()
	input, err := s.prepareAssessment(callCtx, scope, rubric.Criteria, snapshot.candidates)
	if err != nil {
		return assessmentFailure("能力评估资料脱敏失败")
	}
	if !slices.ContainsFunc(input.Evidence, func(item assessmentFragment) bool { return item.source.supportsGrade() }) {
		return s.finishAssessment(ctx, task, params, "", "local", "no_safe_evidence", unknownChecks())
	}
	payload, err := input.modelJSON(callCtx)
	if err != nil {
		return assessmentFailure("能力评估资料脱敏失败")
	}
	request := assessmentRequest(scope, payload)
	request.Call.TaskID, request.Call.TraceID = &task.ID, task.TraceID
	answer, err := s.deps.Caller.Call(callCtx, request)
	if err != nil {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		var provider *llm.ProviderError
		if errors.Is(err, context.DeadlineExceeded) || errors.As(err, &provider) &&
			(provider.Kind == llm.ErrorService || provider.Kind == llm.ErrorRateLimit) {
			return tasks.HTTPError(503)
		}
		return assessmentFailure("本轮能力评估失败，可重试同一份证据")
	}
	raw := []byte((llm.ProviderResponse{Message: answer.Masked}).Text())
	if len(raw) == 0 {
		raw = answer.JSON
	}
	checks, grade, err := validateAssessment(raw, input)
	if err != nil {
		return assessmentFailure("能力评估的档位或引用未通过校验")
	}
	model := answer.Model.Model
	if answer.Model.Provider != "" {
		model = answer.Model.Provider + "/" + model
	}
	return s.finishAssessment(ctx, task, params, grade, model, "assessment", checks)
}

func assessmentRequest(scope redact.Scope, payload []byte) llmcall.Request {
	return llmcall.Request{Scope: scope, Background: true, Call: llm.CallRequest{
		Task: llm.TaskAssessment, PromptVersion: assessmentPromptVersion,
		SystemPrompt: assessmentPrompt, OutputSchema: assessmentSchema, MaxTokens: 2800,
		Messages: []llm.Message{{Role: llm.RoleUser, Parts: []llm.Part{{Text: string(payload)}}}},
	}}
}

func (s *Service) finishAssessment(ctx context.Context, task tasks.Task, params assessTaskParams, grade, model, trigger string, checks []GradeCheck) error {
	return s.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		q := sqlitegen.New(tx)
		now := s.deps.Now()
		active, err := draftLease(ctx, q, task, now)
		if err != nil || !active {
			return nil, err
		}
		_, active, err = activeAssessment(ctx, q, params)
		if err != nil || !active {
			return nil, err
		}
		id, err := appendGrade(ctx, q, params, grade, model, assessmentPromptVersion, trigger, checks, now.UnixMilli())
		if err != nil || id == 0 {
			return nil, err
		}
		return []store.Change{
			{Table: "skill_grades", ID: params.SkillID},
			{Table: "target_skills", ID: params.TargetID},
		}, nil
	})
}
