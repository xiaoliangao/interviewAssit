package interview

import (
	"testing"
)

func TestVerifyAnswerVerdict(t *testing.T) {
	for _, test := range []struct {
		name, answer, verdict, quote string
		weak                         bool
		want, wantQuote              string
	}{
		{"正确且精确引用", "完成消费后提交偏移量。", "correct", "提交偏移量", false, "correct", "提交偏移量"},
		{"未回答", " ", "correct", " ", false, "unassessed", ""},
		{"引用不在该题", "完成消费后提交偏移量。", "correct", "外部引用", false, "unassessed", ""},
		{"与答弱冲突", "完成消费后提交偏移量。", "correct", "提交偏移量", true, "unassessed", ""},
		{"答弱可用于缺项", "只说了提交偏移量。", "partial", "提交偏移量", true, "partial", "提交偏移量"},
	} {
		t.Run(test.name, func(t *testing.T) {
			got, quote := verifyAnswerVerdict(test.answer, test.weak, test.verdict, test.quote)
			if got != test.want || quote != test.wantQuote {
				t.Fatalf("逐题结果 = %q、%q", got, quote)
			}
		})
	}
	review, err := decodeReview(`{"questions":[{"index":0,"turn":1,"question":"怎样检查重试？","answer":"有一段回答"}]}`)
	if err != nil || len(review.Questions) != 1 || review.Questions[0].AnswerVerdict != "" || review.Questions[0].AnswerQuote != "" {
		t.Fatalf("旧复盘未兼容：%+v，%v", review, err)
	}
}
