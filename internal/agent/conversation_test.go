package agent

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"testing"

	"cv/internal/llm"
	"cv/internal/llm/faux"
	"cv/internal/llm/redact"
	"cv/internal/store"
	"cv/internal/store/sqlitegen"
	"cv/internal/tasks"
)

func TestDeleteConversation(t *testing.T) {
	f := setup(t)
	ctx := t.Context()
	c := f.conversation(t)
	turn := f.send(t, c.ID, "start", SendMessage, "整理求职计划")
	if err := f.a.Delete(ctx, c.ID); !errors.Is(err, errConversationBusy) {
		t.Fatalf("删除进行中的对话：%v", err)
	}
	if _, err := f.a.Stop(ctx, c.ID); err != nil {
		t.Fatal(err)
	}
	lastItem := f.show(t, c.ID).Conversation.LeafID
	if err := f.db.Save(ctx, scope(c.ID), redact.Entry{Token: "⟦ORG_1⟧", Category: "ORG", Plain: "示例公司"}); err != nil {
		t.Fatal(err)
	}
	if err := f.db.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		for _, statement := range []struct {
			query string
			args  []any
		}{
			{`INSERT INTO web_citations(url, excerpt, conversation_id, created_at) VALUES ('https://example.com', '示例摘要', ?, 0)`, []any{c.ID}},
			{`INSERT INTO imports(kind, title, conversation_id, status, created_at, updated_at) VALUES ('chat', '示例访谈', ?, 'draft', 0, 0)`, []any{c.ID}},
			{`INSERT INTO usage(kind, task, provider, conversation_id, task_id, trace_id, created_at) VALUES ('llm', 'assistant', 'faux', ?, ?, 'test', 0)`, []any{c.ID, turn.TaskID}},
			{`INSERT INTO proposals(kind, title, items, status, source, source_id, created_at, updated_at)
			  VALUES ('progress.signal', '示例卡片', json_object('items', json_array(json_object('payload', json_object('source', json_object('kind', 'conversation', 'conversation_id', ?))))), 'pending', 'conversation', ?, 0, 0)`, []any{c.ID, c.ID}},
			{`INSERT INTO memory_facts(id, attr, created_at) VALUES (1, 'pref.city', 0)`, nil},
			{`INSERT INTO memories(id, fact_id, version, type, content, source_class, status, recorded_at, created_at, updated_at)
			  VALUES (1, 1, 1, 'preference', '优先考虑上海', 'stated', 'active', 0, 0, 0)`, nil},
			{`INSERT INTO memory_evidence(fact_id, memory_id, source_kind, source_ref, quote, created_at)
			  VALUES (1, 1, 'conversation_item', ?, '示例原话', 0), (1, 1, 'message', 'messages/1', '另一条证据', 0)`,
				[]any{fmt.Sprintf("conversation_items/%d", lastItem)}},
			{`INSERT INTO memory_tombstones(fact_id, attr, excluded_sources, deleted_at, created_at)
			  VALUES (1, 'pref.city', json_array(?, 'messages/1'), 0, 0)`, []any{fmt.Sprintf("conversation_items/%d", lastItem)}},
		} {
			if _, err := tx.ExecContext(ctx, statement.query, statement.args...); err != nil {
				return nil, err
			}
		}
		return nil, nil
	}); err != nil {
		t.Fatal(err)
	}
	queued, err := f.q.Enqueue(ctx, tasks.Spec{Kind: "memory.extract", Params: fmt.Appendf(nil, `{"conversation_id":%d}`, c.ID)})
	if err != nil {
		t.Fatal(err)
	}
	var notified bool
	defer f.db.Subscribe(func(change store.Change) {
		notified = notified || change == (store.Change{Table: "conversations", ID: c.ID})
	})()
	if err := f.a.Delete(ctx, c.ID); err != nil || !notified {
		t.Fatalf("删除对话：通知=%t，err=%v", notified, err)
	}
	if err := f.a.Delete(ctx, c.ID); !errors.Is(err, errConversationMissing) {
		t.Fatalf("重复删除：%v", err)
	}
	if err := f.db.ReadTx(ctx, func(tx *sql.Tx) error {
		for _, check := range []struct {
			query string
			want  int
		}{
			{"SELECT count(*) FROM conversations", 0},
			{"SELECT count(*) FROM conversation_items", 0},
			{"SELECT count(*) FROM placeholder_map", 0},
			{"SELECT count(*) FROM web_citations", 0},
			{"SELECT count(*) FROM memory_evidence WHERE source_kind = 'conversation_item'", 0},
			{"SELECT count(*) FROM memory_evidence WHERE source_kind = 'message'", 1},
			{`SELECT count(*) FROM memory_tombstones WHERE excluded_sources = '["messages/1"]'`, 1},
			{"SELECT count(*) FROM memory_facts JOIN memories ON memories.fact_id = memory_facts.id", 1},
			{"SELECT count(*) FROM usage WHERE conversation_id IS NULL AND task_id IS NOT NULL", 1},
			{"SELECT count(*) FROM imports WHERE conversation_id IS NULL", 1},
			{"SELECT count(*) FROM proposals WHERE source_id IS NULL AND json_extract(items, '$.items[0].payload.source.conversation_id') IS NULL", 1},
		} {
			var got int
			if err := tx.QueryRowContext(ctx, check.query).Scan(&got); err != nil || got != check.want {
				return fmt.Errorf("%s：got=%d want=%d err=%v", check.query, got, check.want, err)
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if task, err := f.db.TaskByID(ctx, queued.ID); err != nil || task.State != "canceled" || task.Params != "{}" {
		t.Fatalf("关联任务未解除：%+v，err=%v", task, err)
	}
	if next := f.conversation(t); next.ID <= c.ID || next.LeafID <= lastItem {
		t.Fatalf("新对话或记录复用了旧编号：%+v", next)
	}
}

func TestTitleAfterFirstAnswer(t *testing.T) {
	const (
		answer = "先整理项目，再复习并发。联系邮箱 name@example.com。"
		first  = "准备后端面试\n复习并发数据库网络项目性能调优，联系邮箱 name@example.com。"
	)
	for _, tc := range []struct {
		name   string
		output faux.Step
		stored string
		shown  string
	}{
		{"模型命名并还原", faux.Step{Deltas: []string{`{"title":"⟦ORG_1⟧面试"}`}}, "⟦ORG_1⟧面试", "示例公司面试"},
		{"模型错误", faux.Step{Err: &llm.ProviderError{Kind: llm.ErrorService}}, "准备后端面试复习并发数据库网络项", "准备后端面试复习并发数据库网络项"},
		{"结构错误", faux.Step{Deltas: []string{`{"title":1}`}}, "准备后端面试复习并发数据库网络项", "准备后端面试复习并发数据库网络项"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var usage []llm.UsageRecord
			f := setupWithDeps(t, func(deps *Deps) {
				caller := deps.Caller.(fakeCaller)
				caller.gateway.Record = func(_ context.Context, record llm.UsageRecord) error {
					usage = append(usage, record)
					return nil
				}
				deps.Caller = caller
			}, faux.Step{Deltas: []string{answer}}, tc.output, faux.Step{Deltas: []string{"第二条回答。"}})
			ctx := t.Context()
			c, err := f.a.Create(ctx, "")
			if err != nil {
				t.Fatal(err)
			}
			if err := f.db.Save(ctx, scope(c.ID), redact.Entry{Token: "⟦ORG_1⟧", Category: "ORG", Plain: "示例公司"}); err != nil {
				t.Fatal(err)
			}
			f.send(t, c.ID, "first", SendMessage, first)
			f.run(t)
			before := f.show(t, c.ID)
			if before.Conversation.Title != defaultTitle || before.Conversation.Status != statusDone || len(usage) != 1 {
				t.Fatalf("回答应先于命名结束：%+v，调用数=%d", before.Conversation, len(usage))
			}
			f.run(t)
			after := f.show(t, c.ID)
			if after.Conversation.Title != tc.shown || len(after.Items) != len(before.Items) {
				t.Fatalf("显示标题或对话记录错误：标题=%q，记录数=%d", after.Conversation.Title, len(after.Items))
			}
			list, err := f.a.List(ctx)
			if err != nil || len(list) != 1 || list[0].Title != tc.shown {
				t.Fatalf("列表没有还原标题：%+v，err=%v", list, err)
			}
			if err := f.a.read(ctx, func(q *sqlitegen.Queries) error {
				row, err := q.AgentConversation(ctx, c.ID)
				if err == nil && row.Title != tc.stored {
					return fmt.Errorf("标题落库为 %q，want %q", row.Title, tc.stored)
				}
				return err
			}); err != nil {
				t.Fatal(err)
			}
			if len(usage) != 2 || usage[1].Task != llm.TaskAssistantTitle || usage[1].ConversationID == nil || *usage[1].ConversationID != c.ID {
				t.Fatalf("命名的用量或次数错误：%+v", usage)
			}
			request := f.provider.Requests()[1]
			var input struct{ User, Answer string }
			if len(request.Messages) != 1 || len(request.Messages[0].Parts) != 1 {
				t.Fatalf("命名输入：%+v", request.Messages)
			}
			body := request.Messages[0].Parts[0].Text
			if json.Unmarshal([]byte(body), &input) != nil || !strings.HasPrefix(input.User, "准备后端面试\n") ||
				!strings.HasPrefix(input.Answer, "先整理项目，再复习并发。") || strings.Contains(body, "name@example.com") {
				t.Fatalf("命名输入没有取首轮脱敏正文：%s", body)
			}
			f.send(t, c.ID, "second", SendMessage, "继续")
			f.run(t)
			if ran, err := f.q.RunOne(ctx); ran || err != nil {
				t.Fatalf("第二轮重复安排命名：ran=%t，err=%v", ran, err)
			}
		})
	}
}
