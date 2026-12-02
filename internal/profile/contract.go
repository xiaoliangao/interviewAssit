// Package profile 是第 7 步「setup：个人资料」的接口约定，由主持人维护（设计「setup：个人资料」，验收 SET-01～09）。
//
// 两个库：登记库（registry_fields，原样照抄进表单，不经过模型）和经历库（experiences + claims + claim_sources，
// 要点是唯一真源，每条记参与程度和出处）。R 做资料库的读写（经历、目标、登记、附件），I 做建档
// （导入旧简历、贴文字、访谈 → 草稿 → 你确认后写进两个库）。两人都只依赖本文件；要改先在回执里提。
package profile

// JobType 是求职类型，对应 targets.job_type。
type JobType string

const (
	Campus JobType = "campus" // 校招
	Intern JobType = "intern" // 实习
	Social JobType = "social" // 社招
)

// ExperienceKind 对应 experiences.kind。
type ExperienceKind string

const (
	Work      ExperienceKind = "work"      // 实习、工作
	Project   ExperienceKind = "project"   // 项目（个人、课程、开源）
	Award     ExperienceKind = "award"     // 竞赛、获奖
	Education ExperienceKind = "education" // 教育
)

// Involvement 是参与程度，对应 claims.involvement。
type Involvement string

const (
	Lead   Involvement = "lead"   // 主导
	Member Involvement = "member" // 参与
	Aware  Involvement = "aware"  // 了解：懂但没亲手做，生成简历时不能写成自己做的
)

// SourceKind 是要点出处，对应 claim_sources.kind。
type SourceKind string

const (
	FromResume    SourceKind = "resume"    // 导入的旧简历，ref 为 import:<imports.id>
	FromPaste     SourceKind = "paste"     // 贴的文字，ref 为 import:<imports.id>
	FromChat      SourceKind = "chat"      // 访谈或对话里你说的，ref 为 conversation:<id>
	FromGitHub    SourceKind = "github"    // 仓库文件和行、提交哈希（第 12 步）
	FromUpload    SourceKind = "upload"    // 你上传的证据文件，ref 为 attachment:<attachments.id>
	FromMock      SourceKind = "mock"      // 模拟面试，ref 为 interview:<id>
	FromInterview SourceKind = "interview" // 真实面试复盘
	FromManual    SourceKind = "manual"    // 你在资料页手写或改过
)

// BackedKinds 是能给数字作证的出处：只有这几种出处时，「数字有没有出处」才算有。
// 简历、贴的文字、对话、模拟面试都是你自己的说法，不算出处（原型 r4-profile「「4k QPS」来自模拟面试，尚无出处」）。
var BackedKinds = []SourceKind{FromUpload, FromGitHub}

// ClaimCode 是要点编号的格式：E 加至少两位的 id（E05、E123），插入后按 id 写，两边都照这个来，不另设计数器。
const ClaimCode = "E%02d"

// PrefField 是求职目标里的一项（targets.prefs 的一个键，SET-05、06）。
// 期望到岗、实习时长、每周天数、薪资只存在 targets.prefs，不进记忆、不进登记库。
type PrefField struct {
	Key      string    `json:"key"`
	Label    string    `json:"label"`
	Kind     string    `json:"kind"`                // text、number、date、month、bool、choice、range（数字区间）、list（多个文字）
	Unit     string    `json:"unit,omitempty"`      // k/月、天、个月、年
	Options  []string  `json:"options,omitempty"`   // choice 的选项
	JobTypes []JobType `json:"job_types,omitempty"` // 空表示三种求职类型都有
}

// PrefFields 是 targets.prefs 的全部键，顺序就是目标页上的顺序。校验、表单和打分都按它。
var PrefFields = []PrefField{
	{Key: "cities", Label: "城市", Kind: "list"},
	{Key: "industries", Label: "行业", Kind: "list"},
	{Key: "company_size", Label: "公司规模", Kind: "list"},
	{Key: "company_note", Label: "公司", Kind: "text"}, // 原型：「优先大厂和电商；排除外包」
	{Key: "excludes", Label: "硬性排除", Kind: "list"},
	{Key: "salary", Label: "期望月薪", Kind: "range", Unit: "k/月", JobTypes: []JobType{Campus, Social}},
	{Key: "daily_pay", Label: "期望日薪", Kind: "range", Unit: "元/天", JobTypes: []JobType{Intern}},
	{Key: "start_date", Label: "到岗时间", Kind: "date"},
	// 校招
	{Key: "graduation_year", Label: "届次", Kind: "number", Unit: "届", JobTypes: []JobType{Campus}},
	{Key: "graduation_date", Label: "毕业时间", Kind: "month", JobTypes: []JobType{Campus}},
	{Key: "accept_adjust", Label: "接受调剂", Kind: "bool", JobTypes: []JobType{Campus}},
	// 实习
	{Key: "intern_months", Label: "可实习时长", Kind: "number", Unit: "个月", JobTypes: []JobType{Intern}},
	{Key: "days_per_week", Label: "每周天数", Kind: "number", Unit: "天", JobTypes: []JobType{Intern}},
	// 社招
	{Key: "years_experience", Label: "工作年限", Kind: "number", Unit: "年", JobTypes: []JobType{Social}},
	{Key: "current_salary", Label: "当前月薪", Kind: "range", Unit: "k/月", JobTypes: []JobType{Social}},
	{Key: "leave_status", Label: "离职状态", Kind: "choice", Options: []string{"在职，看机会", "在职，急寻", "已离职"}, JobTypes: []JobType{Social}},
}

// RegistryField 是登记库里的一种字段（SET-07）。键的写法和第 6 步的页面工具、复制面板一致：
// profile.<字段>；教育是 edu[<序号>].<字段>，序号从 0 起。
type RegistryField struct {
	Key      string `json:"key"`      // profile.name；可重复的写 edu[].school
	Label    string `json:"label"`    // 姓名
	Group    string `json:"group"`    // 个人信息、教育
	Identity bool   `json:"identity"` // 身份或联系方式：带锁、复制面板打码、永不发给模型、永不变成记忆
}

// RegistryFields 是登记库能存的键。不在这里的键一律拒绝写入。值全部加密存（store.Registry.Put 已经这样做）。
var RegistryFields = []RegistryField{
	{Key: "profile.name", Label: "姓名", Group: "个人信息", Identity: true},
	{Key: "profile.name_pinyin", Label: "姓名拼音", Group: "个人信息", Identity: true},
	{Key: "profile.phone", Label: "手机", Group: "个人信息", Identity: true},
	{Key: "profile.email", Label: "邮箱", Group: "个人信息", Identity: true},
	{Key: "profile.id_number", Label: "证件号码", Group: "个人信息", Identity: true},
	{Key: "profile.gender", Label: "性别", Group: "个人信息"},
	{Key: "profile.birth_date", Label: "出生日期", Group: "个人信息", Identity: true},
	{Key: "profile.nationality", Label: "国籍", Group: "个人信息"},
	{Key: "profile.city", Label: "所在城市", Group: "个人信息"},
	{Key: "profile.address", Label: "联系地址", Group: "个人信息", Identity: true},
	{Key: "profile.wechat", Label: "微信号", Group: "个人信息", Identity: true},
	{Key: "profile.github", Label: "GitHub", Group: "个人信息", Identity: true},
	{Key: "profile.website", Label: "个人网站", Group: "个人信息", Identity: true},
	{Key: "edu[].school", Label: "学校", Group: "教育"},
	{Key: "edu[].degree", Label: "学历", Group: "教育"},
	{Key: "edu[].major", Label: "专业", Group: "教育"},
	{Key: "edu[].start", Label: "入学时间", Group: "教育"},
	{Key: "edu[].end", Label: "毕业时间", Group: "教育"},
	{Key: "edu[].gpa", Label: "绩点", Group: "教育"},
}

// AttachmentKinds 是 attachments.kind 的取值（SET-09）。简历 PDF 是 resume（第 6 步的复制面板只列这一种）。
var AttachmentKinds = []string{"resume", "transcript", "certificate", "portfolio", "evidence", "other"}

// ---- 建档草稿（imports.draft）----
// 导入旧简历、贴文字、访谈都先产出一份草稿，状态 draft；你在导入界面勾选、改参与程度后确认，
// 才写进经历库（要点 status=confirmed，出处 resume/paste/chat）和登记库。勾掉的不入库（SET-02）。
// 草稿里有登记候选的真实值，只在本机；给界面时打码规则同复制面板。

// Span 是一段文字在原文里的位置，UTF-16 下标（界面直接拿来切 JS 字符串），左闭右开。
type Span struct {
	Start int `json:"start"`
	End   int `json:"end"`
}

// Draft 是一份建档草稿。Ref 是草稿内的编号（x1、c3），界面勾选、修改时用它指。
type Draft struct {
	Experiences []DraftExperience `json:"experiences"`
	Registry    []DraftField      `json:"registry"`
}

type DraftExperience struct {
	Ref    string         `json:"ref"`
	Kind   ExperienceKind `json:"kind"`
	Title  string         `json:"title"`            // 原文片段：职位、项目名、奖项名、专业
	Org    string         `json:"org,omitempty"`    // 原文片段：公司、学校
	Period string         `json:"period,omitempty"` // 原文片段：2025.07–2025.10
	Spans  []Span         `json:"spans,omitempty"`  // 上面几项在原文里的位置
	Claims []DraftClaim   `json:"claims"`
	Skip   bool           `json:"skip"` // 你勾掉了；它下面的要点也不入库
}

type DraftClaim struct {
	Ref         string      `json:"ref"`
	Label       string      `json:"label"` // 短标题（模型起的名字，不要求是原文；进 claims.title）
	Text        string      `json:"text"`  // 原文片段：导入、贴文字时必须能在原文里逐字找到；访谈时是你原话里的片段
	Span        *Span       `json:"span,omitempty"`
	Quote       string      `json:"quote,omitempty"` // 访谈：你那条消息里的原话
	Involvement Involvement `json:"involvement,omitempty"`
	HasMetric   bool        `json:"has_metric"`
	Skip        bool        `json:"skip"`
}

type DraftField struct {
	Ref   string `json:"ref"`
	Key   string `json:"key"`   // RegistryFields 里的键，edu 带序号：edu[0].school
	Value string `json:"value"` // 本机值；从原文本机认出或经占位符在本机还原，从没发给模型
	Span  *Span  `json:"span,omitempty"`
	Skip  bool   `json:"skip"`
}
