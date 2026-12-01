package ability

import (
	"cmp"
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"slices"
	"strings"

	"cv/internal/followup"
	"cv/internal/store/sqlitegen"
)

const (
	evidenceClaim   = "claim"
	evidenceProject = "project"
	evidenceCode    = "verified_code"
	evidenceMock    = "mock_answer"
	evidenceCorrect = "mock_correct"
	evidenceReal    = "real_recap"
	evidenceMockGap = "mock_gap"
	evidenceRealGap = "real_gap"
)

// EvidenceRef 以 UTF-8 字节定位本机来源中的原文，来源哈希变化后定位失效。
type EvidenceRef struct {
	Kind       string `json:"kind"`
	ID         int64  `json:"id"`
	SubIndex   int    `json:"sub_index"`
	SourceHash string `json:"source_hash"`
	Offset     int    `json:"offset"`
	Length     int    `json:"length"`
	ClaimID    int64  `json:"claim_id,omitempty"`
}

type EvidenceLink struct {
	Kind     string `json:"kind"`
	ID       int64  `json:"id"`
	SubIndex int    `json:"sub_index,omitempty"`
}

type evidenceCandidate struct {
	ref         EvidenceRef
	link        EvidenceLink
	text        string
	original    string
	originAt    int
	question    string
	related     string
	libraryID   int64
	pinnedSkill int64
	date        int64
	match       int
	repository  string
}

type evidenceSet struct {
	rows       []evidenceCandidate
	claimCodes map[int64]string
}

type evidenceSnapshot struct {
	candidates []evidenceCandidate
	hash       string
}

func hashParts(parts ...any) string {
	raw, _ := json.Marshal(parts)
	return fmt.Sprintf("%x", sha256.Sum256(raw))
}

func (c *evidenceCandidate) fingerprint(extra ...any) {
	c.ref.SourceHash = hashParts(c.ref.Kind, c.ref.ID, c.ref.SubIndex, c.ref.ClaimID, c.text, c.question, c.related, c.libraryID, extra)
}

func evidenceRows(ctx context.Context, q *sqlitegen.Queries, targetID int64) (evidenceSet, error) {
	result := evidenceSet{claimCodes: make(map[int64]string)}
	claims, err := q.AbilityConfirmedClaims(ctx)
	if err != nil {
		return result, err
	}
	claimText := make(map[int64]string, len(claims))
	for _, row := range claims {
		result.claimCodes[row.ID] = row.Code
		claimText[row.ID] = row.Text
		if strings.TrimSpace(row.Text) == "" {
			continue
		}
		c := evidenceCandidate{ref: EvidenceRef{Kind: evidenceClaim, ID: row.ID, ClaimID: row.ID},
			link: EvidenceLink{Kind: "claim", ID: row.ID}, text: row.Text, date: row.CreatedAt}
		c.fingerprint(row.Code)
		result.rows = append(result.rows, c)
	}
	project, err := q.AbilityProjectSources(ctx)
	if err != nil {
		return result, err
	}
	for _, row := range project {
		if strings.TrimSpace(row.Excerpt.String) == "" {
			continue
		}
		kind := evidenceProject
		if row.AbilityCodeVerified == 1 {
			kind = evidenceCode
		}
		c := evidenceCandidate{ref: EvidenceRef{Kind: kind, ID: row.ID, ClaimID: row.ClaimID},
			link: EvidenceLink{Kind: "claim_source", ID: row.ID}, text: row.Excerpt.String,
			related: claimText[row.ClaimID], date: row.CreatedAt, repository: row.Ref}
		c.fingerprint(row.Kind, row.Ref)
		result.rows = append(result.rows, c)
	}
	rows, err := q.AbilityEvidenceInterviews(ctx, targetID)
	if err != nil {
		return result, err
	}
	var questionIDs []int64
	for _, row := range rows {
		if row.Kind == "real" {
			result.rows = append(result.rows, realEvidence(row)...)
			continue
		}
		for _, c := range mockEvidence(row, targetID) {
			if c.libraryID > 0 && !slices.Contains(questionIDs, c.libraryID) {
				questionIDs = append(questionIDs, c.libraryID)
			}
			result.rows = append(result.rows, c)
		}
	}
	if len(questionIDs) > 0 {
		encoded, err := json.Marshal(questionIDs)
		if err != nil {
			return result, err
		}
		questions, err := q.AbilityQuestionNames(ctx, string(encoded))
		if err != nil {
			return result, err
		}
		names := make(map[int64]string, len(questions))
		for _, question := range questions {
			names[question.ID] = question.Text
		}
		for i := range result.rows {
			c := &result.rows[i]
			if c.libraryID != 0 {
				c.related = names[c.libraryID]
				c.ref.SourceHash = hashParts(c.ref.SourceHash, c.related)
			}
		}
	}
	return result, nil
}

func mockEvidence(row sqlitegen.AbilityEvidenceInterviewsRow, targetID int64) []evidenceCandidate {
	var meta struct {
		TargetID int64 `json:"target_id"`
		Source   struct {
			TargetID int64 `json:"target_id"`
		} `json:"source"`
		Visits []struct {
			Turn    int                 `json:"turn"`
			Ability *AbilityQuestionRef `json:"ability"`
		} `json:"visits"`
	}
	var review struct {
		Questions []struct {
			Index         int                 `json:"index"`
			Turn          int                 `json:"turn"`
			LibraryID     int64               `json:"library_id"`
			Question      string              `json:"question"`
			Answer        string              `json:"answer"`
			Weak          bool                `json:"weak"`
			AnswerVerdict string              `json:"answer_verdict"`
			AnswerQuote   string              `json:"answer_quote"`
			Ability       *AbilityQuestionRef `json:"ability"`
		} `json:"questions"`
	}
	if json.Unmarshal([]byte(row.Meta.String), &meta) != nil && row.Meta.Valid ||
		json.Unmarshal([]byte(row.Review.String), &review) != nil {
		return nil
	}
	known := make(map[int]int)
	for _, question := range review.Questions {
		known[question.Index]++
	}
	var result []evidenceCandidate
	for _, question := range review.Questions {
		if question.Index < 0 || known[question.Index] != 1 || question.Turn <= 0 || strings.TrimSpace(question.Question) == "" {
			continue
		}
		for _, v := range meta.Visits {
			if v.Turn == question.Turn && v.Ability != nil {
				question.Ability = v.Ability
				break
			}
		}
		direction := meta.TargetID
		if direction == 0 {
			direction = meta.Source.TargetID
		}
		if question.Ability != nil && question.Ability.TargetID > 0 {
			direction = question.Ability.TargetID
		}
		if row.ApplicationID.Valid {
			direction = row.ApplicationTargetID.Int64
		}
		if direction <= 0 || direction != targetID {
			continue
		}
		kind, text := evidenceMock, question.Answer
		if question.AnswerVerdict == "correct" && !question.Weak && strings.TrimSpace(question.AnswerQuote) != "" &&
			len([]rune(question.AnswerQuote)) <= 400 && strings.Contains(question.Answer, question.AnswerQuote) {
			kind, text = evidenceCorrect, question.AnswerQuote
		} else if strings.TrimSpace(text) == "" {
			if !question.Weak {
				continue
			}
			kind, text = evidenceMockGap, question.Question
		}
		c := evidenceCandidate{ref: EvidenceRef{Kind: kind, ID: row.ID, SubIndex: question.Index},
			link: EvidenceLink{Kind: "mock", ID: row.ID, SubIndex: question.Index}, text: text,
			question: question.Question, libraryID: question.LibraryID, date: row.EndedAt.Int64}
		if kind == evidenceCorrect {
			c.original = question.Answer
			c.originAt = strings.Index(question.Answer, c.text)
		}
		if question.Ability != nil && question.Ability.TargetID == targetID {
			c.pinnedSkill = question.Ability.SkillID
		}
		c.fingerprint(question.Turn, question.Answer, question.AnswerVerdict, question.Weak, question.Ability)
		result = append(result, c)
	}
	return result
}

func realEvidence(row sqlitegen.AbilityEvidenceInterviewsRow) []evidenceCandidate {
	var recap followup.Recap
	if json.Unmarshal([]byte(row.Recap.String), &recap) != nil || recap.Skipped {
		return nil
	}
	answers := make(map[int]string, len(recap.Answers))
	for _, answer := range recap.Answers {
		if _, exists := answers[answer.AskedIndex]; exists {
			answers[answer.AskedIndex] = ""
		} else {
			answers[answer.AskedIndex] = answer.Answer
		}
	}
	var result []evidenceCandidate
	for i, question := range recap.Asked {
		if strings.TrimSpace(question) == "" {
			continue
		}
		kind, text := evidenceReal, answers[i]
		if strings.TrimSpace(text) == "" {
			if !slices.ContainsFunc(recap.Weak, func(weak string) bool {
				return Normalize(question) == Normalize(weak)
			}) {
				continue
			}
			kind, text = evidenceRealGap, question
		}
		c := evidenceCandidate{ref: EvidenceRef{Kind: kind, ID: row.ID, SubIndex: i},
			link: EvidenceLink{Kind: "real", ID: row.ID, SubIndex: i}, text: text,
			question: question, date: row.CreatedAt}
		c.fingerprint()
		result = append(result, c)
	}
	return result
}

func matchEvidence(matcher Matcher, key, text string) bool {
	return slices.ContainsFunc(matcher.Match(text), func(match Match) bool { return match.Key == key })
}

func compareLinks(a, b EvidenceLink) int {
	return cmp.Or(cmp.Compare(a.Kind, b.Kind), cmp.Compare(a.ID, b.ID), cmp.Compare(a.SubIndex, b.SubIndex))
}

func (set evidenceSet) snapshot(skill Skill, matcher Matcher, questionIDs []int64) evidenceSnapshot {
	var links []EvidenceLink
	_ = json.Unmarshal(skill.EvidenceLinks, &links)
	slices.SortFunc(links, compareLinks)
	var result evidenceSnapshot
	type signature struct {
		Kind  string
		ID    int64
		Index int
		Hash  string
		Match int
	}
	signatures := []signature{}
	for _, c := range set.rows {
		switch {
		case c.pinnedSkill == skill.ID, slices.Contains(links, c.link):
			c.match = 3
		case c.pinnedSkill > 0:
			// 固定题已有明确的逐题归属，只有用户另行确认的链接可以扩展它。
			continue
		case c.libraryID > 0 && (slices.Contains(questionIDs, c.libraryID) ||
			slices.Contains(links, EvidenceLink{Kind: "question", ID: c.libraryID})):
			c.match = 3
		case matchEvidence(matcher, skill.Key, c.question), matchEvidence(matcher, skill.Key, c.text):
			c.match = 2
		case matchEvidence(matcher, skill.Key, c.related):
			c.match = 1
		default:
			continue
		}
		result.candidates = append(result.candidates, c)
		signatures = append(signatures, signature{c.ref.Kind, c.ref.ID, c.ref.SubIndex, c.ref.SourceHash, c.match})
	}
	slices.SortFunc(signatures, func(a, b signature) int {
		return cmp.Or(cmp.Compare(a.Kind, b.Kind), cmp.Compare(a.ID, b.ID), cmp.Compare(a.Index, b.Index))
	})
	result.hash = hashParts(skill.RubricVersion, links, signatures)
	return result
}

func (c evidenceCandidate) supportsGrade() bool {
	return c.ref.Kind != evidenceRealGap && c.ref.Kind != evidenceMockGap
}

func (c evidenceCandidate) strong() bool {
	return c.ref.Kind == evidenceCode || c.ref.Kind == evidenceCorrect
}

func (c evidenceCandidate) sourceText() string {
	if c.original != "" {
		return c.original
	}
	return c.text
}
