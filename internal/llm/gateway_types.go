package llm

import (
	"context"
	"encoding/json"
	"strings"
	"time"

	"cv/internal/llm/redact"
)

type ModelRef struct {
	Provider string `json:"provider"`
	Model    string `json:"model"`
}

type Role string

const (
	RoleUser      Role = "user"
	RoleAssistant Role = "assistant"
	RoleTool      Role = "tool"
	RoleEvent     Role = "event"
)

type Message struct {
	Role  Role               `json:"role"`
	Parts []Part             `json:"parts,omitempty"`
	Event *ConversationEvent `json:"event,omitempty"`
}

// Part 的四个字段恰好用一个。顺序用于回放思考、文字和同一批工具调用。
type Part struct {
	Text       string      `json:"text,omitempty"`
	Thinking   *Thinking   `json:"thinking,omitempty"`
	ToolCall   *ToolCall   `json:"tool_call,omitempty"`
	ToolResult *ToolResult `json:"tool_result,omitempty"`
}

type Thinking struct {
	Model        ModelRef `json:"model"`
	Text         string   `json:"text,omitempty"`
	Signature    string   `json:"signature,omitempty"`
	RedactedData string   `json:"redacted_data,omitempty"`
}

type ToolCall struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	Arguments string `json:"arguments"`
}

type ToolResult struct {
	CallID  string `json:"call_id"`
	Text    string `json:"text"`
	IsError bool   `json:"is_error,omitempty"`
}

type ToolDefinition struct {
	Name        string
	Description string
	InputSchema map[string]any
}

type ConversationEvent struct {
	Text        string       `json:"text,omitempty"`
	ModelChange *ModelChange `json:"model_change,omitempty"`
}

type ModelChange struct {
	From ModelRef `json:"from"`
	To   ModelRef `json:"to"`
}

func (change ModelChange) Message() Message {
	return Message{Role: RoleEvent, Event: &ConversationEvent{ModelChange: &change}}
}

type CallRequest struct {
	Task           Task
	PromptVersion  string
	SystemPrompt   string
	AboutYou       string
	Messages       []Message
	Tools          []ToolDefinition
	OutputSchema   json.RawMessage
	MaxTokens      int64
	PreviousModel  ModelRef
	ConversationID *int64
	TaskID         *int64
	TraceID        string

	Restorer   redact.Restorer
	OnSentence func(Sentence) error
}

type Sentence struct {
	Attempt      int
	Model        ModelRef
	Text         string
	RestoreError error
}

type CallResult struct {
	ProviderResponse
	Model         ModelRef
	ModelChange   *ModelChange
	PromptVersion string
	Attempt       int
	JSON          json.RawMessage
}

// Provider 每次 Generate 只执行一次请求。出错时也返回已收到的用量和内容。
type Provider interface {
	Generate(context.Context, ProviderRequest, func(string) error) (ProviderResponse, error)
}

type ProviderRequest struct {
	Model        ModelRef
	SystemPrompt string
	AboutYou     string
	Messages     []Message
	Tools        []ToolDefinition
	MaxTokens    int64
}

type ProviderResponse struct {
	Message       Message
	ReportedModel string
	StopReason    string
	Usage         TokenUsage
}

func (result ProviderResponse) Text() string {
	var text strings.Builder
	for _, part := range result.Message.Parts {
		text.WriteString(part.Text)
	}
	return text.String()
}

type TokenUsage struct {
	Reported         bool
	InputTokens      int64 // 含缓存读写，便于跨服务商估算上下文大小。
	OutputTokens     int64
	CacheReadTokens  int64
	CacheWriteTokens int64
}

type UsageRecord struct {
	TokenUsage
	Kind           string
	Task           Task
	Provider       string
	Model          string
	Currency       string
	CostMicro      *int64
	ConversationID *int64
	TaskID         *int64
	TraceID        string
	CreatedAt      time.Time
}

// Price 每项为原币种下每百万 token 的微单位单价。
type Price struct {
	Currency              string
	InputMicroPerMillion  int64
	OutputMicroPerMillion int64
	ReadMicroPerMillion   int64
	WriteMicroPerMillion  int64
}

type Gateway struct {
	Routing   Routing
	Providers map[string]Provider
	Prices    map[ModelRef]Price
	Record    func(context.Context, UsageRecord) error
	RetryBase time.Duration
}
