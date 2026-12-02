package outreach

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"strings"
	"testing"

	"cv/internal/apply"
	"cv/internal/browser"
	"cv/internal/browser/boss"
	"cv/internal/core/llmcall"
	"cv/internal/core/proposals"
	"cv/internal/jobs"
	"cv/internal/outward"
	"cv/internal/store"
)

type fixtureEntry struct {
	mode                  string
	opens, entries, reads int
	visible               bool
}

func (f *fixtureEntry) OpenGreeting(_ context.Context, _ boss.GreetingJob, visible boss.PageOpener) (browser.Page, func(), error) {
	f.opens++
	f.visible = visible != nil
	if f.mode == "openLimit" {
		return nil, nil, boss.ErrDailyLimit
	}
	return fixturePage{}, func() {}, nil
}
func (f *fixtureEntry) EnterGreeting(_ context.Context, _ browser.Page, _ boss.GreetingJob, a outward.Action) error {
	if a.TaskID == 0 || a.State != outward.Intended || a.Kind != outward.Greet || a.TargetRef != "jobs/1" {
		return errors.New("缺少岗位意图")
	}
	f.entries++
	return nil
}
func (f *fixtureEntry) GreetingDestination(_ context.Context, _ browser.Page, j boss.GreetingJob) (*boss.Thread, bool, error) {
	switch f.mode {
	case "automatic":
		return nil, true, nil
	case "prior":
		return nil, false, boss.ErrPriorMessages
	case "unrecognized":
		return nil, false, boss.ErrGreetingUnrecognized
	case "accessLimit":
		return nil, false, boss.ErrDailyLimit
	case "wrong":
		return nil, false, boss.ErrWrongThread
	case "limit":
		return nil, false, &browser.BlockedError{Kind: "quota", Platform: "boss", Detail: "今日沟通已达上限"}
	}
	return &boss.Thread{Key: "thread1", JobKey: j.Key, URL: "https://www.zhipin.com/web/geek/chat"}, false, nil
}
func (f *fixtureEntry) GreetingDetail(_ context.Context, addr string) (jobs.Posting, error) {
	f.reads++
	if f.mode == "incomplete" {
		return jobs.Posting{}, boss.ErrIncomplete
	}
	return jobs.Posting{Platform: "boss", ExternalID: "job1", URL: addr, Title: "后端", Company: "示例公司", Detail: jobs.Full, JD: "参与订单服务维护。"}, nil
}

func jobItem(id int64) GreetItem { return GreetItem{Recipient: Recipient{JobID: id, TargetID: 1}} }

func TestJobGreetingOutcome(t *testing.T) {
	if _, err := boss.SiteOutline(t.Context(), fixturePage{}); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		mode, status string
		clicks       int
	}{
		{"chat", "confirmed", 1}, {"automatic", "confirmed", 0}, {"wrong", "skipped", 0}, {"prior", "skipped", 0}, {"unrecognized", "skipped", 0}, {"openLimit", "quota", 0}, {"accessLimit", "quota", 0}, {"limit", "unknown", 0},
	} {
		t.Run(tc.mode, func(t *testing.T) {
			h := testHarness(t, apply.LevelAutomat, apply.LevelDraft)
			entry := &fixtureEntry{mode: tc.mode}
			h.s.deps.JobChat = entry
			items := []GreetItem{jobItem(1)}
			if tc.mode == "limit" {
				items = append(items, jobItem(2))
			}
			id := h.request(t, items...)
			result := h.result(t, id)
			d := result.Drafts[0]
			if d.Status != tc.status || entry.visible || h.chat.clicks != tc.clicks {
				t.Fatalf("草稿 %+v，写入和点击 %+v", d, h.chat)
			}
			if tc.mode == "openLimit" || tc.mode == "accessLimit" {
				if result.HoldCardID == 0 || d.Reason != greetingAccessLimitReason || (tc.mode == "openLimit" && entry.entries != 0) {
					t.Fatalf("访问额度没有单独记录 %+v", result)
				}
				return
			}
			if tc.mode == "limit" {
				if result.HoldCardID == 0 || result.Drafts[1].Status != "quota" {
					t.Fatalf("平台额度未停批 %+v", result)
				}
			}
			if tc.status == "confirmed" {
				app, err := h.apps.Get(t.Context(), d.ApplicationID)
				if err != nil || app.Status != apply.StatusGreeted {
					t.Fatalf("投递 %+v %v", app, err)
				}
				if tc.mode == "automatic" && !strings.Contains(d.Reason, "关闭自动招呼语") {
					t.Fatal(d.Reason)
				}
			} else if entry.entries != 1 || d.ApplicationID != 0 {
				t.Fatalf("重复点击或错误记账 %+v", d)
			}
		})
	}
}

func TestJobGreetingSummaryAndQuota(t *testing.T) {
	for _, mode := range []string{"full", "incomplete", "quota"} {
		t.Run(mode, func(t *testing.T) {
			level := apply.LevelDraft
			if mode == "quota" {
				level = apply.LevelAutomat
			}
			h := testHarness(t, level, apply.LevelDraft)
			err := h.db.Write(t.Context(), func(tx *sql.Tx) ([]store.Change, error) {
				_, err := tx.ExecContext(t.Context(), `UPDATE jobs SET detail='summary',jd_text=NULL,url='https://www.zhipin.com/job_detail/job1.html' WHERE id=1`)
				return nil, err
			})
			if err != nil {
				t.Fatal(err)
			}
			entry := &fixtureEntry{mode: mode}
			h.s.deps.JobChat = entry
			h.s.deps.Jobs = jobs.New(jobs.Deps{DB: h.db, Queue: h.q})
			if err := h.apps.SetQuota(t.Context(), "greet", 0); err != nil {
				t.Fatal(err)
			}
			calls := 0
			h.s.deps.Caller = callerFunc(func(ctx context.Context, req llmcall.Request) (llmcall.Result, error) {
				calls++
				row, _, err := h.s.selectedJob(ctx, 1)
				if err != nil || row.Detail != "full" || !strings.Contains(req.Call.Messages[0].Parts[1].Text, row.JdText.String) {
					t.Fatalf("缺少完整详情 %+v %v", row, err)
				}
				return llmcall.Result{JSON: json.RawMessage(`{"candidates":[{"text":"您好，我参与过平台维护，想聊聊团队的服务维护工作。","claim_codes":["E05"]}]}`)}, nil
			})
			result := h.result(t, h.request(t, jobItem(1)))
			if entry.opens != 0 || h.chat.clicks != 0 {
				t.Fatal("只起草或额度耗尽时打开了沟通页")
			}
			switch mode {
			case "full":
				if entry.reads != 1 || calls != 1 || result.DraftCardID == 0 {
					t.Fatal(result)
				}
			case "incomplete":
				if entry.reads != 1 || calls != 0 || result.Drafts[0].Reason == "" || result.Drafts[0].Status != "skipped" {
					t.Fatal(result)
				}
			case "quota":
				if entry.reads != 0 || calls != 0 || result.HoldCardID == 0 {
					t.Fatal(result)
				}
			}
		})
	}
}

func TestJobGreetingApprovalEdits(t *testing.T) {
	h := testHarness(t, apply.LevelQueue, apply.LevelDraft)
	entry := &fixtureEntry{}
	h.s.deps.JobChat = entry
	task := h.request(t, jobItem(1), jobItem(2))
	result := h.result(t, task)
	card, err := h.cards.Get(t.Context(), result.ProposalID)
	if err != nil || entry.opens != 0 || len(card.Items) != 2 {
		t.Fatalf("审批前已开页或缺少卡片 %+v %v", card, err)
	}
	var payload CardItem
	if err := json.Unmarshal(card.Items[0].Payload, &payload); err != nil {
		t.Fatal(err)
	}
	payload.Text = "您好，我做过平台维护，想了解团队的工作。"
	raw, _ := json.Marshal(payload)
	off := false
	_, err = h.cards.Approve(t.Context(), card.ID, proposals.Approval{UpdatedAt: card.UpdatedAt, Edits: []proposals.ItemEdit{{Index: 0, Payload: raw}, {Index: 1, Checked: &off}}})
	if err != nil {
		t.Fatal(err)
	}
	h.run(t)
	if entry.opens != 1 || h.chat.clicks != 1 || h.chat.rows["thread1"][0].Text != payload.Text {
		t.Fatal(h.result(t, task))
	}
}

// 夹具只在模拟用户按下发送之后提供回执，自动发送的调用仍由 clicks 单独计数。
type manualFixture struct{ *fixtureChat }

func (f manualFixture) Stage(ctx context.Context, p browser.Page, before boss.Chat, content boss.Content) error {
	if err := f.fixtureChat.Stage(ctx, p, before, content); err != nil {
		return err
	}
	f.append(before.ThreadKey, "out", "text", content.Text)
	return nil
}
func TestJobGreetingVisibleManualReceipt(t *testing.T) {
	h := testHarness(t, apply.LevelFill, apply.LevelDraft)
	entry := &fixtureEntry{}
	h.s.deps.JobChat = entry
	h.s.deps.Boss = manualFixture{h.chat}
	h.s.deps.Visible = func(context.Context, browser.SessionKind, string, bool) (browser.Page, func(), error) {
		return fixturePage{}, func() {}, nil
	}
	result := h.result(t, h.request(t, jobItem(1)))
	if !entry.visible || h.chat.stages != 1 || h.chat.clicks != 0 || result.Drafts[0].Status != "confirmed" {
		t.Fatal(result)
	}
	again := h.result(t, h.request(t, jobItem(1)))
	if again.Drafts[0].Status != "skipped" || again.Drafts[0].Reason != "已打过招呼" || entry.opens != 1 {
		t.Fatal(again)
	}
}
