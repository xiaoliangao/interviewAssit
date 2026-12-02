package gates

import (
	"slices"
	"strings"
	"unicode"

	"cv/internal/apply"
)

var jdTone = strings.Fields("你将 我们需要 我们希望 加入我们 我们期待 期待你 等你来 优先考虑 优先录用 优先聘用 优先选用 优先入职 有相关经验者优先 有经验者优先 经验者优先 者优先 加分项 任职要求 岗位职责 薪资面议 提供具有竞争力的薪酬")

func checkEcho(d document, sources []source, jd string, fields []contact, tech []techTerm, kind apply.TextKind) []apply.Finding {
	if jd == "" {
		return nil
	}
	jdDoc := newDocument(jd, true)
	var findings []apply.Finding
	var highlighted []span
	minimum := 5
	tone := jdTone
	greeting := kind == apply.TextGreeting
	if greeting {
		minimum, tone = 10, nil
	}
	for _, word := range tone {
		if !strings.Contains(jdDoc.text, word) {
			continue
		}
		for from := 0; from < len(d.text); {
			i := strings.Index(d.text[from:], word)
			if i < 0 {
				break
			}
			s := span{from + i, from + i + len(word)}
			from = s.end
			if !slices.ContainsFunc(highlighted, s.overlaps) {
				findings = append(findings, d.finding(s, apply.GateEcho, "这处沿用了岗位描述的招聘口吻。"))
				highlighted = append(highlighted, s)
			}
		}
	}

	jdFields := findContacts(jdDoc.text)
	inputRuns := echoRuns(d, fields, tech, greeting)
	jdRuns := echoRuns(jdDoc, jdFields, findTech(jdDoc.text, jdFields), greeting)
	index := make(map[string][][]rune)
	for _, run := range jdRuns {
		runes := run.letters
		for i := 0; i+minimum <= len(runes); i++ {
			key := string(runes[i : i+minimum])
			index[key] = append(index[key], runes[i:])
		}
	}
	var sourceRuns []string
	for _, src := range sources {
		if greeting {
			for _, run := range echoRuns(newDocument(src.text, false), src.fields, src.tech, true) {
				sourceRuns = append(sourceRuns, string(run.letters))
			}
		} else {
			sourceRuns = append(sourceRuns, strings.ToLower(src.text))
		}
	}
	for _, run := range inputRuns {
		runes := run.letters
		for i := 0; i+minimum <= len(runes); i++ {
			matches := index[string(runes[i:i+minimum])]
			longest := 0
			for _, match := range matches {
				end := minimum
				for end < len(match) && i+end < len(runes) && runes[i+end] == match[end] {
					end++
				}
				longest = max(longest, end)
				if i+longest == len(runes) {
					break
				}
			}
			if longest == 0 {
				continue
			}
			s := span{run.positions[i].start, run.positions[i+longest-1].end}
			token := string(runes[i : i+longest])
			if !slices.ContainsFunc(highlighted, s.overlaps) && !slices.ContainsFunc(sourceRuns, func(src string) bool {
				return strings.Contains(src, token)
			}) {
				findings = append(findings, d.finding(s, apply.GateEcho, "这段连续文字与岗位描述相同，请用自己的话表述。"))
				highlighted = append(highlighted, s)
				i += longest - 1
			}
		}
	}
	return findings
}

type echoRun struct {
	letters   []rune
	positions []span
}

func echoRuns(d document, fields []contact, tech []techTerm, greeting bool) []echoRun {
	var runs []echoRun
	var run echoRun
	for i, r := range d.raw {
		s := span{d.offsets[i], d.offsets[i+1]}
		isTech := slices.ContainsFunc(tech, func(t techTerm) bool {
			return t.overlaps(s) && (!greeting || techNames[t.key] || techAliases[t.key] != "")
		})
		if greeting && (unicode.IsSpace(r) || isTech) {
			continue
		}
		if !isTech && !fieldOverlaps(fields, s) && (unicode.IsLetter(r) || unicode.IsDigit(r)) {
			folded, _ := nextRune(d.text[s.start:s.end])
			run.letters = append(run.letters, unicode.ToLower(folded))
			run.positions = append(run.positions, s)
		} else if len(run.letters) != 0 {
			runs = append(runs, run)
			run = echoRun{}
		}
	}
	if len(run.letters) != 0 {
		runs = append(runs, run)
	}
	return runs
}
