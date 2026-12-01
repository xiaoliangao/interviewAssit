package ability

import (
	"cmp"
	"context"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"path"
	"regexp"
	"slices"
	"strings"
	"unicode/utf8"

	"cv/internal/codescan"
	"cv/internal/llm/redact"
)

const assessmentPromptVersion = "ability-assess-v1"

//go:embed prompt/ability-assess-v1.md
var assessmentPrompt string

//go:embed prompt/ability-assess-v1.schema.json
var assessmentSchema json.RawMessage

type GradeCheck struct {
	Grade string        `json:"grade"`
	State string        `json:"state"`
	Refs  []EvidenceRef `json:"refs"`
}

type gradeEvidence struct {
	Trigger string       `json:"trigger"`
	Checks  []GradeCheck `json:"checks"`
}

type assessmentInput struct {
	Criteria Criteria             `json:"criteria"`
	Evidence []assessmentFragment `json:"evidence"`
}

type assessmentFragment struct {
	ID       string `json:"id"`
	Kind     string `json:"kind"`
	Evidence string `json:"evidence"`
	Question string `json:"question,omitempty"`
	from     int
	raw      string
	source   evidenceCandidate
	session  *redact.Session
}

type modelGradeRef struct {
	ID    string `json:"id"`
	Quote string `json:"quote"`
}

type modelGradeCheck struct {
	Grade string          `json:"grade"`
	State string          `json:"state"`
	Refs  []modelGradeRef `json:"refs"`
}

func evidenceCategory(kind string) int {
	switch kind {
	case evidenceClaim:
		return 0
	case evidenceCode, evidenceProject:
		return 1
	case evidenceMock, evidenceCorrect, evidenceMockGap:
		return 2
	default:
		return 3
	}
}

func compareCandidateIDs(a, b evidenceCandidate) int {
	return cmp.Or(cmp.Compare(b.ref.ID, a.ref.ID), cmp.Compare(a.ref.SubIndex, b.ref.SubIndex), cmp.Compare(a.ref.Kind, b.ref.Kind))
}

func assessmentCandidates(candidates []evidenceCandidate) []evidenceCandidate {
	byQuality := func(a, b evidenceCandidate) int {
		return cmp.Or(cmp.Compare(b.match, a.match), cmp.Compare(b.date, a.date), compareCandidateIDs(a, b))
	}
	items := slices.Clone(candidates)
	slices.SortFunc(items, func(a, b evidenceCandidate) int {
		if a.supportsGrade() != b.supportsGrade() {
			if a.supportsGrade() {
				return -1
			}
			return 1
		}
		if a.strong() != b.strong() {
			if a.strong() {
				return -1
			}
			return 1
		}
		return byQuality(a, b)
	})
	seen := make(map[string]bool)
	items = slices.DeleteFunc(items, func(c evidenceCandidate) bool {
		key := Normalize(c.text)
		if c.supportsGrade() && seen[key] {
			return true
		}
		if c.supportsGrade() {
			seen[key] = true
		}
		return false
	})
	slices.SortFunc(items, func(a, b evidenceCandidate) int {
		return cmp.Or(cmp.Compare(b.date, a.date), compareCandidateIDs(a, b))
	})
	var out, rest []evidenceCandidate
	var groups [4]int
	for _, c := range items {
		group := evidenceCategory(c.ref.Kind)
		if groups[group] >= 2 {
			rest = append(rest, c)
			continue
		}
		groups[group]++
		out = append(out, c)
	}
	slices.SortFunc(rest, byQuality)
	return append(out, rest...)
}

var interviewerIdentity = regexp.MustCompile(`(?:面试官|考官|主持人|联系人)(?:(?:姓名|名字)?\s*[:：]\s*[^，。；、！？\n]{1,30}|[\p{Han}]{2,4}(?:问|说))`)

func privacyBlanks(text string, real bool) string {
	hide := func(match string) string { return strings.Repeat(" ", len(match)) }
	if real {
		text = interviewerIdentity.ReplaceAllStringFunc(text, hide)
	}
	return sourcePath.ReplaceAllStringFunc(text, hide)
}

func limitRunes(text string, limit int) string {
	for index := range text {
		if limit == 0 {
			return text[:index]
		}
		limit--
	}
	return text
}

func blankRepository(text, reference string) string {
	source, err := url.Parse(reference)
	if err != nil {
		return text
	}
	hide := func(word string) {
		if len([]rune(word)) > 2 {
			pattern := regexp.MustCompile(`(?i)` + regexp.QuoteMeta(word))
			text = pattern.ReplaceAllStringFunc(text, func(found string) string { return strings.Repeat(" ", len(found)) })
		}
	}
	if source.Host == "github.com" {
		parts := strings.Split(strings.TrimPrefix(source.Path, "/"), "/")
		if len(parts) >= 2 {
			hide(parts[0])
			hide(parts[1])
		}
	}
	if source.Path != "" || source.Opaque != "" {
		hide(path.Base(source.Path + source.Opaque))
	}
	return text
}

func (s *Service) prepareAssessment(ctx context.Context, scope redact.Scope, criteria Criteria, candidates []evidenceCandidate) (assessmentInput, error) {
	out := assessmentInput{Criteria: make(Criteria), Evidence: []assessmentFragment{}}
	session, err := s.deps.Caller.Session(ctx, scope)
	if err != nil {
		return out, err
	}
	for _, grade := range grades {
		text, err := session.Mask(ctx, privacyBlanks(criteria[grade], true))
		if err != nil {
			return out, err
		}
		out.Criteria[grade] = text
	}
	seen := make(map[string]bool)
	for _, c := range assessmentCandidates(candidates) {
		if len(out.Evidence) == 12 {
			break
		}
		raw := strings.TrimSpace(c.text)
		from := strings.Index(c.text, raw)
		if raw == "" {
			continue
		}
		code := c.ref.Kind == evidenceCode || c.ref.Kind == evidenceProject
		if code {
			_, hits := codescan.Redact("", raw)
			if len(hits) > 0 {
				continue
			}
		}
		real := c.ref.Kind == evidenceReal || c.ref.Kind == evidenceRealGap
		clean := privacyBlanks(raw, real)
		if code {
			clean = blankRepository(clean, c.repository)
		}
		if !utf8.ValidString(clean) || strings.TrimSpace(clean) == "" || strings.ContainsAny(clean, "⟦⟧") {
			continue
		}
		question, err := maskFragment(ctx, session, privacyBlanks(c.question, real), false, 160)
		if err != nil {
			return out, err
		}
		masked, err := maskFragment(ctx, session, clean, code, 400-utf8.RuneCountInString(question))
		if err != nil {
			return out, err
		}
		if strings.TrimSpace(masked) == "" || seen[Normalize(masked)] {
			continue
		}
		seen[Normalize(masked)] = true
		out.Evidence = append(out.Evidence, assessmentFragment{
			ID: fmt.Sprintf("V%d", len(out.Evidence)+1), Kind: c.ref.Kind, Evidence: masked, Question: question,
			from: from + c.originAt, raw: c.sourceText(), source: c, session: session,
		})
	}
	return out, nil
}

func maskFragment(ctx context.Context, session *redact.Session, raw string, code bool, limit int) (string, error) {
	// 先做完整脱敏，再沿文本边界截取，避免暴露截断的电话或密钥。
	var err error
	if code {
		raw, err = session.MaskCode(ctx, raw)
		if err != nil {
			return "", err
		}
	}
	raw, err = session.Mask(ctx, raw)
	if err != nil {
		return "", err
	}
	clipped := limitRunes(raw, limit)
	if open, close := strings.LastIndex(clipped, "⟦"), strings.LastIndex(clipped, "⟧"); open > close {
		clipped = clipped[:open]
	}
	return clipped, nil
}

func (input *assessmentInput) modelJSON(ctx context.Context) ([]byte, error) {
	raw, err := json.Marshal(input)
	if err != nil || len(input.Evidence) == 0 {
		return raw, err
	}
	// llmcall 会再次处理消息 JSON。用相同的脱敏规则核对真正送出的片段。
	masked, err := input.Evidence[0].session.Mask(ctx, string(raw))
	if err != nil {
		return nil, err
	}
	var wire assessmentInput
	if err := json.Unmarshal([]byte(masked), &wire); err != nil || len(wire.Evidence) != len(input.Evidence) {
		return nil, errors.New("能力评估脱敏输入格式无效")
	}
	for i := range input.Evidence {
		fragment := wire.Evidence[i]
		if input.Evidence[i].ID != fragment.ID || utf8.RuneCountInString(fragment.Evidence)+utf8.RuneCountInString(fragment.Question) > 400 {
			return nil, errors.New("能力评估片段超过限制")
		}
		input.Evidence[i].Evidence = wire.Evidence[i].Evidence
	}
	return []byte(masked), nil
}

func (f assessmentFragment) locateQuote(quote string) (EvidenceRef, bool) {
	if strings.TrimSpace(quote) == "" || utf8.RuneCountInString(quote) > 400 || strings.ContainsAny(quote, "⟦⟧") {
		return EvidenceRef{}, false
	}
	for start := 0; start <= len(f.Evidence); {
		relative := strings.Index(f.Evidence[start:], quote)
		if relative < 0 {
			break
		}
		at := start + relative
		prefix := f.Evidence[:at]
		var err error
		if f.session != nil {
			prefix, err = f.session.Restore(prefix)
		}
		offset := f.from + len(prefix)
		if err == nil && offset >= 0 && offset+len(quote) <= len(f.raw) && f.raw[offset:offset+len(quote)] == quote {
			ref := f.source.ref
			ref.Offset, ref.Length = offset, len(quote)
			return ref, true
		}
		start = at + len(quote)
	}
	return EvidenceRef{}, false
}

func validateAssessment(raw []byte, input assessmentInput) ([]GradeCheck, string, error) {
	var model struct{ Checks []modelGradeCheck }
	if json.Unmarshal(raw, &model) != nil || len(model.Checks) != len(grades) {
		return nil, "", errors.New("能力评估没有逐一核对五档")
	}
	byGrade := make(map[string]modelGradeCheck, len(grades))
	for _, check := range model.Checks {
		if _, repeated := byGrade[check.Grade]; repeated || !slices.Contains(grades[:], check.Grade) ||
			!slices.Contains([]string{"pass", "partial", "fail", "unknown"}, check.State) || len(check.Refs) > 4 {
			return nil, "", errors.New("能力评估的档位或状态无效")
		}
		byGrade[check.Grade] = check
	}
	checks := make([]GradeCheck, 0, len(grades))
	best := ""
	for _, grade := range grades {
		model := byGrade[grade]
		check := GradeCheck{Grade: grade, State: model.State, Refs: []EvidenceRef{}}
		var strong, supports bool
		for _, cited := range model.Refs {
			for _, f := range input.Evidence {
				if cited.ID != f.ID {
					continue
				}
				ref, ok := f.locateQuote(cited.Quote)
				if !ok || slices.Contains(check.Refs, ref) {
					break
				}
				check.Refs = append(check.Refs, ref)
				supports = supports || f.source.supportsGrade()
				strong = strong || f.source.strong()
				break
			}
		}
		if len(check.Refs) == 0 {
			check.State = "unknown"
		} else if check.State == "pass" && (!supports || (grade == "A" || grade == "B") && !strong) {
			check.State = "partial"
		}
		if check.State == "pass" && best == "" {
			best = grade
		}
		checks = append(checks, check)
	}
	return checks, best, nil
}
