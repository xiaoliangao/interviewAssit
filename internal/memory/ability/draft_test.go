package ability

import (
	"encoding/json"
	"errors"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	"cv/internal/core/llmcall"
	"cv/internal/core/proposals"
	"cv/internal/llm"
	"cv/internal/llm/faux"
	"cv/internal/secrets"
	"cv/internal/store"
	"cv/internal/tasks"
)

func TestAbilityDraftSourceOrderAndScope(t *testing.T) {
	db, now := abilityTestDB(t)
	ctx := t.Context()
	ms := now.UnixMilli()
	execTestSQL(t, db, `INSERT INTO companies (id, name, updated_at) VALUES (1, '示例公司', 1)`)
	execTestSQL(t, db, `INSERT INTO jobs (id, platform, external_id, company_id, title, dedupe_key, job_type, jd_fields, fetched_at, created_at, updated_at)
		VALUES (1, 'manual', '1', 1, '后端开发实习生', 'backend', 'intern', '{"skills":["Kafka","MQ"]}', ?1, ?1, ?1),
		       (2, 'manual', '2', 1, '后端开发实习生', 'backend', 'intern', '{"skills":["Kafka"]}', ?1, ?1, ?1),
		       (3, 'manual', '3', 1, '后端开发实习生', 'backend-two', 'intern', '{"skills":["Go"]}', ?1, ?1, ?1),
		       (4, 'manual', '4', 1, '后端开发校招', 'campus', 'campus', '{"skills":[".NET"]}', ?1, ?1, ?1),
		       (5, 'manual', '5', 1, '算法实习生', 'algo', 'intern', '{"skills":["机器学习"]}', ?1, ?1, ?1),
		       (6, 'manual', '6', 1, '后端开发实习生', 'old', 'intern', '{"skills":["C#"]}', ?2, ?2, ?2),
		       (7, 'manual', '7', 1, '后端开发实习生', 'custom', 'intern', '{"skills":["数据血缘"]}', ?1, ?1, ?1)`,
		ms, now.AddDate(0, 0, -181).UnixMilli())
	execTestSQL(t, db, `INSERT INTO applications (id, job_id, target_id, channel, status, applied_at, created_at, updated_at)
		VALUES (1, 1, 1, 'manual', 'applied', ?1, ?1, ?1),
		       (2, 2, 1, 'manual', 'applied', ?1, ?1, ?1),
		       (3, 4, 2, 'manual', 'applied', ?1, ?1, ?1),
		       (4, 5, 1, 'manual', 'greeted', NULL, ?1, ?1),
		       (5, 6, 1, 'manual', 'applied', ?1, ?1, ?1)`, ms)
	execTestSQL(t, db, `INSERT INTO questions (id, company_id, role, kind, text, origin, created_at, last_seen_at, updated_at)
		VALUES (1, 1, '后端开发实习生', 'basics', '怎样分析 SQL 查询？', 'mianjing', ?1, ?1, ?1),
		       (2, 1, '后端开发实习生', 'basics', '怎样实现机器学习？', 'qa', ?1, ?1, ?1),
		       (3, 1, '后端开发校招', 'basics', '怎样编写 C++ 程序？', 'mianjing', ?1, ?1, ?1);
		INSERT INTO mianjing (id, company_id, role, url, site, summary, published_at, created_at, origin, application_id)
		VALUES (1, 1, '后端开发实习生', 'public:1', 'test', '示例', ?1, ?1, 'public', NULL),
		       (2, 1, '后端开发校招', 'personal:2', 'test', '示例', NULL, ?1, 'personal', 3);
		INSERT INTO question_sources (question_id, mianjing_id) VALUES (1, 1), (2, 1), (3, 2)`, ms)
	s, err := New(Deps{DB: db, Now: func() time.Time { return now }})
	requireOK(t, err)
	result, err := s.Draft(ctx, DraftRequest{TargetID: 1})
	requireOK(t, err)
	view, err := s.GetDraft(ctx, 1)
	requireOK(t, err)
	// 后端开发的 8 个预置项加上岗位带来的「数据血缘」；别的方向的预置项不混进来
	if result.TaskID != 0 || view.State != "ready" || len(view.Items) != 9 {
		t.Fatalf("规则草稿状态 = %+v，条目 = %d", result, len(view.Items))
	}
	var keys []string
	for _, item := range view.Items {
		keys = append(keys, item.Key)
	}
	if slices.Contains(keys, "react") || slices.Contains(keys, "machine-learning") {
		t.Fatalf("混进了别的方向的预置项：%v", keys)
	}
	if !slices.Equal(keys[:4], []string{"message-queue", "sql", "go", customKey("数据血缘")}) {
		t.Fatalf("规则排序 = %v", keys)
	}
	if !slices.Equal(view.Items[0].Refs[:1], []string{"J1"}) || len(view.Items[0].Refs) != 2 ||
		!slices.Equal(view.Items[1].PracticeQuestionIDs, []int64{1}) || !view.Items[3].NeedsConfirmation {
		t.Fatalf("源去重或练习题不符：%+v", view.Items[:4])
	}
	for _, item := range view.Items {
		for _, ref := range item.Refs {
			if ref == "J4" || ref == "Q2" || ref == "Q3" {
				t.Fatalf("错误来源 %s", ref)
			}
		}
	}
	matcher, err := s.TargetMatcher(ctx, 1, false)
	requireOK(t, err)
	if len(matcher.Match("数据血缘 Kafka")) != 0 {
		t.Fatal("草稿项漏进正式匹配")
	}
}

func modelTestService(t *testing.T, db *store.DB, now time.Time, fake *faux.Provider) (*Service, *tasks.Queue, *llmcall.Service) {
	t.Helper()
	ctx := t.Context()
	clock := func() time.Time { return now }
	queue := tasks.New(db, tasks.Options{Now: clock})
	file, err := secrets.Open(db.Layout.Root)
	requireOK(t, err)
	key, err := file.MasterKey()
	requireOK(t, err)
	sealer, err := secrets.NewSealer(key)
	clear(key)
	requireOK(t, err)
	requireOK(t, db.Registry(sealer).Put(ctx, "name", "金丝雀甲", "test"))
	cards := proposals.New(proposals.Deps{DB: db, Queue: queue, Now: clock})
	caller, err := llmcall.New(llmcall.Deps{DB: db, Queue: queue, Secrets: file, Sealer: sealer,
		Proposals: cards, Withdrawer: cards, Now: clock,
		Providers: func(_ string, _ llm.ProviderConfig) (llm.Provider, error) { return fake, nil },
	})
	requireOK(t, err)
	t.Cleanup(caller.Close)
	requireOK(t, caller.Settings().SaveProvider(ctx, llmcall.ProviderInput{Name: "faux", Kind: llm.ProviderOpenAI, APIKey: "test-key-1234"}))
	requireOK(t, caller.Settings().SetTask(ctx, llm.TaskAbilityDraft, llm.TaskRoute{Model: llm.ModelRef{Provider: "faux", Model: "script"}}))
	s, err := New(Deps{DB: db, Queue: queue, Caller: caller, Now: clock})
	requireOK(t, err)
	return s, queue, caller
}

func fakeDraftJSON(t *testing.T, ref string, includeAll bool) string {
	t.Helper()
	criteria := Catalog()[0].Criteria
	criteria["B"] = "用负载回放验证积压与重试。"
	if !includeAll {
		delete(criteria, "E")
	}
	output := map[string]any{"items": []modelDraftItem{{Name: "Ｋａｆｋａ", Aliases: []string{},
		Refs: []string{ref}, Criteria: criteria, PracticeQuestionIDs: []int64{}, DocKey: "message-queue-guide"}}}
	raw, err := json.Marshal(output)
	requireOK(t, err)
	return string(raw)
}

func TestAbilityDraftRejectsInvalidModelResult(t *testing.T) {
	for _, test := range []struct {
		name, ref  string
		includeAll bool
		wantModel  bool
	}{
		{"来源越界", "P999", true, false},
		{"来源无关", "P2", true, false},
		{"缺少一档", "P1", false, false},
		{"校验成功", "P1", true, true},
	} {
		t.Run(test.name, func(t *testing.T) {
			db, now := abilityTestDB(t)
			ctx := t.Context()
			raw := fakeDraftJSON(t, test.ref, test.includeAll)
			fake := faux.New(faux.Step{Deltas: []string{raw}}, faux.Step{Deltas: []string{raw}})
			s, queue, caller := modelTestService(t, db, now, fake)
			requireOK(t, caller.Settings().SetMain(ctx, llm.ModelRef{Provider: "faux", Model: "default"}))
			for i := 0; i < 2; i++ {
				res, err := s.Draft(ctx, DraftRequest{TargetID: 1})
				requireOK(t, err)
				if res.TaskID < 1 || res.Revision != 1 {
					t.Fatalf("重复起草任务 = %+v", res)
				}
			}
			before, err := s.GetDraft(ctx, 1)
			requireOK(t, err)
			if before.State != "pending" || len(before.Items) != 8 {
				t.Fatalf("规则草稿 = %+v", before)
			}
			ran, err := queue.RunOne(ctx)
			requireOK(t, err)
			if !ran {
				t.Fatal("草稿任务没有运行")
			}
			after, err := s.GetDraft(ctx, 1)
			requireOK(t, err)
			if after.State != "ready" || len(after.Items) != len(before.Items) {
				t.Fatalf("模型返回后草稿状态 = %s，条目 = %d", after.State, len(after.Items))
			}
			if test.wantModel {
				if after.Revision != before.Revision+1 || after.Items[0].Criteria["B"] != "用负载回放验证积压与重试。" ||
					after.Items[0].Name != "消息队列" || !slices.Contains(after.Items[0].Aliases, "RocketMQ") {
					t.Fatalf("有效模型结果未入草稿：%+v", after.Items[0])
				}
			} else if after.Revision != before.Revision || !reflect.DeepEqual(after.Items, before.Items) {
				t.Fatal("无效模型结果覆盖了规则草稿")
			}
			for _, req := range fake.Requests() {
				if req.Model.Model != "script" || req.AboutYou != "" || len(req.Tools) != 0 {
					t.Fatalf("任务路由或消息边界错误：%+v", req.Model)
				}
			}
		})
	}
}

func TestAbilityDraftModelInputPrivacy(t *testing.T) {
	db, now := abilityTestDB(t)
	ctx := t.Context()
	ms := now.UnixMilli()
	execTestSQL(t, db, `INSERT INTO companies (id, name, updated_at) VALUES (1, '示例公司', 1);
		INSERT INTO jobs (id, platform, external_id, company_id, title, dedupe_key, job_type, jd_fields, fetched_at, created_at, updated_at)
		VALUES (1, 'manual', '1', 1, '后端开发实习生', 'backend', 'intern',
		        '{"skills":["Kafka","金丝雀甲","138 0000 0000","acme/private"]}', ?1, ?1, ?1);
		INSERT INTO applications (id, job_id, target_id, channel, status, applied_at, created_at, updated_at)
		VALUES (1, 1, 1, 'manual', 'applied', ?1, ?1, ?1);
		INSERT INTO questions (id, company_id, role, kind, text, origin, answer, created_at, last_seen_at, updated_at)
		VALUES (1, 1, '后端开发实习生', 'basics', '金丝雀甲问 Kafka 如何重试？ git@github.com:acme/private', 'mianjing',
		        '仅本机保存的答案', ?1, ?1, ?1);
		INSERT INTO mianjing (id, company_id, role, url, site, summary, created_at)
		VALUES (1, 1, '后端开发实习生', 'https://example.invalid/private-report', 'test', '仅本机保存的面经', ?1);
		INSERT INTO question_sources (question_id, mianjing_id) VALUES (1, 1)`, ms)
	fake := faux.New(faux.Step{Deltas: []string{fakeDraftJSON(t, "J1", true)}})
	s, queue, _ := modelTestService(t, db, now, fake)
	_, err := s.Draft(ctx, DraftRequest{TargetID: 1})
	requireOK(t, err)
	_, err = queue.RunOne(ctx)
	requireOK(t, err)
	requests := fake.Requests()
	if len(requests) != 1 {
		t.Fatalf("模型请求数 = %d", len(requests))
	}
	payload := requests[0].Messages[0].Parts[0].Text
	for _, forbidden := range []string{"金丝雀甲", "138 0000 0000", "acme/private", "git@github.com",
		"仅本机保存", "示例公司", "后端开发 · 实习", "private-report"} {
		if strings.Contains(payload, forbidden) {
			t.Fatal("模型请求包含未脱敏的身份、出处或原始字段")
		}
	}
	if !strings.Contains(payload, "Kafka 如何重试") || !strings.Contains(payload, "Q1") {
		t.Fatal("可发送的题面和来源编号丢失")
	}
}

func TestAbilityDraftRejectsLateModelResult(t *testing.T) {
	db, now := abilityTestDB(t)
	ctx := t.Context()
	started, release := make(chan struct{}), make(chan struct{})
	fake := faux.New(faux.Step{
		Deltas: []string{fakeDraftJSON(t, "P1", true)}, Wait: release,
		Check: func(req llm.ProviderRequest) error {
			close(started)
			if len(req.Messages) != 1 || strings.Contains(req.Messages[0].Parts[0].Text, "后端开发 · 实习") {
				return errors.New("请求带上了真实方向名称")
			}
			return nil
		},
	})
	s, queue, _ := modelTestService(t, db, now, fake)
	request, err := s.Draft(ctx, DraftRequest{TargetID: 1})
	requireOK(t, err)
	finished := make(chan error, 1)
	go func() {
		_, err := queue.RunOne(ctx)
		finished <- err
	}()
	t.Cleanup(func() {
		select {
		case <-release:
		default:
			close(release)
		}
	})
	select {
	case <-started:
	case <-time.After(5 * time.Second):
		t.Fatal("模型任务没有启动")
	}
	view, err := s.GetDraft(ctx, 1)
	requireOK(t, err)
	view.Items[0].Criteria["B"] = "用户手写固定标准。"
	saved, err := s.SaveDraft(ctx, SaveDraftRequest{TargetID: 1, Revision: request.Revision, Items: view.Items})
	requireOK(t, err)
	close(release)
	requireOK(t, <-finished)
	after, err := s.GetDraft(ctx, 1)
	requireOK(t, err)
	if after.Revision != saved.Revision || after.Items[0].Criteria["B"] != "用户手写固定标准。" {
		t.Fatal("旧模型覆盖了用户的更新")
	}
}
