package ability

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"cv/internal/llm/redact"
	"cv/internal/store/sqlitegen"
)

const (
	draftLimit = 12
	jobLimit   = 100
)

type draftSource struct {
	Ref        string   `json:"ref"`
	Terms      []string `json:"skills,omitempty"`
	Summary    string   `json:"question_summary,omitempty"`
	QuestionID int64    `json:"question_id,omitempty"`
	keys       []string
	applied    bool
}

type candidate struct {
	entry                         draftEntry
	applied, questions, same, pos int
}

type draftInputs struct {
	candidates []candidate
	sources    []draftSource
	matcher    Matcher
}

var sourcePath = regexp.MustCompile(`(?i)(?:[a-z][a-z0-9+.-]*://|(?:ssh|git)@[^\s:]+:|(?:[a-z0-9_-]+\.)+[a-z]{2,}/|(?:[a-z]:)?[\\/][^\s\\/]+[\\/]|[a-z0-9_.~+#-]+[\\/])[^\s，。；、！？）<>"'⟦⟧]+`)

func cleanSource(text string, limit int) string {
	text = strings.Join(strings.Fields(text), " ")
	text = sourcePath.ReplaceAllStringFunc(text, func(path string) string {
		switch Normalize(path) {
		case "a/b", "ci/cd", "http/1.1", "http/2", "http/3", "i/o", "tcp/ip":
			return path
		}
		terms := strings.Split(path, "/")
		matcher := CatalogMatcher()
		if len(terms) > 1 && !slices.ContainsFunc(terms, func(term string) bool {
			return len(matcher.byTerm[Normalize(term)]) != 1
		}) {
			return path
		}
		return "[已省略]"
	})
	text = redact.MaskForLog(text)
	return string([]rune(text)[:min(limit, utf8.RuneCountInString(text))])
}

func jobTerms(fields sql.NullString) []string {
	var parsed struct {
		Skills []string `json:"skills"`
	}
	if json.Unmarshal([]byte(fields.String), &parsed) != nil {
		return nil
	}
	terms := make([]string, 0, len(parsed.Skills))
	for _, term := range parsed.Skills {
		term, valid := cleanText(term, 40)
		if valid && term != "" && cleanSource(term, 40) == term && !slices.Contains(terms, term) {
			terms = append(terms, term)
		}
	}
	return terms
}

func roleName(text string) string {
	text = strings.Trim(Normalize(text), " ·-_/()（）")
	for _, suffix := range []string{"internship", "intern", "实习生", "实习", "应届生", "校招", "社招", "工程师", "专员", "岗位"} {
		text = strings.Trim(strings.TrimSuffix(text, suffix), " ·-_/()（）")
	}
	if strings.ContainsFunc(text, func(r rune) bool { return unicode.In(r, unicode.Han) }) {
		text = strings.ReplaceAll(text, " ", "")
	}
	return text
}

var roleAliases = NewMatcher([]Alias{
	{Key: "后端开发", Terms: []string{"后端", "后端开发", "服务端", "服务端开发", "backend", "back-end"}},
	{Key: "前端开发", Terms: []string{"前端", "前端开发", "web开发", "frontend", "front-end"}},
	{Key: "算法", Terms: []string{"算法", "算法开发", "algorithm"}},
	{Key: "数据", Terms: []string{"数据", "data"}},
	{Key: "测试", Terms: []string{"测试", "质量保障", "qa", "sdet"}},
	{Key: "产品", Terms: []string{"产品", "产品经理", "product", "product manager"}},
})

func sameDirection(name, title, category string) bool {
	role := roleName(name)
	if role == "" {
		return false
	}
	if len(NewMatcher([]Alias{{Key: role, Terms: []string{role}}}).Match(roleName(title))) > 0 {
		return true
	}
	names, categories := roleAliases.byTerm[role], roleAliases.byTerm[roleName(category)]
	return role == roleName(category) || len(names) == 1 && len(categories) == 1 && names[0] == categories[0]
}

var roleCatalog = map[string][]string{
	"后端开发": {"message-queue", "sql", "go", "http", "data-structures", "cpp", "csharp", "dotnet"},
	"前端开发": {"react", "typescript", "http", "test-automation", "data-structures"},
	"算法":   {"data-structures", "machine-learning", "data-analysis", "cpp", "sql"},
	"数据":   {"sql", "data-analysis", "data-pipelines", "machine-learning", "data-structures"},
	"测试":   {"test-automation", "http", "sql", "go"},
	"产品":   {"product-requirements", "data-analysis", "sql", "http"},
}

func presetsForDirection(name string) []CatalogSkill {
	role := roleName(name)
	priority := roleCatalog[role]
	if aliases := roleAliases.byTerm[role]; len(priority) == 0 && len(aliases) == 1 {
		priority = roleCatalog[aliases[0]]
	}
	if len(priority) == 0 {
		for _, broad := range []string{"后端", "前端", "算法", "数据", "测试", "产品"} {
			if strings.Contains(role, broad) {
				priority = roleCatalog[broad]
				if broad == "后端" || broad == "前端" {
					priority = roleCatalog[broad+"开发"]
				}
				break
			}
		}
	}
	items := Catalog()
	// 认得出的方向只用本方向的预置项补齐（12-01 改）：原来用整份目录补到 12 项，后端方向会混进 React、机器学习
	if len(priority) > 0 {
		items = slices.DeleteFunc(items, func(c CatalogSkill) bool { return !slices.Contains(priority, c.Key) })
	}
	slices.SortStableFunc(items, func(a, b CatalogSkill) int {
		aPos, bPos := slices.Index(priority, a.Key), slices.Index(priority, b.Key)
		if aPos < 0 {
			aPos = len(priority)
		}
		if bPos < 0 {
			bPos = len(priority)
		}
		return cmp.Compare(aPos, bPos)
	})
	return items
}

func presetEntry(skill CatalogSkill) draftEntry {
	return draftEntry{
		DraftItem: DraftItem{Key: skill.Key, Name: skill.Name, Aliases: skill.Aliases, Criteria: skill.Criteria,
			ProjectTask: skill.ProjectTask, DocKey: skill.DocKey, Refs: []string{}, PracticeQuestionIDs: []int64{}},
		PromptVersion: CatalogVersion,
	}
}

func collectDraftInputs(ctx context.Context, q *sqlitegen.Queries, target sqlitegen.Target, skills []Skill, draft draftBody, now time.Time) (draftInputs, error) {
	since := now.AddDate(0, 0, -180).UnixMilli()
	input := draftInputs{matcher: matcherForSkills(skills, true)}
	candidates := make(map[string]*candidate)
	for pos, preset := range presetsForDirection(target.Name) {
		candidates[preset.Key] = &candidate{entry: presetEntry(preset), pos: pos}
	}
	for _, skill := range skills {
		if !skill.Disabled {
			// 已确认名称和别名优先，规则草稿也保留用户的五档。
			entry, err := currentEntry(ctx, q, skill, draft)
			if err != nil {
				return input, err
			}
			pos := len(catalog.Skills)
			if known := candidates[skill.Key]; known != nil {
				pos = known.pos
			}
			candidates[skill.Key] = &candidate{entry: entry, pos: pos}
		}
	}
	blocked := make(map[string]bool)
	for _, skill := range skills {
		if skill.Disabled {
			blocked[skill.Key] = true
		}
	}
	jobRefs := 0
	addJob := func(terms []string, applied bool) {
		jobRefs++
		source := draftSource{Ref: fmt.Sprintf("J%d", jobRefs), Terms: terms, applied: applied}
		for _, term := range terms {
			matches := input.matcher.Match(term)
			if len(matches) == 0 {
				key := customKey(term)
				if candidates[key] == nil {
					candidates[key] = &candidate{entry: draftEntry{DraftItem: DraftItem{
						Key: key, Name: term, Aliases: []string{}, Criteria: Criteria{}, NeedsConfirmation: true,
					}}, pos: len(catalog.Skills)}
				}
				source.keys = appendKey(source.keys, key)
			}
			for _, match := range matches {
				if match.Key != "" {
					source.keys = appendKey(source.keys, match.Key)
				}
			}
		}
		input.sources = append(input.sources, source)
	}
	applied, err := q.AbilityDraftAppliedJobs(ctx, sqlitegen.AbilityDraftAppliedJobsParams{TargetID: target.ID, Since: since, NowMs: now.UnixMilli()})
	if err != nil {
		return input, err
	}
	seen := make(map[string]bool)
	for _, row := range applied {
		terms := jobTerms(row.JdFields)
		if len(terms) > 0 {
			seen[row.DedupeKey] = true
			addJob(terms, true)
		}
	}
	if jobRefs < jobLimit {
		same, err := q.AbilityDraftSameTypeJobs(ctx, sqlitegen.AbilityDraftSameTypeJobsParams{
			JobType: sql.NullString{String: target.JobType, Valid: true}, Since: since, NowMs: now.UnixMilli(),
		})
		if err != nil {
			return input, err
		}
		for _, row := range same {
			if seen[row.DedupeKey] || !sameDirection(target.Name, row.Title, row.Category.String) {
				continue
			}
			if terms := jobTerms(row.JdFields); len(terms) > 0 {
				seen[row.DedupeKey] = true
				addJob(terms, false)
			}
			if jobRefs == jobLimit {
				break
			}
		}
	}
	questions, err := q.AbilityDraftQuestions(ctx, sqlitegen.AbilityDraftQuestionsParams{TargetID: target.ID, Since: since, NowMs: now.UnixMilli()})
	if err != nil {
		return input, err
	}
	for _, question := range questions {
		summary := cleanSource(question.Text, 120)
		if summary == "" {
			continue
		}
		source := draftSource{Ref: fmt.Sprintf("Q%d", question.ID), Summary: summary, QuestionID: question.ID}
		for _, match := range input.matcher.Match(summary) {
			if match.Key != "" {
				source.keys = appendKey(source.keys, match.Key)
			}
		}
		input.sources = append(input.sources, source)
	}
	for pos, preset := range presetsForDirection(target.Name) {
		input.sources = append(input.sources, draftSource{
			Ref: fmt.Sprintf("P%d", pos+1), Terms: append([]string{preset.Name}, preset.Aliases...), keys: []string{preset.Key},
		})
	}
	for _, source := range input.sources {
		for _, key := range source.keys {
			item := candidates[key]
			if item == nil || blocked[key] {
				continue
			}
			switch {
			case source.applied:
				item.applied++
			case source.QuestionID != 0:
				item.questions++
				if len(item.entry.PracticeQuestionIDs) < 3 {
					item.entry.PracticeQuestionIDs = append(item.entry.PracticeQuestionIDs, source.QuestionID)
				}
			case source.Ref[0] == 'J':
				item.same++
			}
			if len(item.entry.Refs) < 8 {
				item.entry.Refs = append(item.entry.Refs, source.Ref)
			}
		}
	}
	for key, item := range candidates {
		if blocked[key] || slices.Contains(draft.Suppressed, key) {
			continue
		}
		input.candidates = append(input.candidates, *item)
	}
	slices.SortFunc(input.candidates, func(a, b candidate) int {
		return cmp.Or(cmp.Compare(b.applied, a.applied), cmp.Compare(b.questions, a.questions),
			cmp.Compare(b.same, a.same), cmp.Compare(a.pos, b.pos), cmp.Compare(Normalize(a.entry.Name), Normalize(b.entry.Name)),
			cmp.Compare(a.entry.Key, b.entry.Key))
	})
	return input, nil
}

func appendKey(keys []string, key string) []string {
	if slices.Contains(keys, key) {
		return keys
	}
	return append(keys, key)
}

func currentEntry(ctx context.Context, q *sqlitegen.Queries, skill Skill, draft draftBody) (draftEntry, error) {
	plan := draft.Plans[skill.Key]
	entry := draftEntry{DraftItem: DraftItem{
		Key: skill.Key, SkillID: skill.ID, Name: skill.Name, Aliases: skill.Aliases,
		Criteria: Criteria{}, PracticeQuestionIDs: slices.Clone(plan.PracticeQuestionIDs),
		ProjectTask: plan.ProjectTask, DocKey: plan.DocKey, Refs: []string{},
	}}
	if skill.RubricVersion == 0 {
		if pos := catalogIndex(skill.Key); pos >= 0 {
			preset := presetEntry(Catalog()[pos])
			entry.Criteria = preset.Criteria
			entry.PromptVersion = preset.PromptVersion
		}
		return entry, nil
	}
	current, err := loadRubric(ctx, q, skill.ID, skill.RubricVersion)
	entry.Criteria, entry.PromptVersion, entry.Model = current.Criteria, current.PromptVersion, current.Model
	return entry, err
}
