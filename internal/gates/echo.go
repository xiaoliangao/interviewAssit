package gates

import (
	"slices"
	"strings"
	"unicode"

	"cv/internal/apply"
)

var jdTone = strings.Fields("你将 我们需要 我们希望 加入我们 我们期待 期待你 等你来 优先考虑 优先录用 优先聘用 优先选用 优先入职 有相关经验者优先 有经验者优先 经验者优先 者优先 加分项 任职要求 岗位职责 薪资面议 提供具有竞争力的薪酬")

func checkEcho(d document, sources []source, jd string, fields []contact, tech []techTerm) []apply.Finding {
	if jd == "" {
		return nil
	}
	jdDoc := newDocument(jd, true)
	var findings []apply.Finding
	var highlighted []span
	for _, word := range jdTone {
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

	const minimum = 5
	jdFields := findContacts(jdDoc.text)
	inputRuns := echoRuns(d, fields, tech)
	jdRuns := echoRuns(jdDoc, jdFields, findTech(jdDoc.text, jdFields))
	index := make(map[string][][]rune)
	for _, run := range jdRuns {
		runes := foldedRunes(jdDoc.text[run.start:run.end])
		for i := 0; i+minimum <= len(runes); i++ {
			key := string(runes[i : i+minimum])
			index[key] = append(index[key], runes[i:])
		}
	}
	for _, run := range inputRuns {
		original := d.text[run.start:run.end]
		runes := foldedRunes(original)
		offsets := make([]int, 0, len(runes)+1)
		for at := range original {
			offsets = append(offsets, run.start+at)
		}
		offsets = append(offsets, run.end)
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
			s := span{offsets[i], offsets[i+longest]}
			token := strings.ToLower(d.text[s.start:s.end])
			if !slices.ContainsFunc(highlighted, s.overlaps) && !slices.ContainsFunc(sources, func(src source) bool {
				return strings.Contains(strings.ToLower(src.text), token)
			}) {
				findings = append(findings, d.finding(s, apply.GateEcho, "这段连续文字与岗位描述相同，请用自己的话表述。"))
				highlighted = append(highlighted, s)
				i += longest - 1
			}
		}
	}
	return findings
}

func foldedRunes(text string) []rune {
	runes := []rune(text)
	for i, r := range runes {
		runes[i] = unicode.ToLower(r)
	}
	return runes
}

func echoRuns(d document, fields []contact, tech []techTerm) []span {
	var runs []span
	start := 0
	for i, r := range d.raw {
		pos := d.offsets[i]
		s := span{pos, d.offsets[i+1]}
		if isHan(r) || unicode.IsLetter(r) || unicode.IsDigit(r) {
			if !fieldOverlaps(fields, s) && !slices.ContainsFunc(tech, func(t techTerm) bool { return t.overlaps(s) }) {
				continue
			}
		}
		if start < pos {
			runs = append(runs, span{start, pos})
		}
		start = s.end
	}
	if start < len(d.text) {
		runs = append(runs, span{start, len(d.text)})
	}
	return runs
}
