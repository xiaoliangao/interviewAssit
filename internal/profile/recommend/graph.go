package recommend

import (
	_ "embed"
	"encoding/json"
	"maps"
	"regexp"
	"slices"
	"sort"
	"strings"
	"unicode"
	"unicode/utf8"

	"cv/internal/llm/redact"
	"cv/internal/memory/ability"
)

//go:embed graph-v1.json
var graphJSON []byte

type direction struct {
	Key       string             `json:"key"`
	Name      string             `json:"name"`
	Aliases   []string           `json:"aliases"`
	Neighbors []string           `json:"neighbors"`
	Skills    map[string]float64 `json:"skills"`
}

var graph = func() map[string]*direction {
	var file struct {
		Directions []direction `json:"directions"`
	}
	if err := json.Unmarshal(graphJSON, &file); err != nil {
		panic("内置方向图谱无效：" + err.Error())
	}
	result := make(map[string]*direction, len(file.Directions))
	for _, item := range file.Directions {
		result[item.Key] = &item
	}
	for _, item := range file.Directions {
		for _, neighbor := range item.Neighbors {
			other := result[neighbor]
			if !slices.Contains(other.Neighbors, item.Key) {
				other.Neighbors = append(other.Neighbors, item.Key)
			}
		}
	}
	for _, item := range result {
		slices.Sort(item.Neighbors)
	}
	return result
}()

var catalog = func() map[string]ability.CatalogSkill {
	result := make(map[string]ability.CatalogSkill)
	for _, skill := range ability.Catalog() {
		result[skill.Key] = skill
	}
	return result
}()

var publicSkillAliases = func() []ability.Alias {
	aliases := make([]ability.Alias, 0, len(catalog))
	for _, key := range slices.Sorted(maps.Keys(catalog)) {
		skill := catalog[key]
		aliases = append(aliases, ability.Alias{Key: key, Terms: append(slices.Clone(skill.Aliases), key, skill.Name)})
	}
	return aliases
}()

var directionAliases = func() map[string]string {
	result := make(map[string]string)
	for _, item := range graph {
		for _, alias := range append(slices.Clone(item.Aliases), item.Name, item.Key) {
			result[ability.Normalize(alias)] = item.Key
		}
	}
	return result
}()

var titleLocations = strings.Fields("北京 上海 天津 重庆 杭州 广州 深圳 成都 武汉 南京 西安 苏州 合肥 长沙 郑州 香港 澳门 济南 青岛 大连 沈阳 福州 厦门 无锡 珠海 东莞 佛山 宁波 南昌 昆明 贵阳 南宁 太原 石家庄 哈尔滨 长春 兰州 乌鲁木齐 海口 三亚 beijing shanghai shenzhen guangzhou hangzhou chengdu nanjing")
var titleNoise = append(strings.Fields("日常实习生 暑期实习生 实习工程师 应届毕业生 实习岗位 应届生 实习生 工程师 应届 招聘 实习 校招 社招 春招 秋招 暑期 日常 正式 全职 兼职 初级 中级 高级 资深 专家 主管 助理 岗位 职位 方向 intern internship campus graduate senior junior staff principal lead hiring remote hybrid onsite fulltime parttime"), titleLocations...)

var genericRoles = strings.Fields("开发 工程 平台 数据 算法 产品 测试 分析 软件 服务 模型 云 研发 应用 交付 后端 前端 系统 运维 质量 运营 development engineering platform data model software service cloud research application analyst operations quality reliability engineer developer")
var titleRoleWords, safeTitleWords, hanTitleWords = buildTitleWords()

func buildTitleWords() (map[string]bool, map[string]bool, []string) {
	roles, allowed := make(map[string]bool), make(map[string]bool)
	for term := range directionAliases {
		parts := strings.Fields(term)
		for _, part := range parts {
			roles[part] = true
		}
	}
	for _, term := range genericRoles {
		roles[term] = true
	}
	maps.Copy(allowed, roles)
	for _, skill := range catalog {
		for _, term := range append(slices.Clone(skill.Aliases), skill.Name) {
			for _, word := range strings.Fields(ability.Normalize(term)) {
				allowed[word] = true
			}
		}
	}
	words := slices.Clone(titleNoise)
	for word := range allowed {
		words = append(words, word)
	}
	for _, word := range titleLocations {
		words = append(words, word+"市")
	}
	hans := make([]string, 0, len(words))
	for _, word := range words {
		first, _ := utf8.DecodeRuneInString(word)
		if unicode.Is(unicode.Han, first) && !slices.Contains(hans, word) {
			hans = append(hans, word)
		}
	}
	slices.SortFunc(hans, func(a, b string) int {
		if len(a) != len(b) {
			return len(b) - len(a)
		}
		return strings.Compare(a, b)
	})
	return roles, allowed, hans
}

var titleParts = regexp.MustCompile(`\p{Han}+|\.net\b|[a-z][a-z0-9]*(?:\+\+|#)?|[0-9]+`)
var titleNoiseWords = func() map[string]bool {
	result := make(map[string]bool)
	for _, term := range titleNoise {
		result[term] = true
	}
	for _, city := range titleLocations {
		result[city+"市"] = true
	}
	return result
}()

func titleWords(title string) []string {
	var words []string
	for _, part := range titleParts.FindAllString(ability.Normalize(title), -1) {
		if first, _ := utf8.DecodeRuneInString(part); unicode.Is(unicode.Han, first) {
			for part != "" {
				word, rest := cutHanWord(part)
				if !titleNoiseWords[word] {
					words = append(words, word)
				}
				part = rest
			}
		} else if !titleNoiseWords[part] && (part[0] < '0' || part[0] > '9') {
			words = append(words, part)
		}
	}
	return words
}

func cutHanWord(text string) (string, string) {
	for i := range text {
		for _, word := range hanTitleWords {
			if strings.HasPrefix(text[i:], word) {
				if i > 0 {
					return text[:i], text[i:]
				}
				return word, text[len(word):]
			}
		}
	}
	return text, ""
}

func titleStem(words []string) string {
	var result strings.Builder
	previousHan := false
	for _, word := range words {
		first, _ := utf8.DecodeRuneInString(word)
		han := unicode.Is(unicode.Han, first)
		if result.Len() > 0 && (!previousHan || !han) {
			result.WriteByte(' ')
		}
		result.WriteString(word)
		previousHan = han
	}
	return result.String()
}

func directionKey(text string) string {
	if key := directionAliases[ability.Normalize(text)]; key != "" {
		return key
	}
	words := titleWords(text)
	if key := directionAliases[titleStem(words)]; key != "" {
		return key
	}
	// 允许技术栈修饰明确的岗位别名，仍然要求其余词是目录技能。
	var role []string
	for _, word := range words {
		if titleRoleWords[word] || !safeTitleWords[word] {
			role = append(role, word)
		}
	}
	return directionAliases[titleStem(role)]
}

func customKey(name string) string {
	return "title:" + ability.Normalize(name)
}

func localLabel(job *posting) string {
	if redact.MaskForLog(job.Title) != job.Title || len(job.words) == 0 || len(job.words) > 7 {
		return ""
	}
	stem := job.stem
	if utf8.RuneCountInString(stem) > 32 || !slices.ContainsFunc(job.words, func(word string) bool { return titleRoleWords[word] }) {
		return ""
	}
	return stem
}

func modelTitle(words []string) string {
	// 只外发内置角色词和技能词，自由标题只留在本机做聚类。
	safe := make([]string, 0, len(words))
	for _, word := range words {
		if safeTitleWords[word] && !slices.Contains(safe, word) {
			safe = append(safe, word)
		}
	}
	if len(safe) == 0 || len(safe) > 7 || !slices.ContainsFunc(safe, func(word string) bool { return titleRoleWords[word] }) {
		return ""
	}
	return titleStem(safe)
}

func topLabels(frequencies map[string]int) []string {
	labels := slices.Collect(maps.Keys(frequencies))
	sort.Slice(labels, func(i, j int) bool {
		if frequencies[labels[i]] != frequencies[labels[j]] {
			return frequencies[labels[i]] > frequencies[labels[j]]
		}
		return labels[i] < labels[j]
	})
	return labels
}
