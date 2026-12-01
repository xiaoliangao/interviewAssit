package interview

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"cv/internal/applications"
	"cv/internal/core/llmcall"
	"cv/internal/core/proposals"
	"cv/internal/followup"
	"cv/internal/jobs"
	"cv/internal/library"
	"cv/internal/llm"
	"cv/internal/llm/redact"
	"cv/internal/profile"
	"cv/internal/store"
	"cv/internal/tasks"
	"cv/internal/web"
)

type callerFunc func(context.Context, llmcall.Request) (llmcall.Result, error)

func (f callerFunc) Call(ctx context.Context, req llmcall.Request) (llmcall.Result, error) {
	return f(ctx, req)
}

func (callerFunc) Session(context.Context, redact.Scope) (*redact.Session, error) {
	return nil, errors.New("测试走假模型调用")
}

type fakeJobs struct{}

func (fakeJobs) Get(_ context.Context, id int64) (jobs.JobView, error) {
	return jobs.JobView{Job: jobs.Job{ID: id, CompanyID: 1, Company: "示例公司", Title: "后端开发"}, JD: "后端服务"}, nil
}

type fakeLibrary struct{ weak []int64 }

func (*fakeLibrary) Refresh(context.Context, int64) (int64, error) { return 0, nil }
func (*fakeLibrary) Questions(context.Context, int64, int) ([]followup.Question, error) {
	return []followup.Question{{ID: 7, Text: "如何验证 Redis 缓存方案？", Mentions: 6, Sources: []string{"https://redis.io/docs/"}}}, nil
}
func (l *fakeLibrary) MarkWeak(_ context.Context, ids []int64) error {
	l.weak = append(l.weak, ids...)
	return nil
}

type fakeSearch struct {
	mu      sync.Mutex
	queries []string
}

func (f *fakeSearch) Search(_ context.Context, query string, _ web.SearchOptions) (web.Results, error) {
	f.mu.Lock()
	f.queries = append(f.queries, query)
	f.mu.Unlock()
	host := "https://redis.io/"
	if query == "Kafka" {
		host = "https://kafka.apache.org/"
	}
	return web.Results{Items: []web.SearchItem{{Title: query + " 文档", URL: host, Snippet: "技术资料"}}}, nil
}

func (*fakeSearch) Fetch(_ context.Context, raw string) (web.Page, error) {
	return web.Page{URL: raw, Text: "技术原理与验证结果"}, nil
}

type harness struct {
	db      *store.DB
	queue   *tasks.Queue
	cards   *proposals.Service
	service *Service
	library *fakeLibrary
	now     atomic.Int64
}

func makeHarness(t *testing.T, caller callerFunc, search Search) *harness {
	t.Helper()
	ctx := t.Context()
	db, err := store.Open(ctx, t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	if err := db.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		_, err := tx.ExecContext(ctx, `
INSERT INTO targets (id,name,job_type,created_at,updated_at) VALUES (1,'后端','campus',1,1),(2,'2026 暑期实习','intern',1,1);
INSERT INTO companies (id,name,updated_at) VALUES (1,'示例公司',1);
INSERT INTO jobs (id,platform,external_id,company_id,title,jd_text,dedupe_key,fetched_at,created_at,updated_at)
VALUES (1,'boss','current',1,'后端开发','后端服务','a',1,1,1),
       (2,'boss','previous',1,'后端实习','后端基础','b',1,1,1),
       (3,'boss','platform',1,'平台开发','平台服务','c',1,1,1);
INSERT INTO applications (id,job_id,target_id,channel,status,applied_at,created_at,updated_at)
VALUES (1,1,1,'boss','interviewing',200,180,200),(2,2,2,'boss','applied',100,80,100),(3,3,1,'boss','assessment',300,280,300);
INSERT INTO resume_versions (id,target_id,kind,title,content,created_at,updated_at)
VALUES (1,1,'master','主简历','{"schema":1,"claim_ids":[5,7,9]}',1,1);
INSERT INTO experiences (id,kind,title,org,period,created_at,updated_at)
VALUES (1,'project','金丝雀内部项目',NULL,'2025.06–2025.09',1,1),
       (2,'work','服务测试',NULL,'2025.01',1,1),
       (3,'education','软件','金丝雀学校','2023.01',1,1);
INSERT INTO claims (id,code,experience_id,text,involvement,status,created_at,updated_at)
VALUES (5,'E05',1,'参与 Redis 压测 3k QPS','member','confirmed',1,1),
       (7,'E07',2,'参与服务回切，p99 下降到 15ms','member','confirmed',1,1),
       (9,'E09',3,'完成编程课程','member','confirmed',1,1);
INSERT INTO claim_sources (claim_id,kind,ref,excerpt,created_at)
VALUES (5,'github','example-commit','压测 3k QPS',1),(7,'upload','attachment:2','p99 下降到 15ms',1);
INSERT INTO interviews (id,application_id,kind,round,scheduled_at,duration_s,created_at,updated_at,meta)
VALUES (30,1,'real','第一轮',1800000600000,3600,1,1,'{"format":"视频面试"}'),
       (31,1,'assessment','测评',1800001200000,1800,1,1,NULL);
INSERT INTO application_briefs (application_id,content,model,prompt_version,updated_at)
VALUES (1,'{"library":{"summary":"题库内容"}}','library','v1',1);`)
		return nil, err
	}); err != nil {
		t.Fatal(err)
	}
	h := &harness{db: db, library: &fakeLibrary{}}
	h.now.Store(1_800_000_000_000)
	now := func() time.Time { return time.UnixMilli(h.now.Load()) }
	h.queue = tasks.New(db, tasks.Options{Now: now, Probe: func(context.Context) bool { return true }})
	h.cards = proposals.New(proposals.Deps{DB: db, Queue: h.queue, Now: now})
	service, err := New(Deps{DB: db, Queue: h.queue, Caller: caller, Proposals: h.cards,
		Apps:    applications.New(applications.Deps{DB: db, Now: now}),
		Profile: profile.New(profile.Deps{DB: db, Now: now}), Jobs: fakeJobs{}, Library: h.library, Now: now, Search: search})
	if err != nil {
		t.Fatal(err)
	}
	h.service = service
	t.Cleanup(service.Close)
	for kind, handler := range service.CardHandlers() {
		if err := h.cards.Register(kind, handler); err != nil {
			t.Fatal(err)
		}
	}
	return h
}

func (h *harness) saveSnapshot(t *testing.T, application int64, origin, text string) int64 {
	t.Helper()
	row, err := h.db.SaveSnapshot(t.Context(), store.SnapshotInput{ApplicationID: application, Kind: "resume",
		Origin: origin, Body: []byte(text), RedactedText: []byte(text)})
	if err != nil {
		t.Fatal(err)
	}
	return row.ID
}

func requireTask(t *testing.T, h *harness) {
	t.Helper()
	if ran, err := h.queue.RunOne(t.Context()); err != nil || !ran {
		t.Fatalf("task ran = %v, err = %v", ran, err)
	}
}

func modelJSON(output string) llmcall.Result {
	return llmcall.Result{JSON: json.RawMessage(output), Model: llm.ModelRef{Provider: "fixture", Model: "script"}}
}

func TestBriefSourcesConsistencyAndRecap(t *testing.T) {
	ctx := t.Context()
	h := makeHarness(t, func(_ context.Context, req llmcall.Request) (llmcall.Result, error) {
		if req.Call.Task != llm.TaskBrief || req.Call.OutputSchema == nil {
			t.Fatalf("brief request = %+v", req.Call)
		}
		if strings.Contains(req.Call.Messages[0].Parts[0].Text, "分阶段增加并发") {
			t.Fatal("备面简报收到了能力评级专用的真实回答")
		}
		return modelJSON(`{"deep_dives":[{"claim_code":"E05","question":"怎样压测？","why":"岗位需要"},{"claim_code":"E09","question":"课程是什么？","why":"简历核对"},{"claim_code":"E99","question":"不存在的要点","why":"丢弃"}]}`), nil
	}, nil)

	old := h.saveSnapshot(t, 2, "uploaded", "E05 2025.05 负责 Redis 压测 2k QPS")
	h.saveSnapshot(t, 1, "uploaded", "E05 2025.06 负责 Redis 压测 2k QPS")
	current := h.saveSnapshot(t, 1, "uploaded", "E05 2025.07 参与 Redis 压测 3k QPS，峰值 4k QPS\nE07 参与服务回切，p99 下降到 15ms")
	if err := h.service.SaveRecap(ctx, 30, followup.Recap{Asked: []string{"如何压测？"}, Revealed: "下一轮看验证",
		Answers: []followup.RecapAnswer{{AskedIndex: 0, Answer: "分阶段增加并发"}}}); err != nil {
		t.Fatal(err)
	}
	if recap, err := h.service.Recap(ctx, 30); err != nil || recap == nil || len(recap.Answers) != 1 || recap.Answers[0].Answer != "分阶段增加并发" {
		t.Fatalf("速记补录的答法未保存：%+v，%v", recap, err)
	}
	dispatch := func(application int64) *Brief {
		t.Helper()
		if _, err := h.service.EnqueueBrief(ctx, application, nil); err != nil {
			t.Fatal(err)
		}
		requireTask(t, h)
		brief, err := h.service.Brief(ctx, application)
		if err != nil || brief == nil {
			t.Fatalf("brief = %+v, err = %v", brief, err)
		}
		return brief
	}
	brief := dispatch(1)
	if brief.Source.Kind != SourceApplication || brief.Source.SnapshotID != current ||
		len(brief.DeepDives) != 1 || brief.DeepDives[0].ClaimCode != "E05" ||
		len(brief.PriorRounds) != 1 || brief.PriorRounds[0].Recap.Revealed != "下一轮看验证" || len(brief.Questions) != 1 {
		t.Fatalf("brief = %+v", brief)
	}
	for _, check := range []struct {
		number string
		backed bool
	}{{"3k QPS", true}, {"4k QPS", false}, {"15ms", true}} {
		if !slices.ContainsFunc(brief.Numbers, func(n NumberCheck) bool {
			return n.Number == check.number && n.Backed == check.backed && n.ClaimCode != ""
		}) {
			t.Errorf("number %#v missing from %+v", check, brief.Numbers)
		}
	}
	if len(brief.Consistency) != 4 {
		t.Fatalf("differences = %+v", brief.Consistency)
	}
	for i, kind := range []string{"number", "role", "time", "added"} {
		d := brief.Consistency[i]
		if d.Kind != kind || d.PreviousSource.SnapshotID != old ||
			d.PreviousSource.CreatedAt <= 0 || d.PreviousTarget != "2026 暑期实习" || len(d.CurrentRanges) == 0 {
			t.Fatalf("difference %s = %+v", kind, d)
		}
	}
	if err := h.db.ReadTx(ctx, func(tx *sql.Tx) error {
		var library string
		if err := tx.QueryRow("SELECT json_extract(content,'$.library.summary') FROM application_briefs WHERE application_id=1").Scan(&library); err != nil {
			return err
		}
		if library != "题库内容" {
			t.Errorf("shared library = %q", library)
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}

	if master := dispatch(3); master.Source.Kind != SourceMaster || master.Source.Notice != "没有投递快照，按主简历" {
		t.Fatalf("master = %+v", master)
	}
	platform := h.saveSnapshot(t, 3, "platform", "E05 Redis 压测 3k QPS")
	if brief := dispatch(3); brief.Source.Kind != SourcePlatform || brief.Source.SnapshotID != platform ||
		!strings.Contains(brief.Source.Notice, "BOSS 在线简历") {
		t.Fatalf("platform = %+v", brief)
	}
	slots, err := h.service.Upcoming(ctx, 1_800_000_900_000, 1_800_002_000_000)
	if err != nil || len(slots) != 2 || slots[0].Format != "视频面试" ||
		slots[1].Kind != "assessment" || slots[1].EndsAt == nil || slots[1].Format != "" {
		t.Fatalf("upcoming = %+v, err = %v", slots, err)
	}
	recap, err := h.service.Recap(ctx, 30)
	if err != nil || recap == nil || len(recap.Asked) != 1 {
		t.Fatalf("recap = %+v, err = %v", recap, err)
	}
}

func emitScript(req llmcall.Request, lines ...string) error {
	for _, line := range lines {
		if err := req.Call.OnSentence(llm.Sentence{Attempt: 1, Text: line}); err != nil {
			return err
		}
	}
	return nil
}

func TestTextMockReviewAndPractice(t *testing.T) {
	var turns atomic.Int64
	search := &fakeSearch{}
	h := makeHarness(t, func(_ context.Context, req llmcall.Request) (llmcall.Result, error) {
		switch req.Call.PromptVersion {
		case "question-pool-v1":
			return modelJSON(`[{"index":1,"text":"公开资料中如何验证延迟？"}]`), nil
		case "turn-evidence-v1":
			return modelJSON(`{"guidance":"追问验证方式"}`), nil
		case "interviewer-v1":
			if req.Gate != nil {
				t.Error("interviewer passed a resume gate")
			}
			switch turns.Add(1) {
			case 1:
				return llmcall.Result{}, emitScript(req, "【E05 new 7】\n", "你怎样验证 Redis 方案？")
			case 2:
				return llmcall.Result{}, emitScript(req, "【E07 new 0】\n", "具体怎样回切？")
			case 3:
				return llmcall.Result{}, emitScript(req, "【- finish 0】\n", "谢谢，本场到这里。")
			case 4:
				return llmcall.Result{}, emitScript(req, "【E05 new 0】\n", "你怎样验证 Redis 方案？")
			default:
				return llmcall.Result{}, emitScript(req, "【- finish 0】\n", "练习结束。")
			}
		case "debrief-v2":
			return modelJSON(`{
				"experiences":[{"experience_id":1,"status":"回答含糊","gap":"没有说明压测时长"},{"experience_id":2,"status":"回答清晰","gap":""}],
				"questions":[{"index":0,"gap":"没有说明压测时长","weak":true,"answer_verdict":"unassessed","answer_quote":""},{"index":1,"gap":"","weak":false,"answer_verdict":"unassessed","answer_quote":""}],
				"facts":[{"claim_code":"E05","title":"峰值吞吐","quote":"峰值测到了 4k QPS"},{"claim_code":"E05","title":"捏造的数字","quote":"9k QPS"}]
			}`), nil
		default:
			return llmcall.Result{}, errors.New("unexpected model request")
		}
	}, search)
	h.saveSnapshot(t, 1, "uploaded", "金丝雀甲 金丝雀学校 金丝雀内部项目 CanaryInternal\nE05 参与 Redis 压测 3k QPS\nE07 参与服务回切，p99 下降到 15ms\nE09 完成编程课程")
	ctx := t.Context()
	applicationID := int64(1)
	id, err := h.service.Prepare(ctx, followup.MockOptions{Mode: "text", ApplicationID: &applicationID})
	if err != nil {
		t.Fatal(err)
	}
	search.mu.Lock()
	queries := slices.Clone(search.queries)
	search.mu.Unlock()
	if !slices.Contains(queries, "Redis") || !slices.Contains(queries, "示例公司") {
		t.Fatalf("search queries = %v", queries)
	}
	for _, query := range queries {
		if strings.Contains(query, "金丝雀") || strings.Contains(query, "CanaryInternal") {
			t.Fatalf("query used private data: %q", query)
		}
	}
	row, err := h.service.row(ctx, id)
	if err != nil {
		t.Fatal(err)
	}
	state, err := mock(row)
	if err != nil || !slices.ContainsFunc(state.Pool, func(q PoolQuestion) bool {
		return q.Text == "公开资料中如何验证延迟？" && len(q.Sources) == 1 && sourceURL(q.Sources[0])
	}) {
		t.Fatalf("pool = %+v, err = %v", state.Pool, err)
	}
	var spoke []string
	emit := func(s followup.Sentence) error { spoke = append(spoke, s.Text); return nil }
	for i, answer := range []string{"", "峰值测到了 4k QPS。", "先切灰度再回读。"} {
		res, err := h.service.Turn(ctx, id, followup.Answer{Text: answer}, emit)
		if err != nil || res.Done != (i == 2) {
			t.Fatalf("turn = %+v, err = %v", res, err)
		}
	}
	if err := h.service.End(ctx, id, "finished"); err != nil {
		t.Fatal(err)
	}
	if err := h.service.End(ctx, id, "finished"); err != nil {
		t.Fatal(err)
	}
	requireTask(t, h)
	if more, err := h.queue.RunOne(ctx); err != nil || more {
		t.Fatalf("End twice enqueued second task = %v, %v", more, err)
	}
	review, err := h.service.Review(ctx, id)
	if err != nil || review == nil {
		t.Fatalf("review = %+v, err = %v", review, err)
	}
	if len(review.Experiences) != 3 || review.Experiences[0].Status != ReviewVague ||
		review.Experiences[1].Status != ReviewClear || review.Experiences[2].Status != ReviewUnasked {
		t.Fatalf("experience review = %+v", review.Experiences)
	}
	if len(review.Questions) != 2 || review.Questions[0].Answer != "峰值测到了 4k QPS。" ||
		review.Questions[0].Gap == "" || !slices.Equal(h.library.weak, []int64{7}) ||
		len(review.Facts) != 1 || review.Facts[0].Quote != "峰值测到了 4k QPS" || review.ProposalID == 0 {
		t.Fatalf("review = %+v; weak = %v", review, h.library.weak)
	}
	card, err := h.cards.Get(ctx, review.ProposalID)
	if err != nil || card.Kind != CardClaim {
		t.Fatalf("card = %+v, err = %v", card, err)
	}
	checkClaimCount := func(want int64) {
		t.Helper()
		if err := h.db.ReadTx(ctx, func(tx *sql.Tx) error {
			var count int64
			if err := tx.QueryRow(`SELECT count(*) FROM claim_sources WHERE kind='mock' AND excerpt='峰值测到了 4k QPS' AND ref=?`, fmt.Sprintf("interview:%d", id)).Scan(&count); err != nil {
				return err
			}
			if count != want {
				t.Errorf("new claim count %d, want %d", count, want)
			}
			return nil
		}); err != nil {
			t.Fatal(err)
		}
	}
	checkClaimCount(0)
	if approved, err := h.cards.Approve(ctx, review.ProposalID, proposals.Approval{UpdatedAt: card.UpdatedAt}); err != nil || approved.Status != "done" {
		t.Fatalf("approve = %+v, err = %v", approved, err)
	}
	checkClaimCount(1)
	transcript, err := h.service.Transcript(ctx, id)
	if err != nil || len(transcript.Lines) != 5 || transcript.Lines[0].Speaker != "interviewer" ||
		transcript.Lines[1].Speaker != "candidate" || transcript.Lines[1].StartMs <= 0 || transcript.Lines[1].EndMs < transcript.Lines[1].StartMs {
		t.Fatalf("transcript = %+v, err = %v", transcript, err)
	}
	info, err := os.Stat(filepath.Join(h.db.Layout.Transcripts, transcriptName(id)))
	if err != nil || info.Mode().Perm() != 0600 {
		t.Fatalf("transcript file = %v, err = %v", info, err)
	}
	id, err = h.service.Practice(ctx, id, 0, followup.MockOptions{Mode: "text"})
	if err != nil {
		t.Fatal(err)
	}
	spoke = nil
	if _, err := h.service.Turn(ctx, id, followup.Answer{}, emit); err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(spoke, []string{review.Questions[0].Question}) {
		t.Fatalf("practice asked %v", spoke)
	}
	if result, err := h.service.Turn(ctx, id, followup.Answer{Text: "我重新验证了。"}, emit); err != nil || !result.Done {
		t.Fatalf("practice ending = %+v, err = %v", result, err)
	}
}

func TestVoiceInterruptionAndPartialFallback(t *testing.T) {
	var calls atomic.Int64
	h := makeHarness(t, func(ctx context.Context, req llmcall.Request) (llmcall.Result, error) {
		if req.Call.PromptVersion != "interviewer-v1" {
			return modelJSON(`{"guidance":"继续问"}`), nil
		}
		n := calls.Add(1)
		err := emitScript(req, "【E05 new 0】\n", "第一句。", "第二句。")
		if n == 2 {
			return llmcall.Result{}, ctx.Err()
		}
		return llmcall.Result{}, err
	}, nil)
	ctx := t.Context()
	id, err := h.service.Prepare(ctx, followup.MockOptions{Mode: "voice"})
	if err != nil {
		t.Fatal(err)
	}
	partial, err := h.service.Turn(ctx, id, followup.Answer{Text: "临时转写", Partial: true}, func(s followup.Sentence) error {
		return h.service.Played(ctx, id, s.Turn, s.Index, 10, 12)
	})
	if err != nil || partial.Done {
		t.Fatalf("partial = %+v, err = %v", partial, err)
	}
	interrupted, stop := context.WithCancel(ctx)
	var alreadyPlayed followup.Sentence
	res, err := h.service.Turn(interrupted, id, followup.Answer{Text: "被打断的正式回答"}, func(s followup.Sentence) error {
		if s.Index == 0 {
			alreadyPlayed = s
		} else {
			stop()
		}
		return nil
	})
	stop()
	if !errors.Is(err, context.Canceled) || res.Done || alreadyPlayed.Text != "第一句。" {
		t.Fatalf("interrupted = %+v, played = %+v, err = %v", res, alreadyPlayed, err)
	}
	if err := h.service.Played(ctx, id, alreadyPlayed.Turn, alreadyPlayed.Index, 20, 24); err != nil {
		t.Fatal(err)
	}
	if err := h.service.Played(ctx, id, alreadyPlayed.Turn, alreadyPlayed.Index, 20, 24); err != nil {
		t.Fatal(err)
	}
	transcript, err := h.service.Transcript(ctx, id)
	if err != nil || len(transcript.Lines) != 1 || transcript.Lines[0].Text != "第一句。" || transcript.Lines[0].StartMs != 20 {
		t.Fatalf("played-only transcript = %+v, err = %v", transcript, err)
	}
	if err := h.service.SwitchToText(ctx, id); err != nil {
		t.Fatal(err)
	}
	res, err = h.service.Turn(ctx, id, followup.Answer{Text: "重新提交正式回答。"}, nil)
	if err != nil || res.Done || res.Reason != "" {
		t.Fatalf("text fallback = %+v, err = %v", res, err)
	}
	transcript, err = h.service.Transcript(ctx, id)
	if err != nil || len(transcript.Lines) != 4 || transcript.Lines[1].Text != "重新提交正式回答。" {
		t.Fatalf("fallback transcript = %+v, err = %v", transcript, err)
	}
	row, err := h.service.row(ctx, id)
	if err != nil {
		t.Fatal(err)
	}
	state, err := mock(row)
	if err != nil || state.Options.Mode != "text" || row.Mode.String != "text" {
		t.Fatalf("mock state = %+v, db mode = %s, err = %v", state, row.Mode.String, err)
	}
	cov, err := h.service.Coverage(ctx, id)
	if err != nil || len(cov) == 0 || cov[0].State != "asking" || cov[0].Questions != 2 || cov[0].FollowUps != 1 {
		t.Fatalf("coverage = %+v, err = %v", cov, err)
	}
}

func TestFollowUpAndElapsedLimits(t *testing.T) {
	h := makeHarness(t, func(_ context.Context, req llmcall.Request) (llmcall.Result, error) {
		return llmcall.Result{}, emitScript(req, "【E05 new 0】\n", "如何验证？")
	}, nil)
	ctx := t.Context()
	id, err := h.service.Prepare(ctx, followup.MockOptions{MaxMinutes: 1})
	if err != nil {
		t.Fatal(err)
	}
	for range 5 {
		if res, err := h.service.Turn(ctx, id, followup.Answer{}, nil); err != nil || res.Done {
			t.Fatalf("before follow-up limit = %+v, %v", res, err)
		}
	}
	if _, err := h.service.Turn(ctx, id, followup.Answer{}, func(followup.Sentence) error {
		t.Error("capped question was emitted")
		return nil
	}); err == nil {
		t.Fatal("same experience accepted more than four follow-ups")
	}
	cov, err := h.service.Coverage(ctx, id)
	if err != nil || len(cov) == 0 || cov[0].State != "asking" || cov[0].Questions != 5 || cov[0].FollowUps != 4 {
		t.Fatalf("coverage = %+v, %v", cov, err)
	}
	h.now.Add(60_000)
	res, err := h.service.Turn(ctx, id, followup.Answer{}, nil)
	if err != nil || !res.Done || res.Reason != "time_limit" {
		t.Fatalf("time limit = %+v, %v", res, err)
	}
}

func TestFrozenTypstUsesPrintedLine(t *testing.T) {
	h := makeHarness(t, func(_ context.Context, _ llmcall.Request) (llmcall.Result, error) {
		return llmcall.Result{}, nil
	}, nil)
	ctx := t.Context()
	doc := `{"name":"金丝雀甲","work":[{"title":"示例经历","start":"2025.01","end":"2025.09","items":[{"parts":[{"text":"曾用 Redis 做回放 4k QPS","uri":"cv://item/E05/0"}]}]}]}`
	quoted, err := json.Marshal(doc)
	if err != nil {
		t.Fatal(err)
	}
	typst := "#let data = json(bytes(" + string(quoted) + "))\n#let preview=false"
	row, err := h.db.SaveSnapshot(ctx, store.SnapshotInput{ApplicationID: 1, Kind: "resume", Body: []byte("%PDF-demo"),
		TypstSource: []byte(typst), RedactedText: []byte("这里没有要点编号")})
	if err != nil {
		t.Fatal(err)
	}
	m, err := h.service.loadMaterial(ctx, 1, nil)
	if err != nil || m.Source.SnapshotID != row.ID || len(m.Lines) != 1 ||
		m.Lines[0].Code != "E05" || m.Lines[0].Text != "曾用 Redis 做回放 4k QPS" ||
		m.Lines[0].Period != "2025.01–2025.09" || strings.Contains(m.Text, "金丝雀甲") {
		t.Fatalf("frozen material = %+v, err = %v", m, err)
	}
}

func TestAnswerResearchAndEvidenceDoNotBlockTurn(t *testing.T) {
	var calls atomic.Int64
	evalStarted := make(chan struct{})
	releaseEval := make(chan struct{})
	search := &fakeSearch{}
	h := makeHarness(t, func(ctx context.Context, req llmcall.Request) (llmcall.Result, error) {
		switch req.Call.PromptVersion {
		case "question-pool-v1":
			return modelJSON(`[{"index":1,"text":"结合公开资料怎样验证吞吐？"}]`), nil
		case "turn-evidence-v1":
			close(evalStarted)
			select {
			case <-releaseEval:
				return modelJSON(`{"guidance":"继续核对生产者确认机制"}`), nil
			case <-ctx.Done():
				return llmcall.Result{}, ctx.Err()
			}
		default:
			if calls.Add(1) == 4 && !strings.Contains(req.Call.Messages[0].Parts[0].Text, "继续核对生产者确认机制") {
				t.Error("next turn did not read available evidence")
			}
			return llmcall.Result{}, emitScript(req, "【E05 new 0】\n", "如何验证？")
		}
	}, search)
	var release sync.Once
	defer release.Do(func() { close(releaseEval) })
	ctx, cancel := context.WithTimeout(t.Context(), 3*time.Second)
	defer cancel()
	id, err := h.service.Prepare(ctx, followup.MockOptions{})
	if err != nil {
		t.Fatal(err)
	}
	for _, answer := range []string{"", "我改用 Kafka。", ""} {
		if _, err := h.service.Turn(ctx, id, followup.Answer{Text: answer}, nil); err != nil {
			t.Fatal(err)
		}
	}
	select {
	case <-evalStarted:
	case <-ctx.Done():
		t.Fatal("answer evidence call was not launched")
	}
	release.Do(func() { close(releaseEval) })
	ticker := time.NewTicker(10 * time.Millisecond)
	defer ticker.Stop()
	for {
		row, err := h.service.row(ctx, id)
		if err != nil {
			t.Fatal(err)
		}
		state, err := mock(row)
		if err != nil {
			t.Fatal(err)
		}
		if state.Guidance != "" && slices.ContainsFunc(state.Pool, func(q PoolQuestion) bool { return q.Technology == "Kafka" }) {
			break
		}
		select {
		case <-ticker.C:
		case <-ctx.Done():
			t.Fatal("background evidence or Kafka question was not saved")
		}
	}
	if _, err := h.service.Turn(ctx, id, followup.Answer{}, nil); err != nil {
		t.Fatal(err)
	}
}

func TestEndWaitsForBackgroundAssessment(t *testing.T) {
	started := make(chan struct{})
	done := make(chan struct{})
	h := makeHarness(t, func(ctx context.Context, req llmcall.Request) (llmcall.Result, error) {
		if req.Call.PromptVersion == "turn-evidence-v1" {
			close(started)
			<-ctx.Done()
			close(done)
			return llmcall.Result{}, ctx.Err()
		}
		return llmcall.Result{}, emitScript(req, "【E05 new 0】\n", "怎样验证？")
	}, nil)
	ctx, cancel := context.WithTimeout(t.Context(), 3*time.Second)
	defer cancel()
	id, err := h.service.Prepare(ctx, followup.MockOptions{})
	if err != nil {
		t.Fatal(err)
	}
	for _, answer := range []string{"", "在本机回放验证。"} {
		if _, err := h.service.Turn(ctx, id, followup.Answer{Text: answer}, nil); err != nil {
			t.Fatal(err)
		}
	}
	select {
	case <-started:
	case <-ctx.Done():
		t.Fatal("assessment did not start")
	}
	if err := h.service.End(ctx, id, "finished"); err != nil {
		t.Fatal(err)
	}
	row, err := h.service.row(ctx, id)
	if err != nil {
		t.Fatal(err)
	}
	if !row.EndedAt.Valid {
		t.Fatalf("面试缺少结束时间：%+v", row)
	}
	select {
	case <-done:
	default:
		t.Fatal("结束时未等待后台证据评估退出")
	}
}

func TestPracticeQuestion(t *testing.T) {
	h := makeHarness(t, func(_ context.Context, req llmcall.Request) (llmcall.Result, error) {
		if req.Call.Task != llm.TaskDebrief {
			t.Fatalf("practice asked the model for a question: %s", req.Call.Task)
		}
		return modelJSON(`{"experiences":[],"questions":[{"index":0,"gap":"缺少验证方法","weak":true,"answer_verdict":"unassessed","answer_quote":""}],"facts":[]}`), nil
	}, nil)
	ctx := t.Context()
	questions := library.New(library.Deps{DB: h.db})
	h.service.deps.Library = questions
	questionText := "如何验证缓存一致性？  请举例。\n怎样复现旧读？"
	questionID, err := questions.AddQuestion(ctx, library.QuestionInput{
		ApplicationID: 1, Kind: "basics", Text: questionText, Claims: []string{"E05"},
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := h.service.PracticeQuestion(ctx, 2, questionID, followup.MockOptions{}); err == nil {
		t.Fatal("accepted a question from a different application")
	}
	if _, err := h.service.PracticeQuestion(ctx, 0, questionID+1, followup.MockOptions{}); err == nil {
		t.Fatal("accepted an unknown question")
	}

	var voiceID, textID int64
	for _, tc := range []struct {
		application int64
		mode        string
		id          *int64
	}{{1, "voice", &voiceID}, {0, "text", &textID}} {
		unusedAppID := int64(2)
		id, err := h.service.PracticeQuestion(ctx, tc.application, questionID, followup.MockOptions{
			Mode: tc.mode, ApplicationID: &unusedAppID,
		})
		if err != nil {
			t.Fatal(err)
		}
		*tc.id = id
		firstTime := h.now.Add(100)
		var heard []string
		emit := func(sentence followup.Sentence) error {
			heard = append(heard, sentence.Text)
			if tc.mode == "voice" {
				return h.service.Played(ctx, id, sentence.Turn, sentence.Index, firstTime, firstTime+1)
			}
			return nil
		}
		if opened, err := h.service.Turn(ctx, id, followup.Answer{}, emit); err != nil || opened.Done {
			t.Fatalf("%s opening = %+v, err = %v", tc.mode, opened, err)
		}
		if !slices.Equal(heard, []string{questionText}) {
			t.Fatalf("%s question = %q, want %q", tc.mode, heard, questionText)
		}
		finished, err := h.service.Turn(ctx, id, followup.Answer{Text: "安排并发读写。"}, emit)
		if err != nil || !finished.Done || finished.Reason != "finished" ||
			!slices.Equal(heard, []string{questionText, "谢谢，这道题练习完毕。"}) {
			t.Fatalf("%s result = %+v, spoken = %q, err = %v", tc.mode, finished, heard, err)
		}
		if err := h.service.End(ctx, id, finished.Reason); err != nil {
			t.Fatal(err)
		}
		requireTask(t, h)
		review, err := h.service.Review(ctx, id)
		if err != nil || review == nil || len(review.Questions) != 1 {
			t.Fatalf("%s review = %+v, err = %v", tc.mode, review, err)
		}
		q := review.Questions[0]
		if q.Question != questionText || q.LibraryID != questionID || q.ClaimCode != "E05" {
			t.Fatalf("%s review question = %+v", tc.mode, q)
		}
	}

	h.now.Add(100)
	normalID, err := h.service.Prepare(ctx, followup.MockOptions{})
	if err != nil {
		t.Fatal(err)
	}
	records, err := h.service.Mocks(ctx)
	if err != nil || len(records) != 3 {
		t.Fatalf("records = %+v, err = %v", records, err)
	}
	normal, text, voice := records[0], records[1], records[2]
	if normal.ID != normalID || normal.Practice || normal.Questions != 0 || normal.StartedAt != h.now.Load() || normal.EndedAt != nil {
		t.Fatalf("unopened mock = %+v", normal)
	}
	if text.ID != textID || text.ApplicationID != nil || text.Mode != "text" || voice.ID != voiceID ||
		voice.ApplicationID == nil || *voice.ApplicationID != 1 || voice.Company != "示例公司" ||
		voice.JobTitle != "后端开发" || voice.Mode != "voice" {
		t.Fatalf("practice records = %+v", records[1:])
	}
	for _, record := range records[1:] {
		if !record.Practice || record.Questions != 1 || record.EndedAt == nil || *record.EndedAt < record.StartedAt {
			t.Fatalf("practice summary = %+v", record)
		}
	}
}
