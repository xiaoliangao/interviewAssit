package library_test

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/url"
	"slices"
	"strings"
	"testing"
	"time"

	"cv/internal/agent"
	"cv/internal/agent/compact"
	"cv/internal/core/llmcall"
	"cv/internal/core/proposals"
	"cv/internal/followup"
	"cv/internal/library"
	"cv/internal/llm"
	"cv/internal/llm/redact"
	"cv/internal/secrets"
	"cv/internal/store"
	"cv/internal/store/sqlitegen"
	"cv/internal/tasks"
	"cv/internal/web"
)

type caller struct {
	db   *store.DB
	call func(context.Context, llmcall.Request) (llmcall.Result, error)
}

func (c caller) Call(ctx context.Context, request llmcall.Request) (llmcall.Result, error) {
	return c.call(ctx, request)
}

func (c caller) Session(ctx context.Context, scope redact.Scope) (*redact.Session, error) {
	sealer, err := secrets.NewSealer(make([]byte, 32))
	if err != nil {
		return nil, err
	}
	return redact.Open(ctx, scope, c.db, c.db.Registry(sealer), sealer, redact.Options{})
}

type fakeWeb struct {
	searches int
	fetches  []string
}

func (w *fakeWeb) Search(_ context.Context, query string, options web.SearchOptions) (web.Results, error) {
	if query != "样例公司 后端开发 面经" || options.TaskID <= 0 {
		return web.Results{}, errors.New("搜索词或任务编号不符合预期")
	}
	w.searches++
	items := []web.SearchItem{{URL: "https://example.org/1"}, {URL: "https://example.org/2"}}
	if w.searches >= 2 {
		items = append(items, web.SearchItem{URL: "https://example.org/3"})
	}
	return web.Results{Items: items}, nil
}

func (w *fakeWeb) Fetch(_ context.Context, raw string) (web.Page, error) {
	u, err := url.Parse(raw)
	if err != nil {
		return web.Page{}, err
	}
	w.fetches = append(w.fetches, u.Path)
	return web.Page{URL: raw, FinalURL: raw, Text: "原文保留标记，2026-10-22、2026-05-02，样例" + u.Path}, nil
}

func openDB(t *testing.T) *store.DB {
	t.Helper()
	db, err := store.Open(t.Context(), t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	return db
}

func execDB(t *testing.T, db *store.DB, statement string, args ...any) {
	t.Helper()
	err := db.Write(t.Context(), func(tx *sql.Tx) ([]store.Change, error) {
		_, err := tx.ExecContext(t.Context(), statement, args...)
		return nil, err
	})
	if err != nil {
		t.Fatal(err)
	}
}

func seed(t *testing.T, db *store.DB) {
	t.Helper()
	execDB(t, db, `
INSERT INTO targets (id, name, job_type, created_at, updated_at) VALUES (1,'后台','campus',1,1),(2,'实习','intern',1,1);
INSERT INTO companies (id,name,updated_at) VALUES (1,'样例公司',1);
INSERT INTO jobs (id, platform, external_id, company_id, title, dedupe_key, fetched_at, created_at, updated_at)
VALUES (1,'manual','1',1,'后端开发','1',1,1,1),(2,'manual','2',1,'产品','2',1,1,1),
       (3,'manual','3',1,'设计','3',1,1,1),(4,'manual','4',1,'测试','4',1,1,1),
       (5,'manual','5',1,'编辑','5',1,1,1);
INSERT INTO experiences (id,kind,title,org,created_at,updated_at) VALUES (1,'project','缓存改造','样例团队',1,1);
INSERT INTO claims (id,code,experience_id,title,text,status,created_at,updated_at)
VALUES (5,'E05',1,'缓存策略','协助验证淘汰策略','confirmed',1,1),
       (6,'E06',1,'未采纳条目','项目说明','confirmed',1,1);
INSERT INTO resume_versions (id,target_id,kind,title,content,created_at,updated_at)
VALUES (1,1,'master','样例简历','{"claim_ids":[5]}',1,1),
       (2,2,'master','实习简历','{"claim_ids":[5]}',1,1);
INSERT INTO applications (id,job_id,target_id,resume_version_id,channel,status,applied_at,created_at,updated_at)
VALUES (1,1,1,1,'manual','applied',10,1,1),(2,2,1,NULL,'boss','greeted',NULL,1,1),
       (3,3,1,NULL,'manual','draft',NULL,1,1),(4,4,1,NULL,'boss','closed',NULL,1,1),
       (5,1,2,2,'manual','interviewing',20,1,1),(6,5,1,NULL,'manual','applied',30,1,1);
INSERT INTO application_briefs (application_id,content,model,prompt_version,updated_at)
VALUES (1,'{"brief":{"owner":"采访简报"}}','brief-model','brief-v1',1);
`)
}

func TestCollectionAndApplicationBrief(t *testing.T) {
	ctx := t.Context()
	db := openDB(t)
	seed(t, db)
	clock := time.Date(2026, 11, 30, 7, 0, 0, 0, time.UTC)
	now := func() time.Time { return clock }
	queue := tasks.New(db, tasks.Options{Now: now})
	pages := &fakeWeb{}
	model := caller{db: db, call: func(_ context.Context, req llmcall.Request) (llmcall.Result, error) {
		parts := req.Call.Messages[0].Parts
		if req.Call.Task != llm.TaskInterviewNotes || len(req.Call.Tools) != 0 || len(req.Call.OutputSchema) == 0 {
			t.Errorf("面经调用未隔离：%s", req.Call.PromptVersion)
		}
		out := ""
		switch {
		case req.Call.PromptVersion == "library.names.v1":
			if strings.Contains(parts[0].Text, "金丝雀甲") || strings.Contains(parts[0].Text, "欧阳示例") ||
				strings.Contains(parts[0].Text, "canary@example.invalid") {
				t.Error("本机能识别的称谓姓名在姓名请求中仍可见")
			}
			out = `{"names":["代号人物"]}`
		case strings.Contains(parts[1].Text, "样例/1"):
			if !strings.Contains(parts[0].Text, `"code":"E05"`) || strings.Contains(parts[0].Text, `"code":"E06"`) {
				t.Error("经历上下文没有按投递版本筛选")
			}
			out = `{"summary":"追问缓存淘汰。多余一句。","published_date":"2026-10-22",
"questions":[{"existing_id":0,"kind":"basics","text":"如何设计缓存淘汰策略？","answer":"解释 LRU。","claims":["E05","E06","E99"]}],
"first_round_flow":[{"label":"自我介绍","minutes":5},{"label":"项目深挖","minutes":20}]}`
		case strings.Contains(parts[1].Text, "样例/2"):
			if !strings.Contains(parts[0].Text, `"id":1`) || !strings.Contains(parts[0].Text, "如何设计缓存淘汰策略") {
				t.Error("未给模型已存在的同岗位题目")
			}
			out = `{"summary":"比较缓存淘汰策略。","published_date":"2026-05-02","first_round_flow":[],
"questions":[{"existing_id":1,"kind":"basics","text":"比较缓存淘汰算法。","answer":"","claims":[]},
{"existing_id":1,"kind":"basics","text":"比较缓存淘汰算法？","answer":"","claims":[]}]}`
		case strings.Contains(parts[1].Text, "样例/3"):
			out = `{"summary":"涉及链表。","published_date":"","first_round_flow":[],
"questions":[{"existing_id":0,"kind":"coding","text":"反转链表","answer":"双指针迭代","claims":[]}]}`
		default:
			if strings.Contains(parts[1].Text, "代号人物") || strings.Contains(parts[1].Text, "金丝雀甲") ||
				strings.Contains(parts[1].Text, "欧阳示例") || strings.Contains(parts[1].Text, "canary@example.invalid") {
				t.Error("提炼请求带有个人面经的原始姓名或邮箱")
			}
			out = `{"summary":"记录缓存追问。","published_date":"","first_round_flow":[],
"questions":[{"existing_id":1,"kind":"basics","text":"如何选缓存淘汰策略？","answer":"解释 LRU。","claims":[]},
{"existing_id":0,"kind":"project","text":"如何说明个人项目取舍？","answer":"","claims":[]}]}`
		}
		return llmcall.Result{JSON: json.RawMessage(out), Model: llm.ModelRef{Model: "样例模型"}}, nil
	}}
	service := library.New(library.Deps{DB: db, Queue: queue, Caller: model, Web: pages, Now: now, TestMode: true})
	var refresh followup.Library = service
	for _, id := range []int64{2, 3, 4} {
		if taskID, err := refresh.Refresh(ctx, id); taskID != 0 || err != nil {
			t.Fatalf("投递 %d 不该采集：%d，%v", id, taskID, err)
		}
	}
	first, err := refresh.Refresh(ctx, 1)
	if err != nil || first == 0 {
		t.Fatalf("正式投递未入队：%d，%v", first, err)
	}
	run := func() {
		t.Helper()
		if ran, err := queue.RunOne(ctx); !ran || err != nil {
			t.Fatalf("运行任务：%t，%v", ran, err)
		}
	}
	run()
	if task, err := db.TaskByID(ctx, first); err != nil || task.State != "done" {
		t.Fatalf("首次采集状态：%+v，%v", task, err)
	}
	question, err := service.Question(ctx, 1)
	if err != nil || question.Mentions != 2 || question.MentionedNotes != 2 ||
		!slices.Equal(question.Claims, []string{"E05"}) || question.ClaimInfo[0].ResumeUses != 2 ||
		question.SourceInfo[0].Summary != "追问缓存淘汰。" || len(question.Sources) != 2 ||
		question.SourceInfo[0].At == nil || question.SourceInfo[0].Title == "" {
		t.Fatalf("同义合并、经历或出处：%+v，%v", question, err)
	}
	invite, err := refresh.Refresh(ctx, 1)
	if err != nil || invite <= first {
		t.Fatalf("邀请未安排新刷新：%d，%v", invite, err)
	}
	list, err := service.ListApplications(ctx, 0)
	if err != nil || len(list) != 3 || list[2].ApplicationID != 1 || !list[2].Collecting {
		t.Fatalf("列表采集中状态：%+v，%v", list, err)
	}
	run()
	if !slices.Equal(pages.fetches, []string{"/1", "/2", "/3"}) || pages.searches != 2 {
		t.Fatalf("邀请刷新重复读取旧出处：%v，共搜索 %d 次", pages.fetches, pages.searches)
	}
	id, err := service.ImportPersonal(ctx, 1, "面试官 金丝雀甲提问了缓存。\n欧阳示例老师又追问缓存。和代号人物面谈，邮箱 canary@example.invalid。")
	if err != nil || id == 0 {
		t.Fatalf("个人面经导入：%d，%v", id, err)
	}
	notes, err := service.PersonalNotes(ctx, 1)
	if err != nil || len(notes) != 1 || strings.Contains(notes[0].Body, "金丝雀甲") ||
		strings.Contains(notes[0].Body, "欧阳示例") || strings.Contains(notes[0].Body, "代号人物") ||
		strings.Contains(notes[0].Body, "canary@example.invalid") {
		t.Fatalf("个人面经未清理：%+v，%v", notes, err)
	}
	if err := refresh.MarkWeak(ctx, []int64{1}); err != nil {
		t.Fatal(err)
	}
	start := clock.Add(time.Hour).UnixMilli()
	execDB(t, db, `INSERT INTO interviews (application_id,kind,round,scheduled_at,recap,created_at,updated_at)
VALUES (1,'real','一面',?,'{"asked":["缓存"],"weak":[],"revealed":"下一轮聊项目"}',1,1)`, start)
	list, err = service.ListApplications(ctx, 0)
	if err != nil || len(list) != 3 || list[0].ApplicationID != 1 || list[0].NextInterviewAt == nil ||
		*list[0].NextInterviewAt != start || list[0].RecentNoteCount != 2 || list[0].Collecting {
		t.Fatalf("归纳列表排序、近三月篇数或面试时间：%+v，%v", list, err)
	}
	brief, err := service.Brief(ctx, 1)
	if err != nil || brief.QuestionCount != 3 || brief.Questions[0].ID != 1 || !brief.Questions[0].Weak ||
		brief.Questions[0].WeakReason == "" || len(brief.FirstRoundFlow) != 2 ||
		brief.FirstRoundFlow[0].Minutes != 5 || len(brief.PersonalNotes) != 1 || len(brief.Recaps) != 1 {
		t.Fatalf("按投递归纳：%+v，%v", brief, err)
	}
	other, err := service.Brief(ctx, 5)
	if err != nil || len(other.PersonalNotes) != 0 || other.QuestionCount != 2 || len(other.FirstRoundFlow) != 2 ||
		other.Questions[0].Mentions != 2 {
		t.Fatalf("公开题共享或私人来源隔离：%+v，%v", other, err)
	}
	err = db.ReadTx(ctx, func(tx *sql.Tx) error {
		var copies int
		if err := tx.QueryRowContext(ctx, `SELECT count(*) FROM mianjing WHERE origin='public' AND
			(body IS NOT NULL OR instr(summary,'原文保留标记')>0 OR application_id IS NOT NULL)`).Scan(&copies); err != nil {
			return err
		}
		var original string
		if err := tx.QueryRowContext(ctx, `SELECT json_extract(content,'$.brief.owner') FROM application_briefs WHERE application_id=1`).Scan(&original); err != nil {
			return err
		}
		if copies != 0 || original != "采访简报" {
			t.Errorf("公开正文持久化或写穿其他简报：%d，%q", copies, original)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}

	off, err := service.StartDaily(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer off()
	clock = clock.Add(time.Hour)
	run()
	run()
	var stop followup.Stopper = service
	for _, target := range []int64{1, 2} {
		lines, err := stop.Pending(ctx, target)
		if err != nil || len(lines) != 2 {
			t.Fatalf("方向 %d 的采集/每日任务：%v，%v", target, lines, err)
		}
	}
	if err := stop.Stop(ctx, 1); err != nil {
		t.Fatal(err)
	}
	if taskID, err := refresh.Refresh(ctx, 1); taskID != 0 || err != nil {
		t.Fatalf("停止方向仍接受刷新：%d，%v", taskID, err)
	}
	stopped, err := stop.Pending(ctx, 1)
	if err != nil || len(stopped) != 0 {
		t.Fatalf("停止方向残留：%v，%v", stopped, err)
	}
	kept, err := stop.Pending(ctx, 2)
	if err != nil || len(kept) != 2 {
		t.Fatalf("停止波及其他方向：%v，%v", kept, err)
	}
}

func TestAssistantAnswerUsesOnlyCurrentTurnCitations(t *testing.T) {
	ctx := t.Context()
	db := openDB(t)
	queue := tasks.New(db, tasks.Options{})
	service := library.New(library.Deps{DB: db, TestMode: true})
	model := caller{db: db, call: func(ctx context.Context, req llmcall.Request) (llmcall.Result, error) {
		if req.Call.TaskID == nil || req.Call.ConversationID == nil {
			return llmcall.Result{}, errors.New("缺少本轮编号")
		}
		for _, message := range req.Call.Messages {
			for _, part := range message.Parts {
				if part.ToolResult != nil {
					return llmcall.Result{Masked: llm.Message{Role: llm.RoleAssistant, Parts: []llm.Part{{Text: "已加入题库。"}}}}, nil
				}
			}
		}
		if err := db.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
			q := sqlitegen.New(tx)
			_, err := q.WebInsertCitation(ctx, sqlitegen.WebInsertCitationParams{
				Url: "https://example.org/reference", Excerpt: "测试引用。第二句。",
				Title:          sql.NullString{String: "队列文档", Valid: true},
				ConversationID: sql.NullInt64{Int64: *req.Call.ConversationID, Valid: true},
				TaskID:         sql.NullInt64{Int64: *req.Call.TaskID, Valid: true}, CreatedAt: time.Now().UnixMilli(),
			})
			return nil, err
		}); err != nil {
			return llmcall.Result{}, err
		}
		return llmcall.Result{Masked: llm.Message{Role: llm.RoleAssistant, Parts: []llm.Part{
			{ToolCall: &llm.ToolCall{ID: "answer", Name: "library.add_question", Arguments: `{
"text":"循环队列如何判空？","answer":"判断头尾索引是否相等。","kind":"basics","citation_ids":[1]}`}},
		}}}, nil
	}}
	a, err := agent.New(agent.Deps{
		DB: db, Queue: queue, Caller: model, Compactor: compact.New(model, compact.Options{}),
		Proposals: proposals.New(proposals.Deps{DB: db}), Library: service,
	})
	if err != nil {
		t.Fatal(err)
	}
	conversation, err := a.Create(ctx, "题库")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := a.Send(ctx, conversation.ID, agent.SendRequest{
		ClientID: "test-answer", Mode: agent.SendMessage, Text: "请把本轮答疑加入题库。",
	}); err != nil {
		t.Fatal(err)
	}
	if ran, err := queue.RunOne(ctx); !ran || err != nil {
		t.Fatalf("助手答疑工具：%t，%v", ran, err)
	}
	detail, err := service.Question(ctx, 1)
	if err != nil || detail.Origin != library.OriginAnswer || len(detail.Sources) != 1 ||
		detail.Sources[0] != "https://example.org/reference" || detail.Answer == "" ||
		detail.SourceInfo[0].Title != "队列文档" || detail.SourceInfo[0].Summary != "测试引用。" ||
		detail.LatestSourceAt == nil {
		t.Fatalf("答疑题目来源：%+v，%v", detail, err)
	}
	if _, err := service.AddAnswer(ctx, library.AnswerInput{
		ConversationID: conversation.ID, TurnTaskID: 999, CitationIDs: []int64{1},
		Kind: "basics", Text: "循环队列如何判空？", Answer: "判断头尾索引。",
	}); err == nil {
		t.Fatal("接受了其他轮的引用")
	}

	manual := library.QuestionInput{
		Kind: "coding", Text: "反转链表", Answer: "迭代实现",
		Sources: []string{"https://example.org/exercise"},
	}
	manualID, err := service.AddQuestion(ctx, manual)
	if err != nil {
		t.Fatal(err)
	}
	manual.Answer = "双指针解法"
	if err := service.UpdateQuestion(ctx, manualID, manual); err != nil {
		t.Fatal(err)
	}
	got, err := service.ListQuestions(ctx, library.QuestionFilter{Kind: "coding", Limit: 1})
	if err != nil || len(got) != 1 || got[0].Origin != library.OriginManual ||
		got[0].Answer != manual.Answer || !slices.Equal(got[0].Sources, manual.Sources) {
		t.Fatalf("手写代码题增改查：%+v，%v", got, err)
	}
	groups, err := service.QuestionGroups(ctx)
	if err != nil || len(groups) != 4 || groups[1].Count != 1 || groups[2].Count != 1 {
		t.Fatalf("分类计数：%+v，%v", groups, err)
	}
	if err := service.DeleteQuestion(ctx, manualID); err != nil {
		t.Fatal(err)
	}
	if _, err := service.Question(ctx, manualID); err == nil {
		t.Fatal("手写代码题未删除")
	}
}
