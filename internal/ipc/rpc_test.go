package ipc

import (
	"context"
	"encoding/json"
	"os"
	"testing"
	"time"
)

// 12-01：App 注册的方法（助手的工具）可以跑得比读请求的时限长；内置方法和读请求仍按短时限。
func TestMethodTimeout(t *testing.T) {
	oldTimeout, oldMethod := timeout, methodTimeout
	timeout, methodTimeout = 100*time.Millisecond, 2*time.Second
	t.Cleanup(func() { timeout, methodTimeout = oldTimeout, oldMethod })

	dir, err := os.MkdirTemp("", "cv-ipc-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(dir) })
	slow := func(ctx context.Context, _ json.RawMessage) (any, error) {
		select {
		case <-time.After(300 * time.Millisecond):
			return "ok", nil
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	}
	server, err := StartWithMethods(t.Context(), dir, func(context.Context) (any, error) { return []int{}, nil },
		map[string]Handler{"slow": slow})
	if err != nil {
		t.Fatal(err)
	}
	defer server.Close()

	raw, err := CallWithParams(t.Context(), dir, "slow", json.RawMessage(`{}`))
	if err != nil || string(raw) != `"ok"` {
		t.Fatalf("超过读请求时限的方法：%s, %v", raw, err)
	}
}
