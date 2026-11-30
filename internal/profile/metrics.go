package profile

import (
	"regexp"
	"strings"
	"unicode/utf8"
)

const metricNumber = `(?:[0-9]{1,3}(?:,[0-9]{3})+|[0-9]+)(?:\.[0-9]+)?`
const metricUnit = `(?:qps|rps|tps|fps|ops/s|dau|mau|wau|(?:[kmgt]i?)?b/s|[kmgt]i?b|[munµμ]?s|min|h|cores?)`
const metricChineseUnit = `(?:日活|月活|毫秒|微秒|纳秒|小时|分钟|秒|倍|万元|亿元|万|亿|千|条|次|人|台|个|元|天|分)`

var metricPattern = regexp.MustCompile(`(?i)(?:top[ \t]+)?` + metricNumber + `[ \t]*(?:` +
	metricUnit + `|[kmb](?:[ \t]*` + metricUnit + `)?|[%％]|‰|` + metricChineseUnit + `)`)

// Metrics 只标出有单位或量级的数值，返回可直接用于 JavaScript 的位置。
func Metrics(text string) []Span {
	spans := make([]Span, 0)
	lastByte, lastUTF16 := 0, 0
	for _, match := range metricPattern.FindAllStringIndex(text, -1) {
		start, end := match[0], match[1]
		if start > 0 && (metricWordByte(text[start-1]) || text[start-1] == '#') {
			continue
		}
		if start > 1 && strings.ContainsRune("./-,", rune(text[start-1])) && metricWordByte(text[start-2]) {
			continue
		}
		lastRune, _ := utf8.DecodeLastRuneInString(text[start:end])
		if lastRune < utf8.RuneSelf && end < len(text) && metricWordByte(text[end]) {
			continue
		}
		from := lastUTF16 + utf16Length(text[lastByte:start])
		to := from + utf16Length(text[start:end])
		spans = append(spans, Span{Start: from, End: to})
		lastByte, lastUTF16 = end, to
	}
	return spans
}

func metricWordByte(b byte) bool {
	return b >= '0' && b <= '9' || b >= 'a' && b <= 'z' || b >= 'A' && b <= 'Z' || b == '_'
}

func utf16Length(text string) int {
	length := 0
	for _, r := range text {
		length++
		if r > 0xffff {
			length++
		}
	}
	return length
}
