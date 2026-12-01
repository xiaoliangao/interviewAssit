// Package followup 是第 10、11 步（outcome、interview）六位 worker 之间的接口约定，主持人维护，worker 不改。
//
//	E 收信        internal/inbound      邮箱 IMAP 增量收取、BOSS 聊天轮询；存进 messages，交给 P 识别
//	P 进度与日程  internal/progress     消息识别成进度卡片、归属、30 天没回复、截图文字、日程看板和提醒、面试护盾的时段
//	O Offer 与看板 internal/offers       Offer 字段和出处、横向对比、接受后收尾
//	              internal/dashboard    进度页：四个数、漏斗、回复率、本月花费、回流
//	I 备面与模拟  internal/interview    备面简报、写法对比、文字模拟面试、复盘、转写、速记
//	K 面经与题库  internal/library      面经采集、题目提炼和去重、题库、个人面经导入、答疑加入题库
//	V 实时语音    internal/voice        语音模拟面试：转写、断句、逐句合成、打断、重连、延迟、花费
//
// 六人之间只通过这里的类型和接口互相调用，彼此的实现用依赖注入，测试里给假的。
// 投递、状态迁移、快照仍走第 9 步的 internal/apply 约定。
package followup

import (
	"context"
	"time"
)

// ---- 宿主（主持人在 cmd/app 实现）----

// Notice 是一条 App 通知（PRG-14、PRG-17 提醒、PRG-13 对方要联系方式）。
// 宿主负责：面试护盾打开时静音；托盘红点；隐私设置「通知中显示 HR 消息原文」关着时不显示 Body。
type Notice struct {
	Kind          string `json:"kind"`  // hr_reply、reminder、contact_request、stale
	Title         string `json:"title"` // 不含原文，例如「美团 · 后端开发 有新回复」
	Body          string `json:"body"`  // 原文摘要；宿主按隐私设置决定显不显示
	ApplicationID int64  `json:"application_id,omitempty"`
	JobID         int64  `json:"job_id,omitempty"`
	ProposalID    int64  `json:"proposal_id,omitempty"`
	AgendaID      int64  `json:"agenda_id,omitempty"`
	Tailor        bool   `json:"tailor,omitempty"` // 通知上给「定制简历」
}

type Notifier interface {
	Notify(ctx context.Context, n Notice)
}

// ---- E → P：消息 ----

// MessageFlag 是 E 收信时按规则打的标记，存在 messages.flags。
const (
	FlagNoReply         = "noreply"          // noreply、no-reply、donotreply 这类地址
	FlagATS             = "ats"              // 网申系统代发（Moka、北森、飞书招聘、牛客……）：不起草回信，提示去原邮件的链接操作
	FlagAutoReply       = "auto_reply"       // 平台或对方的自动回复：不算回复
	FlagGreetingReceipt = "greeting_receipt" // BOSS 打招呼的回执、「对方已读」这类系统提示：不算回复
	FlagResumeRequest   = "resume_request"   // BOSS 上对方点了「要简历」
	FlagInterviewCard   = "interview_card"   // BOSS 上的约面卡片
	FlagContactRequest  = "contact_request"  // 对方要微信或电话：只通知你，不代答
	FlagPeerRead        = "peer_read"        // 你发出的这条对方已读（已读不回按它算）
)

// Signals 是 P 给 E 和宿主的口子。
type Signals interface {
	// Ingest 识别一条已存进 messages 的消息：规则 + 模型（parse_mail / parse_chat），按需建「待处理」卡片、发通知。
	// 幂等：signal_at 已有就跳过。自己发出的、打招呼回执、自动回复不调模型。
	Ingest(ctx context.Context, messageID int64) error
	// FromText 是截图识别出的文字（PRG-16，宿主在本机用 Vision 识别）：按外部内容处理，先脱敏再解析成进度卡片。
	// 截图本身不经过这里，也不进请求记录。返回卡片编号；什么也没识别出返回 0。
	FromText(ctx context.Context, text string, conversationID int64) (int64, error)
}

// ---- P：日程和面试护盾 ----

const (
	AgendaDeadline   = "deadline"    // 网申截止
	AgendaAssessment = "assessment"  // 笔试、测评（带具体时段，INT-14）
	AgendaInterview  = "interview"   // 面试（含模拟面试）
	AgendaOfferReply = "offer_reply" // Offer 答复截止
	AgendaCustom     = "custom"      // 你自己加的
)

// AgendaSource 是一项日程的来源，界面点开看（哪封邮件、哪段聊天、哪张进度卡片）。
type AgendaSource struct {
	Kind       string `json:"kind"` // email、chat、card、job、manual
	MessageID  int64  `json:"message_id,omitempty"`
	ProposalID int64  `json:"proposal_id,omitempty"`
	EventID    int64  `json:"event_id,omitempty"`
	JobID      int64  `json:"job_id,omitempty"`
}

type AgendaInput struct {
	Kind          string        `json:"kind"`
	Title         string        `json:"title"`
	StartsAt      int64         `json:"starts_at"` // Unix 毫秒
	EndsAt        *int64        `json:"ends_at,omitempty"`
	AllDay        bool          `json:"all_day,omitempty"`
	ApplicationID *int64        `json:"application_id,omitempty"`
	JobID         *int64        `json:"job_id,omitempty"`
	InterviewID   *int64        `json:"interview_id,omitempty"`
	Source        *AgendaSource `json:"source,omitempty"`
	RemindBefore  time.Duration `json:"-"` // 0 用默认（面试提前 1 小时，截止提前 1 天）
}

// Agenda 是 P 给其他人的口子。日程看板只读 agenda_items。
type Agenda interface {
	// Put 写一项；同一投递、同一种、同一来源只有一项（再写就更新时间）。返回编号。
	Put(ctx context.Context, in AgendaInput) (int64, error)
}

// ShieldState 是面试护盾（INT-15）。P 按日程里的面试、笔试、测评时段算开关；宿主按它静音通知、托盘不显示内容、
// 窗口换成护盾页、暂停 BOSS 轮询和后台采集（tasks.Queue.SetPausedAll）。
type ShieldState struct {
	On          bool   `json:"on"`
	Manual      bool   `json:"manual"` // 托盘一键打开的
	Title       string `json:"title"`  // 「字节跳动 · 一面」
	StartsAt    int64  `json:"starts_at"`
	Until       int64  `json:"until"`
	InterviewID *int64 `json:"interview_id,omitempty"`
	Real        bool   `json:"real"` // 真实面试：关闭时弹 3 分钟速记（INT-17）
}

type Shield interface {
	State(ctx context.Context) (ShieldState, error)
	Start(ctx context.Context, until time.Time) error // 托盘一键打开
	Extend(ctx context.Context, d time.Duration) error
	End(ctx context.Context) error // 你点「结束」；到点由 P 自己关
	// OnChange 在开、关、延长时回调（包括到点自动开关）。
	OnChange(fn func(ShieldState)) (off func())
}

// ---- O：Offer ----

// Offers 是 O 给 P 的口子：识别出 Offer 或意向并经你确认后，P 调它整理字段。
type Offers interface {
	// Extract 排一个任务：从这条消息（messageID > 0）或你在对话里说的话（quote）整理 Offer 字段，每个数字带出处。
	Extract(ctx context.Context, applicationID, messageID int64, quote string) (int64, error)
}

// Stopper 是「接受 Offer 后收尾」能停掉的一类后台活动，只作用于一个求职方向（PRG-21）。
// O 列出全部 Stopper 让你确认；宿主为自动打招呼、网申草稿接适配，K 实现面经采集。
type Stopper interface {
	Label() string // 「自动打招呼」「网申草稿」「面经采集」
	// Pending 是这个方向上会被停掉的东西，一句话一条（界面列出来）。
	Pending(ctx context.Context, targetID int64) ([]string, error)
	Stop(ctx context.Context, targetID int64) error
}

// ---- I：备面与模拟 ----

// Recap 是 3 分钟速记（INT-17）：三项都是文字，可以跳过。
type Recap struct {
	Asked    []string `json:"asked"`
	Weak     []string `json:"weak"`
	Revealed string   `json:"revealed"`
	Skipped  bool     `json:"skipped,omitempty"`
}

// Prep 是 I 给 P 和宿主的口子。
type Prep interface {
	// EnqueueBrief 排一个备面简报任务（进度卡片勾了「生成备面简报」、日程里点了）。interviewID 可空。
	EnqueueBrief(ctx context.Context, applicationID int64, interviewID *int64) (int64, error)
	SaveRecap(ctx context.Context, interviewID int64, recap Recap) error
}

// MockOptions 是一场模拟面试的设置（INT-05）。零值用默认：45 分钟、¥5、同一段经历最多追问 4 次。
type MockOptions struct {
	ApplicationID   *int64 `json:"application_id,omitempty"` // 空：按主简历和当前方向
	Mode            string `json:"mode"`                     // text、voice
	MaxMinutes      int    `json:"max_minutes,omitempty"`
	MaxCostMicroCNY int64  `json:"max_cost_micro_cny,omitempty"`
	MaxFollowUps    int    `json:"max_follow_ups,omitempty"`
}

// Answer 是你的一段回答（转写稿或打字），原文；脱敏由 I 经 llmcall 做，V 不碰模型。
type Answer struct {
	Text    string `json:"text"`
	StartMs int64  `json:"start_ms,omitempty"` // Unix 毫秒；文字模式可空
	EndMs   int64  `json:"end_ms,omitempty"`
	// Partial：第一次停顿就拿临时转写预跑（设计「藏延迟」③）。你接着说，V 取消 ctx，这一轮作废，不进转写，花费照记。
	Partial bool `json:"partial,omitempty"`
	// VoiceCostMicroCNY 是到这一轮为止语音部分（转写、合成）的累计花费，V 记账后给；I 合进这一场的花费上限。
	VoiceCostMicroCNY int64 `json:"voice_cost_micro_cny,omitempty"`
}

// Sentence 是面试官的一句，已还原占位符，可以直接合成或显示。V 不写日志。
type Sentence struct {
	Turn  int    `json:"turn"`
	Index int    `json:"index"`
	Text  string `json:"text"`
}

type TurnResult struct {
	Turn int  `json:"turn"`
	Done bool `json:"done"` // 到了时长或花费上限，或面试官收尾；V 播完这一轮就结束
	// Reason：time_limit、cost_limit、finished
	Reason string `json:"reason,omitempty"`
}

// Interviewer 是 I 给 V（和文字模式的界面）的口子：挑题、追问、边界都在 I，V 只管声音。
type Interviewer interface {
	// Prepare 开场前：读这次投递的快照和 JD、按简历里的技术和目标公司联网找材料成问题池（INT-19），
	// 建一行 interviews（kind mock）。要等它跑完才开场；面试中不等搜索。返回 interviews.id。
	Prepare(ctx context.Context, opts MockOptions) (int64, error)
	// EstimateMicroCNY 是开场前显示的预计花费（文字模型部分；语音部分 V 自己加）。
	EstimateMicroCNY(ctx context.Context, interviewID int64) (int64, error)
	// Turn 进行一轮：answer 为空表示要开场白。面试官的话按句经 emit 给出。
	// ctx 被取消（你开口打断、或 Partial 作废）就停，已经花的照样记账。
	Turn(ctx context.Context, interviewID int64, answer Answer, emit func(Sentence) error) (TurnResult, error)
	// Played 记面试官这一句实际播放的起止时间（语音模式）。语音模式下转写只收播过的句子，被打断的那一轮留播过的部分。
	// 文字模式不调，emit 出去的都算。
	Played(ctx context.Context, interviewID int64, turn, index int, startMs, endMs int64) error
	// End 结束：写转写 JSON（INT-07），排复盘（另起一次调用读完整转写，INT-06）。可重复调用。
	End(ctx context.Context, interviewID int64, reason string) error
}

// ---- I → V：实时语音的快慢脑（11-30 改，见设计「实时语音面试」）----
//
// V 管快嘴（百炼 Qwen-Omni-Realtime）的连接、音频、断句、打断和指令注入；I 管面试状态、慢脑（主考官）和转写。
// 一轮的顺序：你说完 → V 调 Heard 记下你的话 → 快嘴先说一句过渡语（不提新问题）→ V 调 Examine 请慢脑 →
// 提纲回来后 V 用 session.update 换上新提纲、让快嘴开口问 → 快嘴说完 V 调 Heard 记下面试官的话。
// 文字模式仍走 Interviewer.Turn；语音中途切文字时 I 的 SwitchToText 接着用同一份转写。

// Line 是一句已定稿的话，原文（只在本机）。Who：you、interviewer。
type Line struct {
	Who         string `json:"who"`
	Text        string `json:"text"`
	StartMs     int64  `json:"start_ms,omitempty"` // Unix 毫秒
	EndMs       int64  `json:"end_ms,omitempty"`
	Interrupted bool   `json:"interrupted,omitempty"` // 面试官这句被你打断了；Text 是快嘴给的整句转写
}

// Outline 是慢脑给快嘴的极简追问提纲。所有文字已经过脱敏层：可能含「[公司1]」这类占位符，V 原样写进指令，
// 由指令要求快嘴不念占位符、改用「这家公司」「这个项目」代称。V 不写日志。
type Outline struct {
	Turn   int      `json:"turn"`             // 这份提纲是看完第几段回答写的；开场提纲为 0
	Gaps   []string `json:"gaps,omitempty"`   // 这段回答的漏洞，一条一句
	Ask    string   `json:"ask"`              // 下一问的提纲，一两句；快嘴据此口语化地问
	Finish bool     `json:"finish,omitempty"` // 主考官认为该收尾了（覆盖够了，或到了时长、花费上限）
	Reason string   `json:"reason,omitempty"` // finished、time_limit、cost_limit
}

// Brief 是开场时写进快嘴指令的材料，已脱敏（同上）。
type Brief struct {
	Role       string   `json:"role"`        // 「字节跳动 · 后端开发 · 一面」这类，公开信息
	Resume     string   `json:"resume"`      // 简历要点 JSON 文本，按经历编号
	Pool       []string `json:"pool"`        // 问题池（INT-19），慢脑没按时回来时快嘴从这里挑没问过的
	Opening    Outline  `json:"opening"`     // 开场提纲：自我介绍之后问什么
	MaxMinutes int      `json:"max_minutes"` // 时长上限
}

// Examiner 是 I 给 V 的口子。
type Examiner interface {
	// Prepare、EstimateMicroCNY、End 同 Interviewer；EstimateMicroCNY 在 Mode 为 voice 时估的是慢脑部分。
	Prepare(ctx context.Context, opts MockOptions) (int64, error)
	EstimateMicroCNY(ctx context.Context, interviewID int64) (int64, error)
	End(ctx context.Context, interviewID int64, reason string) error
	// Brief 开场前取一次；之后指令里的材料不变，只换提纲。
	Brief(ctx context.Context, interviewID int64) (Brief, error)
	// Heard 记一句定稿的话进本场转写（INT-07 的 JSON），按到达顺序。voiceCostMicroCNY 是 V 到此为止的累计花费，I 合进花费上限。
	Heard(ctx context.Context, interviewID int64, line Line, voiceCostMicroCNY int64) error
	// Examine 是慢脑：读到目前为止的转写（经 llmcall 脱敏后发给「主考官」任务，强档），更新经历覆盖，返回下一问的提纲。
	// 超时由 V 用 ctx 控制；取消后已花的照样记账，这次结果作废（不改覆盖）。
	Examine(ctx context.Context, interviewID int64) (Outline, error)
}

// ---- K：面经与题库 ----

// Question 是题库里的一道题（INT-10）。
type Question struct {
	ID       int64    `json:"id"`
	Kind     string   `json:"kind"`   // project、basics、coding、hr
	Origin   string   `json:"origin"` // mianjing、qa、manual
	Text     string   `json:"text"`
	Answer   string   `json:"answer,omitempty"` // 答案要点
	Mentions int      `json:"mentions"`
	Claims   []string `json:"claims,omitempty"`  // 连到的经历编号 E05
	Sources  []string `json:"sources,omitempty"` // 出处链接
	Weak     bool     `json:"weak,omitempty"`    // 模拟里答弱过
}

// Library 是 K 给 P、I 的口子。
type Library interface {
	// Refresh 为这个投递排一个面经采集任务。正式投递后才收；只打过招呼的、草稿直接返回 0（INT-08）。
	// 收到面试邀请时 P 调；K 自己每天也给新投出去的排一次。
	Refresh(ctx context.Context, applicationID int64) (int64, error)
	// Questions 是这个投递（公司 + 岗位）的题，按提及次数排；I 挑题、备面用。
	Questions(ctx context.Context, applicationID int64, limit int) ([]Question, error)
	// MarkWeak 标记模拟里答弱的题（复盘时 I 调）。
	MarkWeak(ctx context.Context, questionIDs []int64) error
}
