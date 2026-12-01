package gates

import (
	"regexp"
	"slices"
	"strings"
	"unicode"

	"cv/internal/apply"
	"cv/internal/profile"
)

const (
	leadVerb = iota + 1
	expertVerb
	handsOnVerb
)

type claimVerb struct {
	word  string
	level int
}

// 强动词和参与动词共用匹配规则。参与动词只用于识别「了解」写成实做。
var claimVerbs = []claimVerb{
	{"从零搭建", leadVerb}, {"从零构建", leadVerb}, {"从零到一", leadVerb}, {"从 0 到 1", leadVerb}, {"从0到1", leadVerb}, {"全权负责", leadVerb},
	{"独立负责", leadVerb}, {"独立完成", leadVerb}, {"独立开发", leadVerb}, {"独立设计", leadVerb},
	{"架构设计", leadVerb}, {"主导", leadVerb}, {"负责", leadVerb}, {"牵头", leadVerb}, {"独立", leadVerb},
	{"统筹", leadVerb}, {"领导", leadVerb}, {"带领", leadVerb}, {"主责", leadVerb}, {"端到端负责", leadVerb},
	{"精通", expertVerb}, {"资深", expertVerb}, {"深入掌握", expertVerb},
	{"参与", handsOnVerb}, {"协助", handsOnVerb}, {"用过", handsOnVerb}, {"使用", handsOnVerb}, {"应用", handsOnVerb},
	{"完成", handsOnVerb}, {"开发", handsOnVerb}, {"实现", handsOnVerb}, {"搭建", handsOnVerb}, {"构建", handsOnVerb},
	{"设计", handsOnVerb}, {"编写", handsOnVerb}, {"修复", handsOnVerb}, {"部署", handsOnVerb}, {"迁移", handsOnVerb},
	{"优化", handsOnVerb}, {"交付", handsOnVerb}, {"上线", handsOnVerb}, {"落地", handsOnVerb}, {"维护", handsOnVerb},
	{"改造", handsOnVerb}, {"改进", handsOnVerb}, {"排查", handsOnVerb}, {"接入", handsOnVerb}, {"集成", handsOnVerb},
	{"测试", handsOnVerb}, {"验证", handsOnVerb}, {"调研", handsOnVerb}, {"推动", handsOnVerb}, {"贡献", handsOnVerb},
}

var claimPattern = regexp.MustCompile(func() string {
	words := make([]string, 0, len(claimVerbs))
	for _, verb := range claimVerbs {
		words = append(words, regexp.QuoteMeta(verb.word))
	}
	slices.SortStableFunc(words, func(a, b string) int { return len(b) - len(a) })
	return strings.Join(words, "|")
}())

func (*Text) OverclaimWords() []string {
	var words []string
	for _, verb := range claimVerbs {
		if verb.level != handsOnVerb {
			words = append(words, verb.word)
		}
	}
	return words
}

func checkOverclaim(d document, sources []source) []apply.Finding {
	var findings []apply.Finding
	for _, pos := range claimPattern.FindAllStringIndex(d.text, -1) {
		word := d.text[pos[0]:pos[1]]
		verb := claimVerbs[slices.IndexFunc(claimVerbs, func(v claimVerb) bool { return v.word == word })]
		prefix := d.text[:pos[0]]
		clause := actionClause(prefix)
		if describesKnowledge(clause, d.text[pos[1]:], verb) {
			continue
		}
		detail := involvementReason(actionSources(d.text, span{pos[0], pos[1]}, sources), verb)
		if detail == "" && verb.level != handsOnVerb && !sourceHasVerb(sources, word) {
			detail = evidenceLabel(sources) + "里没有「" + word + "」这项表述。"
		}
		if detail != "" {
			findings = append(findings, d.finding(span{pos[0], pos[1]}, apply.GateOverclaim, detail))
		}
	}
	return findings
}

func actionClause(prefix string) string {
	if i := strings.LastIndexAny(prefix, "，,。；;！？!?、：:\n\r"); i >= 0 {
		_, size := nextRune(prefix[i:])
		return prefix[i+size:]
	}
	return prefix
}

func describesKnowledge(prefix, after string, verb claimVerb) bool {
	before := strings.TrimSpace(prefix)
	switch verb.word {
	case "负责":
		if strings.HasPrefix(after, "人") && strings.HasSuffix(before, "向") {
			return true
		}
	case "领导":
		if strings.HasPrefix(after, "下") || strings.HasSuffix(before, "在") || strings.HasSuffix(before, "向") {
			return true
		}
	case "独立":
		if startsWithAny(strings.TrimSpace(after), "性", "组件", "模块", "服务", "进程", "分支", "于") {
			return true
		}
	}
	if endsWithAny(before, "未", "并非", "没有", "尚未", "未曾", "不曾") {
		return true
	}
	if verb.level == expertVerb {
		return false
	}
	// 「参与开发」中的名词和动词在一条短语里。保留参与这个角色。
	if verb.level == leadVerb && verb.word == "架构设计" && endsWithAny(before, "参与", "协助") {
		return true
	}
	for _, contrast := range []string{"但", "然而", "随后", "实际", "亲自", "亲手", "本人", "自行"} {
		if strings.Contains(before, contrast) {
			return false
		}
	}
	for _, negation := range []string{"未参与", "没有参与", "未接触", "未使用", "未协助", "未做过", "没有做过"} {
		if strings.Contains(before, negation) {
			return true
		}
	}
	if verb.level == handsOnVerb && startsWithAny(strings.TrimSpace(after), "方案", "流程", "文档", "原理", "手册", "规范", "环境", "工具") {
		// 句首仍可能是「测试工具」或「设计方案」这类动作。
		if before != "" && endsWithAny(before, "跟读", "旁听", "学习", "了解", "熟悉", "阅读", "查阅", "研读", "整理", "参考", "观察", "介绍", "的") {
			return true
		}
	}
	for _, link := range []string{"并", "后"} {
		if strings.Contains(before, link) {
			return false
		}
	}
	for _, word := range []string{"了解", "熟悉", "学习", "阅读", "查阅", "研读", "旁听", "观察", "跟读", "掌握", "知悉", "见过", "想", "希望", "计划"} {
		if strings.Contains(before, word) {
			return true
		}
	}
	return false
}

func actionSources(text string, action span, sources []source) []source {
	start, end := clauseBounds(text, action)
	clause := text[start:end]
	terms := findTech(clause, findContacts(clause))
	var matches []source
	for _, src := range sources {
		if src.fact != (apply.SourceClaim{}) && slices.ContainsFunc(src.tech, func(prior techTerm) bool {
			return slices.ContainsFunc(terms, func(term techTerm) bool { return term.key == prior.key })
		}) {
			matches = append(matches, src)
		}
	}
	if len(matches) != 0 {
		return matches
	}
	return sources
}

func sourceHasVerb(sources []source, word string) bool {
	verb := claimVerbs[slices.IndexFunc(claimVerbs, func(v claimVerb) bool { return v.word == word })]
	for _, src := range sources {
		for from := 0; from < len(src.text); {
			i := strings.Index(src.text[from:], word)
			if i < 0 {
				break
			}
			start := from + i
			from = start + len(word)
			if !describesKnowledge(actionClause(src.text[:start]), src.text[from:], verb) {
				return true
			}
		}
	}
	return false
}

func involvementReason(sources []source, verb claimVerb) string {
	var label, role string
	for _, src := range sources {
		switch src.fact.Involvement {
		case profile.Lead:
			return ""
		case profile.Member:
			if verb.level == handsOnVerb {
				return ""
			}
			label, role = src.fact.Code, "参与"
		case profile.Aware:
			if role == "" {
				label, role = src.fact.Code, "了解"
			}
		default:
			if src.fact != (apply.SourceClaim{}) {
				return ""
			}
		}
	}
	if role == "" {
		return ""
	}
	if label != "" {
		label = "要点 " + label
	} else {
		label = "所引要点"
	}
	return label + " 的参与程度是「" + role + "」，不能写成「" + verb.word + "」。"
}

func startsWithAny(value string, prefixes ...string) bool {
	return slices.ContainsFunc(prefixes, func(s string) bool { return strings.HasPrefix(value, s) })
}

func endsWithAny(value string, suffixes ...string) bool {
	return slices.ContainsFunc(suffixes, func(s string) bool { return strings.HasSuffix(value, s) })
}

func wordRune(r rune) bool {
	return r == '_' || r < unicode.MaxASCII && (unicode.IsLetter(r) || unicode.IsDigit(r))
}
