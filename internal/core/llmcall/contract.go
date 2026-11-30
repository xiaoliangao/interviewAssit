// Package llmcall 串起每次模型调用：查本月花费 → 脱敏 → 发送 → 校验结构 → 还原占位符 → 过闸门（设计「模型调用」，LLM-01）。
//
// 本文件是第 3、4 步并行开发的接口约定，由主持人维护。实现方（O）可以加字段和方法，
// 不改已有字段的含义；调用方（助手 A、压缩 C、卡片 P）只依赖这里写出来的部分。要改先在回执里提。
package llmcall

import (
	"context"
	"encoding/json"
	"errors"

	"cv/internal/llm"
	"cv/internal/llm/redact"
)

// Request 是一次模型调用。Call 里的文字是原文或已含占位符的文字，Caller 按 Scope 脱敏后再发；
// 已经是占位符的部分原样保留。Call.Restorer 由 Caller 填，调用方不用管。
type Request struct {
	Call  llm.CallRequest
	Scope redact.Scope

	// Gate 过闸门，参数是还原后的文字（带 OutputSchema 时是还原后的 JSON）。nil 表示这个任务不过闸门。
	Gate func(ctx context.Context, restored string) error

	// Background 为真表示后台任务：用到单价未知的模型时直接拒绝（设计「每段对话的边界」）。
	Background bool
}

// Result 是一次调用（含重试和备用模型）的结果。
type Result struct {
	// Masked 是模型这次回答的消息，文字里是占位符。助手存进 conversation_items.content 的就是它。
	Masked llm.Message
	// Text 是还原后的全部文字；JSON 是还原后的结构化输出（请求带 OutputSchema 时）。
	Text string
	JSON json.RawMessage

	Model         llm.ModelRef
	ModelChange   *llm.ModelChange
	PromptVersion string
	StopReason    string // 即 llm.ProviderResponse.StopReason；输出被截断时调用方要知道

	// Usage 是最后一次请求服务商报告的用量，助手估上下文 token 用（AGT-21）。
	Usage llm.TokenUsage
	// CostMicroCNY 是这次调用所有请求记账金额的合计（人民币百万分之一）；有一次单价未知就是 nil。
	// 助手按它算每轮花费上限。
	CostMicroCNY *int64
}

// Caller 是唯一的模型调用入口。实现见本包（O）；测试可以用 llm/faux 拼一个。
type Caller interface {
	Call(ctx context.Context, req Request) (Result, error)

	// Session 打开一个范围的脱敏会话。助手存用户消息、工具结果前先用它脱敏（content 只存脱敏后的），
	// 界面显示前用它还原。
	Session(ctx context.Context, scope redact.Scope) (*redact.Session, error)
}

// 调用方要分辨的几类错误。实现可以包一层，调用方用 errors.Is / errors.As 判断。
var (
	// ErrBudgetExceeded：本月花费到了上限，没有发请求。「待处理」里已有一条说明（O 负责）。
	ErrBudgetExceeded = errors.New("本月花费已到上限")
	// ErrUnknownPrice：后台任务用到单价未知的模型，没有发请求。
	ErrUnknownPrice = errors.New("模型单价未知，不能用于后台任务")
)

// ProviderBlockedError：服务商 key 无效或余额不足。这个服务商在你修好之前不再发请求，
// 「待处理」第一条是它（LLM-04，O 负责）。
type ProviderBlockedError struct {
	Provider string
	Kind     llm.ErrorKind // llm.ErrorKey 或 llm.ErrorBalance
	Err      error
}

func (e *ProviderBlockedError) Error() string { return "服务商不可用：" + e.Provider }
func (e *ProviderBlockedError) Unwrap() error { return e.Err }

// GateError：结果没过闸门。Result 仍然返回（已记账），调用方决定怎么显示。
type GateError struct{ Err error }

func (e *GateError) Error() string { return "没有通过闸门：" + e.Err.Error() }
func (e *GateError) Unwrap() error { return e.Err }
