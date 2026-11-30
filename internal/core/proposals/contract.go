// Package proposals 是确认卡片：对话里和「待处理」里是同一条记录（设计「确认卡片」，AGT-24、25、27，SHELL-03）。
//
// 本文件是第 3、4 步并行开发的接口约定，由主持人维护。实现方（P）可以加字段和方法，不改已有字段的含义；
// 助手（A）和调用编排（O）只依赖这里写出来的部分。要改先在回执里提。
package proposals

import (
	"context"
	"encoding/json"
	"time"
)

// Source 对应 proposals.source。
type Source string

const (
	FromConversation Source = "conversation"
	FromTask         Source = "task"
	FromSystem       Source = "system" // 服务商 key 无效、余额不足、到了月度上限这类；「待处理」里排最前
)

// Draft 是一张待提出的卡片。
type Draft struct {
	Kind     string // 例：outward.greet、change.target、application、progress、schedule、system.provider、system.budget
	Title    string
	Items    []DraftItem
	Source   Source
	SourceID int64      // 对话编号或任务编号；system 来源可为 0
	Expires  *time.Time // nil 按种类的默认过期时间：打招呼 24 小时，改资料和规则 7 天
	// DedupeKey 非空时，同一个键只保留一张 pending 卡片：再提一次就更新那张而不是新建
	// （例：同一个服务商 key 无效只出一张）。
	DedupeKey string
}

// DraftItem 是卡片里的一条，可以单独勾掉、能改。
type DraftItem struct {
	Summary string          // 一句话说明，界面列表用
	Payload json.RawMessage // 这一条的内容；你改的就是它
	// Target 是这条要改的目标记录，如 "jobs/123"；空表示没有目标记录。
	// TargetUpdatedAt 是出卡片时目标记录的 updated_at，执行前比对，变了这条作废重出（AGT-25）。
	Target          string
	TargetUpdatedAt int64
}

// Creator 是助手的 propose.*、schedule.create 工具和调用编排出系统卡片时用的入口。
type Creator interface {
	Create(ctx context.Context, d Draft) (id int64, err error)
}

// Decision 是卡片处理完（执行完、拒绝、过期）的结果。
type Decision struct {
	ProposalID int64
	Kind       string
	Source     Source
	SourceID   int64
	Status     string // done | partial | rejected | expired
	// Text 是给模型看的一句事件文字，例：「卡片 #12（打招呼 3 条）已同意：已发 2 条，1 条结果不明」。
	Text string
}

// DecidedFunc 由 App 接线时注入：来源是对话的卡片处理完后，把 Decision.Text 作为一条事件写回那段对话，
// 但不自动开新一轮（AGT-15、SHELL-03）。
type DecidedFunc func(ctx context.Context, d Decision) error
