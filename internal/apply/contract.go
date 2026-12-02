// Package apply 是第 9 步「定制与投递」五位 worker 之间的接口约定，主持人维护，worker 不改。
//
//	G 闸门        internal/gates        文字闸门、放行规则、越级词表
//	T 定制简历    internal/tailor       简历版本（母版、定制版）、起草和审稿、预览、定稿、首页图
//	M 投递        internal/applications 投递记录、状态、快照、手动录入、自动化级别和每日额度、校招规则和内推码
//	A 网申助手    internal/applier      网申循环、站点经验、复制模式兜底、提交检测
//	B BOSS 打招呼 internal/outreach     招呼语、批量确认、发送和回执、发简历、简历图（BOSS 页面操作在 internal/browser/boss）
//
// 五人之间只通过这里的类型和接口互相调用，彼此的实现用依赖注入，测试里给假的。
package apply

import (
	"context"
	"encoding/json"
	"errors"

	"cv/internal/profile"
)

// ---- G：闸门（设计「闸门清单」，APP-02、03、22）----

// GateKind 是哪道闸门。
type GateKind string

const (
	GateOverclaim    GateKind = "overclaim"     // 越级用词：原文没有的主导、负责、精通、从零搭建
	GateNewNumber    GateKind = "new_number"    // 来源里没有的数；中英文数字都认，单位换算放行
	GateMetricObject GateKind = "metric_object" // 数还在，描述的对象换了
	GateNewTech      GateKind = "new_tech"      // 同一段经历里没出现过的技术
	GateNewContact   GateKind = "new_contact"   // 来源里没有的联系方式、网址、日期
	GateEcho         GateKind = "echo"          // 照搬 JD；招呼语按去空白和术语后的十字连续片段核对
	GateHiddenText   GateKind = "hidden_text"   // JD 里的隐藏文字、零宽字符、Unicode 标签字符（只打标）
	GateClaimUse     GateKind = "claim_use"     // 招呼语的经历编号或正文依据不足
	GateLength       GateKind = "length"        // 招呼语超过硬上限
)

// TextKind 是被检查的这段文字是什么。
type TextKind string

const (
	TextResumeLine TextKind = "resume_line" // 简历里一条要点
	TextSummary    TextKind = "summary"     // 个人摘要
	TextSkills     TextKind = "skills"      // 技能栏
	TextNarrative  TextKind = "narrative"   // 网申的叙事字段
	TextGreeting   TextKind = "greeting"    // BOSS 招呼语
)

// SourceClaim 是这段文字引用的一条经历要点（已确认的）。
type SourceClaim struct {
	Code        string              `json:"code"` // E05
	Text        string              `json:"text"`
	Involvement profile.Involvement `json:"involvement"`
	Experience  string              `json:"experience"` // 同一段经历的全部要点文字，新技术词按同一段经历判
}

// GreetingIdentity 只带登记教育信息和当前方向明确填写的到岗条件。
type GreetingIdentity struct {
	Degree         string  `json:"degree,omitempty"`
	Major          string  `json:"major,omitempty"`
	Cohort         string  `json:"cohort,omitempty"`
	GraduationYear int     `json:"graduation_year,omitempty"`
	DaysPerWeek    float64 `json:"days_per_week,omitempty"`
	InternMonths   float64 `json:"intern_months,omitempty"`
	StartDate      string  `json:"start_date,omitempty"`
}

// GateInput 是一次检查。所有模型产出（简历改写、叙事字段、招呼语）都要过。
type GateInput struct {
	Kind        TextKind          `json:"kind"`
	ItemID      string            `json:"item_id,omitempty"` // 这一行在当前版本里的编号（简历行编号、叙事稿编号、招呼语草稿编号），ReleaseOnce 按它核对
	Text        string            `json:"text"`
	Original    string            `json:"original,omitempty"` // 改写前的原文（母版里这一行）；新写的为空
	Claims      []SourceClaim     `json:"claims"`
	Identity    *GreetingIdentity `json:"identity_facts,omitempty"`
	TargetFacts string            `json:"target_facts,omitempty"` // 招呼语的求职方向资料，仅用于届次核对
	JD          string            `json:"jd,omitempty"`           // 回声检查用
	Released    []Release         `json:"released,omitempty"`     // 你已经放行过的
}

// Finding 是一处标记。位置按 rune 计，界面按它画朱红下划线。
type Finding struct {
	Gate   GateKind `json:"gate"`
	Start  int      `json:"start"`
	End    int      `json:"end"`
	Token  string   `json:"token"`  // 被标出的词或数
	Detail string   `json:"detail"` // 一句话原因，界面原样显示
	Hard   bool     `json:"hard"`   // 硬拦，不能放行（PDF 回读另走 gates.PDFVerdict）
}

// ReleaseScope 是放行的三种选择之二；第三种「退回原词」由 T 直接改文字。
type ReleaseScope string

const (
	ReleaseOnce  ReleaseScope = "once"  // 仅这次放行：只对这一版、这一行有效
	ReleaseClaim ReleaseScope = "claim" // 属实：已补进经历要点，之后按要点算
)

type Release struct {
	Gate   GateKind     `json:"gate"`
	Token  string       `json:"token"`
	Scope  ReleaseScope `json:"scope"`
	ItemID string       `json:"item_id"` // 简历行编号或叙事稿编号
}

// Gate 是全部文字闸门。只读输入，不调模型，不碰数据库。
type Gate interface {
	Check(ctx context.Context, in GateInput) []Finding
	// HiddenText 只打标，不改分、不拦：JD 里的隐藏 HTML、零宽字符、Unicode 标签字符。
	HiddenText(html string) []Finding
	// OverclaimWords 是越级词表，T 的做法说明和 G 的闸门共用这一份。
	OverclaimWords() []string
}

// ---- T：定制简历（设计「apply：定制与投递」「定制简历用现成技能」「简历排版」，APP-01、04～07、12、29～36、41）----

// LineOp 是起草对一行做了什么。审稿只能降级或删除。
type LineOp string

const (
	OpKeep    LineOp = "keep"
	OpDelete  LineOp = "delete"
	OpReorder LineOp = "reorder"
	OpReword  LineOp = "reword"
	OpMerge   LineOp = "merge" // 同一段经历内合并
)

// ResumeFile 是一份排好的 PDF（定稿版），可以直接冻结进快照。
type ResumeFile struct {
	VersionID       int64  `json:"version_id"`
	PDF             []byte `json:"-"`
	TypstSource     []byte `json:"-"`
	TemplateVersion string `json:"template_version"` // twocol@1
	EngineVersion   string `json:"engine_version"`   // typst-0.15.1
	Pages           int    `json:"pages"`
}

// ErrNotFinal：还有没处理的朱红标记，或 PDF 回读不过（姓名、电话、邮箱读不出，乱码，缺字，超页）。
var ErrNotFinal = errors.New("简历还不能定稿")

// Resumes 是 T 给其他人的口子。
type Resumes interface {
	// Tailor 按这个岗位起草、审稿、过闸门，存成一版定制简历（resume_versions.kind = tailored），返回版本编号。
	// 跑在任务里（tailor.draft），会调模型。
	Tailor(ctx context.Context, jobID, targetID int64) (int64, error)
	// Final 排出定稿版并回读；不能定稿返回 ErrNotFinal（包着原因）。
	Final(ctx context.Context, versionID int64) (ResumeFile, error)
	// FirstPage 是定稿版第一页的图（PNG，2 倍清晰度），maskContacts 时电话、邮箱打码，框只盖这两处（APP-40）。
	FirstPage(ctx context.Context, versionID int64, maskContacts bool) ([]byte, error)
	// Freeze 标记这一版已投出去（resume_versions.frozen_at），之后不再改。
	Freeze(ctx context.Context, versionID int64) error
}

// ---- M：投递（设计「投递和任务的状态」「手动录入投递」「自动化分级」，APP-07～14、17、19～21、23、25、27）----

// Status 对应 applications.status。
type Status string

const (
	StatusDraft        Status = "draft"
	StatusGreeted      Status = "greeted"
	StatusApplied      Status = "applied"
	StatusAssessment   Status = "assessment"
	StatusInterviewing Status = "interviewing"
	StatusIntent       Status = "intent"
	StatusOffer        Status = "offer"
	StatusAccepted     Status = "accepted"
	StatusDeclined     Status = "declined"
	StatusRejected     Status = "rejected"
	StatusClosed       Status = "closed"
)

// Basis 是状态变化的依据，对应 app_events.basis。
type Basis string

const (
	BasisEmail     Basis = "email"
	BasisChat      Basis = "chat"
	BasisAssistant Basis = "assistant"
	BasisManual    Basis = "manual" // 你在界面上点的，包括「我已提交」
)

// Application 是一条投递。
type Application struct {
	ID              int64  `json:"id"`
	JobID           int64  `json:"job_id"`
	TargetID        int64  `json:"target_id"`
	ResumeVersionID *int64 `json:"resume_version_id"`
	Channel         string `json:"channel"` // boss、official、referral、campus_talk、manual……
	Status          Status `json:"status"`
	AppliedAt       *int64 `json:"applied_at"`
	CreatedAt       int64  `json:"created_at"`
	UpdatedAt       int64  `json:"updated_at"`
}

// FreezeInput 是投出去那一刻要冻结的东西。按内容哈希存（store.SaveSnapshot），之后不可改。
type FreezeInput struct {
	ApplicationID int64
	JD            string          // 当时的 JD 原文
	Resume        *ResumeFile     // App 排的简历；拖入的 PDF 走 M 自己的导入
	Form          json.RawMessage // 表单：每个字段的标签、登记库键或叙事稿编号、读回结果；值只在本机
	Greeting      *Greeting       // BOSS：招呼语和简历图
}

type Greeting struct {
	Text  string `json:"text"`
	Image []byte `json:"-"` // PNG，可空
}

// Applications 是 M 给其他人的口子。
type Applications interface {
	// Ensure 没有就建一条 draft（同一岗位、同一方向只有一条）。
	Ensure(ctx context.Context, jobID, targetID int64, channel string) (Application, error)
	Get(ctx context.Context, id int64) (Application, error)
	// Transition 改状态并写 app_events（只追加）；不合法的迁移返回错误。
	Transition(ctx context.Context, id int64, to Status, basis Basis, quote string) error
	// Freeze 冻结快照；同一种再冻一次版本号加一（重投、HR 要了新版）。
	Freeze(ctx context.Context, in FreezeInput) error
}

// Level 是自动化级别（设计「自动化分级」）。
type Level int

const (
	LevelDraft   Level = 0 // 只出草稿
	LevelFill    Level = 1 // 填完停在提交前 / 写进输入框
	LevelQueue   Level = 2 // 进队列批量确认
	LevelAutomat Level = 3 // 全自动（网申须过提交闸门，发简历仍由用户触发）
)

// Automation 是三样分别设的级别。新装默认都是 1；网申可选 0、1、3。
type Automation struct {
	Apply      Level `json:"apply"`
	Greet      Level `json:"greet"`
	SendResume Level `json:"send_resume"`
}

// Quota 是今天的额度（网申默认 10 份、打招呼默认 40 个，按 outward_actions 计）。
type Quota struct {
	Kind      string `json:"kind"` // apply、greet
	Limit     int    `json:"limit"`
	Used      int    `json:"used"`
	Remaining int    `json:"remaining"`
}

// Policy 是自动化级别和额度，A、B 只读。
type Policy interface {
	Automation(ctx context.Context) (Automation, error)
	Quota(ctx context.Context, kind string) (Quota, error)
}

// Reminder 是投递前的提醒（APP-19 限投、APP-13 同名岗位……），界面按 Kind 显示。
type Reminder struct {
	Kind   string  `json:"kind"`   // lock_others（投一个锁其他）
	Text   string  `json:"text"`   // 一句话
	Source string  `json:"source"` // 规则出处（公告链接）
	JobIDs []int64 `json:"job_ids,omitempty"`
}

// Rules 是校招规则和内推码，A 投之前问、填表时取。
type Rules interface {
	BeforeApply(ctx context.Context, jobID int64) ([]Reminder, error)
	// ReferralKey 是这家公司当前有效的内推码在填表值里的键（page.ValueRef.Key）；没有为空。
	ReferralKey(ctx context.Context, companyID int64) (string, error)
}

// ---- A：网申助手（设计「网申助手与站点经验」「不读具体值的填表」，APP-15、16、18、28、38、39）----

// ApplyTask 是网申任务的种类；参数 ApplyParams。
const ApplyTask = "apply.run"

type ApplyParams struct {
	ApplicationID int64  `json:"application_id"`
	StartURL      string `json:"start_url,omitempty"` // 岗位链接；为空时按公司名找
}

// FieldState 是填表面板上一格的状态。
type FieldState string

const (
	FieldFilled  FieldState = "filled"  // 已填并读回
	FieldYours   FieldState = "yours"   // 要你填
	FieldUnsure  FieldState = "unsure"  // 没把握
	FieldPending FieldState = "pending" // 还没到这一页
)

// ---- B：BOSS 打招呼（设计「apply」里 BOSS 的几条，APP-22、24～26、40）----

// GreetTask 是打招呼任务的种类：起草、过闸门、按级别发或进卡片。
const GreetTask = "outreach.greet"

// SendResumeTask 是发简历任务的种类：只由你触发。
const SendResumeTask = "outreach.send_resume"
