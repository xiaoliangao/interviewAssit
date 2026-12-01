package dashboard

import (
	"context"
	"sort"
	"time"

	"cv/internal/llm"
	"cv/internal/store/sqlitegen"
)

func monthlyUsage(ctx context.Context, q *sqlitegen.Queries, now time.Time) (MonthlyUsage, error) {
	month := monthStart(now)
	result := MonthlyUsage{StartAt: month.UnixMilli(), EndAt: month.AddDate(0, 1, 0).UnixMilli(), ByPurpose: []UsageRow{}}
	rows, err := q.DashboardMonthlyUsage(ctx, sqlitegen.DashboardMonthlyUsageParams{StartAt: result.StartAt, EndAt: result.EndAt})
	if err != nil {
		return result, err
	}
	groups := map[string]UsageRow{}
	for _, row := range rows {
		key, label := usagePurpose(row.Task, row.Kind)
		group := groups[key]
		group.Key, group.Label = key, label
		group.Calls += row.Calls
		group.Tokens += row.Tokens
		groups[key] = group
		result.Calls += row.Calls
		result.Tokens += row.Tokens
	}
	for _, row := range groups {
		result.ByPurpose = append(result.ByPurpose, row)
	}
	sort.Slice(result.ByPurpose, func(i, j int) bool { return result.ByPurpose[i].Key < result.ByPurpose[j].Key })
	return result, nil
}

func usagePurpose(task, kind string) (key, label string) {
	if kind == "speech" {
		return "mock_interview", "模拟面试"
	}
	switch llm.Task(task) {
	case llm.TaskAssistant, llm.TaskAssistantTitle, llm.TaskAssistantSuggest, llm.TaskAgentCompact, llm.TaskMemoryUpdate:
		return "assistant", "助手"
	case llm.TaskResumeRewrite, llm.TaskResumeReview:
		return "resume", "改简历"
	case llm.TaskScore:
		return "score", "打分"
	case llm.TaskAbilityDraft, llm.TaskAssessment:
		return "ability", "能力"
	case llm.TaskTargetRecommend:
		return "target_recommend", "方向推荐"
	case llm.TaskInterviewer, llm.TaskExaminer, llm.TaskDebrief:
		return "mock_interview", "模拟面试"
	case llm.TaskBrief, llm.TaskInterviewNotes:
		return "interview_prep", "备面"
	case llm.TaskParseJob:
		return "jobs", "岗位整理"
	case llm.TaskParseChat, llm.TaskParseMail:
		return "followup", "进度识别"
	case llm.TaskApplier, llm.TaskApplierPrecheck, llm.TaskGreeting, "applier.step", "applier.submit":
		return "applications", "投递与回复草稿"
	case llm.TaskGitHubEvidence:
		return "profile", "资料整理"
	}
	if kind == "search" || kind == "fetch" || llm.Task(task) == llm.TaskReadWeb {
		return "web", "搜索与读网页"
	}
	return "other", "其他"
}
