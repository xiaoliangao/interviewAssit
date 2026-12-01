package applications

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"cv/internal/apply"
	"cv/internal/core/llmcall"
	"cv/internal/core/proposals"
	"cv/internal/intake"
	"cv/internal/jobs"
	"cv/internal/llm"
	"cv/internal/llm/redact"
	"cv/internal/profile"
	"cv/internal/resume"
	"cv/internal/secrets"
	"cv/internal/store"
	"cv/internal/tasks"
	"cv/internal/web"
)

type fixture struct {
	db      *store.DB
	s       *Service
	cards   *proposals.Service
	queue   *tasks.Queue
	profile *profile.Service
	jobs    *jobs.Service
	now     *time.Time
}

func newFixture(t *testing.T) fixture {
	t.Helper()
	db, err := store.Open(t.Context(), t.TempDir())
	must(t, err)
	t.Cleanup(func() { _ = db.Close() })
	clock := time.Date(2026, 11, 30, 9, 0, 0, 0, time.FixedZone("本机时区", 8*3600))
	now := func() time.Time { return clock }
	q := tasks.New(db, tasks.Options{Now: now})
	cards := proposals.New(proposals.Deps{DB: db, Queue: q, Now: now})
	p := profile.New(profile.Deps{DB: db, Now: now})
	j := jobs.New(jobs.Deps{DB: db, Queue: q, Now: now})
	s := New(Deps{DB: db, Now: now, Queue: q, Profile: p, Jobs: j, Proposals: cards})
	for kind, handler := range s.CardHandlers() {
		must(t, cards.Register(kind, handler))
	}
	return fixture{db, s, cards, q, p, j, &clock}
}

func must(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

func writeSQL(t *testing.T, db *store.DB, query string, args ...any) {
	t.Helper()
	must(t, db.Write(t.Context(), func(tx *sql.Tx) ([]store.Change, error) {
		_, err := tx.ExecContext(t.Context(), query, args...)
		return nil, err
	}))
}

func (f fixture) targetAndJob(t *testing.T) (profile.Target, int64) {
	t.Helper()
	target, err := f.profile.CreateTarget(t.Context(), "后端", profile.Campus)
	must(t, err)
	result, err := f.jobs.Upsert(t.Context(), []jobs.Posting{
		{Company: "示例公司", Title: "后端工程师", JD: "维护 API", Platform: jobs.PlatformManual, ExternalID: "seed"},
	})
	must(t, err)
	return target, result.Added[0]
}

func TestTransitionMatrix(t *testing.T) {
	const (
		draft      = apply.StatusDraft
		greeted    = apply.StatusGreeted
		applied    = apply.StatusApplied
		assessment = apply.StatusAssessment
		interview  = apply.StatusInterviewing
		intent     = apply.StatusIntent
		offer      = apply.StatusOffer
		accepted   = apply.StatusAccepted
		declined   = apply.StatusDeclined
		rejected   = apply.StatusRejected
		closed     = apply.StatusClosed
	)
	cases := []struct {
		from apply.Status
		next []apply.Status
	}{
		{draft, []apply.Status{greeted, applied}},
		{greeted, []apply.Status{applied, closed}},
		{applied, []apply.Status{assessment, interview, rejected, closed}},
		{assessment, []apply.Status{interview, rejected}},
		{interview, []apply.Status{assessment, intent, offer, rejected}},
		{intent, []apply.Status{offer, declined}},
		{offer, []apply.Status{accepted, declined}},
		{accepted, nil}, {declined, nil}, {rejected, []apply.Status{interview}}, {closed, nil},
	}
	f := newFixture(t)
	target, job := f.targetAndJob(t)
	ctx := t.Context()
	app, err := f.s.Ensure(ctx, job, target.ID, "boss")
	must(t, err)
	again, err := f.s.Ensure(ctx, job, target.ID, "other")
	must(t, err)
	if app != again {
		t.Fatalf("重复建投递：%+v %+v", app, again)
	}
	for _, tt := range cases {
		t.Run(string(tt.from), func(t *testing.T) {
			for _, dest := range cases {
				must(t, f.s.UpdateStatus(ctx, app.ID, tt.from, "校正状态", 0))
				err := f.s.Transition(ctx, app.ID, dest.from, apply.BasisChat, "消息原文")
				want := tt.from == dest.from || slices.Contains(tt.next, dest.from)
				if (err == nil) != want || (err != nil && !errors.Is(err, ErrTransition)) {
					t.Fatalf("迁移 %v → %v：%v，预期通过=%v", tt.from, dest.from, err, want)
				}
				if want && tt.from != dest.from {
					detail, err := f.s.Detail(ctx, app.ID)
					must(t, err)
					last := detail.Events[0]
					if last.From != tt.from || last.To != dest.from || last.Quote != "消息原文" || last.Basis != apply.BasisChat {
						t.Fatalf("事件不正确：%+v", last)
					}
				}
			}
		})
	}
	must(t, f.s.UpdateStatus(ctx, app.ID, draft, "", 0))
	writeSQL(t, f.db, "UPDATE applications SET channel = 'official' WHERE id = ?", app.ID)
	if err := f.s.Transition(ctx, app.ID, greeted, apply.BasisChat, ""); !errors.Is(err, ErrTransition) {
		t.Fatalf("官网渠道不应进入已打招呼：%v", err)
	}
}

func TestSnapshotVersions(t *testing.T) {
	f := newFixture(t)
	target, job := f.targetAndJob(t)
	ctx := t.Context()
	app, err := f.s.Ensure(ctx, job, target.ID, "manual")
	must(t, err)
	in := apply.FreezeInput{
		ApplicationID: app.ID, JD: "岗位原文",
		Resume:   &apply.ResumeFile{PDF: []byte("%PDF-测试"), TypstSource: []byte("#let cv = []"), TemplateVersion: "twocol@1", EngineVersion: "typst-0.15.1"},
		Form:     json.RawMessage(`{"fields":[{"key":"profile.email","read_back":true}]}`),
		Greeting: &apply.Greeting{Text: "您好", Image: []byte("example-png")},
	}
	must(t, f.s.Freeze(ctx, in))
	must(t, f.s.Freeze(ctx, in))
	for _, kind := range []string{SnapshotJD, SnapshotResume, SnapshotForm, SnapshotGreeting} {
		v, err := f.s.Versions(ctx, app.ID, kind)
		must(t, err)
		if len(v.Items) != 2 || *v.Selected != v.Items[0].ID || v.Items[0].Version != 2 ||
			v.Items[1].Version != 1 || v.Items[0].SHA256 != v.Items[1].SHA256 {
			t.Fatalf("错误的快照版本：%+v", v)
		}
		must(t, f.s.SelectSnapshot(ctx, app.ID, kind, v.Items[1].ID))
		selected, err := f.s.Versions(ctx, app.ID, kind)
		must(t, err)
		if *selected.Selected != v.Items[1].ID {
			t.Fatalf("没有切换快照：%+v", selected)
		}
		body, err := f.s.SnapshotBytes(ctx, app.ID, *selected.Selected, "body")
		must(t, err)
		info, err := os.Stat(filepath.Join(f.db.Layout.Snapshots, v.Items[1].SHA256))
		must(t, err)
		if digest(body) != v.Items[1].SHA256 || info.Mode().Perm() != 0400 {
			t.Fatalf("快照应为内容哈希和只读文件：%v", info.Mode())
		}
		if kind == SnapshotResume {
			source, err := f.s.SnapshotBytes(ctx, app.ID, *selected.Selected, "typst_source")
			must(t, err)
			if string(source) != string(in.Resume.TypstSource) || v.Items[0].TemplateVersion != "twocol@1" || !v.Items[0].HasTypstSource {
				t.Fatalf("快照漏存排版元数据：%+v", v)
			}
		}
		if kind == SnapshotGreeting {
			var greeting GreetingSnapshot
			must(t, json.Unmarshal(body, &greeting))
			if greeting.Text != "您好" || string(greeting.ImagePNG) != "example-png" {
				t.Fatalf("招呼语未包含图片：%+v", greeting)
			}
		}
	}
}

func TestProgressAndApplyConfirmation(t *testing.T) {
	f := newFixture(t)
	target, job := f.targetAndJob(t)
	ctx := t.Context()
	app, err := f.s.Ensure(ctx, job, target.ID, "official")
	must(t, err)
	start, err := f.s.ProposeApplyStart(ctx, apply.ApplyParams{ApplicationID: app.ID}, 1, "apply")
	must(t, err)
	var queued int
	count := func() int {
		must(t, f.db.ReadTx(ctx, func(tx *sql.Tx) error {
			return tx.QueryRowContext(ctx, "SELECT count(*) FROM tasks WHERE kind = ?", apply.ApplyTask).Scan(&queued)
		}))
		return queued
	}
	if count() != 0 {
		t.Fatal("确认前不应排网申任务")
	}
	f.approve(t, start)
	if count() != 1 {
		t.Fatal("确认后应排一个网申任务")
	}
	must(t, f.s.Transition(ctx, app.ID, apply.StatusApplied, apply.BasisManual, "已提交"))
	quote := "笔试过了，明天下午一面"
	id, err := f.s.ProposeProgress(ctx, ProgressInput{
		ApplicationID: app.ID, Status: apply.StatusInterviewing, Quote: quote,
		Interview: &InterviewPlan{At: f.now.Add(24 * time.Hour).UnixMilli(), Round: "一面"},
	}, 1, "progress")
	must(t, err)
	before, err := f.s.Get(ctx, app.ID)
	must(t, err)
	if before.Status != apply.StatusApplied {
		t.Fatal("确认前不应变更状态")
	}
	f.approve(t, id)
	detail, err := f.s.Detail(ctx, app.ID)
	must(t, err)
	if detail.Status != apply.StatusInterviewing || len(detail.Events) != 2 ||
		detail.Events[0].Quote != quote || detail.Events[0].Basis != apply.BasisAssistant {
		t.Fatalf("进度确认没有追加原话：%+v", detail)
	}
	invalid, err := f.s.ProposeProgress(ctx, ProgressInput{ApplicationID: app.ID, Status: apply.StatusAccepted, Quote: "已接受"}, 1, "manual")
	must(t, err)
	card := f.approve(t, invalid)
	if card.Items[0].Result.Message != "请打开投递详情手动更正状态" {
		t.Fatalf("越过状态图的卡片应提示手动更正：%+v", card)
	}
}

func (f fixture) approve(t *testing.T, id int64) proposals.Proposal {
	t.Helper()
	card, err := f.cards.Get(t.Context(), id)
	must(t, err)
	card, err = f.cards.Approve(t.Context(), id, proposals.Approval{UpdatedAt: card.UpdatedAt})
	must(t, err)
	if card.Status != "done" {
		t.Fatalf("确认未完成：%+v", card)
	}
	return card
}

type fakeCaller struct {
	db     *store.DB
	sealer *secrets.Sealer
	reply  string
	got    llmcall.Request
}

func (c *fakeCaller) Session(ctx context.Context, scope redact.Scope) (*redact.Session, error) {
	return redact.Open(ctx, scope, c.db, c.db.Registry(c.sealer), c.sealer, redact.Options{})
}

func (c *fakeCaller) Call(_ context.Context, req llmcall.Request) (llmcall.Result, error) {
	c.got = req
	return llmcall.Result{JSON: json.RawMessage(c.reply)}, nil
}

func newCaller(t *testing.T, db *store.DB) *fakeCaller {
	t.Helper()
	sealer, err := secrets.NewSealer(make([]byte, 32))
	must(t, err)
	return &fakeCaller{db: db, sealer: sealer}
}

type fetchFunc func(context.Context, string) (web.Page, error)

func (read fetchFunc) Fetch(ctx context.Context, url string) (web.Page, error) {
	return read(ctx, url)
}

type postingFunc func(context.Context, string, int) ([]jobs.Posting, error)

func (read postingFunc) ReadPostings(ctx context.Context, url string, n int) ([]jobs.Posting, error) {
	return read(ctx, url, n)
}

func TestManualPostingFallbackAndDuplicates(t *testing.T) {
	f := newFixture(t)
	target, job := f.targetAndJob(t)
	ctx := t.Context()
	order := ""
	f.s.deps.Fetch = fetchFunc(func(context.Context, string) (web.Page, error) {
		order += " fetch"
		return web.Page{}, errors.New("请登录")
	})
	f.s.deps.Postings = postingFunc(func(context.Context, string, int) ([]jobs.Posting, error) {
		order += " browser"
		return []jobs.Posting{{Company: "示例公司", Title: "后端工程师", JD: "维护数据平台", Detail: jobs.Full}}, nil
	})
	input := AddInput{URL: "https://example.invalid/role", TargetID: target.ID, DeferResume: true}
	result, err := f.s.Add(ctx, input)
	must(t, err)
	if result.Kind != "duplicates" || len(result.Candidates) != 1 || result.Candidates[0].JobID != job ||
		order != " fetch browser" {
		t.Fatalf("链接回退或去重错误：%+v，%s", result, order)
	}
	input.Duplicate = "new"
	input.RequestKey = "另一个部门"
	result, err = f.s.Add(ctx, input)
	must(t, err)
	if result.Kind != "added" || result.Application.JobID == job {
		t.Fatalf("应保留新岗位：%+v", result)
	}
	current, err := f.jobs.Get(ctx, job)
	must(t, err)
	if current.JD != "维护 API" {
		t.Fatal("选新建时覆盖了原岗位")
	}
	input.Duplicate, input.JobID, input.RequestKey = "update", job, "更新原岗位"
	result, err = f.s.Add(ctx, input)
	must(t, err)
	current, err = f.jobs.Get(ctx, job)
	must(t, err)
	if result.Application.JobID != job || current.JD != "维护数据平台" || current.Source != jobs.FromManual {
		t.Fatalf("没更新同名岗位：%+v %+v", result, current)
	}
	f.s.deps.Postings = nil
	input.RequestKey, input.Duplicate, input.JobID = "", "", 0
	needsPaste, err := f.s.Add(ctx, input)
	must(t, err)
	if needsPaste.Kind != "need_jd" {
		t.Fatalf("应请求贴 JD：%+v", needsPaste)
	}
}

func TestPDFReviewAndManualSnapshot(t *testing.T) {
	f := newFixture(t)
	ctx := t.Context()
	target, job := f.targetAndJob(t)
	caller := newCaller(t, f.db)
	f.s.deps.Caller = caller
	files := intake.New(intake.Deps{
		DB: f.db, Queue: f.queue, Registry: f.db.Registry(caller.sealer),
		ReadPDF: func(context.Context, []byte) (resume.PDFReadback, error) {
			return resume.PDFReadback{Pages: []resume.PDFPage{{Text: "金丝雀甲\n199 0000 0001\ncanary@example.invalid\n• 开发 API。\n未核对的一行"}}}, nil
		},
		SaveAttachment: func(ctx context.Context, path, kind, title string) (int64, error) {
			attachment, err := f.profile.ImportAttachment(ctx, path, kind, title)
			return attachment.ID, err
		},
	})
	f.s.deps.Intake = files
	writeSQL(t, f.db, "INSERT INTO experiences (id, kind, title, created_at, updated_at) VALUES (1, 'project', '示例', 1, 1)")
	writeSQL(t, f.db, "INSERT INTO claims (code, experience_id, text, status, created_at, updated_at) VALUES ('E05', 1, '开发 API', 'confirmed', 1, 1)")
	path := filepath.Join(t.TempDir(), "示例.pdf")
	must(t, os.WriteFile(path, []byte("%PDF-示例"), 0600))
	input := AddInput{JD: "维护 API", Company: "示例公司", Title: "后端工程师", TargetID: target.ID,
		Status: apply.StatusApplied, Duplicate: "update", JobID: job, Resume: ResumeChoice{Mode: ResumePDF, PDFPath: path}}
	review, err := f.s.Add(ctx, input)
	must(t, err)
	if review.Kind != "review_pdf" || !review.PDF.NeedsReview || len(review.PDF.Lines) != 5 ||
		!slices.Equal(review.PDF.Lines[3].ClaimCodes, []string{"E05"}) || !review.PDF.Lines[4].NeedsReview {
		t.Fatalf("简历逐行对齐失败：%+v", review.PDF)
	}
	input.Resume = ResumeChoice{Mode: ResumePDF, PDFImportID: review.PDF.ImportID, Confirmed: true}
	result, err := f.s.Add(ctx, input)
	must(t, err)
	if result.Application.Status != apply.StatusApplied {
		t.Fatalf("导入后没有记录已投递：%+v", result)
	}
	detail, err := f.s.Detail(ctx, result.Application.ID)
	must(t, err)
	if detail.PDFImportID != review.PDF.ImportID || len(detail.Versions[1].Items) != 1 || detail.Versions[1].Items[0].Origin != "uploaded" {
		t.Fatalf("原 PDF 没有归档到投递：%+v", detail)
	}
	masked, err := f.s.SnapshotBytes(ctx, result.Application.ID, *detail.Versions[1].Selected, "redacted_text")
	must(t, err)
	for _, canary := range []string{"金丝雀甲", "199 0000 0001", "canary@example.invalid"} {
		if strings.Contains(string(masked), canary) {
			t.Fatal("脱敏简历包含身份字段")
		}
	}
}

func TestPolicyAndDecisionPresets(t *testing.T) {
	f := newFixture(t)
	ctx := t.Context()
	target, job := f.targetAndJob(t)
	j, err := f.jobs.Get(ctx, job)
	must(t, err)
	settings, err := f.s.AutomationSettings(ctx)
	must(t, err)
	if settings.Automation != (apply.Automation{Apply: 1, Greet: 1, SendResume: 1}) || len(settings.NeverAutomatic) != 4 {
		t.Fatalf("自动化初始设置错误：%+v", settings)
	}
	if err := f.s.SetAutomation(ctx, apply.Automation{Apply: 2}); err == nil {
		t.Fatal("网申不能设成 2")
	}
	want := apply.Automation{Apply: 3, Greet: 2, SendResume: 3}
	must(t, f.s.SetAutomation(ctx, want))
	got, err := f.s.Automation(ctx)
	must(t, err)
	if got != want {
		t.Fatalf("三项级别没有独立保存：%+v", got)
	}
	greet, err := f.s.Quota(ctx, "greet")
	must(t, err)
	if greet.Limit != 40 || greet.Remaining != 40 {
		t.Fatalf("招呼额度错误：%+v", greet)
	}
	for i, state := range []string{"intended", "unknown", "failed", "canceled"} {
		writeSQL(t, f.db, "INSERT INTO outward_actions (kind,target_ref,payload_hash,dedupe_key,state,trace_id,created_at,updated_at) VALUES ('apply','jobs/1','test',?,?, 'test',?,?)",
			i, state, f.now.UnixMilli(), f.now.UnixMilli())
	}
	allowance, err := f.s.ApplyWindow(ctx)
	must(t, err)
	if allowance.Quota.Limit != 10 || allowance.Quota.Used != 2 || allowance.Available ||
		*allowance.NextAt != f.now.Add(time.Hour).UnixMilli() {
		t.Fatalf("时段额度错误：%+v", allowance)
	}
	*f.now = f.now.Add(time.Hour)
	next, err := f.s.NextApplyWindow(ctx)
	must(t, err)
	if !next.IsZero() {
		t.Fatalf("新时段可开始：%v", next)
	}
	must(t, f.s.SetQuota(ctx, "apply", 2))
	available, err := f.s.ApplyWindow(ctx)
	must(t, err)
	if available.Available || *available.NextAt != localDay(*f.now).AddDate(0, 0, 1).UnixMilli() {
		t.Fatalf("日额度用完应到次日：%+v", available)
	}
	values, err := f.s.Presets(ctx, target.ID, j.CompanyID)
	must(t, err)
	if len(values) != 0 {
		t.Fatalf("空预设不应产生键：%v", values)
	}
	must(t, f.profile.UpdateTarget(ctx, target.ID, profile.TargetEdit{Prefs: map[string]any{
		"salary": map[string]any{"min": 20, "max": 30}, "accept_adjust": false,
	}}))
	ref := referralExample(f.now.AddDate(0, 0, 1))
	must(t, f.s.SetReferral(ctx, j.CompanyID, &ref))
	key, err := f.s.ReferralKey(ctx, j.CompanyID)
	must(t, err)
	values, err = f.s.FillValues(target.ID, j.CompanyID).Values(ctx)
	must(t, err)
	if key != referralKey(j.CompanyID) || values[key] != ref.Code ||
		values[DecisionSalary] != "20–30 k/月" || values[DecisionAcceptAdjust] != "否" {
		t.Fatalf("本机填表键错误：%v", values)
	}
	*f.now = time.UnixMilli(ref.ExpiresAt).In(f.now.Location())
	key, err = f.s.ReferralKey(ctx, j.CompanyID)
	must(t, err)
	if key != "" {
		t.Fatal("过期内推码仍可填")
	}
}

func referralExample(expires time.Time) Referral {
	return Referral{Code: "REFERRAL-EXAMPLE", Source: "示例校招公告", ExpiresAt: expires.UnixMilli()}
}

func TestConfirmVerifiedCompanyRules(t *testing.T) {
	f := newFixture(t)
	ctx := t.Context()
	target, job := f.targetAndJob(t)
	j, err := f.jobs.Get(ctx, job)
	must(t, err)
	must(t, f.profile.SetCurrentTarget(ctx, target.ID))
	extra, err := f.jobs.Upsert(ctx, []jobs.Posting{
		{Company: j.Company, Title: "方向甲", Platform: jobs.PlatformManual, ExternalID: "strong"},
		{Company: j.Company, Title: "方向乙", Platform: jobs.PlatformManual, ExternalID: "favorite"},
		{Company: j.Company, Title: "方向丙", Platform: jobs.PlatformManual, ExternalID: "already-applied"},
	})
	must(t, err)
	writeSQL(t, f.db, "UPDATE jobs SET starred_at = 1 WHERE id IN (?,?)", extra.Added[1], extra.Added[2])
	for _, score := range []struct{ job, value int64 }{{job, 50}, {extra.Added[0], 80}} {
		writeSQL(t, f.db, "INSERT INTO job_scores (job_id,target_id,target_score,detail,model,prompt_version,created_at) VALUES (?,?,?,'{}','test','v1',1)",
			score.job, target.ID, score.value)
	}
	applied, err := f.s.Ensure(ctx, extra.Added[2], target.ID, "official")
	must(t, err)
	must(t, f.s.Transition(ctx, applied.ID, apply.StatusApplied, apply.BasisManual, "已投"))
	caller := newCaller(t, f.db)
	caller.reply = `{"rules":[{"kind":"lock_others","evidence":"投递一个岗位后其他岗位不可申请"},{"kind":"other","evidence":"公告不存在的文字"}]}`
	f.s.deps.Caller = caller
	in := RuleInput{CompanyID: j.CompanyID, SourceURL: "https://example.invalid/campus", Text: "同学你好。投递一个岗位后其他岗位不可申请。"}
	id, err := f.s.proposeCompanyRules(ctx, in, 1, "test")
	must(t, err)
	if caller.got.Call.Task != llm.TaskParseJob || len(caller.got.Call.OutputSchema) == 0 {
		t.Fatal("公告未走快档结构化提取")
	}
	rules, err := f.s.CompanyRules(ctx, j.CompanyID)
	must(t, err)
	if rules != nil {
		t.Fatal("用户确认前不应写入公司规则")
	}
	f.approve(t, id)
	rules, err = f.s.CompanyRules(ctx, j.CompanyID)
	must(t, err)
	if len(rules.Rules) != 1 || rules.Rules[0].Evidence != "投递一个岗位后其他岗位不可申请" {
		t.Fatalf("原文核对错误：%+v", rules)
	}
	reminders, err := f.s.BeforeApply(ctx, job)
	must(t, err)
	if len(reminders) != 1 || reminders[0].Source != in.SourceURL ||
		!slices.Equal(reminders[0].JobIDs, []int64{extra.Added[1], extra.Added[0]}) {
		t.Fatalf("候选应为仍未投递的收藏和更高分岗位：%+v", reminders)
	}
}

func TestDailyRemindersWithClock(t *testing.T) {
	f := newFixture(t)
	ctx := t.Context()
	target, job := f.targetAndJob(t)
	j, err := f.jobs.Get(ctx, job)
	must(t, err)
	app, err := f.s.Ensure(ctx, job, target.ID, "manual")
	must(t, err)
	must(t, f.s.Transition(ctx, app.ID, apply.StatusApplied, apply.BasisManual, "已投"))
	ref := referralExample(f.now.AddDate(0, 0, 21))
	must(t, f.s.SetReferral(ctx, j.CompanyID, &ref))
	must(t, f.s.EnsureSchedules(ctx))
	must(t, f.s.EnsureSchedules(ctx))
	*f.now = f.now.AddDate(0, 0, 13)
	must(t, f.s.RunReminders(ctx, 1))
	cards, err := f.cards.ListPending(ctx)
	must(t, err)
	if len(cards) != 0 {
		t.Fatalf("提醒过早：%+v", cards)
	}
	*f.now = f.now.AddDate(0, 0, 1)
	must(t, f.s.RunReminders(ctx, 2))
	cards, err = f.cards.ListPending(ctx)
	must(t, err)
	if len(cards) != 2 {
		t.Fatalf("应各提醒一次：%+v", cards)
	}
	seen := map[string]bool{}
	for _, card := range cards {
		seen[card.Kind] = true
		if strings.Contains(string(card.Items[0].Payload), ref.Code) {
			t.Fatal("内推提示泄露内推码")
		}
		_, err := f.cards.Reject(ctx, card.ID)
		must(t, err)
	}
	if !seen[CardStale] || !seen[CardReferralExpiring] {
		t.Fatalf("提醒类型错误：%+v", seen)
	}
	must(t, f.s.RunReminders(ctx, 3))
	cards, err = f.cards.ListPending(ctx)
	must(t, err)
	if len(cards) != 0 {
		t.Fatalf("处理过的提醒重复创建：%+v", cards)
	}
}

type reviewResume struct {
	id     int64
	calls  int
	ready  bool
	frozen bool
}

func (r *reviewResume) Tailor(context.Context, int64, int64) (int64, error) {
	r.calls++
	return r.id, nil
}

func (r *reviewResume) Final(context.Context, int64) (apply.ResumeFile, error) {
	if !r.ready {
		return apply.ResumeFile{}, apply.ErrNotFinal
	}
	return apply.ResumeFile{VersionID: r.id, PDF: []byte("%PDF-示例"), TypstSource: []byte("源文件")}, nil
}

func (r *reviewResume) FirstPage(context.Context, int64, bool) ([]byte, error) {
	return nil, errors.New("此测试只用定稿")
}

func (r *reviewResume) Freeze(context.Context, int64) error {
	r.frozen = true
	return nil
}

func TestAppliedTailorWaitsForFinalBeforeFreezing(t *testing.T) {
	f := newFixture(t)
	ctx := t.Context()
	target, job := f.targetAndJob(t)
	resumes := &reviewResume{id: target.MasterID}
	f.s.deps.Resumes = resumes
	in := AddInput{JD: "维护 API", Company: "示例公司", Title: "后端工程师", TargetID: target.ID,
		Status: apply.StatusApplied, AppliedAt: f.now.Add(-time.Hour).UnixMilli(),
		Duplicate: "update", JobID: job, RequestKey: "补录旧投递"}
	result, err := f.s.Add(ctx, in)
	must(t, err)
	if result.Kind != "tailor_queued" || result.Application.Status != apply.StatusDraft {
		t.Fatalf("应排定制任务并等定稿：%+v", result)
	}
	var task tasks.Task
	task.ID = result.TaskID
	must(t, f.db.ReadTx(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, "SELECT params FROM tasks WHERE id = ?", task.ID).Scan(&task.Params)
	}))
	if err := f.s.runTailor(ctx, task); !errors.Is(err, apply.ErrNotFinal) || resumes.frozen {
		t.Fatalf("简历未定稿却冻结：%v", err)
	}
	resumes.ready = true
	must(t, f.s.runTailor(ctx, task))
	app, err := f.s.Get(ctx, result.Application.ID)
	must(t, err)
	if resumes.calls != 1 || !resumes.frozen || app.Status != apply.StatusApplied || *app.AppliedAt != in.AppliedAt ||
		*app.ResumeVersionID != resumes.id {
		t.Fatalf("重试应复用原版本并完成投递：%+v，生成次数 %d", app, resumes.calls)
	}
	for _, kind := range []string{SnapshotJD, SnapshotResume} {
		versions, err := f.s.Versions(ctx, app.ID, kind)
		must(t, err)
		if len(versions.Items) != 1 {
			t.Fatalf("重试应保存一版 %s：%+v", kind, versions)
		}
	}
}
