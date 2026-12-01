package ability

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"

	"cv/internal/store"
	"cv/internal/store/sqlitegen"
)

type RubricVersion struct {
	SkillID       int64    `json:"skill_id"`
	Version       int64    `json:"version"`
	Criteria      Criteria `json:"criteria"`
	Model         string   `json:"model"`
	PromptVersion string   `json:"prompt_version"`
	ConfirmedAt   int64    `json:"confirmed_at"`
}

func rubricFromRow(row sqlitegen.AbilityRubricVersion) (RubricVersion, error) {
	result := RubricVersion{
		SkillID: row.SkillID, Version: row.Version, Model: row.Model,
		PromptVersion: row.PromptVersion, ConfirmedAt: row.ConfirmedAt,
	}
	if err := json.Unmarshal([]byte(row.Criteria), &result.Criteria); err != nil {
		return result, errors.New("本机评分标准格式无效")
	}
	return result, nil
}

func loadRubric(ctx context.Context, q *sqlitegen.Queries, skillID, version int64) (RubricVersion, error) {
	row, err := q.AbilityRubricVersion(ctx, sqlitegen.AbilityRubricVersionParams{SkillID: skillID, Version: version})
	if err != nil {
		return RubricVersion{}, err
	}
	return rubricFromRow(row)
}

func (s *Service) RubricHistory(ctx context.Context, targetID, skillID int64) ([]RubricVersion, error) {
	versions := []RubricVersion{}
	err := s.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error {
		q := sqlitegen.New(tx)
		target, err := resolveTarget(ctx, q, targetID)
		if err != nil {
			return err
		}
		skills, err := readSkills(ctx, q, target.ID)
		if err != nil {
			return err
		}
		if skillIndex(skills, skillID) < 0 {
			return sql.ErrNoRows
		}
		rows, err := q.AbilityRubricHistory(ctx, skillID)
		if err != nil {
			return err
		}
		for _, row := range rows {
			version, err := rubricFromRow(row)
			if err != nil {
				return err
			}
			versions = append(versions, version)
		}
		return nil
	})
	return versions, err
}

func (s *Service) SkillPracticePlan(ctx context.Context, targetID, skillID int64) (PracticePlan, error) {
	var plan PracticePlan
	err := s.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error {
		q := sqlitegen.New(tx)
		target, err := resolveTarget(ctx, q, targetID)
		if err != nil {
			return err
		}
		skills, err := readSkills(ctx, q, target.ID)
		if err != nil {
			return err
		}
		index := skillIndex(skills, skillID)
		if index < 0 || skills[index].Disabled || skills[index].RubricVersion == 0 {
			return sql.ErrNoRows
		}
		draft, err := loadDraft(ctx, q, target.ID)
		plan = draft.body.Plans[skills[index].Key]
		return err
	})
	return plan, err
}

func cleanText(text string, limit int) (string, bool) {
	text = strings.TrimSpace(text)
	return text, utf8.RuneCountInString(text) <= limit && strings.IndexFunc(text, unicode.IsControl) < 0
}

func cleanCriteria(criteria Criteria, complete bool) (Criteria, error) {
	out := make(Criteria, len(criteria))
	for grade, criterion := range criteria {
		text, valid := cleanText(criterion, 160)
		if !slices.Contains(grades[:], grade) || !valid {
			return nil, errors.New("各档评分标准须为一句且不超过 160 字")
		}
		if text != "" {
			out[grade] = text
		}
	}
	if complete && len(out) != len(grades) {
		return nil, errors.New("请填写 A 至 E 全部五档评分标准")
	}
	return out, nil
}

func cleanAliases(name string, aliases []string) ([]string, error) {
	out := []string{}
	seen := map[string]bool{Normalize(name): true}
	for _, raw := range aliases {
		alias, valid := cleanText(raw, 40)
		if !valid || Normalize(alias) == "" {
			return nil, errors.New("别名须为 1 至 40 字")
		}
		if key := Normalize(alias); !seen[key] {
			seen[key] = true
			out = append(out, alias)
		}
	}
	return out, nil
}

func cleanItem(item DraftItem) (DraftItem, error) {
	name, valid := cleanText(item.Name, 40)
	if !valid || Normalize(name) == "" {
		return item, errors.New("能力名称须为 1 至 40 字")
	}
	item.Name = name
	var err error
	item.Aliases, err = cleanAliases(name, item.Aliases)
	if err != nil {
		return item, err
	}
	item.Criteria, err = cleanCriteria(item.Criteria, false)
	if err != nil {
		return item, err
	}
	item.ProjectTask, valid = cleanText(item.ProjectTask, 180)
	if !valid {
		return item, errors.New("练习项目须为一句且不超过 180 字")
	}
	if item.DocKey != "" {
		if _, ok := LookupDocument(item.DocKey); !ok {
			return item, errors.New("官方文档编号无效")
		}
	}
	seen := make(map[int64]bool)
	for _, id := range item.PracticeQuestionIDs {
		if id < 1 || seen[id] || len(item.PracticeQuestionIDs) > 3 {
			return item, errors.New("练习题须为最多三个不同的题库编号")
		}
		seen[id] = true
	}
	return item, nil
}

func customKey(name string) string {
	hash := sha256.Sum256([]byte(Normalize(name)))
	return fmt.Sprintf("custom-%x", hash[:16])
}

func draftIndex(drafts []draftEntry, key string) int {
	return slices.IndexFunc(drafts, func(item draftEntry) bool { return item.Key == key })
}

func catalogIndex(key string) int {
	return slices.IndexFunc(catalog.Skills, func(item CatalogSkill) bool { return item.Key == key })
}

func draftChanges(targetID int64, skills bool) []store.Change {
	changes := []store.Change{{Table: "ability_drafts", ID: targetID}}
	if skills {
		changes = append(changes, store.Change{Table: "target_skills", ID: targetID})
	}
	return changes
}

func (s *Service) edit(ctx context.Context, targetID, revision int64,
	fn func(*sqlitegen.Queries, []Skill, *storedDraft, int64) (bool, error),
) (int64, error) {
	var next int64
	err := s.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		q := sqlitegen.New(tx)
		target, err := resolveTarget(ctx, q, targetID)
		if err != nil {
			return nil, err
		}
		draft, err := loadDraft(ctx, q, target.ID)
		if err != nil {
			return nil, err
		}
		if revision != draft.Revision {
			return nil, ErrRevision
		}
		skills, err := readSkills(ctx, q, target.ID)
		if err != nil {
			return nil, err
		}
		now := s.deps.Now().UnixMilli()
		changedSkills, err := fn(q, skills, &draft, now)
		if err != nil {
			return nil, err
		}
		draft.invalidate()
		if err := draft.save(ctx, q, now); err != nil {
			return nil, err
		}
		next = draft.Revision
		return draftChanges(target.ID, changedSkills), nil
	})
	return next, err
}

func (s *Service) SaveDraft(ctx context.Context, req SaveDraftRequest) (RevisionResult, error) {
	next, err := s.edit(ctx, req.TargetID, req.Revision,
		func(q *sqlitegen.Queries, skills []Skill, draft *storedDraft, _ int64) (bool, error) {
			items, err := prepareSavedItems(ctx, q, req.Items, skills, draft.body.Items)
			if err != nil {
				return false, err
			}
			for _, previous := range draft.body.Items {
				if draftIndex(items, previous.Key) < 0 && !slices.Contains(draft.body.Suppressed, previous.Key) {
					draft.body.Suppressed = append(draft.body.Suppressed, previous.Key)
				}
			}
			draft.body.Suppressed = slices.DeleteFunc(draft.body.Suppressed, func(key string) bool {
				return draftIndex(items, key) >= 0
			})
			draft.body.Items = items
			return false, nil
		})
	return RevisionResult{Revision: next}, err
}

func prepareSavedItems(ctx context.Context, q *sqlitegen.Queries, requested []DraftItem, skills []Skill, previous []draftEntry) ([]draftEntry, error) {
	items := make([]draftEntry, 0, len(requested))
	matcher := matcherForSkills(skills, true)
	for _, raw := range requested {
		item, err := cleanItem(raw)
		if err != nil {
			return nil, err
		}
		if item.SkillID != 0 {
			index := skillIndex(skills, item.SkillID)
			if index < 0 || skills[index].Disabled || item.Key != "" && item.Key != skills[index].Key {
				return nil, errors.New("能力项不属于此方向或已停用")
			}
			item.Key = skills[index].Key
		}
		if item.Key == "" {
			if keys := matcher.byTerm[Normalize(item.Name)]; len(keys) == 1 {
				item.Key = keys[0]
			} else {
				item.Key = customKey(item.Name)
			}
		}
		index := draftIndex(previous, item.Key)
		if known := keyIndex(skills, item.Key); known >= 0 {
			if skills[known].Disabled {
				return nil, errors.New("请先恢复已停用的能力")
			}
			item.SkillID = skills[known].ID
		} else if index < 0 {
			position := catalogIndex(item.Key)
			if position >= 0 && raw.Aliases == nil {
				item.Aliases, err = cleanAliases(item.Name, catalog.Skills[position].Aliases)
				if err != nil {
					return nil, err
				}
			}
			if position < 0 && item.Key != customKey(item.Name) {
				known, err := q.AbilityHasSkillKey(ctx, item.Key)
				if err != nil {
					return nil, err
				}
				if !known {
					return nil, errors.New("能力键无效")
				}
			}
		}
		if draftIndex(items, item.Key) >= 0 {
			return nil, errors.New("草稿含重复能力项")
		}
		for _, id := range item.PracticeQuestionIDs {
			if _, err := q.LibraryQuestion(ctx, id); errors.Is(err, sql.ErrNoRows) {
				return nil, errors.New("练习题不存在")
			} else if err != nil {
				return nil, err
			}
		}
		item.Refs = []string{}
		entry := draftEntry{DraftItem: item, Edited: true}
		if index >= 0 {
			old := previous[index]
			entry.Refs = old.Refs
			entry.NeedsConfirmation = old.NeedsConfirmation
			if maps.Equal(entry.Criteria, old.Criteria) {
				entry.Model, entry.PromptVersion = old.Model, old.PromptVersion
			}
			entry.Edited = old.Edited || !sameDraftItem(entry.DraftItem, old.DraftItem)
		}
		items = append(items, entry)
	}
	return items, nil
}

func sameDraftItem(a, b DraftItem) bool {
	return a.Name == b.Name && slices.Equal(a.Aliases, b.Aliases) && maps.Equal(a.Criteria, b.Criteria) &&
		slices.Equal(a.PracticeQuestionIDs, b.PracticeQuestionIDs) && a.ProjectTask == b.ProjectTask && a.DocKey == b.DocKey
}

func (s *Service) ConfirmDraft(ctx context.Context, req ConfirmDraftRequest) (ConfirmDraftResult, error) {
	result := ConfirmDraftResult{SkillIDs: []int64{}}
	next, err := s.edit(ctx, req.TargetID, req.Revision,
		func(q *sqlitegen.Queries, skills []Skill, draft *storedDraft, now int64) (bool, error) {
			chosen, projected, err := selectDraftItems(req.ItemKeys, draft.body.Items, skills)
			if err != nil {
				return false, err
			}
			for _, entry := range chosen {
				if err := validateOwnership(projected, entry.Key); err != nil {
					return false, err
				}
			}
			if draft.body.Plans == nil {
				draft.body.Plans = make(map[string]PracticePlan)
			}
			for _, entry := range chosen {
				var skill Skill
				if index := keyIndex(skills, entry.Key); index >= 0 {
					skill = skills[index]
				}
				id, err := confirmItem(ctx, q, draft.TargetID, skill, entry, now)
				if err != nil {
					return false, err
				}
				draft.body.Plans[entry.Key] = PracticePlan{entry.PracticeQuestionIDs, entry.ProjectTask, entry.DocKey}
				result.SkillIDs = append(result.SkillIDs, id)
			}
			draft.body.Items = slices.DeleteFunc(draft.body.Items, func(entry draftEntry) bool {
				return slices.Contains(req.ItemKeys, entry.Key)
			})
			return true, nil
		})
	if err != nil {
		return ConfirmDraftResult{}, err
	}
	result.Revision = next
	return result, nil
}

func selectDraftItems(keys []string, drafts []draftEntry, skills []Skill) ([]draftEntry, []Skill, error) {
	if len(keys) == 0 {
		return nil, nil, errors.New("请选择要确认的能力")
	}
	projected := slices.Clone(skills)
	chosen := make([]draftEntry, 0, len(keys))
	for _, key := range keys {
		index := draftIndex(drafts, key)
		if index < 0 || draftIndex(chosen, key) >= 0 {
			return nil, nil, errors.New("选中的能力草稿不存在或重复")
		}
		entry := drafts[index]
		if known := keyIndex(skills, key); known >= 0 && skills[known].Name != entry.Name {
			previous := skills[known]
			aliases, err := cleanAliases(entry.Name, previous.Aliases)
			if err != nil {
				return nil, nil, err
			}
			if slices.Equal(aliases, entry.Aliases) {
				// 仅改显示名时保留原名称的匹配，已有评级依据仍然命中。
				entry.Aliases, err = cleanAliases(entry.Name, append(slices.Clone(aliases), previous.Name))
				if err != nil {
					return nil, nil, err
				}
			}
		}
		criteria, err := cleanCriteria(entry.Criteria, true)
		if err != nil {
			return nil, nil, fmt.Errorf("%s：%w", entry.Name, err)
		}
		entry.Criteria = criteria
		chosen = append(chosen, entry)
		skill := Skill{Key: key, Name: entry.Name, Aliases: entry.Aliases, RubricVersion: 1}
		index = keyIndex(projected, key)
		if index < 0 {
			projected = append(projected, skill)
		} else if projected[index].Disabled {
			return nil, nil, errors.New("请先恢复已停用的能力")
		} else {
			projected[index] = skill
		}
	}
	return chosen, projected, nil
}

func validateOwnership(skills []Skill, key string) error {
	skill := skills[keyIndex(skills, key)]
	for _, other := range skills {
		if other.Key != key && Normalize(other.Name) == Normalize(skill.Name) {
			return ErrAlias
		}
	}
	matcher := matcherForSkills(skills, true)
	for _, term := range skillTerms(skill) {
		if owners := matcher.byTerm[Normalize(term)]; len(owners) > 1 {
			return ErrAlias
		}
	}
	return nil
}

func confirmItem(ctx context.Context, q *sqlitegen.Queries, targetID int64, skill Skill, entry draftEntry, now int64) (int64, error) {
	aliases, err := json.Marshal(entry.Aliases)
	if err != nil {
		return 0, err
	}
	id := skill.ID
	if id == 0 {
		id, err = q.AbilityCreateSkill(ctx, sqlitegen.AbilityCreateSkillParams{
			Domain: fmt.Sprintf("target/%d", targetID), Name: entry.Name, Synonyms: string(aliases),
		})
		if err != nil {
			return 0, err
		}
		err = q.AbilityLinkSkill(ctx, sqlitegen.AbilityLinkSkillParams{
			TargetID: targetID, SkillID: id, SkillKey: entry.Key, UpdatedAt: now,
		})
	} else if skill.Name != entry.Name || !slices.Equal(skill.Aliases, entry.Aliases) {
		err = q.AbilityEditSkill(ctx, sqlitegen.AbilityEditSkillParams{ID: id, Name: entry.Name, Synonyms: string(aliases)})
		if err == nil {
			err = q.AbilityTouchSkill(ctx, sqlitegen.AbilityTouchSkillParams{SkillID: id, UpdatedAt: now})
		}
	}
	if err != nil {
		return 0, err
	}
	if skill.RubricVersion > 0 {
		current, err := loadRubric(ctx, q, id, skill.RubricVersion)
		if err != nil {
			return 0, err
		}
		if maps.Equal(current.Criteria, entry.Criteria) {
			return id, nil
		}
	}
	version := skill.RubricVersion + 1
	raw, err := json.Marshal(entry.Criteria)
	if err != nil {
		return 0, err
	}
	if entry.PromptVersion == "" {
		entry.PromptVersion = "manual"
	}
	if err := q.AbilityAppendRubric(ctx, sqlitegen.AbilityAppendRubricParams{
		SkillID: id, Version: version, Criteria: string(raw), Model: entry.Model,
		PromptVersion: entry.PromptVersion, ConfirmedAt: now,
	}); err != nil {
		return 0, err
	}
	for _, grade := range grades {
		if err := q.AbilityPutCriterion(ctx, sqlitegen.AbilityPutCriterionParams{
			SkillID: id, Grade: grade, Criterion: entry.Criteria[grade],
			ConfirmedAt: sql.NullInt64{Int64: now, Valid: true},
		}); err != nil {
			return 0, err
		}
	}
	err = q.AbilityUpdateRubricVersion(ctx, sqlitegen.AbilityUpdateRubricVersionParams{
		SkillID: id, RubricVersion: version, UpdatedAt: now,
	})
	return id, err
}

func (s *Service) SetEnabled(ctx context.Context, req SetEnabledRequest) (RevisionResult, error) {
	next, err := s.edit(ctx, req.TargetID, req.Revision,
		func(q *sqlitegen.Queries, skills []Skill, draft *storedDraft, now int64) (bool, error) {
			index := skillIndex(skills, req.SkillID)
			if index < 0 {
				return false, sql.ErrNoRows
			}
			skill := &skills[index]
			if skill.Disabled == !req.Enabled {
				return false, nil
			}
			skill.Disabled = !req.Enabled
			if req.Enabled {
				if err := validateOwnership(skills, skill.Key); err != nil {
					return false, err
				}
			}
			draft.body.Items = slices.DeleteFunc(draft.body.Items, func(entry draftEntry) bool {
				return entry.Key == skill.Key
			})
			return true, q.AbilitySetDisabled(ctx, sqlitegen.AbilitySetDisabledParams{
				SkillID: skill.ID, DisabledAt: sql.NullInt64{Int64: now, Valid: skill.Disabled}, UpdatedAt: now,
			})
		})
	return RevisionResult{Revision: next}, err
}

func (s *Service) Merge(ctx context.Context, req MergeRequest) (RevisionResult, error) {
	next, err := s.edit(ctx, req.TargetID, req.Revision,
		func(q *sqlitegen.Queries, skills []Skill, draft *storedDraft, now int64) (bool, error) {
			keep, remove := skillIndex(skills, req.KeepSkillID), skillIndex(skills, req.RemoveSkillID)
			if keep < 0 || remove < 0 || keep == remove || skills[keep].Disabled || skills[remove].Disabled {
				return false, errors.New("请选择同一方向的两个启用能力项")
			}
			winner, loser := &skills[keep], &skills[remove]
			aliases := append(slices.Clone(winner.Aliases), skillTerms(*loser)...)
			var err error
			winner.Aliases, err = cleanAliases(winner.Name, aliases)
			if err != nil {
				return false, err
			}
			loser.Disabled = true
			if err := validateOwnership(skills, winner.Key); err != nil {
				return false, err
			}
			raw, err := json.Marshal(winner.Aliases)
			if err != nil {
				return false, err
			}
			if err := q.AbilityEditSkill(ctx, sqlitegen.AbilityEditSkillParams{ID: winner.ID, Name: winner.Name, Synonyms: string(raw)}); err != nil {
				return false, err
			}
			if err := q.AbilityTouchSkill(ctx, sqlitegen.AbilityTouchSkillParams{SkillID: winner.ID, UpdatedAt: now}); err != nil {
				return false, err
			}
			draft.body.Items = slices.DeleteFunc(draft.body.Items, func(entry draftEntry) bool {
				return entry.Key == winner.Key || entry.Key == loser.Key
			})
			return true, q.AbilitySetDisabled(ctx, sqlitegen.AbilitySetDisabledParams{
				SkillID: loser.ID, DisabledAt: sql.NullInt64{Int64: now, Valid: true}, UpdatedAt: now,
			})
		})
	return RevisionResult{Revision: next}, err
}
