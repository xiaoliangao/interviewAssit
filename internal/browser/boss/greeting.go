package boss

import (
	"context"
	"errors"
	"net/url"
	"time"

	"cv/internal/browser"
	"cv/internal/jobs"
	"cv/internal/outward"
)

// GreetingDetail 沿用采集的额度、登录检查和详情解析。
func (c *Client) GreetingDetail(ctx context.Context, address string) (jobs.Posting, error) {
	post, err := c.openDetail(ctx, detailRead{address: address, logOutline: true}, nil)
	if err != nil {
		return jobs.Posting{}, err
	}
	return post, nil
}

func (c *Client) OpenGreeting(ctx context.Context, job GreetingJob, visible PageOpener) (browser.Page, func(), error) {
	if _, key := jobURL(job.URL, c.testMode); key == "" || key != job.Key {
		return nil, nil, ErrWrongThread
	}
	opener := *c
	if visible != nil {
		opener.open = visible
	}
	return opener.Open(ctx, job.URL)
}

func (c *Client) EnterGreeting(ctx context.Context, p browser.Page, job GreetingJob, a outward.Action) error {
	if a.ID <= 0 || a.TaskID <= 0 || a.State != outward.Intended || a.Kind != outward.Greet {
		return outward.ErrNotRunnable
	}
	if p == nil || p.Session() != browser.SessionBoss {
		return errors.Join(browser.ErrNotClicked, ErrWrongThread)
	}
	if err := c.gatePage(ctx); err != nil {
		return errors.Join(browser.ErrNotClicked, err)
	}
	address := p.URL()
	if err := c.CheckAccess(ctx, p); err != nil {
		return errors.Join(browser.ErrNotClicked, err)
	}
	if _, key := jobURL(address, c.testMode); key == "" || key != job.Key {
		return errors.Join(browser.ErrNotClicked, ErrWrongThread)
	}
	out, err := c.chatEval(ctx, p, chatRequest{Op: "enter_job", Address: address})
	if err != nil && out.Status != "" {
		return errors.Join(browser.ErrNotClicked, err)
	}
	return err
}

// 首次入口可能触发平台招呼。关闭浮层、继续沟通各最多一次。
func (c *Client) GreetingDestination(ctx context.Context, p browser.Page, job GreetingJob) (thread *Thread, automatic bool, resultErr error) {
	var lastControl *GreetingControlError
	parent := ctx
	ctx, cancel := context.WithTimeout(ctx, 25*time.Second)
	defer cancel()
	defer func() {
		if parent.Err() == nil && errors.Is(resultErr, context.DeadlineExceeded) {
			resultErr = ErrGreetingUnrecognized
			if lastControl != nil {
				resultErr = lastControl
			}
		}
	}()
	var closed, followed bool
	for {
		if err := p.WaitIdle(ctx, 250*time.Millisecond); err != nil {
			return nil, false, err
		}
		address := p.URL()
		u, err := url.Parse(address)
		if err != nil || (browser.PlatformOf(address) != "boss" && !fixtureURL(address, c.testMode)) {
			return nil, false, ErrWrongThread
		}
		if securityPath.MatchString(u.Path) {
			return nil, false, &browser.BlockedError{Platform: "boss", Kind: "captcha", Detail: "BOSS 要求安全验证"}
		}
		if loginPath.MatchString(u.Path) {
			return nil, false, ErrLoginRequired
		}
		_, key := jobURL(address, c.testMode)
		if !c.validChatURL(address) && (key == "" || key != job.Key) {
			return nil, false, ErrWrongThread
		}
		req := chatRequest{Op: "destination", Address: address, JobKey: job.Key, Company: job.Company, Title: job.Title}
		out, err := c.chatEval(ctx, p, req)
		if out.Reason != "" {
			lastControl = &GreetingControlError{out.Reason, out.Candidates}
		} else {
			lastControl = nil
		}
		if err != nil && out.Status != "missing" {
			if errors.Is(err, browser.ErrScriptResult) {
				return nil, false, ErrGreetingUnrecognized
			}
			return nil, false, err
		}
		switch out.Status {
		case "automatic":
			return nil, true, nil
		case "ok":
			if len(out.Threads) != 1 {
				return nil, false, ErrGreetingUnrecognized
			}
			t := out.Threads[0]
			if !threadKey.MatchString(t.Key) || t.URL != address || !c.validChatURL(t.URL) {
				return nil, false, ErrWrongThread
			}
			return &t, false, nil
		case "continue_job", "close_popup":
			if key != job.Key {
				return nil, false, ErrWrongThread
			}
			if followed || closed && out.Status == "close_popup" {
				break
			}
			req.Op = out.Status
			if err := c.gatePage(ctx); err != nil {
				return nil, false, err
			}
			if req.Op == "continue_job" {
				if err := c.reservePage(ctx, nil); err != nil {
					return nil, false, err
				}
			}
			step, err := c.chatEval(ctx, p, req)
			if err != nil {
				if step.Status == "missing" {
					break
				}
				return nil, false, err
			}
			if step.Status == "automatic" {
				return nil, true, nil
			}
			if req.Op == "close_popup" {
				closed = true
			} else {
				followed = true
				if step.ChatURL != "" {
					if !c.validChatURL(step.ChatURL) {
						return nil, false, ErrWrongThread
					}
					if err := p.Navigate(ctx, step.ChatURL); err != nil {
						return nil, false, err
					}
				}
			}
		}
		if err := wait(ctx, 250*time.Millisecond); err != nil {
			return nil, false, err
		}
	}
}
