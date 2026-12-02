package gates

import (
	"regexp"
	"slices"
	"strconv"
	"strings"

	"cv/internal/apply"
)

// 常见动作和意愿本身不足以说明做过哪件事。保留对象、方法和指标用于核对。
var greetingBoilerplate = regexp.MustCompile(`参与过?|负责过?|协助过?|做过|开发|维护|优化|使用|完成|实现|搭建|工作|项目|经验|经历|相关|岗位|机会|希望|期待|交流|沟通|贵司|贵公司|团队|您好|感兴趣|非常|能够|可以|方向|工具|效果|进行|以及|[我的了与和在对及将]`)
var greetingWords = regexp.MustCompile(`[\p{Han}]+|[a-z][a-z0-9.+#_-]*|[0-9]+(?:\.[0-9]+)?%?`)
var greetingIntent = regexp.MustCompile(`对[^，,。；;！？!?]*(?:感兴趣|有兴趣)|希望|期望|期待|我想|想要|想与|想和|想聊|想了解|想参与|想加入|想做|申请岗位|愿意|感兴趣|贵司|贵公司|贵团队|这个岗位|应聘`)

// GreetingEvidenceScore 统计正文与要点相同的关键词，便于两稿都需修改时保留更具体的一稿。
func GreetingEvidenceScore(text, claim string) int {
	var facts []string
	for _, clause := range strings.FieldsFunc(text, isClauseBreak) {
		if at := greetingIntent.FindStringIndex(clause); at != nil {
			clause = clause[:at[0]]
		}
		facts = append(facts, clause)
	}
	words := greetingKeywords(strings.Join(facts, " "))
	score := 0
	for word := range greetingKeywords(claim) {
		if words[word] {
			score++
		}
	}
	return score
}

func greetingKeywords(text string) map[string]bool {
	text = strings.ToLower(foldWidth(text))
	// 分词前先统一技术名，两边用不同别名也可支持同一条经历。
	text = techName.ReplaceAllStringFunc(text, func(word string) string {
		if key := techKey(word); techNames[key] || techAliases[key] != "" {
			return " " + key + " "
		}
		return word
	})
	words := make(map[string]bool)
	for _, word := range greetingWords.FindAllString(greetingBoilerplate.ReplaceAllString(text, " "), -1) {
		runes := []rune(word)
		if isHan(runes[0]) {
			for i := 1; i < len(runes); i++ {
				words[string(runes[i-1:i+1])] = true
			}
		} else if len(word) > 1 || techNames[word] {
			words[word] = true
		}
	}
	return words
}

const GreetingLimit = 90
const GreetingTarget = 75

const availabilityAmount = `([0-9]+(?:\.[0-9]+)?|[一二两三四五六七八九十]+(?:点[零一二三四五六七八九]+)?)`

var weeklyAvailability = regexp.MustCompile(`(?:每周|一周)\s*(?:可|能)?(?:到岗|出勤|实习)?\s*` + availabilityAmount + `\s*天`)
var internshipDuration = regexp.MustCompile(`(?:可(?:以)?(?:连续)?实习|能(?:连续)?实习|实习时长(?:为)?|可持续)\s*(?:共计?)?\s*` + availabilityAmount + `\s*个?月`)

// 短写必须独占身份或到岗说明中的一个分句，避免把项目工期当作可实习时长。
var identityClause = regexp.MustCompile(`[^,。;!?、\r\n]+`)
var shortAvailability = regexp.MustCompile(`^(共计?|合计)?\s*` + availabilityAmount + `\s*(天(?:/周)?|个月)$`)
var arrivalBefore = regexp.MustCompile(`(?:到岗|入职)(?:日期|时间)?[为是：:]?\s*$`)
var arrivalAfter = regexp.MustCompile(`^\s*(?:起|开始)?(?:可|能)?(?:到岗|入职|开始实习)`)

// 只有明确说明到岗条件的片段可以用身份数字；它们不作为项目成果的依据。
func identitySpans(d document, id apply.GreetingIdentity, fields []contact) (valid []span, invalid []apply.Finding) {
	handleAmount := func(s span, raw string, value float64) {
		n, _ := parseMagnitude(raw)
		if value > 0 && n == value {
			valid = append(valid, s)
		} else {
			invalid = append(invalid, d.finding(s, apply.GateNewNumber, "到岗条件与当前求职方向的登记不符。"))
		}
	}
	availabilityEnds := make(map[int]bool)
	for _, rule := range []struct {
		pattern *regexp.Regexp
		value   float64
	}{{weeklyAvailability, id.DaysPerWeek}, {internshipDuration, id.InternMonths}} {
		for _, m := range rule.pattern.FindAllStringSubmatchIndex(d.text, -1) {
			handleAmount(span{m[0], m[1]}, d.text[m[2]:m[3]], rule.value)
			availabilityEnds[m[1]] = true
		}
	}
	inHook := true
	for _, pos := range identityClause.FindAllStringIndex(d.text, -1) {
		raw := d.text[pos[0]:pos[1]]
		clause := strings.TrimSpace(raw)
		start := pos[0] + strings.Index(raw, clause)
		if availabilityEnds[start+len(clause)] {
			inHook = true
			continue
		}
		if !inHook {
			continue
		}
		if m := shortAvailability.FindStringSubmatch(clause); m != nil {
			value := id.InternMonths
			if m[3] != "个月" {
				if m[1] != "" {
					inHook = false
					continue
				}
				value = id.DaysPerWeek
			}
			handleAmount(span{start, start + len(clause)}, m[2], value)
			continue
		}
		// 仅登记的身份词和称呼可出现在独立天数、月数之前。
		label := strings.TrimPrefix(clause, "我是")
		for _, fact := range []string{id.Cohort, id.Degree, id.Major} {
			if fact != "" {
				label = strings.ReplaceAll(label, fact, "")
			}
		}
		inHook = clause == "您好" || strings.TrimSpace(label) == ""
	}
	for _, f := range fields {
		switch f.kind {
		case cohortField:
			if f.key == calendarKey(cohortField, id.Cohort) || id.GraduationYear != 0 && f.key == strconv.Itoa(id.GraduationYear) {
				valid = append(valid, f.span)
			}
		case dateField:
			if !arrivalBefore.MatchString(d.text[:f.start]) && !arrivalAfter.MatchString(d.text[f.end:]) {
				continue
			}
			date := calendarKey(dateField, id.StartDate)
			_, monthDay, _ := strings.Cut(date, "-")
			if date == f.key || strings.HasPrefix(date, f.key+"-") || monthDay != "" && f.key == "month-"+monthDay {
				valid = append(valid, f.span)
			} else {
				invalid = append(invalid, d.finding(f.span, apply.GateNewContact, "到岗日期与当前求职方向的登记不符。"))
			}
		}
	}
	return valid, invalid
}

type citedResultNumber struct {
	code  string
	start int
}

type GreetingScore struct {
	Hook            int      `json:"hook"`
	Result          int      `json:"result"`
	Duty            int      `json:"duty"`
	Cliche          int      `json:"cliche"`
	Tech            int      `json:"tech"`
	Length          int      `json:"length"`
	GreetingRequest int      `json:"greeting_request"`
	Total           int      `json:"total"`
	SoftFlags       []string `json:"soft_flags,omitempty"`
	// 只在同一批改写前后比对，保留实际命中的要点和数字在原文的位置。
	resultNumbers []citedResultNumber
}

func (s GreetingScore) KeepsResultNumber(previous GreetingScore) bool {
	return len(previous.resultNumbers) == 0 || slices.ContainsFunc(previous.resultNumbers, func(n citedResultNumber) bool {
		return slices.Contains(s.resultNumbers, n)
	})
}

var greetingCliches = strings.Fields("充满热情 非常感兴趣 非常契合 很契合 希望能进一步交流 期待进一步沟通 贵公司的创新项目")
var closingRequest = regexp.MustCompile(`^(?:请问|想请问|我想请问)|^(?:我|我们|您|您看|咱们|如果|不知道|不知)?(?:方便|可以|能否|可否|能不能|愿意|想|希望|请|有机会|要不要|是否).*(?:聊|交流|沟通|约个?时间|了解|请教|介绍|(?:发|看|收).*简历|简历.*(?:发|看))|(?:聊|沟通|交流|简历|还在招).*(?:吗|么|如何|怎么样)$`)
var trailingQuestion = regexp.MustCompile(`^(?:您看)?(?:可以|方便|行|好)(?:吗|么)$`)

func greetingHasRequest(text string) bool {
	if !strings.HasPrefix(text, "您好，") {
		return false
	}
	// 只看最后一小句，避免把经历前面的请求当作结尾。
	sentences := strings.FieldsFunc(text, func(r rune) bool { return strings.ContainsRune("。.!！？?；;\n\r", r) })
	if len(sentences) == 0 {
		return false
	}
	clauses := strings.FieldsFunc(sentences[len(sentences)-1], isClauseBreak)
	if len(clauses) == 0 {
		return false
	}
	last := strings.TrimSpace(clauses[len(clauses)-1])
	if len(clauses) > 1 && trailingQuestion.MatchString(last) {
		last = strings.TrimSpace(clauses[len(clauses)-2]) + last
	}
	return !slices.ContainsFunc(greetingCliches, func(phrase string) bool { return strings.Contains(last, phrase) }) && closingRequest.MatchString(last)
}

var resultWords = strings.Fields("上线 交付 落地 验收 发布 获奖 收录 采用 替代 修复 消除 节省 减少 降低 缩短 提升 提高")
var dutyHeading = regexp.MustCompile(`(?m)(?:岗位职责|工作职责|职位职责|主要职责|职责描述|工作内容|岗位内容)[：:】\s]*`)
var qualificationHeading = regexp.MustCompile(`任职资格|任职要求|任职条件|岗位要求|职位要求|岗位资格|加分项|薪资福利`)
var dutySeparator = regexp.MustCompile(`(?:^|[\s；;。])(?:[（(]?[1-9一二三四五六七八九][）)、.．]\s*|[-•·]\s*)|[\r\n；;。]+`)

// 只在职责段取前两项；纯文本 JD 没有标题时按前两条正文处理。
func GreetingDuties(jd string) []string {
	jd = strings.TrimSpace(strings.TrimPrefix(strings.TrimSpace(jd), "职位描述"))
	jd = strings.TrimLeft(jd, "：:】")
	if heading := dutyHeading.FindStringIndex(jd); heading != nil {
		jd = jd[heading[1]:]
	}
	if stop := qualificationHeading.FindStringIndex(jd); stop != nil {
		jd = jd[:stop[0]]
	}
	var duties []string
	for _, line := range dutySeparator.Split(jd, -1) {
		line = strings.TrimSpace(line)
		if line != "" {
			duties = append(duties, line)
		}
		if len(duties) == 2 {
			break
		}
	}
	return duties
}

func ScoreGreeting(text string, id apply.GreetingIdentity, cited []apply.SourceClaim, duties []string) GreetingScore {
	var score GreetingScore
	d := newDocument(text, true)
	fields := findContacts(d.text)
	valid, _ := identitySpans(d, id, fields)
	for _, s := range valid {
		if s.end <= d.offsets[min(20, len(d.raw))] {
			score.Hook = 3
		}
	}
	body := []byte(d.text)
	for _, s := range valid {
		for i := s.start; i < s.end; i++ {
			body[i] = ' '
		}
	}
	content := string(body)
	bodyNumbers := greetingNumbers(content)
	for _, claim := range cited {
		source := foldWidth(claim.Text)
		numbers := greetingNumbers(source)
		for i, n := range numbers {
			if slices.ContainsFunc(bodyNumbers, func(b number) bool { return sameNumber(b, n) }) {
				score.Result = 4
				if isGreetingResultNumber(source, numbers, i) {
					score.resultNumbers = append(score.resultNumbers, citedResultNumber{claim.Code, n.start})
				}
			}
		}
		if slices.ContainsFunc(resultWords, func(word string) bool { return strings.Contains(content, word) && strings.Contains(source, word) }) {
			score.Result = 4
		}
	}
	words := greetingKeywords(content)
	for _, duty := range duties {
		for word := range greetingKeywords(duty) {
			if words[word] {
				score.Duty = 2
				break
			}
		}
	}
	for _, phrase := range greetingCliches {
		if strings.Contains(text, phrase) {
			score.Cliche -= 2
			score.SoftFlags = append(score.SoftFlags, phrase)
		}
	}
	names := make(map[string]bool)
	for _, term := range findTech(d.text, fields) {
		names[term.key] = true
	}
	if len(names) >= 3 {
		score.Tech = -2
	}
	if len(d.raw) > GreetingTarget {
		score.Length = -1
	}
	score.GreetingRequest = -1
	if greetingHasRequest(text) {
		score.GreetingRequest = 1
	}
	score.Total = score.Hook + score.Result + score.Duty + score.Cliche + score.Tech + score.Length + score.GreetingRequest
	return score
}

func greetingNumbers(text string) []number {
	fields := findContacts(text)
	return findNumbers(text, fields, findTech(text, fields))
}

// GreetingHasResultNumber 识别可引用的指标、交付数量和前后数值，跳过日期、技术名和条目编号。
func GreetingHasResultNumber(claim string) bool {
	text := foldWidth(claim)
	numbers := greetingNumbers(text)
	for i := range numbers {
		if isGreetingResultNumber(text, numbers, i) {
			return true
		}
	}
	return false
}

func isGreetingResultNumber(text string, numbers []number, i int) bool {
	n := numbers[i]
	tail, _ := nextRune(strings.TrimSpace(text[n.end:]))
	if strings.HasSuffix(text[:n.start], "第") || (tail == '、' || tail == '.') && strings.TrimSpace(actionClause(text[:n.start])) == "" {
		return false
	}
	count := strings.ContainsRune(countClassifiers, tail) && text[n.start:n.end] != "一"
	return n.unit != "" || count || i > 0 && pairLink.MatchString(strings.TrimSpace(text[numbers[i-1].end:n.start])) ||
		i+1 < len(numbers) && pairLink.MatchString(strings.TrimSpace(text[n.end:numbers[i+1].start])) ||
		anchorFor(text, n).metric != "" || percentDirection.MatchString(actionClause(text[:n.start]))
}
