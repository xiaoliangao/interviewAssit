package ability

import (
	_ "embed"
	"encoding/json"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"

	"golang.org/x/text/cases"
	"golang.org/x/text/unicode/norm"
)

const CatalogVersion = "catalog-v1"

//go:embed catalog-v1.json
var catalogJSON []byte

type Criteria map[string]string

var grades = [...]string{"A", "B", "C", "D", "E"}

type CatalogSkill struct {
	Key         string   `json:"key"`
	Name        string   `json:"name"`
	Aliases     []string `json:"aliases"`
	Criteria    Criteria `json:"criteria"`
	ProjectTask string   `json:"project_task"`
	DocKey      string   `json:"doc_key"`
}

type Document struct {
	Key     string `json:"key"`
	Title   string `json:"title"`
	Chapter string `json:"chapter"`
	URL     string `json:"url"`
}

var catalog = func() struct {
	Skills    []CatalogSkill `json:"skills"`
	Documents []Document     `json:"documents"`
} {
	var data struct {
		Skills    []CatalogSkill `json:"skills"`
		Documents []Document     `json:"documents"`
	}
	if err := json.Unmarshal(catalogJSON, &data); err != nil {
		panic("内置能力目录无效：" + err.Error())
	}
	return data
}()

func Catalog() []CatalogSkill {
	items := make([]CatalogSkill, 0, len(catalog.Skills))
	for _, item := range catalog.Skills {
		criteria := make(Criteria, len(item.Criteria))
		for grade, text := range item.Criteria {
			criteria[grade] = text
		}
		item.Criteria = criteria
		item.Aliases = slices.Clone(item.Aliases)
		items = append(items, item)
	}
	return items
}

func LookupDocument(key string) (Document, bool) {
	for _, doc := range catalog.Documents {
		if doc.Key == key {
			return doc, true
		}
	}
	return Document{}, false
}

var fold = cases.Fold()

func Normalize(text string) string {
	return strings.Join(strings.Fields(fold.String(norm.NFKC.String(text))), " ")
}

// Alias 把一个稳定键和用于匹配的名称、别名关联起来。
type Alias struct {
	Key   string
	Terms []string
}

type Match struct {
	Term string
	Key  string
	// 冲突时 Key 为空，Choices 留给用户确认。
	Choices []string
}

type Matcher struct {
	byTerm map[string][]string
}

func NewMatcher(aliases []Alias) Matcher {
	matcher := Matcher{byTerm: make(map[string][]string)}
	for _, alias := range aliases {
		for _, term := range alias.Terms {
			term = Normalize(term)
			if term == "" || slices.Contains(matcher.byTerm[term], alias.Key) {
				continue
			}
			matcher.byTerm[term] = append(matcher.byTerm[term], alias.Key)
		}
	}
	for _, keys := range matcher.byTerm {
		slices.Sort(keys)
	}
	return matcher
}

func catalogAliases() []Alias {
	aliases := make([]Alias, 0, len(catalog.Skills))
	for _, skill := range catalog.Skills {
		aliases = append(aliases, Alias{Key: skill.Key, Terms: append([]string{skill.Name, skill.Key}, skill.Aliases...)})
	}
	return aliases
}

func CatalogMatcher() Matcher { return NewMatcher(catalogAliases()) }

func matchTerm(term string, keys []string) Match {
	if len(keys) == 1 {
		return Match{Term: term, Key: keys[0]}
	}
	return Match{Term: term, Choices: slices.Clone(keys)}
}

type matchSpan struct {
	term       string
	start, end int
}

func (m Matcher) Match(text string) []Match {
	text = Normalize(text)
	if keys := m.byTerm[text]; len(keys) > 0 {
		return []Match{matchTerm(text, keys)}
	}
	var spans []matchSpan
	for term := range m.byTerm {
		for offset := 0; offset < len(text); {
			index := strings.Index(text[offset:], term)
			if index < 0 {
				break
			}
			start := offset + index
			end := start + len(term)
			if atBoundary(text, start, end) {
				spans = append(spans, matchSpan{term: term, start: start, end: end})
			}
			_, size := utf8.DecodeRuneInString(text[start:])
			offset = start + size
		}
	}
	// 最长的完整名称先占用其范围，避免把一个长词拆成几个短技能。
	slices.SortFunc(spans, func(a, b matchSpan) int {
		aLen, bLen := utf8.RuneCountInString(a.term), utf8.RuneCountInString(b.term)
		if aLen != bLen {
			return bLen - aLen
		}
		return a.start - b.start
	})
	var accepted []matchSpan
	for _, span := range spans {
		if !slices.ContainsFunc(accepted, func(other matchSpan) bool {
			return span.start < other.end && other.start < span.end
		}) {
			accepted = append(accepted, span)
		}
	}
	slices.SortFunc(accepted, func(a, b matchSpan) int { return a.start - b.start })
	out := make([]Match, 0, len(accepted))
	for _, span := range accepted {
		out = append(out, matchTerm(span.term, m.byTerm[span.term]))
	}
	return out
}

func atBoundary(text string, start, end int) bool {
	left, _ := utf8.DecodeLastRuneInString(text[:start])
	right, _ := utf8.DecodeRuneInString(text[end:])
	first, _ := utf8.DecodeRuneInString(text[start:end])
	last, _ := utf8.DecodeLastRuneInString(text[start:end])
	return !((wordRune(first) || first == '.') && wordRune(left) || wordRune(last) && wordRune(right))
}

func wordRune(r rune) bool {
	// 汉语题面通常没有分词空格，技术符号则属于拉丁技术词。
	return !unicode.In(r, unicode.Han) &&
		(unicode.IsLetter(r) || unicode.IsNumber(r) || unicode.IsMark(r) || strings.ContainsRune("_+#", r))
}
