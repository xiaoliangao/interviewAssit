// Package outward 是对外动作（打招呼、投递、发简历、聊天）的执行记录，防重发的依据。
//
// 第 6 步接口约定（主持人维护，11-30）。O 在同一个包里新建文件实现，不改这个文件；
// P、H 只通过这里的类型和 browser 包的约定配合，要改签名在回执里提。
package outward

import (
	"context"
	"encoding/json"
	"errors"

	"cv/internal/tasks"
)

// Kind 对应 outward_actions.kind。email 1.5 版才用。
type Kind string

const (
	Greet      Kind = "greet"
	Apply      Kind = "apply"
	SendResume Kind = "send_resume"
	Chat       Kind = "chat"
)

// State 对应 outward_actions.state。
//
//	intended  已登记意图（卡片同意时由 proposals 登记，task_id 为空；或由 Reserve 登记）
//	clicked   已经点了，回执还没核对
//	confirmed 核对到回执，或你确认已发出 → 同一对象不能再发（OUT-05、06）
//	failed    确定没点（browser.ErrNotClicked）→ 可以重发（OUT-03）
//	unknown   点没点、发没发出去说不清 → 不重做，等你核实（OUT-01、02）
//	canceled  你核实后确认没发出 → 可以重发（OUT-04）
type State string

const (
	Intended  State = "intended"
	Clicked   State = "clicked"
	Confirmed State = "confirmed"
	Failed    State = "failed"
	Unknown   State = "unknown"
	Canceled  State = "canceled"
)

// Action 是 outward_actions 的一行。时间是 Unix 毫秒。
type Action struct {
	ID          int64           `json:"id"`
	Kind        Kind            `json:"kind"`
	TargetRef   string          `json:"target_ref"`
	DedupeKey   string          `json:"dedupe_key"`
	PayloadHash string          `json:"payload_hash"`
	ProposalID  int64           `json:"proposal_id,omitempty"`
	TaskID      int64           `json:"task_id,omitempty"`
	State       State           `json:"state"`
	Receipt     json.RawMessage `json:"receipt,omitempty"`
	TraceID     string          `json:"trace_id"`
	CreatedAt   int64           `json:"created_at"`
	UpdatedAt   int64           `json:"updated_at"`
}

// Intent 是不经卡片的对外动作的意图（自动化级别 3 的打招呼等）。去重键的规则和 proposals 的一致：
// 打招呼、投递按对象；发简历按对象 + 简历版本；聊天按卡片条目。
type Intent struct {
	Kind       Kind
	TargetRef  string
	DedupeKey  string
	Payload    json.RawMessage // 只存哈希
	ProposalID int64
	TraceID    string
}

// Act 真的去点（BOSS 的发送、以后网申的最终提交）。由调用方给，一般是页面工具的 Submit。
// 返回 browser.ErrNotClicked（或包着它的错误）表示确定没点 → failed；其他错误 → unknown。
type Act func(ctx context.Context, a Action) error

// Verify 点了之后核对回执：confirmed=true 记 confirmed 并存 receipt；false 或出错记 unknown。
type Verify func(ctx context.Context, a Action) (receipt json.RawMessage, confirmed bool, err error)

// Ledger 是对外动作的执行入口。所有对外的点击都必须经过 Run：先记账再执行（OUT-01～09）。
type Ledger interface {
	// Reserve 登记一条意图（state=intended）。同一 kind + dedupe_key 已有未失败、未取消的记录时返回 ErrDuplicate（OUT-06、07、08）。
	Reserve(ctx context.Context, in Intent) (Action, error)

	// Run 在任务 task 里执行一条 intended 的动作，顺序固定：
	//  1. 认领：写入 task_id 和任务的 trace_id（state 仍 intended）并提交；已被别的任务认领或不是 intended → ErrNotRunnable
	//  2. 故障注入点 "outward.after_intent"
	//  3. act；ErrNotClicked → failed 并返回；其他错误 → unknown 并出「结果不明」卡片
	//  4. 记 clicked 并提交；故障注入点 "outward.after_click"
	//  5. verify → confirmed 或 unknown（unknown 出卡片）
	// 在 2～5 之间崩溃：重启后租约到期，队列把任务转 waiting_user（tasks.sql 的 RecoverExpiredTasks 已有），
	// O 的恢复把这条动作改 unknown 并出卡片；任何情况下都不重做（OUT-01、02）。
	// 返回的 Action 是最终状态；unknown 时 error 为 ErrUnknownOutcome。
	Run(ctx context.Context, actionID int64, task tasks.Task, act Act, verify Verify) (Action, error)

	// Resolve 是「等你处理」时你核实的结果：sent=true → confirmed；false → canceled，同一对象可以再发（OUT-04、05）。
	// 只能处理 unknown 的动作；关联的任务从 waiting_user 改成 canceled（不重跑）。
	Resolve(ctx context.Context, actionID int64, sent bool) (Action, error)

	// Get 读一条（卡片和调试用）。
	Get(ctx context.Context, id int64) (Action, error)
}

// 卡片种类（O 用 proposals.Service.Register 注册处理函数，主持人接线）。
const (
	// CardUnknown：提交结果不明。两个互斥选项「确认已发出」「确认没发出」，payload {"action_id":1,"sent":true}。
	CardUnknown = "outward.unknown"
	// CardBlocked：平台验证（OUT-10）。标题「BOSS 直聘出现滑块验证」；条目列出被暂停的任务（种类标签 + 进度）；
	// 唯一选项「已完成验证」，同意后恢复这个平台。payload {"platform":"boss","kind":"slider"}。
	CardBlocked = "platform.blocked"
	// CardStructure：页面结构不符（BRW-16）。条目附结构大纲；唯一选项「已处理，恢复」，同意后恢复这个平台。
	CardStructure = "platform.structure"
)

var (
	ErrDuplicate      = errors.New("已有相同的对外动作记录")
	ErrNotRunnable    = errors.New("这条对外动作不能执行")
	ErrUnknownOutcome = errors.New("提交结果不明，等你核实")
)

// 故障注入点，签名同 tasks.Options.Fault 的 point 参数。
const (
	FaultAfterIntent = "outward.after_intent"
	FaultAfterClick  = "outward.after_click"
)
