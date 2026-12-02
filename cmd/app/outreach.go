package main

import (
	"context"
	"errors"

	"cv/internal/browser"
	"cv/internal/outreach"
)

type OutreachBinding struct{ c *core }

func (b OutreachBinding) Greet(ctx context.Context, jobIDs []int64) (int64, error) {
	target, err := b.c.Profile.CurrentTarget(ctx)
	if err != nil {
		return 0, err
	}
	if target <= 0 {
		return 0, errors.New("请先设置当前求职方向")
	}
	in := outreach.GreetParams{Items: make([]outreach.GreetItem, 0, len(jobIDs))}
	for _, id := range jobIDs {
		in.Items = append(in.Items, outreach.GreetItem{Recipient: outreach.Recipient{JobID: id, TargetID: target}})
	}
	task, err := b.c.Outreach.RequestGreet(ctx, in)
	return task.ID, err
}

type GreetingResult struct{ outreach.Result }

func (b OutreachBinding) Result(ctx context.Context, taskID int64) (GreetingResult, error) {
	r, err := b.c.Outreach.Result(ctx, taskID)
	return GreetingResult{r}, err
}

func (c *core) openVisibleGreeting(_ context.Context, kind browser.SessionKind, address string, testMode bool) (browser.Page, func(), error) {
	if c.Browser == nil {
		return nil, nil, errors.New("浏览器尚未就绪")
	}
	permit := func(next string) bool {
		return browser.ValidateURL(next, testMode) == nil && (browser.PlatformOf(next) == "boss" || testMode && browser.PlatformOf(next) == "local")
	}
	return c.Browser.OpenGuarded(kind, address, permit, nil)
}
