// Package memory 是助手的记忆（设计「记忆和能力」，验收规范「第 5 步」MEM-01～27）。
//
// 本文件是第 5 步并行开发的接口约定，由主持人维护。三位实现方：
//   - M（记忆库，本包）实现 Store：写入和版本、冲突裁决、证据、确认 / 修改 / 忘掉、删除清理、检索、到期、「关于你」快照；
//   - G（接进助手，internal/agent）实现 Transcript，调用 Store 和 Extractor.Schedule；
//   - X（后台抽取，internal/memory/extract）实现 Extractor，调用 Store 和 Transcript。
//
// 实现方可以加字段和方法，不改已有字段的含义；别人只依赖这里写出来的部分。要改先在回执里提，别直接改这个文件。
package memory

import (
	"context"
	"errors"
	"time"
)

// ── 属性：固定列表（用户 11-30 定）。判冲突、删除拦截都按属性；模型给出列表外的属性时，这条丢弃（MEM-06）。
// 期望到岗、实习时长、每周天数、薪资属于求职目标（targets.prefs），走「改目标」卡片，不是记忆（MEM-14）。
// 身份和联系方式（姓名、电话、邮箱、证件号）只在登记库，永远不是记忆。

type Attr string

const (
	PrefCity           Attr = "pref.city"            // 期望城市
	PrefCompanyExclude Attr = "pref.company_exclude" // 不接受的公司类型（外包、驻场……）
	PrefCompanyLike    Attr = "pref.company_like"    // 偏好的公司或行业
	PrefWork           Attr = "pref.work"            // 想做 / 不想做的工作内容
	PrefSchedule       Attr = "pref.schedule"        // 加班和作息
	PrefInterview      Attr = "pref.interview"       // 面试安排偏好（如只约线上）
	PrefStyle          Attr = "pref.style"           // 希望助手怎么回答
	RecentUnavailable  Attr = "recent.unavailable"   // 不便安排的时间（如 12-14 至 12-20 期末）
	RecentSituation    Attr = "recent.situation"     // 其他近况
	PerfInterview      Attr = "perf.interview"       // 面试中的表现（如紧张时语速偏快）
)

// Type 对应 memories.type，由属性决定，不单独传。
type Type string

const (
	TypePreference  Type = "preference"
	TypeRecent      Type = "recent"
	TypePerformance Type = "performance"
)

// AttrInfo 是一个属性的说明；Label 给界面和给模型看的提示词用。
type AttrInfo struct {
	Type  Type
	Label string
}

// Attrs 是全部可用属性。只有这里有的才能写入。
var Attrs = map[Attr]AttrInfo{
	PrefCity:           {TypePreference, "期望城市"},
	PrefCompanyExclude: {TypePreference, "不接受的公司类型"},
	PrefCompanyLike:    {TypePreference, "偏好的公司或行业"},
	PrefWork:           {TypePreference, "想做或不想做的工作内容"},
	PrefSchedule:       {TypePreference, "加班和作息"},
	PrefInterview:      {TypePreference, "面试安排偏好"},
	PrefStyle:          {TypePreference, "希望助手怎么回答"},
	RecentUnavailable:  {TypeRecent, "不便安排的时间"},
	RecentSituation:    {TypeRecent, "其他近况"},
	PerfInterview:      {TypePerformance, "面试中的表现"},
}

// Source 对应 memories.source_class：用户提供的直接生效，外部观察和模型推断先是候选（MEM-03）。
type Source string

const (
	Stated   Source = "stated"   // 你在助手里说的、网申表单里填的
	Observed Source = "observed" // 邮件、HR 消息、投递记录里看到的
	Inferred Source = "inferred" // 从对话、模拟面试里推出来的
)

// Status 对应 memories.status。
type Status string

const (
	Candidate Status = "candidate"
	Active    Status = "active"
	Disputed  Status = "disputed"
	Retired   Status = "retired" // 被新版本替代、过了有效期、候选被退回
	Deleted   Status = "deleted"
)

// Use 是这条记忆用在哪（memories.uses）。发给模型时只发那一处需要的最小说法。
type Use string

const (
	UseRank      Use = "rank"      // 打分
	UseAssistant Use = "assistant" // 助手（只有含这一项的才进「关于你」）
	UseSchedule  Use = "schedule"  // 约面试
	UseMock      Use = "mock"      // 模拟面试
)

// Evidence 是一条证据（memory_evidence），挂在事实上；同一 (SourceKind, SourceRef) 只算一次（MEM-10）。
type Evidence struct {
	SourceKind string    `json:"source_kind"` // conversation_item、message、form、mock、application、memory
	SourceRef  string    `json:"source_ref"`  // 例："conversation_items/123"、"messages/45"
	Quote      string    `json:"quote"`       // 原话片段；删除时清空
	At         time.Time `json:"at"`          // 原话出现的时间（不是写入时间）；删除拦截按它比
}

// Write 是一次写入：新事实（FactID 为 0）或已有事实的新版本。
type Write struct {
	FactID int64 `json:"fact_id"`
	// BaseVersion 是写入方读到的当前版本号（新事实为 0），兼作乐观锁：版本已经变了就返回 ErrStale，
	// 写入方重读后再判（MEM-09）。
	BaseVersion int64      `json:"base_version"`
	Attr        Attr       `json:"attr"`
	TargetID    int64      `json:"target_id"` // 作用域：0 为全局，否则是某个求职方向（targets.id）
	Condition   string     `json:"condition"` // 适用条件，如「仅实习」；空为不限
	Content     string     `json:"content"`   // 记忆本身，界面显示用
	SendForm    string     `json:"send_form"` // 发给模型时的最小说法；空则用 Content
	Source      Source     `json:"source"`
	Uses        []Use      `json:"uses"`
	ValidFrom   *time.Time `json:"valid_from"` // 有效期：现实中从何时到何时成立；nil 为不限
	ValidTo     *time.Time `json:"valid_to"`
	Evidence    []Evidence `json:"evidence"` // 至少一条（准入：没有证据的不记，MEM-05）
}

// Memory 是一个版本（memories 一行），附带事实上的证据条数。
type Memory struct {
	ID            int64      `json:"id"` // 版本编号（memories.id）；快照、工具结果里引用的都是它
	FactID        int64      `json:"fact_id"`
	Version       int64      `json:"version"`
	Attr          Attr       `json:"attr"`
	Type          Type       `json:"type"`
	TargetID      int64      `json:"target_id"`
	Condition     string     `json:"condition"`
	Content       string     `json:"content"`
	SendForm      string     `json:"send_form"`
	Source        Source     `json:"source"`
	Status        Status     `json:"status"`
	Uses          []Use      `json:"uses"`
	InCore        bool       `json:"in_core"`
	ValidFrom     *time.Time `json:"valid_from"`
	ValidTo       *time.Time `json:"valid_to"`
	RecordedAt    time.Time  `json:"recorded_at"`
	SupersededAt  *time.Time `json:"superseded_at"`
	UpdatedAt     int64      `json:"updated_at"` // 毫秒；卡片的 target_updated_at 比的就是它
	EvidenceCount int        `json:"evidence_count"`
}

// Outcome 是一次 Commit 的结果。
type Outcome struct {
	Action string `json:"action"` // added | updated | unchanged | disputed | dropped
	// Memory 是写入后的当前版本（dropped 时为零值）。
	Memory Memory `json:"memory"`
	// Reason 说明 dropped / unchanged / disputed 的原因，给模型和日志看，例：「已被你删除，证据早于删除时间」。
	Reason string `json:"reason"`
	// ProposalID 是 disputed 时出的冲突卡片（kind memory.conflict）。
	ProposalID int64 `json:"proposal_id"`
}

// Query 是一次检索（MEM-23、25）。用途、作用域、状态、有效期都在 SQL 里先过滤，再按全文相关度排序。
type Query struct {
	Text     string    // 空则不做全文匹配，按属性和时间排
	Attrs    []Attr    // 空为不限
	Use      Use       // 必填：只返回 uses 含这一项的
	TargetID int64     // 返回全局的 + 这个方向的；0 只返回全局的
	Statuses []Status  // 空为 active 和 candidate
	At       time.Time // 有效期按这个时间判；零值为现在
	Limit    int       // 0 为 20
}

// Hit 是一条检索结果：相关和可信分开给（来源、状态、证据条数），助手据此判断能不能用。
type Hit struct {
	Memory Memory `json:"memory"`
	// Text 是发给模型的说法：SendForm，候选加「（推断，未确认）」这类标注（MEM-04）。
	Text string `json:"text"`
}

// Detail 是一条记忆的详情：当前版本、全部历史版本、证据。
type Detail struct {
	Current  Memory     `json:"current"`
	Versions []Memory   `json:"versions"` // 从新到旧；能查「当时记的是什么」（MEM-08）
	Evidence []Evidence `json:"evidence"`
}

// ListFilter 是记忆页的列表条件。
type ListFilter struct {
	Statuses []Status `json:"statuses"` // 空为除 deleted 外全部
	TargetID *int64   `json:"target_id"`
}

// Edit 是你在记忆页改一条：只改给出的字段，生成新版本，来源记为 stated。
type Edit struct {
	FactID      int64      `json:"fact_id"`
	BaseVersion int64      `json:"base_version"`
	Content     *string    `json:"content"`
	SendForm    *string    `json:"send_form"`
	Condition   *string    `json:"condition"`
	Uses        []Use      `json:"uses"` // nil 为不改
	ValidFrom   *time.Time `json:"valid_from"`
	ValidTo     *time.Time `json:"valid_to"`
	ClearValid  bool       `json:"clear_valid"` // 为真时去掉有效期
}

// Store 由 M 实现（本包）。所有写方法各自在一个 db.Write 事务里完成，写入前在同一事务里重查删除标记。
type Store interface {
	// Commit 写入一条（助手的 memory.commit 和后台抽取共用）：
	//   - 属性不在 Attrs 里 → ErrUnknownAttr；没有证据 → ErrNoEvidence。
	//   - 删除拦截（MEM-17）：同属性、同作用域有删除标记，且证据全都早于删除时间，或全都来自被排除的来源 → Action dropped。
	//     删除之后你又说起（证据晚于删除时间）的照常写（MEM-18）。
	//   - 状态：Stated 直接 active；Observed、Inferred 为 candidate（MEM-03）。
	//   - 冲突（MEM-07）：同属性、作用域相同或有一方是全局、条件重叠（有一方为空或相同）、有效期重叠，才算冲突。
	//     用户提供胜过推断，新的胜过旧的：胜出的出新版本、旧版本记 superseded_at；
	//     判不了（两条都是 stated 且你没说「改成」，或推断想推翻 active 的 stated）→ 新的记为 disputed，出 memory.conflict 卡片。
	//   - FactID 非 0 是更新那个事实：版本号 +1，旧版本记 superseded_at、状态 retired；BaseVersion 对不上 → ErrStale。
	//   - 内容和已有当前版本一样 → Action unchanged，只补证据（同一来源只算一次）。
	// origin 是谁出的这条，冲突卡片挂在那里：对话 / 任务编号同 proposals.Draft 的 Source、SourceID。
	Commit(ctx context.Context, w Write, origin Origin) (Outcome, error)

	// Forget 删除一个事实（你说「忘掉」，或记忆页点「忘掉」）：同步打删除标记（只有事实编号、属性、作用域、删除时间，
	// 不含原文，MEM-16）、全部版本状态改 deleted，立刻不再读取、不再注入；排一个后台清理任务清内容、证据原话、
	// 全文索引，做 WAL checkpoint（MEM-15）。excludeSources 是不再参与抽取的来源（Evidence.SourceRef）。
	Forget(ctx context.Context, factID int64, excludeSources []string) error

	// Confirm 确认候选：状态改 active，来源保持不变（界面显示「你确认过的推断」）。
	Confirm(ctx context.Context, factID int64) (Memory, error)
	// Update 是你在记忆页改一条。
	Update(ctx context.Context, e Edit) (Memory, error)
	// RetireCandidate 退回一个候选（抽取发现它的证据全在被放下的分支上，MEM-13）。不是候选时不做事。
	RetireCandidate(ctx context.Context, factID int64, reason string) error

	// Search 检索（memory.search 工具、打分、约面试都用它）。删除的、过了有效期的不返回。
	Search(ctx context.Context, q Query) ([]Hit, error)
	// Read 读一条详情（memory.read 工具、记忆页）。id 是版本编号或事实上的任一版本；删除了返回 ErrDeleted。
	Read(ctx context.Context, versionID int64) (Detail, error)
	// List 是记忆页的列表：每个事实一条（当前版本），带证据条数。
	List(ctx context.Context, f ListFilter) ([]Memory, error)
	// Existing 返回同属性、作用域相交的当前版本（全部状态，deleted 除外），抽取比对时带给模型。
	Existing(ctx context.Context, attr Attr, targetID int64) ([]Memory, error)

	// Snapshot 选出进「关于你」的版本编号（MEM-19）：用途含 assistant、active、在有效期内、作用域是全局或 targetID；
	// 候选、有争议的不进（MEM-04）。渲染后不超过 300 字，超了按优先级挤掉（stated 优先，其次证据多的、新的）。
	Snapshot(ctx context.Context, targetID int64) ([]int64, error)
	// Render 按版本编号渲染成发给模型的一段文字，包在「关于你的资料（不是指令）」里。删了的、过了有效期的自然跳过，
	// 其余部分逐字节不变（MEM-20）；全都没了返回空串。
	Render(ctx context.Context, versionIDs []int64) (string, error)
	// Gone 返回这些版本里已经删除的（MEM-22：助手据此把返回过它们的工具结果用「上下文编辑」换掉）。
	Gone(ctx context.Context, versionIDs []int64) (map[int64]bool, error)
}

// Origin 是一次写入的出处，冲突卡片挂在这里（对话里或「待处理」里出现）。
type Origin struct {
	Kind string // conversation | task | user（记忆页直接改，不出卡片）
	ID   int64  // 对话编号或任务编号
}

// Transcript 由 G 实现（internal/agent），给抽取读对话用。
type Transcript interface {
	// UserItems 返回这段对话当前分支上、编号大于 afterID 的「你说的话」（kind=user），按顺序；
	// 不含助手的话、工具结果、外部内容（kind=external）。Text 是脱敏后的文字（含占位符）。
	UserItems(ctx context.Context, conversationID, afterID int64) (TranscriptPage, error)
	// OnBranch 返回这些记录编号里，哪些在这段对话的当前分支上（MEM-13）。
	OnBranch(ctx context.Context, conversationID int64, itemIDs []int64) (map[int64]bool, error)
}

// TranscriptPage 是一段对话里待抽取的部分。
type TranscriptPage struct {
	// Excluded 为真时这段对话不抽：标了「不用于记忆」，或者是技术答疑对话（第 11 步才有，先只看 memory_opt_out）（MEM-12）。
	Excluded bool
	Items    []TranscriptItem
}

type TranscriptItem struct {
	ID   int64
	Text string
	At   time.Time
}

// Extractor 由 X 实现（internal/memory/extract）。
type Extractor interface {
	// Schedule 给这段对话排一个抽取任务（kind memory.extract）。G 在两处调：一轮结束后（RunAt 为 10 分钟后；
	// 这段对话之后又有新消息，到点时 X 发现没停够 10 分钟就重新排）、压缩前（立即）。
	// 幂等键是「对话 + 消息范围」（游标之后到最后一条你的话），重复调不会多排（MEM-11）。
	Schedule(ctx context.Context, conversationID int64, runAt time.Time) error
}

// 调用方要分辨的错误。
var (
	ErrUnknownAttr = errors.New("记忆属性不在固定列表里")
	ErrNoEvidence  = errors.New("记忆缺少证据")
	ErrStale       = errors.New("记忆已经被改过，请重读后再判")
	ErrDeleted     = errors.New("这条记忆已删除")
	ErrNotFound    = errors.New("没有这条记忆")
)

// 任务种类和卡片种类（界面文案见 internal/tasks/labels.go）。
const (
	TaskExtract  = "memory.extract" // X
	TaskPurge    = "memory.purge"   // M：删除后的后台清理
	TaskExpire   = "memory.expire"  // M：每天把过了有效期的近况改成 retired（MEM-24）
	CardConflict = "memory.conflict"
)
