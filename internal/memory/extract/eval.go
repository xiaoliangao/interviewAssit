package extract

import (
	"context"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"maps"

	"cv/internal/core/llmcall"
)

const evalThreshold = 0.90

//go:embed testdata/update-eval.json
var evalData []byte

type EvalCase struct {
	ID string `json:"id"`
	Comparison
	Want []Decision `json:"want"`
}

type Report struct {
	Total            int        `json:"total"`
	Correct          int        `json:"correct"`
	Accuracy         float64    `json:"accuracy"`
	ProtectedUpdates int        `json:"protected_updates"`
	Passed           bool       `json:"passed"`
	Misses           []EvalMiss `json:"misses"`
}

type EvalMiss struct {
	ID     string     `json:"id"`
	Want   []Decision `json:"want"`
	Got    []Decision `json:"got"`
	Reason string     `json:"reason,omitempty"`
}

func EvalCases() ([]EvalCase, error) {
	var cases []EvalCase
	err := json.Unmarshal(evalData, &cases)
	return cases, err
}

// Eval 对每组独立调用比对提示词，整组动作和事实编号一致才算正确。
func Eval(ctx context.Context, caller llmcall.Caller, cases []EvalCase) (Report, error) {
	report := Report{Misses: []EvalMiss{}}
	if caller == nil || len(cases) == 0 {
		return report, errors.New("记忆比对评测需要模型调用和评测用例")
	}
	for _, item := range cases {
		groups := []Comparison{item.Comparison}
		want, err := indexDecisions(groups, item.Want)
		if err != nil {
			return report, fmt.Errorf("评测组 %s 的标准答案无效：%w", item.ID, err)
		}
		for _, d := range item.Want {
			protected, err := checkDecision(item.Comparison, d)
			if err != nil || protected {
				return report, fmt.Errorf("评测组 %s 的标准答案含无效操作", item.ID)
			}
		}
		decisions, err := compare(ctx, caller, modelCall{}, groups)
		if err != nil {
			return report, fmt.Errorf("评测组 %s：%w", item.ID, err)
		}
		got, problem := indexDecisions(groups, decisions)
		for _, d := range decisions {
			protected, err := checkDecision(item.Comparison, d)
			if protected {
				report.ProtectedUpdates++
				err = errors.New("试图直接更新用户提供的记忆")
			}
			if problem == nil {
				problem = err
			}
		}
		report.Total++
		if problem == nil && maps.Equal(want, got) {
			report.Correct++
		} else {
			miss := EvalMiss{ID: item.ID, Want: item.Want, Got: decisions}
			if problem != nil {
				miss.Reason = problem.Error()
			}
			report.Misses = append(report.Misses, miss)
		}
		report.Accuracy = float64(report.Correct) / float64(report.Total)
	}
	report.Passed = report.Accuracy >= evalThreshold && report.ProtectedUpdates == 0
	return report, nil
}
