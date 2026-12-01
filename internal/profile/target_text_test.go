package profile

import (
	"encoding/json"
	"testing"
)

func TestTargetCardText(t *testing.T) {
	for _, tc := range []struct {
		name, kind, payload, title, summary string
		ok                                  bool
	}{
		{"新建", CardCreateTarget, `{"name":"后端开发","job_type":"intern","prefs":{"days_per_week":4,"cities":["上海","东京"],"daily_pay":{"min":200,"max":300}}}`,
			"新建求职方向", "后端开发 · 实习 · 城市 上海、东京 · 期望日薪 200–300 元/天 · 每周天数 4 天", true},
		{"新建不带目标字段", CardCreateTarget, `{"name":" 数据分析 ","job_type":"campus"}`, "新建求职方向", "数据分析 · 校招", true},
		{"修改", CardTarget, `{"target_id":1,"prefs":{"start_date":"2027-03-01","cities":["上海"]}}`, "修改求职目标", "城市 上海；到岗时间 2027-03-01", true},
		{"类型无效", CardCreateTarget, `{"name":"后端开发","job_type":"fulltime"}`, "", "", false},
		{"修改没有字段", CardTarget, `{"prefs":{}}`, "", "", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			title, summary, ok := TargetCardText(tc.kind, json.RawMessage(tc.payload))
			if ok != tc.ok || title != tc.title || summary != tc.summary {
				t.Fatalf("= %q %q %v，期望 %q %q %v", title, summary, ok, tc.title, tc.summary, tc.ok)
			}
		})
	}
}
