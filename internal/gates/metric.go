package gates

import (
	"regexp"
	"strings"
	"unicode/utf8"
)

type metricAnchor struct {
	object string
	metric string
}

func (a metricAnchor) label() string {
	return a.object + a.metric
}

var objectPattern = regexp.MustCompile(`(?i)系统整体|整体系统|全系统|系统级|全站|全平台|全链路|整站|[\p{Han}A-Za-z0-9]{1,12}\s*(?:接口|API\b|端点|服务|模块|链路|任务|页面|队列|集群|数据库|进程|节点|实例|组件)`)
var objectPrefix = regexp.MustCompile(`^(?:参与|协助|优化了?|提升了?|提高了?|改善了?|压缩了?|降低了?|减少了?|缩短了?|将|使|对|把|为|在|以|记录|统计|观测到|观测|实现了?|检查|验证|项目中|项目|线上|当前)+`)
var metricPattern = regexp.MustCompile(`(?i)每秒请求数|请求数/秒|查询数/秒|每秒事务数|每秒处理量|平均响应时间|平均耗时|平均时延|平均延迟|P[0-9]+\s*(?:响应时间|耗时|时延|延迟)|响应时间|延迟|耗时|时延|吞吐量|吞吐率|吞吐|qps|rps|tps|命中率|成功率|失败率|错误率|丢包率|覆盖率|准确率|召回率|可用率|可用性|并发量|并发数|内存占用|内存使用|磁盘占用|CPU\s*使用率|请求数|订单量|订单数|用户数|并发`)
var latencySuffix = regexp.MustCompile(`(?:响应时间|耗时|时延|延迟)$`)
var metricAliases = map[string]string{
	"每秒请求数": "请求吞吐", "请求数/秒": "请求吞吐", "查询数/秒": "请求吞吐", "qps": "请求吞吐", "rps": "请求吞吐",
	"每秒事务数": "事务吞吐", "tps": "事务吞吐",
	"每秒处理量": "吞吐", "吞吐量": "吞吐", "吞吐率": "吞吐",
	"订单量": "订单数", "可用率": "可用性", "并发量": "并发数", "并发": "并发数", "内存使用": "内存占用",
}

func anchorFor(text string, n number) metricAnchor {
	start, end := clauseBounds(text, n.span)
	object := nearestAnchor(text, start, end, n.span, objectPattern, cleanObject)
	metric := nearestAnchor(text, start, end, n.span, metricPattern, cleanMetric)
	switch n.unit {
	case "qps", "tps":
		if metric == "" || metric == "吞吐" {
			metric = metricAliases[n.unit]
		}
	}
	return metricAnchor{object, metric}
}

func clauseBounds(text string, s span) (int, int) {
	const nearby = 40
	start, end := s.start, s.end
	for i := 0; start > 0 && i < nearby; i++ {
		r, size := utf8.DecodeLastRuneInString(text[:start])
		if metricClauseBreak(text, start-size, r) {
			break
		}
		start -= size
	}
	for i := 0; end < len(text) && i < nearby; i++ {
		r, size := nextRune(text[end:])
		if metricClauseBreak(text, end, r) {
			break
		}
		end += size
	}
	return start, end
}

func metricClauseBreak(text string, at int, r rune) bool {
	if r == ',' && at > 0 && at+1 < len(text) && text[at-1] >= '0' && text[at-1] <= '9' &&
		text[at+1] >= '0' && text[at+1] <= '9' {
		return false
	}
	return isClauseBreak(r)
}

func nearestAnchor(text string, start, end int, n span, re *regexp.Regexp, clean func(string) string) string {
	bestDistance := end - start + 1
	var best string
	for _, match := range re.FindAllStringIndex(text[start:end], -1) {
		left, right := start+match[0], start+match[1]
		word := clean(text[left:right])
		if word == "" {
			continue
		}
		distance := max(n.start-right, (left-n.end)*2, 0)
		if distance < bestDistance {
			best, bestDistance = word, distance
		}
	}
	return best
}

func cleanObject(raw string) string {
	object := strings.ToLower(withoutWhitespace(objectPrefix.ReplaceAllString(raw, "")))
	switch object {
	case "系统整体", "整体系统", "全系统", "系统级", "全站", "整站", "全平台":
		return "系统整体"
	case "接口", "api", "端点", "服务", "模块", "链路", "任务", "页面", "队列", "集群", "数据库", "进程", "节点", "实例", "组件":
		return ""
	}
	for _, suffix := range []string{"api", "端点"} {
		if name, ok := strings.CutSuffix(object, suffix); ok {
			return name + "接口"
		}
	}
	return object
}

func cleanMetric(raw string) string {
	metric := strings.ToLower(withoutWhitespace(raw))
	if alias := metricAliases[metric]; alias != "" {
		return alias
	}
	return latencySuffix.ReplaceAllString(metric, "延迟")
}

func changedAnchor(actual metricAnchor, possible []metricAnchor) bool {
	if actual.label() == "" {
		return false
	}
	for _, source := range possible {
		objectChanged := source.object != "" && actual.object != "" && source.object != actual.object
		metricChanged := source.metric != "" && actual.metric != "" && source.metric != actual.metric &&
			!compatibleMetric(source.metric, actual.metric)
		if !objectChanged && !metricChanged {
			return false
		}
	}
	return len(possible) != 0
}

func compatibleMetric(a, b string) bool {
	return a == "吞吐" && strings.HasSuffix(b, "吞吐") ||
		b == "吞吐" && strings.HasSuffix(a, "吞吐") ||
		a == "延迟" && strings.HasSuffix(b, "延迟") ||
		b == "延迟" && strings.HasSuffix(a, "延迟")
}
