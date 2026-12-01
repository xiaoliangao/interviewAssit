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
	TaskParseJob        Task = "parse_job"
	TaskParseMail       Task = "parse_mail"
	TaskParseChat       Task = "parse_chat"
	TaskReadWeb         Task = "web.fetch"
	TaskMemoryUpdate    Task = "memory_update"
	TaskScore           Task = "score"
	TaskInterviewNotes  Task = "interview_notes"
	TaskGreeting        Task = "greeting"
	TaskAssessment      Task = "assessment"
	TaskGitHubEvidence  Task = "github_evidence"
	TaskInterviewer     Task = "interviewer"
	TaskExaminer        Task = "examiner"
	TaskResumeRewrite   Task = "resume_rewrite"
	TaskResumeReview    Task = "resume_review"
	TaskDebrief         Task = "debrief"
	TaskAssistant       Task = "assistant"
	TaskAgentCompact    Task = "assistant.compact"
	TaskApplierPrecheck Task = "applier.precheck"
	TaskApplier         Task = "applier" // 网申助手：读表单骨架、选元素和登记库的键（第 9 步）
	TaskBrief           Task = "brief"   // 备面简报和写法对比（第 11 步）
)

type TaskRoute struct {
	Tier     Tier     `json:"tier,omitempty"`
	Model    ModelRef `json:"model,omitempty"`
	Fallback ModelRef `json:"fallback,omitempty"`
}

type Routing struct {
	Tiers map[Tier]ModelRef  `json:"tiers"`
	Tasks map[Task]TaskRoute `json:"tasks,omitempty"`
}

func (routing Routing) Resolve(task Task) (primary, fallback ModelRef, err error) {
	if task == "" {
		return primary, fallback, fmt.Errorf("模型任务不能为空")
	}
	route := routing.Tasks[task]
	primary = route.Model
	if primary == (ModelRef{}) {
		tier := route.Tier
		if tier == "" {
			tier = defaultTier(task)
		}
		switch tier {
		case TierFast, TierStandard, TierStrong:
			primary = routing.Tiers[tier]
		default:
			return primary, fallback, fmt.Errorf("任务 %q 缺少有效的模型档位", task)
		}
	}
	if primary.Provider == "" || primary.Model == "" {
		return primary, fallback, fmt.Errorf("任务 %q 的主模型须配置服务商和型号", task)
	}
	fallback = route.Fallback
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
	case TaskInterviewNotes, TaskGreeting, TaskAssessment, TaskGitHubEvidence, TaskInterviewer, TaskApplier, TaskApplierPrecheck, TaskBrief:
		return TierStandard
	case TaskResumeRewrite, TaskResumeReview, TaskDebrief, TaskAssistant, TaskExaminer:
		return TierStrong
	}
	return ""
}
