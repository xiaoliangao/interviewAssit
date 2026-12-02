package redact

import (
	"cmp"
	"maps"
	"regexp"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"
)

const (
	digitMask    = `[0-9*×•●x]`
	numberSep    = `[ \t().-]{0,4}`
	emailPart    = "[\\p{L}\\p{M}0-9!#$%&'*+/=?^_`{|}~×•●-]"
	emailDot     = `(?:\.|\[\.\]|\(dot\))`
	emailAt      = `(?:@|\[at\]|\(at\)|\[@\])`
	emailDomain  = `[\p{L}0-9*×•●-]+`
	websiteLabel = `(?:(?:个人)?(?:主页|网站|博客)["']?[ \t]*[:=]?\s*|(?:personal[_ -]?(?:site|website)|homepage|website|blog)["']?(?:[ \t]*[:=]\s*|\s+))["']?`
	websiteURL   = `((?:https?://(?:\[[a-f0-9:.]+\]|[\p{L}0-9.-]+)|(?:[\p{L}0-9-]+\.)+[\p{L}0-9-]+)(?::[0-9]+)?(?:[/?#][^\s<>"'，。；、！？）⟦⟧]*)?)`
	surname      = `(?:欧阳|司马|上官|诸葛|东方|皇甫|尉迟|公孙|慕容|令狐|司徒|司空|[赵钱孙李周吴郑王冯陈褚卫蒋沈韩杨朱秦尤许何吕施张孔曹严华金魏陶姜谢邹苏潘葛奚范彭鲁韦昌马苗方俞任袁柳鲍史唐费薛雷贺倪汤滕殷罗毕郝邬安常乐于傅齐康伍余元卜顾孟平黄穆萧尹姚邵汪祁毛禹狄米贝明臧成戴宋茅庞熊纪舒屈项祝董梁杜阮蓝席季贾路娄江童颜郭梅盛林钟徐邱骆高夏蔡田樊胡霍凌万卢莫柯管房解应宗丁邓洪包左石崔龚程邢裴陆荣翁段廖易曾沙邬俞叶谭肖贾])`
)

type rule struct {
	pattern  *regexp.Regexp
	category string
	group    int
}

func newRule(category, pattern string, group int) rule {
	return rule{regexp.MustCompile(pattern), category, group}
}

var accountRules = []rule{
	newRule("ACCOUNT", `(?:https?://)?(?:www\.)?(?:github\.com|gitlab\.com|gitee\.com)/([a-z0-9][a-z0-9_.-]*[a-z0-9_-]|[a-z0-9])`, 1),
	newRule("ACCOUNT", `(?:https?://)?([a-z0-9][a-z0-9-]*)\.(?:github\.io|gitlab\.io|netlify\.app|vercel\.app)`, 1),
	newRule("ACCOUNT", `(?:https?://)?[a-z0-9][a-z0-9.-]*\.[a-z]{2,}/(?:~|@|u/|users/)([a-z0-9][a-z0-9_.-]*[a-z0-9_-]|[a-z0-9])`, 1),
	newRule("ACCOUNT", `(?:git@)?(?:github\.com|gitlab\.com|gitee\.com):([a-z0-9][a-z0-9_.-]*[a-z0-9_-]|[a-z0-9])/`, 1),
	newRule("ACCOUNT", websiteLabel+websiteURL, 1),
}

var identityRules = []rule{
	newRule("EMAIL", emailPart+`+(?:`+emailDot+emailPart+`+)*[ \t]*`+emailAt+`[ \t]*(?:`+emailDomain+`(?:[ \t]*`+emailDot+`[ \t]*`+emailDomain+`)+|[*×•●]+(?:`+emailDomain+`)?)`, 0),
	newRule("ID", `(?:`+digitMask+numberSep+`){17}[0-9x*×•●]`, 0),
	newRule("ID", `(?:[0-9*×•●]`+numberSep+`){6}[0-9*×•●]`+numberSep+`[0-9*×•●]`+numberSep+`[01*×•●]`+numberSep+`[0-9*×•●]`+numberSep+`[0-3*×•●]`+numberSep+`(?:[0-9*×•●]`+numberSep+`){3}[0-9*×•●]`, 0),
	newRule("ID", `(?:身份证(?:号码|号)?|证件号(?:码)?|id[_ -]?(?:number|no))["']?[ \t]*[:=][ \t]*["']?([0-9*×•●](?:`+numberSep+digitMask+`){7,24})`, 1),
	newRule("PHONE", `(?:(?:\+86|0086|86)`+numberSep+`)?(?:\((?:1|[*×•●x])`+numberSep+`[3-9*×•●x]`+numberSep+digitMask+`\)|(?:1|[*×•●x])`+numberSep+`[3-9*×•●x]`+numberSep+digitMask+`)`+`(?:`+numberSep+digitMask+`){8}`, 0),
	newRule("PHONE", `(?:(?:\+86|0086|86)`+numberSep+`)?1[3-9][0-9]`+numberSep+`(?:[*×•●x][ \t]*){2,12}[0-9]{2,6}`, 0),
	newRule("PHONE", `\+[1-9](?:`+numberSep+digitMask+`){7,14}`, 0),
	newRule("PHONE", `(?:电话|手机(?:号(?:码)?)?|联系方式|(?:mobile|phone|tel)(?:[_ -]?number)?)["']?[ \t]*[:=][ \t]*["']?(\+?\(?`+digitMask+`(?:`+numberSep+digitMask+`){6,17})`, 1),
	newRule("NAME", surname+`[ \t]*[*×•●]{1,8}`, 0),
	newRule("NAME", `(?:姓名|联系人|应聘者|候选人|面试官|(?:full[_ -]*)?name|contact[_ -]*name)["']?[ \t]*[:=][ \t]*["']?([\p{Han}·]{2,12}|[a-z][a-z'-]*(?:[ .-]+[a-z][a-z'-]*){0,4})`, 1),
	newRule("MEETING", `(?:会议(?:号|编号|id)|meeting[_ -]?(?:id|number))["']?[ \t]*[:=][ \t]*["']?([0-9](?:[ \t-]?[0-9]){5,14})`, 1),
	newRule("MEETING", `(?:https?://)?(?:[a-z0-9.-]+\.)?(?:meeting\.tencent\.com|voovmeeting\.com|zoom\.us|teams\.microsoft\.com|meet\.google\.com|webex\.com)/[^\s<>"'，。；、！？）⟦⟧]+`, 0),
}

var logRules = []rule{
	newRule("SECRET", `(?:api[_ -]?key|(?:access[_ -]?)?token|password|secret|密码|令牌)["']?[ \t]*[:=][ \t]*["']?([^\s"',;，。；}]+)`, 1),
	newRule("SECRET", `\bbearer[ \t]+([a-z0-9._~+/=-]+)`, 1),
}

type literal struct {
	text, category string
}

type rules struct {
	keys     map[string]string
	literals []literal
	names    []rule
	hosts    []rule
}

func buildRules(values map[string]string, options Options) rules {
	r := rules{keys: make(map[string]string)}
	for _, key := range slices.Sorted(maps.Keys(values)) {
		original := values[key]
		value := strings.TrimSpace(normalize(original))
		if value == "" {
			continue
		}
		if r.keys[original] == "" {
			r.keys[original] = key
		}
		switch category := registryCategory(key); category {
		case "NAME":
			r.addName(value)
		case "":
		default:
			r.literals = append(r.literals, literal{value, category})
		}
	}
	for _, name := range options.Names {
		r.addName(strings.TrimSpace(normalize(name)))
	}
	for _, item := range []struct {
		values   []string
		category string
	}{{options.Organizations, "ORG"}, {options.Schools, "SCHOOL"}} {
		for _, value := range item.values {
			if value = strings.TrimSpace(normalize(value)); value != "" {
				r.literals = append(r.literals, literal{value, item.category})
			}
		}
	}
	for _, host := range options.PersonalHosts {
		host = strings.TrimSpace(normalize(host))
		if host != "" {
			r.hosts = append(r.hosts, newRule("ACCOUNT", `(?:https?://)?(?:www\.)?`+regexp.QuoteMeta(host)+`(?::[0-9]+)?(?:[/?#][^\s<>"'，。；、！？）⟦⟧]*)?`, 0))
		}
	}
	return r
}

func registryCategory(key string) string {
	key = strings.ToLower(key)
	key = strings.ReplaceAll(key, "-", "_")
	for _, field := range strings.Split(key, ".") {
		switch {
		case field == "name", field == "full_name", field == "pinyin", strings.HasPrefix(field, "name_"), field == "emergency_contact":
			return "NAME"
		case field == "phone", field == "mobile", field == "telephone", field == "tel", strings.HasPrefix(field, "phone_"), strings.HasSuffix(field, "_phone"):
			return "PHONE"
		case field == "email", strings.HasPrefix(field, "email_"), strings.HasSuffix(field, "_email"):
			return "EMAIL"
		case field == "id_number", field == "id_card", field == "identity_number", strings.HasPrefix(field, "id_number_"):
			return "ID"
		case field == "address", field == "home_address":
			return "ADDRESS"
		case field == "github", field == "github_username", field == "github_url", field == "username", field == "homepage", field == "website", field == "personal_site", field == "personal_url":
			return "ACCOUNT"
		}
	}
	return ""
}

var nameParts = regexp.MustCompile(`[a-z]+|[\p{Han}·]+`)

func (r *rules) addName(value string) {
	if value == "" {
		return
	}
	first, _ := utf8.DecodeRuneInString(value)
	if !unicode.Is(unicode.Han, first) && len([]rune(value)) <= 2 {
		return
	}
	r.literals = append(r.literals, literal{value, "NAME"})
	if unicode.Is(unicode.Han, first) {
		prefix := string(first)
		for _, compound := range strings.Fields("欧阳 司马 上官 诸葛 东方 皇甫 尉迟 公孙 慕容 令狐 司徒 司空") {
			if strings.HasPrefix(value, compound) {
				prefix = compound
				break
			}
		}
		r.names = append(r.names, newRule("NAME", regexp.QuoteMeta(prefix)+`[ \t]*[*×•●]{1,8}`, 0))
		// 登记全名的字符之间可能有排版空白，后面的名字也可能被部分遮盖。
		chars := []rune(value)
		if len(chars) > 1 {
			parts := make([]string, 0, len(chars))
			for i, char := range chars {
				part := regexp.QuoteMeta(string(char))
				if i > 0 && unicode.Is(unicode.Han, char) {
					part = "(?:" + part + "|[*×•●])"
				}
				parts = append(parts, part)
			}
			r.names = append(r.names, newRule("NAME", strings.Join(parts, `[ \t]*`), 0))
		}
	} else {
		parts := nameParts.FindAllString(value, -1)
		if len(parts) > 1 {
			pattern := regexp.QuoteMeta(parts[0])
			for _, part := range parts[1:] {
				pattern += `[ ._'-]*` + regexp.QuoteMeta(part)
			}
			r.names = append(r.names, newRule("NAME", pattern, 0))
		}
	}
}

type match struct {
	span
	category string
}

func (r rules) find(text string, accountsOnly, log bool, names ...*regexp.Regexp) []match {
	normalized, starts, ends := normalizePositions(text)
	var matches []match
	for _, name := range names {
		for _, pos := range name.FindAllStringIndex(text, -1) {
			matches = append(matches, match{span{pos[0], pos[1]}, "NAME"})
		}
	}
	find := func(rules []rule) {
		for _, rule := range rules {
			for _, indices := range rule.pattern.FindAllStringSubmatchIndex(normalized, -1) {
				start, end := indices[rule.group*2], indices[rule.group*2+1]
				if validMatch(normalized, indices[0], indices[1], start, end, rule.category) {
					matches = append(matches, match{span{starts[start], ends[end]}, rule.category})
				}
			}
		}
	}
	find(accountRules)
	find(r.hosts)
	if !accountsOnly {
		find(identityRules)
		find(r.names)
	}
	if log {
		find(logRules)
	}
	for _, value := range r.literals {
		if accountsOnly && value.category != "ACCOUNT" {
			continue
		}
		for offset := 0; offset < len(normalized); {
			index := strings.Index(normalized[offset:], value.text)
			if index == -1 {
				break
			}
			start := offset + index
			end := start + len(value.text)
			if literalBoundary(normalized, start, end) {
				matches = append(matches, match{span{starts[start], ends[end]}, value.category})
			}
			offset = end
		}
	}
	return mergeMatches(text, matches)
}

func validMatch(text string, wholeStart, wholeEnd, start, end int, category string) bool {
	switch category {
	case "PHONE", "ID", "MEETING":
		if category == "MEETING" && start == wholeStart {
			return literalBoundary(text, start, end)
		}
		if start == wholeStart && !literalBoundary(text, start, end) {
			return false
		}
		count, masks := 0, 0
		for _, r := range text[start:end] {
			switch {
			case r >= '0' && r <= '9':
				count++
			case strings.ContainsRune("*×•●x", r):
				masks++
			}
		}
		return count >= 3 || start > wholeStart && masks >= 4
	case "ACCOUNT":
		first, _ := utf8.DecodeLastRuneInString(text[:wholeStart])
		last, _ := utf8.DecodeRuneInString(text[wholeEnd:])
		return !wordRune(first) && first != '.' && first != '-' && first != '@' && !wordRune(last) && last != '-'
	case "NAME":
		return end-start > 2 && literalBoundary(text, start, end)
	default:
		return true
	}
}

func literalBoundary(text string, start, end int) bool {
	first, _ := utf8.DecodeRuneInString(text[start:end])
	before, _ := utf8.DecodeLastRuneInString(text[:start])
	last, _ := utf8.DecodeLastRuneInString(text[start:end])
	after, _ := utf8.DecodeRuneInString(text[end:])
	return !(wordRune(first) && wordRune(before) || wordRune(last) && wordRune(after))
}

func wordRune(r rune) bool {
	return r == '_' || unicode.IsDigit(r) || unicode.IsMark(r) ||
		unicode.IsLetter(r) && !unicode.Is(unicode.Han, r)
}

func mergeMatches(text string, matches []match) []match {
	slices.SortFunc(matches, func(a, b match) int {
		if a.start != b.start {
			return cmp.Compare(a.start, b.start)
		}
		if a.end != b.end {
			return cmp.Compare(b.end, a.end)
		}
		if isPublic(a.category) != isPublic(b.category) {
			if isPublic(a.category) {
				return 1
			}
			return -1
		}
		return cmp.Compare(a.category, b.category)
	})
	tokens := tokenSpans(text)
	var merged []match
	for _, item := range matches {
		for len(tokens) > 0 && tokens[0].end <= item.start {
			tokens = tokens[1:]
		}
		// 只保护格式完整的占位符，避免伪造括号绕过识别。
		blocked := false
		for _, token := range tokens {
			if token.start >= item.end {
				break
			}
			if tokenPattern.MatchString(text[token.start:token.end]) {
				blocked = true
				break
			}
		}
		if blocked {
			continue
		}
		if len(merged) == 0 || item.start >= merged[len(merged)-1].end {
			merged = append(merged, item)
			continue
		}
		last := &merged[len(merged)-1]
		last.end = max(last.end, item.end)
		if isPublic(last.category) && !isPublic(item.category) {
			last.category = item.category
		}
	}
	return merged
}

func normalize(text string) string {
	return strings.Map(normalRune, text)
}

func normalizePositions(text string) (string, []int, []int) {
	var out strings.Builder
	out.Grow(len(text))
	starts := make([]int, 0, len(text)+1)
	ends := make([]int, 1, len(text)+1)
	for pos, r := range text {
		folded := normalRune(r)
		_, originalSize := utf8.DecodeRuneInString(text[pos:])
		if folded < 0 {
			if unicode.IsMark(r) && len(ends) > 1 {
				ends[len(ends)-1] = pos + originalSize
			}
			continue
		}
		length, _ := out.WriteRune(folded)
		for i := 0; i < length; i++ {
			starts = append(starts, pos)
			ends = append(ends, pos+originalSize)
		}
	}
	return out.String(), starts, ends
}

func normalRune(r rune) rune {
	if r >= '！' && r <= '～' {
		r -= '！' - '!'
	}
	switch r {
	case '\u200b', '\u200c', '\u200d', '\u2060', '\ufeff', '\u0300', '\u0301', '\u0304', '\u0308', '\u030c':
		return -1
	case '‐', '‑', '‒', '–', '—', '−':
		return '-'
	case '｡', '﹒':
		return '.'
	case '﹡', '∗', '＊', '✱':
		return '*'
	}
	if r != '\n' && r != '\r' && unicode.IsSpace(r) {
		return ' '
	}
	r = unicode.ToLower(r)
	if r < utf8.RuneSelf {
		return r
	}
	if unicode.IsDigit(r) {
		for _, interval := range unicode.Digit.R16 {
			if uint32(interval.Lo) <= uint32(r) && uint32(r) <= uint32(interval.Hi) {
				return '0' + (r-rune(interval.Lo))/rune(interval.Stride)%10
			}
		}
		for _, interval := range unicode.Digit.R32 {
			if interval.Lo <= uint32(r) && uint32(r) <= interval.Hi {
				return '0' + (r-rune(interval.Lo))/rune(interval.Stride)%10
			}
		}
	}
	for _, family := range []struct {
		letters string
		base    rune
	}{{"āáǎà", 'a'}, {"ēéěè", 'e'}, {"īíǐì", 'i'}, {"ōóǒò", 'o'}, {"ūúǔùüǖǘǚǜ", 'u'}} {
		if strings.ContainsRune(family.letters, r) {
			return family.base
		}
	}
	return r
}
