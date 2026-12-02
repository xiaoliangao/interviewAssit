package main

// 第 10、11 步的接线：收信（E）、进度与日程（P）、Offer 与进度页（O）、备面与模拟（I）、面经与题库（K）、语音（V）。
// 接口约定在 internal/followup/contract.go。

import (
	"context"
	"encoding/json"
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

// openFollowup 在 openApply 之后、助手之前调：助手的「加入题库」工具要用面经服务。
func (c *core) openFollowup(ctx context.Context, queue *tasks.Queue) (err error) {
	// 自检不碰真实网站：面经采集改读本机测试站
	var libraryWeb library.Web = c.Web
	if checkMode() {
		demoSite := testsite.New()
		c.closeDemoSite = demoSite.Close
		libraryWeb = demoLibraryWeb{demoSite}
	}
	c.Library = library.New(library.Deps{
		DB: c.DB, Queue: queue, Caller: c.Models, Proposals: c.Cards, Web: libraryWeb,
		Apps: c.Applications, Jobs: c.Jobs, Profile: c.Profile, Log: c.Log, TestMode: checkMode(),
	})
	if c.Interview, err = interview.New(interview.Deps{
		DB: c.DB, Layout: c.DB.Layout, Queue: queue, Caller: c.Models, Proposals: c.Cards,
		Apps: c.Applications, Profile: c.Profile, Jobs: c.Jobs, Library: c.Library, Search: c.Web, Log: c.Log,
		RecordVoiceBrief: recordVoiceBrief,
	}); err != nil {
		return err
	}
	for kind, handler := range c.Interview.CardHandlers() {
		if err := c.Cards.Register(kind, handler); err != nil {
			return err
		}
	}
	c.Progress = progress.New(progress.Deps{
		DB: c.DB, Queue: queue, Caller: c.Models, Proposals: c.Cards, Apps: c.Applications, Jobs: c.Jobs,
		Library: c.Library, Prep: c.Interview, Log: c.Log.Log,
		Triage: c.mailTriage(),
	})
	c.Applications.SetProgressConfirmed(c.Progress.ConfirmAssistantProgress)
	c.OfferService = offers.New(offers.Deps{
		DB: c.DB, Queue: queue, Caller: c.Models, Proposals: c.Cards, Outward: c.Outward, Boss: c.Boss,
		Apps: c.Applications, Agenda: c.Progress, Log: slog.New(appLogHandler{log: c.Log, module: "offers"}),
		Stoppers: []followup.Stopper{greetStopper{c.DB}, draftStopper{c.DB}, c.Library},
	})
	c.Progress.SetOffers(c.OfferService)
	c.notices = &notifier{db: c.DB, shield: c.Progress, shell: c.shell}
	c.Progress.SetNotifier(c.notices)
	c.Inbound = inbound.New(inbound.Deps{
		DB: c.DB, Secrets: c.Secrets, Queue: queue, Signals: c.Progress, Boss: c.Boss,
		Log: slog.New(appLogHandler{log: c.Log, module: "inbound"}), TestMode: checkMode(),
	})
	for kind, handler := range c.OfferService.CardHandlers() {
		if err := c.Cards.Register(kind, handler); err != nil {
			return err
		}
	}
	c.Dashboard = dashboard.New(dashboard.Deps{DB: c.DB})
	for kind, handler := range c.Progress.CardHandlers() {
		if err := c.Cards.Register(kind, handler); err != nil {
			return err
		}
	}
	return c.Progress.EnsureSchedules(ctx)
}

func (c *core) shielded(ctx context.Context) bool {
	st, err := c.Progress.State(ctx)
	return err != nil || st.On
}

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
