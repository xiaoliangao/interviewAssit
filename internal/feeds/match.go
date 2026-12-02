package feeds

import (
	"context"
	"fmt"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"cv/internal/profile"
)

type Criteria struct {
	JobType          profile.JobType
	Graduation       int
	Degree           int
	Cities, Excludes []string
}

var gradYear = regexp.MustCompile(`(?:19|20)[0-9]{2}`)
var cohorts = regexp.MustCompile(`(?:20)?([0-9]{2})\s*届?\s*(?:[-~—–～至到]\s*(?:20)?([0-9]{2})\s*届?)?`)

func ProfileCriteria(ctx context.Context, p *profile.Service) (Criteria, error) {
	id, err := p.CurrentTarget(ctx)
	if err != nil || id == 0 {
		return Criteria{}, err
	}
	targets, err := p.Targets(ctx)
	if err != nil {
		return Criteria{}, err
	}
	var c Criteria
	for _, t := range targets {
		if t.ID == id {
			c.JobType = t.JobType
			c.Cities = prefList(t.Prefs["cities"])
			c.Excludes = prefList(t.Prefs["excludes"])
			break
		}
	}
	fields, err := p.RegistryFields(ctx)
	if err != nil {
		return Criteria{}, err
	}
	education := map[string]string{}
	for _, f := range fields {
		if strings.HasPrefix(f.Key, "edu[") {
			education[f.Key] = f.Display
		}
	}
	for k, v := range education {
		prefix, ok := strings.CutSuffix(k, ".degree")
		if !ok {
			continue
		}
		level := degree(v)
		year, _ := strconv.Atoi(gradYear.FindString(education[prefix+".end"]))
		if level > 0 && (level > c.Degree || level == c.Degree && year > c.Graduation) {
			c.Degree, c.Graduation = level, year
		}
	}
	return c, nil
}

func prefList(v any) []string {
	list, _ := v.([]any)
	var out []string
	for _, v := range list {
		if s, ok := v.(string); ok && strings.TrimSpace(s) != "" {
			out = append(out, strings.TrimSpace(s))
		}
	}
	return out
}

func degree(text string) int {
	for i, words := range [][]string{{"大专", "专科", "高职"}, {"本科", "学士"}, {"硕士", "研究生"}, {"博士"}} {
		for _, w := range words {
			if strings.Contains(text, w) {
				if w == "研究生" && strings.Contains(text, "博士") {
					continue
				}
				return i + 1
			}
		}
	}
	return 0
}

var provinces = map[string]string{
	"浙江": "杭州 宁波 温州 嘉兴 湖州 绍兴 金华 衢州 舟山 台州 丽水",
	"广东": "广州 深圳 佛山 珠海 东莞 中山 惠州 江门 肇庆 汕头 湛江 潮州 揭阳 梅州 清远 汕尾 河源 阳江 韶关 云浮 茂名",
	"江苏": "南京 苏州 无锡 常州 南通 徐州 扬州 盐城 镇江 泰州 淮安 宿迁 连云港",
	"福建": "福州 厦门 泉州 漳州 莆田 宁德 龙岩 三明 南平", "山东": "济南 青岛 烟台 潍坊 威海 临沂 淄博 济宁",
	"四川": "成都 绵阳 德阳 宜宾", "湖北": "武汉 宜昌 襄阳 荆州", "湖南": "长沙 株洲 湘潭 衡阳", "安徽": "合肥 芜湖 蚌埠",
	"河南": "郑州 洛阳 开封", "河北": "石家庄 唐山 保定 廊坊 雄安", "陕西": "西安 宝鸡 咸阳", "江西": "南昌 赣州 九江",
	"辽宁": "沈阳 大连 鞍山", "吉林": "长春 吉林市", "黑龙江": "哈尔滨 大庆", "山西": "太原 大同", "云南": "昆明 大理",
	"广西": "南宁 桂林 柳州", "贵州": "贵阳 遵义", "海南": "海口 三亚", "甘肃": "兰州", "青海": "西宁", "宁夏": "银川", "新疆": "乌鲁木齐", "西藏": "拉萨", "内蒙古": "呼和浩特 包头",
}

func parts(s string) []string {
	raw := strings.FieldsFunc(s, func(r rune) bool { return strings.ContainsRune(",，、;；/|\n", r) })
	for i := range raw {
		raw[i] = strings.TrimSpace(raw[i])
	}
	return slices.DeleteFunc(raw, func(s string) bool { return s == "" })
}

func matchLocation(cities []string, place string) bool {
	for _, v := range parts(place) {
		if strings.Contains(v, "全国") || strings.Contains(v, "不限") {
			return true
		}
		for _, city := range cities {
			c := strings.TrimSuffix(strings.TrimSpace(city), "市")
			if c == "" {
				continue
			}
			if strings.Contains(v, c) {
				return true
			}
			if names, ok := provinces[strings.TrimSuffix(v, "省")]; ok && slices.Contains(strings.Fields(names), c) {
				return true
			}
		}
	}
	return false
}

func match(e Entry, c Criteria, now time.Time) (string, string) {
	if e.Deadline != "" && e.Deadline < now.Format(time.DateOnly) {
		return "no", "网申截止日已过。"
	}
	for _, word := range c.Excludes {
		if word != "" && strings.Contains(strings.ToLower(e.Position+" "+e.Notes), strings.ToLower(word)) {
			return "no", fmt.Sprintf("岗位或备注含方向排除词“%s”。", word)
		}
	}
	var kinds []string
	switch c.JobType {
	case profile.Intern:
		kinds = []string{"实习"}
	case profile.Campus:
		kinds = []string{"秋招", "春招", "提前批", "补录", "校招"}
	case profile.Social:
		return "no", "当前方向为社招。"
	default:
		return "unknown", "尚未设置求职方向。"
	}
	if e.JobType == "" {
		return "unknown", "公告未说明招聘类型。"
	}
	if !slices.ContainsFunc(kinds, func(k string) bool { return strings.Contains(e.JobType, k) }) {
		return "no", "招聘类型与当前方向不符。"
	}
	var missing string
	years := cohorts.FindAllStringSubmatch(e.Cohort, -1)
	if len(years) > 0 {
		if c.Graduation == 0 {
			missing = "尚未登记最高学历的毕业年份。"
		} else {
			found := false
			for _, m := range years {
				a, _ := strconv.Atoi(m[1])
				b := a
				if m[2] != "" {
					b, _ = strconv.Atoi(m[2])
				}
				found = found || (c.Graduation%100 >= a && c.Graduation%100 <= b)
			}
			if !found {
				return "no", "毕业届别不在招聘范围内。"
			}
		}
	}
	required := degree(e.Degree)
	if required > 0 {
		if c.Degree == 0 {
			missing = "尚未登记学历，无法核对最低要求。"
		} else if c.Degree < required {
			return "no", "登记学历低于公告的最低要求。"
		}
	}
	if len(c.Cities) > 0 && e.Location != "" && !matchLocation(c.Cities, e.Location) {
		return "no", "工作地点与方向城市没有交集。"
	}
	if missing != "" {
		return "unknown", missing
	}
	return "yes", "招聘类型符合当前方向，并通过已知的届别、学历、地点和截止日期筛选。"
}
