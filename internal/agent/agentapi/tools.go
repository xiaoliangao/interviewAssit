// Package agentapi 定义本机命令行和助手之间的工具协议。
package agentapi

import "encoding/json"

const (
	JobsSearch         = "jobs.search"
	JobsGet            = "jobs.get"
	WebSearch          = "web.search"
	WebFetch           = "web.fetch"
	JobsImport         = "jobs.import"
	JobsCollect        = "jobs.collect"
	RankScore          = "rank.score"
	ApplicationsAdd    = "applications.add"
	ResumeTailor       = "resume.tailor"
	ApplyStart         = "apply.start"
	OutreachGreet      = "outreach.greet"
	AppsList           = "apps.list"
	AppsGet            = "apps.get"
	InterviewsList     = "interviews.list"
	OffersList         = "offers.list"
	MailRecent         = "mail.recent"
	ProfileClaims      = "profile.claims"
	AbilityGet         = "ability.get"
	TargetsRecommend   = "targets.recommend"
	UsageSummary       = "usage.summary"
	TasksList          = "tasks.list"
	GuideRead          = "guide.read"
	MemorySearch       = "memory.search"
	MemoryRead         = "memory.read"
	ProposeChange      = "propose.change"
	ProposeApplication = "propose.application"
	ProposeProgress    = "propose.progress"
	ScheduleCreate     = "schedule.create"
)

// ToolNames 以命令行帮助的顺序列出允许通过本机通道调用的工具。
func ToolNames() []string {
	return []string{
		JobsSearch, JobsGet, WebSearch, WebFetch, JobsImport, JobsCollect, RankScore,
		ApplicationsAdd, ResumeTailor, ApplyStart, OutreachGreet, AppsList, AppsGet,
		InterviewsList, OffersList, MailRecent, ProfileClaims, AbilityGet, TargetsRecommend, UsageSummary, TasksList, GuideRead,
		MemorySearch, MemoryRead, ProposeChange, ProposeApplication, ProposeProgress, ScheduleCreate,
	}
}

type ToolRequest struct {
	ConversationID int64           `json:"conversation_id,omitempty"`
	Args           json.RawMessage `json:"args"`
}

type ToolResponse struct {
	Text string          `json:"text"`
	Data json.RawMessage `json:"data,omitempty"`
}
