package ability

import (
	"cmp"
	"context"
	"encoding/json"
	"maps"
	"slices"
	"strings"
	"unicode"

	"cv/internal/llm/redact"
	"cv/internal/store/sqlitegen"
)

type Suggestion struct {
	ID           string                `json:"id"`
	Kind         string                `json:"kind"`
	Title        string                `json:"title"`
	Grade        string                `json:"grade"`
	Criterion    string                `json:"criterion"`
	Action       string                `json:"action,omitempty"`
	Questions    []PracticeSetQuestion `json:"questions,omitempty"`
	Deliverable  string                `json:"deliverable,omitempty"`
	Verification string                `json:"verification,omitempty"`
	DocKey       string                `json:"doc_key,omitempty"`
	Chapter      string                `json:"chapter,omitempty"`
}

func nextGrade(grade *string) string {
	if grade == nil {
		return "B"
	}
	if at := slices.Index(grades[:], *grade); at > 0 {
		return grades[at-1]
	}
	return ""
}

type practiceRegistry map[string]string

func (r practiceRegistry) Values(context.Context) (map[string]string, error) { return r, nil }

func (s *Service) practiceTextCleaner(ctx context.Context) (func(string, int) string, error) {
	mask := redact.MaskForLog
	if s.deps.Registry != nil {
		values, err := s.deps.Registry.Values(ctx)
		if err != nil {
			return nil, err
		}
		// 题面本地也会展示，额外去掉登记库中自定义键对应的值。
		mask, err = redact.NewLogMasker(ctx, practiceRegistry(values), redact.Options{Organizations: slices.Collect(maps.Values(values))})
		if err != nil {
			return nil, err
		}
	}
	return func(text string, limit int) string { return cleanSource(mask(text), limit) }, nil
}

func practiceSuggestions(skill Skill, plan PracticePlan, grade, requirement string, questions []PracticeSetQuestion, clean func(string, int) string) []Suggestion {
	criterion := clean(requirement, 500)
	out := []Suggestion{}
	if len(questions) > 0 {
		out = append(out, Suggestion{
			ID:   "practice-" + hashParts(skill.TargetID, skill.ID, skill.RubricVersion, grade, questions),
			Kind: "practice", Title: "练题", Grade: grade, Criterion: criterion, Action: "practice", Questions: questions,
		})
	}
	if i := catalogIndex(skill.Key); i >= 0 {
		if plan.ProjectTask == "" {
			plan.ProjectTask = catalog.Skills[i].ProjectTask
		}
		if plan.DocKey == "" {
			plan.DocKey = catalog.Skills[i].DocKey
		}
	}
	project := clean(plan.ProjectTask, 500)
	if project == "" {
		project = "提交一个展示「" + clean(skill.Name, 80) + "」的最小实现，并附复现步骤和验证结果。"
	}
	out = append(out, Suggestion{ID: "project", Kind: "project", Title: "编写练习项目", Grade: grade,
		Criterion: criterion, Action: "assistant", Deliverable: project,
		Verification: "提交可复现的检查步骤、预期结果和实际结果，用来验证「" + strings.TrimRight(criterion, "。.；; ") + "」。"})
	doc := Suggestion{ID: "document", Kind: "document", Title: "阅读主题：" + clean(skill.Name, 80),
		Grade: grade, Criterion: criterion, Verification: "阅读后找一个可运行的示例，核对它怎样满足该档标准。"}
	if entry, found := LookupDocument(plan.DocKey); found {
		doc.DocKey, doc.Title, doc.Chapter, doc.Action = entry.Key, entry.Title, entry.Chapter, "open_document"
	}
	return append(out, doc)
}

type questionChoice struct {
	question PracticeSetQuestion
	gap      int
	demand   demand
	weak     bool
	seenAt   int64
}

func (target assessmentTarget) practiceQuestionIDs(skill Skill) []int64 {
	plan := target.draft.body.Plans[skill.Key]
	pinned := slices.Clone(plan.PracticeQuestionIDs)
	var links []EvidenceLink
	_ = json.Unmarshal(skill.EvidenceLinks, &links)
	for _, link := range links {
		if link.Kind == "question" {
			pinned = append(pinned, link.ID)
		}
	}
	return pinned
}

func suggestedQuestions(skill Skill, target assessmentTarget, view assessedSkill, grade, criterion string,
	rows []sqlitegen.LibraryAbilityPracticeQuestionsRow, demand targetDemand, limit int, followUp bool,
	clean func(string, int) string, used map[string]bool) []PracticeSetQuestion {
	pinned := target.practiceQuestionIDs(skill)
	gaps := make(map[int64]bool)
	gapText := criterion
	snapshot := target.snapshot(skill)
	for _, check := range view.evidence.Checks {
		if check.Grade != grade || check.State != "partial" && check.State != "fail" {
			continue
		}
		for _, ref := range check.Refs {
			if c, ok := validReference(ref, snapshot.candidates); ok {
				if c.libraryID != 0 {
					gaps[c.libraryID] = true
				}
				gapText += " " + c.question
			}
		}
	}
	topic := questionWords(gapText)
	ref := AbilityQuestionRef{TargetID: skill.TargetID, SkillID: skill.ID, RubricVersion: skill.RubricVersion}
	makeQuestion := func(id int64, text string) PracticeSetQuestion {
		q := PracticeSetQuestion{Text: text, LibraryID: id, Ability: &ref}
		if followUp {
			q.FollowUps = []string{"请结合「" + clean(criterion, 350) + "」，说明你会如何验证回答中的关键步骤。"}
		}
		return q
	}
	choices := make([]questionChoice, 0)
	for _, row := range rows {
		if !slices.Contains(pinned, row.ID) && !gaps[row.ID] && !slices.Contains(matchedKeys(target.matcher, row.Text), skill.Key) {
			continue
		}
		text := clean(row.Text, 500)
		if text == "" {
			continue
		}
		gap := 0
		for word := range questionWords(text) {
			if topic[word] {
				gap++
			}
		}
		if gaps[row.ID] {
			gap = len(topic) + 1
		}
		choices = append(choices, questionChoice{question: makeQuestion(row.ID, text), gap: gap,
			demand: demand.questions[row.ID], weak: row.WeakAt.Valid, seenAt: row.LastSeenAt})
	}
	slices.SortFunc(choices, func(a, b questionChoice) int {
		weak := 0
		if a.weak != b.weak {
			weak = 1
			if a.weak {
				weak = -1
			}
		}
		return cmp.Or(cmp.Compare(b.gap, a.gap), cmp.Compare(b.demand.count, a.demand.count),
			cmp.Compare(b.demand.weight, a.demand.weight), weak, cmp.Compare(b.seenAt, a.seenAt),
			cmp.Compare(a.question.LibraryID, b.question.LibraryID))
	})
	out := make([]PracticeSetQuestion, 0, limit)
	for _, entry := range choices {
		normalized := Normalize(entry.question.Text)
		if used[normalized] {
			continue
		}
		out = append(out, entry.question)
		used[normalized] = true
		if len(out) == limit {
			break
		}
	}
	if len(out) == 0 && strings.TrimSpace(clean(criterion, 400)) != "" {
		// 题面去掉标准末尾的句号再套引号（12-01 改）：原来写成「……验证。」。，标点重复
		goal := strings.TrimRight(clean(criterion, 380), "。.；; ")
		text := "就「" + clean(skill.Name, 80) + "」举一个具体例子：你会怎样做到「" + goal + "」，又怎样检查结果？"
		if normalized := Normalize(text); !used[normalized] {
			out = append(out, makeQuestion(0, text))
			used[normalized] = true
		}
	}
	return out
}

func questionWords(text string) map[string]bool {
	words := make(map[string]bool)
	for _, word := range strings.FieldsFunc(Normalize(text), func(r rune) bool {
		return !unicode.IsLetter(r) && !unicode.IsDigit(r)
	}) {
		runes := []rune(word)
		var previous rune
		var latin []rune
		for _, r := range runes {
			if unicode.In(r, unicode.Han) {
				if len(latin) > 1 {
					words[string(latin)] = true
				}
				latin = latin[:0]
				if previous != 0 {
					words[string([]rune{previous, r})] = true
				}
				previous = r
			} else {
				previous = 0
				latin = append(latin, r)
			}
		}
		if len(latin) > 1 {
			words[string(latin)] = true
		}
	}
	return words
}
