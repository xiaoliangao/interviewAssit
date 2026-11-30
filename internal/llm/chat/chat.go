// Package chat 提供原型用的 OpenAI 兼容流式客户端。
package chat

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"

	"cv/internal/llm"
)

type Config struct {
	BaseURL string `json:"base_url"`
	APIKey  string `json:"api_key"`
	Model   string `json:"model"`
}

type Client struct {
	config Config
	url    string
	http   http.Client
}

func New(config Config) (*Client, error) {
	endpoint, err := url.Parse(strings.TrimSpace(config.BaseURL))
	if err != nil || (endpoint.Scheme != "https" && endpoint.Scheme != "http") || endpoint.Host == "" || endpoint.User != nil || endpoint.RawQuery != "" || endpoint.Fragment != "" {
		return nil, errors.New("chat.base_url 必须是 HTTP 或 HTTPS 接口地址")
	}
	if config.APIKey == "" {
		return nil, errors.New("缺少 chat.api_key")
	}
	if endpoint.Scheme == "http" && endpoint.Hostname() != "localhost" && endpoint.Hostname() != "127.0.0.1" && endpoint.Hostname() != "::1" {
		return nil, errors.New("非本机模型接口必须使用 HTTPS")
	}
	endpoint.Path = strings.TrimRight(endpoint.Path, "/")
	if !strings.HasSuffix(endpoint.Path, "/chat/completions") {
		endpoint.Path += "/chat/completions"
	}
	return &Client{
		config: config,
		url:    endpoint.String(),
		http: http.Client{CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		}},
	}, nil
}

type message struct {
	Role    string `json:"role"`
	Content string `json:"content"`
}

type chunk struct {
	Choices []struct {
		Delta struct {
			Content string `json:"content"`
		} `json:"delta"`
	} `json:"choices"`
	Usage *struct {
		Input        int64 `json:"prompt_tokens"`
		Output       int64 `json:"completion_tokens"`
		Total        int64 `json:"total_tokens"`
		InputDetails struct {
			Cached int64 `json:"cached_tokens"`
		} `json:"prompt_tokens_details"`
		OutputDetails struct {
			Reasoning int64 `json:"reasoning_tokens"`
		} `json:"completion_tokens_details"`
	} `json:"usage"`
	Error json.RawMessage `json:"error"`
}

func (c *Client) Stream(ctx context.Context, request llm.Request, callbacks llm.Callbacks) error {
	model := request.Model
	if model == "" {
		model = c.config.Model
	}
	if model == "" {
		return errors.New("缺少 chat.model")
	}
	body := map[string]any{
		"model": model,
		"messages": []message{
			{Role: "system", Content: request.Instructions},
			{Role: "user", Content: request.Input},
		},
		"stream":         true,
		"stream_options": map[string]bool{"include_usage": true},
	}
	encoded, err := json.Marshal(body)
	if err != nil {
		return fmt.Errorf("编码模型请求: %w", err)
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.url, bytes.NewReader(encoded))
	if err != nil {
		return errors.New("无法建立模型请求")
	}
	req.Header.Set("Authorization", "Bearer "+c.config.APIKey)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "text/event-stream")
	resp, err := c.http.Do(req)
	if err != nil {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		return errors.New("连接文本模型失败")
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return fmt.Errorf("文本模型返回 HTTP %d", resp.StatusCode)
	}
	return readStream(resp.Body, callbacks)
}

func readStream(reader io.Reader, callbacks llm.Callbacks) error {
	scanner := bufio.NewScanner(reader)
	scanner.Buffer(make([]byte, 4096), 1<<20)
	var data strings.Builder
	deliver := func() (bool, error) {
		payload := data.String()
		data.Reset()
		if payload == "" || payload == "\n" {
			return false, nil
		}
		if strings.TrimSpace(payload) == "[DONE]" {
			return true, nil
		}
		var item chunk
		if err := json.Unmarshal([]byte(payload), &item); err != nil {
			return false, errors.New("文本模型返回无法解析的流式事件")
		}
		if len(item.Error) != 0 && string(item.Error) != "null" {
			return false, errors.New("文本模型返回流式错误")
		}
		if item.Usage != nil && callbacks.Usage != nil {
			usage := item.Usage
			callbacks.Usage(llm.Usage{
				Input: usage.Input, Output: usage.Output, Total: usage.Total,
				Cached: usage.InputDetails.Cached, Reasoning: usage.OutputDetails.Reasoning,
				Reported: true,
			})
		}
		for _, choice := range item.Choices {
			if choice.Delta.Content != "" && callbacks.Delta != nil {
				callbacks.Delta(choice.Delta.Content)
			}
		}
		return false, nil
	}
	for scanner.Scan() {
		line := scanner.Text()
		if line == "" {
			done, err := deliver()
			if done || err != nil {
				return err
			}
		} else if value, ok := strings.CutPrefix(line, "data:"); ok {
			data.WriteString(strings.TrimPrefix(value, " "))
			data.WriteByte('\n')
			if data.Len() > 1<<20 {
				return errors.New("文本模型的流式事件过长")
			}
		}
	}
	if err := scanner.Err(); err != nil {
		return fmt.Errorf("读取文本模型流: %w", err)
	}
	if done, err := deliver(); done || err != nil {
		return err
	}
	return io.ErrUnexpectedEOF
}
