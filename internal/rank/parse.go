package rank

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"math"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode"

	"cv/internal/jobs"
	"cv/internal/llm"
	"cv/internal/store"
	"cv/internal/store/sqlitegen"
)

const parseVersion = "parse-v1"

func loadFields(job sqlitegen.RankJobRow) (jobs.JDFields, bool, error) {
	parsed := job.Detail == string(jobs.Full) && job.JdFields.Valid && strings.TrimSpace(job.JdFields.String) != "null"
	if parsed {
		fields, err := decodeFields(job.JdFields)
		if err == nil {
			return fields, true, nil
		}
		// 合并字段损坏时，仍可使用采集页已有的本地字段。
		page, _ := decodeFields(job.PageFields)
		return page, false, err
	}
	page, err := decodeFields(job.PageFields)
	return page, false, err
}

func decodeFields(raw sql.NullString) (jobs.JDFields, error) {
	var fields jobs.JDFields
	if raw.Valid && json.Unmarshal([]byte(raw.String), &fields) != nil {
		return jobs.JDFields{}, contentFailure("岗位的结构化 JD 格式无效")
	}
	// 字体诊断只留在采集原始字段里，不参与 JD 合并或打分。
	fields.SalaryRaw = ""
	return fields, nil
}

type quotedField struct {
	Value json.RawMessage `json:"value"`
	Quote string          `json:"quote"`
	Vague bool            `json:"vague"`
}

var vagueWording = regexp.MustCompile(`优先|为佳|更佳|最好|视情况|原则上|尽量|相关专业|不限|不要求|非必需|可放宽|(?i:preferred|ideally|nice to have|not required)`)
var mandatoryWording = regexp.MustCompile(`必须|限于|硬性|必需|(?i:mandatory|required)`)
var graduateYear = regexp.MustCompile(`[0-9]{2,4}`)
var degreeInText = regexp.MustCompile(`(?i)博士|硕士|本科|学士|大专|专科|高职|高中|中专|职高|bachelor|master|associate|ph\.?d\.?`)
var dateInText = regexp.MustCompile(`([0-9]{4})\s*[年./-]\s*([0-9]{1,2})\s*[月./-]\s*([0-9]{1,2})(?:日|号)?`)
var salaryAmount = regexp.MustCompile(`[0-9]+(?:\.[0-9]+)?`)

func cleanExternal(text string) string {
	text = strings.ReplaceAll(strings.ReplaceAll(text, "\r\n", "\n"), "\r", "\n")
	return strings.Map(func(r rune) rune {
		switch r {
		case '\n':
			return r
		case '\t':
			return ' '
		}
		if unicode.IsControl(r) || unicode.Is(unicode.Cf, r) {
			return -1
		}
		return r
	}, text)
}

func validQuote(quote, source string) bool {
	return strings.TrimSpace(quote) != "" && strings.Contains(source, quote)
}

func vagueQuote(quote, raw string) bool {
	if vagueWording.MatchString(quote) {
		return true
	}
	if mandatoryWording.MatchString(quote) {
		return false
	}
	for _, clause := range jobClauses.FindAllString(raw, -1) {
		if strings.Contains(clause, quote) && vagueWording.MatchString(clause) {
			return true
		}
	}
	return false
}

func listsInQuote(values []string, quote string) bool {
	return len(values) > 0 && !slices.ContainsFunc(values, func(value string) bool {
		return !validQuote(value, quote)
	})
}

func yearsInQuote(values []int, quote string) bool {
	years := graduateYear.FindAllString(quote, -1)
	return len(values) > 0 && !slices.ContainsFunc(values, func(value int) bool {
		if value < 2000 || value > 2099 {
			return true
		}
		year := strconv.Itoa(value)
		return !slices.Contains(years, year) && !slices.Contains(years, year[2:])
	})
}

func dateInQuote(value, quote string) bool {
	date, err := time.Parse(time.DateOnly, value)
	if err != nil {
		return false
	}
	for _, candidate := range dateInText.FindAllStringSubmatch(quote, -1) {
		year, _ := strconv.Atoi(candidate[1])
		month, _ := strconv.Atoi(candidate[2])
		day, _ := strconv.Atoi(candidate[3])
		if year == date.Year() && month == int(date.Month()) && day == date.Day() {
			return true
		}
	}
	return false
}

func countInQuote(value int, quote, unit string) bool {
	unit = `\s*(?:[-–—~～至到]\s*[0-9]+\s*)?` + unit
	numeric := regexp.MustCompile(`(?:^|[^0-9.])` + strconv.Itoa(value) + unit)
	if numeric.MatchString(quote) {
		return true
	}
	common := []string{"", "一", "[二两]", "三", "四", "五", "六", "七", "八", "九", "十", "十一", "十二"}
	if value > 0 && value < len(common) {
		return regexp.MustCompile(`(?:^|[^一二两三四五六七八九十])` + common[value] + unit).MatchString(quote)
	}
	return false
}

func payInQuote(value jobs.Range, quote string, monthly bool) bool {
	if !validRange(&value) {
		return false
	}
	quote = strings.ToLower(quote)
	multiplier := 1.0
	switch {
	case monthly && strings.Contains(quote, "万"):
		multiplier = 10
	case monthly && strings.Contains(quote, "k"):
	case monthly && strings.Contains(quote, "千"):
	case monthly && (strings.Contains(quote, "元/月") || strings.Contains(quote, "月薪") && strings.Contains(quote, "元")):
		multiplier = .001
	case !monthly && (strings.Contains(quote, "元/天") || strings.Contains(quote, "元/日") || strings.Contains(quote, "元每天") || strings.Contains(quote, "每天") && strings.Contains(quote, "元") || strings.Contains(quote, "日薪") && strings.Contains(quote, "元")):
	default:
		return false
	}
	amounts := salaryAmount.FindAllString(quote, -1)
	hasAmount := func(want float64) bool {
		return slices.ContainsFunc(amounts, func(amount string) bool {
			actual, err := strconv.ParseFloat(amount, 64)
			return err == nil && math.Abs(want-actual*multiplier) < .000001
		})
	}
	return hasAmount(value.Min) && hasAmount(value.Max)
}

func mergeParsed(page jobs.JDFields, raw string, fields map[string]quotedField) jobs.JDFields {
	out := page
	out.Vague = slices.Clone(page.Vague)
	for _, key := range jdKeys {
		item, ok := fields[key]
		if !ok || !validQuote(item.Quote, raw) {
			continue
		}
		var used bool
		switch key {
		case "graduation":
			var value []int
			used = len(out.Graduation) == 0 && json.Unmarshal(item.Value, &value) == nil && yearsInQuote(value, item.Quote)
			if used {
				out.Graduation = value
			}
		case "degree":
			var value string
			used = out.Degree == "" && json.Unmarshal(item.Value, &value) == nil && degreeLevel(value) > 0 &&
				slices.ContainsFunc(degreeInText.FindAllString(item.Quote, -1), func(text string) bool {
					return degreeLevel(text) == degreeLevel(value)
				})
			if used {
				out.Degree = degreeLabels[degreeLevel(value)]
			}
		case "start_by":
			var value string
			used = out.StartBy == "" && json.Unmarshal(item.Value, &value) == nil && dateInQuote(value, item.Quote)
			if used {
				out.StartBy = value
			}
		case "intern_months", "days_per_week":
			dst, limit, unit := &out.InternMonths, 60, `(?:个?月|(?i:months?)\b)`
			if key == "days_per_week" {
				dst, limit, unit = &out.DaysPerWeek, 7, `(?:[天日]|(?i:days?)\b)`
			}
			var value int
			used = *dst == 0 && json.Unmarshal(item.Value, &value) == nil && value > 0 && value <= limit && countInQuote(value, item.Quote, unit)
			if used {
				*dst = value
			}
		case "majors", "cities", "skills", "tags":
			dst := &out.Majors
			switch key {
			case "cities":
				dst = &out.Cities
			case "skills":
				dst = &out.Skills
			case "tags":
				dst = &out.Tags
			}
			var value []string
			used = len(*dst) == 0 && json.Unmarshal(item.Value, &value) == nil && listsInQuote(value, item.Quote)
			if used {
				*dst = value
			}
		case "salary", "daily_pay":
			dst := &out.Salary
			if key == "daily_pay" {
				dst = &out.DailyPay
			}
			var value jobs.Range
			used = *dst == nil && json.Unmarshal(item.Value, &value) == nil && payInQuote(value, item.Quote, key == "salary")
			if used {
				*dst = &value
			}
		}
		if (item.Vague || vagueQuote(item.Quote, raw)) && used && !slices.Contains(out.Vague, key) {
			out.Vague = append(out.Vague, key)
		}
	}
	return out
}

func (s *Service) parseJob(ctx context.Context, job *sqlitegen.RankJobRow, page jobs.JDFields, model *modelSession, run *jobRun) (jobs.JDFields, string, error) {
	// JD 解析与方向无关，同一快照的其他方向复用已用尽修复机会的结果。
	if run.failedJD == *job {
		return page, "", run.parseError
	}
	jd, err := model.mask(ctx, cleanExternal(job.JdText.String), false)
	if err != nil {
		return jobs.JDFields{}, "", err
	}
	reply, err := s.call(ctx, model, llm.TaskParseJob, parseVersion, parsePrompt, parseSchema, []llm.Part{externalPart(jd)})
	var fields map[string]quotedField
	if err == nil && (json.Unmarshal(reply.JSON, &fields) != nil || fields == nil) {
		err = contentFailure("JD 解析结果格式无效")
	}
	if err != nil {
		var reason contentFailure
		if errors.As(err, &reason) {
			run.failedJD, run.parseError = *job, reason
		}
		return page, "", err
	}
	merged := mergeParsed(page, job.JdText.String, fields)
	raw, err := json.Marshal(merged)
	if err != nil {
		return jobs.JDFields{}, "", err
	}
	next := sql.NullString{String: string(raw), Valid: true}
	err = s.db.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		count, err := sqlitegen.New(tx).RankSetJDFields(ctx, sqlitegen.RankSetJDFieldsParams{
			ID: job.ID, Detail: job.Detail, JdText: job.JdText, PageFields: job.PageFields, PreviousFields: job.JdFields, Fields: next,
		})
		if err != nil {
			return nil, err
		}
		if count == 0 {
			return nil, errJobChanged
		}
		return []store.Change{{Table: "jobs", ID: job.ID}}, nil
	})
	if err != nil {
		return jobs.JDFields{}, "", err
	}
	job.JdFields = next
	return merged, modelName(reply.Model), nil
}
