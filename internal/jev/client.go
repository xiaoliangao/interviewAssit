// Package jev 调用 TypeSafe 的结构化决策接口。
package jev

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"cv/internal/llm/redact"
	"cv/internal/store/sqlitegen"
)

const (
	DefaultModel = "jev-1.14.0"
	ModelSetting = "jev.model"
	maxBody      = 32 << 20
)

var (
	ErrUnconfigured = errors.New("尚未配置 Jev 密钥")
	ErrBudget       = errors.New("本月模型花费已达上限")
)

type Config struct {
	BaseURL string
	Secrets interface {
		Read() (map[string]json.RawMessage, error)
	}
	HTTP *http.Client
	DB   interface {
		GetSetting(context.Context, string) (json.RawMessage, error)
		InsertUsage(context.Context, sqlitegen.InsertUsageParams) (int64, error)
	}
	Budget interface {
		RemainingMicroCNY(context.Context) (int64, error)
	}
	Redactor interface {
		Session(context.Context, redact.Scope) (*redact.Session, error)
	}
	Now func() time.Time
	Log func(context.Context, string, slog.Level, string) error
}

type Client struct{ config Config }

func New(config Config) *Client {
	if config.BaseURL == "" {
		config.BaseURL = "https://api.typesafe.ai"
	}
	if config.HTTP == nil {
		config.HTTP = &http.Client{Timeout: 20 * time.Second}
	}
	httpClient := *config.HTTP
	httpClient.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	config.HTTP = &httpClient
	if config.Now == nil {
		config.Now = time.Now
	}
	return &Client{config: config}
}

func (c *Client) key() (string, error) {
	if c.config.Secrets == nil {
		return "", ErrUnconfigured
	}
	fields, err := c.config.Secrets.Read()
	if err != nil {
		return "", errors.New("无法读取 Jev 密钥配置")
	}
	var config struct {
		Key string `json:"api_key"`
	}
	if raw := fields["jev"]; len(raw) != 0 && json.Unmarshal(raw, &config) != nil {
		return "", errors.New("Jev 密钥配置格式无效")
	}
	key := strings.TrimSpace(config.Key)
	if key == "" {
		return "", ErrUnconfigured
	}
	return key, nil
}

func (c *Client) Configured(ctx context.Context) bool {
	if ctx.Err() != nil {
		return false
	}
	_, err := c.key()
	return err == nil
}

func (c *Client) Decide(ctx context.Context, request Request) (Answers, error) {
	var empty Answers
	key, err := c.key()
	if err != nil {
		return empty, err
	}
	if c.config.DB == nil || c.config.Budget == nil || c.config.Redactor == nil {
		return empty, errors.New("Jev 需要记账、预算与脱敏配置")
	}
	if request.Task == "" {
		return empty, errors.New("Jev 请求缺少任务名")
	}
	if err := c.checkBudget(ctx); err != nil {
		return empty, err
	}
	model := DefaultModel
	raw, err := c.config.DB.GetSetting(ctx, ModelSetting)
	if err == nil {
		if json.Unmarshal(raw, &model) != nil || strings.TrimSpace(model) != model || model == "" {
			return empty, errors.New("Jev 型号设置无效")
		}
	} else if !errors.Is(err, sql.ErrNoRows) {
		return empty, err
	}
	rate, err := c.exchangeRate(ctx)
	if err != nil {
		return empty, err
	}
	session, err := c.config.Redactor.Session(ctx, request.Scope)
	if err != nil {
		return empty, err
	}
	payload, err := maskedRequest(ctx, session, model, request)
	if err != nil {
		return empty, err
	}
	address, err := url.Parse(strings.TrimRight(c.config.BaseURL, "/") + "/v1/systemone")
	if err != nil || address.Hostname() == "" || address.User != nil || address.RawQuery != "" || address.Fragment != "" ||
		address.Scheme != "https" && !(address.Scheme == "http" && (address.Hostname() == "127.0.0.1" || address.Hostname() == "::1" || address.Hostname() == "localhost")) {
		return empty, errors.New("Jev 服务地址无效")
	}
	for attempt := 0; ; attempt++ {
		if attempt > 0 {
			if err := c.checkBudget(ctx); err != nil {
				return empty, err
			}
		}
		req, err := http.NewRequestWithContext(ctx, http.MethodPost, address.String(), bytes.NewReader(payload))
		if err != nil {
			return empty, errors.New("无法创建 Jev 请求")
		}
		req.Header.Set("Authorization", "Bearer "+key)
		req.Header.Set("Content-Type", "application/json")
		c.log(ctx, request, "Jev 请求 "+strings.ReplaceAll(string(payload), key, "[密钥]"))
		response, err := c.config.HTTP.Do(req)
		if err != nil {
			c.log(ctx, request, "Jev 请求未得到响应")
			if ctx.Err() != nil {
				return empty, ctx.Err()
			}
			return empty, errors.New("无法连接 Jev")
		}
		if response.StatusCode == http.StatusOK {
			body, readErr := io.ReadAll(io.LimitReader(response.Body, maxBody+1))
			response.Body.Close()
			if readErr != nil || len(body) > maxBody {
				return empty, errors.New("无法读取 Jev 响应")
			}
			answers, parseErr := parseAnswers(body, model, request.Questions)
			if answers.Usage == nil {
				c.log(ctx, request, "Jev 响应未提供有效用量")
				return empty, parseErr
			}
			cost, err := c.bill(context.WithoutCancel(ctx), request, model, *answers.Usage, rate)
			answers.CostMicroCNY = cost
			c.log(ctx, request, fmt.Sprintf("Jev 响应 input_tokens=%d output_tokens=%d 决策数=%d 有效=%t",
				answers.Usage.InputTokens, answers.Usage.OutputTokens, len(answers.Answers), parseErr == nil))
			return answers, errors.Join(err, parseErr)
		}
		response.Body.Close()
		status := response.StatusCode
		c.log(ctx, request, fmt.Sprintf("Jev 响应 HTTP %d", status))
		if attempt == 2 || status != http.StatusTooManyRequests && status != 529 {
			return empty, fmt.Errorf("Jev 请求失败（HTTP %d）", status)
		}
		delay := time.Duration(1<<attempt) * 250 * time.Millisecond
		if retry, err := strconv.ParseInt(response.Header.Get("Retry-After"), 10, 32); err == nil && retry >= 0 {
			delay = max(delay, time.Duration(retry)*time.Second)
		} else if at, err := http.ParseTime(response.Header.Get("Retry-After")); err == nil {
			delay = max(delay, at.Sub(c.config.Now()))
		}
		if delay > 30*time.Second {
			return empty, fmt.Errorf("Jev 暂时不可用（HTTP %d）", status)
		}
		timer := time.NewTimer(delay)
		select {
		case <-timer.C:
		case <-ctx.Done():
			timer.Stop()
			return empty, ctx.Err()
		}
	}
}

func (c *Client) checkBudget(ctx context.Context) error {
	remaining, err := c.config.Budget.RemainingMicroCNY(ctx)
	if err == nil && remaining <= 0 {
		return ErrBudget
	}
	return err
}

func (c *Client) log(ctx context.Context, req Request, message string) {
	if c.config.Log != nil {
		trace := req.TraceID
		if trace == "" {
			trace = fmt.Sprintf("jev-%s-%d", req.Task, req.Scope.ID)
		}
		_ = c.config.Log(context.WithoutCancel(ctx), trace, slog.LevelInfo, message)
	}
}
