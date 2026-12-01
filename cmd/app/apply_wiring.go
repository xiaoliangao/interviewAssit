package main

// 第 9 步「定制与投递」的接线：闸门（G）、简历版本和定制（T）、投递（M）。
// BOSS 打招呼（B）和网申助手（A）也在这里。

import (
	"context"
	"cv/internal/core/proposals"
	"cv/internal/store"
	"database/sql"
	"errors"
	"log"
	"log/slog"
	"strings"
	"time"

	"cv/internal/agent"
	"cv/internal/applications"
	"cv/internal/applier"
	"cv/internal/applog"
	"cv/internal/browser"
	"cv/internal/browser/boss"
	"cv/internal/browser/page"
	"cv/internal/gates"
	"cv/internal/jev"
	"cv/internal/outreach"
	"cv/internal/resume"
	"cv/internal/tailor"
	"cv/internal/tasks"

	"github.com/egoist/mygo"
)

func (c *core) openApply(ctx context.Context, queue *tasks.Queue) error {
	gate := gates.New()
	// 排版程序随 App 打包在 Resources/bin/typst；找不到时简历页报「排版程序没准备好」，其余照常
	var renderer *resume.Renderer
	if resources, err := mygo.App.Path(mygo.PathResources); err == nil {
		rctx, cancel := context.WithTimeout(ctx, 10*time.Second)
		renderer, err = resume.NewRenderer(rctx, resume.ResourceTypst(resources), resume.PlatformFontPaths())
		cancel()
		if err != nil {
			log.Printf("排版程序没准备好：%v", err)
			renderer = nil
		}
	}
	c.Tailor = tailor.New(tailor.Deps{
		DB: c.DB, Queue: queue, Caller: c.Models, Profile: c.Profile, Jobs: c.Jobs, Gate: gate,
		Renderer: renderer, ReadPDF: c.readPDF, Registry: c.DB.Registry(c.Sealer), Now: time.Now, Log: c.Log.Log,
	})
	c.Applications = applications.New(applications.Deps{
		DB: c.DB, Queue: queue, Proposals: c.Cards, Caller: c.Models, Jobs: c.Jobs, Profile: c.Profile,
		Postings: c.Collect, Fetch: c.Web, Intake: c.Intake, ReadPDF: c.readPDF, Resumes: c.Tailor,
		Now: time.Now, Log: c.Log.Log,
		// 助手进度卡片确认后：面试安排落表、排备面简报（第 10 步 P，同一个事务）
		ProgressConfirmed: func(ctx context.Context, tx *sql.Tx, card applications.ProgressCard, item proposals.Item, eventID int64) ([]store.Change, error) {
			if c.Progress == nil {
				return nil, nil
			}
			return c.Progress.ConfirmAssistantProgress(ctx, tx, card, item, eventID)
		},
	})
	for kind, handler := range c.Applications.CardHandlers() {
		if err := c.Cards.Register(kind, handler); err != nil {
			return err
		}
	}
	// BOSS 打招呼和发简历（B）：后台开的聊天页走同一个让出期和限频；填好后由你在网页上点发送（级别 1）
	c.Boss = boss.New(boss.Deps{DB: c.DB, Open: c.openHidden, Gate: queue, TestMode: checkMode()})
	c.Outreach = outreach.New(outreach.Deps{
		DB: c.DB, Queue: queue, Caller: c.Models, Boss: c.Boss, Open: c.Boss.OpenChat,
		Apps: c.Applications, Resumes: c.Tailor, Policy: c.Applications, Gate: gate,
		Proposals: c.Cards, Outward: c.Outward, Log: slog.New(appLogHandler{c.Log}),
	})
	for kind, handler := range c.Outreach.CardHandlers() {
		if err := c.Cards.Register(kind, handler); err != nil {
			return err
		}
	}
	// 网申助手（A）：在可见的浏览器窗口里填，停在提交前；你点提交后由确认卡冻结快照、记已投递
	registry := c.DB.Registry(c.Sealer)
	// Jev（11-30 加）：网申里的小决定和级别 3 的提交闸门。key 在 secrets.json 的 jev.api_key；
	// 自检指向假模型服务（scripts/fake_model/jev.py），请求进同一份 requests.jsonl。
	jevBase := ""
	if demoModelURL != "" {
		jevBase = strings.TrimSuffix(strings.TrimRight(demoModelURL, "/"), "/v1")
	}
	c.Jev = jev.New(jev.Config{BaseURL: jevBase, Secrets: c.Secrets, DB: c.DB, Budget: c.Models, Redactor: c.Models, Log: c.Log.Log})
	c.Applier = applier.New(applier.Deps{
		DB: c.DB, Queue: queue, Caller: c.Models, Jev: c.Jev, Memory: c.Memory,
		Tools: page.New(page.Deps{Gate: queue, Values: page.RegistryValues(registry), Files: page.AttachmentFiles(c.DB, c.DB.Layout.Root)}),
		Open:  c.openApplyPage, Apps: c.Applications, Resumes: c.Tailor,
		Policy: c.Applications, Windows: c.Applications, Rules: c.Applications, Presets: c.Applications,
		Gate: gate, Values: page.RegistryValues(registry), Jobs: c.Jobs, Experiences: c.Profile,
		Sites: c.Collect, Search: c.Web, Proposals: c.Cards, Outward: c.Outward,
		Log: slog.New(appLogHandler{c.Log}), TestMode: checkMode(),
	})
	for kind, handler := range c.Applier.CardHandlers() {
		if err := c.Cards.Register(kind, handler); err != nil {
			return err
		}
	}
	return c.Applications.EnsureSchedules(ctx)
}

// openApplyPage 给网申助手开一页：在浏览器窗口的求职会话里打开（你看得见、能接手），
// 加载前装好导航保护；每次顶层导航后在后台看一眼是不是提交成功了。
func (c *core) openApplyPage(ctx context.Context, applicationID int64, address string, permit func(string) bool) (browser.Page, func(), error) {
	if c.Browser == nil {
		return nil, nil, errors.New("浏览器尚未就绪，请稍后再试")
	}
	observe := func(p browser.Page, _ string) {
		go func() {
			// 导航回调在界面线程：等页面稳定后在后台读
			time.Sleep(800 * time.Millisecond)
			if _, err := c.Applier.ObserveSubmission(context.WithoutCancel(ctx), applicationID, p); err != nil {
				_ = c.Log.Log(context.Background(), "", slog.LevelWarn, "网申提交检测失败："+err.Error())
			}
		}()
	}
	p, release, err := c.Browser.OpenGuarded(browser.SessionJobs, address, permit, observe)
	if err != nil {
		return nil, nil, err
	}
	c.applyPages.set(p, applicationID)
	return p, func() {
		// 不在这里调 c.Applier.ClosePage：关页由网申助手在自己的锁里发起，回调它会重入同一把锁
		release()
		c.applyPages.drop(p)
	}, nil
}

// appLogHandler 把 slog 的记录写进 App 日志（日志自己会遮登记值）；只留消息，不带属性。
type appLogHandler struct{ l *applog.Logger }

func (h appLogHandler) Enabled(context.Context, slog.Level) bool { return true }
func (h appLogHandler) Handle(ctx context.Context, r slog.Record) error {
	return h.l.Log(ctx, "", r.Level, r.Message)
}
func (h appLogHandler) WithAttrs([]slog.Attr) slog.Handler { return h }
func (h appLogHandler) WithGroup(string) slog.Handler      { return h }

// greetingDraft 是助手「起草招呼语」：只起草不发（不带会话），按助手给的幂等键排一次。
func (c *core) greetingDraft(ctx context.Context, r agent.GreetingRequest, key string) (int64, error) {
	if c.Outreach == nil {
		return 0, errors.New("BOSS 打招呼尚未就绪")
	}
	task, err := c.Outreach.RequestGreetDraft(ctx, outreach.GreetParams{Items: []outreach.GreetItem{{
		Recipient: outreach.Recipient{ApplicationID: r.ApplicationID, JobID: r.JobID, TargetID: r.TargetID},
	}}}, key)
	return task.ID, err
}
