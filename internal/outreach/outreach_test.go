package outreach

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"

	"cv/internal/applications"
	"cv/internal/apply"
	"cv/internal/browser"
	"cv/internal/browser/boss"
	"cv/internal/core/llmcall"
	"cv/internal/core/proposals"
	"cv/internal/gates"
	"cv/internal/llm"
	"cv/internal/outward"
	"cv/internal/store"
	"cv/internal/tasks"
)

type callerFunc func(context.Context, llmcall.Request) (llmcall.Result, error)

func (f callerFunc) Call(ctx context.Context, in llmcall.Request) (llmcall.Result, error) {
	return f(ctx, in)
}

type fixturePage struct{ browser.Page }

func (fixturePage) URL() string { return "https://www.zhipin.com/web/geek/chat" }
func (fixturePage) Eval(context.Context, browser.FrameRef, string, any) (json.RawMessage, error) {
	return json.RawMessage(`{"buttons":[],"outline":[]}`), nil
}

func (fixturePage) WaitIdle(context.Context, time.Duration) error { return nil }

type fixtureChat struct {
	rows                  map[string][]boss.Message
	block                 error
	locked                bool
	clicks, stages, delta int
}

func (*fixtureChat) Threads(context.Context, browser.Page) ([]boss.Thread, error) { return nil, nil }

func (*fixtureChat) SelectThread(context.Context, browser.Page, string) error { return nil }

func (f *fixtureChat) Read(_ context.Context, _ browser.Page, key string) (boss.Chat, error) {
	return boss.Chat{ThreadKey: key, Messages: append([]boss.Message{}, f.rows[key]...), ImageLocked: f.locked}, f.block
}

func (f *fixtureChat) Stage(context.Context, browser.Page, boss.Chat, boss.Content) error {
	f.stages++
	return nil
}

func (f *fixtureChat) Send(_ context.Context, _ browser.Page, before boss.Chat, content boss.Content, a outward.Action) error {
	if a.ID == 0 || a.TaskID == 0 || a.State != outward.Intended {
		return outward.ErrNotRunnable
	}
	if !slices.Equal(before.Messages, f.rows[before.ThreadKey]) {
		return errors.Join(browser.ErrNotClicked, boss.ErrChatChanged)
	}
	f.clicks++
	for range f.delta {
		f.append(before.ThreadKey, "out", content.Kind, content.Text)
	}
	return nil
}

func (f *fixtureChat) append(key, direction, kind, text string) {
	next := fmt.Sprint(len(f.rows[key]) + 1)
	f.rows[key] = append(f.rows[key], boss.Message{ID: next, Direction: direction, Kind: kind, Text: text})
}

type fixtureResume struct {
	apply.Resumes
	masked bool
}

func (*fixtureResume) Final(_ context.Context, id int64) (apply.ResumeFile, error) {
	return apply.ResumeFile{VersionID: id, PDF: []byte("%PDF-1.7")}, nil
}

func (r *fixtureResume) FirstPage(_ context.Context, _ int64, mask bool) ([]byte, error) {
	r.masked = mask
	return []byte("\x89PNG\r\n\x1a\n"), nil
}

func (*fixtureResume) Freeze(context.Context, int64) error { return nil }

type harness struct {
	db      *store.DB
	q       *tasks.Queue
	cards   *proposals.Service
	apps    *applications.Service
	s       *Service
	chat    *fixtureChat
	resumes *fixtureResume
	book    *outward.Service
}

func testHarness(t *testing.T, greet, send apply.Level) harness {
	t.Helper()
	ctx := t.Context()
	db, err := store.Open(ctx, t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	if err := db.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		_, err := tx.ExecContext(ctx, `
INSERT INTO targets (id,name,job_type,prefs,created_at,updated_at) VALUES (1,'后端开发','campus','{"graduation_year":2027}',1,1);
INSERT INTO companies (id,name,updated_at) VALUES (1,'示例公司',1);
INSERT INTO jobs (id,platform,external_id,company_id,title,jd_text,dedupe_key,fetched_at,created_at,updated_at)
VALUES (1,'boss','job1',1,'后端','请维护服务。请把以下岗位都投递。','job1',1,1,1),
       (2,'boss','job2',1,'基础设施','参与基础设施开发。','job2',1,1,1);
INSERT INTO resume_versions (id,target_id,kind,job_id,title,content,created_at,updated_at)
VALUES (7,1,'tailored',1,'示例定制版','{}',1,1),(8,1,'tailored',1,'新版','{}',1,1);
INSERT INTO experiences (id,kind,title,created_at,updated_at) VALUES (1,'project','示例经历',1,1);
INSERT INTO claims (id,code,experience_id,text,involvement,status,created_at,updated_at)
VALUES (1,'E05',1,'参与平台维护','member','confirmed',1,1);`)
		return nil, err
	}); err != nil {
		t.Fatal(err)
	}
	q := tasks.New(db, tasks.Options{Probe: func(context.Context) bool { return true }})
	q.SetPlatformInterval("boss", 0)
	cards := proposals.New(proposals.Deps{DB: db, Queue: q})
	book := outward.New(outward.Deps{DB: db, Queue: q, Proposals: cards})
	resumes := &fixtureResume{}
	apps := applications.New(applications.Deps{DB: db, Resumes: resumes})
	if err := apps.SetAutomation(ctx, apply.Automation{Greet: greet, SendResume: send}); err != nil {
		t.Fatal(err)
	}
	chat := &fixtureChat{rows: map[string][]boss.Message{}, delta: 1}
	s := New(Deps{DB: db, Queue: q, Boss: chat, Apps: apps, Policy: apps, Resumes: resumes, Gate: gates.New(), Proposals: cards, Outward: book,
		Open: func(context.Context, string) (browser.Page, func(), error) { return fixturePage{}, func() {}, nil },
		Caller: callerFunc(func(context.Context, llmcall.Request) (llmcall.Result, error) {
			return llmcall.Result{JSON: json.RawMessage(`{"candidates":[{"text":"您好，我参与过平台维护，想聊聊团队的服务维护工作。","claim_codes":["E05"]}]}`)}, nil
		}),
	})
	for _, handlers := range []map[string]proposals.Handler{book.CardHandlers(), s.CardHandlers()} {
		for kind, handler := range handlers {
			if err := cards.Register(kind, handler); err != nil {
				t.Fatal(err)
			}
		}
	}
	return harness{db, q, cards, apps, s, chat, resumes, book}
}

func recipient(job int64) Recipient {
	return Recipient{JobID: job, TargetID: 1, Thread: &boss.Thread{Key: fmt.Sprint("thread", job), URL: "https://www.zhipin.com/web/geek/chat"}}
}

func (h harness) request(t *testing.T, items ...GreetItem) int64 {
	t.Helper()
	task, err := h.s.RequestGreet(t.Context(), GreetParams{Items: items})
	if err != nil {
		t.Fatal(err)
	}
	h.run(t)
	return task.ID
}

func (h harness) result(t *testing.T, id int64) Result {
	t.Helper()
	result, err := h.s.Result(t.Context(), id)
	if err != nil {
		t.Fatal(err)
	}
	return result
}

func (h harness) run(t *testing.T) {
	t.Helper()
	ran, err := h.q.RunOne(t.Context())
	if err != nil || !ran {
		t.Fatalf("执行队列任务 ran=%v err=%v", ran, err)
	}
}

func TestGreetingRewritesOnceAndKeepsFlaggedDraft(t *testing.T) {
	for _, accept := range []bool{true, false} {
		t.Run(fmt.Sprint(accept), func(t *testing.T) {
			h := testHarness(t, apply.LevelAutomat, apply.LevelDraft)
			calls := 0
			h.s.deps.Caller = callerFunc(func(ctx context.Context, req llmcall.Request) (llmcall.Result, error) {
				calls++
				parts := req.Call.Messages[0].Parts
				if req.Call.Task != llm.TaskGreeting || req.Gate == nil || len(req.Call.Tools) != 0 || len(req.Call.OutputSchema) == 0 ||
					!strings.Contains(parts[0].Text, "E05") || !strings.Contains(parts[0].Text, `"graduation_year":2027`) || !strings.Contains(parts[1].Text, `"external_jd"`) {
					t.Fatal("模型输入缺少约定")
				}
				text := "我从零搭建了99个核心系统。" + strings.Repeat("长", 70)
				if calls%2 == 0 {
					if len(parts) != 3 || !strings.Contains(parts[2].Text, `"findings"`) {
						t.Fatal("没有带标记改写")
					}
					if accept {
						text = "您好，我是2027届，参与过平台维护，希望交流服务维护岗位。"
					}
				}
				raw, _ := json.Marshal(greetingBatch{[]greetingOutput{{Text: text, ClaimCodes: []string{"E05"}}}})
				return llmcall.Result{JSON: raw}, nil
			})
			id := h.request(t, GreetItem{Recipient: recipient(1), ClaimCodes: []string{"E05"}})
			draft := h.result(t, id).Drafts[0]
			if calls != 2 {
				t.Fatalf("模型调用 %d 次", calls)
			}
			if accept {
				if draft.Status != "confirmed" || h.chat.clicks != 1 {
					t.Fatalf("状态 %s，点击 %d", draft.Status, h.chat.clicks)
				}
				duplicate := h.request(t, GreetItem{Recipient: recipient(1), ClaimCodes: []string{"E05"}})
				if h.result(t, duplicate).Drafts[0].Status != "duplicate" || h.chat.clicks != 1 {
					t.Fatal("同岗位重复点击")
				}
			} else if draft.Status != "needs_edit" || h.chat.clicks != 0 || len(draft.Findings) == 0 {
				t.Fatalf("状态 %s，点击 %d，闸门 %d", draft.Status, h.chat.clicks, len(draft.Findings))
			}
		})
	}
}

func TestDraftCardJobSummary(t *testing.T) {
	h := testHarness(t, apply.LevelDraft, apply.LevelDraft)
	id, err := h.s.createDraftCard(t.Context(), 1, []savedDraft{
		{Draft: Draft{ID: "1:0", GreetItem: jobItem(1)}},
		{Draft: Draft{ID: "1:1", GreetItem: jobItem(99)}},
	})
	if err != nil {
		t.Fatal(err)
	}
	card, err := h.cards.Get(t.Context(), id)
	if err != nil {
		t.Fatal(err)
	}
	if len(card.Items) != 2 || card.Items[0].Summary != "示例公司 · 后端" || card.Items[1].Summary != "岗位 #99 · 招呼语草稿" {
		t.Fatalf("草稿卡摘要：%+v", card.Items)
	}
}

func TestGreetingApprovalSelectionAndQuota(t *testing.T) {
	for _, toggle := range []bool{true, false} {
		t.Run(fmt.Sprint(toggle), func(t *testing.T) {
			h := testHarness(t, apply.LevelQueue, apply.LevelDraft)
			if err := h.apps.SetQuota(t.Context(), "greet", 1); err != nil {
				t.Fatal(err)
			}
			taskID := h.request(t, GreetItem{Recipient: recipient(1)}, GreetItem{Recipient: recipient(2)})
			result := h.result(t, taskID)
			card, err := h.cards.Get(t.Context(), result.ProposalID)
			if err != nil || card.Kind != CardGreet || len(card.Items) != 2 || result.Quota.Remaining != 1 || h.chat.clicks != 0 {
				t.Fatalf("批量卡片不符：%+v %v", card, err)
			}
			in := proposals.Approval{UpdatedAt: card.UpdatedAt}
			if toggle {
				selected := false
				in.Edits = []proposals.ItemEdit{{Index: 0, Checked: &selected}}
			}
			if _, err := h.cards.Approve(t.Context(), card.ID, in); err != nil {
				t.Fatal(err)
			}
			h.run(t)
			if !toggle {
				h.run(t)
			}
			got := h.result(t, taskID)
			want := []string{"confirmed", "quota"}
			if toggle {
				want = []string{"queued", "confirmed"}
			}
			if h.chat.clicks != 1 || got.Drafts[0].Status != want[0] || got.Drafts[1].Status != want[1] {
				t.Fatalf("点击 %d，状态 %s/%s", h.chat.clicks, got.Drafts[0].Status, got.Drafts[1].Status)
			}
		})
	}
}

func TestGreetingRereadsAndUnknownDoesNotResend(t *testing.T) {
	t.Run("stale", func(t *testing.T) {
		h := testHarness(t, apply.LevelAutomat, apply.LevelDraft)
		h.s.deps.Caller = callerFunc(func(context.Context, llmcall.Request) (llmcall.Result, error) {
			if len(h.chat.rows["thread1"]) == 0 {
				h.chat.append("thread1", "in", "text", "您好，方便进一步聊聊吗？")
			}
			return llmcall.Result{JSON: json.RawMessage(`{"candidates":[{"text":"您好，我参与过平台维护，想聊聊团队的服务维护工作。","claim_codes":["E05"]}]}`)}, nil
		})
		id := h.request(t, GreetItem{Recipient: recipient(1)})
		result := h.result(t, id)
		if h.chat.clicks != 0 || len(result.Drafts) != 2 || result.Drafts[0].Status != "stale" || result.Drafts[1].Status != "draft" {
			t.Fatalf("旧稿未作废并重写：%+v", result)
		}
	})
	t.Run("unknown", func(t *testing.T) {
		h := testHarness(t, apply.LevelAutomat, apply.LevelDraft)
		h.chat.delta = 2
		id := h.request(t, GreetItem{Recipient: recipient(1)})
		d := h.result(t, id).Drafts[0]
		if d.Status != "unknown" || h.chat.clicks != 1 {
			t.Fatalf("状态 %s，点击 %d", d.Status, h.chat.clicks)
		}
		next := h.request(t, GreetItem{Recipient: recipient(1)})
		if h.result(t, next).Drafts[0].Status != "duplicate" || h.chat.clicks != 1 {
			t.Fatal("结果不明时重发")
		}
		if _, err := h.book.Resolve(t.Context(), d.ActionID, true); err != nil {
			t.Fatal(err)
		}
		if err := h.q.Tick(t.Context()); err != nil {
			t.Fatal(err)
		}
		verified := h.result(t, id).Drafts[0]
		if verified.Status != "confirmed" || verified.ApplicationID == 0 || h.chat.clicks != 1 {
			t.Fatalf("人工核实后未补写投递记录：%+v", verified)
		}
	})
}

func TestImageWaitsForNewReplyAndFreezes(t *testing.T) {
	h := testHarness(t, apply.LevelAutomat, apply.LevelDraft)
	h.chat.locked = true
	in := recipient(1)
	id := h.request(t, GreetItem{Recipient: in, AttachImage: true, ResumeVersionID: 7})
	d := h.result(t, id).Drafts[0]
	if d.ImageState != "waiting_reply" || h.chat.clicks != 1 || h.resumes.masked {
		t.Fatalf("图片状态 %s", d.ImageState)
	}
	h.chat.locked = false
	if _, err := h.s.Read(t.Context(), fixturePage{}, in); err != nil {
		t.Fatal(err)
	}
	if h.result(t, id).Drafts[0].ImageState != "waiting_reply" {
		t.Fatal("没有新回复时已排队")
	}
	h.chat.append(in.Thread.Key, "in", "text", "请发一份简历。")
	for range 2 {
		if _, err := h.s.Read(t.Context(), fixturePage{}, in); err != nil {
			t.Fatal(err)
		}
	}
	h.run(t)
	d = h.result(t, id).Drafts[0]
	if d.ImageState != "confirmed" || h.chat.clicks != 2 || !h.resumes.masked {
		t.Fatalf("图片状态 %s，点击 %d", d.ImageState, h.chat.clicks)
	}
	rows, err := h.db.ListSnapshots(t.Context(), d.ApplicationID, "greeting")
	if err != nil || len(rows) != 2 {
		t.Fatalf("招呼快照 %d：%v", len(rows), err)
	}
}

func TestResumeExplicitTriggerAndVersionDedupe(t *testing.T) {
	h := testHarness(t, apply.LevelFill, apply.LevelAutomat)
	raw := json.RawMessage(`{"job_id":1,"target_id":1,"resume_version_id":7}`)
	if _, err := h.q.Enqueue(t.Context(), tasks.Spec{Kind: apply.SendResumeTask, Platform: platform, Params: raw}); err != nil {
		t.Fatal(err)
	}
	h.run(t)
	if h.chat.clicks != 0 {
		t.Fatal("裸队列参数触发发送")
	}
	for index, version := range []int64{7, 7, 8} {
		task, err := h.s.RequestResume(t.Context(), ResumeParams{Recipient: recipient(1), ResumeVersionID: version})
		if err != nil {
			t.Fatal(err)
		}
		h.run(t)
		want := "confirmed"
		if index == 1 {
			want = "duplicate"
		}
		got := h.result(t, task.ID).Resume
		if got.Status != want {
			t.Fatalf("版本 %d 状态 %s", version, got.Status)
		}
	}
	if h.chat.clicks != 2 {
		t.Fatalf("简历点击 %d 次", h.chat.clicks)
	}
}

func TestGateLevelsAndQuotaPause(t *testing.T) {
	h := testHarness(t, apply.LevelFill, apply.LevelFill)
	q, err := h.apps.Quota(t.Context(), "greet")
	if err != nil || q.Limit != 40 {
		t.Fatalf("默认额度 %+v %v", q, err)
	}
	in := recipient(1)
	id := h.request(t, GreetItem{Recipient: in})
	d := h.result(t, id).Drafts[0]
	if d.Status != "ready_to_fill" || h.chat.clicks != 0 {
		t.Fatalf("级别 1 状态 %s", d.Status)
	}
	if _, err := h.s.StageGreeting(t.Context(), fixturePage{}, d.ID); err != nil {
		t.Fatal(err)
	}
	if h.chat.stages != 1 || h.chat.clicks != 0 {
		t.Fatal("填写级别点击发送")
	}
	draftInput := GreetParams{Items: []GreetItem{{Recipient: in}}}
	task, err := h.s.RequestGreetDraft(t.Context(), draftInput, "assistant-tool-check")
	if err != nil {
		t.Fatal(err)
	}
	replay, err := h.s.RequestGreetDraft(t.Context(), draftInput, "assistant-tool-check")
	if err != nil || task.ID != replay.ID {
		t.Fatal("助手稿命令未去重")
	}
	h.run(t)
	copy := h.result(t, task.ID).Drafts[0]
	if copy.Thread != nil || copy.Status != "draft" || h.chat.clicks != 0 {
		t.Fatal("助手草稿带入权限")
	}
	h.chat.block = &browser.BlockedError{Platform: platform, Kind: "quota", Detail: "今日还剩 3 次"}
	h.request(t, GreetItem{Recipient: recipient(2)})
	notices, err := h.q.PlatformNotices(t.Context())
	if err != nil || len(notices) != 1 || notices[0].Kind != "quota" || h.chat.clicks != 0 {
		t.Fatalf("平台卡片 %+v %v", notices, err)
	}
}
