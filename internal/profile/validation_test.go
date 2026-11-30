package profile

import (
	"encoding/json"
	"reflect"
	"strings"
	"testing"
	"unicode/utf16"
)

func TestMetricSpans(t *testing.T) {
	for _, tt := range []struct {
		text string
		want []string
	}{
		{"🚀 压测达 1.2k QPS，峰值 4k", []string{"1.2k QPS", "4k"}},
		{"提升40%，加速3 倍，服务2000 日活", []string{"40%", "3 倍", "2000 日活"}},
		{"请求 10 万、延迟 200ms；Top 5%", []string{"10 万", "200ms", "Top 5%"}},
		{"消耗 1,200 MB/s，命中率 99.9％", []string{"1,200 MB/s", "99.9％"}},
		{"2025 年 2025.07，2025-07-01；Go 1.22、v2.3.4k、ABC123ms、编号 #123", []string{}},
		{"批次A-12k；不标 3minutes、20mocker，标 80 QPS", []string{"80 QPS"}},
		{"🎯40% P95:200ms #9k", []string{"40%", "200ms"}},
	} {
		t.Run(tt.text, func(t *testing.T) {
			codeUnits := utf16.Encode([]rune(tt.text))
			got := make([]string, 0)
			previous := 0
			for _, span := range Metrics(tt.text) {
				if span.Start < previous || span.End <= span.Start || span.End > len(codeUnits) {
					t.Fatalf("区间无效：%+v", span)
				}
				got = append(got, string(utf16.Decode(codeUnits[span.Start:span.End])))
				previous = span.End
			}
			if !reflect.DeepEqual(got, tt.want) {
				t.Fatalf("标记 %q，期望 %q", got, tt.want)
			}
		})
	}
}

func TestTargetPrefValidation(t *testing.T) {
	for _, tt := range []struct {
		name string
		kind JobType
		data string
		ok   bool
	}{
		{"校招", Campus, `{"cities":["北京"],"company_note":"优先自研","salary":{"min":20,"max":30},"start_date":"2028-02-29","graduation_year":2027,"graduation_date":"2027-06","accept_adjust":false}`, true},
		{"实习", Intern, `{"daily_pay":{"min":200,"max":200},"start_date":"2027-03-01","intern_months":4,"days_per_week":5}`, true},
		{"社招", Social, `{"years_experience":2.5,"current_salary":{"min":20,"max":22},"salary":{"min":25,"max":30},"leave_status":"在职，看机会"}`, true},
		{"校招拒绝实习字段", Campus, `{"intern_months":4}`, false},
		{"实习拒绝社招字段", Intern, `{"current_salary":{"min":15,"max":20}}`, false},
		{"社招拒绝校招字段", Social, `{"graduation_year":2027}`, false},
		{"身份字段", Campus, `{"profile.id_number":"证件示例"}`, false},
		{"列表含数字", Campus, `{"cities":["北京",1]}`, false},
		{"列表为空值", Campus, `{"cities":null}`, false},
		{"区间反向", Campus, `{"salary":{"min":30,"max":20}}`, false},
		{"区间多余键", Campus, `{"salary":{"min":20,"max":30,"unit":"k"}}`, false},
		{"区间缺上界", Campus, `{"salary":{"min":20}}`, false},
		{"文字为数字", Campus, `{"company_note":1}`, false},
		{"数字为字符串", Intern, `{"days_per_week":"5"}`, false},
		{"布尔为数字", Campus, `{"accept_adjust":1}`, false},
		{"日期无效", Intern, `{"start_date":"2027-02-29"}`, false},
		{"月份无效", Campus, `{"graduation_date":"2027-6"}`, false},
		{"选项无效", Social, `{"leave_status":"看机会"}`, false},
	} {
		t.Run(tt.name, func(t *testing.T) {
			var value map[string]any
			if err := json.Unmarshal([]byte(tt.data), &value); err != nil {
				t.Fatal(err)
			}
			if _, err := validatePrefs(tt.kind, value); (err == nil) != tt.ok {
				t.Fatalf("valid=%v，期望 %v：%v", err == nil, tt.ok, err)
			}
		})
	}
}

func TestRegistryKeyAndValueValidation(t *testing.T) {
	for _, tt := range []struct {
		key, text, want string
	}{
		{"profile.name", "  姓名 ", "姓名"},
		{"profile.phone", " +86 138 0000 0000 ", "+86 138 0000 0000"},
		{"profile.email", " name@example.com ", "name@example.com"},
		{"edu[0].school", " 示例学校 ", "示例学校"},
		{"edu[9].gpa", " 3.5 ", "3.5"},
		{"edu[10].school", "示例学校", ""},
		{"edu[00].school", "示例学校", ""},
		{"edu[-1].school", "示例学校", ""},
		{"edu[].school", "示例学校", ""},
		{"edu[0].phone", "138 0000 0000", ""},
		{"profile.start_date", "2027-03-01", ""},
		{"profile.intern_months", "4", ""},
		{"profile.days_per_week", "5", ""},
		{"salary", "25", ""},
		{"profile.phone", "号码示例", ""},
		{"profile.email", "姓名 <name@example.com>", ""},
	} {
		t.Run(tt.key+"/"+tt.text, func(t *testing.T) {
			got, err := registryValue(tt.key, tt.text)
			if got != tt.want || (err == nil) != (tt.want != "") {
				t.Fatalf("返回 %q、%v，期望 %q", got, err, tt.want)
			}
			if err != nil && strings.Contains(err.Error(), tt.text) {
				t.Fatal("错误文本包含输入值")
			}
		})
	}
}
