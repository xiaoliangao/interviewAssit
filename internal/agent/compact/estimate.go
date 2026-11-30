package compact

import (
	"math"
	"unicode"
)

func (c *compactor) Estimate(items []Item, reported *Reported) int {
	var total int64
	if reported != nil {
		total = max(0, reported.InputTokens)
	}
	for _, item := range items {
		if reported != nil && item.ID <= reported.UpToItemID {
			continue
		}
		count := int64(estimateText(string(item.Content)))
		if count > math.MaxInt64-total {
			return math.MaxInt
		}
		total += count
	}
	return int(min(total, math.MaxInt))
}

func estimateText(text string) int {
	var cjk, other int
	for _, r := range text {
		switch {
		case unicode.In(r, unicode.Han, unicode.Hiragana, unicode.Katakana, unicode.Hangul, unicode.Bopomofo),
			r >= '\u3000' && r <= '\u303F', r >= '\uFF01' && r <= '\uFF60', r == '\uFF9E' || r == '\uFF9F':
			cjk++
		default:
			other++
		}
	}
	return cjk + (other+3)/4
}
