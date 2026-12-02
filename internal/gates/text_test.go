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
	in.Text = strings.Repeat("😊", 90) + "主导 Go 接口，提升 80%。"
	for _, kind := range []apply.GateKind{apply.GateLength, apply.GateOverclaim, apply.GateNewNumber} {
		if !slices.ContainsFunc(g.Check(t.Context(), in), func(f apply.Finding) bool { return f.Gate == kind }) {
			t.Errorf("invalid greeting missing %s", kind)
		}
	}
}

func TestGreetingRubric(t *testing.T) {
	id := apply.GreetingIdentity{Cohort: "28届", DaysPerWeek: 5, InternMonths: 6, StartDate: "2027-03-01"}
	claims := []apply.SourceClaim{{Text: "检索工具已上线，处理30份文档。"}}
	duties := GreetingDuties("职位描述\n岗位职责：1. 核验引用；2. 优化检索；3. 维护缓存。任职要求：处理图像。")
	if !slices.Equal(duties, []string{"核验引用", "优化检索"}) {
		t.Fatal(duties)
	}
	for _, tc := range []struct {
		text string
		want int
	}{
		{"28届，检索工具已上线。", 8}, {"每周5天，处理30份文档。", 6},
		{"每周5天，可实习6个月。", 2}, {"2027年3月1日可到岗。", 2},
		{"缓存维护，处理图像。", -1}, {strings.Repeat("甲", 20) + "28届。", -1},
		{"Go、Redis、MySQL。", -3}, {"Golang、Go、Redis。", -1},
		{strings.Repeat("字", 75), -1}, {strings.Repeat("字", 76), -2},
		{"您好，检索工具已上线。方便的话想和您聊聊这个岗位。", 7},
		{"您好，检索工具已上线，可以发您简历吗？", 7},
		{"您好，我把简历发您看看，可以吗？", 1},
		{"您好，我开发过智能简历解析工具。", -1},
		{"您好，可以发您简历吗？检索工具已上线。", 5},
		{"您好，检索工具已上线，期待进一步沟通。", 3},
		{"方便发您简历吗？", -1},
	} {
		s := ScoreGreeting(tc.text, id, claims, duties)
		if s.Total != tc.want {
			t.Errorf("%s：%+v，需要 %d", tc.text, s, tc.want)
		}
	}
	for _, phrase := range greetingCliches {
		s := ScoreGreeting(phrase, id, nil, nil)
		if s.Total != -3 || !slices.Equal(s.SoftFlags, []string{phrase}) {
			t.Errorf("%s：%+v", phrase, s)
		}
	}
}

func TestGreetingIdentityNumbersAndLength(t *testing.T) {
	id := apply.GreetingIdentity{Cohort: "28届", Degree: "硕士", DaysPerWeek: 5, InternMonths: 6, StartDate: "2027-03-01"}
	for _, tc := range []struct {
		text string
		want apply.GateKind
	}{
		{"28届，每周到岗五天，可实习6个月。", ""}, {"3月1日可到岗。", ""},
		{"您好，28届硕士，每周可实习5天，共6个月。", ""},
		{"您好，我是28届硕士，5天/周，6个月。", ""}, {"您好，可实习共6个月。", ""},
		{"每周5天、6个月。", ""}, {"每周5天，共16个月。", apply.GateNewNumber},
		{"参与项目交付，共6个月。", apply.GateNewNumber}, {"每周5天，共5天。", apply.GateNewNumber},
		{"每周5天，开发共6个月。", apply.GateNewNumber}, {"每周5天，共6个月完成开发。", apply.GateNewNumber},
		{"每周5天，共6个月。连续维护6个月。", apply.GateNewNumber}, {"每周5天，共6个月，交付6份。", apply.GateNewNumber},
		{"每周6天。", apply.GateNewNumber}, {"维护耗时5天。", apply.GateNewNumber},
		{"2027年3月1日上线。", apply.GateNewContact}, {"3月2日可到岗。", apply.GateNewContact},
		{"27届。", apply.GateNewContact}, {strings.Repeat("😊", 90), ""}, {strings.Repeat("😊", 91), apply.GateLength},
	} {
		fs := New().Check(t.Context(), apply.GateInput{Kind: apply.TextGreeting, Text: tc.text, JD: "招27届", Identity: &id})
		if tc.want == "" && len(fs) != 0 || tc.want != "" && !slices.ContainsFunc(fs, func(f apply.Finding) bool { return f.Gate == tc.want }) {
			t.Errorf("%s：%+v", tc.text, fs)
		}
	}
}

func TestGreetingResultNumbers(t *testing.T) {
	for text, want := range map[string]bool{
		"交付一个检索系统": false, "迁移到Python 3.11": false, "2027年2月上线": false, "核验P95延迟": false, "维护第2版检索工具": false,
		"核验30份文档": true, "误报率从8%降到3%": true, "评估 0.72 → 0.89": true, "节省了三天": true,
	} {
		if GreetingHasResultNumber(text) != want {
			t.Errorf("成果数字判断有误：%s", text)
		}
	}
}

func TestGreetingAvailabilityIsNotAResult(t *testing.T) {
	id := apply.GreetingIdentity{DaysPerWeek: 5, InternMonths: 6}
	s := ScoreGreeting("您好，每周可实习5天，共6个月。可以发您简历吗？", id, []apply.SourceClaim{{Text: "曾维护系统6个月"}}, nil)
	if s.Hook != 3 || s.Result != 0 || s.GreetingRequest != 1 {
		t.Fatalf("到岗月份被计入成果或称呼请求得分错误：%+v", s)
	}
}

func TestGreetingFractionalAvailability(t *testing.T) {
	id := apply.GreetingIdentity{DaysPerWeek: 4.5, InternMonths: 3.5}
	text := "每周4.5天，可实习3.5个月。"
	if fs := New().Check(t.Context(), apply.GateInput{Kind: apply.TextGreeting, Text: text, Identity: &id}); len(fs) > 0 {
		t.Fatal(fs)
	}
}
