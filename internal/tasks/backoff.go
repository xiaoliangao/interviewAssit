package tasks

import (
	"context"
	"log/slog"
	"time"
)

// RetryDelay 只在连续失败时增长；后台循环成功一轮后将它归零。
type RetryDelay time.Duration

func (d *RetryDelay) Wait(ctx context.Context, logger *slog.Logger, message string, err error) {
	if ctx.Err() != nil {
		return
	}
	if logger == nil {
		logger = slog.Default()
	}
	*d = RetryDelay(min(max(time.Second, 2*time.Duration(*d)), 30*time.Second))
	logger.WarnContext(ctx, message, "error", err, "retry_in", time.Duration(*d))
	select {
	case <-ctx.Done():
	case <-time.After(time.Duration(*d)):
	}
}
