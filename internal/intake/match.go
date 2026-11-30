package intake

import (
	"cmp"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"

	"cv/internal/profile"
)

type point struct {
	offset int
	byteAt int
	utf16  int
}

type indexedText struct {
	text   string
	points []point
}

type matcher struct {
	source string
	index  indexedText
	hard   *indexedText
	used   map[profile.Span]bool
}

func newMatcher(source string) *matcher {
	return &matcher{source: source, index: indexText(source, false), used: make(map[profile.Span]bool)}
}

func (m *matcher) find(piece string, once bool) (string, *profile.Span) {
	actual, span := m.lookup(m.index, indexText(piece, false).text, once)
	if span == nil && strings.ContainsFunc(piece, isDash) {
		if m.hard == nil {
			index := indexText(m.source, true)
			m.hard = &index
		}
		actual, span = m.lookup(*m.hard, indexText(piece, true).text, once)
	}
	if once && span != nil {
		m.used[*span] = true
	}
	return actual, span
}

func (m *matcher) lookup(index indexedText, key string, once bool) (string, *profile.Span) {
	if key == "" {
		return "", nil
	}
	for offset := 0; offset < len(index.text); {
		at := strings.Index(index.text[offset:], key)
		if at < 0 {
			break
		}
		at += offset
		end := at + len(key)
		first, _ := slices.BinarySearchFunc(index.points, at, comparePoint)
		last, _ := slices.BinarySearchFunc(index.points, end, comparePoint)
		startPoint, endPoint := index.points[first], index.points[last-1]
		r, size := utf8.DecodeRuneInString(m.source[endPoint.byteAt:])
		span := profile.Span{Start: startPoint.utf16, End: endPoint.utf16 + runeUTF16(r)}
		if !once || !m.used[span] {
			return m.source[startPoint.byteAt : endPoint.byteAt+size], &span
		}
		_, size = utf8.DecodeRuneInString(index.text[at:])
		offset = at + size
	}
	return "", nil
}

func comparePoint(p point, offset int) int { return cmp.Compare(p.offset, offset) }

func indexText(text string, keepHyphen bool) indexedText {
	var normalized strings.Builder
	var points []point
	lineStart := true
	offset := 0
	for at, original := range text {
		position := offset
		offset += runeUTF16(original)
		if unicode.IsSpace(original) {
			lineStart = lineStart || original == '\n' || original == '\r'
			continue
		}
		r := commonRune(original)
		switch {
		case original == '\u00ad':
			continue
		case lineStart && strings.ContainsRune("·•-", r):
			lineStart = false
			continue
		case !keepHyphen && r == '-' && wrappedWord(text, at, original):
			continue
		}
		lineStart = false
		points = append(points, point{offset: normalized.Len(), byteAt: at, utf16: position})
		normalized.WriteRune(r)
	}
	return indexedText{text: normalized.String(), points: points}
}

func wrappedWord(text string, at int, hyphen rune) bool {
	before, _ := utf8.DecodeLastRuneInString(text[:at])
	if !unicode.IsLetter(before) {
		return false
	}
	after := text[at+utf8.RuneLen(hyphen):]
	sameLine := strings.TrimLeft(after, " \t")
	if sameLine == "" || (sameLine[0] != '\r' && sameLine[0] != '\n') {
		return false
	}
	next, _ := utf8.DecodeRuneInString(strings.TrimLeftFunc(sameLine, unicode.IsSpace))
	return unicode.IsLetter(next)
}

func isDash(r rune) bool { return commonRune(r) == '-' }

func commonRune(r rune) rune {
	r = narrowRune(r)
	switch r {
	case '。', '｡':
		return '.'
	case '、':
		return ','
	case '‘', '’':
		return '\''
	case '“', '”':
		return '"'
	case '—', '–', '‐', '‑', '−':
		return '-'
	case '【', '〔':
		return '['
	case '】', '〕':
		return ']'
	}
	return r
}

func runeUTF16(r rune) int {
	if r > '\uffff' {
		return 2
	}
	return 1
}

func lengthUTF16(text string) int {
	length := 0
	for _, r := range text {
		length += runeUTF16(r)
	}
	return length
}

func narrowRune(r rune) rune {
	if r >= '！' && r <= '～' {
		return r - ('！' - '!')
	}
	return r
}

func hasMetric(text string) bool {
	return len(profile.Metrics(strings.Map(narrowRune, text))) > 0
}
