package github

import (
	"context"
	"database/sql"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"math"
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

type Estimate struct {
	MaximumMicroCNY   *int64 `json:"maximum_micro_cny"`
	RemainingMicroCNY int64  `json:"remaining_micro_cny"`
	PriceKnown        bool   `json:"price_known"`
	Message           string `json:"message,omitempty"`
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

func (s *Service) Estimate(ctx context.Context, id int64) (Estimate, error) {
	r, err := s.repo(ctx, id)
	if err != nil {
		return Estimate{}, err
	}
	if err := r.canExtract(); err != nil {
		return Estimate{}, err
	}
	var result Estimate
	if b, ok := s.deps.Caller.(interface {
		RemainingMicroCNY(context.Context) (int64, error)
	}); ok {
		result.RemainingMicroCNY, err = b.RemainingMicroCNY(ctx)
	} else {
		result.RemainingMicroCNY, err = s.remaining(ctx)
	}
	if err != nil {
		return result, err
	}
	var routing llm.Routing
	var prices map[string]llm.Price
	var rates map[string]float64
	for _, setting := range []struct {
		key string
		out any
	}{
		{"models.routing", &routing}, {"models.prices", &prices}, {"fx.rates", &rates},
	} {
		if err := s.setting(ctx, setting.key, setting.out); err != nil {
			return result, err
		}
	}
	primary, fallback, err := routing.Resolve(llm.TaskGitHubEvidence)
	if err != nil {
		result.Message = "尚未配置 GitHub 要点提取的模型单价"
		return result, nil
	}
	// 以每个输入字节估一个 token，另留网关 JSON 约束和服务商封装的余量。
	input := float64(pickBytes + extractBytes + len(pickPrompt) + len(extractPrompt) + len(pickSchema) + len(extractSchema) + 4096)
	output := float64(pickOutput + extractOutput)
	var total, maxAttempt float64
	for _, model := range []llm.ModelRef{primary, fallback} {
		if model == (llm.ModelRef{}) {
			continue
		}
		price, ok := prices[model.Provider+"/"+model.Model]
		rate := rates[price.Currency]
		if price.Currency == "CNY" {
			rate = 1
		}
		if !ok || rate <= 0 || price.InputMicroPerMillion < 0 || price.OutputMicroPerMillion < 0 {
			result.Message = "所配置的模型单价或人民币汇率未知"
			return result, nil
		}
		in := max(price.InputMicroPerMillion, price.WriteMicroPerMillion, price.ReadMicroPerMillion)
		attempt := math.Ceil(rate * (input*float64(in) + output*float64(price.OutputMicroPerMillion)) / 1_000_000)
		total += 3 * attempt
		maxAttempt = max(maxAttempt, attempt)
	}
	// 每个模型至多三次服务请求，另有一次结构校验重试。
	total += maxAttempt
	if math.IsNaN(total) || total >= math.Exp2(63) {
		return result, errors.New("模型预计花费超出可计算范围")
	}
	amount := int64(total)
	result.PriceKnown, result.MaximumMicroCNY = true, &amount
	return result, nil
}

func (s *Service) remaining(ctx context.Context) (int64, error) {
	limit := float64(100)
	if err := s.setting(ctx, "budget.monthly_cny", &limit); err != nil {
		return 0, err
	}
	limit = math.Round(limit * 1_000_000)
	if math.IsNaN(limit) || limit < 0 || limit >= math.Exp2(63) {
		return 0, errors.New("月度模型花费上限无效")
	}
	spent, err := s.deps.DB.MonthlyUsage(ctx, s.deps.Now())
	return max(int64(limit)-spent, 0), err
}

func fileID(index int) string { return "F" + strconv.Itoa(index+1) }
