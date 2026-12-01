package dashboard

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"math"
	"sort"
	"time"

	"cv/internal/llm"
	"cv/internal/store/sqlitegen"
)

func monthlyCost(ctx context.Context, q *sqlitegen.Queries, now time.Time) (MonthlyCost, error) {
	month := monthStart(now)
	result := MonthlyCost{StartAt: month.UnixMilli(), EndAt: month.AddDate(0, 1, 0).UnixMilli(), ByPurpose: []CostRow{}}
	budget := float64(defaultBudgetCNY)
	raw, err := q.GetSetting(ctx, budgetKey)
	if err == nil {
		if err := json.Unmarshal([]byte(raw), &budget); err != nil {
			return result, err
		}
	} else if !errors.Is(err, sql.ErrNoRows) {
		return result, err
	}
	micro := math.Round(budget * 1_000_000)
	if budget < 0 || micro >= math.Exp2(63) {
		return result, errors.New("月度上限须为有效的非负人民币金额")
	}
	result.LimitMicroCNY = int64(micro)
	rows, err := q.DashboardMonthlyUsage(ctx, sqlitegen.DashboardMonthlyUsageParams{StartAt: result.StartAt, EndAt: result.EndAt})
	if err != nil {
		return result, err
	}
	groups := map[string]CostRow{}
	for _, row := range rows {
		key, label := costPurpose(row.Task, row.Kind)
		group := groups[key]
		group.Key, group.Label = key, label
		group.Calls += row.Calls
		group.UnknownPriceCalls += row.UnknownPriceCalls
		group.CostMicroCNY += row.CostMicroCny
		groups[key] = group
		result.TotalMicroCNY += row.CostMicroCny
	}
	for _, row := range groups {
		result.ByPurpose = append(result.ByPurpose, row)
	}
	sort.Slice(result.ByPurpose, func(i, j int) bool { return result.ByPurpose[i].Key < result.ByPurpose[j].Key })
	return result, nil
}

func costPurpose(task, kind string) (key, label string) {
	if kind == "speech" {
		return "mock_interview", "模拟面试"
	}
	switch llm.Task(task) {
	case llm.TaskAssistant, llm.TaskAgentCompact, llm.TaskMemoryUpdate:
		return "assistant", "助手"
	case llm.TaskResumeRewrite, llm.TaskResumeReview:
		return "resume", "改简历"
	case llm.TaskScore, llm.TaskAssessment:
		return "score", "打分"
	case llm.TaskInterviewer, llm.TaskDebrief:
		return "mock_interview", "模拟面试"
	case llm.TaskBrief, llm.TaskInterviewNotes:
		return "interview_prep", "备面"
	case llm.TaskParseJob:
		return "jobs", "岗位整理"
	case llm.TaskParseChat, llm.TaskParseMail:
		return "followup", "进度识别"
	case llm.TaskApplier, llm.TaskGreeting:
		return "applications", "投递与回复草稿"
	case llm.TaskGitHubEvidence:
		return "profile", "资料整理"
	}
	if kind == "search" || kind == "fetch" || llm.Task(task) == llm.TaskReadWeb {
		return "web", "搜索与读网页"
	}
	return "other", "其他"
}
