package agent

import (
	"context"
	"encoding/json"
	"strings"
	"testing"

	"cv/internal/agent/agentapi"
	"cv/internal/core/proposals"
	"cv/internal/llm"
	"cv/internal/llm/faux"
	"cv/internal/profile"
)

func TestCreateTargetProposalWithoutTarget(t *testing.T) {
	const payload = `{"job_type":"intern","name":"上海后端实习","prefs":{"cities":["上海"]}}`
	f := setupWithDeps(t, func(deps *Deps) {
		deps.CurrentTarget = func(context.Context) (int64, error) { return 0, nil }
	}, faux.Step{Parts: []llm.Part{call("guide", agentapi.GuideRead, `{"name":"proposals"}`)}},
		faux.Step{Parts: []llm.Part{call("create", agentapi.ProposeChange,
			`{"title":"新建求职方向","kind":"create.target","items":[{"summary":"上海后端实习","payload":`+payload+`}]}`)}})
	c := f.conversation(t)
	f.send(t, c.ID, "target", SendMessage, "我想找上海的后端实习")
	f.run(t)
	requests := f.provider.Requests()
	if len(requests) != 2 || !strings.Contains(requests[0].SystemPrompt, "create.target") ||
		f.show(t, c.ID).Conversation.Status != statusWaiting || len(f.cards.drafts) != 1 {
		t.Fatalf("提卡请求次数 = %d，草案 = %+v", len(requests), f.cards.drafts)
	}
	guide := results(requests[1])
	if len(guide) != 1 || guide[0].IsError || !strings.Contains(guide[0].Text, "create.target") {
		t.Fatalf("做法说明没有新建求职方向：%+v", guide)
	}
	draft := f.cards.drafts[0]
	if draft.Source != proposals.FromConversation || draft.SourceID != c.ID || draft.Kind != profile.CardCreateTarget || len(draft.Items) != 1 {
		t.Fatalf("草案错误：%+v", draft)
	}
	item := draft.Items[0]
	if string(item.Payload) != payload || item.Target != "" || item.TargetUpdatedAt != 0 {
		t.Fatalf("草案条目错误：内容 %s，目标 %q，更新时间 %d", item.Payload, item.Target, item.TargetUpdatedAt)
	}
}

func TestChangeTargetRecommendsCreateWithoutTarget(t *testing.T) {
	f := setupWithDeps(t, func(deps *Deps) {
		deps.CurrentTarget = func(context.Context) (int64, error) { return 0, nil }
	}, faux.Step{Parts: []llm.Part{call("change", agentapi.ProposeChange,
		`{"title":"修改求职目标","kind":"change.target","items":[{"summary":"改为上海","payload":{"prefs":{"cities":["上海"]}}}]}`)}},
		faux.Step{Deltas: []string{"需要先确定求职类型。"}})
	c := f.conversation(t)
	f.send(t, c.ID, "target", SendMessage, "把目标城市改为上海")
	f.run(t)
	requests := f.provider.Requests()
	if len(requests) != 2 || len(f.cards.drafts) != 0 {
		t.Fatalf("预期工具出错后继续回答：请求次数 %d，草案 %+v", len(requests), f.cards.drafts)
	}
	got := results(requests[1])
	if len(got) != 1 || !got[0].IsError || !strings.Contains(got[0].Text, "create.target") {
		t.Fatalf("没有提示改用新建方向卡片：%+v", got)
	}
}

func TestCreateTargetProposalRejectsActiveDuplicate(t *testing.T) {
	f := setup(t)
	ctx := t.Context()
	s := profile.New(profile.Deps{DB: f.db})
	if _, err := s.CreateTarget(ctx, "上海后端实习", profile.Intern); err != nil {
		t.Fatal(err)
	}
	_, err := f.a.RunTool(ctx, agentapi.ProposeChange, ToolRequest{
		ConversationID: f.conversation(t).ID,
		Args:           json.RawMessage(`{"title":"新建求职方向","kind":"create.target","items":[{"summary":"上海后端实习","payload":{"name":"上海后端实习","job_type":"intern"}}]}`),
	})
	if err == nil || !strings.Contains(err.Error(), "已有同名求职方向，请改用改求职目标卡片") || len(f.cards.drafts) != 0 {
		t.Fatalf("同名方向未在提卡时拦截：错误 %v，草案 %+v", err, f.cards.drafts)
	}
}
