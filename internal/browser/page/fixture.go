package page

import (
	"bytes"
	"context"
	"crypto/rand"
	"regexp"
	"strings"

	"cv/internal/browser"
	"cv/internal/llm/redact"
	"cv/internal/secrets"

	"golang.org/x/net/html"
)

// FixtureReport 只记录清除的表单值数和替换次数。
type FixtureReport struct {
	FormValues   int            `json:"form_values"`
	Replacements map[string]int `json:"replacements"`
}

type fixtureEntries map[string]redact.Entry

func (e fixtureEntries) Load(context.Context, redact.Scope) ([]redact.Entry, error) {
	return nil, nil
}

func (e fixtureEntries) Save(_ context.Context, _ redact.Scope, entry redact.Entry) error {
	e[entry.Token] = entry
	return nil
}

var placeholder = regexp.MustCompile(`⟦[A-Z][A-Z0-9]*_[1-9][0-9]*⟧`)

func (t *Tools) CaptureFixture(ctx context.Context, p browser.Page) ([]byte, FixtureReport, error) {
	if err := t.wait(ctx, p); err != nil {
		return nil, FixtureReport{}, err
	}
	values, err := t.values(ctx)
	if err != nil {
		return nil, FixtureReport{}, err
	}
	var captured struct {
		HTML       string `json:"html"`
		FormValues int    `json:"formValues"`
	}
	if err := t.run(ctx, p, "", "capture", nil, &captured); err != nil {
		return nil, FixtureReport{}, err
	}
	var key [32]byte
	if _, err := rand.Read(key[:]); err != nil {
		return nil, FixtureReport{}, err
	}
	sealer, err := secrets.NewSealer(key[:])
	if err != nil {
		return nil, FixtureReport{}, err
	}
	entries := make(fixtureEntries)
	session, err := redact.Open(ctx, redact.Scope{Kind: redact.ScopeTask}, entries, registryMap(values), sealer, redact.Options{})
	if err != nil {
		return nil, FixtureReport{}, err
	}
	exact, err := literalValues(values)
	if err != nil {
		return nil, FixtureReport{}, err
	}
	report := FixtureReport{FormValues: captured.FormValues, Replacements: make(map[string]int)}
	mask := func(text string) (string, error) {
		text = placeholder.ReplaceAllString(text, "[原页面占位符]")
		if exact != nil {
			text = exact.ReplaceAllStringFunc(text, func(string) string {
				report.Replacements["REGISTRY"]++
				return "⟦REGISTRY_1⟧"
			})
		}
		masked, err := session.Mask(ctx, text)
		if err != nil {
			return "", err
		}
		return placeholder.ReplaceAllStringFunc(masked, func(token string) string {
			if entry, found := entries[token]; found {
				report.Replacements[entry.Category]++
			}
			return token
		}), nil
	}
	clean, err := maskFixture(captured.HTML, mask, 0)
	if err != nil {
		return nil, FixtureReport{}, err
	}
	return []byte(clean), report, nil
}

func maskFixture(source string, mask func(string) (string, error), frameDepth int) (string, error) {
	doc, err := html.Parse(strings.NewReader(source))
	if err != nil {
		return "", err
	}
	var walk func(*html.Node) error
	walk = func(node *html.Node) error {
		if node.Type == html.TextNode {
			node.Data, err = mask(node.Data)
			return err
		}
		for i := range node.Attr {
			attr := &node.Attr[i]
			switch {
			case node.Data == "meta" && (attr.Key == "content" || attr.Key == "http-equiv" || attr.Key == "charset"):
				// 这些属性由捕获脚本生成，不能把夹具的 CSP 当成网页内容。
				continue
			case node.Data == "iframe" && attr.Key == "srcdoc" && frameDepth < 5:
				attr.Val, err = maskFixture(attr.Val, mask, frameDepth+1)
			default:
				attr.Val, err = mask(attr.Val)
			}
			if err != nil {
				return err
			}
		}
		for child := node.FirstChild; child != nil; {
			next := child.NextSibling
			if child.Type == html.CommentNode || child.Type == html.ElementNode && child.Data == "script" {
				node.RemoveChild(child)
			} else if err := walk(child); err != nil {
				return err
			}
			child = next
		}
		return nil
	}
	if err := walk(doc); err != nil {
		return "", err
	}
	var out bytes.Buffer
	err = html.Render(&out, doc)
	return out.String(), err
}
