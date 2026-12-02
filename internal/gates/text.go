package gates

import (
	"context"
	"slices"
	"strings"

	"cv/internal/apply"
)

// Text 不持有状态，可以在不同任务间共用。
type Text struct{}

var _ apply.Gate = (*Text)(nil)

func New() *Text { return &Text{} }

// 匹配使用折叠后的字节位置，输出仍按原文的 rune 编号。
type span struct{ start, end int }

func (s span) overlaps(other span) bool { return s.start < other.end && other.start < s.end }

type document struct {
	text    string
	raw     []rune
	offsets []int
}

func newDocument(raw string, fold bool) document {
	d := document{raw: []rune(raw)}
	d.text = raw
	if fold {
		d.text = foldWidth(raw)
	}
	for start := range d.text {
		d.offsets = append(d.offsets, start)
	}
	d.offsets = append(d.offsets, len(d.text))
	return d
}

func foldWidth(raw string) string {
	return strings.Map(func(r rune) rune {
		switch {
		case r >= '！' && r <= '～':
			return r - '！' + '!'
		case r == '　':
			return ' '
		default:
			return r
		}
	}, raw)
}

func (d document) finding(s span, gate apply.GateKind, detail string) apply.Finding {
	start, _ := slices.BinarySearch(d.offsets, s.start)
	end, _ := slices.BinarySearch(d.offsets, s.end)
	return apply.Finding{
		Gate: gate, Start: start, End: end, Token: string(d.raw[start:end]),
		Detail: detail, Hard: gate == apply.GateLength,
	}
}

type source struct {
	text   string
	fact   apply.SourceClaim
	fields []contact
	tech   []techTerm
}

func (*Text) Check(_ context.Context, in apply.GateInput) []apply.Finding {
	d := newDocument(in.Text, true)
	sources := make([]source, 0, len(in.Claims)+1)
	for _, claim := range in.Claims {
		sources = append(sources, source{text: foldWidth(claim.Text), fact: claim})
	}
	if in.Original != "" {
		sources = append(sources, source{text: foldWidth(in.Original)})
	}
	for i := range sources {
		sources[i].fields = findContacts(sources[i].text)
		sources[i].tech = findTech(sources[i].text, sources[i].fields)
	}

	fields := findContacts(d.text)
	tech := findTech(d.text, fields)
	var findings []apply.Finding
	findings = append(findings, checkOverclaim(d, sources)...)
	findings = append(findings, checkNumbers(d, sources, fields, tech)...)
	findings = append(findings, checkTech(d, sources, tech)...)
	cohortContext := in.JD
	if in.Kind == apply.TextGreeting && in.TargetFacts != "" {
		cohortContext += "\n" + in.TargetFacts
	}
	if in.Kind == apply.TextGreeting && in.Identity != nil {
		// 岗位要求的届次不能证明本人届次。
		cohortContext = ""
	}
	findings = append(findings, checkContacts(d, sources, cohortContext, fields)...)
	if in.Kind == apply.TextGreeting && in.Identity != nil {
		valid, invalid := identitySpans(d, *in.Identity, fields)
		// 已单独核对的身份片段不走项目数字和日期闸门，其他位置的相同数字仍须有要点支撑。
		checked := valid
		for _, f := range invalid {
			checked = append(checked, span{d.offsets[f.Start], d.offsets[f.End]})
		}
		findings = slices.DeleteFunc(findings, func(f apply.Finding) bool {
			if f.Gate != apply.GateNewNumber && f.Gate != apply.GateMetricObject && f.Gate != apply.GateNewContact {
				return false
			}
			return slices.ContainsFunc(checked, func(s span) bool { return s.start <= d.offsets[f.Start] && s.end >= d.offsets[f.End] })
		})
		findings = append(findings, invalid...)
	}
	findings = append(findings, checkEcho(d, sources, in.JD, fields, tech, in.Kind)...)
	if in.Kind == apply.TextGreeting && len(d.raw) > GreetingLimit {
		findings = append(findings, d.finding(span{d.offsets[GreetingLimit], len(d.text)}, apply.GateLength, "招呼语最多 90 字，请缩短标出的部分。"))
	}
	findings = slices.DeleteFunc(findings, func(f apply.Finding) bool { return released(in, f) })
	sortFindings(findings)
	return findings
}

func released(in apply.GateInput, f apply.Finding) bool {
	switch f.Gate {
	case apply.GateOverclaim, apply.GateNewNumber, apply.GateNewTech:
	default:
		return false
	}
	// 「属实」由更新后的要点证明。空编号不能确定是同一条目。
	return in.ItemID != "" && slices.ContainsFunc(in.Released, func(r apply.Release) bool {
		return r.Scope == apply.ReleaseOnce && r.ItemID == in.ItemID && r.Gate == f.Gate && r.Token == f.Token
	})
}

func sortFindings(findings []apply.Finding) {
	slices.SortStableFunc(findings, func(a, b apply.Finding) int {
		if a.Start != b.Start {
			return a.Start - b.Start
		}
		if a.End != b.End {
			return b.End - a.End
		}
		return strings.Compare(string(a.Gate), string(b.Gate))
	})
}

func evidenceLabel(sources []source) string {
	var codes []string
	hasOriginal := false
	for _, src := range sources {
		hasOriginal = hasOriginal || src.fact == (apply.SourceClaim{}) && src.text != ""
		if src.fact.Code != "" && !slices.Contains(codes, src.fact.Code) {
			codes = append(codes, src.fact.Code)
		}
	}
	if len(codes) > 0 {
		label := "所引要点 " + strings.Join(codes, "、")
		if hasOriginal {
			label += " 和原文"
		}
		return label
	}
	if hasOriginal {
		return "原文和所引要点"
	}
	return "所引要点"
}
