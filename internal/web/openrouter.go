package web

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"regexp"
	"strings"
	"time"

	"cv/internal/llm"
)

// 搜索的备用（11-30 加）：AnySearch 主用；它不可用时，备用走 DeepSeek 官方的搜索接口，或者通过 OpenRouter
// （借服务商里 OpenRouter 的 key，用它的联网搜索插件，Exa 引擎）。
const (
	OpenRouter      = "openrouter"
	FallbackSetting = "web.search_fallback"
	// openRouterSearchModel 是 OpenRouter 上执行搜索的模型；它只负责把搜索结果逐条列出来。
	openRouterSearchModel = "deepseek/deepseek-chat"
	openRouterTimeout     = 30 * time.Second
)

// Fallback 读设置里搜索的备用，没设过是 DeepSeek。
func (s *Service) Fallback(ctx context.Context) (string, error) {
	via := DeepSeek
	if err := s.deps.DB.ReadSetting(ctx, FallbackSetting, &via); err != nil {
		var syntax *json.SyntaxError
		var wrongType *json.UnmarshalTypeError
		if errors.As(err, &syntax) || errors.As(err, &wrongType) {
			return "", errors.New("搜索的备用设置无效")
		}
		return "", err
	}
	if via != DeepSeek && via != OpenRouter {
		return "", errors.New("搜索的备用设置无效")
	}
	return via, nil
}

func (s *Service) SetFallback(ctx context.Context, via string) error {
	if via != DeepSeek && via != OpenRouter {
		return errors.New("搜索的备用只能是 DeepSeek 或 OpenRouter")
	}
	if err := s.deps.DB.WriteSetting(ctx, FallbackSetting, via); err != nil {
		return err
	}
	s.setProviderError(via, false)
	return nil
}

var markdownLink = regexp.MustCompile(`\[([^\]\n]{1,300})\]\((https?://[^\s)]+)\)`)

// searchOpenRouter 用 OpenRouter 的联网搜索插件搜一次：搜索词单独作为用户消息（插件拿它去搜），
// 系统消息只让模型把结果逐条写成链接。结果取响应里的 url_citation 标注，再补上正文里的链接。
func (s *Service) searchOpenRouter(ctx context.Context, query string, account llm.OpenRouterAccount, limit int) ([]providerItem, llm.TokenUsage, error) {
	body, err := json.Marshal(map[string]any{
		"model": openRouterSearchModel,
		"messages": []map[string]string{
			{"role": "system", "content": "逐条列出与用户搜索词相关的每一条搜索结果，每条一行，写成 Markdown 链接 [标题](网址)，不写别的内容。"},
			{"role": "user", "content": query},
		},
		"plugins":    []map[string]any{{"id": "web", "engine": "exa", "max_results": limit}},
		"max_tokens": 120 * limit,
		"stream":     false,
	})
	if err != nil {
		return nil, llm.TokenUsage{}, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, account.BaseURL+"/chat/completions", bytes.NewReader(body))
	if err != nil {
		return nil, llm.TokenUsage{}, err
	}
	req.Header.Set("Authorization", "Bearer "+account.APIKey)
	req.Header.Set("Content-Type", "application/json")
	client := &http.Client{CheckRedirect: rejectRedirect, Timeout: openRouterTimeout}
	res, err := client.Do(req)
	if err != nil {
		return nil, llm.TokenUsage{}, err
	}
	defer res.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(res.Body, searchMaxBytes+1))
	if err != nil {
		return nil, llm.TokenUsage{}, err
	}
	if len(raw) > searchMaxBytes {
		return nil, llm.TokenUsage{}, errors.New("OpenRouter 返回内容超过上限")
	}
	if res.StatusCode != http.StatusOK {
		return nil, llm.TokenUsage{}, fmt.Errorf("OpenRouter 搜索失败（HTTP %d）", res.StatusCode)
	}
	var out struct {
		Choices []struct {
			Message struct {
				Content     string `json:"content"`
				Annotations []struct {
					Type     string `json:"type"`
					Citation struct {
						URL     string `json:"url"`
						Title   string `json:"title"`
						Content string `json:"content"`
					} `json:"url_citation"`
				} `json:"annotations"`
			} `json:"message"`
		} `json:"choices"`
		Usage json.RawMessage `json:"usage"`
	}
	if err := json.Unmarshal(raw, &out); err != nil {
		return nil, llm.TokenUsage{}, errors.New("OpenRouter 搜索结果格式无效")
	}
	var counts struct {
		Input   *int64 `json:"prompt_tokens"`
		Output  *int64 `json:"completion_tokens"`
		Details struct {
			Cached  int64 `json:"cached_tokens"`
			Written int64 `json:"cache_write_tokens"`
		} `json:"prompt_tokens_details"`
	}
	var usage llm.TokenUsage
	if len(out.Usage) > 0 && json.Unmarshal(out.Usage, &counts) == nil {
		usage.Reported = counts.Input != nil || counts.Output != nil
		if counts.Input != nil {
			usage.InputTokens = max(*counts.Input, 0)
		}
		if counts.Output != nil {
			usage.OutputTokens = max(*counts.Output, 0)
		}
		usage.CacheReadTokens = max(counts.Details.Cached, 0)
		usage.CacheWriteTokens = max(counts.Details.Written, 0)
	}
	if len(out.Choices) == 0 {
		return nil, usage, errors.New("OpenRouter 搜索结果格式无效")
	}
	message := out.Choices[0].Message
	var items []providerItem
	seen := make(map[string]int)
	for _, a := range message.Annotations {
		u := strings.TrimSpace(a.Citation.URL)
		if a.Type != "url_citation" || u == "" {
			continue
		}
		if i, ok := seen[u]; ok {
			if items[i].Snippet == "" {
				items[i].Snippet = a.Citation.Content
			}
			continue
		}
		seen[u] = len(items)
		items = append(items, providerItem{SearchItem: SearchItem{Title: a.Citation.Title, URL: u, Snippet: a.Citation.Content}})
	}
	for _, m := range markdownLink.FindAllStringSubmatch(message.Content, -1) {
		if _, ok := seen[m[2]]; ok {
			continue
		}
		seen[m[2]] = len(items)
		items = append(items, providerItem{SearchItem: SearchItem{Title: m[1], URL: m[2]}})
	}
	if len(items) == 0 {
		return nil, usage, errors.New("OpenRouter 没有返回搜索结果")
	}
	return items, usage, nil
}
