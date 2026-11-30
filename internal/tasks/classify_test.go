package tasks

import (
	"errors"
	"fmt"
	"testing"

	"cv/internal/store"
)

func TestClassifyCheckpointBusy(t *testing.T) {
	msg, retry := classify(fmt.Errorf("清理记忆：%w", store.ErrCheckpointBusy))
	if msg != "数据库检查点繁忙" || !retry {
		t.Fatalf("got %q %v", msg, retry)
	}
	if _, retry := classify(errors.New("其他错误")); retry {
		t.Fatal("unknown errors must not retry")
	}
}
