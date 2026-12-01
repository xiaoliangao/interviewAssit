package tailor

import (
	"context"
	"regexp"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"

	"cv/internal/apply"
)

const evidenceGate apply.GateKind = "evidence"

var summaryID = regexp.MustCompile(`^summary-[1-9][0-9]{0,2}$`)
var skillID = regexp.MustCompile(`^skill-[1-9][0-9]{0,2}$`)

// 数值比较使用字面记法。量级、单位和小数位都不能通过换算取得。
var numeral = regexp.MustCompile(`(?:百分之[ \t]*)?(?:[+＋−-]?[\p{Nd}]+(?:(?:[.,．，][\p{Nd}]+)+)?(?:[eE][+＋−-]?[\p{Nd}]+)?(?:[ \t]*(?i:%|％|‰|qps\b|rps\b|tps\b|fps\b|[kmgt]i?b(?:/s)?\b|[munμµ]?s\b|bytes?\b|min\b|h\b|[kmb]\b|万|亿|毫秒|微秒|纳秒|秒|分钟|小时|倍|元|人|次|条|天|个|行|月|年))?|[零〇一二两三四五六七八九十百千万亿壹贰叁肆伍陆柒捌玖拾佰仟]+(?:点[零〇一二两三四五六七八九]+)?(?:毫秒|微秒|纳秒|秒|分钟|小时|倍|元|人|次|条|天|个|行|月|年)?)`)

func literalNumbers(text string, claims []apply.SourceClaim, releases []apply.Release, id string) []apply.Finding {
	allowed := make(map[string]bool)
	for _, claim := range claims {
		for _, pos := range numberPositions(claim.Text) {
			allowed[claim.Text[pos[0]:pos[1]]] = true
		}
	}
	var findings []apply.Finding
	for _, pos := range numberPositions(text) {
		token := text[pos[0]:pos[1]]
		if allowed[token] || slices.ContainsFunc(releases, func(r apply.Release) bool {
			return r.Scope == apply.ReleaseOnce && r.ItemID == id && r.Gate == apply.GateNewNumber && r.Token == token
		}) {
			continue
		}
		start := utf8.RuneCountInString(text[:pos[0]])
		findings = append(findings, apply.Finding{Gate: apply.GateNewNumber, Start: start,
			End: start + utf8.RuneCountInString(token), Token: token, Detail: "数字须逐字出自所引用的要点。"})
	}
	return findings
}

func numberPositions(text string) [][]int {
	return slices.DeleteFunc(numeral.FindAllStringIndex(text, -1), func(pos []int) bool {
		token := text[pos[0]:pos[1]]
		magnitude := strings.TrimLeft(strings.TrimPrefix(token, "百分之"), " \t+＋−-")
		first, _ := utf8.DecodeRuneInString(magnitude)
		if unicode.IsDigit(first) {
			return endsInIdentifier(text[:pos[0]], token)
		}
		char, n := utf8.DecodeRuneInString(token)
		if n != len(token) || !unicode.Is(unicode.Han, char) || strings.ContainsRune("十百千万亿拾佰仟", char) {
			return false
		}
		next, _ := utf8.DecodeRuneInString(text[pos[1]:])
		before, _ := utf8.DecodeLastRuneInString(text[:pos[0]])
		// 区分汉语数词和「进一步」「统一」这样的固定用法。
		return !strings.ContainsRune("第为达计共至到", before) &&
			!strings.ContainsRune("个条次数倍份家项块类人台套种笔张篇页组款批成折级路列万元秒周天日月年", next)
	})
}

func endsInIdentifier(prefix, token string) bool {
	// 与 G 的数字闸门一致，P99 和 SDK2.0 的数字属于标识。
	before, width := utf8.DecodeLastRuneInString(prefix)
	if unicode.IsDigit(before) && (strings.HasPrefix(token, "-") || strings.HasPrefix(token, "－")) {
		// 紧接数字的短横线可分隔范围，比如 100-200ms。
		return false
	}
	if before == '.' || before == '．' {
		before, _ = utf8.DecodeLastRuneInString(prefix[:len(prefix)-width])
	}
	if '！' <= before && before <= '～' {
		before -= '！' - '!'
	}
	return before == '_' || (before < utf8.RuneSelf && (unicode.IsLetter(before) || unicode.IsDigit(before)))
}

func evidenceFinding(line Line, detail string) apply.Finding {
	return apply.Finding{Gate: evidenceGate, End: utf8.RuneCountInString(line.Text), Detail: detail, Hard: true}
}

func (s *Service) check(ctx context.Context, line Line, kind apply.TextKind, m materials, jd string) []apply.Finding {
	var claims []apply.SourceClaim
	seen := make(map[string]bool)
	for _, code := range line.ClaimCodes {
		source, ok := m.claims[code]
		if !ok || seen[code] {
			return []apply.Finding{evidenceFinding(line, "引用的要点不存在或重复。")}
		}
		seen[code] = true
		claims = append(claims, apply.SourceClaim{
			Code: code, Text: source.promptText, Involvement: source.claim.Involvement, Experience: source.experienceText,
		})
	}
	if len(claims) == 0 {
		return []apply.Finding{evidenceFinding(line, "请为这一行引用至少一个已确认的要点。")}
	}
	if strings.TrimSpace(line.Text) == "" {
		return []apply.Finding{evidenceFinding(line, "这行没有可用的文字。")}
	}
	findings := literalNumbers(line.Text, claims, line.Releases, line.ID)
	for _, finding := range s.Gate.Check(ctx, apply.GateInput{
		Kind: kind, ItemID: line.ID, Text: line.Text, Original: line.Original,
		Claims: claims, JD: jd, Released: line.Releases,
	}) {
		index := slices.IndexFunc(findings, func(previous apply.Finding) bool {
			return previous.Gate == finding.Gate && previous.Start == finding.Start && previous.End == finding.End
		})
		if index < 0 {
			findings = append(findings, finding)
		} else if finding.Hard {
			findings[index] = finding
		}
	}
	slices.SortStableFunc(findings, func(a, b apply.Finding) int {
		if a.Start != b.Start {
			return a.Start - b.Start
		}
		return b.End - a.End
	})
	return findings
}

func modelOriginal(candidate modelLine, original Line) Line {
	return Line{
		ID: candidate.ID, Text: candidate.Text, Original: original.Text,
		ClaimCodes: candidate.ClaimCodes, Op: candidate.Op, Status: Normal,
	}
}

func (s *Service) checkCandidate(ctx context.Context, dc draftContext, candidate modelLine, original Line, kind apply.TextKind, selected map[string]bool) Line {
	line := modelOriginal(candidate, original)
	if candidate.Op == apply.OpDelete {
		line.Status = Deleted
		line.Text = original.Text
		line.ClaimCodes = original.ClaimCodes
		return line
	}
	for _, code := range candidate.ClaimCodes {
		if !selected[code] {
			line.Findings = []apply.Finding{evidenceFinding(line, "这行引用了母版未选入或不存在的要点。")}
			break
		}
	}
	if len(line.Findings) == 0 {
		valid := kind != apply.TextResumeLine && line.Op == apply.OpReword
		if kind == apply.TextResumeLine {
			same := slices.Equal(line.ClaimCodes, original.ClaimCodes)
			switch candidate.Op {
			case apply.OpKeep, apply.OpReorder:
				valid = same && line.Text == original.Text
			case apply.OpReword:
				valid = same
			case apply.OpMerge:
				valid = len(line.ClaimCodes) >= 2 && slices.Contains(line.ClaimCodes, line.ID)
				for _, code := range line.ClaimCodes {
					valid = valid && dc.m.claims[code].experience.ID == dc.m.claims[line.ID].experience.ID
				}
			}
		}
		if !valid {
			line.Findings = []apply.Finding{evidenceFinding(line, "这行的修改类型与母版或引用不符。")}
		} else {
			line.Findings = s.check(ctx, line, kind, dc.m, dc.jd)
		}
	}
	if len(line.Findings) > 0 {
		line.Status = Marked
	}
	return line
}

func masterLines(base Content) (map[string]Line, map[string]bool) {
	originals := make(map[string]Line)
	selected := make(map[string]bool)
	for _, section := range base.Sections {
		for _, line := range section.Lines {
			originals[line.ID], selected[line.ID] = line, true
		}
	}
	return originals, selected
}

func (s *Service) checkDraft(ctx context.Context, dc draftContext, draft draftOutput) Content {
	content := Content{Schema: 1, Sections: []Section{}, Summary: []Line{}, Skills: []Line{}}
	originals, selected := masterLines(dc.base)
	seen := make(map[string]bool)
	sections := make(map[int64]int)
	add := func(line Line) {
		experience := dc.m.claims[line.ID].experience
		i, ok := sections[experience.ID]
		if !ok {
			i = len(content.Sections)
			content.Sections = append(content.Sections, Section{ExperienceID: experience.ID, Kind: experience.Kind})
			sections[experience.ID] = i
		}
		content.Sections[i].Lines = append(content.Sections[i].Lines, line)
	}
	for _, candidate := range draft.Lines {
		original, ok := originals[candidate.ID]
		if ok && !seen[candidate.ID] {
			seen[candidate.ID] = true
			add(s.checkCandidate(ctx, dc, candidate, original, apply.TextResumeLine, selected))
		}
	}
	for _, section := range dc.base.Sections {
		for _, original := range section.Lines {
			if !seen[original.ID] {
				original.Op, original.Status = apply.OpDelete, Deleted
				add(original)
			}
		}
	}
	for _, pair := range []struct {
		input []modelLine
		out   *[]Line
		kind  apply.TextKind
		id    *regexp.Regexp
	}{
		{draft.Summary, &content.Summary, apply.TextSummary, summaryID},
		{draft.Skills, &content.Skills, apply.TextSkills, skillID},
	} {
		for _, candidate := range pair.input {
			if pair.id.MatchString(candidate.ID) && !seen[candidate.ID] {
				seen[candidate.ID] = true
				*pair.out = append(*pair.out, s.checkCandidate(ctx, dc, candidate, Line{}, pair.kind, selected))
			}
		}
	}
	checkDuplicates(&content)
	return content
}

func checkDuplicates(content *Content) {
	// 单独保留了一条要点时，合并行不能再复述同一条。
	for i := range content.Sections {
		lines := content.Sections[i].Lines
		kept := make(map[string]bool)
		for _, line := range lines {
			if line.Status == Normal && line.Op != apply.OpMerge {
				kept[line.ID] = true
			}
		}
		for j := range lines {
			line := &lines[j]
			if line.Status != Normal || line.Op != apply.OpMerge {
				continue
			}
			if slices.ContainsFunc(line.ClaimCodes, func(code string) bool { return kept[code] }) {
				line.Findings = []apply.Finding{evidenceFinding(*line, "合并行与其他行重复用了同一个要点。")}
				line.Status = Marked
				continue
			}
			for _, code := range line.ClaimCodes {
				kept[code] = true
			}
		}
	}
}

func (s *Service) applyRepairs(ctx context.Context, dc draftContext, content *Content, rewrite draftOutput) {
	originals, selected := masterLines(dc.base)
	byKind := map[apply.TextKind][]modelLine{
		apply.TextResumeLine: rewrite.Lines, apply.TextSummary: rewrite.Summary, apply.TextSkills: rewrite.Skills,
	}
	foreachLine(content, func(kind apply.TextKind, line *Line) {
		if line.Status != Marked {
			return
		}
		candidates := byKind[kind]
		index := slices.IndexFunc(candidates, func(candidate modelLine) bool { return candidate.ID == line.ID })
		if index < 0 {
			return
		}
		repaired := s.checkCandidate(ctx, dc, candidates[index], originals[line.ID], kind, selected)
		if repaired.Status == Deleted {
			line.Op, line.Status = apply.OpDelete, Deleted
		} else {
			*line = repaired
		}
	})
	checkDuplicates(content)
	foreachLine(content, func(_ apply.TextKind, line *Line) {
		if line.Status == Marked && slices.ContainsFunc(line.Findings, func(f apply.Finding) bool { return !canRelease(f) }) {
			line.Status, line.Op = Deleted, apply.OpDelete
		}
		if line.Status == Deleted {
			line.ClaimCodes = slices.DeleteFunc(line.ClaimCodes, func(code string) bool { return !selected[code] })
			if len(line.ClaimCodes) == 0 && selected[line.ID] {
				line.ClaimCodes = []string{line.ID}
			}
		}
	})
}
