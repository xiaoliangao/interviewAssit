package agent

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"testing"

	"cv/internal/agent/agentapi"
	"cv/internal/llm"
	"cv/internal/llm/faux"
	"cv/internal/memory/ability"
	"cv/internal/profile"
	"cv/internal/profile/recommend"
)

func TestAbilityGetScopeAndPagination(t *testing.T) {
	f := setup(t)
	ctx := t.Context()
	svc, err := ability.New(ability.Deps{DB: f.db})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(svc.Close)
	f.a.deps.Ability = svc
	get := func(args string) (abilityToolResult, error) {
		response, err := f.a.RunTool(ctx, agentapi.AbilityGet, ToolRequest{Args: json.RawMessage(args)})
		var result abilityToolResult
		if err == nil {
			err = json.Unmarshal(response.Data, &result)
		}
		return result, err
	}
	if got, err := get(`{}`); err != nil || got.State != "no_target" || got.TargetID != 0 || got.Items == nil || len(got.Items) != 0 || got.HasMore {
		t.Fatalf("无方向的结果 = %+v，错误 = %v", got, err)
	}
	profiles := profile.New(profile.Deps{DB: f.db})
	target, err := profiles.CreateTarget(ctx, "后端开发", profile.Intern)
	if err != nil {
		t.Fatal(err)
	}
	other, err := profiles.CreateTarget(ctx, "测试开发", profile.Intern)
	if err != nil {
		t.Fatal(err)
	}
	items := make([]ability.DraftItem, 21)
	criteria := ability.Catalog()[0].Criteria
	for i := range items {
		items[i] = ability.DraftItem{Name: fmt.Sprintf("练习主题 %d", i+1), Criteria: criteria}
	}
	saved, err := svc.SaveDraft(ctx, ability.SaveDraftRequest{TargetID: target.ID, Items: items})
	if err != nil {
		t.Fatal(err)
	}
	draft, err := svc.GetDraft(ctx, target.ID)
	if err != nil {
		t.Fatal(err)
	}
	keys := make([]string, 0, len(draft.Items))
	for _, item := range draft.Items {
		keys = append(keys, item.Key)
	}
	confirmed, err := svc.ConfirmDraft(ctx, ability.ConfirmDraftRequest{TargetID: target.ID, Revision: saved.Revision, ItemKeys: keys})
	if err != nil || len(confirmed.SkillIDs) != len(items) {
		t.Fatalf("确认结果 = %+v，错误 = %v", confirmed, err)
	}
	id := confirmed.SkillIDs[0]
	for _, tc := range []struct {
		name, args, errText string
		count               int
		hasMore             bool
		firstID             int64
	}{
		{"缺省方向和分页", `{}`, "", 12, true, id},
		{"一项一页", `{"limit":1}`, "", 1, true, id},
		{"按分组翻页", `{"group":"missing","limit":20,"offset":1}`, "", 20, false, confirmed.SkillIDs[1]},
		{"偏移超过总数", `{"offset":9223372036854775807}`, "", 0, false, 0},
		{"单项", fmt.Sprintf(`{"skill_id":%d}`, id), "", 1, false, id},
		{"过小", `{"limit":0}`, "工具参数不符合要求", 0, false, 0},
		{"过大", `{"limit":21}`, "工具参数不符合要求", 0, false, 0},
		{"负偏移", `{"offset":-1}`, "工具参数不符合要求", 0, false, 0},
		{"未知分组", `{"group":"other"}`, "工具参数不符合要求", 0, false, 0},
		{"单项加分组", fmt.Sprintf(`{"skill_id":%d,"group":"missing"}`, id), "不能同时", 0, false, 0},
		{"单项加页长", fmt.Sprintf(`{"skill_id":%d,"limit":12}`, id), "不能同时", 0, false, 0},
		{"单项加偏移", fmt.Sprintf(`{"skill_id":%d,"offset":0}`, id), "不能同时", 0, false, 0},
		{"跨方向", fmt.Sprintf(`{"target_id":%d,"skill_id":%d}`, other.ID, id), "所选求职方向中没有该能力项", 0, false, 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got, err := get(tc.args)
			if tc.errText != "" {
				if err == nil || !strings.Contains(err.Error(), tc.errText) {
					t.Fatalf("错误 = %v，期望 %q", err, tc.errText)
				}
				return
			}
			if err != nil || got.State != "ready" || got.TargetID != target.ID || len(got.Items) != tc.count || got.HasMore != tc.hasMore {
				t.Fatalf("结果 = %+v，错误 = %v", got, err)
			}
			if tc.firstID != 0 && (got.Items[0].SkillID != tc.firstID || got.Items[0].Group != "missing" || got.Items[0].Grade != nil) {
				t.Fatalf("首项 = %+v", got.Items[0])
			}
		})
	}
}

type abilityToolFixture struct{ detail ability.DetailResult }

func (fixture abilityToolFixture) List(context.Context, int64) (ability.ListResult, error) {
	return ability.ListResult{TargetID: 1, State: "ready", Groups: []ability.Group{{Key: "strength", Items: []ability.Item{fixture.detail.Item}}}}, nil
}

func (fixture abilityToolFixture) Detail(context.Context, int64, int64) (ability.DetailResult, error) {
	return fixture.detail, nil
}

func TestAbilityGetRedactsModelAndLocalOutput(t *testing.T) {
	const name, phone, email = "金丝雀甲", "199 0000 0001", "canary@example.invalid"
	const answer, path, file = "这段原始回答不应外发", "private/repository/source.go", "笔记.txt"
	const windowsPath, unixPath = `D:\private-repo`, `/private-repo`
	grade := "B"
	f := setup(t, faux.Step{Parts: []llm.Part{call("ability", agentapi.AbilityGet, `{"skill_id":7}`)}},
		faux.Step{Deltas: []string{"可以继续练习。"}})
	ctx := t.Context()
	registry := f.db.Registry(f.a.deps.Caller.(fakeCaller).sealer)
	for key, value := range map[string]string{"name": name, "phone": phone, "email": email} {
		if err := registry.Put(ctx, key, value, "test"); err != nil {
			t.Fatal(err)
		}
	}
	f.a.deps.Registry = registry
	f.a.deps.Ability = abilityToolFixture{detail: ability.DetailResult{
		Item:             ability.Item{SkillID: 7, Name: "并发", Grade: &grade, AssessmentState: "graded"},
		CurrentCriterion: "验证并发行为 " + name + " " + path + " " + windowsPath,
		NextCriterion:    "解释错误恢复 " + phone + " " + file + " " + unixPath,
		CurrentRefs: []ability.ReferenceView{
			{EvidenceRef: ability.EvidenceRef{Kind: "mock", ID: 11, Offset: 100, Length: 30, SourceHash: "local-hash"}, CanOpen: true, Label: answer},
			{EvidenceRef: ability.EvidenceRef{Kind: "mock", ID: 99}, CanOpen: false},
		},
		Suggestions: []ability.Suggestion{{Kind: "practice", Title: "练题 " + email, Questions: []ability.PracticeSetQuestion{{Text: answer}}}},
	}}
	check := func(raw string) {
		t.Helper()
		for _, secret := range []string{name, phone, email, answer, path, file, "private-repo", "local-hash", `"id":99`, `"questions"`, `"offset"`} {
			if strings.Contains(raw, secret) {
				t.Fatalf("能力工具输出包含应省略的内容 %q：%s", secret, raw)
			}
		}
		for _, value := range []string{`"current_criterion":"验证并发行为 `, `"kind":"mock","id":11`, `"title":"练题 `} {
			if !strings.Contains(raw, value) {
				t.Fatalf("能力工具输出缺少 %q：%s", value, raw)
			}
		}
	}
	local, err := f.a.RunTool(ctx, agentapi.AbilityGet, ToolRequest{Args: json.RawMessage(`{"skill_id":7}`)})
	if err != nil {
		t.Fatal(err)
	}
	check(local.Text)
	check(string(local.Data))
	conversation := f.conversation(t)
	f.send(t, conversation.ID, "ability", SendMessage, "我的并发能力如何？")
	f.run(t)
	requests := f.provider.Requests()
	if len(requests) != 2 {
		t.Fatalf("模型请求数 = %d", len(requests))
	}
	result := results(requests[1])
	if len(result) != 1 || result[0].IsError {
		t.Fatalf("模型收到的工具结果 = %+v", result)
	}
	check(result[0].Text)
}

func TestTargetsRecommendOutput(t *testing.T) {
	f := setup(t)
	ctx := t.Context()
	svc, err := recommend.New(recommend.Deps{DB: f.db})
	if err != nil {
		t.Fatal(err)
	}
	f.a.deps.Recommendations = svc
	read := func() (string, []map[string]json.RawMessage) {
		t.Helper()
		response, err := f.a.RunTool(ctx, agentapi.TargetsRecommend, ToolRequest{})
		if err != nil {
			t.Fatal(err)
		}
		var root map[string]json.RawMessage
		if err := json.Unmarshal(response.Data, &root); err != nil || len(root) != 2 {
			t.Fatalf("推荐结果 = %s，错误 = %v", response.Data, err)
		}
		var state string
		var items []map[string]json.RawMessage
		if json.Unmarshal(root["state"], &state) != nil || json.Unmarshal(root["items"], &items) != nil || items == nil {
			t.Fatalf("推荐结果 = %s", response.Data)
		}
		return state, items
	}
	if state, items := read(); state != "no_target" || len(items) != 0 {
		t.Fatalf("无方向的推荐状态 = %q，条目 = %v", state, items)
	}
	profiles := profile.New(profile.Deps{DB: f.db})
	if _, err := profiles.CreateTarget(ctx, "后端开发", profile.Intern); err != nil {
		t.Fatal(err)
	}
	state, items := read()
	if state != "ready" || len(items) == 0 || len(items) > 3 {
		t.Fatalf("推荐状态 = %q，条目数 = %d", state, len(items))
	}
	for _, item := range items {
		if len(item) != 4 || item["name"] == nil || string(item["job_type"]) != `"intern"` || item["shared_skills"] == nil || item["reasons"] == nil {
			t.Fatalf("推荐字段 = %v", item)
		}
	}
}
