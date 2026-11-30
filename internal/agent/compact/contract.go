// Package compact 是对话压缩和 token 估算（设计「对话记录和压缩」，AGT-18～21）。
//
// 本文件是第 4 步并行开发的接口约定，由主持人维护。实现方（C）可以加字段和方法，不改已有字段的含义；
// 助手循环（A）只依赖这里写出来的部分：什么时候压缩（AGT-17）由 A 判断，怎么压缩由 C 做。要改先在回执里提。
package compact

import (
	"context"
	"encoding/json"
)

// Item 是当前分支上的一条记录，对应 conversation_items 的一行；Content 已脱敏。
type Item struct {
	ID        int64
	Kind      string // user、assistant、tool、event、compaction、context_edit、model_change、memory_snapshot、memory_update、external
	Content   json.RawMessage
	Model     string
	ToolState string
}

// Summary 是一次压缩的结果，A 把它存成一条 kind=compaction 的记录，content 就是它的 JSON。
type Summary struct {
	Text         string `json:"summary"`       // 摘要正文（设计里的格式），只含占位符
	FirstKeptID  int64  `json:"first_kept_id"` // 保留原文的第一条记录
	TokensBefore int    `json:"tokens_before"`
	// Records 是累积的记录编号：读过的岗位、投递，提过的卡片和结果。键是类别（jobs、applications、proposals……），
	// 每次压缩把上一次的并进来，不丢（AGT-19）。
	Records map[string][]int64 `json:"records"`
}

// Reported 是上一次回答服务商报告的实际用量，以及那次请求包含到哪条记录为止。
type Reported struct {
	InputTokens int64
	UpToItemID  int64
}

// Compactor 由 C 实现，A 在三处检查点调用。
type Compactor interface {
	// Estimate 估这些记录发给模型时的 token 数（AGT-21）：有 reported 时用它，加上之后新增记录的估算；
	// 中日韩字符 1 个算 1 个，其他字符 4 个算 1 个。
	Estimate(items []Item, reported *Reported) int

	// Compact 压缩一次（AGT-18～20）。items 是上一次压缩保留的第一条（没有压缩过就是开头）到当前位置的记录，
	// previous 是上一次的摘要（没有就是 nil），focus 是「整理对话」时附的一句重点（可空）。
	// 用快档模型总结，任务记为 llm.TaskAgentCompact，花费算进这段对话。
	Compact(ctx context.Context, conversationID int64, items []Item, previous *Summary, focus string) (Summary, error)
}
