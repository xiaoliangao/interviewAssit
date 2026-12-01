package ability

import (
	"encoding/json"
	"errors"
	"slices"
	"strings"
)

var errModelDraft = errors.New("模型草稿的标准、来源或练习建议没有通过校验")

type modelDraftItem struct {
	Name                string   `json:"name"`
	Aliases             []string `json:"aliases"`
	Refs                []string `json:"refs"`
	Criteria            Criteria `json:"criteria"`
	PracticeQuestionIDs []int64  `json:"practice_question_ids"`
	ProjectTask         string   `json:"project_task"`
	DocKey              string   `json:"doc_key"`
}

func validateModelDraft(response string, sources []draftSource, matcher Matcher, skills []Skill, suppressed []string, onlyKey string) ([]draftEntry, error) {
	var output struct {
		Items []modelDraftItem `json:"items"`
	}
	if json.Unmarshal([]byte(response), &output) != nil || output.Items == nil || len(output.Items) > draftLimit {
		return nil, errModelDraft
	}
	byRef := make(map[string]draftSource, len(sources))
	byQuestion := make(map[int64]draftSource)
	for _, source := range sources {
		byRef[source.Ref] = source
		if source.QuestionID > 0 {
			byQuestion[source.QuestionID] = source
		}
	}
	items := make([]draftEntry, 0, len(output.Items))
	for _, model := range output.Items {
		if len(model.Refs) < 1 || len(model.Refs) > 8 || len(model.Aliases) > 8 || model.Aliases == nil || model.PracticeQuestionIDs == nil {
			return nil, errModelDraft
		}
		item, err := cleanItem(DraftItem{
			Name: model.Name, Aliases: model.Aliases, Refs: model.Refs, Criteria: model.Criteria,
			PracticeQuestionIDs: model.PracticeQuestionIDs, ProjectTask: model.ProjectTask, DocKey: model.DocKey,
		})
		if err != nil {
			return nil, errModelDraft
		}
		if item.Criteria, err = cleanCriteria(item.Criteria, true); err != nil || !safeModelText(item) {
			return nil, errModelDraft
		}
		terms := append([]string{item.Name}, item.Aliases...)
		var keys []string
		for _, term := range terms {
			for _, key := range matcher.byTerm[Normalize(term)] {
				keys = appendKey(keys, key)
			}
		}
		if len(keys) > 1 {
			return nil, errModelDraft
		}
		if len(keys) == 1 {
			item.Key = keys[0]
		} else {
			item.Key, item.NeedsConfirmation = customKey(item.Name), true
		}
		index := keyIndex(skills, item.Key)
		if slices.Contains(suppressed, item.Key) || index >= 0 && skills[index].Disabled ||
			onlyKey != "" && item.Key != onlyKey || draftIndex(items, item.Key) >= 0 {
			return nil, errModelDraft
		}
		if index >= 0 {
			item.SkillID = skills[index].ID
		}
		named := NewMatcher([]Alias{{Key: item.Key, Terms: terms}})
		seenRefs := make(map[string]bool)
		for _, ref := range item.Refs {
			source, ok := byRef[ref]
			if !ok || seenRefs[ref] || !supportsDraftItem(source, item.Key, named) {
				return nil, errModelDraft
			}
			seenRefs[ref] = true
		}
		for _, term := range terms {
			if slices.Contains(matcher.byTerm[Normalize(term)], item.Key) {
				continue
			}
			observed := false
			m := NewMatcher([]Alias{{Key: item.Key, Terms: []string{term}}})
			for _, ref := range item.Refs {
				if hasSourceTerm(byRef[ref], m) {
					observed = true
					break
				}
			}
			if !observed {
				return nil, errModelDraft
			}
			item.NeedsConfirmation = true
		}
		for _, id := range item.PracticeQuestionIDs {
			source, ok := byQuestion[id]
			if !ok || !supportsDraftItem(source, item.Key, named) {
				return nil, errModelDraft
			}
		}
		if item.DocKey != "" {
			position := catalogIndex(item.Key)
			if position < 0 || catalog.Skills[position].DocKey != item.DocKey {
				return nil, errModelDraft
			}
		}
		entry := draftEntry{DraftItem: item}
		if index < 0 {
			if position := catalogIndex(item.Key); position >= 0 {
				entry = enrichDraft(presetEntry(catalog.Skills[position]), entry)
			}
		}
		items = append(items, entry)
	}
	return items, nil
}

func safeModelText(item DraftItem) bool {
	safe := func(text string) bool {
		return !strings.ContainsAny(text, "⟦⟧") && !strings.Contains(text, "[已脱敏]") &&
			!strings.Contains(text, "[已省略]") && cleanSource(text, 180) == text
	}
	if !safe(item.Name) || !safe(item.ProjectTask) || slices.ContainsFunc(item.Aliases, func(alias string) bool { return !safe(alias) }) {
		return false
	}
	for _, criterion := range item.Criteria {
		if !safe(criterion) {
			return false
		}
	}
	return true
}

func supportsDraftItem(source draftSource, key string, named Matcher) bool {
	return slices.Contains(source.keys, key) || hasSourceTerm(source, named)
}

func hasSourceTerm(source draftSource, matcher Matcher) bool {
	return len(matcher.Match(source.Summary)) > 0 || slices.ContainsFunc(source.Terms, func(term string) bool {
		return len(matcher.Match(term)) > 0
	})
}
