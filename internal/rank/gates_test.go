package rank

import (
	"slices"
	"strings"
	"testing"
	"time"

	"cv/internal/jobs"
	"cv/internal/memory"
	"cv/internal/profile"
)

func TestHardGates(t *testing.T) {
	tests := []struct {
		key, vagueKey string
		fields        jobs.JDFields
		pref          string
		pass, fail    any
		eduPass       education
		eduFail       education
	}{
		{"graduation", "graduation", jobs.JDFields{Graduation: []int{2026, 2027}}, "graduation_year", 2027, 2028, education{}, education{}},
		{"degree", "degree", jobs.JDFields{Degree: "硕士"}, "", nil, nil, education{degree: 5}, education{degree: 3}},
		{"major", "majors", jobs.JDFields{Majors: []string{"计算机类"}}, "", nil, nil, education{majors: []string{"软件工程"}}, education{majors: []string{"新闻学", "法学"}}},
		{"start_by", "start_by", jobs.JDFields{StartBy: "2027-07-01"}, "start_date", "2027-07-01", "2027-07-02", education{}, education{}},
		{"intern_months", "intern_months", jobs.JDFields{InternMonths: 3}, "intern_months", 4, 2, education{}, education{}},
		{"days_per_week", "days_per_week", jobs.JDFields{DaysPerWeek: 4}, "days_per_week", 4, 3, education{}, education{}},
		{"city", "cities", jobs.JDFields{Cities: []string{"杭州", "上海市"}}, "cities", []any{"上海"}, []any{"北京"}, education{}, education{}},
	}
	for _, test := range tests {
		for _, scenario := range []struct {
			name                string
			pass, vague, absent bool
			exclude, warn       bool
		}{
			{name: "满足", pass: true},
			{name: "不满足", exclude: true},
			{name: "含糊", vague: true, warn: true},
			{name: "没写", absent: true},
		} {
			t.Run(test.key+"/"+scenario.name, func(t *testing.T) {
				in := gateInput{fields: test.fields, prefs: map[string]any{test.pref: test.fail}, education: test.eduFail}
				// 未识别的登记专业也会触发警告，因此验证明确不合的用已归类的专业。
				if test.key == "major" {
					in.education.majors = []string{"法学"}
				}
				if scenario.pass {
					in.prefs[test.pref], in.education = test.pass, test.eduPass
				}
				if scenario.vague {
					in.fields.Vague = []string{test.vagueKey}
				}
				if scenario.absent {
					in.fields = jobs.JDFields{}
				}
				excluded, warnings := checkGates(in)
				if (len(excluded) == 1) != scenario.exclude || (len(warnings) == 1) != scenario.warn {
					t.Fatalf("排除 %v，警告 %v", excluded, warnings)
				}
				for _, gate := range append(excluded, warnings...) {
					if gate.Key != test.key || gate.From != "jd" || strings.Contains(gate.Reason, "法学") || strings.Contains(gate.Reason, "本科") {
						t.Fatalf("门槛依据有误：%+v", gate)
					}
				}
			})
		}
	}
	t.Run("专业类别未收录", func(t *testing.T) {
		excluded, warnings := checkGates(gateInput{
			fields: jobs.JDFields{Majors: []string{"电子信息类"}}, education: education{majors: []string{"自定义专业"}},
		})
		if len(excluded) != 0 || len(warnings) != 1 || warnings[0].Key != "major" {
			t.Fatalf("排除 %v，警告 %v", excluded, warnings)
		}
	})
}

func TestEffectiveCompanyExclusions(t *testing.T) {
	now := time.Date(2026, 11, 30, 12, 0, 0, 0, time.UTC)
	expired, future := now.Add(-time.Hour), now.Add(time.Hour)
	items := []memory.Memory{
		{TargetID: 3, Content: "不接受外包、驻场岗位", Status: memory.Active, Uses: []memory.Use{memory.UseRank}},
		{Content: "本地公司", Status: memory.Active, ValidTo: &expired},
		{Content: "平台", Status: memory.Active, ValidFrom: &future},
		{Content: "创业", Status: memory.Candidate},
		{TargetID: 9, Content: "直聘", Status: memory.Active},
		{TargetID: 3, Content: "容器", Status: memory.Active, Condition: "仅校招"},
		{Content: "全资子公司", Status: memory.Active, Uses: []memory.Use{memory.UseAssistant}},
	}
	active := effectiveMemories(items, now, profile.Intern, 3, false)
	if !slices.Equal(active, []string{items[0].Content}) {
		t.Fatalf("生效的排除项=%v", active)
	}
	for _, test := range []struct {
		company, jd string
		want        bool
	}{
		{"样例外包公司", "公司直聘", true},
		{"样例公司", "需驻场为客户提供支持", true},
		{"样例公司", "公司直聘，非外包岗位", false},
		{"样例公司", "招平台方向、容器开发，不需要外包经验", false},
	} {
		excluded, warnings := checkGates(gateInput{employers: []string{test.company}, jd: test.jd, excludes: active})
		if len(warnings) != 0 || (len(excluded) > 0) != test.want || len(excluded) > 0 && excluded[0].From != "memory" {
			t.Fatalf("%s：排除 %v，警告 %v", test.jd, excluded, warnings)
		}
	}
}

func TestAggregate(t *testing.T) {
	for _, test := range []struct {
		name       string
		dimensions []jobs.Dimension
		weights    jobs.Weights
		score      *int
		swing      int
	}{
		{"仅除以已知权重", []jobs.Dimension{{Key: "skills", Score: scoreValue(80)}, {Key: "projects"}}, jobs.Weights{"skills": 2}, scoreValue(80), 27},
		{"未知上调更远", []jobs.Dimension{{Key: "skills", Score: scoreValue(20)}, {Key: "projects"}}, nil, scoreValue(20), 40},
		{"全未知", []jobs.Dimension{{Key: "skills"}, {Key: "projects"}}, nil, nil, 0},
		{"唯一有分维度被关闭", []jobs.Dimension{{Key: "skills", Score: scoreValue(90)}, {Key: "projects"}}, jobs.Weights{"skills": 0}, nil, 0},
		{"四舍五入", []jobs.Dimension{{Key: "skills", Score: scoreValue(19)}, {Key: "projects", Score: scoreValue(20)}}, nil, scoreValue(20), 0},
	} {
		t.Run(test.name, func(t *testing.T) {
			score, swing := aggregate(test.dimensions, test.weights)
			if !sameScore(score, test.score) || swing != test.swing {
				t.Fatalf("分数=%v，swing=%d", score, swing)
			}
		})
	}
}

func sameScore(a, b *int) bool {
	return a == nil && b == nil || a != nil && b != nil && *a == *b
}
