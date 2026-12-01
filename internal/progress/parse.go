package progress

import (
	"context"
	_ "embed"
	"encoding/json"
	"errors"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"

	"cv/internal/core/llmcall"
	"cv/internal/llm"
	"cv/internal/llm/redact"
)

const (
	interview      = "interview"
	assessment     = "assessment"
	rejection      = "rejection"
	intent         = "intent"
	offer          = "offer"
	positive       = "positive"
	contactRequest = "contact_request"
	resumeSent     = "resume_sent"
	other          = "other"
)

//go:embed signal.schema.json
var signalSchema json.RawMessage

//go:embed parse-v1.txt
var parsePrompt string

var externalLink = regexp.MustCompile(`(?i)https?://[^\s<>"'，。；、！？（）【】]+`)

type Signal struct {
	Kind         string `json:"kind"`
	Quote        string `json:"quote,omitempty"`
	Company      string `json:"company,omitempty"`
	Role         string `json:"role,omitempty"`
	Round        string `json:"round,omitempty"`
	Format       string `json:"format,omitempty"`
	Place        string `json:"place,omitempty"`
	LinkNote     string `json:"link_note,omitempty"`
	URL          string `json:"url,omitempty"`
	StartsAt     int64  `json:"starts_at,omitempty"`
	EndsAt       int64  `json:"ends_at,omitempty"`
	Deadline     int64  `json:"deadline,omitempty"`
	PositiveKind string `json:"positive_kind,omitempty"`
	// Summary 是主模型写的一两句摘要，助手用「最近的求职邮件」工具读
	Summary string `json:"summary,omitempty"`
	// Triage 为 "jev" 表示邮件分拣判为与求职无关，没交给主模型（不是模型输出的字段）
	Triage string `json:"triage,omitempty"`
	note   string
}

type externalMessage struct {
	Subject string `json:"subject,omitempty"`
	Body    string `json:"body"`
}

func (s *Service) parse(ctx context.Context, source externalMessage, at time.Time, kind llm.Task, scope redact.Scope, taskID *int64) (Signal, error) {
	if s.deps.Caller == nil {
		return Signal{}, errors.New("进度识别尚未接入模型")
	}
	session, err := s.deps.Caller.Session(ctx, scope)
	if err != nil {
		return Signal{}, err
	}
	// 测评的私有链接也只在本机。形如「链接 1」的本次调用别名在校验原话前还原。
	prefix := "【外部链接"
	for strings.Contains(source.Subject, prefix) || strings.Contains(source.Body, prefix) {
		prefix += "链"
	}
	var links []string
	hideLinks := func(raw string) string {
		return externalLink.ReplaceAllStringFunc(raw, func(link string) string {
			clean := strings.TrimRight(link, ".,;)")
			links = append(links, clean)
			return prefix + strconv.Itoa(len(links)) + "】" + strings.TrimPrefix(link, clean)
		})
	}
	masked := externalMessage{}
	masked.Subject, err = session.Mask(ctx, hideLinks(source.Subject))
	if err != nil {
		return Signal{}, err
	}
	masked.Body, err = session.Mask(ctx, hideLinks(source.Body))
	if err != nil {
		return Signal{}, err
	}
	block, err := json.Marshal(struct {
		External externalMessage `json:"external_message"`
	}{masked})
	if err != nil {
		return Signal{}, err
	}
	result, err := s.deps.Caller.Call(ctx, llmcall.Request{
		Scope: scope, Background: taskID != nil,
		Call: llm.CallRequest{
			Task: kind, TaskID: taskID, PromptVersion: "v1", OutputSchema: signalSchema, MaxTokens: 1800,
			SystemPrompt: parsePrompt + "\n消息时间与时区：" + at.Format(time.RFC3339),
			Messages:     []llm.Message{{Role: llm.RoleUser, Parts: []llm.Part{{Text: string(block)}}}},
		},
	})
	if err != nil {
		return Signal{}, err
	}
	var parsed Signal
	if json.Unmarshal(result.JSON, &parsed) != nil {
		return Signal{}, errors.New("进度识别结果格式无效")
	}
	parsed.Triage = ""
	for i, link := range links {
		alias := prefix + strconv.Itoa(i+1) + "】"
		parsed.Quote = strings.ReplaceAll(parsed.Quote, alias, link)
		parsed.URL = strings.ReplaceAll(parsed.URL, alias, link)
		parsed.Place = strings.ReplaceAll(parsed.Place, alias, link)
	}
	if err := validateSignal(source, parsed); err != nil {
		return Signal{}, err
	}
	return parsed, nil
}

func validateSignal(source externalMessage, signal Signal) error {
	switch signal.Kind {
	case interview, assessment, rejection, intent, offer, positive, contactRequest, other:
	default:
		return errors.New("进度识别种类无效")
	}
	contains := func(text string) bool {
		return strings.Contains(source.Body, text) || strings.Contains(source.Subject, text)
	}
	if (signal.Kind != other || signal.Quote != "") && (strings.TrimSpace(signal.Quote) == "" || !contains(signal.Quote)) {
		return errors.New("进度识别的引用不在原文中")
	}
	if signal.URL != "" && (!isWebURL(signal.URL) || !contains(signal.URL)) {
		return errors.New("进度识别的链接不在原文中")
	}
	if signal.StartsAt < 0 || signal.EndsAt < 0 || signal.Deadline < 0 ||
		(signal.EndsAt != 0 && (signal.StartsAt == 0 || signal.EndsAt <= signal.StartsAt)) {
		return errors.New("进度识别的时段无效")
	}
	return nil
}

func isWebURL(raw string) bool {
	u, err := url.Parse(raw)
	return err == nil && (u.Scheme == "http" || u.Scheme == "https") && u.Hostname() != "" && u.User == nil
}
