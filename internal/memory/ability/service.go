package ability

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"slices"
	"time"

	"cv/internal/core/llmcall"
	"cv/internal/llm/redact"
	"cv/internal/store"
	"cv/internal/store/sqlitegen"
	"cv/internal/tasks"
)

const DraftTask = "ability.draft"

var (
	ErrNoTarget = errors.New("尚未设置求职方向")
	ErrRevision = errors.New("能力清单已更新，请刷新后重试")
	ErrAlias    = errors.New("能力名称或别名归属冲突，请先解除旧归属或合并")
)

type Deps struct {
	DB        *store.DB
	Queue     *tasks.Queue
	Caller    llmcall.Caller
	HasModel  func(context.Context) (bool, error)
	Now       func() time.Time
	Interview PracticeInterviewer
	Registry  redact.Registry
}

type Service struct {
	deps   Deps
	assess assessmentState
}

func New(deps Deps) (*Service, error) {
	if deps.DB == nil || deps.Caller != nil && deps.Queue == nil {
		return nil, errors.New("能力服务需要数据库，启用模型时还需要任务队列")
	}
	if deps.Now == nil {
		deps.Now = time.Now
	}
	s := &Service{deps: deps}
	if deps.Queue != nil {
		deps.Queue.Register(DraftTask, s.runDraft)
	}
	s.startAssessments()
	return s, nil
}

type DraftItem struct {
	Key                 string   `json:"key"`
	SkillID             int64    `json:"skill_id,omitempty"`
	Name                string   `json:"name"`
	Aliases             []string `json:"aliases"`
	Refs                []string `json:"refs"`
	Criteria            Criteria `json:"criteria"`
	PracticeQuestionIDs []int64  `json:"practice_question_ids"`
	ProjectTask         string   `json:"project_task"`
	DocKey              string   `json:"doc_key"`
	NeedsConfirmation   bool     `json:"needs_confirmation,omitempty"`
}

type DraftRequest struct {
	TargetID int64 `json:"target_id"`
	SkillID  int64 `json:"skill_id,omitempty"`
}

type DraftResult struct {
	TaskID   int64 `json:"task_id,omitempty"`
	Revision int64 `json:"revision"`
}

type DraftView struct {
	Revision int64       `json:"revision"`
	State    string      `json:"state"`
	Items    []DraftItem `json:"items"`
}

type SaveDraftRequest struct {
	TargetID int64       `json:"target_id"`
	Revision int64       `json:"revision"`
	Items    []DraftItem `json:"items"`
}

type ConfirmDraftRequest struct {
	TargetID int64    `json:"target_id"`
	Revision int64    `json:"revision"`
	ItemKeys []string `json:"item_keys"`
}

type RevisionResult struct {
	Revision int64 `json:"revision"`
}

type ConfirmDraftResult struct {
	Revision int64   `json:"revision"`
	SkillIDs []int64 `json:"skill_ids"`
}

type SetEnabledRequest struct {
	TargetID int64 `json:"target_id"`
	SkillID  int64 `json:"skill_id"`
	Revision int64 `json:"revision"`
	Enabled  bool  `json:"enabled"`
}

type MergeRequest struct {
	TargetID      int64 `json:"target_id"`
	KeepSkillID   int64 `json:"keep_skill_id"`
	RemoveSkillID int64 `json:"remove_skill_id"`
	Revision      int64 `json:"revision"`
}

type PracticePlan struct {
	PracticeQuestionIDs []int64 `json:"practice_question_ids"`
	ProjectTask         string  `json:"project_task"`
	DocKey              string  `json:"doc_key"`
}

type Skill struct {
	ID            int64
	TargetID      int64
	Key           string
	Name          string
	Aliases       []string
	RubricVersion int64
	EvalEpoch     int64
	EvalHash      string
	EvidenceLinks json.RawMessage
	Disabled      bool
	UpdatedAt     int64
}

type Item struct {
	SkillID         int64    `json:"skill_id"`
	Name            string   `json:"name"`
	Aliases         []string `json:"aliases"`
	Grade           *string  `json:"grade"`
	AssessmentState string   `json:"assessment_state"`
	Mentions        int      `json:"mentions"`
	AppliedJobs     int      `json:"applied_jobs"`
	Priority        float64  `json:"priority"`
}

type Group struct {
	Key   string `json:"key"`
	Count int    `json:"count"`
	Items []Item `json:"items"`
}

type ListResult struct {
	TargetID     int64   `json:"target_id"`
	State        string  `json:"state"`
	Revision     int64   `json:"revision"`
	DraftPending bool    `json:"draft_pending"`
	Groups       []Group `json:"groups"`
}

type draftEntry struct {
	DraftItem
	Edited        bool   `json:"edited,omitempty"`
	Model         string `json:"model,omitempty"`
	PromptVersion string `json:"prompt_version,omitempty"`
}

type draftBody struct {
	Items      []draftEntry            `json:"items"`
	Suppressed []string                `json:"suppressed,omitempty"`
	Plans      map[string]PracticePlan `json:"plans,omitempty"`
	TaskID     int64                   `json:"task_id,omitempty"`
	SkillID    int64                   `json:"skill_id,omitempty"`
	Started    bool                    `json:"started,omitempty"`
}

type storedDraft struct {
	body draftBody
	sqlitegen.AbilityDraft
}

func loadDraft(ctx context.Context, q *sqlitegen.Queries, targetID int64) (storedDraft, error) {
	draft := storedDraft{AbilityDraft: sqlitegen.AbilityDraft{TargetID: targetID}}
	row, err := q.AbilityGetDraft(ctx, targetID)
	if errors.Is(err, sql.ErrNoRows) {
		return draft, nil
	}
	if err != nil {
		return draft, err
	}
	draft.AbilityDraft = row
	if err := json.Unmarshal([]byte(row.Body), &draft.body); err != nil {
		return draft, errors.New("本机能力草稿格式无效")
	}
	return draft, nil
}

func (d *storedDraft) save(ctx context.Context, q *sqlitegen.Queries, now int64) error {
	body, err := json.Marshal(d.body)
	if err != nil {
		return err
	}
	return q.AbilityPutDraft(ctx, sqlitegen.AbilityPutDraftParams{
		TargetID: d.TargetID, Revision: d.Revision, Body: string(body),
		Model: d.Model, PromptVersion: d.PromptVersion, UpdatedAt: now,
	})
}

func (d *storedDraft) invalidate() {
	d.Revision++
	d.body.TaskID = 0
	d.body.SkillID = 0
	d.body.Started = false
}

func resolveTarget(ctx context.Context, q *sqlitegen.Queries, id int64) (sqlitegen.Target, error) {
	var err error
	if id == 0 {
		id, err = q.AbilityCurrentTarget(ctx)
		if errors.Is(err, sql.ErrNoRows) {
			return sqlitegen.Target{}, ErrNoTarget
		}
		if err != nil {
			return sqlitegen.Target{}, err
		}
	}
	target, err := q.ProfileTarget(ctx, id)
	if errors.Is(err, sql.ErrNoRows) {
		return target, ErrNoTarget
	}
	return target, err
}

func readSkills(ctx context.Context, q *sqlitegen.Queries, targetID int64) ([]Skill, error) {
	rows, err := q.AbilityTargetSkills(ctx, targetID)
	if err != nil {
		return nil, err
	}
	skills := make([]Skill, 0, len(rows))
	for _, row := range rows {
		skill := Skill{
			ID: row.SkillID, TargetID: row.TargetID, Key: row.SkillKey, Name: row.Name,
			RubricVersion: row.RubricVersion, EvalEpoch: row.EvalEpoch, EvalHash: row.EvalHash.String,
			EvidenceLinks: json.RawMessage(row.EvidenceLinks), Disabled: row.DisabledAt.Valid, UpdatedAt: row.UpdatedAt,
			Aliases: []string{},
		}
		if err := json.Unmarshal([]byte(row.Synonyms), &skill.Aliases); err != nil {
			return nil, errors.New("本机能力别名格式无效")
		}
		skills = append(skills, skill)
	}
	return skills, nil
}

func (s *Service) Skills(ctx context.Context, targetID int64, includeDisabled bool) ([]Skill, error) {
	var items []Skill
	err := s.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error {
		q := sqlitegen.New(tx)
		target, err := resolveTarget(ctx, q, targetID)
		if err != nil {
			return err
		}
		items, err = readSkills(ctx, q, target.ID)
		return err
	})
	if !includeDisabled {
		items = slices.DeleteFunc(items, func(item Skill) bool { return item.Disabled })
	}
	return items, err
}

func skillIndex(skills []Skill, id int64) int {
	return slices.IndexFunc(skills, func(skill Skill) bool { return skill.ID == id })
}

func keyIndex(skills []Skill, key string) int {
	return slices.IndexFunc(skills, func(skill Skill) bool { return skill.Key == key })
}

func skillTerms(skill Skill) []string {
	return append([]string{skill.Name, skill.Key}, skill.Aliases...)
}

func matcherForSkills(skills []Skill, includeCatalog bool) Matcher {
	var words []Alias
	claimed := make(map[string]bool)
	for _, skill := range skills {
		if !skill.Disabled && skill.RubricVersion > 0 {
			terms := skillTerms(skill)
			words = append(words, Alias{Key: skill.Key, Terms: terms})
			for _, term := range terms {
				claimed[Normalize(term)] = true
			}
		}
	}
	if includeCatalog {
		unclaimed := func(terms []string) []string {
			return slices.DeleteFunc(terms, func(term string) bool { return claimed[Normalize(term)] })
		}
		for _, skill := range skills {
			if skill.Disabled {
				words = append(words, Alias{Key: skill.Key, Terms: unclaimed(skillTerms(skill))})
			}
		}
		for _, alias := range catalogAliases() {
			index := keyIndex(skills, alias.Key)
			if index < 0 || skills[index].RubricVersion == 0 {
				words = append(words, alias)
			} else if skills[index].Disabled {
				// 合并后保留项可以接管已停用项的词，其他词仍可在岗位需求中识别。
				alias.Terms = unclaimed(alias.Terms)
				words = append(words, alias)
			}
		}
	}
	return NewMatcher(words)
}

// TargetMatcher 在同一方向内匹配。计入内置目录时可以识别尚未确认的岗位需求。
func (s *Service) TargetMatcher(ctx context.Context, targetID int64, includeCatalog bool) (Matcher, error) {
	skills, err := s.Skills(ctx, targetID, true)
	return matcherForSkills(skills, includeCatalog), err
}

func pendingDraftTask(ctx context.Context, q *sqlitegen.Queries, draft storedDraft) (bool, error) {
	if draft.body.TaskID == 0 {
		return false, nil
	}
	row, err := q.TaskByID(ctx, draft.body.TaskID)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	return row.State == "queued" || row.State == "running", err
}

func (s *Service) List(ctx context.Context, targetID int64) (ListResult, error) {
	result := ListResult{Groups: []Group{}}
	configured := s.hasAssessmentModel(ctx)
	err := s.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error {
		q := sqlitegen.New(tx)
		target, err := resolveTarget(ctx, q, targetID)
		if errors.Is(err, ErrNoTarget) && targetID == 0 {
			result.State = "no_target"
			return nil
		}
		if err != nil {
			return err
		}
		data, err := readAssessmentTarget(ctx, q, target.ID)
		if err != nil {
			return err
		}
		result.TargetID, result.Revision = target.ID, data.draft.Revision
		result.DraftPending, err = pendingDraftTask(ctx, q, data.draft)
		if err != nil {
			return err
		}
		demand, err := readDemand(ctx, q, target.ID, data, s.deps.Now())
		if err != nil {
			return err
		}
		items := []Item{}
		for _, skill := range data.skills {
			if skill.Disabled {
				continue
			}
			view, err := assessmentView(ctx, q, skill, data.snapshot(skill), configured)
			if err != nil {
				return err
			}
			fillPriority(&view.item, demand, skill.Key)
			items = append(items, view.item)
		}
		result.State = "ready"
		if len(items) == 0 {
			result.State = "empty"
		}
		result.Groups = groupsFor(items)
		return nil
	})
	return result, err
}

func (s *Service) GetDraft(ctx context.Context, targetID int64) (DraftView, error) {
	view := DraftView{State: "empty", Items: []DraftItem{}}
	err := s.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error {
		q := sqlitegen.New(tx)
		target, err := resolveTarget(ctx, q, targetID)
		if err != nil {
			return err
		}
		draft, err := loadDraft(ctx, q, target.ID)
		if err != nil {
			return err
		}
		view.Revision = draft.Revision
		for _, item := range draft.body.Items {
			view.Items = append(view.Items, item.DraftItem)
		}
		pending, err := pendingDraftTask(ctx, q, draft)
		if pending {
			view.State = "pending"
		} else if len(view.Items) > 0 {
			view.State = "ready"
		}
		return err
	})
	return view, err
}
