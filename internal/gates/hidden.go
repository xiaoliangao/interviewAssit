package gates

import (
	"html"
	"regexp"
	"strconv"
	"strings"

	nethtml "golang.org/x/net/html"

	"cv/internal/apply"
)

type htmlStyle struct {
	tag              string
	displayHidden    bool
	visibilityHidden bool
	zeroFont         bool
	foreground       string
	background       string
	ignore           bool
}

var zeroCSSNumber = regexp.MustCompile(`^[-+]?(?:0+(?:\.0+)?|\.0+)(?:[a-z]+|%)?$`)
var cssComment = regexp.MustCompile(`(?s)/\*.*?\*/`)
var rgbColor = regexp.MustCompile(`^rgba?\(\s*([0-9]{1,3})\s*,\s*([0-9]{1,3})\s*,\s*([0-9]{1,3})(?:\s*,\s*1(?:\.0+)?)?\s*\)`)
var charReference = regexp.MustCompile(`&(?:#[0-9]+|#[xX][0-9a-fA-F]+|[A-Za-z][A-Za-z0-9]+);?`)

var simpleColors = map[string]string{
	"black": "#000000", "white": "#ffffff", "red": "#ff0000", "blue": "#0000ff", "green": "#008000",
	"gray": "#808080", "grey": "#808080", "silver": "#c0c0c0", "yellow": "#ffff00", "navy": "#000080",
}

func (*Text) HiddenText(rawHTML string) []apply.Finding {
	d := newDocument(rawHTML, false)
	var findings []apply.Finding
	for i, r := range rawHTML {
		if detail := hiddenRune(r); detail != "" {
			_, size := nextRune(rawHTML[i:])
			findings = append(findings, d.finding(span{i, i + size}, apply.GateHiddenText, detail))
		}
	}
	for _, pos := range charReference.FindAllStringIndex(rawHTML, -1) {
		token := rawHTML[pos[0]:pos[1]]
		decoded := html.UnescapeString(token)
		if decoded == token {
			continue
		}
		for _, r := range decoded {
			if detail := hiddenRune(r); detail != "" {
				findings = append(findings, d.finding(span{pos[0], pos[1]}, apply.GateHiddenText, detail))
				break
			}
		}
	}
	findings = append(findings, hiddenElements(d)...)
	sortFindings(findings)
	return findings
}

func hiddenRune(r rune) string {
	switch {
	case r >= 0xE0000 && r <= 0xE007F:
		return "岗位描述含有不可见的 Unicode 标签字符。"
	case r == 0x061C || r == 0x200E || r == 0x200F || r >= 0x202A && r <= 0x202E || r >= 0x2066 && r <= 0x2069:
		return "岗位描述含有双向文本控制符。"
	case r == 0x00AD || r == 0x034F || r == 0x180E || r >= 0x200B && r <= 0x200D ||
		r >= 0x2060 && r <= 0x2064 || r == 0xFEFF:
		return "岗位描述含有不可见的零宽字符。"
	}
	return ""
}

func hiddenElements(d document) []apply.Finding {
	z := nethtml.NewTokenizer(strings.NewReader(d.text))
	stack := []htmlStyle{{tag: "", foreground: "#000000", background: "#ffffff"}}
	var findings []apply.Finding
	offset := 0
	for kind := z.Next(); kind != nethtml.ErrorToken; kind = z.Next() {
		raw := string(z.Raw())
		start := offset
		offset += len(raw)
		current := stack[len(stack)-1]
		switch kind {
		case nethtml.StartTagToken, nethtml.SelfClosingTagToken:
			tag := z.Token()
			if kind == nethtml.StartTagToken && !voidTag(tag.Data) {
				stack = append(stack, styleFor(current, tag))
			}
		case nethtml.EndTagToken:
			tag := z.Token()
			for i := len(stack) - 1; i > 0; i-- {
				if stack[i].tag == tag.Data {
					stack = stack[:i]
					break
				}
			}
		case nethtml.TextToken:
			if current.ignore || strings.TrimSpace(html.UnescapeString(raw)) == "" {
				continue
			}
			if reason := current.hiddenReason(); reason != "" {
				left := len(raw) - len(strings.TrimLeft(raw, " \t\r\n"))
				right := len(strings.TrimRight(raw, " \t\r\n"))
				findings = append(findings, d.finding(span{start + left, start + right}, apply.GateHiddenText, reason))
			}
		}
	}
	return findings
}

func voidTag(tag string) bool {
	switch tag {
	case "area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr":
		return true
	}
	return false
}

func styleFor(parent htmlStyle, t nethtml.Token) htmlStyle {
	style := parent
	style.tag = t.Data
	switch t.Data {
	case "script", "style", "head":
		style.ignore = true
	case "template", "noscript":
		style.displayHidden = true
	}
	// 背景透明时显示祖先的底色，字号和可见性则允许后代显式覆盖。
	var css string
	for _, attr := range t.Attr {
		switch attr.Key {
		case "hidden":
			style.displayHidden = true
		case "style":
			css = attr.Val
		case "size":
			if t.Data == "font" && zeroCSSNumber.MatchString(strings.TrimSpace(attr.Val)) {
				style.zeroFont = true
			}
		case "color":
			if t.Data == "font" {
				style.foreground = cssColor(attr.Val)
			}
		case "bgcolor":
			if color := cssColor(attr.Val); color != "" && color != "transparent" {
				style.background = color
			}
		}
	}
	if css != "" {
		style.applyCSS(css)
	}
	return style
}

func (style *htmlStyle) applyCSS(css string) {
	styles := make(map[string]string)
	important := make(map[string]bool)
	for _, part := range strings.Split(cssComment.ReplaceAllString(strings.ToLower(css), ""), ";") {
		prop, value, ok := strings.Cut(part, ":")
		if !ok {
			continue
		}
		prop = strings.TrimSpace(prop)
		value, priority, _ := strings.Cut(value, "!")
		isImportant := strings.TrimSpace(priority) == "important"
		if important[prop] && !isImportant {
			continue
		}
		styles[prop], important[prop] = strings.TrimSpace(value), isImportant
	}
	style.displayHidden = style.displayHidden || styles["display"] == "none" || zeroCSSNumber.MatchString(styles["opacity"])
	switch styles["visibility"] {
	case "hidden", "collapse":
		style.visibilityHidden = true
	case "visible":
		style.visibilityHidden = false
	}
	if size := styles["font-size"]; size != "" && size != "inherit" && size != "unset" {
		style.zeroFont = zeroCSSNumber.MatchString(size) || style.zeroFont && strings.HasSuffix(size, "em") && !strings.HasSuffix(size, "rem") ||
			style.zeroFont && strings.HasSuffix(size, "%")
	}
	if color := styles["color"]; color != "" && color != "inherit" && color != "currentcolor" && color != "unset" {
		style.foreground = cssColor(color)
	}
	for _, property := range []string{"background", "background-color"} {
		if color := cssColor(styles[property]); color != "" && color != "transparent" {
			style.background = color
		}
	}
}

func cssColor(value string) string {
	value = strings.ToLower(strings.TrimSpace(value))
	if match := rgbColor.FindStringSubmatch(value); match != nil {
		var components strings.Builder
		components.WriteByte('#')
		for _, raw := range match[1:] {
			part, err := strconv.ParseUint(raw, 10, 8)
			if err != nil {
				return ""
			}
			hex := strconv.FormatUint(part, 16)
			if len(hex) == 1 {
				components.WriteByte('0')
			}
			components.WriteString(hex)
		}
		return components.String()
	}
	if fields := strings.Fields(value); len(fields) > 0 {
		value = fields[0]
	}
	if color := simpleColors[value]; color != "" {
		return color
	}
	if value == "transparent" {
		return value
	}
	if !strings.HasPrefix(value, "#") {
		return ""
	}
	switch len(value) {
	case 4:
		if _, err := strconv.ParseUint(value[1:], 16, 12); err == nil {
			return "#" + strings.Repeat(value[1:2], 2) + strings.Repeat(value[2:3], 2) + strings.Repeat(value[3:4], 2)
		}
	case 7:
		if _, err := strconv.ParseUint(value[1:], 16, 24); err == nil {
			return value
		}
	}
	return ""
}

func (style htmlStyle) hiddenReason() string {
	switch {
	case style.displayHidden:
		return "这段岗位文字所在的元素已隐藏。"
	case style.visibilityHidden:
		return "这段岗位文字的可见性设为隐藏。"
	case style.zeroFont:
		return "这段岗位文字的字号为零。"
	case style.foreground == "transparent" || style.foreground != "" && style.foreground == style.background:
		return "这段岗位文字透明或与背景颜色相同。"
	}
	return ""
}
