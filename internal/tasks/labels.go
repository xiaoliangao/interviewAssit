package tasks

import "strings"

// 界面上只说这个任务做什么，不露任务种类的内部名（jobs.collect 这类）。
// 新登记一种后台任务时在这里补一个中文名；没补的统一显示「后台任务」。
var kindLabels = map[string]string{
	backupKind:     "备份",
	"jobs.collect": "采集岗位",
	// 记忆（第 5 步，种类名见 internal/memory/contract.go）
	"memory.extract": "整理记忆",
	"memory.purge":   "清理删除的记忆",
	"memory.expire":  "检查记忆有效期",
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
