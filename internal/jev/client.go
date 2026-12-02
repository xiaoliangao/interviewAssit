// Package jev 调用 TypeSafe 的结构化决策接口。
package jev

import (
	"bytes"
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"

	"cv/internal/llm"
	"cv/internal/llm/redact"
	"cv/internal/llm/sentlog"
	"cv/internal/store/sqlitegen"
)

const (
	DefaultModel = "jev-1.14.0"
	ModelSetting = "jev.model"
	// ViaSetting：Jev 走 TypeSafe 官方（密钥文件里 jev 一节的 key）还是 OpenRouter（借服务商里 OpenRouter 的 key）。
	ViaSetting    = "jev.via"
	ViaOfficial   = "official"
	ViaOpenRouter = "openrouter"
	maxBody       = 32 << 20
)

var (
	ErrUnconfigured = errors.New("尚未配置 Jev 密钥")
)

type Config struct {
	SentLog *sentlog.Log
	BaseURL string
	Secrets interface {
		Read() (map[string]json.RawMessage, error)
	}
	HTTP *http.Client
	DB   interface {
		GetSetting(context.Context, string) (json.RawMessage, error)
		InsertUsage(context.Context, sqlitegen.InsertUsageParams) (int64, error)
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

// Via 读设置里 Jev 走哪条路，没设过是官方。
func (c *Client) Via(ctx context.Context) (string, error) {
	via := ViaOfficial
	if c.config.DB == nil {
		return via, nil
	}
	raw, err := c.config.DB.GetSetting(ctx, ViaSetting)
	if errors.Is(err, sql.ErrNoRows) {
		return via, nil
	}
	if err != nil {
		return "", err
	}
	if json.Unmarshal(raw, &via) != nil || via != ViaOfficial && via != ViaOpenRouter {
		return "", errors.New("Jev 的调用方式设置无效")
	}
	return via, nil
}

// target 是这次调用的地址根和 key：官方是 TypeSafe，OpenRouter 是服务商里 OpenRouter 的地址（去掉 /v1）和它的 key。
type target struct {
	provider, via, base, key string
}

func (c *Client) target(ctx context.Context) (target, error) {
	via, err := c.Via(ctx)
	if err != nil {
		return target{}, err
	}
	if via == ViaOfficial {
		key, err := c.key()
		return target{provider: "typesafe", via: via, base: c.config.BaseURL, key: key}, err
	}
	if c.config.Secrets == nil {
		return target{}, ErrUnconfigured
	}
	fields, err := c.config.Secrets.Read()
	if err != nil {
		return target{}, errors.New("无法读取模型服务商配置")
	}
	account, err := llm.FindOpenRouter(fields)
	if err != nil {
		return target{}, err
	}
	return target{provider: account.Provider, via: via, base: account.APIRoot(), key: account.APIKey}, nil
}

// Configured：按当前的调用方式，有没有能用的 key（官方看 jev 一节，OpenRouter 看服务商）。
func (c *Client) Configured(ctx context.Context) bool {
	if ctx.Err() != nil {
		return false
	}
	_, err := c.target(ctx)
	return err == nil
}

// openRouterModel：OpenRouter 上 Jev 在 typesafe/ 名下，只到小版本（jev-1.14.0 → typesafe/jev-1.14）。
// 已带命名空间的型号原样用。
func openRouterModel(model string) string {
	if strings.Contains(model, "/") {
		return model
	}
	if m := patchVersion.FindStringSubmatch(model); m != nil {
		model = m[1]
	}
	return "typesafe/" + model
}

var patchVersion = regexp.MustCompile(`^(jev-[0-9]+\.[0-9]+)\.[0-9]+$`)

// releaseDate 是 OpenRouter 在型号后面加的发布日期（12-01 实测回 typesafe/jev-1.14-20261014）
var releaseDate = regexp.MustCompile(`-20[0-9]{6}$`)

// sameModel：响应里的型号和请求的是同一个（OpenRouter 可能回 typesafe/jev-1.14、jev-1.14 或带发布日期的
// typesafe/jev-1.14-20261014）。
func sameModel(got, want string) bool {
	canonical := func(m string) string {
		m = strings.TrimPrefix(strings.TrimPrefix(m, "~"), "typesafe/")
		m = releaseDate.ReplaceAllString(m, "")
		if p := patchVersion.FindStringSubmatch(m); p != nil {
			m = p[1]
		}
		return m
	}
	return got == want || canonical(got) == canonical(want)
}

func (c *Client) Decide(ctx context.Context, request Request) (Answers, error) {
	var empty Answers
	to, err := c.target(ctx)
	if err != nil {
		return empty, err
	}
	if c.config.DB == nil || c.config.Redactor == nil {
		return empty, errors.New("Jev 需要用量记录与脱敏配置")
	}
	if request.Task == "" {
		return empty, errors.New("Jev 请求缺少任务名")
	}
	if request.TraceID == "" {
		request.TraceID = "jev-" + rand.Text()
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
	if to.via == ViaOpenRouter {
		model = openRouterModel(model)
	}
	session, err := c.config.Redactor.Session(ctx, request.Scope)
	if err != nil {
		return empty, err
	}
	payload, err := maskedRequest(ctx, session, model, request)
	if err != nil {
		return empty, err
	}
	address, err := url.Parse(strings.TrimRight(to.base, "/") + "/v1/systemone")
	if err != nil || address.Hostname() == "" || address.User != nil || address.RawQuery != "" || address.Fragment != "" ||
		address.Scheme != "https" && !(address.Scheme == "http" && (address.Hostname() == "127.0.0.1" || address.Hostname() == "::1" || address.Hostname() == "localhost")) {
		return empty, errors.New("Jev 服务地址无效")
	}
	var masked struct {
		State     json.RawMessage
		Questions json.RawMessage
	}
	if err := json.Unmarshal(payload, &masked); err != nil {
		return empty, err
	}
	state := string(masked.State)
	if len(masked.State) > 0 && masked.State[0] == '"' {
		if err := json.Unmarshal(masked.State, &state); err != nil {
			return empty, err
		}
	}
	sent := sentlog.SentRecord{
		Task: request.Task, Provider: to.provider, Model: model,
		Parts: []sentlog.Part{{Role: "system", Text: string(masked.Questions)}, {Role: "user", Text: state}},
	}
	for attempt := 0; ; attempt++ {
		req, err := http.NewRequestWithContext(ctx, http.MethodPost, address.String(), bytes.NewReader(payload))
		if err != nil {
			return empty, errors.New("无法创建 Jev 请求")
		}
		req.Header.Set("Authorization", "Bearer "+to.key)
		req.Header.Set("Content-Type", "application/json")
		if err := ctx.Err(); err != nil {
			return empty, err
		}
		dispatch := c.config.SentLog.Track(sent)
		start := c.config.Now()
		answers, status, retryAfter, requestErr := c.send(req.WithContext(dispatch.Trace(ctx)), model, request.Questions)
		if status != 0 {
			dispatch.Start()
		} // 自定义 HTTP Transport 也可以直接返回响应。
		c.log(ctx, request, fmt.Sprintf("Jev task=%s bytes=%d elapsed_ms=%d status=%d", request.Task, len(payload), c.config.Now().Sub(start).Milliseconds(), status))
		var input, output *int64
		if answers.Usage != nil {
			input, output = &answers.Usage.InputTokens, &answers.Usage.OutputTokens
		}
		usageErr := errors.Join(c.recordUsage(ctx, request, model, answers.Usage), dispatch.Finish(input, output))
		if requestErr != nil || usageErr != nil || status == http.StatusOK {
			return answers, errors.Join(requestErr, usageErr)
		}
		if attempt == 2 || status != http.StatusTooManyRequests && status != 529 {
			return empty, fmt.Errorf("Jev 请求失败（HTTP %d）", status)
		}
		delay := time.Duration(1<<attempt) * 250 * time.Millisecond
		if retry, err := strconv.ParseInt(retryAfter, 10, 32); err == nil && retry >= 0 {
			delay = max(delay, time.Duration(retry)*time.Second)
		} else if at, err := http.ParseTime(retryAfter); err == nil {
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

func (c *Client) send(req *http.Request, model string, questions map[string]Question) (Answers, int, string, error) {
	response, err := c.config.HTTP.Do(req)
	if err != nil {
		if req.Context().Err() != nil {
			return Answers{}, 0, "", req.Context().Err()
		}
		return Answers{}, 0, "", errors.New("无法连接 Jev")
	}
	defer response.Body.Close()
	status := response.StatusCode
	if status != http.StatusOK {
		return Answers{}, status, response.Header.Get("Retry-After"), nil
	}
	body, err := io.ReadAll(io.LimitReader(response.Body, maxBody+1))
	if err != nil || len(body) > maxBody {
		return Answers{}, status, "", errors.New("无法读取 Jev 响应")
	}
	answers, err := parseAnswers(body, model, questions)
	if answers.Usage == nil {
		return Answers{}, status, "", err
	}
	return answers, status, "", err
}

func (c *Client) log(ctx context.Context, req Request, message string) {
	if c.config.Log != nil {
		_ = c.config.Log(context.WithoutCancel(ctx), req.TraceID, slog.LevelInfo, message)
	}
}
