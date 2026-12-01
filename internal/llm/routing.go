package llm

import "fmt"

type Tier string

const (
	TierFast     Tier = "fast"
	TierStandard Tier = "standard"
	TierStrong   Tier = "strong"
)

type Task string

const (
	TaskParseJob         Task = "parse_job"
	TaskParseMail        Task = "parse_mail"
	TaskParseChat        Task = "parse_chat"
	TaskReadWeb          Task = "web.fetch"
	TaskMemoryUpdate     Task = "memory_update"
	TaskScore            Task = "score"
	TaskInterviewNotes   Task = "interview_notes"
	TaskGreeting         Task = "greeting"
	TaskAssessment       Task = "assessment"
	TaskAbilityDraft     Task = "ability.draft"
	TaskTargetRecommend  Task = "target.recommend.candidates"
	TaskGitHubEvidence   Task = "github_evidence"
	TaskInterviewer      Task = "interviewer"
	TaskExaminer         Task = "examiner"
	TaskResumeRewrite    Task = "resume_rewrite"
	TaskResumeReview     Task = "resume_review"
	TaskDebrief          Task = "debrief"
	TaskAssistant        Task = "assistant"
	TaskAssistantTitle   Task = "assistant.title"
	TaskAssistantSuggest Task = "assistant.suggest"
	TaskAgentCompact     Task = "assistant.compact"
	TaskApplierPrecheck  Task = "applier.precheck"
	TaskApplier          Task = "applier" // 网申助手：读表单骨架、选元素和登记库的键（第 9 步）
	TaskBrief            Task = "brief"   // 备面简报和写法对比（第 11 步）
)

type TaskRoute struct {
	Tier     Tier     `json:"tier,omitempty"`
	Model    ModelRef `json:"model,omitempty"`
	Fallback ModelRef `json:"fallback,omitempty"`
}

// Routing 是模型怎么分给各任务（12-01 改）：一个主模型，所有任务默认用它；备用模型在主模型的服务商不可用时接手；
// 个别任务可以单独指定。Tiers 是旧版的「快 / 标准 / 强」三档，只在没设主模型时兜底，启动时迁移成主模型。
type Routing struct {
	Main     ModelRef           `json:"main,omitzero"`
	Fallback ModelRef           `json:"fallback,omitzero"`
	Tiers    map[Tier]ModelRef  `json:"tiers,omitempty"`
	Tasks    map[Task]TaskRoute `json:"tasks,omitempty"`
}

// LegacyMain 是旧版三档里拿来当主模型的那个：强、标准、快，先有哪个用哪个（助手原来用强档）。
func (routing Routing) LegacyMain() ModelRef {
	for _, tier := range []Tier{TierStrong, TierStandard, TierFast} {
		if ref := routing.Tiers[tier]; ref.Provider != "" && ref.Model != "" {
			return ref
		}
	}
	return ModelRef{}
}

func (routing Routing) Resolve(task Task) (primary, fallback ModelRef, err error) {
	if task == "" {
		return primary, fallback, fmt.Errorf("模型任务不能为空")
	}
	route := routing.Tasks[task]
	primary = route.Model
	if primary == (ModelRef{}) {
		primary = routing.Main
	}
	if primary == (ModelRef{}) {
		tier := route.Tier
		if tier == "" {
			tier = defaultTier(task)
		}
		switch tier {
		case TierFast, TierStandard, TierStrong:
			primary = routing.Tiers[tier]
		default:
			return primary, fallback, fmt.Errorf("还没有选主模型（设置 · 模型）")
		}
	}
	if primary.Provider == "" || primary.Model == "" {
		return primary, fallback, fmt.Errorf("任务 %q 的主模型须配置服务商和型号", task)
	}
	fallback = route.Fallback
	if fallback == (ModelRef{}) {
		fallback = routing.Fallback
	}
	if fallback != (ModelRef{}) && (fallback.Provider == "" || fallback.Model == "") {
		return primary, fallback, fmt.Errorf("任务 %q 的备用模型须配置服务商和型号", task)
	}
	if fallback == primary {
		fallback = ModelRef{}
	}
	return primary, fallback, nil
}

func defaultTier(task Task) Tier {
	switch task {
	case TaskParseJob, TaskParseMail, TaskParseChat, TaskReadWeb, TaskMemoryUpdate, TaskScore, TaskAgentCompact:
		return TierFast
	case TaskInterviewNotes, TaskGreeting, TaskAssessment, TaskAbilityDraft, TaskTargetRecommend, TaskGitHubEvidence, TaskInterviewer, TaskApplier, TaskApplierPrecheck, TaskBrief:
		return TierStandard
	case TaskResumeRewrite, TaskResumeReview, TaskDebrief, TaskAssistant, TaskAssistantTitle, TaskAssistantSuggest, TaskExaminer:
		return TierStrong
	}
	return ""
}
