package collect

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"math/rand/v2"
	"net/url"
	"regexp"
	"strings"
	"time"

	"cv/internal/browser"
	"cv/internal/core/llmcall"
	"cv/internal/jobs"
	"cv/internal/llm"
	"cv/internal/llm/redact"
	"cv/internal/store"
	"cv/internal/store/sqlitegen"
)

type ListItem struct {
	Title string `json:"title"`
	URL   string `json:"url"`
}

type listRule struct {
	Selector string `json:"selector"`
	Paging   string `json:"paging"`
}

const scrollPaging = "scroll"

var listSelectors = map[string]string{
	jobs.PlatformFeishu: "a.position-item, .position-item a[href], .job-post-item a[href], .position-list a[href]",
	jobs.PlatformMoka:   ".job-list a[href], .job-item a[href], a.job-item, .job-list-wrapper a[href]",
	jobs.PlatformBeisen: ".recruitment-list a[href], .job-list a[href], .position-list a[href], a.position-title",
}

const cardSelector = "[data-job-list] a[href], [data-job-card] a[href], a[data-job-link], .job-list a[href], .job-card a[href], .job-item a[href], a.job-item, .position-list a[href]"
const detailSelector = "main a[href], [role=main] a[href], article a[href], a[href*='job'], a[href*='position'], a[href*='detail']"

var explicitDetail = regexp.MustCompile(`(?i)/(?:jobs?|positions?|vacancies)/[^/]+/?$|/(?:job[-_]?detail|job-info|position/detail)(?:[/.]|$)`)
var titleOnly = regexp.MustCompile(`^(?:详情|查看详情|职位详情|查看职位|了解更多|申请|立即申请|立即投递|投递简历|全部职位|职位列表|更多职位|下一页|上一页|加载更多|更多|[0-9]+|details|learn more|apply now|next)$`)

func (s *Service) savedRule(ctx context.Context, key string) (listRule, error) {
	if s.deps.DB == nil || key == "" {
		return listRule{}, nil
	}
	var rule listRule
	err := s.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error {
		raw, err := sqlitegen.New(tx).CollectListRule(ctx, key)
		if errors.Is(err, sql.ErrNoRows) || err == nil && raw == "" {
			return nil
		}
		if err != nil {
			return err
		}
		// 旧的经验仍可重新识别。
		_ = json.Unmarshal([]byte(raw), &rule)
		if rule.Paging != scrollPaging || len(rule.Selector) > 600 {
			rule = listRule{}
		}
		return nil
	})
	return rule, err
}

func (s *Service) saveRule(ctx context.Context, key string, rule listRule) error {
	if s.deps.DB == nil || key == "" {
		return nil
	}
	raw, err := json.Marshal(rule)
	if err != nil {
		return err
	}
	return s.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		id, err := sqlitegen.New(tx).SaveCollectListRule(ctx, sqlitegen.SaveCollectListRuleParams{
			Key: key, ListRule: sql.NullString{String: string(raw), Valid: true},
			NowMs: sql.NullInt64{Int64: s.deps.Now().UnixMilli(), Valid: true},
		})
		return []store.Change{{Table: "site_playbooks", ID: id}}, err
	})
}

func (s *Service) ReadList(ctx context.Context, p browser.Page) ([]ListItem, error) {
	data, err := s.inspect(ctx, p)
	if err != nil {
		return nil, err
	}
	return s.readList(ctx, p, detectPlatform(p.URL(), data.ATS), 0)
}

type link struct {
	Title string `json:"title"`
	Href  string `json:"href"`
}

func (s *Service) linkGroups(ctx context.Context, p browser.Page, rules []listRule) ([][]link, error) {
	groups := make([][]link, len(rules))
	for offset := 0; ; offset += 300 {
		var out struct {
			List [][]link `json:"list"`
			More bool     `json:"more"`
		}
		err := evaluate(ctx, p, "collect-list", struct {
			Rules  []listRule `json:"rules"`
			Offset int        `json:"offset"`
		}{rules, offset}, &out)
		if err != nil {
			return nil, err
		}
		if len(out.List) != len(rules) {
			return nil, browser.ErrScriptResult
		}
		for i, rows := range out.List {
			groups[i] = append(groups[i], rows...)
		}
		if !out.More {
			return groups, nil
		}
	}
}

func (s *Service) linksFromPage(raw string, links []link, rule listRule) []ListItem {
	var items []ListItem
	current, _ := url.Parse(raw)
	if current == nil {
		return nil
	}
	currentHost := browser.PlatformOf(raw)
	for _, link := range links {
		title := strings.TrimSpace(link.Title)
		if title == "" || titleOnly.MatchString(strings.ToLower(title)) || s.validate(link.Href) != nil {
			continue
		}
		address, _ := url.Parse(link.Href)
		linkPlatform := detectPlatform(link.Href, "")
		sameSite := browser.PlatformOf(link.Href) == currentHost
		if isFixture(raw) && address.Host != current.Host {
			continue
		}
		if linkPlatform == jobs.PlatformBOSS || !sameSite && linkPlatform == jobs.PlatformOfficial {
			continue
		}
		if current.Host == address.Host && current.Path == address.Path &&
			current.Fragment == address.Fragment && current.RawQuery == address.RawQuery {
			continue
		}
		if detailID(address) == "" && (rule.Selector == detailSelector ||
			!explicitDetail.MatchString(address.Path) && !explicitDetail.MatchString(address.Fragment)) {
			// 详情若未带编号，需要有详情 URL 或岗位卡片的语义。
			if !sameSite || rule.Selector == detailSelector && !explicitDetail.MatchString(address.Path) {
				continue
			}
		}
		if address.Fragment != "" && !strings.HasPrefix(address.Fragment, "/") && !strings.HasPrefix(address.Fragment, "!/") {
			address.Fragment = ""
		}
		items = append(items, ListItem{Title: title, URL: address.String()})
	}
	return items
}

func (s *Service) chooseRule(ctx context.Context, p browser.Page, platform string, saved listRule) (listRule, []ListItem, error) {
	if saved.Selector != "" {
		group, err := s.linkGroups(ctx, p, []listRule{saved})
		if err != nil {
			return listRule{}, nil, err
		}
		if items := s.linksFromPage(p.URL(), group[0], saved); len(items) > 0 {
			return saved, items, nil
		}
	}
	var rules []listRule
	for _, selector := range []string{listSelectors[platform], cardSelector, detailSelector} {
		if selector != "" && selector != saved.Selector {
			rules = append(rules, listRule{Selector: selector, Paging: scrollPaging})
		}
	}
	groups, err := s.linkGroups(ctx, p, rules)
	if err != nil {
		return listRule{}, nil, err
	}
	var candidates []listRule
	var results [][]ListItem
	for i, rule := range rules {
		if items := s.linksFromPage(p.URL(), groups[i], rule); len(items) > 0 {
			candidates = append(candidates, rule)
			results = append(results, items)
		}
	}
	if len(candidates) == 0 {
		return listRule{}, nil, nil
	}
	choice := 0
	if platform == jobs.PlatformOfficial && len(candidates) > 1 && s.deps.Caller != nil {
		choice = s.learnList(ctx, candidates, results)
	}
	return candidates[choice], results[choice], nil
}

var listSchema = json.RawMessage(`{"type":"object","additionalProperties":false,"required":["selector"],"properties":{"selector":{"type":"string","maxLength":600}}}`)

func (s *Service) learnList(ctx context.Context, candidates []listRule, results [][]ListItem) int {
	type candidate struct {
		Selector string `json:"selector"`
		Count    int    `json:"link_count"`
	}
	summaries := make([]candidate, 0, len(candidates))
	for i, rule := range candidates {
		summaries = append(summaries, candidate{rule.Selector, len(results[i])})
	}
	content, _ := json.Marshal(summaries)
	taskID, _ := ctx.Value(modelTaskKey{}).(int64)
	call := llm.CallRequest{
		Task: llm.TaskParseJob, PromptVersion: "collect-list-v1",
		SystemPrompt: "根据用户消息中列出的网页结构，选择一个最能代表招聘岗位卡片的链接选择器。只返回一个已有的 selector，不要生成规则。",
		Messages:     []llm.Message{{Role: llm.RoleUser, Parts: []llm.Part{{Text: string(content)}}}},
		OutputSchema: listSchema,
	}
	if taskID != 0 {
		call.TaskID = &taskID
	}
	response, err := s.deps.Caller.Call(ctx, llmcall.Request{
		Call: call, Scope: redact.Scope{Kind: redact.ScopeTask, ID: taskID}, Background: true,
	})
	if err != nil {
		return 0
	}
	var selected struct {
		Selector string `json:"selector"`
	}
	if json.Unmarshal(response.JSON, &selected) == nil {
		for i, rule := range candidates {
			if selected.Selector == rule.Selector {
				return i
			}
		}
	}
	return 0
}

func (s *Service) readList(ctx context.Context, p browser.Page, platform string, limit int) ([]ListItem, error) {
	key := platform
	if key == jobs.PlatformOfficial {
		key = browser.PlatformOf(p.URL())
	}
	saved, err := s.savedRule(ctx, key)
	if err != nil {
		return nil, err
	}
	rule, items, err := s.chooseRule(ctx, p, platform, saved)
	if err != nil {
		return nil, err
	}
	if rule.Selector == "" {
		return nil, jobs.ErrNotJobPage
	}
	if rule != saved {
		if err := s.saveRule(ctx, key, rule); err != nil {
			return nil, err
		}
	}
	seen := make(map[string]bool)
	var output []ListItem
	for {
		for _, item := range items {
			if seen[item.URL] {
				continue
			}
			seen[item.URL] = true
			output = append(output, item)
			if len(output) == limit {
				return output, nil
			}
		}
		moved, err := s.scroll(ctx, p)
		if err != nil || !moved {
			return output, err
		}
		groups, err := s.linkGroups(ctx, p, []listRule{rule})
		if err != nil {
			return output, err
		}
		items = s.linksFromPage(p.URL(), groups[0], rule)
	}
}

func (s *Service) scroll(ctx context.Context, p browser.Page) (bool, error) {
	input := struct {
		Move      bool     `json:"move"`
		Selectors []string `json:"selectors"`
	}{Selectors: []string{"[data-job-list]", ".position-list", ".job-list-wrapper", ".recruitment-list", ".job-list"}}
	var out struct {
		CanScroll bool `json:"can_scroll"`
	}
	if err := evaluate(ctx, p, "collect-scroll", input, &out); err != nil || !out.CanScroll {
		return false, err
	}
	if err := s.gate(ctx, platformKey(p.URL())); err != nil {
		return false, err
	}
	input.Move = true
	if err := evaluate(ctx, p, "collect-scroll", input, &out); err != nil || !out.CanScroll {
		return false, err
	}
	if err := p.WaitIdle(ctx, 750*time.Millisecond); err != nil {
		return false, err
	}
	return true, s.tools.Detect(ctx, p)
}

// ReadPostings 先关闭列表窗口，再打开详情，避免占着共享的后台窗口槽。
func (s *Service) ReadPostings(ctx context.Context, raw string, limit int) ([]jobs.Posting, error) {
	if detectPlatform(raw, "") == jobs.PlatformBOSS {
		// 联网搜走公开会话，BOSS 登录会话只供采集和核查使用。
		return nil, jobs.ErrNotJobPage
	}
	var items []ListItem
	var result []jobs.Posting
	err := s.withPage(ctx, browser.SessionJobs, raw, func(ctx context.Context, p browser.Page) error {
		data, err := s.inspect(ctx, p)
		if err != nil {
			return err
		}
		if isClosed(data) {
			return jobs.ErrNotJobPage
		}
		if row, ok := structuredPosting(p.URL(), data); ok {
			result = append(result, row)
			return nil
		}
		platform := detectPlatform(p.URL(), data.ATS)
		if !LooksLikeJob(p.URL()) {
			listLimit := limit
			if listLimit < 1 {
				listLimit = 1
			}
			items, err = s.readList(ctx, p, platform, listLimit)
			if err == nil {
				return nil
			}
			if !errors.Is(err, jobs.ErrNotJobPage) {
				return err
			}
		}
		if !LooksLikeJob(p.URL()) && data.Fixed.JD == "" && !recruitmentText(data.Text) {
			return jobs.ErrNotJobPage
		}
		posting, err := s.posting(ctx, p.URL(), data)
		if err == nil {
			result = append(result, posting)
		}
		return err
	})
	if err != nil {
		return result, err
	}
	for i, item := range items {
		if i >= limit {
			break
		}
		if i != 0 {
			if err := s.deps.Pause(ctx, randomInterval()); err != nil {
				return result, err
			}
		}
		err := s.withPage(ctx, browser.SessionJobs, item.URL, func(ctx context.Context, p browser.Page) error {
			row, err := s.ReadPosting(ctx, p)
			if err == nil {
				result = append(result, row)
			}
			return err
		})
		if err != nil && !errors.Is(err, jobs.ErrNotJobPage) {
			return result, err
		}
	}
	return result, nil
}

func randomInterval() time.Duration {
	return 2*time.Second + time.Duration(rand.Int64N(int64(4*time.Second)+1))
}

func recruitmentText(text string) bool {
	return strings.Contains(text, "岗位职责") || strings.Contains(text, "任职要求") ||
		strings.Contains(text, "职位描述") || strings.Contains(text, "工作地点") ||
		strings.Contains(strings.ToLower(text), "job description")
}
