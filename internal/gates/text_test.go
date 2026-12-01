package gates

import (
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"cv/internal/apply"
)

type gateCase struct {
	Name  string          `json:"name"`
	Input apply.GateInput `json:"input"`
	HTML  string          `json:"html"`
	Want  string          `json:"want"`
	Gate  apply.GateKind  `json:"gate"`
}

func TestGateCases(t *testing.T) {
	files := []string{"overclaim", "new_number", "metric_object", "new_tech", "new_contact", "echo", "hidden_text", "length", "release"}
	gate := New()
	for _, file := range files {
		t.Run(file, func(t *testing.T) {
			body, err := os.ReadFile(filepath.Join("testdata", file+".json"))
			if err != nil {
				t.Fatal(err)
			}
			var groups struct {
				Mark  []gateCase `json:"mark"`
				Allow []gateCase `json:"allow"`
			}
			if err := json.Unmarshal(body, &groups); err != nil {
				t.Fatal(err)
			}
			for _, group := range []struct {
				name string
				mark bool
				rows []gateCase
			}{{"mark", true, groups.Mark}, {"allow", false, groups.Allow}} {
				if len(group.rows) < 8 {
					t.Fatalf("%s: got %d cases, want at least 8", group.name, len(group.rows))
				}
				for _, tc := range group.rows {
					t.Run(group.name+"/"+tc.Name, func(t *testing.T) {
						checkCase(t, gate, apply.GateKind(file), tc, group.mark)
					})
				}
			}
		})
	}
}

func checkCase(t *testing.T, gate *Text, kind apply.GateKind, tc gateCase, mark bool) {
	t.Helper()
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
		findings = gate.Check(t.Context(), input)
	}
	runes := []rune(raw)
	for _, f := range findings {
		if f.Start < 0 || f.End <= f.Start || f.End > len(runes) ||
			string(runes[f.Start:f.End]) != f.Token || f.Hard != (f.Gate == apply.GateLength) ||
			strings.TrimSpace(f.Detail) == "" {
			t.Fatalf("invalid finding %+v for %q", f, raw)
		}
	}
	if tc.Gate != "" {
		kind = tc.Gate
	}
	matched := slices.ContainsFunc(findings, func(f apply.Finding) bool {
		return f.Gate == kind && (tc.Want == "" || f.Token == tc.Want)
	})
	if matched != mark {
		t.Errorf("want gate %q token %q marked=%t, got %+v", kind, tc.Want, mark, findings)
	}
}

func TestOverclaimWordsIsSharedAndReadOnly(t *testing.T) {
	g := New()
	words := g.OverclaimWords()
	for _, word := range []string{"主导", "负责", "牵头", "独立", "精通", "从零搭建", "架构设计"} {
		if !slices.Contains(words, word) {
			t.Errorf("overclaim words missing %q", word)
		}
	}
	words[0] = "被修改的副本"
	if slices.Contains(g.OverclaimWords(), words[0]) {
		t.Fatal("client modified gate vocabulary")
	}
}

func TestGreetingGate(t *testing.T) {
	in := apply.GateInput{
		Kind: apply.TextGreeting, Text: "您好，我协助维护 Go 接口，期待交流后端岗位。",
		Claims: []apply.SourceClaim{{Code: "E05", Text: "协助维护 Go 接口", Involvement: "member"}},
	}
	g := New()
	if got := g.Check(t.Context(), in); len(got) != 0 {
		t.Fatalf("supported greeting: %+v", got)
	}
	in.Text = strings.Repeat("😊", 60) + "主导 Go 接口，提升 80%。"
	for _, kind := range []apply.GateKind{apply.GateLength, apply.GateOverclaim, apply.GateNewNumber} {
		if !slices.ContainsFunc(g.Check(t.Context(), in), func(f apply.Finding) bool { return f.Gate == kind }) {
			t.Errorf("invalid greeting missing %s", kind)
		}
	}
}
