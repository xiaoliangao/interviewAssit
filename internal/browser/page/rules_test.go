package page

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"

	"cv/internal/browser"
)

func TestSubmissionRules(t *testing.T) {
	tests := []struct {
		name   string
		button clickFeatures
		want   bool
	}{
		{"全半角和空白", clickFeatures{Text: " 提　交！"}, true},
		{"零宽字符", clickFeatures{Text: "投\u200b递"}, true},
		{"确认投递", clickFeatures{Text: "确认投递"}, true},
		{"立即申请", clickFeatures{Text: "立即申请"}, true},
		{"title", clickFeatures{Text: "详情", Title: "申请职位"}, true},
		{"aria-label", clickFeatures{Aria: "发送"}, true},
		{"确认提交", clickFeatures{Text: "确认提交"}, true},
		{"完成申请", clickFeatures{Text: "完成申请"}, true},
		{"全角英文", clickFeatures{Text: "Ｓｕｂｍｉｔ"}, true},
		{"英文 Apply", clickFeatures{Text: "Apply Now"}, true},
		{"英文 Send", clickFeatures{Text: "Send"}, true},
		{"英文 Confirm", clickFeatures{Text: "Confirm"}, true},
		{"英文 Finish", clickFeatures{Text: "Finish"}, true},
		{"英文连写", clickFeatures{Text: "submitApplication"}, true},
		{"输入型提交", clickFeatures{Type: "submit", Value: "Send Application"}, true},
		{"按钮链接", clickFeatures{Role: "button", Text: "投递简历"}, true},
		{"提交类型含糊", clickFeatures{Type: "submit", Text: "处理"}, true},
		{"图标在表单末尾", clickFeatures{Form: true, IconOnly: true, LastButton: true}, true},
		{"最终步骤主按钮", clickFeatures{FinalStep: true, SolePrimary: true}, true},
		{"最终步骤仍出现下一步", clickFeatures{FinalStep: true, SolePrimary: true, HasNext: true}, true},
		{"安全字样仍服从最终步骤", clickFeatures{Text: "下一步", FinalStep: true, SolePrimary: true}, true},
		{"安全标签与提交标题冲突", clickFeatures{Type: "submit", Text: "下一步", Title: "确认投递"}, true},
		{"截断标签", clickFeatures{Text: "下一步", Overlong: true}, true},
		{"下一步", clickFeatures{Type: "submit", Text: "下一步 →"}, false},
		{"保存", clickFeatures{Type: "submit", Text: "保存"}, false},
		{"保存草稿", clickFeatures{Type: "submit", Text: " Save　Draft "}, false},
		{"普通链接", clickFeatures{Role: "link", Text: "浏览岗位"}, false},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			if got := isSubmission(tc.button); got != tc.want {
				t.Errorf("isSubmission=%t want %t", got, tc.want)
			}
		})
	}
}

func TestReadBackMatch(t *testing.T) {
	tests := []struct {
		name, key, wantValue string
		reading              fieldReading
		want                 Match
	}{
		{"exact", "profile.phone", "138 0000 0000", fieldReading{Value: "138 0000 0000"}, MatchExact},
		{"phone separators", "profile.phone", "138 0000 0000", fieldReading{Value: "（１３８）００００‐００００"}, MatchEquivalent},
		{"letters and punctuation", "profile.name", "ＡＢ Ｃ", fieldReading{Value: "ABC"}, MatchEquivalent},
		{"unrelated number", "profile.code", "138-0000-0000", fieldReading{Value: "13800000000"}, MatchDifferent},
		{"date", "edu[0].end", "２０２６年１１月３０日", fieldReading{Method: "date", Value: "2026-11-30"}, MatchEquivalent},
		{"invalid date", "edu[0].end", "2025/02/29", fieldReading{Method: "date", Value: "2025-03-01"}, MatchDifferent},
		{"month", "edu[0].end", "2026年11月", fieldReading{Method: "month", Value: "2026-11"}, MatchEquivalent},
		{"select label", "edu[0].degree", "本科", fieldReading{Method: "select", Value: "ba", Label: "本科"}, MatchExact},
		{"empty", "profile.email", "name@example.com", fieldReading{Value: "　 "}, MatchEmpty},
		{"checkbox", "profile.available", "是", fieldReading{Method: "checkbox", Value: "true"}, MatchEquivalent},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			if got := compare(tc.key, tc.wantValue, tc.reading); got != tc.want {
				t.Errorf("compare=%s want %s", got, tc.want)
			}
		})
	}
}

type invalidSnapshotPage struct {
	browser.Page
}

func (invalidSnapshotPage) Frames(context.Context) ([]browser.Frame, error) { return nil, nil }
func (invalidSnapshotPage) Eval(context.Context, browser.FrameRef, string, any) (json.RawMessage, error) {
	return json.RawMessage(`{"nodes":[],"step":null,"value":"name@example.com"}`), nil
}

func TestInvalidScriptResult(t *testing.T) {
	_, err := New(Deps{}).Snapshot(t.Context(), invalidSnapshotPage{})
	if !errors.Is(err, browser.ErrScriptResult) || strings.Contains(err.Error(), "name@example.com") {
		t.Fatal("脚本结果未以脱敏后的 ErrScriptResult 拒绝")
	}
}
