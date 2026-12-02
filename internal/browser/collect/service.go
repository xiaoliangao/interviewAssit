// Package collect 在内置浏览器中只读采集岗位和牛客正文。
package collect

import (
	"context"
	"errors"
	"log/slog"
	"net/netip"
	"net/url"
	"strings"
	"time"

	"cv/internal/browser"
	"cv/internal/browser/boss"
	"cv/internal/browser/page"
	"cv/internal/core/llmcall"
	"cv/internal/jobs"
	"cv/internal/profile"
	"cv/internal/store"
	"cv/internal/tasks"
	"cv/pagescripts"
)

const pageTimeout = 25 * time.Second

type TargetSource interface {
	CurrentTarget(context.Context) (int64, error)
	Targets(context.Context) ([]profile.Target, error)
}

type Deps struct {
	AfterManual   func(context.Context) error
	DB            *store.DB
	Store         jobs.Store
	Targets       TargetSource
	Queue         *tasks.Queue
	Report        func(context.Context, int64, error) error
	Caller        llmcall.Caller
	Sessions      browser.Sessions
	Open          boss.PageOpener
	Gate          browser.Gate
	Log           *slog.Logger
	Now           func() time.Time
	TestMode      bool
	BOSSSearchURL string
	Pause         func(context.Context, time.Duration) error
}

type Service struct {
	deps  Deps
	boss  *boss.Client
	tools *page.Tools
}

var (
	_ jobs.PostingReader = (*Service)(nil)
	_ jobs.ArticleReader = (*Service)(nil)
	_ jobs.Checker       = (*Service)(nil)
)

type readGate struct{}

func (readGate) Wait(ctx context.Context, _ string) error { return ctx.Err() }

func New(deps Deps) *Service {
	if deps.Log == nil {
		deps.Log = slog.Default()
	}
	if deps.Now == nil {
		deps.Now = time.Now
	}
	if deps.Gate == nil && deps.Queue != nil {
		deps.Gate = deps.Queue
	}
	if deps.Report == nil && deps.Queue != nil {
		deps.Report = deps.Queue.ReportPlatformIssue
	}
	if deps.Open == nil {
		deps.Open = deps.Sessions.OpenHidden
	}
	if deps.Pause == nil {
		deps.Pause = pause
	}
	s := &Service{deps: deps, tools: page.New(page.Deps{Gate: readGate{}})}
	s.boss = boss.New(boss.Deps{
		DB: deps.DB, Log: deps.Log, Open: deps.Open, Gate: deps.Gate, Now: deps.Now,
		TestMode: deps.TestMode, SearchURL: deps.BOSSSearchURL, Pause: deps.Pause,
	})
	if deps.Queue != nil {
		deps.Queue.RegisterWith(jobs.CollectTask, s.runTask, tasks.TaskOptions{Network: true})
	}
	return s
}

func pause(ctx context.Context, duration time.Duration) error {
	timer := time.NewTimer(duration)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-timer.C:
		return nil
	}
}

func (s *Service) validate(raw string) error {
	if err := browser.ValidateURL(raw, s.deps.TestMode); err != nil {
		return err
	}
	u, _ := url.Parse(raw)
	host := strings.ToLower(strings.TrimSuffix(u.Hostname(), "."))
	if s.deps.TestMode && isFixture(raw) {
		return nil
	}
	if !strings.Contains(host, ".") || strings.HasSuffix(host, ".localhost") || strings.HasSuffix(host, ".local") {
		return errors.New("后台采集只打开公开站点")
	}
	if ip, err := netip.ParseAddr(host); err == nil {
		ip = ip.Unmap()
		if !ip.IsGlobalUnicast() || ip.IsPrivate() {
			return errors.New("后台采集只打开公开站点")
		}
	}
	return nil
}

func isFixture(raw string) bool { return browser.PlatformOf(raw) == "local" }

func domainIs(host, base string) bool {
	return host == base || strings.HasSuffix(host, "."+base)
}

func evaluate(ctx context.Context, p browser.Page, name string, input, dest any) error {
	script := pagescripts.Script("page/" + name)
	raw, err := p.Eval(ctx, "", script.Body, input)
	if err != nil {
		return err
	}
	if script.Decode(raw, dest) != nil {
		return browser.ErrScriptResult
	}
	return nil
}

func (s *Service) gate(ctx context.Context, platform string) error {
	if s.deps.Gate == nil {
		return errors.New("浏览器采集闸门未配置")
	}
	return s.deps.Gate.Wait(ctx, platform)
}

func (s *Service) withPage(ctx context.Context, kind browser.SessionKind, raw string, read func(context.Context, browser.Page) error) error {
	if err := s.validate(raw); err != nil {
		return err
	}
	if kind == browser.SessionBoss {
		return s.boss.WithPage(ctx, raw, read)
	}
	ctx, cancel := context.WithTimeout(ctx, pageTimeout)
	defer cancel()
	p, closePage, err := s.open(ctx, kind, raw)
	if err != nil {
		return err
	}
	defer closePage()
	return read(ctx, p)
}

func (s *Service) open(ctx context.Context, kind browser.SessionKind, raw string) (browser.Page, func(), error) {
	platform := platformKey(raw)
	if err := s.gate(ctx, platform); err != nil {
		return nil, nil, err
	}
	p, closePage, err := s.deps.Open(ctx, kind, raw, s.deps.TestMode)
	if err != nil {
		return nil, nil, err
	}
	if err := s.validate(p.URL()); err != nil {
		closePage()
		return nil, nil, err
	}
	if err := p.WaitIdle(ctx, 350*time.Millisecond); err != nil {
		closePage()
		return nil, nil, err
	}
	return p, closePage, nil
}

func platformKey(raw string) string {
	if platform := detectPlatform(raw, ""); platform != jobs.PlatformOfficial {
		return platform
	}
	return browser.PlatformOf(raw)
}
