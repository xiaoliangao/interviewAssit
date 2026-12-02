package progress

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"

	"cv/internal/applications"
	"cv/internal/apply"
	"cv/internal/core/llmcall"
	"cv/internal/core/proposals"
	"cv/internal/followup"
	"cv/internal/jobs"
	"cv/internal/llm"
	"cv/internal/llm/redact"
	"cv/internal/profile"
	"cv/internal/secrets"
	"cv/internal/store"
	"cv/internal/store/sqlitegen"
	"cv/internal/tasks"
)

type fakeModel struct {
	db      *store.DB
	sealer  *secrets.Sealer
	output  Signal
	request []llmcall.Request
	err     error
}

func (m *fakeModel) Session(ctx context.Context, scope redact.Scope) (*redact.Session, error) {
	return redact.Open(ctx, scope, m.db, m.db.Registry(m.sealer), m.sealer, redact.Options{})
}

func (m *fakeModel) Call(_ context.Context, req llmcall.Request) (llmcall.Result, error) {
	m.request = append(m.request, req)
	raw, _ := json.Marshal(m.output)
	return llmcall.Result{JSON: raw}, m.err
}

type notices []followup.Notice

func (n *notices) Notify(_ context.Context, notice followup.Notice) { *n = append(*n, notice) }

type effects struct {
	offers     []int64
	library    []int64
	brief      []int64
	interviews []*int64
}

func (e *effects) Extract(_ context.Context, appID, _ int64, _ string) (int64, error) {
	e.offers = append(e.offers, appID)
	return 0, nil
}

func (e *effects) Refresh(_ context.Context, appID int64) (int64, error) {
	e.library = append(e.library, appID)
	return 0, nil
}

func (e *effects) Questions(context.Context, int64, int) ([]followup.Question, error) {
	return nil, nil
}
func (e *effects) MarkWeak(context.Context, []int64) error                { return nil }
func (e *effects) SaveRecap(context.Context, int64, followup.Recap) error { return nil }

func (e *effects) EnqueueBrief(_ context.Context, id int64, interviewID *int64) (int64, error) {
	e.brief = append(e.brief, id)
	e.interviews = append(e.interviews, interviewID)
	return 0, nil
}

type fixture struct {
	db            *store.DB
	now           time.Time
	queue         *tasks.Queue
	apps          *applications.Service
	profile       *profile.Service
	jobs          *jobs.Service
	cards         *proposals.Service
	model         *fakeModel
	notifications notices
	effects       effects
	s             *Service
}

func newFixture(t *testing.T) *fixture {
	t.Helper()
	ctx := t.Context()
	db, err := store.Open(ctx, t.TempDir())
	must(t, err)
	t.Cleanup(func() { must(t, db.Close()) })
	f := &fixture{db: db, now: time.Date(2026, 11, 30, 9, 0, 0, 0, time.FixedZone("测试时区", 8*3600))}
	clock := func() time.Time { return f.now }
	f.queue = tasks.New(db, tasks.Options{Now: clock, Probe: func(context.Context) bool { return true }})
	f.cards = proposals.New(proposals.Deps{DB: db, Queue: f.queue, Now: clock})
	f.profile = profile.New(profile.Deps{DB: db, Now: clock})
	f.jobs = jobs.New(jobs.Deps{DB: db, Queue: f.queue, Now: clock})
	sealer, err := secrets.NewSealer(make([]byte, 32))
	must(t, err)
	f.model = &fakeModel{db: db, sealer: sealer}
	f.apps = applications.New(applications.Deps{
		DB: db, Queue: f.queue, Jobs: f.jobs, Profile: f.profile, Proposals: f.cards, Now: clock,
		ProgressConfirmed: func(ctx context.Context, tx *sql.Tx, card applications.ProgressCard, item proposals.Item, eventID int64) ([]store.Change, error) {
			return f.s.ConfirmAssistantProgress(ctx, tx, card, item, eventID)
		},
	})
	f.s = New(Deps{DB: db, Queue: f.queue, Caller: f.model, Proposals: f.cards, Now: clock,
		Apps: f.apps, Jobs: f.jobs, Notifier: &f.notifications, Offers: &f.effects, Library: &f.effects, Prep: &f.effects})
	for kind, handler := range f.s.CardHandlers() {
		must(t, f.cards.Register(kind, handler))
	}
	for kind, handler := range f.apps.CardHandlers() {
		must(t, f.cards.Register(kind, handler))
	}
	return f
}

func must(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

func (f *fixture) exec(t *testing.T, sqlText string, args ...any) {
	t.Helper()
	must(t, f.db.Write(t.Context(), func(tx *sql.Tx) ([]store.Change, error) {
		_, err := tx.ExecContext(t.Context(), sqlText, args...)
		return nil, err
	}))
}

func (f *fixture) app(t *testing.T, company, role string, status apply.Status) apply.Application {
	t.Helper()
	ctx := t.Context()
	target, err := f.profile.CreateTarget(ctx, company+role+"方向", profile.Campus)
	must(t, err)
	var id int64
	must(t, f.db.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		now := f.now.UnixMilli()
		_, err := tx.ExecContext(ctx, "INSERT INTO companies (name, updated_at) VALUES (?, ?) ON CONFLICT(name) DO NOTHING", company, now)
		if err != nil {
			return nil, err
		}
		return nil, tx.QueryRowContext(ctx, `
			INSERT INTO jobs (platform, external_id, company_id, title, url, dedupe_key, fetched_at, created_at, updated_at)
			VALUES ('manual', ?, (SELECT id FROM companies WHERE name = ?), ?, 'https://careers.example.invalid/job',
			        ?, ?, ?, ?) RETURNING id`, company+role, company, role, company+role, now, now, now).Scan(&id)
	}))
	app, err := f.apps.Ensure(ctx, id, target.ID, "boss")
	must(t, err)
	if status != apply.StatusDraft {
		must(t, f.apps.UpdateStatus(ctx, app.ID, status, "测试初始状态", 0))
		app, err = f.apps.Get(ctx, app.ID)
		must(t, err)
	}
	return app
}

func (f *fixture) message(t *testing.T, channel, direction, thread, body, flags, parsed string, appID int64) int64 {
	t.Helper()
	var id int64
	must(t, f.db.Write(t.Context(), func(tx *sql.Tx) ([]store.Change, error) {
		return nil, tx.QueryRowContext(t.Context(), `
			INSERT INTO messages (channel, direction, thread_key, application_id, body, flags, parsed, sender, received_at, created_at)
			VALUES (?, ?, ?, ?, ?, ?, ?, 'name@example.com', ?, ?) RETURNING id`,
			channel, direction, thread, store.NullID(appID), body, flags, store.NullString(parsed), f.now.UnixMilli(), f.now.UnixMilli()).Scan(&id)
	}))
	return id
}

func (f *fixture) runTask(t *testing.T) {
	t.Helper()
	ran, err := f.queue.RunOne(t.Context())
	must(t, err)
	if !ran {
		t.Fatal("预期有一个任务")
	}
}

func (f *fixture) approval(t *testing.T, id int64, edit any) (proposals.Proposal, error) {
	t.Helper()
	card, err := f.cards.Get(t.Context(), id)
	must(t, err)
	approval := proposals.Approval{UpdatedAt: card.UpdatedAt}
	if edit != nil {
		raw, err := json.Marshal(edit)
		must(t, err)
		approval.Edits = []proposals.ItemEdit{{Index: 0, Payload: raw}}
	}
	return f.cards.Approve(t.Context(), id, approval)
}

func (f *fixture) signalCard(t *testing.T, id int64) (int64, SignalCard) {
	t.Helper()
	task, err := f.db.TaskByKey(t.Context(), keyFor(IngestTask+":", id))
	must(t, err)
	if task.State != "done" {
		t.Fatalf("识别任务状态 %q", task.State)
	}
	pending, err := f.cards.ListPending(t.Context())
	must(t, err)
	for _, item := range pending {
		if item.Kind == CardSignal && item.SourceID == task.ID {
			var card SignalCard
			must(t, json.Unmarshal(item.Items[0].Payload, &card))
			return item.ID, card
		}
	}
	t.Fatal("未找到来源消息卡片")
	return 0, SignalCard{}
}

func TestIngestSignals(t *testing.T) {
	for _, tt := range []struct {
		name, channel, kind, body string
		from, to                  apply.Status
		manual                    bool
	}{
		{"面试", "email", interview, "邀请参加视频一面", apply.StatusGreeted, apply.StatusInterviewing, false},
		{"测评", "email", assessment, "请完成测评 https://example.invalid/private-token", apply.StatusApplied, apply.StatusAssessment, false},
		{"打招呼后拒绝", "boss", rejection, "本次岗位不再推进", apply.StatusGreeted, apply.StatusClosed, false},
		{"投递后拒绝", "email", rejection, "本次岗位不再推进", apply.StatusApplied, apply.StatusRejected, false},
		{"Offer", "email", offer, "随信附正式录用通知", apply.StatusInterviewing, apply.StatusOffer, false},
		{"意向", "email", intent, "发出录用意向书", apply.StatusInterviewing, apply.StatusIntent, false},
		{"要简历", "boss", positive, "请发一下简历", apply.StatusGreeted, apply.StatusApplied, false},
		{"状态图外", "email", offer, "随信附正式录用通知", apply.StatusApplied, apply.StatusApplied, true},
	} {
		t.Run(tt.name, func(t *testing.T) {
			ctx := t.Context()
			f := newFixture(t)
			app := f.app(t, "示例公司", "后端", tt.from)
			start := f.now.Add(time.Hour).UnixMilli()
			end := f.now.Add(2 * time.Hour).UnixMilli()
			f.model.output = Signal{Kind: tt.kind, Quote: tt.body}
			if tt.kind == interview || tt.kind == assessment {
				f.model.output.StartsAt, f.model.output.EndsAt = start, end
			}
			if tt.kind == assessment {
				f.model.output.Quote = "请完成测评 【外部链接1】"
				f.model.output.URL = "【外部链接1】"
			}
			id := f.message(t, tt.channel, "in", "1", tt.body, "[]", `{"boss_key":"id:50","kind":"text"}`, app.ID)
			must(t, f.s.Ingest(ctx, id))
			must(t, f.s.Ingest(ctx, id))
			f.runTask(t)
			cardID, card := f.signalCard(t, id)
			if card.Source.MessageID != id || card.Quote != tt.body || card.RequiresManual != tt.manual {
				t.Fatalf("识别卡片 %+v", card)
			}
			before, err := f.apps.Get(ctx, app.ID)
			must(t, err)
			if before.Status != tt.from {
				t.Fatalf("确认前状态 %q", before.Status)
			}
			req := f.model.request[0].Call
			if len(req.OutputSchema) == 0 || len(req.Tools) != 0 || len(f.model.request) != 1 {
				t.Fatalf("识别请求 %+v", req)
			}
			if tt.channel == "email" && req.Task != llm.TaskParseMail || tt.channel == "boss" && req.Task != llm.TaskParseChat {
				t.Fatalf("识别模型 %q", req.Task)
			}
			if tt.kind == assessment && (card.URL != "https://example.invalid/private-token" ||
				strings.Contains(req.Messages[0].Parts[0].Text, "private-token")) {
				t.Fatalf("未在本机恢复链接：%+v", card)
			}
			var edit any
			if tt.kind == interview {
				round := "二面"
				newStart, newEnd := start+60_000, end+60_000
				card.Edits = &SignalEdits{Round: &round, StartsAt: &newStart, EndsAt: &newEnd}
				edit = card
			}
			approved, err := f.approval(t, cardID, edit)
			must(t, err)
			if approved.Status != "done" {
				t.Fatalf("确认结果 %+v", approved.Items[0].Result)
			}
			after, err := f.apps.Get(ctx, app.ID)
			must(t, err)
			if after.Status != tt.to {
				t.Fatalf("确认后状态 %q，预期 %q", after.Status, tt.to)
			}
			if tt.kind == interview || tt.kind == assessment {
				week, err := f.s.Week(ctx, start)
				must(t, err)
				if len(week.Items) != 1 || week.Items[0].Source.MessageID != id ||
					week.Items[0].Source.ProposalID != cardID || !week.Items[0].ShieldEnabled {
					t.Fatalf("日程 %+v", week.Items)
				}
				if tt.kind == interview && (week.Items[0].StartsAt != start+60_000 || !strings.Contains(week.Items[0].Title, "二面")) {
					t.Fatalf("日程未应用修改 %+v", week.Items)
				}
			}
			if !tt.manual && (tt.kind == interview || tt.kind == intent || tt.kind == offer) {
				f.runTask(t)
				if len(f.effects.offers)+len(f.effects.library) != 1 {
					t.Fatal("没有执行确认后的整理任务")
				}
			}
			must(t, f.s.Ingest(ctx, id))
			row, err := f.s.message(ctx, id)
			must(t, err)
			var saved struct {
				BossKey string `json:"boss_key"`
				Kind    string `json:"kind"`
				Signal  Signal `json:"signal"`
			}
			must(t, json.Unmarshal([]byte(row.Parsed.String), &saved))
			if saved.BossKey != "id:50" || saved.Kind != "text" || saved.Signal.Kind != tt.kind ||
				!row.NotifiedAt.Valid || len(f.notifications) != 1 || f.notifications[0].Kind != "hr_reply" {
				t.Fatalf("识别覆盖来源字段或通知重复 %+v / %+v", saved, f.notifications)
			}
		})
	}
}

func TestIngestRoutingAndResume(t *testing.T) {
	f := newFixture(t)
	ctx := t.Context()
	app := f.app(t, "示例公司", "后端", apply.StatusGreeted)
	for _, flag := range []string{followup.FlagAutoReply, followup.FlagGreetingReceipt} {
		id := f.message(t, "boss", "in", flag, "系统回执", `["`+flag+`"]`, "", app.ID)
		must(t, f.s.Ingest(ctx, id))
		row, err := f.s.message(ctx, id)
		must(t, err)
		if !row.SignalAt.Valid {
			t.Fatal("系统回执未结束识别")
		}
	}
	out := f.message(t, "boss", "out", "自发", "你好", "[]", "", app.ID)
	must(t, f.s.Ingest(ctx, out))
	contact := f.message(t, "boss", "in", "联系方式", "可以提供手机号吗？", `["contact_request"]`, "", app.ID)
	must(t, f.s.Ingest(ctx, contact))
	f.runTask(t)
	if len(f.notifications) != 1 || f.notifications[0].Kind != "contact_request" || len(f.model.request) != 0 {
		t.Fatalf("本机规则走了模型或重复通知 %+v", f.notifications)
	}
	id := f.message(t, "email", "in", "代发", "邀请测评", `["noreply","ats"]`, "", app.ID)
	f.model.err = errors.New("模拟模型不可用")
	must(t, f.s.Ingest(ctx, id))
	f.runTask(t)
	key := keyFor(IngestTask+":", id)
	first, err := f.db.TaskByKey(ctx, key)
	must(t, err)
	if first.State != "waiting_user" {
		t.Fatalf("任务状态 %q", first.State)
	}
	f.model.err, f.model.output = nil, Signal{Kind: assessment, Quote: "邀请测评"}
	must(t, f.s.Ingest(ctx, id))
	f.runTask(t)
	after, err := f.db.TaskByKey(ctx, key)
	must(t, err)
	_, card := f.signalCard(t, id)
	if first.ID != after.ID || card.ReplyAllowed || card.ReplyHint == "" || len(f.notifications) != 1 {
		t.Fatalf("没有恢复原任务或错误生成通知：任务 %d / %d，卡片 %+v", first.ID, after.ID, card)
	}
}

func TestAttributionAndScreenshot(t *testing.T) {
	f := newFixture(t)
	ctx := t.Context()
	a := f.app(t, "示例公司", "后端", apply.StatusApplied)
	b := f.app(t, "示例公司", "前端", apply.StatusApplied)
	for _, tt := range []struct {
		company, role string
		want          []int64
	}{
		{"示例公司", "后端", []int64{a.ID}},
		{"示例公司", "", []int64{b.ID, a.ID}},
		{"另外一家公司", "后端", nil},
	} {
		must(t, f.db.ReadTx(ctx, func(tx *sql.Tx) error {
			rows, err := matchCandidates(ctx, sqlitegen.New(tx), nil, Signal{Company: tt.company, Role: tt.role})
			if err != nil {
				return err
			}
			if len(rows) != len(tt.want) {
				t.Fatalf("归属 %s %s → %+v", tt.company, tt.role, rows)
			}
			for i, id := range tt.want {
				if rows[i].ApplicationID != id {
					t.Fatalf("归属错误 %+v", rows)
				}
			}
			return nil
		}))
	}
	const name, phone = "金丝雀甲", "199 0000 0001"
	f.exec(t, "INSERT INTO conversations(id,title,status,created_at,updated_at) VALUES (42,'测试对话','done',0,0)")
	must(t, f.db.Registry(f.model.sealer).Put(ctx, "name", name, "test"))
	f.model.output = Signal{Kind: interview, Quote: "邀请面试", Company: "示例公司"}
	id, err := f.s.FromText(ctx, name+" "+phone+" 邀请面试", 42)
	must(t, err)
	p, err := f.cards.Get(ctx, id)
	must(t, err)
	var card SignalCard
	must(t, json.Unmarshal(p.Items[0].Payload, &card))
	if p.Source != proposals.FromConversation || card.Source.ConversationID != 42 || len(card.Candidates) != 2 || card.ApplicationID != 0 {
		t.Fatalf("截图卡片 %+v %+v", p, card)
	}
	request := f.model.request[0].Call.Messages[0].Parts[0].Text
	if strings.Contains(request, name) || strings.Contains(request, phone) || !strings.Contains(request, "external_message") {
		t.Fatal("截图文字未按已脱敏的外部资料处理")
	}
	card.ApplicationID = b.ID
	p, err = f.approval(t, id, card)
	must(t, err)
	if p.Status != "done" {
		t.Fatalf("归属确认 %+v", p.Items[0].Result)
	}
	f.model.output = Signal{Kind: interview, Quote: "不存在的原话"}
	if _, err := f.s.FromText(ctx, "邀请面试", 42); err == nil {
		t.Fatal("模型引用未对照原文")
	}

	f.model.output = Signal{Kind: interview, Quote: "邀请面试"}
	unmatched, err := f.s.FromText(ctx, "邀请面试", 42)
	must(t, err)
	newApp, err := f.s.AddForCard(ctx, unmatched, BackfillInput{Company: "补录公司", Role: "后端", TargetID: a.TargetID})
	must(t, err)
	if newApp.Status != apply.StatusDraft {
		t.Fatalf("确认之前已写状态 %q", newApp.Status)
	}
	p, err = f.cards.Get(ctx, unmatched)
	must(t, err)
	card = SignalCard{}
	must(t, json.Unmarshal(p.Items[0].Payload, &card))
	card.ApplicationID = newApp.ID
	p, err = f.approval(t, unmatched, card)
	must(t, err)
	newApp, err = f.apps.Get(ctx, newApp.ID)
	must(t, err)
	if p.Status != "done" || newApp.Status != apply.StatusInterviewing {
		t.Fatalf("补录确认 %+v / %s", p.Items[0].Result, newApp.Status)
	}
}

func TestAssistantProgressAndStale(t *testing.T) {
	f := newFixture(t)
	ctx := t.Context()
	old := f.app(t, "示例公司", "未回岗位", apply.StatusApplied)
	replied := f.app(t, "示例公司", "已回岗位", apply.StatusApplied)
	_ = f.app(t, "示例公司", "已打招呼岗位", apply.StatusGreeted)
	f.now = f.now.AddDate(0, 0, 29)
	_ = f.message(t, "email", "in", "1", "感谢投递", "[]", "", replied.ID)
	must(t, f.s.RunStale(ctx, 1))
	pending, err := f.cards.ListPending(ctx)
	must(t, err)
	if len(pending) != 0 {
		t.Fatal("30 天之前提前出卡")
	}
	f.now = f.now.AddDate(0, 0, 1)
	must(t, f.s.RunStale(ctx, 1))
	must(t, f.s.RunStale(ctx, 1))
	pending, err = f.cards.ListPending(ctx)
	must(t, err)
	if len(pending) != 1 || pending[0].Kind != CardStale || pending[0].Items[0].Target != keyFor("applications/", old.ID) {
		t.Fatalf("30 天卡片 %+v", pending)
	}
	must(t, f.s.Ingest(ctx, f.message(t, "email", "in", "2", "自动回复", `["auto_reply"]`, "", old.ID)))
	approved, err := f.approval(t, pending[0].ID, nil)
	must(t, err)
	old, err = f.apps.Get(ctx, old.ID)
	must(t, err)
	if approved.Status != "done" || old.Status != apply.StatusClosed {
		t.Fatal("确认 30 天卡片后未结束")
	}

	start := f.now.Add(2 * time.Hour).UnixMilli()
	brief := false
	input := applications.ProgressInput{ApplicationID: replied.ID, Status: apply.StatusInterviewing, Quote: "明天一面",
		Interview: &applications.InterviewPlan{At: start, Round: "一面", Place: "视频"}, Brief: &brief}
	id, err := f.apps.ProposeProgress(ctx, input, 42, "助手进度测试")
	must(t, err)
	p, err := f.cards.Get(ctx, id)
	must(t, err)
	var card applications.ProgressCard
	must(t, json.Unmarshal(p.Items[0].Payload, &card))
	altered := card
	altered.Quote = "更改原话"
	if _, err := f.approval(t, id, altered); err == nil {
		t.Fatal("允许修改助手卡片中的原话")
	}
	*card.Brief = true
	approved, err = f.approval(t, id, card)
	must(t, err)
	if approved.Status != "done" {
		t.Fatalf("助手卡片确认 %+v", approved.Items[0].Result)
	}
	week, err := f.s.Week(ctx, start)
	must(t, err)
	if len(week.Items) != 1 || week.Items[0].Source.ProposalID != id || week.Items[0].Source.EventID == 0 {
		t.Fatalf("无法追溯助手卡片 %+v", week.Items)
	}
	f.runTask(t)
	if len(f.effects.brief) != 1 || *f.effects.interviews[0] != *week.Items[0].InterviewID {
		t.Fatal("备面简报未关联真实面试")
	}
}
