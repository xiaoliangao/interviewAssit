package jobs

import (
	_ "embed"
	"encoding/json"
	"errors"
	"net/url"
	"regexp"
	"slices"
	"sort"
	"strings"
	"unicode"

	"golang.org/x/text/unicode/norm"
)

//go:embed company_aliases.json
var companyAliasesJSON []byte

var companyAliases = loadCompanyAliases()

var regionNames = strings.Fields("中国 大陆 内地 香港 澳门 台湾 北京 上海 天津 重庆 广东 浙江 江苏 福建 山东 湖北 湖南 四川 河北 河南 山西 陕西 安徽 江西 辽宁 吉林 黑龙江 海南 云南 贵州 青海 甘肃 内蒙古 宁夏 广西 西藏 新疆 深圳 广州 杭州 南京 成都 武汉 苏州 珠海 厦门 西安 郑州 济南 青岛 大连 沈阳 长沙 合肥 福州 东莞 佛山 无锡")
var parentheses = regexp.MustCompile(`\(([^()]*)\)`)
var englishWords = regexp.MustCompile(`[a-z]+`)

var companySuffixes = []string{
	"科技集团股份有限公司", "科技集团有限责任公司", "科技集团有限公司",
	"股份有限责任公司", "集团股份有限公司", "集团有限责任公司", "集团有限公司",
	"科技股份有限公司", "科技有限责任公司", "科技有限公司", "股份有限公司", "有限责任公司", "有限公司", "股份公司", "集团",
	"co.,ltd.", "co.,ltd", "co.,limited", ",limited", ",ltd.", ",ltd", ",inc.", ",inc",
}

func foldedText(value string) string {
	value = strings.ToLower(norm.NFKC.String(value))
	return strings.Map(func(r rune) rune {
		if unicode.IsSpace(r) {
			return -1
		}
		return r
	}, value)
}

func companyKey(name string) string {
	name = parentheses.ReplaceAllStringFunc(foldedText(name), func(part string) string {
		region := strings.TrimSuffix(strings.TrimSuffix(part[1:len(part)-1], "市"), "省")
		for _, known := range regionNames {
			if region == known {
				return ""
			}
		}
		return part
	})
	for {
		previous := name
		for _, suffix := range companySuffixes {
			if len(name) > len(suffix) && strings.HasSuffix(name, suffix) {
				name = strings.TrimSuffix(name, suffix)
				break
			}
		}
		if previous == name {
			return name
		}
	}
}

func loadCompanyAliases() map[string]string {
	var values map[string][]string
	if err := json.Unmarshal(companyAliasesJSON, &values); err != nil {
		panic(err)
	}
	result := make(map[string]string)
	for name, aliases := range values {
		for _, alias := range append(aliases, name) {
			key := companyKey(alias)
			if existing, exists := result[key]; exists && existing != name {
				panic("内置公司别名重复")
			}
			result[key] = name
		}
	}
	return result
}

func NormalizeCompany(name string) string {
	key := companyKey(name)
	if canonical := companyAliases[key]; canonical != "" {
		return canonical
	}
	return key
}

func dedupeKey(company, title, city string) string {
	// 用数组避免标题或城市里出现分隔符时撞键。
	data, _ := json.Marshal([3]string{company, foldedText(title), foldedText(city)})
	return string(data)
}

func normalizeURL(raw string) (string, error) {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || u.Hostname() == "" || (u.Scheme != "http" && u.Scheme != "https") || u.User != nil {
		return "", errors.New("岗位链接须为有效的 HTTP 或 HTTPS 地址")
	}
	query, err := url.ParseQuery(u.RawQuery)
	if err != nil {
		return "", errors.New("岗位链接的查询参数无效")
	}
	for key, values := range query {
		switch lower := strings.ToLower(key); {
		case strings.HasPrefix(lower, "utm_"), strings.HasPrefix(lower, "share_"):
			query.Del(key)
		case lower == "spm", lower == "spm_id_from", lower == "from", lower == "share",
			lower == "gclid", lower == "fbclid", lower == "msclkid":
			query.Del(key)
		default:
			sort.Strings(values)
		}
	}
	u.Host = strings.ToLower(u.Host)
	u.Fragment, u.RawFragment = "", ""
	u.RawQuery, u.ForceQuery = query.Encode(), false
	u.RawPath = strings.TrimRight(u.EscapedPath(), "/")
	u.Path, _ = url.PathUnescape(u.RawPath)
	return u.String(), nil
}

var exactCategoryWords = map[string]bool{"qa": true, "test": true, "ui": true, "ux": true, "ios": true, "sre": true, "go": true}

var categories = []struct {
	name string
	keys []string
}{
	{"测试", strings.Fields("测试 质量保障 test qa sdet")},
	{"安全", strings.Fields("安全 安服 渗透 风控安全 security")},
	{"运维", strings.Fields("运维 基础设施 devops sre 运维开发")},
	{"算法", strings.Fields("算法 机器学习 深度学习 计算机视觉 大模型 推荐策略 nlp algorithm 机器视觉")},
	{"数据", strings.Fields("数据工程 数据开发 数据分析 数据仓库 数仓 大数据 数据科学 data 数据治理")},
	{"前端开发", strings.Fields("前端 web开发 frontend front-end 小程序")},
	{"客户端开发", strings.Fields("客户端 移动开发 移动端 android 安卓 ios 鸿蒙 flutter reactnative")},
	{"后端开发", strings.Fields("后端 服务端 后台开发 backend back-end java go golang c++ 全栈 服务器开发")},
	{"设计", strings.Fields("设计 ux ui 交互 design")},
	{"运营", strings.Fields("运营 operation")},
	{"产品", strings.Fields("产品 product")},
}

func Category(title string) string {
	key := foldedText(title)
	words := englishWords.FindAllString(strings.ToLower(norm.NFKC.String(title)), -1)
	for _, category := range categories {
		for _, keyword := range category.keys {
			if exactCategoryWords[keyword] {
				if slices.Contains(words, keyword) {
					return category.name
				}
			} else if strings.Contains(key, keyword) {
				return category.name
			}
		}
	}
	return "其他"
}
