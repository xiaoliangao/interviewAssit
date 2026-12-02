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

func TestValidateURL(t *testing.T) {
	for _, tc := range []struct {
		url         string
		test, allow bool
	}{
		{"https://example.org/jobs", false, true}, {"https://8.8.8.8", false, true},
		{"https://[2606:4700:4700::1111]", false, true}, {"http://example.org", true, false},
		{"https://127.0.0.1", true, false}, {"https://127.0.0.2", false, false}, {"https://[::ffff:127.0.0.1]", false, false},
		{"https://192.168.1.1", false, false}, {"https://[fd00::1]", false, false},
		{"https://169.254.1.1", false, false}, {"https://[fe80::1%25en0]", false, false},
		{"https://198.18.0.1", false, false}, {"https://198.19.255.255", false, false},
		{"https://0.0.0.0", false, false}, {"https://[::]", false, false}, {"https://[::1]", false, false},
		{"https://LOCALHOST.", false, false}, {"https://sub.localhost", false, false}, {"https://printer.LOCAL.", false, false},
		{"https://127.1", false, false}, {"https://0x7f000001", false, false}, {"https://１２７。０。０。１", false, false},
		{"http://127.0.0.1:8000", true, true}, {"http://localhost:8000", true, true}, {"http://127.0.0.1", false, false},
	} {
		if err := ValidateURL(tc.url, tc.test); (err == nil) != tc.allow {
			t.Errorf("%s test=%v: %v", tc.url, tc.test, err)
		}
	}
}
