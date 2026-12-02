package feeds

import (
	"testing"
	"time"

	"cv/internal/profile"
)

func TestMatch(t *testing.T) {
	now := time.Date(2026, 12, 2, 12, 0, 0, 0, time.Local)
	base := Entry{Cohort: "26届-28届", JobType: "春招,秋招提前批", Degree: "本科起", Location: "浙江", Deadline: "2026-12-02"}
	for _, tc := range []struct {
		name string
		edit func(*Entry, *Criteria)
		want string
	}{
		{"区间中间届、省含市、截止当日", func(*Entry, *Criteria) {}, "yes"},
		{"不在届别范围", func(e *Entry, _ *Criteria) { e.Cohort = "26届【留】" }, "no"},
		{"学历不足", func(e *Entry, _ *Criteria) { e.Degree = "硕士起" }, "no"},
		{"排除词", func(e *Entry, _ *Criteria) { e.Notes = "驻场外包" }, "no"},
		{"过期", func(e *Entry, _ *Criteria) { e.Deadline = "2026-12-01" }, "no"},
		{"城市不符", func(e *Entry, _ *Criteria) { e.Location = "广东,佛山" }, "no"},
		{"方向类型不符", func(_ *Entry, c *Criteria) { c.JobType = profile.Intern }, "no"},
		{"实习方向", func(e *Entry, c *Criteria) { e.JobType = "秋招，暑期实习"; c.JobType = profile.Intern }, "yes"},
		{"缺毕业时间", func(_ *Entry, c *Criteria) { c.Graduation = 0 }, "unknown"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			e := base
			c := Criteria{JobType: profile.Campus, Degree: 2, Graduation: 2027, Cities: []string{"杭州"}, Excludes: []string{"外包"}}
			tc.edit(&e, &c)
			if got, reason := match(e, c, now); got != tc.want || reason == "" {
				t.Fatalf("相关性 %s，原因 %q", got, reason)
			}
		})
	}
}
