package rank

import (
	"context"
	"database/sql"
	_ "embed"
	"encoding/json"
	"errors"
	"regexp"
	"slices"
	"strings"

	"cv/internal/core/llmcall"
	"cv/internal/jobs"
	"cv/internal/llm"
	"cv/internal/llm/redact"
	"cv/internal/profile"
)

const scoreVersion = "score-v2"

//go:embed prompt/parse-v1.md
var parsePrompt string

//go:embed prompt/score-v2.md
var scorePrompt string

var jdKeys = []string{"graduation", "degree", "majors", "start_by", "intern_months", "days_per_week", "cities", "salary", "daily_pay", "skills", "tags"}
var parseSchema = makeParseSchema()
var resumeSchema = makeScoreSchema(jobs.ResumeDimensions)
var companySchema = makeScoreSchema([]jobs.DimensionDef{{Key: "company_type"}})

type schema = map[string]any

func objectSchema(properties map[string]schema, required ...string) schema {
	result := schema{"type": "object", "properties": properties, "additionalProperties": false}
	if len(required) > 0 {
		result["required"] = required
	}
	return result
}

func arraySchema(element schema) schema { return schema{"type": "array", "items": element} }

func makeParseSchema() json.RawMessage {
	text := schema{"type": "string", "minLength": 1}
	count := schema{"type": "integer", "minimum": 1}
	price := schema{"type": "number", "minimum": 0}
	priceRange := objectSchema(map[string]schema{"min": price, "max": price}, "min", "max")
	properties := make(map[string]schema, len(jdKeys))
	for _, key := range jdKeys {
		value := text
		switch key {
		case "graduation":
			value = arraySchema(schema{"type": "integer", "minimum": 2000, "maximum": 2099})
		case "intern_months", "days_per_week":
			value = count
		case "salary", "daily_pay":
			value = priceRange
		case "majors", "cities", "skills", "tags":
			value = arraySchema(text)
		}
		properties[key] = objectSchema(map[string]schema{"value": value, "quote": text, "vague": {"type": "boolean"}}, "value", "quote")
	}
	raw, _ := json.Marshal(objectSchema(properties))
	return raw
}

func makeScoreSchema(defs []jobs.DimensionDef) json.RawMessage {
	nullableText := schema{"type": []string{"string", "null"}}
	dimension := objectSchema(map[string]schema{
		"score":  {"type": []string{"integer", "null"}, "minimum": 0, "maximum": 100},
		"claims": arraySchema(schema{"type": "string"}), "quote": nullableText, "reason": nullableText,
	}, "score")
	properties := make(map[string]schema, len(defs))
	for _, def := range defs {
		properties[def.Key] = dimension
	}
	raw, _ := json.Marshal(objectSchema(map[string]schema{"dimensions": objectSchema(properties)}, "dimensions"))
	return raw
}

type privacyRules struct {
	public   *regexp.Regexp
	all      *regexp.Regexp
	patterns func(string) string
}

type registryValues map[string]string

func (values registryValues) Values(context.Context) (map[string]string, error) { return values, nil }

func (p privacyRules) localMask(text string) string {
	return p.strip(p.patterns(text), true)
}

type modelSession struct {
	privacyRules
	caller  llmcall.Caller
	scope   redact.Scope
	taskID  *int64
	traceID string
	session *redact.Session
}

func (m *modelSession) mask(ctx context.Context, text string, private bool) (string, error) {
	if m.session == nil {
		if m.caller == nil {
			return "", scoreFailure{reason: "岗位评分模型未初始化"}
		}
		session, err := m.caller.Session(ctx, m.scope)
		if err != nil {
			return "", err
		}
		if session == nil {
			return "", scoreFailure{reason: "岗位评分脱敏会话不可用"}
		}
		m.session = session
	}
	// 先用公共脱敏层识别变形号码及姓名，再移除未覆盖的登记值。
	masked, err := m.session.Mask(ctx, text)
	if err != nil {
		return "", err
	}
	return m.strip(masked, private), nil
}

var placeholder = regexp.MustCompile(`⟦[A-Z][A-Z0-9]*_[1-9][0-9]*⟧|\[已脱敏\]`)

func (p privacyRules) strip(text string, all bool) string {
	rule := p.public
	if all {
		rule = p.all
	}
	if rule == nil {
		return text
	}
	var output strings.Builder
	start := 0
	for _, index := range placeholder.FindAllStringIndex(text, -1) {
		output.WriteString(rule.ReplaceAllString(text[start:index[0]], "[已脱敏]"))
		output.WriteString(text[index[0]:index[1]])
		start = index[1]
	}
	output.WriteString(rule.ReplaceAllString(text[start:], "[已脱敏]"))
	return output.String()
}

func registryRule(values []string) *regexp.Regexp {
	if len(values) == 0 {
		return nil
	}
	slices.SortFunc(values, func(a, b string) int { return len(b) - len(a) })
	for i, value := range values {
		values[i] = regexp.QuoteMeta(value)
	}
	return regexp.MustCompile("(?i:" + strings.Join(values, "|") + ")")
}

func (s *Service) profilePrivacy(ctx context.Context) (education, privacyRules, error) {
	rows, err := s.profile.RegistryFields(ctx)
	if err != nil {
		return education{}, privacyRules{}, scoreFailure{reason: "无法读取岗位评分使用的登记资料"}
	}
	var edu education
	values := make(registryValues)
	var publicValues, allValues []string
	for _, field := range rows {
		if !field.Set {
			continue
		}
		value := field.Display
		if field.Identity {
			value, err = s.profile.RevealRegistry(ctx, field.Key)
			if err != nil {
				return education{}, privacyRules{}, scoreFailure{reason: "无法核对岗位评分的身份脱敏"}
			}
		}
		value = strings.TrimSpace(value)
		if value == "" {
			continue
		}
		values[field.Key] = value
		allValues = append(allValues, value)
		// 只有通用的学历、专业和城市术语可以留在公开 JD 里。
		publicTerm := false
		switch {
		case strings.HasPrefix(field.Key, "edu[") && strings.HasSuffix(field.Key, "].degree"):
			level := degreeLevel(value)
			edu.degree = max(edu.degree, level)
			publicTerm = level > 0
		case strings.HasPrefix(field.Key, "edu[") && strings.HasSuffix(field.Key, "].major"):
			edu.majors = append(edu.majors, value)
			publicTerm = majorCategory(value) != ""
		case field.Key == "profile.city":
			publicTerm = majorCity(cityName(value))
		}
		if !publicTerm {
			publicValues = append(publicValues, value)
		}
	}
	var aliases []string
	if raw, err := s.db.GetSetting(ctx, "models.redact_names"); err == nil {
		if err := json.Unmarshal(raw, &aliases); err != nil {
			return education{}, privacyRules{}, scoreFailure{reason: "名称脱敏设置格式无效"}
		}
	} else if !errors.Is(err, sql.ErrNoRows) {
		return education{}, privacyRules{}, err
	}
	patterns, err := redact.NewLogMasker(ctx, values, redact.Options{Organizations: aliases, Schools: aliases})
	return edu, privacyRules{public: registryRule(publicValues), all: registryRule(allValues), patterns: patterns}, err
}

type externalBlock struct {
	Text string `json:"external_jd"`
}

func externalPart(jd string) llm.Part {
	// 用 JSON 字符串框住外部正文，网页里的标记不能结束这个块。
	return jsonPart(externalBlock{Text: jd})
}

func jsonPart(value any) llm.Part {
	raw, _ := json.Marshal(value)
	return llm.Part{Text: string(raw)}
}

func (s *Service) call(ctx context.Context, model *modelSession, task llm.Task, version, prompt string, output json.RawMessage, parts []llm.Part) (llmcall.Result, error) {
	reply, err := s.caller.Call(ctx, llmcall.Request{
		Background: true, Scope: model.scope,
		Call: llm.CallRequest{
			Task: task, TaskID: model.taskID, TraceID: model.traceID, SystemPrompt: prompt,
			PromptVersion: version, OutputSchema: output, MaxTokens: 3500,
			Messages: []llm.Message{{Role: llm.RoleUser, Parts: parts}},
		},
	})
	if err == nil {
		return reply, nil
	}
	reason, content := modelFailureReason(err)
	if content {
		return reply, contentFailure(reason)
	}
	if model.taskID != nil {
		stage := "岗位打分"
		if task == llm.TaskParseJob {
			stage = "解析岗位描述"
		}
		return reply, scoreFailure{reason: stage + "失败：" + reason, cause: err}
	}
	return reply, err
}

type contentFailure string

func (e contentFailure) Error() string { return string(e) }

func modelFailureReason(err error) (reason string, content bool) {
	// 只使用已分类的原因，底层错误链可能带有岗位原文。
	var invalid *llm.StructuredOutputError
	var incomplete *llm.IncompleteOutputError
	var provider *llm.ProviderError
	var blocked *llmcall.ProviderBlockedError
	var accounting *llm.AccountingError
	switch {
	case errors.As(err, &provider):
		return (&llm.ProviderError{Provider: provider.Provider, Kind: provider.Kind, Status: provider.Status}).Error(), false
	case errors.As(err, &blocked):
		return (&llm.ProviderError{Provider: blocked.Provider, Kind: blocked.Kind}).Error(), false
	case errors.As(err, &accounting):
		return "记录模型用量失败", false
	case errors.Is(err, redact.ErrUnknownPlaceholder):
		return redact.ErrUnknownPlaceholder.Error(), false
	case errors.As(err, &invalid):
		return "模型回答未通过结构校验", true
	case errors.As(err, &incomplete):
		return "模型回答不完整", true
	default:
		return "模型调用未完成，请检查模型配置后重试", false
	}
}

func modelName(model llm.ModelRef) string {
	if model.Provider == "" {
		return model.Model
	}
	if model.Model == "" {
		return model.Provider
	}
	return model.Provider + "/" + model.Model
}

type sentClaim struct {
	Code        string                 `json:"code"`
	Kind        profile.ExperienceKind `json:"kind"`
	Text        string                 `json:"text"`
	Involvement profile.Involvement    `json:"involvement"`
	HasMetric   bool                   `json:"has_metric"`
	Backed      bool                   `json:"backed"`
}

type modelInput struct {
	Mode        string      `json:"mode"`
	Claims      []sentClaim `json:"claims,omitempty"`
	Preferences []string    `json:"preferences,omitempty"`
}

type assessment struct {
	Score  *int     `json:"score"`
	Claims []string `json:"claims,omitempty"`
	Reason string   `json:"reason,omitempty"`
	Quote  string   `json:"quote,omitempty"`
}

type assessments struct {
	Dimensions map[string]assessment `json:"dimensions"`
}

var claimCode = regexp.MustCompile(`^E[0-9]{2,}$`)

func (m *modelSession) claims(ctx context.Context, experiences []profile.Experience) ([]sentClaim, error) {
	claims := make([]sentClaim, 0)
	for _, experience := range experiences {
		for _, claim := range experience.Claims {
			if !claimCode.MatchString(claim.Code) || strings.TrimSpace(claim.Text) == "" {
				continue
			}
			// 用实际送出的最小要点，不附带组织、时间或来源地址。
			text, err := m.mask(ctx, claim.Text, true)
			if err != nil {
				return nil, err
			}
			claims = append(claims, sentClaim{
				Code: claim.Code, Kind: experience.Kind, Text: text, Involvement: claim.Involvement,
				HasMetric: claim.HasMetric, Backed: claim.Backed,
			})
		}
	}
	return claims, nil
}

func (s *Service) assess(ctx context.Context, model *modelSession, input modelInput, jd string, output json.RawMessage) (assessments, string, error) {
	reply, err := s.call(ctx, model, llm.TaskScore, scoreVersion, scorePrompt, output, []llm.Part{jsonPart(input), externalPart(jd)})
	if err != nil {
		return assessments{}, "", err
	}
	var answer assessments
	if err := json.Unmarshal(reply.JSON, &answer); err != nil || answer.Dimensions == nil {
		return assessments{}, "", contentFailure("岗位评分模型输出格式无效")
	}
	return answer, modelName(reply.Model), nil
}

func (m *modelSession) scrubAssessments(ctx context.Context, answer assessments, defs []jobs.DimensionDef) (assessments, error) {
	safe := assessments{Dimensions: make(map[string]assessment, len(answer.Dimensions))}
	for _, def := range defs {
		dimension, ok := answer.Dimensions[def.Key]
		if !ok {
			continue
		}
		dimension.Claims = slices.Clone(dimension.Claims)
		for i, code := range dimension.Claims {
			if !claimCode.MatchString(code) {
				masked, err := m.mask(ctx, code, true)
				if err != nil {
					return assessments{}, err
				}
				dimension.Claims[i] = masked
			}
		}
		var err error
		dimension.Reason, err = m.mask(ctx, dimension.Reason, true)
		if err != nil {
			return assessments{}, err
		}
		dimension.Quote, err = m.mask(ctx, dimension.Quote, true)
		if err != nil {
			return assessments{}, err
		}
		safe.Dimensions[def.Key] = dimension
	}
	return safe, nil
}
