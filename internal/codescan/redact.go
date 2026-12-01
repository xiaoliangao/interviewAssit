package codescan

import (
	"math"
	"sort"
	"strings"
)

type secretSpan struct {
	start, end int
	rule       string
}

func Redact(rel, text string) (string, []Hit) {
	config, err := loadSecretRules()
	if err != nil {
		// 规则读取失败时也不能向外发送未经检查的原文。
		return "", nil
	}
	if text == "" || pathAllowed(config.allowlists, rel) {
		return text, nil
	}

	lowerText := strings.ToLower(text)
	var spans []secretSpan
	for _, rule := range config.rules {
		if len(rule.keywords) > 0 && !containsAny(rule.keywords, lowerText) {
			continue
		}
		if (rule.path != nil && !rule.path.MatchString(rel)) || pathAllowed(rule.allowlists, rel) {
			continue
		}
		for _, indices := range matchSecretIndices(rule, text) {
			start, end := secretGroup(indices, rule.secretGroup)
			if start < 0 || start == end {
				continue
			}
			value := strings.TrimLeft(text[start:end], "\r\n")
			start = end - len(value)
			secret := strings.TrimRight(value, "\r\n")
			if secret == "" || (rule.entropy > 0 && entropy(secret) <= rule.entropy) {
				continue
			}
			match := strings.TrimRight(text[indices[0]:indices[1]], "\r\n")
			line := func() string { return coveringLines(text, indices[0], indices[0]+len(match)) }
			lowerSecret := strings.ToLower(secret)
			if findingAllowed(config.allowlists, rel, secret, lowerSecret, match, line) ||
				findingAllowed(rule.allowlists, rel, secret, lowerSecret, match, line) {
				continue
			}
			spans = append(spans, secretSpan{start: start, end: start + len(secret), rule: rule.id})
		}
	}
	if len(spans) == 0 {
		return text, nil
	}
	return replaceSecrets(text, spans)
}

func matchSecretIndices(rule secretRule, text string) [][]int {
	if rule.id != "azure-ad-client-secret" {
		return rule.regex.FindAllStringSubmatchIndex(text, -1)
	}
	// Azure 规则会占用两侧的分隔符。两个值只隔一个字符时，要让下一个值也能看到该分隔符。
	var matches [][]int
	for offset := 0; offset < len(text); {
		indices := rule.regex.FindStringSubmatchIndex(text[offset:])
		if indices == nil {
			break
		}
		for i := range indices {
			indices[i] += offset
		}
		matches = append(matches, indices)
		offset = indices[3]
	}
	return matches
}

func secretGroup(indices []int, group int) (int, int) {
	if group > 0 {
		return indices[2*group], indices[2*group+1]
	}
	for i := 2; i < len(indices); i += 2 {
		if indices[i] >= 0 && indices[i+1] > indices[i] {
			return indices[i], indices[i+1]
		}
	}
	return indices[0], indices[1]
}

func entropy(secret string) float64 {
	var counts [256]int
	for i := 0; i < len(secret); i++ {
		counts[secret[i]]++
	}
	var total float64
	for _, count := range counts {
		if count > 0 {
			p := float64(count) / float64(len(secret))
			total -= p * math.Log2(p)
		}
	}
	return total
}

func pathAllowed(lists []secretAllowlist, rel string) bool {
	for _, list := range lists {
		if list.all && (len(list.regexes) > 0 || len(list.stopwords) > 0) {
			continue
		}
		if matchesAny(list.paths, rel) {
			return true
		}
	}
	return false
}

func findingAllowed(lists []secretAllowlist, rel, secret, lowerSecret, match string, line func() string) bool {
	for _, list := range lists {
		// 只按仓库之外的内嵌配置放行，仓库里的注释不能跳过扫描。
		if list.all && len(list.paths) > 0 && !matchesAny(list.paths, rel) {
			continue
		}
		target := secret
		if len(list.regexes) > 0 {
			switch list.target {
			case "match":
				target = match
			case "line":
				target = line()
			}
		}
		regexAllowed := matchesAny(list.regexes, target)
		if !list.all {
			if regexAllowed || containsAny(list.stopwords, lowerSecret) {
				return true
			}
			continue
		}
		if (len(list.regexes) > 0 || len(list.stopwords) > 0) && (len(list.regexes) == 0 || regexAllowed) &&
			(len(list.stopwords) == 0 || containsAny(list.stopwords, lowerSecret)) {
			return true
		}
	}
	return false
}

func coveringLines(text string, start, end int) string {
	start = strings.LastIndexByte(text[:start], '\n') + 1
	if next := strings.IndexByte(text[end:], '\n'); next >= 0 {
		end += next
	} else {
		end = len(text)
	}
	return text[start:end]
}

const genericRule = "generic-api-key"

func replaceSecrets(text string, spans []secretSpan) (string, []Hit) {
	sort.SliceStable(spans, func(i, j int) bool {
		if spans[i].start != spans[j].start {
			return spans[i].start < spans[j].start
		}
		return spans[i].end > spans[j].end
	})

	// 扫出某个值后，它在文件其他位置的原样副本也不能外发。
	known := make(map[string]string)
	for _, span := range spans {
		value := text[span.start:span.end]
		if previous := known[value]; previous == "" || previous == genericRule {
			known[value] = span.rule
		}
	}
	values := make([]string, 0, len(known))
	for value := range known {
		values = append(values, value)
	}
	sort.Slice(values, func(i, j int) bool { return len(values[i]) > len(values[j]) })
	replacements := make([]string, 0, len(values)*2)
	for _, value := range values {
		replacements = append(replacements, value, placeholder(known[value]))
	}
	replacer := strings.NewReplacer(replacements...)

	// 同一段内容可同时命中通用规则和服务专用规则，只替换一次。
	merged := spans[:1]
	for _, span := range spans[1:] {
		last := &merged[len(merged)-1]
		if span.start >= last.end {
			merged = append(merged, span)
			continue
		}
		last.end = max(last.end, span.end)
		if last.rule == genericRule {
			last.rule = span.rule
		}
	}
	var out strings.Builder
	out.Grow(len(text))
	hits := make([]Hit, 0, len(merged))
	line, lineFrom, outputFrom := 1, 0, 0
	for _, span := range merged {
		line += strings.Count(text[lineFrom:span.start], "\n")
		lineFrom = span.start
		hits = append(hits, Hit{Rule: span.rule, Line: line})
		_, _ = replacer.WriteString(&out, text[outputFrom:span.start])
		out.WriteString(placeholder(span.rule))
		outputFrom = span.end
	}
	_, _ = replacer.WriteString(&out, text[outputFrom:])
	return out.String(), hits
}

func placeholder(rule string) string {
	return "[密钥:" + rule + "]"
}
