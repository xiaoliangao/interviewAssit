package main

// 第 10、11 步的接线：收信（E）、进度与日程（P）、Offer 与进度页（O）、备面与模拟（I）、面经与题库（K）、语音（V）。
// 接口约定在 internal/followup/contract.go。

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"os"
	"path/filepath"

	"cv/internal/browser/testsite"
	"cv/internal/dashboard"
	"cv/internal/followup"
	"cv/internal/inbound"
	"cv/internal/interview"
	"cv/internal/library"
	"cv/internal/offers"
	"cv/internal/progress"
	"cv/internal/tasks"
)

// offersRef、prepRef：O、I 接上前，P 确认卡片时调到它们就返回错误（卡片里的状态和日程照常写）。
type offersRef struct{ c *core }

func (r offersRef) Extract(ctx context.Context, applicationID, messageID int64, quote string) (int64, error) {
	if r.c.Offers == nil {
		return 0, errors.New("Offer 整理尚未就绪")
	}
	return r.c.Offers.Extract(ctx, applicationID, messageID, quote)
}

type prepRef struct{ c *core }

func (r prepRef) EnqueueBrief(ctx context.Context, applicationID int64, interviewID *int64) (int64, error) {
	if r.c.Prep == nil {
		return 0, errors.New("备面简报尚未就绪")
	}
	return r.c.Prep.EnqueueBrief(ctx, applicationID, interviewID)
}

func (r prepRef) SaveRecap(ctx context.Context, interviewID int64, recap followup.Recap) error {
	if r.c.Prep == nil {
		return errors.New("备面服务尚未就绪")
	}
	return r.c.Prep.SaveRecap(ctx, interviewID, recap)
}

// signalsRef 把 E 收进来的消息转给 P 识别。P 没接上时返回错误：消息留着 signal_at 为空，E 下次收取时补调。
type signalsRef struct{ c *core }

func (s signalsRef) Ingest(ctx context.Context, id int64) error {
	if s.c.Signals == nil {
		return errors.New("进度识别尚未就绪")
	}
	return s.c.Signals.Ingest(ctx, id)
}

func (s signalsRef) FromText(ctx context.Context, text string, conversationID int64) (int64, error) {
	if s.c.Signals == nil {
		return 0, errors.New("进度识别尚未就绪")
	}
	return s.c.Signals.FromText(ctx, text, conversationID)
}

// openFollowup 在 openApply 之后、助手之前调：助手的「加入题库」工具要用面经服务。
// 返回的函数在队列开跑以后调，启动收信的定时器和面经的每日排程。
func (c *core) openFollowup(ctx context.Context, queue *tasks.Queue) (start func(), err error) {
	// 自检不碰真实网站：面经采集改读本机测试站
	var libraryWeb library.Web = c.Web
	var demoSite *testsite.Site
	if checkMode() {
		demoSite = testsite.New()
		libraryWeb = demoLibraryWeb{demoSite}
	}
	c.Library = library.New(library.Deps{
		DB: c.DB, Queue: queue, Caller: c.Models, Proposals: c.Cards, Web: libraryWeb,
		Apps: c.Applications, Jobs: c.Jobs, Profile: c.Profile, Log: c.Log, TestMode: checkMode(),
	})
	c.Inbound = inbound.New(inbound.Deps{
		DB: c.DB, Secrets: c.Secrets, Queue: queue, Signals: signalsRef{c}, Boss: c.Boss,
		Log: slog.New(appLogHandler{c.Log}), TestMode: checkMode(),
	})
	notices.c = c
	if c.Interview, err = interview.New(interview.Deps{
		DB: c.DB, Layout: c.DB.Layout, Queue: queue, Caller: c.Models, Proposals: c.Cards,
		Apps: c.Applications, Profile: c.Profile, Jobs: c.Jobs, Library: c.Library, Search: c.Web, Log: c.Log,
		RecordVoiceBrief: recordVoiceBrief,
	}); err != nil {
		return nil, err
	}
	c.Prep = c.Interview
	for kind, handler := range c.Interview.CardHandlers() {
		if err := c.Cards.Register(kind, handler); err != nil {
			return nil, err
		}
	}
	c.Progress = progress.New(progress.Deps{
		DB: c.DB, Queue: queue, Caller: c.Models, Proposals: c.Cards, Apps: c.Applications, Jobs: c.Jobs,
		Offers: offersRef{c}, Library: c.Library, Prep: prepRef{c}, Notifier: notices, Log: c.Log.Log,
		Triage: c.mailTriage(),
	})
	c.Signals = c.Progress
	c.OfferService = offers.New(offers.Deps{
		DB: c.DB, Queue: queue, Caller: c.Models, Proposals: c.Cards, Outward: c.Outward, Boss: c.Boss,
		Apps: c.Applications, Agenda: c.Progress, Log: slog.New(appLogHandler{c.Log}),
		Stoppers: []followup.Stopper{greetStopper{c.DB}, draftStopper{c.DB}, c.Library},
	})
	c.Offers = c.OfferService
	for kind, handler := range c.OfferService.CardHandlers() {
		if err := c.Cards.Register(kind, handler); err != nil {
			return nil, err
		}
	}
	c.Dashboard = dashboard.New(dashboard.Deps{DB: c.DB})
	for kind, handler := range c.Progress.CardHandlers() {
		if err := c.Cards.Register(kind, handler); err != nil {
			return nil, err
		}
	}
	if err := c.Progress.EnsureSchedules(ctx); err != nil {
		return nil, err
	}
	notices.shielded = func(ctx context.Context) bool {
		st, err := c.Progress.State(ctx)
		return err == nil && st.On
	}
	return func() {
		go func() {
			if err := c.Progress.Run(ctx); err != nil && !errors.Is(err, context.Canceled) {
				logf("日程提醒和面试护盾停了：%v", err)
			}
		}()
		go func() {
			if err := c.Inbound.Run(ctx); err != nil && !errors.Is(err, context.Canceled) {
				logf("收信定时器停了：%v", err)
			}
		}()
		off, err := c.Library.StartDaily(ctx)
		if err != nil {
			logf("面经采集日程：%v", err)
			off = func() {}
		}
		c.offLibrary = func() {
			off()
			if demoSite != nil {
				demoSite.Close()
			}
		}
	}, nil
}

var _ followup.Signals = signalsRef{}

// recordVoiceBrief 只在自检时用：快嘴的开场材料（已脱敏）不经过假模型服务，追加进同一份 requests.jsonl，
// demo-check.sh 的泄露扫描能扫到。正式运行时不记（interview 自己写 App 日志）。
func recordVoiceBrief(_ context.Context, brief followup.Brief) error {
	if demoCheckDir == "" {
		return nil
	}
	line, err := json.Marshal(map[string]any{"kind": "voice.brief", "brief": brief})
	if err != nil {
		return err
	}
	f, err := os.OpenFile(filepath.Join(demoCheckDir, "requests.jsonl"), os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	defer f.Close()
	_, err = f.Write(append(line, '\n'))
	return err
}

// mailTriage：邮件分拣用 Jev（openApply 里建好）；没有 Jev 时返回 nil 接口，所有邮件照常交给主模型
func (c *core) mailTriage() progress.Triage {
	if c.Jev == nil {
		return nil
	}
	return c.Jev
}
