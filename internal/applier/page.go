package applier

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode"

	"cv/internal/browser"
	"cv/internal/browser/page"
	"cv/internal/jobs"
	"cv/internal/llm/redact"

	"golang.org/x/net/publicsuffix"
	"golang.org/x/text/unicode/norm"
)

type domainFence struct {
	mu         sync.Mutex
	allowed    map[string]bool
	blocked    string
	blockedGET string
	testMode   bool
}

func newFence(start string, testMode bool) *domainFence {
	return &domainFence{allowed: map[string]bool{siteDomain(start): true}, testMode: testMode}
}

func siteDomain(raw string) string {
	u, err := url.Parse(raw)
	if err != nil || u.Hostname() == "" {
		return ""
	}
	host := strings.ToLower(strings.TrimSuffix(u.Hostname(), "."))
	switch browser.PlatformOf(raw) {
	case "local":
		return strings.ToLower(u.Host)
	case "moka", "beisen", "feishu":
		// 一个平台的公司共用经验，域名许可仍按租户核对。
		return host
	}
	domain, err := publicsuffix.EffectiveTLDPlusOne(host)
	if err != nil {
		return host
	}
	return domain
}

func (f *domainFence) permit(address string) bool {
	if browser.ValidateURL(address, f.testMode) != nil {
		return false
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.allowed[siteDomain(address)] {
		return true
	}
	f.blocked = address
	return false
}

func (f *domainFence) permitGET(address string) bool {
	if f.permit(address) {
		return true
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.blocked == address {
		f.blockedGET = address
	}
	return false
}

func (f *domainFence) has(address string) bool {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.allowed[siteDomain(address)]
}

func (f *domainFence) pending() string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.blocked
}

func (f *domainFence) approve(host string) (string, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.blocked == "" || siteDomain(f.blocked) != host {
		return "", errors.New("待确认域名已变化，请重新打开确认")
	}
	address := ""
	if f.blockedGET == f.blocked {
		address = f.blocked
	}
	f.allowed[host], f.blocked, f.blockedGET = true, "", ""
	return address, nil
}

type fencedPage struct {
	browser.Page
	fence *domainFence
	tools *page.Tools
}

func (p fencedPage) Frames(ctx context.Context) ([]browser.Frame, error) {
	shown, err := p.visibleFrames(ctx)
	if err == nil || ctx.Err() != nil {
		return shown, err
	}
	// 刚换页时，子文档可能在枚举和求值之间被销毁。重新取得编号后只重读，不重放页面动作。
	return p.visibleFrames(ctx)
}

func (p fencedPage) visibleFrames(ctx context.Context) ([]browser.Frame, error) {
	frames, err := p.Page.Frames(ctx)
	if err != nil {
		return nil, err
	}
	shown := make([]browser.Frame, 0, len(frames))
	for _, frame := range frames {
		if frame.Ref == "" {
			shown = append(shown, frame)
			continue
		}
		if frame.URL == "about:blank" {
			continue
		}
		if frame.URL != "about:srcdoc" && !p.fence.has(frame.URL) && !p.fence.has(frame.Origin) {
			continue
		}
		visible, err := p.tools.ApplyFrameVisible(ctx, p.Page, frame.Ref)
		if err != nil {
			return nil, err
		}
		if visible {
			shown = append(shown, frame)
		}
	}
	return shown, nil
}

func (p fencedPage) Navigate(ctx context.Context, address string) error {
	if !p.fence.permitGET(address) {
		return browser.ErrLeaveSite
	}
	return p.Page.Navigate(ctx, address)
}

func nodes(snap page.Snapshot) []*page.Node {
	var result []*page.Node
	var visit func(*page.Node)
	visit = func(n *page.Node) {
		result = append(result, n)
		for _, child := range n.Children {
			visit(child)
		}
	}
	for _, root := range snap.Roots {
		visit(root)
	}
	return result
}

func nodeRef(list []*page.Node, ref page.ElemRef) *page.Node {
	if ref == "" {
		return nil
	}
	for _, node := range list {
		if node.Ref == ref && !node.Disabled {
			return node
		}
	}
	return nil
}

func label(raw string) string {
	return strings.Join(strings.Fields(strings.ToLower(norm.NFKC.String(raw))), " ")
}

func sameLabel(a, b string) bool { return label(a) == label(b) }

func officialTitle(title, company string) bool {
	title, company = label(title), label(company)
	return company != "" && strings.Contains(title, company) &&
		(strings.Contains(title, "招聘") || strings.Contains(title, "careers") || strings.Contains(title, "招聘官网"))
}

func isNext(name string) bool {
	return slices.Contains([]string{"下一步", "继续下一步", "下页", "next", "next step", "continue", "continue to next step"}, label(name))
}

func isEntry(name string) bool {
	return slices.Contains([]string{"投递", "投递简历", "立即投递", "我要投递", "申请职位", "立即申请", "在线申请", "apply", "apply now", "apply for this job"}, label(name))
}

func isSubmit(name string) bool {
	clean := strings.ReplaceAll(label(name), " ", "")
	if isEntry(name) {
		return true
	}
	return strings.Contains(clean, "提交") || strings.Contains(clean, "完成申请") ||
		strings.Contains(clean, "确认投递") || strings.Contains(clean, "确认申请") ||
		strings.Contains(clean, "submit") || clean == "completeapplication" || clean == "finishapplication"
}

func isAdd(name string) bool {
	n := label(name)
	return strings.Contains(n, "添加") || strings.HasPrefix(n, "add ")
}

func isField(node *page.Node) bool {
	switch node.Role {
	case "textbox", "combobox", "spinbutton", "checkbox", "radio", "switch", "slider":
		return node.Name != ""
	default:
		return false
	}
}

var (
	loginText         = regexp.MustCompile(`(?i)^(?:请(?:先)?\s*)?(?:(?:账号|账户|密码|邮箱|手机)?\s*(?:登录|登入|注册)|sign[ -]in|log[ -]in|register)(?:$|[\s：:！!。，,.])`)
	assessmentText    = regexp.MustCompile(`(?i)^(?:在线测评|开始测评|在线笔试|开始考试|开始笔试|在线考试|online assessment|start (?:the )?(?:assessment|test))(?:$|[\s：:！!。，,.])`)
	verificationField = regexp.MustCompile(`(?i)验证码|滑块验证|短信验证|verification code|security code|captcha`)
	parseText         = regexp.MustCompile(`(?i)正在解析|解析中|正在识别|正在提取|parsing (?:your )?(?:cv|resume)|(?:cv|resume) parsing`)
	salaryText        = regexp.MustCompile(`(?i)薪[资酬]|期望待遇|薪水|(?:salary|compensation|pay)(?:\b|$)`)
	adjustText        = regexp.MustCompile(`(?i)调剂|调配|服从分配|岗位调整|reassign|job transfer|role adjustment|position adjustment`)
	referralText      = regexp.MustCompile(`(?i)内推|推[荐薦]码|referral|invitation code`)
	narrativeText     = regexp.MustCompile(`(?i)自我评价|自我介绍|个人陈述|个人简介|求职动机|申请理由|为什么|项目描述|经历描述|项目亮点|项目概述|self.evaluation|personal statement|why (?:are|this|do)|cover letter|describe your|project description`)
)

func decisionKey(name string) string {
	switch n := label(name); {
	case salaryText.MatchString(n):
		return "decision.salary"
	case adjustText.MatchString(n):
		return "decision.accept_adjust"
	default:
		return ""
	}
}

func checkState(snap page.Snapshot, address string) error {
	var hasForm, login bool
	for _, node := range nodes(snap) {
		if (isField(node) || node.Role == "searchbox") && verificationField.MatchString(node.Name) {
			return &browser.BlockedError{Platform: browser.PlatformOf(address), Kind: "sms", Detail: "表单要求完成验证"}
		}
		switch node.Role {
		case "heading", "dialog", "alertdialog", "button", "link":
			if assessmentText.MatchString(label(node.Name)) {
				return &browser.BlockedError{Platform: browser.PlatformOf(address), Kind: "assessment", Detail: "页面要求完成在线测评"}
			}
			login = login || (node.Role == "heading" || node.Role == "dialog") && loginText.MatchString(label(node.Name))
		case "file":
			hasForm = true
		}
		hasForm = hasForm || isField(node) && !strings.Contains(label(node.Name), "密码")
	}
	u, _ := url.Parse(address)
	if login || !hasForm && u != nil && slices.Contains([]string{"/login", "/signin", "/register"}, strings.TrimSuffix(strings.ToLower(u.Path), "/")) {
		return errLogin
	}
	return nil
}

func stableSnapshot(snap page.Snapshot) string {
	type item struct {
		Name, Role         string
		Filled             *bool
		Required, Disabled bool
		Step               *page.Step
	}
	var stable []item
	for _, node := range nodes(snap) {
		stable = append(stable, item{node.Name, node.Role, node.Filled, node.Required, node.Disabled, node.Step})
	}
	raw, _ := json.Marshal(stable)
	return string(raw)
}

func waitPage(ctx context.Context, p browser.Page, quiet time.Duration) error {
	bounded, cancel := context.WithTimeout(ctx, 12*time.Second)
	defer cancel()
	err := p.WaitIdle(bounded, quiet)
	if errors.Is(err, context.DeadlineExceeded) && ctx.Err() == nil {
		return errWait
	}
	return err
}

func jobValue(job jobs.JobView, kind string) page.JobField {
	q := page.JobField{Kind: page.JobFieldKind(kind)}
	switch q.Kind {
	case page.JobTitle:
		q.Value = job.Title
	case page.JobCompany:
		q.Value = job.Company
	case page.JobCity:
		q.Value = job.City
	}
	return q
}

func cleanLabel(text string, values map[string]string) bool {
	if text == "" || strings.ContainsAny(text, "⟦⟧") || strings.Contains(text, "[登记资料]") || redact.MaskForLog(text) != text {
		return false
	}
	fold := func(value string) string {
		return strings.Map(func(r rune) rune {
			if !unicode.IsLetter(r) && !unicode.IsDigit(r) {
				return -1
			}
			return unicode.ToLower(r)
		}, norm.NFKC.String(value))
	}
	n := fold(text)
	for _, value := range values {
		if v := fold(value); v != "" && (n == v || len([]rune(v)) >= 2 && strings.Contains(n, v)) {
			return false
		}
	}
	return true
}

func fieldID(currentPage int, n *page.Node, ordinal int) string {
	return fmt.Sprintf("%d/%s/%s/%d", currentPage, n.Role, label(n.Name), ordinal)
}
