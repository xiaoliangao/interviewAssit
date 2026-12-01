package ability

import (
	"encoding/json"
	"os/exec"
	"slices"
	"strings"
	"testing"
)

func fakeAbilityReply(t *testing.T, prompt string, payload any) []byte {
	t.Helper()
	python, err := exec.LookPath("python3")
	if err != nil {
		t.Skip("假模型测试需要 python3")
	}
	data, err := json.Marshal(payload)
	if err != nil {
		t.Fatal(err)
	}
	cmd := exec.CommandContext(t.Context(), python, "-I", "-c", `
import runpy, sys
handle = runpy.run_path(sys.argv[1])["handle"]
print(handle(sys.argv[2], [{"role":"user", "content":sys.stdin.read()}], [])["text"])
`, "../../../scripts/fake_model/ability.py", prompt)
	cmd.Stdin = strings.NewReader(string(data))
	reply, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("生成假模型回复失败：%v\n%s", err, reply)
	}
	return reply
}

func TestFakeAbilityDraftReply(t *testing.T) {
	sources := []draftSource{
		{Ref: "J7", Terms: []string{"SQL", "HTTP"}},
		{Ref: "Q23", Summary: "怎样核对 SQL 连接结果？", QuestionID: 23},
		{Ref: "P4", Terms: []string{"Go", "Golang"}},
	}
	reply := fakeAbilityReply(t, draftPrompt, modelDraftInput{Sources: sources, Documents: []string{"sql-guide"}})
	items, err := validateModelDraft(string(reply), sources, CatalogMatcher(), nil, nil, "")
	if err != nil || len(items) != 3 {
		t.Fatalf("草稿未通过 Go 校验：%v，%s", err, reply)
	}
	i := draftIndex(items, "sql")
	if i < 0 || !slices.Equal(items[i].Refs, []string{"J7", "Q23"}) ||
		!slices.Equal(items[i].PracticeQuestionIDs, []int64{23}) || len(items[i].Criteria) != 5 {
		t.Fatalf("未保留本批 SQL 来源、练习题和五档标准：%s", reply)
	}
}

func TestFakeAbilityAssessmentReply(t *testing.T) {
	for _, test := range []struct {
		name, kind, text, grade string
	}{
		{"正确模拟回答", evidenceCorrect, "我用 Go 的 context 取消任务，利用有缓冲的通道限制并发，收集第一个错误，并用测试确认取消后全部工作协程退出。", "B"},
		{"经历声明", evidenceClaim, "我用 SQL 编写连接、聚合和子查询，并校验查询结果。", "C"},
		{"无有效证据", "", "", ""},
	} {
		t.Run(test.name, func(t *testing.T) {
			input := assessmentInput{Evidence: []assessmentFragment{}}
			if test.kind != "" {
				input.Evidence = append(input.Evidence, assessmentFragment{
					ID: "V9", Kind: test.kind, Evidence: test.text, raw: test.text,
					source: evidenceCandidate{ref: EvidenceRef{Kind: test.kind, ID: 31}, text: test.text},
				})
			}
			reply := fakeAbilityReply(t, assessmentPrompt, input)
			checks, grade, err := validateAssessment(reply, input)
			if err != nil || len(checks) != 5 || grade != test.grade {
				t.Fatalf("评估未通过 Go 校验：档位 %q，预期 %q，%v，%s", grade, test.grade, err, reply)
			}
			if grade == "" {
				return
			}
			i := strings.Index("ABCDE", grade)
			if len(checks[i].Refs) != 1 || checks[i].Refs[0].ID != 31 ||
				checks[i-1].State != "partial" || len(checks[i-1].Refs) != 1 {
				t.Fatalf("未保留当轮有效摘录或下一档缺项：%s", reply)
			}
		})
	}
}
