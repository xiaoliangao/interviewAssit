// Package jobs 是第 8 步「scrape + rank」的接口约定，由主持人维护（设计「scrape：岗位库」「rank：双向打分」
// 「联网搜索和读网页」，验收 JOB-01～23）。
//
// 四块分工：J 岗位库（本包除本文件外：入库、身份、折叠、公司归一、投过没有、过期检查、归档、收藏、CSV、定时）；
// S 采集（官网和网申系统的公开岗位页、BOSS 只读、牛客读正文，都在内置浏览器里）；W 联网（读网页、搜索、
// 助手的联网工具和联网搜岗位）；R 打分（解析 JD、硬门槛、两个分、未知保持未知、权重、评测集）。
// 四人都只依赖本文件互相调用；要改先在回执里提。表结构见迁移 0001 的 companies、jobs、job_scores 和 0003。
package jobs

import (
	"context"
	"errors"
	"math"

	"cv/internal/profile"
)

// Source 是岗位怎么进来的，对应 jobs.source。
type Source string

const (
	FromCollect Source = "collect" // 采集（BOSS、官网），source_ref 为任务编号
	FromSearch  Source = "search"  // 联网搜到的公告或官网，source_ref 为网页链接
	FromCSV     Source = "csv"     // 你导出的 CSV，source_ref 为文件名（导入日期就是 created_at）
	FromManual  Source = "manual"  // 手动录入
	FromBrowser Source = "browser" // 自己浏览时点「收进岗位库」，source_ref 为页面链接
)

// jobs.platform 的取值：网申系统认得出就用系统名，认不出的官网用 official，搜到的公告用 web。
const (
	PlatformBOSS     = "boss"
	PlatformFeishu   = "feishu" // 飞书招聘
	PlatformMoka     = "moka"
	PlatformBeisen   = "beisen" // 北森
	PlatformOfficial = "official"
	PlatformWeb      = "web"
	PlatformManual   = "manual"
	PlatformCSV      = "csv"
)

// Detail 对应 jobs.detail：只有列表页摘要的岗位，打分时 JD 相关维度一律未知。
type Detail string

const (
	Full    Detail = "full"
	Summary Detail = "summary"
)

// Posting 是一条进库的岗位：采集、联网搜、CSV、「收进岗位库」都交给 Store.Upsert。
// ExternalID 为空时 Upsert 用规范化后的 URL 当身份；Company 原样给，Upsert 归一；Category 为空时按标题归类。
type Posting struct {
	Platform   string          `json:"platform"`
	ExternalID string          `json:"external_id,omitempty"`
	URL        string          `json:"url,omitempty"`
	Company    string          `json:"company"`
	Title      string          `json:"title"`
	City       string          `json:"city,omitempty"`
	JobType    profile.JobType `json:"job_type,omitempty"`
	JD         string          `json:"jd,omitempty"`
	Fields     *JDFields       `json:"fields,omitempty"` // 页面上本来就有结构的（网申系统的字段）可以直接给，J 存进 jobs.page_fields；R 合并解析后写 jobs.jd_fields
	SalaryFont *string         `json:"-"`                // BOSS 列表原文字体，只写入 page_fields；旧记录没有此键。
	Detail     Detail          `json:"detail"`
	Deadline   int64           `json:"deadline,omitempty"` // 网申截止，毫秒
	Category   string          `json:"category,omitempty"`
	Source     Source          `json:"source"`
	SourceRef  string          `json:"source_ref,omitempty"`
}

// UpsertResult：新加的、内容有变的（标题、JD、城市、截止）、没变的。新加和有变的由 Upsert 排打分任务。
type UpsertResult struct {
	SkippedMarked int     `json:"skipped_marked,omitempty"`
	Added         []int64 `json:"added"`
	Updated       []int64 `json:"updated"`
	Unchanged     []int64 `json:"unchanged"`
}

// Store 是岗位库的入库口（J 实现），S、W 和主持人调用。同一批在一个事务里写。
type Store interface {
	Upsert(ctx context.Context, postings []Posting) (UpsertResult, error)
}

// JDFields 是从 JD 解析出的门槛和条件（jobs.jd_fields），硬门槛和目标匹配读它。JD 没写的留空，不猜；
// 写得含糊的（「本科及以上优先」）照写，并把键放进 Vague，只标警告不排除。
type JDFields struct {
	Graduation   []int    `json:"graduation,omitempty"`    // 届次：2026、2027
	Degree       string   `json:"degree,omitempty"`        // 最低学历：大专、本科、硕士、博士
	Majors       []string `json:"majors,omitempty"`        // 专业要求
	StartBy      string   `json:"start_by,omitempty"`      // 最晚到岗 2026-07-01
	InternMonths int      `json:"intern_months,omitempty"` // 至少实习几个月
	DaysPerWeek  int      `json:"days_per_week,omitempty"` // 每周至少几天
	Cities       []string `json:"cities,omitempty"`
	Salary       *Range   `json:"salary,omitempty"`     // k/月
	DailyPay     *Range   `json:"daily_pay,omitempty"`  // 元/天
	SalaryRaw    string   `json:"salary_raw,omitempty"` // 仅供本机补算，保存在 page_fields。
	Skills       []string `json:"skills,omitempty"`
	Tags         []string `json:"tags,omitempty"`  // 大小周、抗压、出差……只打标签，不扣分
	Vague        []string `json:"vague,omitempty"` // 写得含糊的门槛键：degree、majors、graduation……
}

type Range struct {
	Min float64 `json:"min"`
	Max float64 `json:"max"`
}

// ---- 打分（R 写 job_scores，J 和界面读）----

// RankTask 是打分任务的种类：Upsert 对新加和有变的岗位排一个（Network: true），R 注册处理。
const RankTask = "rank.score"

// RankParams 是 RankTask 的参数。TargetID 为 0 表示所有未归档的方向。
type RankParams struct {
	JobIDs   []int64 `json:"job_ids"`
	TargetID int64   `json:"target_id,omitempty"`
}

// Scorer 是同步打分（R 实现）：联网搜岗位要等分数出来再回答；权重改了要重算。每次都新增一行，留历史。
type Scorer interface {
	Score(ctx context.Context, jobIDs []int64, targetID int64) error
}

// ScoreDetail 是 job_scores.detail。分数 0–100；resume_score / target_score 为空表示未知（含被硬门槛排除）。
type ScoreDetail struct {
	Excluded     []Gate      `json:"excluded,omitempty"` // 硬门槛不满足：排除并写明原因
	Warnings     []Gate      `json:"warnings,omitempty"` // JD 写得含糊：只标警告
	Resume       []Dimension `json:"resume"`             // JD 对简历（能力匹配）
	Target       []Dimension `json:"target"`             // 岗位对目标（意愿匹配）
	ResumeSwing  int         `json:"resume_swing"`       // 未知项最多能把简历分改多少
	TargetSwing  int         `json:"target_swing"`
	Tags         []string    `json:"tags,omitempty"`
	Claims       []string    `json:"claims,omitempty"` // 引用的要点编号（E05），全部存在才写进来（JOB-15）
	Summary      bool        `json:"summary"`          // 只有摘要：JD 相关维度一律未知
	Weights      Weights     `json:"weights"`
	NeedsRescore bool        `json:"needs_rescore,omitempty"`
}

type Gate struct {
	Key    string `json:"key"`    // graduation、degree、major、start_by、intern_months、city、exclude
	Reason string `json:"reason"` // 给人看的：「要求 2026 届，你是 2027 届」
	From   string `json:"from"`   // jd、target、memory（记忆里生效的排除项，如外包）
}

// Dimension 是一个维度的得分。Score 为空表示未知，不进分母。能力维度给高分（≥ 70）必须引用要点编号，
// 引不出就降成未知（JOB-14）。
type Dimension struct {
	Key         string             `json:"key"`
	Score       *int               `json:"score"`
	Claims      []string           `json:"claims,omitempty"`
	Reason      string             `json:"reason,omitempty"`
	AbilityRefs []AbilityRef       `json:"ability_refs,omitempty"`
	Original    *OriginalDimension `json:"original,omitempty"`
}

type AbilityRef struct {
	GradeID int64    `json:"grade_id"`
	SkillID int64    `json:"skill_id"`
	Grade   string   `json:"grade"`
	Claims  []string `json:"claims,omitempty"`
}

type OriginalDimension struct {
	Score  *int     `json:"score"`
	Claims []string `json:"claims,omitempty"`
	Reason string   `json:"reason,omitempty"`
}

// AggregateScore 只用已知维度计算分数，并给出未知维度可能造成的最大变化。
func AggregateScore(dimensions []Dimension, weights Weights) (*int, int) {
	var known, unknown, weighted float64
	for _, dimension := range dimensions {
		weight, ok := weights[dimension.Key]
		if !ok {
			weight = 1
		}
		if dimension.Score == nil {
			unknown += weight
		} else if weight > 0 {
			known += weight
			weighted += float64(*dimension.Score) * weight
		}
	}
	if known == 0 {
		return nil, 0
	}
	base := weighted / known
	low := weighted / (known + unknown)
	high := (weighted + 100*unknown) / (known + unknown)
	score := int(math.Round(base))
	return &score, int(math.Round(max(base-low, high-base)))
}

// DimensionDef 是维度表：设置里的权重和详情里的行都按它排。
type DimensionDef struct {
	Key   string `json:"key"`
	Label string `json:"label"`
}

// 维度按设计「第二轮 · rank」定：JD 对简历看技能、实习经历、项目经历、学历专业；岗位对目标看城市、薪资、公司类型、
// 方向，再加到岗和时长（实习）。设计里的「工作强度」不单列：大小周、抗压只打标签，不扣分（JOB-17）。
var ResumeDimensions = []DimensionDef{
	{"skills", "技能"},
	{"internship", "实习经历"},
	{"projects", "项目经历"},
	{"education", "学历专业"},
}

var TargetDimensions = []DimensionDef{
	{"city", "城市"},
	{"salary", "薪资"},
	{"company_type", "公司类型"}, // 大厂、国企、外企、创业公司……对照记忆里的偏好
	{"direction", "方向"},      // 岗位方向（jobs.category）对照求职方向
	{"timing", "到岗和时长"},      // 到岗时间、实习时长、每周天数（软匹配；不满足的硬门槛已先排除）
}

// Weights 是维度权重（设置键 rank.weights），键是上面两张表的 Key；缺的按 1。改了就重算全部未归档岗位。
type Weights map[string]float64

// ---- 过期检查（J 调，S 实现）----

// CheckState 对应 jobs.check_state。截止已过和页面写已关闭改 status=expired；打不开只算暂时取不到，下次再查。
type CheckState string

const (
	CheckOK          CheckState = "ok"
	CheckDeadline    CheckState = "deadline"
	CheckClosed      CheckState = "closed"
	CheckUnreachable CheckState = "unreachable"
)

type JobRef struct {
	ID         int64  `json:"id"`
	Platform   string `json:"platform"`
	ExternalID string `json:"external_id"`
	URL        string `json:"url"`
}

// Checker 打开岗位页看还在不在招（S 实现：网申系统和 BOSS 在内置浏览器里读，不点任何按钮）。
type Checker interface {
	Check(ctx context.Context, job JobRef) (CheckState, error)
}

// ---- 采集（S 注册任务，J 建定时）----

// CollectTask 是采集任务的种类（默认手动，可设置每日时间；JOB-08）。
const CollectTask = "jobs.collect"

// CollectParams：TargetID 为 0 表示当前方向；Platforms 为空表示全部（BOSS + 收藏和清单里的官网）。
type CollectParams struct {
	TargetID  int64    `json:"target_id,omitempty"`
	Platforms []string `json:"platforms,omitempty"`
	Manual    bool     `json:"manual,omitempty"`
}

// ---- 联网搜到的招聘页（W 调，S 实现）----

// PostingReader 在内置浏览器里后台打开一个招聘页读岗位（S 实现）：认得出的网申系统和要跑 JS 的官网都走它。
// 详情页返回一条；列表页最多再打开 limit 个详情。只读，不点任何按钮；返回的 Source、SourceRef 由调用方填。
// 认不出是招聘页时返回 ErrNotJobPage，W 改用 web.fetch 读正文再交给模型抽。
type PostingReader interface {
	ReadPostings(ctx context.Context, url string, limit int) ([]Posting, error)
}

var ErrNotJobPage = errors.New("不是招聘页")

// ---- 要登录的站点读正文（W 调，S 实现）----

// Article 是一篇用内置浏览器会话读到的正文（Readability 提取）。只读，不点任何按钮。
type Article struct {
	URL   string `json:"url"`
	Title string `json:"title"`
	Text  string `json:"text"`
}

// ArticleReader 在站点自己的会话里读几篇（牛客）：每次最多 5 篇，篇与篇之间随机间隔，遇到验证码就停并返回
// *browser.BlockedError。小红书不读，只存链接。
type ArticleReader interface {
	ReadArticles(ctx context.Context, urls []string) ([]Article, error)
}
