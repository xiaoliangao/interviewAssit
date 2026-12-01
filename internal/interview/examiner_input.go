package interview

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"cv/internal/llm/redact"
)

const (
	examinerRecentAnswers = 4
	examinerRecentBytes   = 5600
	examinerSummaryBytes  = 1200
	examinerResumeBytes   = 4600
	examinerPoolBytes     = 2200
	examinerCoverageBytes = 2400
)

type examinerQuestion struct {
	Index int    `json:"index"`
	Text  string `json:"text"`
	Asked bool   `json:"asked"`
}

type examinerResume struct {
	Lines []resumeLine `json:"lines"`
}

type examinerInput struct {
	Resume           examinerResume     `json:"resume"`
	Pool             []examinerQuestion `json:"question_pool"`
	Recent           []SpokenLine       `json:"transcript"`
	Earlier          string             `json:"earlier_summary,omitempty"`
	Coverage         []CoverageItem     `json:"coverage"`
	CurrentClaim     string             `json:"current_claim,omitempty"`
	AnswerNumber     int                `json:"answer_number"`
	MaxFollowUps     int                `json:"max_follow_ups"`
	RemainingSeconds int64              `json:"remaining_seconds"`
}

func maskedResume(ctx context.Context, mask *redact.Session, original []resumeLine) ([]resumeLine, error) {
	lines := slices.Clone(original)
	if lines == nil {
		lines = []resumeLine{}
	}
	for i := range lines {
		for _, field := range []*string{&lines[i].Experience, &lines[i].Text, &lines[i].Period} {
			value, err := mask.Mask(ctx, *field)
			if err != nil {
				return nil, err
			}
			*field = value
		}
	}
	return lines, nil
}

func buildExaminerInput(ctx context.Context, mask *redact.Session, original []resumeLine, state mockState,
	transcript Transcript, answerTurn int, remaining time.Duration, number int) (examinerInput, error) {
	input := examinerInput{
		Resume: examinerResume{Lines: []resumeLine{}}, Pool: []examinerQuestion{}, Recent: []SpokenLine{}, Coverage: []CoverageItem{},
		AnswerNumber: number, MaxFollowUps: state.Options.MaxFollowUps, RemainingSeconds: int64(max(0, remaining).Seconds()),
	}
	// 把正回答的经历和还没问过的经历放在前面，材料较长时优先保留它们。
	var currentID int64
	asked := make(map[int64]bool)
	poolAsked := make(map[int]bool)
	for _, v := range state.Visits {
		if v.Turn < answerTurn {
			input.CurrentClaim, currentID = v.ClaimCode, v.ExperienceID
		}
		asked[v.ExperienceID] = true
		if v.PoolIndex != nil {
			poolAsked[*v.PoolIndex] = true
		}
	}
	priority := func(id int64) int {
		if id == currentID {
			return 0
		}
		if !asked[id] {
			return 1
		}
		return 2
	}
	lines, err := maskedResume(ctx, mask, original)
	if err != nil {
		return input, err
	}
	slices.SortStableFunc(lines, func(a, b resumeLine) int { return priority(a.ExperienceID) - priority(b.ExperienceID) })
	budget := examinerResumeBytes
	for _, line := range lines {
		line.Experience = clipMasked(line.Experience, 200)
		line.Text = clipMasked(line.Text, 600)
		line.Period = clipMasked(line.Period, 80)
		if budget -= jsonBytes(line) + 1; budget < 0 {
			break
		}
		input.Resume.Lines = append(input.Resume.Lines, line)
	}

	budget = examinerPoolBytes
	for i, q := range state.Pool {
		text, err := mask.Mask(ctx, q.Text)
		if err != nil {
			return input, err
		}
		item := examinerQuestion{Index: i, Text: clipMasked(text, 360), Asked: poolAsked[i]}
		if budget -= jsonBytes(item) + 1; budget < 0 {
			break
		}
		input.Pool = append(input.Pool, item)
	}
	items := coverage(state, currentID)
	slices.SortStableFunc(items, func(a, b CoverageItem) int { return priority(a.ExperienceID) - priority(b.ExperienceID) })
	budget = examinerCoverageBytes
	for _, item := range items {
		// 编号可与简历对应，覆盖表无需重复经历标题。
		item.Experience = ""
		if budget -= jsonBytes(item) + 1; budget < 0 {
			break
		}
		input.Coverage = append(input.Coverage, item)
	}

	firstRecent := max(1, answerTurn-examinerRecentAnswers)
	budget = examinerRecentBytes
	for i := len(transcript.Lines) - 1; i >= 0; i-- {
		line := transcript.Lines[i]
		if line.Turn < firstRecent || budget < 512 {
			break
		}
		if line.Transition {
			continue
		}
		masked, err := mask.Mask(ctx, line.Text)
		if err != nil {
			return input, err
		}
		line.Text = clipMasked(masked, budget-256)
		for jsonBytes(line)+1 > budget {
			line.Text = clipMasked(line.Text, len(line.Text)/2)
		}
		budget -= jsonBytes(line) + 1
		input.Recent = append(input.Recent, line)
	}
	slices.Reverse(input.Recent)
	if len(input.Recent) > 0 {
		// 超出全文预算的旧答也进入本地摘录。
		firstRecent = input.Recent[0].Turn
	}
	excerpts := []string{}
	budget = examinerSummaryBytes
	for i := len(transcript.Lines) - 1; i >= 0 && budget > 0; i-- {
		line := transcript.Lines[i]
		if line.Turn >= firstRecent || line.Speaker != "candidate" {
			continue
		}
		masked, err := mask.Mask(ctx, line.Text)
		if err != nil {
			return input, err
		}
		lineText := fmt.Sprintf("第 %d 轮回答摘录：%s", line.Turn, clipMasked(masked, 160))
		if budget -= jsonBytes(lineText) + 2; budget < 0 {
			break
		}
		excerpts = append(excerpts, lineText)
	}
	slices.Reverse(excerpts)
	input.Earlier = strings.Join(excerpts, "\n")
	if jsonBytes(input)+len(examinerPrompt)+len(examinerSchema)+1024 > examinerInputTokens {
		return input, errors.New("主考官的面试材料超过发送上限")
	}
	return input, nil
}

func jsonBytes(value any) int {
	// 这里只计量本文件内由字符串和整数构成的 JSON。
	raw, _ := json.Marshal(value)
	return len(raw)
}

func clipMasked(text string, limit int) string {
	if len(text) <= limit {
		return text
	}
	for limit > 0 && !utf8.RuneStart(text[limit]) {
		limit--
	}
	head := text[:limit]
	// 保留完整占位符，避免下游还原时把截断的占位符视作错误。
	if start := strings.LastIndex(head, "⟦"); start > strings.LastIndex(head, "⟧") {
		head = head[:start]
	}
	return head
}
