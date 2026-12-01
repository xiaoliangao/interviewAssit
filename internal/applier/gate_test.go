package applier

import (
	"testing"

	"cv/internal/apply"
	"cv/internal/browser/page"
)

func TestGateReasons(t *testing.T) {
	good := Field{Page: 1, Label: "姓名", Required: true, State: apply.FieldFilled, ReadBack: page.MatchEquivalent}
	unread := Field{Page: 2, Label: "手机", Required: true, State: apply.FieldFilled}
	for _, tc := range []struct {
		name                    string
		level                   apply.Level
		fields                  []Field
		check                   precheck
		prob                    *float64
		blocked, quota, allowed bool
	}{
		{"全通过", apply.LevelAutomat, []Field{good, {Label: "选填"}}, precheck{CanSubmit: new(true)}, new(0.93), false, true, true},
		{"级别 1", apply.LevelFill, []Field{good}, precheck{CanSubmit: new(true)}, new(0.99), false, true, false},
		{"必填未读回", apply.LevelAutomat, []Field{good, unread}, precheck{CanSubmit: new(true)}, new(0.99), false, true, false},
		{"有检查问题", apply.LevelAutomat, []Field{good}, precheck{CanSubmit: new(true), Problems: []string{"请核对姓名字段"}}, new(0.99), false, true, false},
		{"检查否决", apply.LevelAutomat, []Field{good}, precheck{CanSubmit: new(false)}, new(0.99), false, true, false},
		{"检查不可用", apply.LevelAutomat, []Field{good}, precheck{}, new(0.99), false, true, false},
		{"低把握", apply.LevelAutomat, []Field{good}, precheck{CanSubmit: new(true)}, new(0.92), false, true, false},
		{"Jev 无结果", apply.LevelAutomat, []Field{good}, precheck{CanSubmit: new(true)}, nil, false, true, false},
		{"有验证", apply.LevelAutomat, []Field{good}, precheck{CanSubmit: new(true)}, new(0.99), true, true, false},
		{"每日额度用尽", apply.LevelAutomat, []Field{good}, precheck{CanSubmit: new(true)}, new(0.99), false, false, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			reasons := gateReasons(tc.level, tc.fields, tc.check, tc.prob, 0.93, tc.blocked, tc.quota)
			if (len(reasons) == 0) != tc.allowed {
				t.Fatalf("闸门原因 %v", reasons)
			}
		})
	}
}
