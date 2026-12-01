package browser

import (
	"context"
	"errors"
	"testing"
	"time"
)

func TestHiddenPageWaitIdleCancelsBeforeUIReply(t *testing.T) {
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	posted := make(chan struct{})
	p := &sitePage{
		closed: func() bool { return false },
		done:   make(chan struct{}),
		postHidden: func(func()) {
			close(posted)
		},
	}
	result := make(chan error, 1)
	go func() { result <- p.WaitIdle(ctx, time.Second) }()
	select {
	case <-posted:
	case <-time.After(time.Second):
		t.Fatal("后台页未请求 UI 提供加载状态")
	}
	cancel()
	select {
	case err := <-result:
		if !errors.Is(err, context.Canceled) {
			t.Fatalf("期望取消，实际：%v", err)
		}
	case <-time.After(time.Second):
		t.Fatal("UI 未应答时，后台页等待未能在一秒内取消")
	}
}
