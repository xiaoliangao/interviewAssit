package github

import (
	"context"
	"database/sql"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"strconv"
	"strings"

	"cv/internal/codescan"
	"cv/internal/core/llmcall"
	"cv/internal/llm"
	"cv/internal/llm/redact"
	"cv/internal/tasks"
)

const (
	pickBytes        = 32 << 10
	extractBytes     = 80 << 10
	pickOutput       = 3000
	extractOutput    = 6500
	maxRecentCommits = 100
)

//go:embed prompt/pick.txt
var pickPrompt string

//go:embed prompt/pick.json
var pickSchema json.RawMessage

//go:embed prompt/extract.txt
var extractPrompt string

//go:embed prompt/extract.json
var extractSchema json.RawMessage

type modelInput struct {
	Repository  repositoryInput   `json:"external_repository"`
	MaxFiles    int               `json:"max_files,omitempty"`
	Experiences []experienceInput `json:"experiences,omitempty"`
	Claims      []claimInput      `json:"existing_claims,omitempty"`
}

type repositoryInput struct {
	Readme   string        `json:"readme,omitempty"`
	Sections []string      `json:"sections,omitempty"`
	Commits  []commitInput `json:"commits,omitempty"`
	Files    []fileInput   `json:"files,omitempty"`
}

type experienceInput struct {
	ID    int64  `json:"id"`
	Title string `json:"title"`
}

type claimInput struct {
	Code string `json:"code"`
	Text string `json:"text"`
}

type commitInput struct {
	Hash    string `json:"hash"`
	Message string `json:"message"`
}

type fileInput struct {
	ID   string `json:"id"`
	Path string `json:"path"`
	Text string `json:"text,omitempty"`
}

type pickOutputModel struct {
	Files        []string `json:"files"`
	ExperienceID int64    `json:"experience_id"`
}

type extractedOutput struct {
	Claims []struct {
		Text    string
		Sources []citation
	}
	Matches []struct {
		Code    string
		Sources []citation
	}
}

type masker struct {
	session  *redact.Session
	excluded *regexp.Regexp
	login    *regexp.Regexp
	hits     int
}

func newMasker(session *redact.Session, token, login string, data snapshot) *masker {
	m := &masker{session: session}
	var values []string
	if token != "" {
		values = append(values, regexp.QuoteMeta(token))
	}
	seen := make(map[string]bool)
	for _, c := range data.Commits {
		if email := normalizeEmail(c.Email); email != "" && !seen[email] {
			seen[email] = true
			values = append(values, regexp.QuoteMeta(email))
		}
	}
	if len(values) > 0 {
		m.excluded = regexp.MustCompile("(?i)(?:" + strings.Join(values, "|") + ")")
	}
	if login != "" {
		m.login = regexp.MustCompile("(?i)\\b" + regexp.QuoteMeta(login) + "\\b")
	}
	return m
}

func (m *masker) mask(ctx context.Context, path, text string, code bool) (string, error) {
	text, hits := codescan.Redact(path, text)
	m.hits += len(hits)
	text = m.clean(text)
	if code {
		return m.session.MaskCode(ctx, text)
	}
	return m.session.Mask(ctx, text)
}

func (m *masker) clean(text string) string {
	if m.excluded != nil {
		text = m.excluded.ReplaceAllString(text, "[本机账号信息]")
	}
	if m.login != nil {
		text = m.login.ReplaceAllString(text, "[GitHub账号]")
	}
	// 仓库里的假占位符不能进入本机的还原表。
	return strings.NewReplacer("⟦", "〔", "⟧", "〕").Replace(text)
}

type payloadBudget int

func (b *payloadBudget) fit(value any) bool {
	raw, err := json.Marshal(value)
	n := len(raw) + 1
	if err != nil || n > int(*b) {
		return false
	}
	*b -= payloadBudget(n)
	return true
}

func (s *Service) call(ctx context.Context, task tasks.Task, scope redact.Scope, prompt string, schema json.RawMessage, version string, budget int, maxOutput int64, input modelInput, out any) error {
	raw, err := json.Marshal(input)
	if err != nil || len(raw) > budget {
		return errors.New("仓库资料超出模型发送上限")
	}
	result, err := s.deps.Caller.Call(ctx, llmcall.Request{Scope: scope, Background: true, Call: llm.CallRequest{
		Task: llm.TaskGitHubEvidence, TaskID: &task.ID, TraceID: task.TraceID,
		PromptVersion: version, SystemPrompt: prompt, OutputSchema: schema, MaxTokens: maxOutput,
		Messages: []llm.Message{{Role: llm.RoleUser, Parts: []llm.Part{{Text: string(raw)}}}},
	}})
	if err != nil {
		return err
	}
	if err := json.Unmarshal(result.JSON, out); err != nil {
		return errors.New("无法读取仓库模型的结构化结果")
	}
	return nil
}

func (s *Service) setting(ctx context.Context, key string, out any) error {
	raw, err := s.deps.DB.GetSetting(ctx, key)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	if err := json.Unmarshal(raw, out); err != nil {
		return fmt.Errorf("无法读取设置 %s", key)
	}
	return nil
}

func fileID(index int) string { return "F" + strconv.Itoa(index+1) }
