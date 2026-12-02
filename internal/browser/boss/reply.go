package boss

import (
	"context"
	"errors"
	"time"

	"cv/internal/browser"
)

// ReplyObservation 只在核对过右侧岗位和我方招呼后返回。
type ReplyObservation struct {
	Replied bool
	At      int64
}

func (c *Client) CheckReply(ctx context.Context, p browser.Page, job GreetingJob, thread, greeting string) (ReplyObservation, error) {
	if thread != "" && !threadKey.MatchString(thread) {
		return ReplyObservation{}, ErrWrongThread
	}
	if err := c.chatPage(ctx, p); err != nil {
		return ReplyObservation{}, err
	}
	req := chatRequest{Op: "reply_read", Thread: thread, JobKey: job.Key, Company: job.Company, Title: job.Title, Text: greeting}
	read := func() (ReplyObservation, error) {
		out, err := c.chatEval(ctx, p, req)
		if err != nil {
			return ReplyObservation{}, err
		}
		if out.Replied == nil {
			return ReplyObservation{}, ErrGreetingUnrecognized
		}
		return ReplyObservation{Replied: *out.Replied, At: out.RepliedAt}, nil
	}
	observed, err := read()
	if !errors.Is(err, ErrWrongThread) && !errors.Is(err, ErrGreetingUnrecognized) {
		return observed, err
	}
	if err := c.gatePage(ctx); err != nil {
		return observed, err
	}
	selectReq := req
	selectReq.Op = "reply_select"
	step, err := c.chatEval(ctx, p, selectReq)
	if err != nil {
		return observed, err
	}
	if err := c.finishThreadSwitch(ctx, p, step); err != nil {
		return observed, err
	}
	if err := c.chatPage(ctx, p); err != nil {
		return observed, err
	}
	return read()
}

func (c *Client) finishThreadSwitch(ctx context.Context, p browser.Page, step chatResult) error {
	if step.ChatURL != "" {
		if !c.validChatURL(step.ChatURL) {
			return ErrWrongThread
		}
		if err := c.reservePage(ctx, nil); err != nil {
			return err
		}
		if err := p.Navigate(ctx, step.ChatURL); err != nil {
			return err
		}
	}
	if err := p.WaitIdle(ctx, 350*time.Millisecond); err != nil {
		return err
	}
	return nil
}
