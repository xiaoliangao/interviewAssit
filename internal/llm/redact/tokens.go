package redact

import "strings"

const (
	tokenOpen  = "⟦"
	tokenClose = "⟧"
)

type span struct {
	start, end int
}

// 下一个左括号开始新的候选，避免吞掉截断占位符后面的有效占位符。
func tokenSpans(text string) []span {
	var spans []span
	for pos := 0; pos < len(text); {
		start := strings.Index(text[pos:], tokenOpen)
		if start < 0 {
			break
		}
		start += pos
		end := start + len(tokenOpen)
		for end < len(text) {
			if strings.HasPrefix(text[end:], tokenOpen) {
				break
			}
			if strings.HasPrefix(text[end:], tokenClose) {
				end += len(tokenClose)
				break
			}
			end++
		}
		spans = append(spans, span{start, end})
		pos = end
	}
	return spans
}

func replaceTokens(text string, replace func(string) (string, error)) (string, error) {
	tokens := tokenSpans(text)
	if len(tokens) == 0 {
		return text, nil
	}
	var out strings.Builder
	var firstErr error
	last := 0
	for _, token := range tokens {
		out.WriteString(text[last:token.start])
		original := text[token.start:token.end]
		value := original
		err := ErrUnknownPlaceholder
		if tokenPattern.MatchString(original) {
			value, err = replace(original)
		}
		if firstErr == nil {
			firstErr = err
		}
		out.WriteString(value)
		last = token.end
	}
	out.WriteString(text[last:])
	return out.String(), firstErr
}

// CountPlaceholders 按发送正文中的出现次数统计，同一代号在历史中重复出现也分别计数。
func CountPlaceholders(text string) int {
	count := 0
	for _, span := range tokenSpans(text) {
		if tokenPattern.MatchString(text[span.start:span.end]) {
			count++
		}
	}
	return count
}
