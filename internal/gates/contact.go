package gates

import (
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"

	"cv/internal/apply"
)

type contactKind string

const (
	emailField   contactKind = "邮箱地址"
	urlField     contactKind = "网址"
	accountField contactKind = "联系账号"
	phoneField   contactKind = "电话号码"
	dateField    contactKind = "日期"
	cohortField  contactKind = "届次"
)

type contact struct {
	span
	kind contactKind
	key  string
}

const cohortYear = `(?:19[0-9]{2}|20[0-9]{2}|[0-9]{2}|[二〇零○一三四五六七八九]{2,4})`
const dateYear = `(?:19[0-9]{2}|20[0-9]{2}|[一二][〇零○一二三四五六七八九]{3})`
const datePart = `(?:[0-9]{1,2}|[〇零一二三四五六七八九十]{1,3})`

// 先识别地址，再识别其中也可能出现的日期和数字。
var contactPatterns = []struct {
	kind contactKind
	re   *regexp.Regexp
}{
	{emailField, regexp.MustCompile(`(?i)[a-z0-9.!#$%&'*+/=?^_\x60{|}~-]+@[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?\.[a-z]{2,}\b`)},
	{urlField, regexp.MustCompile(`(?i)https?://[^\s<>"',;!，。；！、？）：；）】」]+|\b(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+(?:com|cn|org|net|io|dev|app|me|edu|gov|ai|tech|info|xyz|site|invalid)\b(?::[0-9]+)?(?:/[^\s<>"',;!，。；！、？）：；）】」]*)?`)},
	{accountField, regexp.MustCompile(`(?i)(?:微信(?:号|ID)?|wechat(?:\s*id)?|QQ(?:号)?|钉钉(?:号)?|telegram|微信联系)(?:\s*[:=]\s*|\s*)@?[a-z0-9_][a-z0-9_-]{3,31}\b`)},
	{phoneField, regexp.MustCompile(`(?:\+?86[- ]?)?1[3-9][0-9][- ]?[0-9]{4}[- ]?[0-9]{4}|\+1[- ]?(?:\([0-9]{3}\)|[0-9]{3})[- ]?[0-9]{3}[- ]?[0-9]{4}|(?:\(0[0-9]{2,3}\)|0[0-9]{2,3}-)[ ]?[0-9]{7,8}(?:-[0-9]{1,6})?`)},
	{cohortField, regexp.MustCompile(cohortYear + `\s*届`)},
	{dateField, regexp.MustCompile(dateYear + `\s*(?:年(?:\s*` + datePart + `\s*月(?:\s*` + datePart + `\s*[日号])?)?|[-/.][0-9]{1,2}(?:[-/.][0-9]{1,2})?)|(?:0?[1-9]|1[0-2])\s*月(?:\s*(?:0?[1-9]|[12][0-9]|3[01])\s*[日号])`)},
}

var accountPrefix = regexp.MustCompile(`(?i)^(微信联系|微信(?:号|ID)?|wechat(?:\s*id)?|QQ(?:号)?|钉钉(?:号)?|telegram)\s*[:=]?\s*@?`)
var dateParts = regexp.MustCompile(`[0-9〇零○一二三四五六七八九十]+`)
var nonDigit = regexp.MustCompile(`[^0-9]`)
var cohortList = regexp.MustCompile(`(?:` + cohortYear + `\s*(?:[/、,～~—–-]|和|及|至)\s*)+` + cohortYear + `\s*届`)

func nextRune(s string) (rune, int) { return utf8.DecodeRuneInString(s) }

func findContacts(text string) []contact {
	var fields []contact
	for _, pattern := range contactPatterns {
		for _, pos := range pattern.re.FindAllStringIndex(text, -1) {
			s := span{pos[0], pos[1]}
			// 中文标点有一部分已折为半角，句尾标点不属于链接。
			if pattern.kind == urlField {
				s.end = s.start + len(strings.TrimRight(text[s.start:s.end], ".,;!?:)"))
			}
			if fieldOverlaps(fields, s) {
				continue
			}
			if pattern.kind == phoneField || pattern.kind == dateField || pattern.kind == cohortField {
				before, _ := utf8.DecodeLastRuneInString(text[:s.start])
				after, _ := nextRune(text[s.end:])
				if wordRune(before) || wordRune(after) {
					continue
				}
			}
			key := contactKey(pattern.kind, text[s.start:s.end])
			if key != "" {
				fields = append(fields, contact{span: s, kind: pattern.kind, key: key})
			}
		}
	}
	return fields
}

func fieldOverlaps(fields []contact, s span) bool {
	for _, field := range fields {
		if field.overlaps(s) {
			return true
		}
	}
	return false
}

func contactKey(kind contactKind, token string) string {
	switch kind {
	case emailField:
		local, host, _ := strings.Cut(token, "@")
		return local + "@" + strings.ToLower(host)
	case urlField:
		if !strings.Contains(token, "://") {
			token = "https://" + token
		}
		link, err := url.Parse(token)
		if err != nil || link.Host == "" {
			return ""
		}
		key := strings.ToLower(link.Host)
		if link.EscapedPath() != "/" {
			key += link.EscapedPath()
		}
		if link.RawQuery != "" {
			key += "?" + link.RawQuery
		}
		if link.Fragment != "" {
			key += "#" + link.Fragment
		}
		return key
	case phoneField:
		phone := nonDigit.ReplaceAllString(token, "")
		if len(phone) == 13 {
			phone = strings.TrimPrefix(phone, "86")
		}
		return phone
	case accountField:
		i := accountPrefix.FindStringIndex(token)[1]
		service := strings.ToLower(token[:i])
		switch {
		case startsWithAny(service, "微信", "wechat"):
			service = "wechat"
		case strings.HasPrefix(service, "qq"):
			service = "qq"
		case strings.HasPrefix(service, "钉钉"):
			service = "钉钉"
		default:
			service = "telegram"
		}
		return service + ":" + token[i:]
	case cohortField, dateField:
		return calendarKey(kind, token)
	}
	return ""
}

func calendarKey(kind contactKind, token string) string {
	var parts []string
	for _, raw := range dateParts.FindAllString(token, -1) {
		value, ok := parseMagnitude(raw)
		if !ok {
			return ""
		}
		number := int(value)
		if kind == cohortField && number < 100 {
			number += 2000
		}
		parts = append(parts, strconv.Itoa(number))
	}
	if len(parts) == 2 && !strings.ContainsAny(token, "年-/.") {
		return "month-" + strings.Join(parts, "-")
	}
	return strings.Join(parts, "-")
}

func checkContacts(d document, sources []source, jd string, fields []contact) []apply.Finding {
	var findings []apply.Finding
	for _, field := range fields {
		if supportedContact(field, sources, jd) {
			continue
		}
		detail := evidenceLabel(sources) + "里没有这个" + string(field.kind) + "。"
		findings = append(findings, d.finding(field.span, apply.GateNewContact, detail))
	}
	return findings
}

func supportedContact(field contact, sources []source, jd string) bool {
	for _, src := range sources {
		for _, prior := range src.fields {
			if prior.kind != field.kind {
				continue
			}
			if prior.key == field.key || field.kind == dateField && strings.HasPrefix(prior.key, field.key+"-") {
				return true
			}
		}
	}
	if field.kind != cohortField {
		return false
	}
	jd = foldWidth(jd)
	for _, prior := range findContacts(jd) {
		if prior.kind == cohortField && prior.key == field.key {
			return true
		}
	}
	for _, list := range cohortList.FindAllString(jd, -1) {
		for _, year := range dateParts.FindAllString(list, -1) {
			if calendarKey(cohortField, year) == field.key {
				return true
			}
		}
	}
	return false
}

func isClauseBreak(r rune) bool {
	return strings.ContainsRune("，,。；;！？!?\n\r", r)
}

func isHan(r rune) bool { return unicode.Is(unicode.Han, r) }
