package gates

import (
	"math"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"

	"cv/internal/apply"
)

type number struct {
	span
	value    float64
	unscaled float64
	unit     string
}

const hanNumberChars = "零〇○一二两三四五六七八九十百千万亿"
const countClassifiers = "个套次份种项名位条段些款门轮版点家块类人台笔张篇页组批路列"

var magnitudePattern = regexp.MustCompile(`(?:百分之\s*)?[-+−]?(?:[0-9]+(?:,[0-9]{3})*(?:\.[0-9]+)?(?:[eE][-+]?[0-9]+)?|[` + hanNumberChars + `]+(?:点[零〇○一二两三四五六七八九]+)?)`)
var scalePattern = regexp.MustCompile(`(?i)^\s*(?:亿|万|千|[kmbw])`)
var unitPattern = regexp.MustCompile(`(?i)^\s*(?:个百分点|个基点|倍|成|毫秒|微秒|纳秒|分钟|个小时|小时|秒钟|秒|周|个月|年|天|次/秒|请求/秒|笔/秒|rps|qps|tps|(?-i:[kKmMgGtT]i?B|B)|bytes?|ms|us|µs|μs|ns|min|s|h|%|‰)`)
var pairLink = regexp.MustCompile(`^(?:到|至|→|->|—|[-~～–]|降至|降到|降为|降低至|降低到|下降到|下降至|缩短到|缩短至|减至|减到|提升至|提升到|提升为|提高到|提高至|增至|增到|增加到|增加至|升至|升到|变成|变为|优化至|优化到)$`)
var percentDirection = regexp.MustCompile(`(降低|下降|减少|缩短|下降幅度|降幅|节省|压缩|降|提升|提高|上涨|增长|增加|增幅|改善|多|少|增|缩减)\s*(?:了\s*)?(?:约|近|大约|达|达到了|达到|为)?\s*$`)
var remainingRatio = regexp.MustCompile(`(?:为|是|占|到|降到|降至|变为|缩短至|提升至)\s*(?:原来|原先|过去|原有)(?:的)?\s*$`)

func findNumbers(text string, fields []contact, tech []techTerm) []number {
	var numbers []number
	usedEnd := 0
	for _, pos := range magnitudePattern.FindAllStringIndex(text, -1) {
		s := span{pos[0], pos[1]}
		if s.start < usedEnd || fieldOverlaps(fields, s) || slices.ContainsFunc(tech, func(t techTerm) bool { return t.overlaps(s) }) {
			continue
		}
		raw := text[s.start:s.end]
		before, _ := utf8.DecodeLastRuneInString(text[:s.start])
		// 「唯一一个」「统一两套」的词尾和后面的计数会被扫描成连续数词。
		if rest, ok := strings.CutPrefix(raw, "一"); ok && strings.ContainsRune("统唯", before) {
			if next, _ := nextRune(rest); hanDigit(next) >= 0 {
				raw = rest
				s.start += len("一")
			}
		}
		if before >= '0' && before <= '9' && strings.HasPrefix(raw, "-") {
			raw = raw[1:]
			s.start++
		}
		fraction := strings.HasPrefix(raw, "百分之")
		if fraction {
			raw = strings.TrimSpace(strings.TrimPrefix(raw, "百分之"))
		}
		value, ok := parseMagnitude(raw)
		if !ok {
			continue
		}
		after := text[s.end:]
		if suffix := scalePattern.FindString(after); suffix != "" && !fraction && unitSuffix(after) == "" &&
			(scaleBoundary(after[len(suffix):]) || unitSuffix(after[len(suffix):]) != "") {
			value *= magnitudeScale(strings.ToLower(strings.TrimSpace(suffix)))
			s.end += len(suffix)
			after = after[len(suffix):]
		}
		unit := ""
		if fraction {
			unit = "%"
		} else if raw == "一" && strings.HasPrefix(after, "半") {
			value, unit = 50, "%"
			s.end += len("半")
			after = text[s.end:]
		} else if suffix := unitSuffix(after); suffix != "" {
			unit = strings.ToLower(strings.TrimSpace(suffix))
			s.end += len(suffix)
			after = after[len(suffix):]
		}
		if !looksNumeric(text, s, raw, unit, after) || fieldOverlaps(fields, s) || math.IsInf(value, 0) {
			continue
		}
		scaled, unit := normalizeUnit(value, unit)
		if math.IsInf(scaled, 0) {
			continue
		}
		numbers = append(numbers, number{span: s, value: scaled, unscaled: value, unit: unit})
		usedEnd = s.end
	}
	return numbers
}

func scaleBoundary(after string) bool {
	tail, _ := nextRune(after)
	return !wordRune(tail)
}

func unitSuffix(after string) string {
	unit := unitPattern.FindString(after)
	if unit == "" {
		return ""
	}
	last, _ := utf8.DecodeLastRuneInString(unit)
	tail, _ := nextRune(after[len(unit):])
	if last < unicode.MaxASCII && wordRune(last) && wordRune(tail) {
		return ""
	}
	return unit
}

func looksNumeric(text string, s span, raw, unit, after string) bool {
	before, _ := utf8.DecodeLastRuneInString(text[:s.start])
	last, _ := utf8.DecodeLastRuneInString(raw)
	tail, _ := nextRune(after)
	if !strings.ContainsRune(hanNumberChars, last) {
		// P95、SDK2.0 等标识的数字部分不单独解释。
		return !wordRune(before) && !(before == '.' && s.start > 1 && wordRune(rune(text[s.start-2]))) &&
			!startsWithAny(after, "th", "rd", "nd")
	}
	if raw == "一两" && unit == "" && strings.ContainsRune(countClassifiers, tail) {
		return false
	}
	if raw == "一" && (before == '第' || strings.HasPrefix(text[s.start:], "一成不变") ||
		unit == "" && (strings.ContainsRune("统唯", before) || startsWithAny(after, "起", "直", "定", "致", "样", "般", "些"))) {
		return false
	}
	if unit != "" || len([]rune(raw)) > 1 || strings.ContainsRune("十百千万亿", last) {
		return true
	}
	if after == "" {
		return endsWithAny(strings.TrimSpace(text[:s.start]), "第", "到", "至", "为", "达", "了", "共", "计")
	}
	return strings.ContainsRune("个条次数倍份家项块类人台套种笔张篇页组款批起成折级路列万元秒周天日月年点", tail) &&
		!startsWithAny(after, "起完成", "起参与", "起协作", "点改进", "个是")
}

func magnitudeScale(s string) float64 {
	switch s {
	case "千", "k":
		return 1e3
	case "万", "w":
		return 1e4
	case "m":
		return 1e6
	case "亿":
		return 1e8
	case "b":
		return 1e9
	}
	return 1
}

func parseMagnitude(raw string) (float64, bool) {
	raw = strings.ReplaceAll(raw, "−", "-")
	if val, err := strconv.ParseFloat(strings.ReplaceAll(raw, ",", ""), 64); err == nil {
		return val, true
	}
	sign := float64(1)
	if strings.HasPrefix(raw, "-") {
		sign = -1
	}
	raw = strings.TrimLeft(raw, "-+")
	whole, decimal, fraction := strings.Cut(raw, "点")
	var total, section, active float64
	for _, r := range whole {
		switch r {
		case '十', '百', '千':
			if active == 0 {
				active = 1
			}
			factor := magnitudeScale(string(r))
			if r == '十' {
				factor = 10
			}
			if r == '百' {
				factor = 100
			}
			section += active * factor
			active = 0
		case '万', '亿':
			section += active
			factor := magnitudeScale(string(r))
			if r == '亿' {
				total = (total + section) * factor
			} else {
				total += section * factor
			}
			section, active = 0, 0
		default:
			digit := hanDigit(r)
			if digit < 0 {
				return 0, false
			}
			active = active*10 + float64(digit)
		}
	}
	total += section + active
	if fraction {
		scale := 0.1
		for _, r := range decimal {
			digit := hanDigit(r)
			if digit < 0 {
				return 0, false
			}
			total += float64(digit) * scale
			scale /= 10
		}
	}
	return sign * total, whole != ""
}

func hanDigit(r rune) int {
	switch r {
	case '〇', '○':
		return 0
	case '两':
		return 2
	default:
		return slices.Index([]rune("零一二三四五六七八九"), r)
	}
}

func normalizeUnit(value float64, unit string) (float64, string) {
	switch unit {
	case "纳秒", "ns":
		return value / 1e9, "seconds"
	case "微秒", "us", "µs", "μs":
		return value / 1e6, "seconds"
	case "毫秒", "ms":
		return value / 1e3, "seconds"
	case "秒", "秒钟", "s":
		return value, "seconds"
	case "分钟", "min":
		return value * 60, "seconds"
	case "个小时", "小时", "h":
		return value * 3600, "seconds"
	case "天":
		return value * 86400, "seconds"
	case "周":
		return value * 604800, "seconds"
	case "次/秒", "请求/秒", "rps":
		return value, "qps"
	case "笔/秒":
		return value, "tps"
	case "成":
		return value * 10, "%"
	case "‰":
		return value / 10, "%"
	case "个基点":
		return value / 100, "个百分点"
	case "b", "byte", "bytes":
		return value, "bytes"
	case "kb", "mb", "gb", "tb":
		power := strings.IndexByte("kmgt", unit[0]) + 1
		return value * math.Pow(1000, float64(power)), "bytes"
	case "kib", "mib", "gib", "tib":
		power := strings.IndexByte("kmgt", unit[0]) + 1
		return value * math.Pow(1024, float64(power)), "bytes"
	}
	return value, unit
}

func sameNumber(a, b number) bool {
	if a.unit == b.unit {
		return closeNumber(a.value, b.value)
	}
	// QPS 可写成「每秒请求数 1200」，但 80 不能当作 80% 的出处。
	if a.unit == "" && (b.unit == "qps" || b.unit == "tps") || b.unit == "" && (a.unit == "qps" || a.unit == "tps") {
		return closeNumber(a.value, b.value)
	}
	return false
}

func closeNumber(a, b float64) bool {
	limit := max(math.Abs(a), math.Abs(b))
	return a == b || math.Abs(a-b) <= 2*(math.Nextafter(limit, math.Inf(1))-limit)
}

type numberSource struct {
	text    string
	numbers []number
}

func checkNumbers(d document, sources []source, fields []contact, tech []techTerm) []apply.Finding {
	var prior []numberSource
	for _, src := range sources {
		prior = append(prior, numberSource{src.text, findNumbers(src.text, src.fields, src.tech)})
	}
	var findings []apply.Finding
	for _, candidate := range findNumbers(d.text, fields, tech) {
		// 「一个系统」在正文中不用标；来源里的「两套索引」仍可支持「2套索引」。
		token := d.text[candidate.start:candidate.end]
		tail, _ := nextRune(d.text[candidate.end:])
		if (token == "一" || token == "两") && strings.ContainsRune(countClassifiers, tail) {
			continue
		}
		var matching []metricAnchor
		for _, src := range prior {
			for i, original := range src.numbers {
				switch {
				case sameNumber(candidate, original):
					matching = append(matching, anchorFor(src.text, original))
				case candidate.unit == "%" && i+1 < len(src.numbers) && derivedPercent(d.text, candidate, src, i):
					matching = append(matching, anchorFor(src.text, original))
				}
			}
		}
		if len(matching) == 0 {
			finding := d.finding(candidate.span, apply.GateNewNumber, "")
			finding.Detail = evidenceLabel(sources) + "里没有「" + finding.Token + "」这个数字，也无法从所引的成对数字推出。"
			findings = append(findings, finding)
			continue
		}
		actual := anchorFor(d.text, candidate)
		if changedAnchor(actual, matching) {
			detail := "这个数字在来源中的指标对象与「" + actual.label() + "」可能不同，请核对。"
			findings = append(findings, d.finding(candidate.span, apply.GateMetricObject, detail))
		}
	}
	return findings
}

func derivedPercent(text string, candidate number, source numberSource, pair int) bool {
	first, second := source.numbers[pair], source.numbers[pair+1]
	if first.value <= 0 || second.value < 0 ||
		first.unit != second.unit && first.unit != "" && second.unit != "" ||
		!pairLink.MatchString(strings.TrimSpace(source.text[first.end:second.start])) {
		return false
	}
	// 「500 到 100ms」共用后缀，两端的单位倍率会约掉。
	if first.unit == "" || second.unit == "" {
		first.value, second.value = first.unscaled, second.unscaled
	}
	prefix := actionClause(text[:candidate.start])
	if remainingRatio.MatchString(prefix) {
		return candidate.value == roundPercent(second.value/first.value*100)
	}
	change := roundPercent((second.value - first.value) / first.value * 100)
	switch match := percentDirection.FindStringSubmatch(prefix); {
	case candidate.value < 0:
		return candidate.value == change && match == nil
	case match == nil:
		return false
	case startsWithAny(match[1], "下", "降", "减", "缩", "少", "节", "压"):
		return change < 0 && candidate.value == -change
	default:
		return change > 0 && candidate.value == change
	}
}

func roundPercent(value float64) float64 {
	// 换算单位产生的浮点误差不应把 12.5% 归为 12%。
	return math.Round(value + math.Copysign(1e-12, value))
}
