package ability

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"unicode/utf8"

	"cv/internal/store/sqlitegen"
)

type ReferenceView struct {
	EvidenceRef
	CanOpen bool   `json:"can_open"`
	Label   string `json:"label,omitempty"`
}

type GradeHistoryEntry struct {
	ID            int64           `json:"id"`
	Grade         *string         `json:"grade"`
	RubricVersion int64           `json:"rubric_version"`
	EvalEpoch     int64           `json:"eval_epoch"`
	Model         string          `json:"model"`
	PromptVersion string          `json:"prompt_version"`
	Trigger       string          `json:"trigger"`
	CreatedAt     int64           `json:"created_at"`
	Criteria      Criteria        `json:"criteria,omitempty"`
	Refs          []ReferenceView `json:"refs"`
}

type DetailResult struct {
	Item             Item                `json:"item"`
	RubricVersion    int64               `json:"rubric_version"`
	EvalEpoch        int64               `json:"eval_epoch"`
	Criteria         Criteria            `json:"criteria"`
	CurrentCriterion string              `json:"current_criterion"`
	NextCriterion    string              `json:"next_criterion"`
	CurrentRefs      []ReferenceView     `json:"current_refs"`
	NextGaps         []ReferenceView     `json:"next_gaps"`
	Suggestions      []Suggestion        `json:"suggestions"`
	History          []GradeHistoryEntry `json:"history"`
}

type SkillSignal struct {
	Grade          *string
	VerifiedCode   bool
	ConfirmedClaim bool
}

type CurrentGrade struct {
	ID         int64
	SkillID    int64
	Grade      string
	Refs       []EvidenceRef
	ClaimCodes []string
}

type assessedSkill struct {
	item     Item
	row      sqlitegen.SkillGrade
	evidence gradeEvidence
}

func gradePointer(grade sql.NullString) *string {
	if !grade.Valid {
		return nil
	}
	return &grade.String
}

func validReference(ref EvidenceRef, candidates []evidenceCandidate) (evidenceCandidate, bool) {
	for _, candidate := range candidates {
		want := candidate.ref
		if ref.Kind != want.Kind || ref.ID != want.ID || ref.SubIndex != want.SubIndex ||
			ref.SourceHash != want.SourceHash || ref.ClaimID != want.ClaimID {
			continue
		}
		end := candidate.originAt + len(candidate.text)
		if ref.Offset < candidate.originAt || ref.Offset > end || ref.Length <= 0 ||
			ref.Length > end-ref.Offset {
			break
		}
		quote := candidate.sourceText()[ref.Offset : ref.Offset+ref.Length]
		if !utf8.ValidString(quote) || utf8.RuneCountInString(quote) > 400 || strings.TrimSpace(quote) == "" {
			break
		}
		return candidate, true
	}
	return evidenceCandidate{}, false
}

func assessmentView(ctx context.Context, q *sqlitegen.Queries, skill Skill, snapshot evidenceSnapshot, configured bool) (assessedSkill, error) {
	out := assessedSkill{item: Item{SkillID: skill.ID, Name: skill.Name, Aliases: skill.Aliases, AssessmentState: "awaiting_rubric"}}
	if skill.RubricVersion == 0 {
		return out, nil
	}
	if skill.EvalHash == snapshot.hash && skill.EvalEpoch > 0 {
		row, err := gradeAt(ctx, q, assessTaskParams{SkillID: skill.ID, Version: skill.RubricVersion, Epoch: skill.EvalEpoch})
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return out, err
		}
		if err == nil && row.InputHash.Valid && row.InputHash.String == snapshot.hash &&
			json.Unmarshal([]byte(row.Evidence), &out.evidence) == nil {
			out.row = row
			if !row.Grade.Valid {
				out.item.AssessmentState = "missing"
				return out, nil
			}
			if refs := supportRefs(out.evidence, row.Grade.String); len(refs) > 0 &&
				!slices.ContainsFunc(refs, func(ref EvidenceRef) bool { _, ok := validReference(ref, snapshot.candidates); return !ok }) {
				out.item.Grade = gradePointer(row.Grade)
				out.item.AssessmentState = "graded"
				return out, nil
			}
		}
	}
	switch {
	case !snapshot.hasEvidence():
		out.item.AssessmentState = "missing"
	case !configured:
		out.item.AssessmentState = "unavailable"
	default:
		out.item.AssessmentState = "pending"
		if skill.EvalHash != snapshot.hash || skill.EvalEpoch <= 0 {
			return out, nil
		}
		task, err := assessmentTask(ctx, q, skill.ID, skill.EvalEpoch)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return out, err
		}
		if task.State == "waiting_user" || task.State == "canceled" {
			out.item.AssessmentState = "unavailable"
		}
	}
	out.row = sqlitegen.SkillGrade{}
	out.evidence = gradeEvidence{}
	return out, nil
}

func supportRefs(evidence gradeEvidence, grade string) []EvidenceRef {
	for _, check := range evidence.Checks {
		if check.Grade == grade && check.State == "pass" {
			return check.Refs
		}
	}
	return nil
}

func viewRef(ref EvidenceRef, candidates []evidenceCandidate) ReferenceView {
	_, ok := validReference(ref, candidates)
	view := ReferenceView{EvidenceRef: ref, CanOpen: ok}
	if !ok {
		view.Label = "依据已移除"
	}
	return view
}

type assessmentTarget struct {
	skills  []Skill
	draft   storedDraft
	rows    evidenceSet
	matcher Matcher
}

func readAssessmentTarget(ctx context.Context, q *sqlitegen.Queries, targetID int64) (assessmentTarget, error) {
	var out assessmentTarget
	var err error
	out.skills, err = readSkills(ctx, q, targetID)
	if err != nil {
		return out, err
	}
	out.draft, err = loadDraft(ctx, q, targetID)
	if err != nil {
		return out, err
	}
	out.rows, err = evidenceRows(ctx, q, targetID)
	out.matcher = matcherForSkills(out.skills, false)
	return out, err
}

func (target assessmentTarget) snapshot(skill Skill) evidenceSnapshot {
	return target.rows.snapshot(skill, target.matcher, target.draft.body.Plans[skill.Key].PracticeQuestionIDs)
}

func (s *Service) SkillSignals(ctx context.Context, targetID int64) (map[string]SkillSignal, error) {
	data := make(map[string]SkillSignal)
	err := s.readAssessment(ctx, targetID, func(q *sqlitegen.Queries, target assessmentTarget) error {
		for _, skill := range target.skills {
			if skill.Disabled || skill.RubricVersion <= 0 {
				continue
			}
			snapshot := target.snapshot(skill)
			view, err := assessmentView(ctx, q, skill, snapshot, false)
			if err != nil {
				return err
			}
			signal := SkillSignal{Grade: view.item.Grade}
			for _, c := range snapshot.candidates {
				signal.VerifiedCode = signal.VerifiedCode || c.ref.Kind == evidenceCode
				signal.ConfirmedClaim = signal.ConfirmedClaim || c.ref.Kind == evidenceClaim
			}
			data[skill.Key] = signal
		}
		return nil
	})
	return data, err
}

func (s *Service) CurrentGrades(ctx context.Context, targetID int64) (map[string]CurrentGrade, error) {
	var data map[string]CurrentGrade
	err := s.readAssessment(ctx, targetID, func(q *sqlitegen.Queries, target assessmentTarget) error {
		var err error
		data, err = currentGrades(ctx, q, target)
		return err
	})
	return data, err
}

// ReadCurrentGradeIndex 供同一评分事务读取已确认别名和仍有效的档位。
func ReadCurrentGradeIndex(ctx context.Context, q *sqlitegen.Queries, targetID int64) (Matcher, map[string]CurrentGrade, error) {
	direction, err := resolveTarget(ctx, q, targetID)
	if err != nil {
		return Matcher{}, nil, err
	}
	target, err := readAssessmentTarget(ctx, q, direction.ID)
	if err != nil {
		return Matcher{}, nil, err
	}
	data, err := currentGrades(ctx, q, target)
	return target.matcher, data, err
}

func currentGrades(ctx context.Context, q *sqlitegen.Queries, target assessmentTarget) (map[string]CurrentGrade, error) {
	data := make(map[string]CurrentGrade)
	for _, skill := range target.skills {
		if skill.Disabled || skill.RubricVersion <= 0 {
			continue
		}
		view, err := assessmentView(ctx, q, skill, target.snapshot(skill), false)
		if err != nil {
			return nil, err
		}
		if view.item.Grade == nil {
			continue
		}
		refs := supportRefs(view.evidence, *view.item.Grade)
		grade := CurrentGrade{ID: view.row.ID, SkillID: skill.ID, Grade: *view.item.Grade, Refs: refs}
		for _, ref := range refs {
			if code := target.rows.claimCodes[ref.ClaimID]; code != "" && !slices.Contains(grade.ClaimCodes, code) {
				grade.ClaimCodes = append(grade.ClaimCodes, code)
			}
		}
		slices.Sort(grade.ClaimCodes)
		data[skill.Key] = grade
	}
	return data, nil
}

func (s *Service) readAssessment(ctx context.Context, targetID int64, fn func(*sqlitegen.Queries, assessmentTarget) error) error {
	return s.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error {
		q := sqlitegen.New(tx)
		target, err := resolveTarget(ctx, q, targetID)
		if err != nil {
			return err
		}
		data, err := readAssessmentTarget(ctx, q, target.ID)
		if err != nil {
			return err
		}
		return fn(q, data)
	})
}

func (s *Service) Detail(ctx context.Context, targetID, skillID int64) (DetailResult, error) {
	result := DetailResult{Criteria: Criteria{}, CurrentRefs: []ReferenceView{}, NextGaps: []ReferenceView{},
		Suggestions: []Suggestion{}, History: []GradeHistoryEntry{}}
	configured := s.hasAssessmentModel(ctx)
	clean, err := s.practiceTextCleaner(ctx)
	if err != nil {
		return result, err
	}
	err = s.readAssessment(ctx, targetID, func(q *sqlitegen.Queries, target assessmentTarget) error {
		index := skillIndex(target.skills, skillID)
		if index < 0 {
			return sql.ErrNoRows
		}
		skill := target.skills[index]
		snapshot := target.snapshot(skill)
		view, err := assessmentView(ctx, q, skill, snapshot, configured)
		if err != nil {
			return err
		}
		demand, err := readDemand(ctx, q, skill.TargetID, target, s.deps.Now())
		if err != nil {
			return err
		}
		fillPriority(&view.item, demand, skill.Key)
		result.Item, result.RubricVersion, result.EvalEpoch = view.item, skill.RubricVersion, skill.EvalEpoch
		if skill.RubricVersion <= 0 {
			return nil
		}
		rubric, err := loadRubric(ctx, q, skillID, skill.RubricVersion)
		if err != nil {
			return err
		}
		result.Criteria = rubric.Criteria
		if !skill.Disabled {
			fillDetailEvidence(&result, view, snapshot)
			if grade := nextGrade(view.item.Grade); grade != "" {
				rows, err := q.LibraryAbilityPracticeQuestions(ctx)
				if err != nil {
					return err
				}
				criterion := rubric.Criteria[grade]
				questions := suggestedQuestions(skill, target, view, grade, criterion, rows, demand, 3, true, clean, make(map[string]bool))
				result.Suggestions = practiceSuggestions(skill, target.draft.body.Plans[skill.Key], grade, criterion, questions, clean)
			}
		} else {
			result.Item.Grade, result.Item.AssessmentState = nil, "missing"
		}
		result.History, err = assessmentHistory(ctx, q, skillID, target.rows.rows)
		return err
	})
	return result, err
}

func fillDetailEvidence(out *DetailResult, view assessedSkill, snapshot evidenceSnapshot) {
	next := nextGrade(view.item.Grade)
	if view.item.Grade != nil {
		grade := *view.item.Grade
		out.CurrentCriterion = out.Criteria[grade]
		for _, ref := range supportRefs(view.evidence, grade) {
			out.CurrentRefs = append(out.CurrentRefs, viewRef(ref, snapshot.candidates))
		}
	}
	out.NextCriterion = out.Criteria[next]
	for _, check := range view.evidence.Checks {
		if check.Grade == next && (check.State == "partial" || check.State == "fail") {
			for _, ref := range check.Refs {
				out.NextGaps = append(out.NextGaps, viewRef(ref, snapshot.candidates))
			}
		}
	}
}

func assessmentHistory(ctx context.Context, q *sqlitegen.Queries, skillID int64, candidates []evidenceCandidate) ([]GradeHistoryEntry, error) {
	rows, err := q.AbilityGradeHistory(ctx, skillID)
	if err != nil {
		return nil, err
	}
	versions, err := q.AbilityRubricHistory(ctx, skillID)
	if err != nil {
		return nil, err
	}
	criteria := make(map[int64]Criteria, len(versions))
	for _, version := range versions {
		rubric, err := rubricFromRow(version)
		if err != nil {
			return nil, err
		}
		criteria[rubric.Version] = rubric.Criteria
	}
	history := make([]GradeHistoryEntry, 0, len(rows))
	for _, row := range rows {
		var checks gradeEvidence
		_ = json.Unmarshal([]byte(row.Evidence), &checks)
		entry := GradeHistoryEntry{ID: row.ID, Grade: gradePointer(row.Grade), RubricVersion: row.RubricVersion.Int64,
			EvalEpoch: row.EvalEpoch.Int64, Model: row.Model, PromptVersion: row.PromptVersion, CreatedAt: row.CreatedAt,
			Trigger: checks.Trigger, Criteria: criteria[row.RubricVersion.Int64], Refs: []ReferenceView{}}
		seen := make(map[EvidenceRef]bool)
		for _, check := range checks.Checks {
			for _, ref := range check.Refs {
				if !seen[ref] {
					seen[ref] = true
					entry.Refs = append(entry.Refs, viewRef(ref, candidates))
				}
			}
		}
		history = append(history, entry)
	}
	return history, nil
}

func groupsFor(items []Item) []Group {
	groups := []Group{{Key: "improve", Items: []Item{}}, {Key: "strength", Items: []Item{}}, {Key: "missing", Items: []Item{}}}
	for _, item := range items {
		index := 2
		if item.Grade != nil {
			index = 0
			if *item.Grade == "A" || *item.Grade == "B" {
				index = 1
			}
		}
		groups[index].Items = append(groups[index].Items, item)
	}
	slices.SortFunc(groups[0].Items, comparePriority)
	slices.SortFunc(groups[1].Items, func(a, b Item) int {
		return cmp.Or(cmp.Compare(*a.Grade, *b.Grade), cmp.Compare(b.Mentions, a.Mentions), cmp.Compare(a.SkillID, b.SkillID))
	})
	slices.SortFunc(groups[2].Items, comparePriority)
	for i := range groups {
		groups[i].Count = len(groups[i].Items)
	}
	return groups
}
