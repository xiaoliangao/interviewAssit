package rank

import (
	"encoding/json"
	"fmt"
	"math"
	"regexp"
	"slices"
	"strings"
	"time"

	"cv/internal/jobs"
)

type education struct {
	degree int
	majors []string
}

type gateInput struct {
	fields    jobs.JDFields
	city      string
	prefs     map[string]any
	education education
	employers []string
	jd        string
	excludes  []string
}

func checkGates(in gateInput) (excluded, warnings []jobs.Gate) {
	f := in.fields
	check := func(key, vagueKey, requirement string, verdict int) {
		switch {
		case slices.Contains(f.Vague, vagueKey):
			warnings = append(warnings, jobs.Gate{Key: key, Reason: requirement + "的表述较含糊，请核实。", From: "jd"})
		case verdict < 0:
			excluded = append(excluded, jobs.Gate{Key: key, Reason: requirement + "。", From: "jd"})
		case verdict == 0:
			warnings = append(warnings, jobs.Gate{Key: key, Reason: requirement + "需要核实。", From: "jd"})
		}
	}
	if len(f.Graduation) != 0 {
		year := prefInt(in.prefs["graduation_year"])
		verdict := 0
		if year > 0 {
			verdict = compare(slices.Contains(f.Graduation, year))
		}
		reason := "届次要求"
		if verdict < 0 {
			reason = fmt.Sprintf("要求的届次为 %s，与你的求职方向不符", yearList(f.Graduation))
		}
		check("graduation", "graduation", reason, verdict)
	}
	if f.Degree != "" {
		level := degreeLevel(f.Degree)
		verdict := 0
		if level > 0 && in.education.degree > 0 {
			verdict = compare(in.education.degree >= level)
		}
		reason := "学历要求"
		if verdict < 0 {
			reason = "要求" + degreeLabels[level] + "及以上，不符合你的学历"
		}
		check("degree", "degree", reason, verdict)
	}
	if len(f.Majors) != 0 {
		verdict := matchMajors(f.Majors, in.education.majors)
		reason := "专业要求"
		if verdict < 0 {
			reason = "专业要求与你的登记专业不符"
		}
		check("major", "majors", reason, verdict)
	}
	if f.StartBy != "" {
		verdict := matchDates(f.StartBy, stringPref(in.prefs, "start_date"))
		reason := "到岗时间要求"
		if verdict < 0 {
			reason = "岗位要求最晚 " + f.StartBy + " 到岗，早于方向的期望到岗日期"
		}
		check("start_by", "start_by", reason, verdict)
	}
	if f.InternMonths > 0 {
		verdict := meetMinimum(f.InternMonths, prefInt(in.prefs["intern_months"]))
		reason := "实习时长要求"
		if verdict < 0 {
			reason = fmt.Sprintf("要求至少实习 %d 个月，超过方向可实习的时长", f.InternMonths)
		}
		check("intern_months", "intern_months", reason, verdict)
	}
	if f.DaysPerWeek > 0 {
		verdict := meetMinimum(f.DaysPerWeek, prefInt(in.prefs["days_per_week"]))
		reason := "每周出勤要求"
		if verdict < 0 {
			reason = fmt.Sprintf("要求每周至少 %d 天，超过方向可出勤的天数", f.DaysPerWeek)
		}
		check("days_per_week", "days_per_week", reason, verdict)
	}
	if cities := jobCities(f.Cities, in.city); len(cities) > 0 {
		verdict := matchCity(cities, prefList(in.prefs["cities"]))
		reason := "工作城市要求"
		if verdict < 0 {
			reason = "岗位城市与你的求职城市不符"
		}
		check("city", "cities", reason, verdict)
	}
	for _, exclusion := range in.excludes {
		if matchesExclusion(exclusion, in.employers, in.jd) {
			excluded = append(excluded, jobs.Gate{Key: "exclude", Reason: "岗位符合记忆中生效的公司排除条件。", From: "memory"})
			break
		}
	}
	return excluded, warnings
}

func compare(matches bool) int {
	if matches {
		return 1
	}
	return -1
}

func meetMinimum(required, available int) int {
	if required <= 0 || available <= 0 {
		return 0
	}
	return compare(available >= required)
}

func matchDates(deadline, start string) int {
	latest, latestErr := time.Parse(time.DateOnly, deadline)
	available, availableErr := time.Parse(time.DateOnly, start)
	if latestErr != nil || availableErr != nil {
		return 0
	}
	return compare(!available.After(latest))
}

func yearList(years []int) string {
	values := make([]string, 0, len(years))
	for _, year := range years {
		values = append(values, fmt.Sprintf("%d 届", year))
	}
	return strings.Join(values, "、")
}

var degreeLabels = []string{"", "高中", "大专", "本科", "硕士", "博士"}

func degreeLevel(degree string) int {
	switch strings.ToLower(strings.TrimSpace(degree)) {
	case "博士", "博士研究生", "phd", "ph.d.":
		return 5
	case "硕士", "硕士研究生", "master", "master's":
		return 4
	case "本科", "大学本科", "学士", "bachelor", "bachelor's":
		return 3
	case "大专", "专科", "高职", "大学专科", "associate":
		return 2
	case "高中", "高中及同等学历", "中专", "职高", "high school":
		return 1
	}
	return 0
}

type majorGroup struct {
	name  string
	items []string
}

var majorGroups = []majorGroup{
	{"计算机类", []string{"计算机", "计算机科学与技术", "软件工程", "网络工程", "信息安全", "物联网工程", "数字媒体技术", "数据科学与大数据技术", "网络空间安全", "智能科学与技术"}},
	{"电子信息类", []string{"电子信息", "电子信息工程", "电子科学与技术", "通信工程", "微电子科学与工程", "光电信息科学与工程", "信息工程", "人工智能"}},
	{"自动化类", []string{"自动化", "机器人工程", "轨道交通信号与控制"}},
	{"电气类", []string{"电气工程", "电气工程及其自动化", "智能电网信息工程"}},
	{"数学类", []string{"数学", "数学与应用数学", "信息与计算科学", "数理基础科学"}},
	{"统计学类", []string{"统计学", "应用统计学"}},
	{"机械类", []string{"机械工程", "机械设计制造及其自动化", "机械电子工程", "车辆工程"}},
	{"经济学类", []string{"经济学", "经济统计学", "数字经济"}},
	{"金融学类", []string{"金融学", "金融工程", "保险学", "投资学"}},
	{"工商管理类", []string{"工商管理", "市场营销", "会计学", "财务管理", "人力资源管理", "审计学"}},
	{"法学类", []string{"法学", "知识产权", "监狱学"}},
	{"中国语言文学类", []string{"汉语言文学", "汉语言", "汉语国际教育"}},
	{"外国语言文学类", []string{"英语", "日语", "德语", "法语", "翻译", "商务英语"}},
}

func majorCategory(name string) string {
	for _, group := range majorGroups {
		if name == group.name || slices.Contains(group.items, name) {
			return group.name
		}
	}
	return ""
}

func matchMajors(required, available []string) int {
	if len(available) == 0 {
		return 0
	}
	uncertain := false
	for _, criterion := range required {
		criterion = strings.TrimSpace(strings.TrimSuffix(strings.TrimSpace(criterion), "专业"))
		if criterion == "不限" || criterion == "专业不限" {
			return 1
		}
		for _, major := range available {
			major = strings.TrimSpace(strings.TrimSuffix(strings.TrimSpace(major), "专业"))
			if criterion == major && major != "" {
				return 1
			}
			requiredGroup, userGroup := majorCategory(criterion), majorCategory(major)
			if requiredGroup == "" || userGroup == "" {
				uncertain = true
				continue
			}
			if requiredGroup == userGroup {
				if criterion == requiredGroup || criterion == "计算机" || criterion == "电子信息" {
					return 1
				}
				if major == userGroup || major == strings.TrimSuffix(userGroup, "类") {
					uncertain = true
				}
			}
		}
	}
	if uncertain {
		return 0
	}
	return -1
}

func jobCities(cities []string, card string) []string {
	all := append(slices.Clone(cities), card)
	var found []string
	for _, city := range all {
		for _, part := range strings.FieldsFunc(city, func(r rune) bool {
			return strings.ContainsRune("、，,;/；／|\n", r)
		}) {
			part = cityName(part)
			if part != "" && !slices.Contains(found, part) {
				found = append(found, part)
			}
		}
	}
	return found
}

func cityName(text string) string {
	text = strings.ToLower(strings.TrimSpace(text))
	for _, delimiter := range []string{"·", "（", "(", " "} {
		if city, _, ok := strings.Cut(text, delimiter); ok {
			if city != "" && delimiter != " " || majorCity(city) {
				text = city
			}
		}
	}
	for _, city := range strings.Fields("北京 上海 天津 重庆 杭州 广州 深圳 成都 武汉 南京 西安 苏州 合肥 长沙 郑州 香港 澳门") {
		if strings.HasPrefix(text, city+"市") || slices.Contains([]string{city + "可选", city + "市辖区"}, text) {
			return city
		}
	}
	return strings.TrimSuffix(text, "市")
}

func majorCity(text string) bool {
	return slices.Contains([]string{"北京", "上海", "天津", "重庆", "杭州", "广州", "深圳", "成都", "武汉", "南京", "西安", "苏州", "合肥", "长沙", "郑州", "香港", "澳门"}, text)
}

func matchCity(available, desired []string) int {
	if len(available) == 0 || len(desired) == 0 {
		return 0
	}
	uncertain := false
	for _, city := range available {
		if city == "全国" || city == "不限" || city == "多地" || city == "待定" || city == "见详情" || city == "其他" {
			uncertain = true
			continue
		}
		for _, want := range desired {
			want = cityName(want)
			if want == city || want == "不限" {
				return 1
			}
			if want == "" {
				uncertain = true
			}
		}
	}
	if uncertain {
		return 0
	}
	return -1
}

var jobClauses = regexp.MustCompile(`[^，,。；;！？!?\n\r]+`)
var exclusionLead = regexp.MustCompile(`(?i)^(?:不接受|不考虑|不想做|不想去|不投递?|排除|避开|拒绝|不要|不做|不接|避免|exclude\s+|avoid\s+)+\s*[:：]?\s*`)
var exclusionTail = regexp.MustCompile(`(?:类的岗位|类岗位|类型岗位|公司类型|岗位|职位|类型|类)$`)

func matchesExclusion(text string, employers []string, jd string) bool {
	for _, item := range strings.FieldsFunc(text, func(r rune) bool {
		return strings.ContainsRune("、,，；;。/\n", r)
	}) {
		word := strings.ToLower(strings.Trim(item, " \t「」“”\"！!"))
		word = exclusionLead.ReplaceAllString(word, "")
		word = strings.TrimSpace(exclusionTail.ReplaceAllString(word, ""))
		if len([]rune(word)) < 2 {
			continue
		}
		for _, name := range employers {
			if strings.Contains(strings.ToLower(name), word) {
				return true
			}
		}
		for _, clause := range jobClauses.FindAllString(strings.ToLower(jd), -1) {
			if exclusionWord(clause, word) {
				return true
			}
		}
	}
	return false
}

func exclusionWord(clause, word string) bool {
	for before, after, found := strings.Cut(clause, word); found; before, after, found = strings.Cut(after, word) {
		before = strings.TrimSpace(before)
		after = strings.TrimSpace(after)
		negated := slices.ContainsFunc([]string{"非", "不是", "没有", "无", "不涉及", "不提供", "不接受", "不属于", "不做", "不含", "不用", "不需要", "拒绝"}, func(negation string) bool {
			return strings.HasSuffix(before, negation)
		}) || strings.HasPrefix(after, "除外")
		if !negated && !strings.HasPrefix(after, "经验优先") {
			return true
		}
	}
	return false
}

func stringPref(prefs map[string]any, key string) string {
	value, _ := prefs[key].(string)
	return strings.TrimSpace(value)
}

func prefList(value any) []string {
	if items, ok := value.([]string); ok {
		return items
	}
	items, _ := value.([]any)
	list := make([]string, 0, len(items))
	for _, item := range items {
		if text, ok := item.(string); ok && strings.TrimSpace(text) != "" {
			list = append(list, strings.TrimSpace(text))
		}
	}
	return list
}

func prefNumber(value any) (float64, bool) {
	var number float64
	switch value := value.(type) {
	case json.Number:
		var err error
		number, err = value.Float64()
		if err != nil {
			return 0, false
		}
	case float64:
		number = value
	case int:
		number = float64(value)
	case int64:
		number = float64(value)
	default:
		return 0, false
	}
	return number, !math.IsNaN(number) && !math.IsInf(number, 0)
}

func prefInt(value any) int {
	number, ok := prefNumber(value)
	if !ok || number <= 0 || number > 9999 || math.Trunc(number) != number {
		return 0
	}
	return int(number)
}
