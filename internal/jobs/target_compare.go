package jobs

import (
	"encoding/json"
	"math"
	"regexp"
	"slices"
	"strings"
	"time"

	"cv/internal/profile"
)

// TargetMatch 区分可判条件、明确冲突和缺资料的条件。
type TargetMatch struct {
	Known   int
	Hard    []string
	Soft    []string
	Unknown []string
}

func CompareTarget(jobType profile.JobType, fields JDFields, city string, prefs map[string]any, excluded bool) TargetMatch {
	var result TargetMatch
	check := func(key string, known, ok, soft bool) {
		if slices.Contains(fields.Vague, key) || !known {
			result.Unknown = append(result.Unknown, key)
			return
		}
		result.Known++
		if !ok && soft {
			result.Soft = append(result.Soft, key)
		} else if !ok {
			result.Hard = append(result.Hard, key)
		}
	}

	var offeredCities []string
	for _, value := range append(slices.Clone(fields.Cities), city) {
		offeredCities = append(offeredCities, strings.FieldsFunc(value, func(r rune) bool {
			return strings.ContainsRune("、，,;/；／|\n", r)
		})...)
	}
	knownCity, matchedCity := compareCities(offeredCities, targetCities(prefs["cities"]))
	check("cities", knownCity, matchedCity, false)
	check("exclude", excluded, false, false)

	start, _ := prefs["start_date"].(string)
	available, availableErr := time.Parse(time.DateOnly, strings.TrimSpace(start))
	latest, latestErr := time.Parse(time.DateOnly, fields.StartBy)
	check("start_by", availableErr == nil && latestErr == nil, !available.After(latest), false)

	if jobType == profile.Campus {
		year := targetInt(prefs["graduation_year"])
		check("graduation", year > 0 && len(fields.Graduation) > 0, slices.Contains(fields.Graduation, year), false)
	}
	salaryKey, offer := "salary", fields.Salary
	if jobType == profile.Intern {
		salaryKey, offer = "daily_pay", fields.DailyPay
		months, days := targetInt(prefs["intern_months"]), targetInt(prefs["days_per_week"])
		check("intern_months", months > 0 && fields.InternMonths > 0, months >= fields.InternMonths, false)
		check("days_per_week", days > 0 && fields.DaysPerWeek > 0, days >= fields.DaysPerWeek, false)
	}
	expected, _ := prefs[salaryKey].(map[string]any)
	low, high := targetNumber(expected["min"]), targetNumber(expected["max"])
	if offer != nil && offer.Min >= 0 && offer.Max >= offer.Min && !math.IsInf(offer.Max, 0) && low >= 0 && high >= low {
		check(salaryKey, true, offer.Min <= high && low <= offer.Max, true)
	} else {
		check(salaryKey, false, false, true)
	}
	return result
}

func compareCities(offered, desired []string) (known, matches bool) {
	uncertain := false
	for _, location := range offered {
		city := comparisonCity(location)
		switch city {
		case "":
			continue
		case "全国", "不限", "多地", "待定", "见详情", "其他":
			uncertain = true
			continue
		}
		for _, location := range desired {
			switch want := comparisonCity(location); {
			case want == city || want == "不限":
				return true, true
			case want == "" || want == "待定" || want == "多地":
				uncertain = true
			default:
				known = true
			}
		}
	}
	return known && !uncertain, false
}

func comparisonCity(text string) string {
	text = strings.ToLower(strings.TrimSpace(text))
	for _, delimiter := range []string{"·", "（", "(", " "} {
		if city, _, ok := strings.Cut(text, delimiter); ok && city != "" && (delimiter != " " || slices.Contains(regionNames, city)) {
			text = city
		}
	}
	for _, city := range regionNames {
		if strings.HasPrefix(text, city+"市") || text == city+"可选" {
			return city
		}
	}
	return strings.TrimSuffix(text, "市")
}

func targetCities(value any) []string {
	if items, ok := value.([]string); ok {
		return items
	}
	items, _ := value.([]any)
	var cities []string
	for _, item := range items {
		if text, ok := item.(string); ok && strings.TrimSpace(text) != "" {
			cities = append(cities, text)
		}
	}
	return cities
}

func targetNumber(value any) float64 {
	switch number := value.(type) {
	case json.Number:
		if parsed, err := number.Float64(); err == nil && !math.IsInf(parsed, 0) {
			return parsed
		}
	case float64:
		if !math.IsInf(number, 0) {
			return number
		}
	case int:
		return float64(number)
	case int64:
		return float64(number)
	}
	return math.NaN()
}

func targetInt(value any) int {
	n := targetNumber(value)
	if !(n > 0 && n <= 9999 && n == math.Trunc(n)) {
		return 0
	}
	return int(n)
}

var targetExclusionLead = regexp.MustCompile(`(?i)^(?:不接受|不考虑|不想做|不想去|不投递?|排除|避开|拒绝|不要|不做|不接|避免|exclude\s+|avoid\s+)+\s*[:：]?\s*`)
var targetExclusionTail = regexp.MustCompile(`(?:类的岗位|类岗位|类型岗位|公司类型|岗位|职位|类型|类)$`)
var targetExclusionNegations = []string{"非", "不是", "没有", "无", "不涉及", "不提供", "不接受", "不属于", "不做", "不含", "不用", "不需要", "拒绝"}

// ExcludesTarget 使用明确的排除词。公司名可直接比对，岗位描述中忽略否定及仅优先的表述。
func ExcludesTarget(exclusions, employers []string, description string) bool {
	for _, exclusion := range exclusions {
		for _, item := range strings.FieldsFunc(exclusion, func(r rune) bool {
			return strings.ContainsRune("、,，；;。/\n", r)
		}) {
			word := strings.ToLower(strings.Trim(item, " \t「」“”\"！!"))
			word = targetExclusionLead.ReplaceAllString(word, "")
			word = strings.TrimSpace(targetExclusionTail.ReplaceAllString(word, ""))
			if len([]rune(word)) < 2 {
				continue
			}
			if slices.ContainsFunc(employers, func(name string) bool { return strings.Contains(strings.ToLower(name), word) }) ||
				excludedDescription(word, description) {
				return true
			}
		}
	}
	return false
}

func excludedDescription(word, description string) bool {
	for _, clause := range strings.FieldsFunc(strings.ToLower(description), func(r rune) bool {
		return strings.ContainsRune("，,。；;！？!?\n\r", r)
	}) {
		for before, after, ok := strings.Cut(clause, word); ok; before, after, ok = strings.Cut(after, word) {
			negated := slices.ContainsFunc(targetExclusionNegations, func(negation string) bool {
				return strings.HasSuffix(strings.TrimSpace(before), negation)
			})
			after = strings.TrimSpace(after)
			if !negated && !strings.HasPrefix(after, "除外") && !strings.HasPrefix(after, "经验优先") {
				return true
			}
		}
	}
	return false
}
