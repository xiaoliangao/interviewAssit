package offers

import (
	"fmt"
	"math"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"cv/internal/profile"
)

type Source struct {
	Kind       string `json:"kind"`
	MessageID  int64  `json:"message_id,omitempty"`
	EventID    int64  `json:"event_id,omitempty"`
	JobScoreID int64  `json:"job_score_id,omitempty"`
	Quote      string `json:"quote,omitempty"`
	Excerpt    string `json:"excerpt,omitempty"`
}

type Field struct {
	Text        string   `json:"text"`
	Number      *float64 `json:"number,omitempty"`
	Unit        string   `json:"unit,omitempty"`
	At          *int64   `json:"at,omitempty"`
	AllDay      bool     `json:"all_day,omitempty"`
	Calculation string   `json:"calculation,omitempty"`
	Estimate    bool     `json:"estimate,omitempty"`
	Sources     []Source `json:"sources"`
	ObservedAt  int64    `json:"observed_at,omitempty"`
}

type dimension struct {
	key, label, unit string
	best             int
}

var dimensions = map[profile.JobType][]dimension{
	profile.Campus: {
		{"monthly_pay", "月薪", "CNY/月", 1}, {"salary_months", "发薪月数", "月", 0},
		{"signing_bonus", "签字费", "CNY", 1}, {"first_year_total", "首年总包", "CNY", 1},
		{"housing_fund", "公积金", "%", 0}, {"housing_allowance", "住房补贴", "CNY/月", 1},
		{"city", "城市", "", 0}, {"residency", "落户", "", 0},
		{"probation", "试用期", "月", -1}, {"penalty", "三方违约金", "CNY", -1},
	},
	profile.Intern: {
		{"daily_pay", "日薪", "CNY/天", 1}, {"days_per_week", "每周天数", "天/周", 0},
		{"monthly_income", "月收入折算", "CNY/月", 1}, {"allowance", "补贴", "CNY/月", 1},
		{"city", "城市", "", 0}, {"min_duration", "最短实习时长", "月", 0},
		{"start_date", "到岗日期", "", 0}, {"conversion_rate", "往年转正率", "%", 1},
		{"conversion_defense", "转正答辩", "", 0},
	},
	profile.Social: {
		{"monthly_pay", "固定月薪", "CNY/月", 1}, {"salary_months", "发薪月数", "月", 0},
		{"annual_bonus", "往年年终奖", "CNY", 1}, {"equity", "股票或期权总数", "", 0},
		{"vesting", "归属期", "", 0}, {"signing_bonus", "签字费", "CNY", 1},
		{"level", "职级", "", 0}, {"first_year_total", "首年总包", "CNY", 1},
		{"housing_fund", "公积金", "%", 0}, {"social_insurance_base", "社保基数", "CNY/月", 0},
		{"probation", "试用期", "月", -1}, {"noncompete", "竞业协议", "", 0}, {"city", "城市", "", 0},
	},
}

var deadlineDimension = dimension{"deadline", "答复截止", "", 0}
var targetDimension = dimension{"target_match", "目标匹配", "分", 1}

func dimensionFor(kind profile.JobType, key string) (dimension, bool) {
	if key == deadlineDimension.key {
		return deadlineDimension, true
	}
	for _, d := range dimensions[kind] {
		if d.key == key {
			return d, true
		}
	}
	return dimension{}, false
}

func calculated(key string) bool { return key == "first_year_total" || key == "monthly_income" }

var scalarPattern = regexp.MustCompile(`^([0-9]+(?:\.[0-9]+)?)(万|千|[kKwW])?(.*)$`)
var groupedNumber = regexp.MustCompile(`^[¥￥]?[0-9]{1,3}(?:[,，][0-9]{3})+(?:\.[0-9]+)?[^0-9,，]*$`)

func normalized(d dimension, value string) *float64 {
	value = strings.Join(strings.Fields(value), "")
	if groupedNumber.MatchString(value) {
		value = strings.NewReplacer(",", "", "，", "").Replace(value)
	}
	if strings.HasPrefix(d.unit, "CNY") {
		value = strings.TrimPrefix(value, "人民币")
	}
	if (d.key == "penalty" || d.key == "signing_bonus" || d.key == "probation") &&
		(value == "无" || value == "没有" || value == "免") {
		return new(float64)
	}
	prefixed := strings.HasPrefix(value, "¥") || strings.HasPrefix(value, "￥")
	match := scalarPattern.FindStringSubmatch(strings.TrimLeft(value, "¥￥"))
	if match == nil {
		return nil
	}
	n, err := strconv.ParseFloat(match[1], 64)
	if err != nil || !unitMatches(d, match[3]) || (prefixed || match[2] != "") && !strings.HasPrefix(d.unit, "CNY") {
		return nil
	}
	switch strings.ToLower(match[2]) {
	case "千", "k":
		n *= 1000
	case "万", "w":
		n *= 10000
	}
	if n > 1e12 || d.unit == "%" && n > 100 || d.key == "days_per_week" && (n <= 0 || n > 7) ||
		d.key == "salary_months" && (n <= 0 || n > 36) {
		return nil
	}
	return &n
}

func unitMatches(d dimension, suffix string) bool {
	switch d.unit {
	case "CNY":
		return suffix == "" || suffix == "元" || suffix == "人民币" || suffix == "元/年" || suffix == "/年"
	case "CNY/月":
		if d.key == "allowance" || d.key == "housing_allowance" {
			return slices.Contains([]string{"元/月", "/月", "元每月", "元每个月", "元一个月"}, suffix)
		}
		return slices.Contains([]string{"", "元", "人民币", "元/月", "/月", "元每月"}, suffix)
	case "CNY/天":
		return slices.Contains([]string{"", "元", "人民币", "元/天", "/天", "元/日", "/日"}, suffix)
	case "月":
		return suffix == "" || suffix == "个月" || suffix == "月" || suffix == "薪"
	case "天/周":
		return suffix == "" || suffix == "天" || suffix == "天/周"
	case "%":
		return suffix == "%" || suffix == "％"
	}
	return false
}

var explicitDate = regexp.MustCompile(`^(?:(\d{4})\s*[-/.年]\s*)?(\d{1,2})\s*[-/.月]\s*(\d{1,2})(\s*[日号])?(.*)$`)
var explicitTime = regexp.MustCompile(`^(凌晨|上午|中午|下午|晚上)?\s*(\d{1,2})\s*([:：时点])\s*(\d{0,2})\s*分?$`)

func parseDate(value string, base time.Time) (at *int64, allDay bool) {
	if timestamp, err := time.Parse(time.RFC3339, value); err == nil {
		millis := timestamp.UnixMilli()
		return &millis, false
	}
	m := explicitDate.FindStringSubmatch(strings.TrimSpace(value))
	if m == nil {
		return nil, false
	}
	year, _ := strconv.Atoi(m[1])
	month, _ := strconv.Atoi(m[2])
	day, _ := strconv.Atoi(m[3])
	hour, minute := 23, 59
	allDay = strings.TrimSpace(m[5]) == ""
	if !allDay {
		timeText := strings.TrimSpace(m[5])
		if m[4] == "" && m[5] == timeText && !strings.HasPrefix(timeText, "T") {
			return nil, false
		}
		timeText = strings.TrimSpace(strings.TrimPrefix(timeText, "T"))
		hm := explicitTime.FindStringSubmatch(timeText)
		if hm == nil || strings.ContainsAny(hm[3], ":：") && len(hm[4]) != 2 {
			return nil, false
		}
		hour, _ = strconv.Atoi(hm[2])
		minute, _ = strconv.Atoi(hm[4])
		if hour > 23 || minute > 59 || hm[1] != "" && (hour == 0 || hour > 12) {
			return nil, false
		}
		switch hm[1] {
		case "下午", "晚上", "中午":
			if hour < 12 {
				hour += 12
			}
		case "凌晨", "上午":
			if hour == 12 {
				hour = 0
			}
		}
	}
	if year == 0 {
		year = base.Year()
		if month < int(base.Month()) || month == int(base.Month()) && day < base.Day() {
			year++
		}
	}
	if year < 1900 || year > 9999 {
		return nil, false
	}
	result := time.Date(year, time.Month(month), day, hour, minute, 0, 0, base.Location())
	if int(result.Month()) != month || result.Day() != day || result.Hour() != hour {
		return nil, false
	}
	millis := result.UnixMilli()
	return &millis, allDay
}

func fieldValue(d dimension, text string, base time.Time, source Source) Field {
	field := Field{Text: text, Sources: []Source{source}, ObservedAt: base.UnixMilli()}
	field.Number = normalized(d, text)
	if field.Number != nil {
		field.Unit = d.unit
	}
	if d.key == "deadline" || d.key == "start_date" {
		field.At, field.AllDay = parseDate(text, base)
	}
	return field
}

func calculate(kind profile.JobType, fields map[string]Field) {
	if kind == profile.Intern {
		if manuallyFilled(fields["monthly_income"]) {
			return
		}
		pay, days := fields["daily_pay"], fields["days_per_week"]
		if pay.Number != nil && days.Number != nil {
			value := *pay.Number * *days.Number * 52 / 12
			putCalculation(fields, "monthly_income", value, "CNY/月", "日薪 × 每周天数 × 52 ÷ 12，不含补贴", pay, days)
		}
		return
	}
	if manuallyFilled(fields["first_year_total"]) {
		return
	}
	pay, months, signing := fields["monthly_pay"], fields["salary_months"], fields["signing_bonus"]
	if pay.Number == nil || months.Number == nil {
		return
	}
	value := *pay.Number * *months.Number
	sources := []Field{pay, months}
	formula := "固定月薪 × 发薪月数，仅含已核对的固定薪酬"
	if signing.Number != nil {
		value += *signing.Number
		formula = "固定月薪 × 发薪月数 + 签字费，仅含已核对的薪酬"
		sources = append(sources, signing)
	}
	bonus := fields["annual_bonus"]
	estimate := kind == profile.Social && bonus.Number != nil
	if estimate {
		value += *bonus.Number
		formula = strings.Split(formula, "，")[0] + " + 往年年终奖，按历史金额估算，未计入股权"
		sources = append(sources, bonus)
	}
	putCalculation(fields, "first_year_total", value, "CNY", formula, sources...)
	field := fields["first_year_total"]
	field.Estimate = estimate
	fields["first_year_total"] = field
}

func putCalculation(fields map[string]Field, key string, value float64, unit, formula string, inputs ...Field) {
	value = math.Round(value*100) / 100
	field := Field{Text: fmt.Sprintf("%s 元", strconv.FormatFloat(value, 'f', -1, 64)), Number: &value, Unit: unit, Calculation: formula}
	for _, input := range inputs {
		field.ObservedAt = max(field.ObservedAt, input.ObservedAt)
		for _, source := range input.Sources {
			if !slices.Contains(field.Sources, source) {
				field.Sources = append(field.Sources, source)
			}
		}
	}
	fields[key] = field
}
