// Package redact 是脱敏层：发给模型的文字先把个人信息换成 ⟦CAT_n⟧ 占位符，回来的文字在本机还原。
//
// 这个文件是第 2 步三位 worker 之间的接口约定（主持人 11-30 写）：
//   - 脱敏层（本包）实现 Restorer，并使用 Store、Registry、Sealer；
//   - 数据层（internal/store、internal/secrets）实现 Store、Registry、Sealer，
//     不需要 import 本包也行，方法签名对上即可（第二批由主持人接线）；
//   - 模型层（internal/llm）流式输出时只依赖 Restorer。
//
// 改这里的签名要先在回执里提，别直接改。
package redact

import "context"

// ScopeKind 对应 placeholder_map.scope_kind。同一范围里，同一个值的编号不变。
type ScopeKind string

const (
	ScopeConversation ScopeKind = "conversation"
	ScopeTask         ScopeKind = "task"
	ScopeInterview    ScopeKind = "interview"
)

// Scope 是一组占位符的范围：一段对话、一个任务或一场模拟面试。
type Scope struct {
	Kind ScopeKind
	ID   int64
}

// Entry 是对照表里的一行，对应 placeholder_map。Plain、RegistryKey、Sealed 三者恰好有一个非空：
//   - Plain：公司、学校这类公开名称，存原文；
//   - RegistryKey：你自己的姓名、电话、邮箱，只存登记库的键（registry_fields.key），不复制明文；
//   - Sealed：消息里别人的个人信息（比如 HR 的电话），用主密钥加密后存。
type Entry struct {
	Token       string // ⟦PHONE_1⟧
	Category    string // PHONE、EMAIL、NAME、ORG、SCHOOL……
	Plain       string
	RegistryKey string
	Sealed      []byte
}

// Store 持久保存对照表，App 重启后照样能还原历史记录。由数据层实现。
type Store interface {
	// Load 取这个范围里已有的全部条目。
	Load(ctx context.Context, scope Scope) ([]Entry, error)
	// Save 追加一条；同一范围里 Token 重复时返回错误。
	Save(ctx context.Context, scope Scope, entry Entry) error
}

// Registry 读登记库里你自己的身份信息，用来认出原值。由数据层实现（加密的字段在这里解密）。
type Registry interface {
	// Values 返回登记键到明文的对照，比如 "name" → "姓名"、"phone" → "138 0000 0000"。
	Values(ctx context.Context) (map[string]string, error)
}

// Sealer 用主密钥加密、解密。由 internal/secrets 实现，证件号和别人的个人信息共用。
type Sealer interface {
	Seal(plain []byte) ([]byte, error)
	Open(sealed []byte) ([]byte, error)
}

// Restorer 把模型输出里的占位符还原成原文。只认 ⟦CAT_n⟧ 这种格式；
// 认不出的占位符原样留下并返回错误，调用方决定是否显示。由本包实现，模型层流式输出时用。
type Restorer interface {
	Restore(text string) (string, error)
}
