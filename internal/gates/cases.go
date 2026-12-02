package gates

import (
	"context"
	"embed"
	"encoding/json"
	"fmt"
	"slices"
	"strings"

	"cv/internal/apply"
)

//go:embed testdata/*.json
var fixtures embed.FS

type CaseResult struct {
	Name  string `json:"name"`
	Error string `json:"error,omitempty"`
}
type gateCase struct {
	Name  string          `json:"name"`
	Input apply.GateInput `json:"input"`
	HTML  string          `json:"html"`
	Want  string          `json:"want"`
	Gate  apply.GateKind  `json:"gate"`
}

func RunCases(ctx context.Context) ([]CaseResult, error) {
	gate := New()
	var results []CaseResult
	files := []string{"overclaim", "new_number", "metric_object", "new_tech", "new_contact", "echo", "hidden_text", "length", "release"}
	for _, file := range files {
		body, err := fixtures.ReadFile("testdata/" + file + ".json")
		if err != nil {
			return nil, err
		}
		var groups struct{ Mark, Allow []gateCase }
		if err := json.Unmarshal(body, &groups); err != nil {
			return nil, err
		}
		for _, group := range []struct {
			name  string
			mark  bool
			cases []gateCase
		}{{"mark", true, groups.Mark}, {"allow", false, groups.Allow}} {
			if len(group.cases) < 8 {
				return nil, fmt.Errorf("%s/%s 用例不足", file, group.name)
			}
			for _, tc := range group.cases {
				r := CaseResult{Name: file + "/" + group.name + "/" + tc.Name}
				if err := checkCase(ctx, gate, apply.GateKind(file), tc, group.mark); err != nil {
					r.Error = err.Error()
				}
				results = append(results, r)
			}
		}
	}
	pdf, err := pdfCases()
	return append(results, pdf...), err
}

func checkCase(ctx context.Context, gate *Text, kind apply.GateKind, tc gateCase, mark bool) error {
	input := tc.Input
	if input.Kind == "" {
		input.Kind = apply.TextResumeLine
	}
	var findings []apply.Finding
	raw := input.Text
	if kind == apply.GateHiddenText {
		raw = tc.HTML
		findings = gate.HiddenText(raw)
	} else {
		findings = gate.Check(ctx, input)
	}
	runes := []rune(raw)
	for _, f := range findings {
		if f.Start < 0 || f.End <= f.Start || f.End > len(runes) ||
			string(runes[f.Start:f.End]) != f.Token || f.Hard != (f.Gate == apply.GateLength) ||
			strings.TrimSpace(f.Detail) == "" {
			return fmt.Errorf("标记位置或说明无效：%+v（原文 %q）", f, raw)
		}
	}
	if tc.Gate != "" {
		kind = tc.Gate
	}
	matched := slices.ContainsFunc(findings, func(f apply.Finding) bool {
		return f.Gate == kind && (tc.Want == "" || f.Token == tc.Want)
	})
	if matched != mark {
		return fmt.Errorf("闸门 %q 对 %q 的预期标记为 %t，实际结果 %+v", kind, tc.Want, mark, findings)
	}
	return nil
}
