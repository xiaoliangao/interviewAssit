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

type reasoned struct{}

func (reasoned) Error() string      { return "内部说法" }
func (reasoned) TaskReason() string { return "模型没填单价" }

// 错误自己带原因时，后台任务列表显示这句原因，不显示笼统的「任务执行失败」
func TestClassifyTaskReason(t *testing.T) {
	msg, retry := classify(fmt.Errorf("识别邮件：%w", reasoned{}))
	if msg != "模型没填单价" || retry {
		t.Fatalf("原因 %q，重试 %v", msg, retry)
	}
}
