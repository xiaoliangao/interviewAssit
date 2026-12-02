package intake_test

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"strings"
	"testing"

	"cv/internal/agent"
	"cv/internal/agent/compact"
	"cv/internal/core/proposals"
	"cv/internal/intake"
	"cv/internal/llm"
	"cv/internal/llm/faux"
	"cv/internal/store"
)

func TestProfileDraftChecksCurrentTurn(t *testing.T) {
	for _, tt := range []struct {
		name, current, quote, label, want string
	}{
		{"本轮原话", "我负责修复查询延迟", "负责修复查询延迟", "查询优化", ""},
		{"历史消息", "请继续", "以前写过缓存", "缓存", "quote 必须来自本轮"},
		{"手机", "我负责修复查询延迟", "负责修复查询延迟", "199 0000 0001", "身份和联系方式"},
		{"邮箱", "我负责修复查询延迟", "负责修复查询延迟", "canary@example.invalid", "身份和联系方式"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			item := intake.ChatItem{Kind: "project", Title: "开发工具与测试", Label: tt.label, Text: tt.quote, Quote: tt.quote}
			args, err := json.Marshal(map[string][]intake.ChatItem{"items": {item}})
			if err != nil {
				t.Fatal(err)
			}
			db, q, model, provider := newFixture(t,
				faux.Step{Deltas: []string{"收到。"}},
				faux.Step{Parts: []llm.Part{{ToolCall: &llm.ToolCall{ID: "draft", Name: "profile.draft", Arguments: string(args)}}}},
				faux.Step{Deltas: []string{"完成。"}},
			)
			a, err := agent.New(agent.Deps{DB: db, Queue: q, Caller: model, Now: fixedTime,
				Compactor: compact.New(model, compact.Options{}), Proposals: proposals.New(proposals.Deps{DB: db, Queue: q}),
			})
			if err != nil {
				t.Fatal(err)
			}
			c, err := a.Create(t.Context(), "访谈")
			if err != nil {
				t.Fatal(err)
			}
			_, err = a.RunTool(t.Context(), "profile.draft", agent.ToolRequest{ConversationID: c.ID, Args: args})
			if err == nil {
				t.Fatal("本机 CLI 可以运行仅供模型调用的工具")
			}
			for i, text := range []string{"以前写过缓存", tt.current} {
				if _, err := a.Send(t.Context(), c.ID, agent.SendRequest{ClientID: fmt.Sprint(i), Text: text, Mode: agent.SendMessage}); err != nil {
					t.Fatal(err)
				}
				runTask(t, q)
			}
			reqs := provider.Requests()
			if len(reqs) != 3 {
				t.Fatalf("模型调用 %d 次，期望 3 次", len(reqs))
			}
			var result *llm.ToolResult
			for _, msg := range reqs[2].Messages {
				for _, part := range msg.Parts {
					if part.ToolResult != nil {
						result = part.ToolResult
					}
				}
			}
			if result == nil {
				t.Fatal("模型未收到工具结果")
			}
			if tt.want != "" {
				if !result.IsError || !strings.Contains(result.Text, tt.want) {
					t.Fatalf("工具没有拒绝：%+v", result)
				}
				assertCount(t, db, "imports", 0)
				return
			}
			if result.IsError || !strings.Contains(result.Text, "已加入待确认，共 1 条") {
				t.Fatalf("未加入待确认草稿：%+v", result)
			}
			assertCount(t, db, "claims", 0)
			s := intake.New(intake.Deps{DB: db, Registry: db.Registry(model.sealer), Queue: q, Caller: model, Now: fixedTime})
			list, err := s.Imports(t.Context())
			if err != nil || len(list) != 1 || list[0].Kind != "chat" || list[0].ConversationID != c.ID {
				t.Fatalf("访谈草稿 = %+v, %v", list, err)
			}
			view, err := s.Get(t.Context(), list[0].ID)
			if err != nil || view.Status != "draft" || view.Text != tt.quote ||
				len(view.Draft.Experiences) != 1 || len(view.Draft.Experiences[0].Claims) != 1 ||
				view.Draft.Experiences[0].Claims[0].Quote != tt.quote || len(view.Draft.Registry) != 0 {
				t.Fatalf("待确认访谈内容 = %+v, %v", view, err)
			}
			if count, err := intake.AppendChat(t.Context(), db, fixedTime(), c.ID, tt.current, []intake.ChatItem{item}); err != nil || count != 1 {
				t.Fatalf("重复追加 = %d, %v", count, err)
			}
			if confirmed, err := s.Confirm(t.Context(), list[0].ID); err != nil || confirmed.Claims != 1 {
				t.Fatalf("确认访谈 = %+v, %v", confirmed, err)
			}
			err = db.ReadTx(t.Context(), func(tx *sql.Tx) error {
				var kind, ref, excerpt string
				err := tx.QueryRowContext(t.Context(), "SELECT kind, ref, excerpt FROM claim_sources").Scan(&kind, &ref, &excerpt)
				if err == nil && (kind != "chat" || ref != fmt.Sprintf("import:%d", list[0].ID) || excerpt != tt.quote) {
					t.Fatalf("访谈出处 = %q %q %q", kind, ref, excerpt)
				}
				return err
			})
			if err != nil {
				t.Fatal(err)
			}
		})
	}
}

func TestConfirmRollsBackIfRegistryWriteFails(t *testing.T) {
	const answer = `{"experiences":[{"kind":"project","title":"开发工具与测试","claims":[{"label":"日志","text":"整理日志"}]}],"registry":[]}`
	db, q, model, _ := newFixture(t, faux.Step{Deltas: []string{answer}})
	s := intake.New(intake.Deps{DB: db, Registry: db.Registry(model.sealer), Queue: q, Caller: model, Now: fixedTime})
	imp, err := s.Paste(t.Context(), "金丝雀甲\n开发工具与测试\n整理日志\n199 0000 0001")
	if err != nil {
		t.Fatal(err)
	}
	runTask(t, q)
	err = db.Write(t.Context(), func(tx *sql.Tx) ([]store.Change, error) {
		_, err := tx.ExecContext(t.Context(), `CREATE TRIGGER test_registry_reject
			BEFORE INSERT ON registry_fields BEGIN SELECT RAISE(ABORT, 'synthetic registry error'); END;`)
		return nil, err
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.Confirm(t.Context(), imp.ID); err == nil || strings.Contains(err.Error(), "synthetic") {
		t.Fatalf("确认没有按预期返回可见错误：%v", err)
	}
	for _, table := range []string{"experiences", "claims", "claim_sources", "registry_fields"} {
		assertCount(t, db, table, 0)
	}
	view, err := s.Get(t.Context(), imp.ID)
	if err != nil || view.Status != "draft" {
		t.Fatalf("写库失败后未保留待确认草稿：%+v, %v", view, err)
	}
}
