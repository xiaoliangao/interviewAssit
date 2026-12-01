package agent

import (
	"context"
	"database/sql"
	"encoding/json"
	"slices"
	"strings"
	"testing"

	"cv/internal/llm"
	"cv/internal/llm/faux"
	"cv/internal/llm/redact"
	"cv/internal/store"
)

func TestSuggestionFallback(t *testing.T) {
	for _, tc := range []struct {
		name  string
		state suggestionState
		first string
	}{
		{"资料为空", suggestionState{}, "帮我整理贴出的简历经历"},
		{"有方向无岗位", suggestionState{Claims: 1, HasTarget: true}, "帮我收集一批符合方向的岗位"},
		{"有面试", suggestionState{Claims: 1, HasTarget: true, Jobs: 1, Interviews: 1}, "未来一周有哪些面试安排"},
		{"无近期变化", suggestionState{Claims: 1, HasTarget: true, Jobs: 1}, "我有哪些已确认的经历要点"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got := tc.state.fallback()
			if len(got) < 3 || len(got) > 5 || got[0] != tc.first {
				t.Fatalf("兜底问题 = %q", got)
			}
		})
	}
}

func TestSuggestionsCache(t *testing.T) {
	const output = `{"questions":[{"text":"帮我梳理上海后端方向","capability":13},{"text":"查看本月模型用量","capability":8},{"text":"列出后台运行的任务","capability":9}]}`
	want := []string{"帮我梳理上海后端方向", "查看本月模型用量", "列出后台运行的任务"}
	memory := &memoryStub{ids: []int64{7}, lines: map[int64]string{7: "偏好上海后端岗位，邮箱 name@example.com"}}
	f := setupWithDeps(t, func(deps *Deps) {
		deps.Memory = memory
		deps.HasMainModel = func(context.Context) (bool, error) { return true, nil }
	}, faux.Step{Deltas: []string{output}}, faux.Step{Err: &llm.ProviderError{Kind: llm.ErrorService}})
	ctx := t.Context()
	fallback := (suggestionState{}).fallback()
	changes := 0
	unsubscribe := f.db.Subscribe(func(change store.Change) {
		if change.Table == suggestionsChanged {
			changes++
		}
	})
	t.Cleanup(unsubscribe)
	check := func(want []string, taskCount int) {
		t.Helper()
		got, err := f.a.Suggestions(ctx)
		if err != nil || !slices.Equal(got, want) {
			t.Fatalf("推荐 = %q，期望 %q，err=%v", got, want, err)
		}
		if countSuggestionTasks(t, f.db) != taskCount {
			t.Fatalf("期望总计 %d 项推荐任务", taskCount)
		}
	}
	check(fallback, 1)
	check(fallback, 1)
	f.run(t)
	check(want, 1)
	requests := f.provider.Requests()
	if changes != 1 || len(requests) != 1 || !strings.Contains(requests[0].AboutYou, "上海后端岗位") ||
		strings.Contains(requests[0].AboutYou, "name@example.com") || strings.Contains(requests[0].AboutYou, "⟦EMAIL") ||
		len(requests[0].Tools) != 0 || len(requests[0].Messages) != 1 {
		t.Fatalf("生成事件或模型输入不符：事件数 %d，模型请求数 %d", changes, len(requests))
	}
	raw := llm.ProviderResponse{Message: requests[0].Messages[0]}.Text()
	var envelope map[string]json.RawMessage
	if err := json.Unmarshal([]byte(raw), &envelope); err != nil || len(envelope) != 2 || envelope["capabilities"] == nil {
		t.Fatalf("推荐问题输入字段变化：%s，错误 = %v", raw, err)
	}
	state := map[string]json.RawMessage{}
	if err := json.Unmarshal(envelope["state"], &state); err != nil || len(state) != 6 {
		t.Fatalf("推荐问题状态字段变化：%s，错误 = %v", raw, err)
	}
	for _, key := range []string{"claims", "has_target", "interviews_next_7_days", "unanswered_over_7_days", "new_jobs_last_3_days", "jobs"} {
		if state[key] == nil {
			t.Fatalf("推荐问题缺少状态字段 %s", key)
		}
	}
	f.clock = f.clock.AddDate(0, 0, 1)
	check(want, 2)
	check(want, 2)
	f.run(t)
	check(want, 2) // 换天重新生成失败：指纹没变，旧推荐照用，当天不再试
	f.clock = f.clock.AddDate(0, 0, 1)
	check(want, 3) // 第二天再试一次
	memory.ids = []int64{8}
	check(fallback, 4) // 记忆变了：先按规则，后台重新生成
}

func TestSuggestionTargetCapabilities(t *testing.T) {
	f := setup(t)
	for _, hasTarget := range []bool{false, true} {
		capabilities := f.a.suggestionCapabilities(suggestionState{HasTarget: hasTarget})
		has := func(id int64) bool {
			return slices.ContainsFunc(capabilities, func(item suggestionCapability) bool { return item.ID == id })
		}
		if has(2) || has(10) != hasTarget || has(13) == hasTarget {
			t.Fatalf("有当前方向 = %t 时能力编号错误：%+v", hasTarget, capabilities)
		}
	}
}

func TestSuggestionsWithoutMainModel(t *testing.T) {
	f := setupWithDeps(t, func(deps *Deps) {
		deps.HasMainModel = func(context.Context) (bool, error) { return false, nil }
	})
	got, err := f.a.Suggestions(t.Context())
	if err != nil || !slices.Equal(got, (suggestionState{}).fallback()) || countSuggestionTasks(t, f.db) != 0 {
		t.Fatalf("未配置主模型时应只返回规则兜底：%q，err=%v", got, err)
	}
}

func TestFilterSuggestionQuestions(t *testing.T) {
	f := setup(t)
	ctx := t.Context()
	scope := redact.Scope{Kind: redact.ScopeTask, ID: 1}
	if err := f.db.Save(ctx, scope, redact.Entry{Token: "⟦ORG_1⟧", Category: "ORG", Plain: "示例公司"}); err != nil {
		t.Fatal(err)
	}
	session, err := f.a.deps.Caller.Session(ctx, scope)
	if err != nil {
		t.Fatal(err)
	}
	const valid = `
		{"text":"帮我查看⟦ORG_1⟧的岗位","capability":4},
		{"text":"列出后台运行的任务","capability":9},
		{"text":"查看本月模型用量","capability":8}`
	want := []string{"帮我查看示例公司的岗位", "列出后台运行的任务", "查看本月模型用量"}
	capabilities := []suggestionCapability{{ID: 4}, {ID: 6}, {ID: 8}, {ID: 9}}
	for _, tc := range []struct {
		name, questions string
	}{
		{"过滤身份信息", valid + `,{"text":"查看⟦NAME_1⟧的投递","capability":6},{"text":"联系name@example.com","capability":6}`},
		{"过滤未发出的能力编号", `{"text":"帮我收集岗位","capability":11},{"text":"帮我挑一个技术栈","capability":99},` + valid},
		{"同一能力保留首句", valid + `,{"text":"帮我查找更多岗位","capability":4}`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got := filterSuggestionQuestions(ctx, session, `{"questions":[`+tc.questions+`]}`, capabilities)
			if !slices.Equal(got, want) {
				t.Fatalf("过滤后的推荐 = %q，期望 %q", got, want)
			}
		})
	}
}

func countSuggestionTasks(t *testing.T, db *store.DB) int {
	t.Helper()
	var count int
	if err := db.ReadTx(t.Context(), func(tx *sql.Tx) error {
		return tx.QueryRowContext(t.Context(), "SELECT count(*) FROM tasks WHERE kind = ?", suggestionsKind).Scan(&count)
	}); err != nil {
		t.Fatal(err)
	}
	return count
}
