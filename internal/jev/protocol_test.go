package jev

import (
	"encoding/json"
	"testing"
)

func TestProbabilityDecision(t *testing.T) {
	questions := map[string]Question{
		"step":   {Type: "choice", Criteria: map[string]string{"c1": "甲", "c2": "乙"}},
		"submit": {Type: "noul"},
	}
	for _, tc := range []struct {
		name, step, submit string
		want               string
		wantOK             bool
		invalid            bool
	}{
		{"按概率而非 choice", `{"type":"choice","choice":"c1","confidence":1,"probabilities":{"c1":0.2,"c2":0.8}}`, "0.93", "c2", true, false},
		{"等于阈值", `{"type":"choice","choice":"c2","probabilities":{"c1":0.67,"c2":0.33}}`, "0.93", "c1", true, false},
		{"低把握", `{"type":"choice","choice":"c2","probabilities":{"c1":0.48,"c2":0.52}}`, "0.5", "c2", false, false},
		{"多出选项", `{"type":"choice","choice":"c1","probabilities":{"c1":0.6,"c2":0.2,"c3":0.2}}`, "0.93", "", false, true},
		{"超范围", `{"type":"choice","choice":"c1","probabilities":{"c1":1.1,"c2":0.1}}`, "0.93", "", false, true},
		{"无效 noul", `{"type":"choice","choice":"c1","probabilities":{"c1":0.7,"c2":0.3}}`, "null", "", false, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			data := json.RawMessage(`{"model":"` + DefaultModel + `","answers":{"step":` + tc.step + `,"submit":{"type":"noul","noul":` + tc.submit + `}},"usage":{"input_tokens":100,"output_tokens":10}}`)
			out, err := parseAnswers(data, DefaultModel, questions)
			if tc.invalid != (err != nil) {
				t.Fatalf("响应验证结果错误：%v", err)
			}
			if err == nil {
				got, _, ok := out.Answers["step"].Pick(0.67)
				if got != tc.want || ok != tc.wantOK {
					t.Fatalf("得到 %q、%t", got, ok)
				}
			}
		})
	}
}
