package recommend

import (
	"context"
	"os/exec"
	"slices"
	"strings"
	"testing"

	"cv/internal/core/llmcall"
	"cv/internal/tasks"
)

func TestFakeTargetCandidatesReply(t *testing.T) {
	python, err := exec.LookPath("python3")
	if err != nil {
		t.Skip("假模型测试需要 python3")
	}
	caller := fakeCaller(func(ctx context.Context, req llmcall.Request) (llmcall.Result, error) {
		cmd := exec.CommandContext(ctx, python, "-I", "-c", `
import runpy, sys
handle = runpy.run_path(sys.argv[1])["handle"]
print(handle(sys.argv[2], [{"role":"user", "content":sys.stdin.read()}], [])["text"])
`, "../../../scripts/fake_model/ability.py", req.Call.SystemPrompt)
		cmd.Stdin = strings.NewReader(req.Call.Messages[0].Parts[0].Text)
		data, err := cmd.Output()
		return llmcall.Result{JSON: data}, err
	})
	s := Service{deps: Deps{Caller: caller}}
	batch := modelBatch{
		groups: []modelGroup{
			{ID: "G4", Titles: []modelTitleLabel{{Ref: "T9", Title: "数据服务"}}},
			{ID: "G8", Presets: []modelPreset{{Ref: "P6", Key: "data-engineering"}}},
			{ID: "G9", Neighbors: []string{"data-engineering"}},
		},
		choices: map[string]map[string]scopedChoice{
			"G4": {"T9": {representativeID: 12, labelChoice: labelChoice{Name: "数据服务"}}},
			"G8": {"P6": {representativeID: 18, labelChoice: labelChoice{Key: "data-engineering"}}},
		},
	}
	selected, ok := s.chooseLabels(t.Context(), tasks.Task{}, batch)
	if want := []labelSelection{{GroupID: "G4", NameRef: "T9"}, {GroupID: "G8", NameRef: "P6"}}; !ok || !slices.Equal(selected, want) {
		t.Fatalf("未通过当批标签校验：%+v，通过 %v", selected, ok)
	}
}
