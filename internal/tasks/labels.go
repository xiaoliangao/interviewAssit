package tasks

import "strings"

// 界面上只说这个任务做什么，不露任务种类的内部名（jobs.collect 这类）。
// 新登记一种后台任务时在这里补一个中文名；没补的统一显示「后台任务」。
var kindLabels = map[string]string{
	backupKind:     "备份",
	"jobs.collect": "采集岗位",
	// 第 8 步：岗位库、打分、联网（种类名见 internal/jobs、internal/web）
	"inbound.boss":   "收取 BOSS 消息并检查回复",
	"jobs.check":     "检查岗位是否过期",
	"rank.score":     "给岗位打分",
	"web.job_search": "联网搜岗位",
	// 助手和建档
	"agent_turn":    "助手回答",
	"agent_title":   "助手·命名",
	"agent_suggest": "助手·推荐问题",
	"intake.split":  "整理导入的简历",
	// 记忆（第 5 步，种类名见 internal/memory/contract.go）
	"memory.extract": "整理记忆",
	"memory.purge":   "清理删除的记忆",
	"memory.expire":  "检查记忆有效期",
	// 能力与方向推荐
	"ability.draft":               "起草能力标准",
	"ability.evaluate":            "能力评估",
	"target.recommend.candidates": "整理相关方向",
}

// KindLabel 返回任务种类给人看的名字。
func KindLabel(kind string) string {
	if label, ok := kindLabels[kind]; ok {
		return label
	}
	return "后台任务"
}

// RuleLabel 把定时规则 daily HH:MM 说成「每天 HH:MM」。
func RuleLabel(rule string) string {
	if at, ok := strings.CutPrefix(rule, "daily "); ok {
		return "每天 " + at
	}
	return rule
}
