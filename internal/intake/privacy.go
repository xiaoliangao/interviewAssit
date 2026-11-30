package intake

import (
	"context"
	"errors"
	"net/mail"
	"regexp"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"

	"cv/internal/llm/redact"
	"cv/internal/profile"
)

var (
	hanName       = regexp.MustCompile(`^\p{Han}{2,4}$`)
	englishName   = regexp.MustCompile(`(?i)^[a-z][a-z'-]*(?:[ \t]+[a-z][a-z'-]*){1,2}$`)
	labeledName   = regexp.MustCompile(`(?i)(?:姓名|(?:^|[\n\r])\s*(?:full name|name))[ \t　]*[：:][ \t　]*(\p{Han}{2,12}(?:·\p{Han}{1,12})?|[a-z][a-z'-]*(?:[ \t]+[a-z][a-z'-]*){0,2})`)
	urlPattern    = regexp.MustCompile(`(?i)(?:https?://|www\.|ｈｔｔｐｓ?：／／|ｗｗｗ．)[^\s<>\x22'，。；、！？）⟦⟧]+`)
	tokenText     = regexp.MustCompile(`⟦[A-Z][A-Z0-9]*_[1-9][0-9]*⟧$`)
	identityToken = regexp.MustCompile(`⟦(?:NAME|PHONE|EMAIL|ID|ADDRESS|ACCOUNT|MEETING)_[1-9][0-9]*⟧`)
	phonePattern  = regexp.MustCompile(`(?:^|[^+0-9A-Za-z])((?:(?:\+86|0086|86)[ .-]*)?(?:1[3-9][0-9]|\(1[3-9][0-9]\))[ .-]*[0-9]{4}[ .-]*[0-9]{4})(?:$|[^0-9A-Za-z])`)
	emailPattern  = regexp.MustCompile(`(?i)[a-z0-9!#$%&'*+/=?^_{|}~\x60-]+(?:\.[a-z0-9!#$%&'*+/=?^_{|}~\x60-]+)*@[a-z0-9-]+(?:\.[a-z0-9-]+)+`)
	educationKey  = regexp.MustCompile(`^edu\[(0|[1-9][0-9]*)\]\.([a-z]+)$`)
)

func candidateNames(body string) []string {
	var names []string
	for _, m := range labeledName.FindAllStringSubmatch(body, -1) {
		names = append(names, m[1])
	}
	headings := "个人简历 简历模板 个人资料 个人信息 基本信息 教育经历 教育背景 工作经历 实习经历 项目经历 专业技能 荣誉奖项 求职简历 求职意向 curriculum_vitae personal_resume professional_summary"
	for line := range strings.Lines(body) {
		line = strings.TrimSpace(strings.Trim(strings.TrimSpace(line), "#*"))
		if line == "" {
			continue
		}
		var heading bool
		for word := range strings.FieldsSeq(headings) {
			if strings.EqualFold(line, strings.ReplaceAll(word, "_", " ")) {
				heading = true
				break
			}
		}
		if heading {
			continue
		}
		if hanName.MatchString(line) || englishName.MatchString(strings.Map(narrowRune, line)) {
			names = append(names, line)
		}
		break
	}
	return names
}

func (s *Service) importNames(ctx context.Context, text string) ([]string, error) {
	names := candidateNames(text)
	values, err := s.deps.Registry.Values(ctx)
	if err != nil {
		return nil, errors.New("无法读取登记资料")
	}
	for _, key := range []string{"profile.name", "profile.name_pinyin", "name"} {
		if value := strings.TrimSpace(values[key]); value != "" && nameVariant(value).MatchString(text) {
			names = append(names, value)
		}
	}
	return names, nil
}

func nameVariant(name string) *regexp.Regexp {
	var pattern strings.Builder
	pattern.WriteString("(?i)")
	for _, r := range strings.TrimSpace(name) {
		if unicode.IsSpace(r) {
			pattern.WriteString("[ \t　]+")
		} else if r >= '!' && r <= '~' {
			pattern.WriteString("(?:" + regexp.QuoteMeta(string(r)) + "|" + regexp.QuoteMeta(string(r+'！'-'!')) + ")")
		} else {
			pattern.WriteString(regexp.QuoteMeta(string(r)))
		}
	}
	return regexp.MustCompile(pattern.String())
}

func maskImport(ctx context.Context, session *redact.Session, text string, names []string, extra []*regexp.Regexp) (string, error) {
	tokens := make(map[string]string)
	var maskErr error
	mask := func(value, label, fallback string) string {
		if token, ok := tokens[value]; ok {
			return token
		}
		labeled, err := session.Mask(ctx, label+value)
		if err != nil {
			maskErr = err
			return fallback
		}
		token := tokenText.FindString(labeled)
		actual, err := session.Restore(token)
		if err != nil || token == "" || actual != value {
			token = fallback
		}
		tokens[value] = token
		return token
	}
	for _, pattern := range extra {
		text = pattern.ReplaceAllString(text, "[登记字段已隐藏]")
	}
	text = urlPattern.ReplaceAllStringFunc(text, func(url string) string {
		return mask(url, "个人网站: ", "[网址已隐藏]")
	})
	for _, name := range names {
		text = nameVariant(name).ReplaceAllStringFunc(text, func(name string) string {
			return mask(name, "姓名: ", "[姓名已隐藏]")
		})
	}
	if maskErr != nil {
		return "", maskErr
	}
	return session.Mask(ctx, text)
}

// HasPrivateText 供访谈使用，避免工具参数把个人信息写进经历。
func HasPrivateText(text string) bool {
	return identityToken.MatchString(text) || urlPattern.MatchString(text) || redact.MaskForLog(text) != text
}

func registryField(key string) (profile.RegistryField, int, bool) {
	normalized, index := key, -1
	if match := educationKey.FindStringSubmatch(key); match != nil {
		number, err := strconv.ParseInt(match[1], 10, 31)
		if err != nil {
			return profile.RegistryField{}, 0, false
		}
		index = int(number)
		normalized = "edu[]." + match[2]
	}
	for _, def := range profile.RegistryFields {
		if def.Key == normalized {
			return def, index, true
		}
	}
	return profile.RegistryField{}, 0, false
}

func displayValue(def profile.RegistryField, value string) string {
	if !def.Identity {
		return value
	}
	switch def.Key {
	case "profile.name", "profile.name_pinyin":
		return "•••"
	case "profile.phone":
		digits := strings.NewReplacer(" ", "", "-", "", "(", "", ")", "").Replace(value)
		if len(digits) == 14 {
			digits = strings.TrimPrefix(digits, "+86")
		} else if len(digits) == 13 {
			digits = strings.TrimPrefix(digits, "86")
		}
		if len(digits) == 11 && digits[0] == '1' && strings.Trim(digits, "0123456789") == "" {
			return digits[:3] + " **** " + digits[7:]
		}
	case "profile.email":
		address, err := mail.ParseAddress(value)
		if err == nil && address.Address == value {
			if at := strings.LastIndexByte(value, '@'); at > 0 {
				return "****" + value[at:]
			}
		}
	}
	return strings.Repeat("•", utf8.RuneCountInString(value))
}

func contacts(text string) (phone, email string) {
	// 全角字符转成半角以后，原文的字节边界仍然可由对应的 rune 找到。
	var ascii strings.Builder
	var origins []int
	for at, r := range text {
		next := commonRune(r)
		if next == '　' {
			next = ' '
		}
		for range utf8.RuneLen(next) {
			origins = append(origins, at)
		}
		ascii.WriteRune(next)
	}
	origins = append(origins, len(text))
	if found := phonePattern.FindStringSubmatchIndex(ascii.String()); found != nil {
		phone = text[origins[found[2]]:origins[found[3]]]
	}
	if found := emailPattern.FindStringIndex(ascii.String()); found != nil {
		email = text[origins[found[0]]:origins[found[1]]]
	}
	return phone, email
}
