package jobs

import (
	"slices"
	"testing"

	"cv/internal/profile"
)

func TestCompareTargetConstraints(t *testing.T) {
	for _, tc := range []struct {
		name     string
		kind     profile.JobType
		jd       JDFields
		city     string
		prefs    map[string]any
		excluded bool
		hard     []string
		soft     []string
		known    int
	}{
		{"城市及最晚到岗", profile.Campus, JDFields{StartBy: "2027-02-01"}, "北京市·海淀", map[string]any{
			"cities": []string{"北京"}, "start_date": "2027-03-01",
		}, false, []string{"start_by"}, nil, 2},
		{"含糊和缺值", profile.Campus, JDFields{Graduation: []int{2026}, Vague: []string{"graduation"}}, "多地", map[string]any{
			"cities": []string{"北京"}, "graduation_year": 2027,
		}, false, nil, nil, 0},
		{"届次和明确排除", profile.Campus, JDFields{Graduation: []int{2026}}, "", map[string]any{
			"graduation_year": 2027,
		}, true, []string{"exclude", "graduation"}, nil, 2},
		{"时长天数和软冲突", profile.Intern, JDFields{InternMonths: 4, DaysPerWeek: 5, DailyPay: &Range{100, 199}}, "", map[string]any{
			"intern_months": 3, "days_per_week": 4, "daily_pay": map[string]any{"min": 200, "max": 300},
		}, false, []string{"intern_months", "days_per_week"}, []string{"daily_pay"}, 3},
		{"薪资交集包含端点", profile.Social, JDFields{Salary: &Range{15, 20}}, "", map[string]any{
			"salary": map[string]any{"min": 20, "max": 30},
		}, false, nil, nil, 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got := CompareTarget(tc.kind, tc.jd, tc.city, tc.prefs, tc.excluded)
			if !slices.Equal(got.Hard, tc.hard) || !slices.Equal(got.Soft, tc.soft) || got.Known != tc.known {
				t.Fatalf("比较结果 = %+v", got)
			}
		})
	}
}

func TestExcludesTargetNeedsPositiveMatch(t *testing.T) {
	for _, tc := range []struct {
		jd   string
		want bool
	}{
		{"长期驻场，负责开发", true},
		{"没有驻场要求", false},
		{"驻场经验优先", false},
	} {
		if got := ExcludesTarget([]string{"不接受驻场岗位"}, []string{"样例公司"}, tc.jd); got != tc.want {
			t.Errorf("描述 %q 的排除结果 = %t", tc.jd, got)
		}
	}
}
