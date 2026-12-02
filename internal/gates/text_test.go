package gates

import (
	"slices"
	"strings"
	"testing"

	"cv/internal/apply"
)

func TestGateCases(t *testing.T) {
	cases, err := RunCases(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	for _, tc := range cases {
		if tc.Error != "" {
			t.Errorf("%s：%s", tc.Name, tc.Error)
		}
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
