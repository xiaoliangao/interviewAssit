package interview

import (
	"context"
	"regexp"
	"slices"
	"strings"
	"unicode/utf8"

	"cv/internal/apply"
	"cv/internal/gates"
	"cv/internal/profile"
)

type RuneRange struct {
	Start int `json:"start"`
	End   int `json:"end"`
}

type NumberCheck struct {
	ClaimCode    string           `json:"claim_code,omitempty"`
	ExperienceID int64            `json:"experience_id,omitempty"`
	Text         string           `json:"text"`
	Number       string           `json:"number"`
	Range        RuneRange        `json:"range"`
	Backed       bool             `json:"backed"`
	Sources      []profile.Source `json:"sources"`
}

type numberPart struct {
	value string
	span  RuneRange
}

var asciiNumber = regexp.MustCompile(`[0-9０-９]+(?:[,.，．][0-9０-９]+)*`)
var chineseNumber = regexp.MustCompile(`[零〇一二两三四五六七八九十百千万亿]+(?:点[零〇一二三四五六七八九]+)?(?:毫秒|微秒|纳秒|小时|分钟|秒|倍|个百分点|万元|亿元|条|次|人|台|个|元|天|分)`)
var percentile = regexp.MustCompile(`(?i)\bp(?:50|75|90|95|99|999)\b`)
var placeholder = regexp.MustCompile(`⟦[A-Z_]+_[0-9]+⟧`)
var renderedCode = regexp.MustCompile(`(?:^|[\[【 \t])E[0-9]{2,}(?:$|[\]】 ：:\t])`)

func runeRange(text string, indexes []int) RuneRange {
	return RuneRange{Start: utf8.RuneCountInString(text[:indexes[0]]), End: utf8.RuneCountInString(text[:indexes[1]])}
}

func intersects(left, right RuneRange) bool {
	return left.Start < right.End && right.Start < left.End
}

func numberParts(text string, excludeDates bool) []numberPart {
	parts := []numberPart{}
	var ignored []RuneRange
	ignore := []*regexp.Regexp{placeholder, renderedCode, percentile}
	if excludeDates {
		ignore = append(ignore, dateTerm)
	}
	for _, pattern := range ignore {
		for _, pos := range pattern.FindAllStringIndex(text, -1) {
			ignored = append(ignored, runeRange(text, pos))
		}
	}
	runes := []rune(text)
	add := func(span RuneRange) {
		if span.Start < span.End && !slices.ContainsFunc(ignored, func(other RuneRange) bool { return intersects(span, other) }) &&
			!slices.ContainsFunc(parts, func(part numberPart) bool { return intersects(span, part.span) }) {
			parts = append(parts, numberPart{normalizeNumber(string(runes[span.Start:span.End])), span})
		}
	}
	for _, metric := range profile.Metrics(text) {
		add(RuneRange{runeIndex(runes, metric.Start), runeIndex(runes, metric.End)})
	}
	for _, form := range []*regexp.Regexp{asciiNumber, chineseNumber} {
		for _, pos := range form.FindAllStringIndex(text, -1) {
			add(runeRange(text, pos))
		}
	}
	slices.SortFunc(parts, func(a, b numberPart) int { return a.span.Start - b.span.Start })
	return parts
}

func normalizeNumber(text string) string {
	return strings.Map(func(r rune) rune {
		switch {
		case r >= '０' && r <= '９':
			return r - '０' + '0'
		case r == '．':
			return '.'
		case r == ',' || r == '，':
			return -1
		}
		return r
	}, normalizedText(text))
}

func numbers(text string) []string {
	var found []string
	for _, part := range numberParts(text, true) {
		found = append(found, part.value)
	}
	return found
}

func runeIndex(text []rune, utf16Offset int) int {
	for i, r := range text {
		if utf16Offset <= 0 {
			return i
		}
		utf16Offset--
		if r > 0xffff {
			utf16Offset--
		}
	}
	return len(text)
}

func (s *Service) checkNumbers(ctx context.Context, m material) ([]NumberCheck, error) {
	origins, err := s.origins(ctx)
	if err != nil {
		return nil, err
	}
	out := []NumberCheck{}
	seen := make(map[string]bool)
	gate := gates.New()
	add := func(line resumeLine) {
		text := strings.TrimSpace(line.Text)
		if text == "" {
			return
		}
		seen[normalizedText(text)] = true
		o, ok := origins[line.Code]
		var findings []apply.Finding
		if ok {
			findings = gate.Check(ctx, apply.GateInput{Kind: apply.TextResumeLine, Text: text,
				Claims: []apply.SourceClaim{{Code: line.Code, Text: o.claim.Text, Involvement: o.claim.Involvement}}})
		}
		for _, part := range numberParts(text, false) {
			number := NumberCheck{ClaimCode: line.Code, ExperienceID: line.ExperienceID, Text: text,
				Number: string([]rune(text)[part.span.Start:part.span.End]), Range: part.span, Sources: []profile.Source{}}
			newNumber := slices.ContainsFunc(findings, func(f apply.Finding) bool {
				return (f.Gate == apply.GateNewNumber || f.Gate == apply.GateMetricObject) && intersects(part.span, RuneRange{f.Start, f.End})
			})
			if ok && !newNumber {
				number.Backed = slices.ContainsFunc(numberParts(o.claim.Text, false), func(n numberPart) bool { return n.value == part.value })
				for _, source := range o.claim.Sources {
					if !slices.Contains(profile.BackedKinds, source.Kind) {
						continue
					}
					if slices.ContainsFunc(numberParts(source.Excerpt, false), func(n numberPart) bool { return n.value == part.value }) ||
						(number.Backed && source.Excerpt == "") {
						number.Sources = append(number.Sources, source)
					}
				}
				// 自述的指标仍需要独立证据；日期和纯数字可以直接指向原要点。
				if len(profile.Metrics(number.Number)) > 0 {
					number.Backed = len(number.Sources) > 0
				}
			}
			out = append(out, number)
		}
	}
	for _, line := range m.Lines {
		if !seen[normalizedText(line.Text)] {
			add(line)
		}
	}
	for _, text := range strings.Split(m.Text, "\n") {
		norm := normalizedText(text)
		// 快照的裸文本可能还带要点编号；已匹配过的正文只列一次。
		stripped := strings.Trim(renderedCode.ReplaceAllString(norm, ""), "【】[]：:")
		if seen[norm] || seen[stripped] || slices.ContainsFunc(m.Lines, func(line resumeLine) bool {
			return line.Code != "" && strings.Contains(norm, normalizedText(line.Code)) && strings.Contains(norm, normalizedText(line.Text))
		}) {
			continue
		}
		add(resumeLine{Text: text})
	}
	return out, nil
}
