package rank

import (
	"encoding/json"
	"slices"
	"testing"

	"cv/internal/jobs"
)

func TestMergeJDVerifiesQuotesAndPrefersPage(t *testing.T) {
	raw := "接收26届、27届；本科及以上优先；地点北京；最晚 2027 年 7 月 1 日到岗；每周四天；能实习3个月；薪资20-25k；熟练 Go"
	var fields map[string]quotedField
	if err := json.Unmarshal([]byte(`{
	  "graduation":{"value":[2026,2027],"quote":"接收26届、27届"},
	  "degree":{"value":"本科","quote":"本科及以上"},
	  "cities":{"value":["北京"],"quote":"地点北京"},
	  "start_by":{"value":"2027-07-01","quote":"最晚 2027 年 7 月 1 日到岗"},
	  "days_per_week":{"value":4,"quote":"每周四天"},
	  "intern_months":{"value":8,"quote":"能实习3个月"},
	  "salary":{"value":{"min":20,"max":25},"quote":"薪资20-25k"},
	  "skills":{"value":["Rust"],"quote":"熟练 Rust"},
	  "tags":{"value":["出差"],"quote":"熟练 Go"}
	}`), &fields); err != nil {
		t.Fatal(err)
	}
	page := jobs.JDFields{Cities: []string{"杭州"}, Skills: []string{"Go"}}
	got := mergeParsed(page, raw, fields)
	if !slices.Equal(got.Graduation, []int{2026, 2027}) || got.Degree != "本科" ||
		!slices.Equal(got.Vague, []string{"degree"}) || got.StartBy != "2027-07-01" || got.DaysPerWeek != 4 ||
		got.InternMonths != 0 || got.Salary == nil || *got.Salary != (jobs.Range{Min: 20, Max: 25}) ||
		!slices.Equal(got.Cities, page.Cities) || !slices.Equal(got.Skills, page.Skills) || len(got.Tags) != 0 {
		t.Fatalf("合并结果 = %+v", got)
	}
}
