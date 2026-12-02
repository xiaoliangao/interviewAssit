package web

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"unicode/utf8"

	"cv/internal/llm"
	"cv/internal/llm/redact"

	"github.com/modelcontextprotocol/go-sdk/mcp"
	"golang.org/x/net/idna"
)

const (
	AnySearch      = "anysearch"
	DeepSeek       = "deepseek"
	AnySearchKey   = "anysearch_api_key"
	searchMaxBytes = 2 * 1024 * 1024
)

var (
	errNoDeepSeekKey  = errors.New("请先在模型设置里填写 DeepSeek 密钥")
	publicPlaceholder = regexp.MustCompile(`⟦(?:ORG|SCHOOL)_[1-9][0-9]*⟧`)
	searchHeading     = regexp.MustCompile(`^### [0-9]+\. (.+)$`)
	domainPattern     = regexp.MustCompile(`^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$`)
)

type SearchOptions struct {
	Limit          int    `json:"limit,omitempty"`
	Site           string `json:"site,omitempty"`
	ConversationID int64  `json:"-"`
	TaskID         int64  `json:"-"`
	TraceID        string `json:"-"`
}

type SearchItem struct {
	Title   string `json:"title"`
	URL     string `json:"url"`
	Snippet string `json:"snippet"`
}

type Results struct {
	Provider string       `json:"provider"`
	Items    []SearchItem `json:"items"`
}

type providerItem struct {
	SearchItem
	Summary string `json:"summary"`
}

func (s *Service) Search(ctx context.Context, query string, opts SearchOptions) (Results, error) {
	m := meta(ctx)
	if opts.ConversationID > 0 || opts.TaskID > 0 || opts.TraceID != "" {
		m.conversationID, m.taskID, m.traceID = opts.ConversationID, opts.TaskID, opts.TraceID
	}
	ctx = withMeta(ctx, m)
	query = strings.TrimSpace(query)
	if query == "" {
		return Results{}, errors.New("请输入搜索词")
	}
	session, err := s.deps.Redactor.Session(ctx, m.scope())
	if err != nil {
		return Results{}, err
	}
	site, err := publicText(ctx, session, opts.Site)
	if err != nil {
		return Results{}, err
	}
	site, err = searchSite(site)
	if err != nil {
		return Results{}, err
	}
	if site != "" {
		query += " site:" + site
	}
	query, err = publicText(ctx, session, query)
	if err != nil {
		return Results{}, err
	}
	limit := opts.Limit
	if limit <= 0 {
		limit = 10
	}
	limit = min(limit, 50)
	fields, err := s.deps.Secrets.Read()
	if err != nil {
		return Results{}, errors.New("无法读取搜索服务设置")
	}

	key, err := anySearchKey(fields)
	if err != nil {
		s.setProviderError(AnySearch, true)
	} else {
		attempt, cancel := context.WithTimeout(ctx, s.deps.Options.searchTimeout)
		items, searchErr := s.searchAny(attempt, query, key, min(limit, 10))
		cancel()
		s.setProviderError(AnySearch, searchErr != nil && ctx.Err() == nil)
		if err := s.usage(ctx, "search", "web.search", AnySearch); err != nil {
			return Results{}, errors.New("无法保存搜索用量")
		}
		if err := ctx.Err(); err != nil {
			return Results{}, err
		}
		if searchErr == nil {
			return Results{Provider: AnySearch, Items: s.cleanItems(items, limit, site)}, nil
		}
	}
	if err := ctx.Err(); err != nil {
		return Results{}, err
	}
	fallback, err := s.Fallback(ctx)
	if err != nil {
		return Results{}, err
	}
	if fallback == OpenRouter {
		return s.searchViaOpenRouter(ctx, fields, query, limit, site)
	}
	key, err = deepSeekKey(fields)
	if errors.Is(err, errNoDeepSeekKey) {
		return Results{}, errors.New("AnySearch 暂时不可用。请在模型设置里填写 DeepSeek 密钥，或稍后重试")
	}
	if err != nil {
		return Results{}, errors.New("AnySearch 暂时不可用，无法读取 DeepSeek 密钥")
	}
	if utf8.RuneCountInString(query) > 128 {
		return Results{}, errors.New("AnySearch 暂时不可用。请将搜索词缩短至 128 个字符以内，再用 DeepSeek 搜索")
	}
	attempt, cancel := context.WithTimeout(ctx, s.deps.Options.searchTimeout)
	items, searchErr := s.searchDeepSeek(attempt, query, key, limit)
	cancel()
	s.setProviderError(DeepSeek, searchErr != nil && ctx.Err() == nil)
	if err := s.usage(ctx, "search", "web.search", DeepSeek); err != nil {
		return Results{}, errors.New("无法保存搜索用量")
	}
	if err := ctx.Err(); err != nil {
		return Results{}, err
	}
	if searchErr != nil {
		return Results{}, errors.New("AnySearch 和 DeepSeek 暂时都无法搜索，请稍后重试")
	}
	return Results{Provider: DeepSeek, Items: s.cleanItems(items, limit, site)}, nil
}

// searchViaOpenRouter 是备用选了 OpenRouter 时的那一次搜索：没有 OpenRouter 服务商就报错，
// 每次搜索都记录用量。
func (s *Service) searchViaOpenRouter(ctx context.Context, fields map[string]json.RawMessage, query string, limit int, site string) (Results, error) {
	account, err := llm.FindOpenRouter(fields)
	if errors.Is(err, llm.ErrNoOpenRouter) {
		return Results{}, errors.New("AnySearch 暂时不可用。请在模型设置的服务商里添加 OpenRouter，或稍后重试")
	}
	if err != nil {
		return Results{}, errors.New("AnySearch 暂时不可用，无法读取 OpenRouter 的配置")
	}
	items, usage, searchErr := s.searchOpenRouter(ctx, query, account, min(limit, 10))
	s.setProviderError(OpenRouter, searchErr != nil && ctx.Err() == nil)
	if err := s.usageWithModel(ctx, "search", "web.search", OpenRouter, openRouterSearchModel, usage); err != nil {
		return Results{}, errors.New("无法保存搜索用量")
	}
	if err := ctx.Err(); err != nil {
		return Results{}, err
	}
	if searchErr != nil {
		return Results{}, errors.New("AnySearch 和 OpenRouter 暂时都无法搜索，请稍后重试")
	}
	return Results{Provider: OpenRouter, Items: s.cleanItems(items, limit, site)}, nil
}

func publicText(ctx context.Context, session *redact.Session, text string) (string, error) {
	masked, err := session.Mask(ctx, text)
	if err != nil {
		return "", err
	}
	if strings.ContainsAny(publicPlaceholder.ReplaceAllString(masked, ""), "⟦⟧") {
		return "", redact.ErrExternalIdentity
	}
	return session.Restore(masked)
}

func searchSite(raw string) (string, error) {
	site := strings.ToLower(strings.TrimSuffix(strings.TrimSpace(raw), "."))
	if site == "" {
		return "", nil
	}
	site, err := idna.Lookup.ToASCII(site)
	if err != nil || !domainPattern.MatchString(site) || !strings.Contains(site, ".") || strings.Contains(site, "..") {
		return "", errors.New("网站范围须填写域名")
	}
	return site, nil
}

func anySearchKey(fields map[string]json.RawMessage) (string, error) {
	raw := fields[AnySearchKey]
	if len(raw) == 0 {
		return "", nil
	}
	var key string
	if err := json.Unmarshal(raw, &key); err != nil {
		return "", errors.New("AnySearch 密钥格式无效")
	}
	return strings.TrimSpace(key), nil
}

func deepSeekKey(fields map[string]json.RawMessage) (string, error) {
	var providers map[string]llm.ProviderConfig
	if raw := fields["providers"]; len(raw) != 0 {
		if err := json.Unmarshal(raw, &providers); err != nil {
			return "", errors.New("模型服务商设置格式无效")
		}
	}
	names := make([]string, 0, len(providers))
	for name := range providers {
		names = append(names, name)
	}
	slices.Sort(names)
	for _, name := range names {
		if strings.EqualFold(name, DeepSeek) {
			if key := strings.TrimSpace(providers[name].APIKey); key != "" {
				return key, nil
			}
		}
	}
	for _, name := range names {
		provider := providers[name]
		endpoint, err := url.Parse(provider.BaseURL)
		if err == nil && endpoint.Scheme == "https" && strings.EqualFold(endpoint.Hostname(), "api.deepseek.com") {
			if key := strings.TrimSpace(provider.APIKey); key != "" {
				return key, nil
			}
		}
	}
	return "", errNoDeepSeekKey
}

type mcpHeaders struct {
	key string
}

func (h mcpHeaders) RoundTrip(req *http.Request) (*http.Response, error) {
	req = req.Clone(req.Context())
	req.Header.Set("X-Anysearch-Client", "mcp/1.0.0")
	if h.key != "" {
		req.Header.Set("Authorization", "Bearer "+h.key)
	}
	return http.DefaultTransport.RoundTrip(req)
}

func rejectRedirect(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }

func (s *Service) searchAny(ctx context.Context, query, key string, limit int) ([]providerItem, error) {
	client := mcp.NewClient(&mcp.Implementation{Name: "cv-web", Version: "1.0"}, nil)
	session, err := client.Connect(ctx, &mcp.StreamableClientTransport{
		Endpoint: s.deps.Options.AnySearchURL,
		HTTPClient: &http.Client{
			Transport: mcpHeaders{key: key}, CheckRedirect: rejectRedirect,
			Timeout: s.deps.Options.searchTimeout,
		},
		MaxRetries: -1, DisableStandaloneSSE: true,
	}, nil)
	if err != nil {
		return nil, err
	}
	defer session.Close()
	response, err := session.CallTool(ctx, &mcp.CallToolParams{
		Name: "search", Arguments: map[string]any{"query": query, "max_results": limit},
	})
	if err != nil {
		return nil, err
	}
	if response.IsError {
		return nil, errors.New("AnySearch 搜索失败")
	}
	if response.StructuredContent != nil {
		raw, err := json.Marshal(response.StructuredContent)
		if err == nil {
			if items, err := parseSearchJSON(raw); err == nil {
				return items, nil
			}
		}
	}
	var items []providerItem
	recognized := false
	for _, block := range response.Content {
		text, ok := block.(*mcp.TextContent)
		if !ok {
			continue
		}
		if len(text.Text) > searchMaxBytes {
			return nil, errors.New("AnySearch 返回内容超过上限")
		}
		more, err := parseSearchJSON([]byte(text.Text))
		if err == nil {
			items = append(items, more...)
			recognized = true
			continue
		}
		if more, ok := parseAnyMarkdown(text.Text); ok {
			items = append(items, more...)
			recognized = true
		}
	}
	if !recognized {
		return nil, errors.New("无法读取 AnySearch 的搜索结果")
	}
	return items, nil
}

func parseSearchJSON(raw []byte) ([]providerItem, error) {
	var payload struct {
		Results []providerItem `json:"results"`
	}
	if err := json.Unmarshal(raw, &payload); err != nil || payload.Results == nil {
		return nil, errors.New("搜索服务未返回有效的结果列表")
	}
	return payload.Results, nil
}

func parseAnyMarkdown(raw string) ([]providerItem, bool) {
	lines := strings.Split(raw, "\n")
	var items []providerItem
	var current SearchItem
	var snippet []string
	emit := func() {
		if current.Title != "" && current.URL != "" {
			current.Snippet = strings.Join(snippet, " ")
			items = append(items, providerItem{SearchItem: current})
		}
		current, snippet = SearchItem{}, nil
	}
	for _, line := range lines {
		line = strings.TrimSpace(line)
		if title := searchHeading.FindStringSubmatch(line); title != nil {
			emit()
			current.Title = title[1]
			continue
		}
		if strings.HasPrefix(line, "```") {
			break
		}
		if current.Title == "" || line == "" {
			continue
		}
		if value, ok := strings.CutPrefix(line, "- **URL**:"); ok && current.URL == "" {
			fields := strings.Fields(value)
			if len(fields) > 0 {
				current.URL = strings.Trim(fields[0], "<>")
			}
			continue
		}
		snippet = append(snippet, strings.TrimPrefix(line, "- "))
	}
	emit()
	return items, len(items) > 0 || strings.HasPrefix(strings.TrimSpace(raw), "## Search Results (0 results")
}

func (s *Service) searchDeepSeek(ctx context.Context, query, key string, limit int) ([]providerItem, error) {
	body, err := json.Marshal(struct {
		Query       string `json:"query"`
		Count       int    `json:"count"`
		NeedContent bool   `json:"need_content"`
	}{Query: query, Count: limit})
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, s.deps.Options.DeepSeekURL, bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+key)
	req.Header.Set("Content-Type", "application/json")
	client := &http.Client{CheckRedirect: rejectRedirect}
	res, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("DeepSeek 搜索失败（HTTP %d）", res.StatusCode)
	}
	var raw []byte
	raw, err = io.ReadAll(io.LimitReader(res.Body, searchMaxBytes+1))
	if err != nil {
		return nil, err
	}
	if len(raw) > searchMaxBytes {
		return nil, errors.New("DeepSeek 返回内容超过上限")
	}
	return parseSearchJSON(raw)
}

func (s *Service) cleanItems(items []providerItem, limit int, site string) []SearchItem {
	result := make([]SearchItem, 0, min(len(items), limit))
	seen := make(map[string]bool, len(items))
	for _, hit := range items {
		u, err := normalizeURL(hit.URL)
		if err != nil || s.checkHost(u) != nil || (site != "" && !domainIs(u.Hostname(), site)) || seen[u.String()] {
			continue
		}
		seen[u.String()] = true
		item := hit.SearchItem
		item.URL = u.String()
		item.Title = shortText(item.Title, 350)
		if strings.TrimSpace(item.Snippet) == "" {
			item.Snippet = hit.Summary
		}
		item.Snippet = shortText(item.Snippet, 1000)
		result = append(result, item)
		if len(result) >= limit {
			break
		}
	}
	return result
}

func shortText(s string, limit int) string {
	s = strings.TrimSpace(s)
	n := 0
	for index := range s {
		if n == limit {
			return s[:index]
		}
		n++
	}
	return s
}
