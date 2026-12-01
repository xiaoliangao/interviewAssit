package rank

import (
	"math"
	"regexp"
	"slices"
	"strings"

	"cv/internal/jobs"
	"cv/internal/profile"
	"cv/internal/store/sqlitegen"
)

var workTags = []string{"大小周", "单双休", "单休", "抗压", "加班", "出差", "夜班", "轮班", "倒班", "值班", "996", "007"}

func workTagStart(text, tag string) int {
	if tag != "996" && tag != "007" {
		return strings.Index(text, tag)
	}
	for _, number := range digitRun.FindAllStringIndex(text, -1) {
		if text[number[0]:number[1]] == tag {
			return number[0]
		}
	}
	return -1
}

var digitRun = regexp.MustCompile(`[0-9]+`)
var beforeTag = regexp.MustCompile(`(?:\s*(?:并且|同时|以及|并|且|和)|\s+(?:需要|要求|能够|接受|适应|实行|执行|能|需|可))\s*(?:(?:需要|要求|能够|接受|适应|实行|执行|能|需|可)\s*)*$`)

func scoreClause(clause string, tags []string) string {
	firstTag := len(clause)
	for _, tag := range tags {
		if start := workTagStart(clause, tag); start >= 0 {
			firstTag = min(firstTag, start)
		}
	}
	if firstTag == len(clause) {
		return clause
	}
	// 同一句追加「并能抗压」时保留前面的岗位要求。
	if split := beforeTag.FindStringIndex(clause[:firstTag]); split != nil {
		return strings.TrimSpace(clause[:split[0]])
	}
	return ""
}

func jobTags(fields jobs.JDFields, jd string, summary bool) []string {
	var tags []string
	for _, tag := range fields.Tags {
		if tag = strings.TrimSpace(tag); tag != "" && !slices.Contains(tags, tag) {
			tags = append(tags, tag)
		}
	}
	if !summary {
		for _, tag := range workTags {
			if workTagStart(jd, tag) >= 0 && !slices.Contains(tags, tag) {
				tags = append(tags, tag)
			}
		}
	}
	return tags
}

func scoreJD(text string, tags []string) string {
	clauses := jobClauses.FindAllString(cleanExternal(text), -1)
	kept := make([]string, 0, len(clauses))
	for _, clause := range clauses {
		if clause = scoreClause(strings.TrimSpace(clause), tags); clause != "" {
			kept = append(kept, clause)
		}
	}
	return strings.Join(kept, "\n")
}

func emptyDimensions(defs []jobs.DimensionDef) []jobs.Dimension {
	result := make([]jobs.Dimension, 0, len(defs))
	for _, def := range defs {
		result = append(result, jobs.Dimension{Key: def.Key})
	}
	return result
}

func scoreValue(score int) *int { return &score }

func localTarget(job sqlitegen.RankJobRow, fields jobs.JDFields, target profile.Target) []jobs.Dimension {
	summary := job.Detail == string(jobs.Summary)
	prefs := target.Prefs
	dimensions := emptyDimensions(jobs.TargetDimensions)
	for i, dimension := range dimensions {
		key := dimension.Key
		switch key {
		case "city":
			cities := fields.Cities
			if slices.Contains(fields.Vague, "cities") {
				cities = nil
			}
			if matchCity(jobCities(cities, job.City.String), prefList(prefs["cities"])) > 0 {
				dimensions[i].Score = scoreValue(100)
				dimensions[i].Reason = "岗位城市符合方向的城市偏好。"
			}
		case "salary":
			rate, key := fields.Salary, "salary"
			if job.JobType.String == string(profile.Intern) ||
				(!job.JobType.Valid && target.JobType == profile.Intern) {
				rate, key = fields.DailyPay, "daily_pay"
			}
			if !slices.Contains(fields.Vague, key) {
				dimensions[i].Score, dimensions[i].Reason = salaryScore(rate, prefs[key])
			}
		case "direction":
			if !summary {
				dimensions[i].Score, dimensions[i].Reason = directionScore(job.Category.String, target.Name)
			}
		case "timing":
			if summary {
				continue
			}
			for _, check := range []struct {
				key     string
				verdict int
			}{
				{"start_by", matchDates(fields.StartBy, stringPref(prefs, "start_date"))},
				{"intern_months", meetMinimum(fields.InternMonths, prefInt(prefs["intern_months"]))},
				{"days_per_week", meetMinimum(fields.DaysPerWeek, prefInt(prefs["days_per_week"]))},
			} {
				if check.verdict > 0 && !slices.Contains(fields.Vague, check.key) {
					dimensions[i].Score = scoreValue(100)
					dimensions[i].Reason = "已知的到岗或实习条件符合方向设置。"
					break
				}
			}
		}
	}
	return dimensions
}

func validRange(value *jobs.Range) bool {
	return value != nil && value.Min >= 0 && value.Max >= value.Min && !math.IsInf(value.Max, 0)
}

func salaryScore(offer *jobs.Range, expected any) (*int, string) {
	if !validRange(offer) {
		return nil, ""
	}
	preferred, ok := expected.(map[string]any)
	if !ok {
		return nil, ""
	}
	minimum, ok := prefNumber(preferred["min"])
	if !ok || minimum < 0 {
		return nil, ""
	}
	switch {
	case offer.Max < minimum:
		return scoreValue(0), "岗位薪资上限低于期望下限。"
	case offer.Min >= minimum:
		return scoreValue(100), "岗位薪资达到期望下限。"
	default:
		share := (offer.Max - minimum) / (offer.Max - offer.Min)
		return scoreValue(int(math.Round(100 * share))), "岗位薪资区间部分达到期望下限。"
	}
}

func directionScore(category, target string) (*int, string) {
	normalize := func(text string) string {
		text = strings.ToLower(strings.TrimSpace(text))
		for _, suffix := range []string{"实习生", "实习", "工程师", "岗位", "方向", "开发"} {
			text = strings.TrimSpace(strings.TrimSuffix(text, suffix))
		}
		return text
	}
	category, target = normalize(category), normalize(target)
	if category == "" || category == "其他" || target == "" {
		return nil, ""
	}
	if category == target || strings.Contains(target, category) {
		return scoreValue(100), "岗位分类符合求职方向。"
	}
	return scoreValue(0), "岗位分类与求职方向不同。"
}

func aggregate(dimensions []jobs.Dimension, weights jobs.Weights) (*int, int) {
	var known, unknown, weighted float64
	var hasKnown bool
	for _, dimension := range dimensions {
		weight, ok := weights[dimension.Key]
		if !ok {
			weight = 1
		}
		if dimension.Score == nil {
			unknown += weight
		} else if weight > 0 {
			hasKnown = true
			known += weight
			weighted += float64(*dimension.Score) * weight
		}
	}
	if !hasKnown {
		return nil, 0
	}
	base := weighted / known
	low := weighted / (known + unknown)
	high := (weighted + 100*unknown) / (known + unknown)
	return scoreValue(int(math.Round(base))), int(math.Round(max(base-low, high-base)))
}

func validatedDimensions(defs []jobs.DimensionDef, answer assessments, jd string, current map[string]bool, resume bool) ([]jobs.Dimension, []string) {
	dimensions := emptyDimensions(defs)
	var allClaims []string
	for i, dimension := range dimensions {
		raw, ok := answer.Dimensions[dimension.Key]
		if !ok || raw.Score == nil || *raw.Score < 0 || *raw.Score > 100 || !validQuote(raw.Quote, jd) {
			continue
		}
		if resume {
			for _, claim := range raw.Claims {
				if current[claim] && !slices.Contains(dimension.Claims, claim) {
					dimension.Claims = append(dimension.Claims, claim)
				}
			}
			if *raw.Score >= 70 && len(dimension.Claims) == 0 {
				continue
			}
		}
		dimension.Score = raw.Score
		dimension.Reason = raw.Reason
		dimensions[i] = dimension
		for _, claim := range dimension.Claims {
			if !slices.Contains(allClaims, claim) {
				allClaims = append(allClaims, claim)
			}
		}
	}
	return dimensions, allClaims
}
