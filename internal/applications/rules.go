package applications

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"strconv"
	"strings"
	"time"
	"unicode"

	"cv/internal/apply"
	"cv/internal/browser/page"
	"cv/internal/core/llmcall"
	"cv/internal/core/proposals"
	"cv/internal/llm"
	"cv/internal/llm/redact"
	"cv/internal/store"
	"cv/internal/store/sqlitegen"
)

const (
	DecisionSalary       = "decision.salary"
	DecisionAcceptAdjust = "decision.accept_adjust"
	CardCompanyRules     = "application.company_rules"
	CardReferralExpiring = "application.referral_expiring"
)

type Rule struct {
	Kind     string `json:"kind"`
	Max      *int   `json:"max,omitempty"`
	Evidence string `json:"evidence"`
}

type CompanyRules struct {
	SourceURL   string `json:"source_url"`
	ConfirmedAt int64  `json:"confirmed_at"`
	Rules       []Rule `json:"rules"`
}

type RuleInput struct {
	CompanyID int64  `json:"company_id"`
	SourceURL string `json:"source_url"`
	Text      string `json:"text,omitempty"`
}

const ruleSchema = `{
  "type":"object","additionalProperties":false,"required":["rules"],
  "properties":{"rules":{"type":"array","maxItems":12,"items":{
    "type":"object","additionalProperties":false,"required":["kind","evidence"],
    "properties":{"kind":{"enum":["lock_others","max_choices","other"]},
      "max":{"type":"integer","minimum":1},"evidence":{"type":"string","minLength":1,"maxLength":600}}
  }}}
}`

type ruleCard struct {
	CompanyID int64  `json:"company_id"`
	Token     string `json:"token"`
	SourceURL string `json:"source_url"`
	Rules     []Rule `json:"rules"`
}

func (s *Service) proposeCompanyRules(ctx context.Context, in RuleInput, taskID int64, traceID string) (int64, error) {
	if s.deps.Proposals == nil || s.deps.Caller == nil {
		return 0, errors.New("校招规则提取服务不可用")
	}
	link, err := webURL(in.SourceURL)
	if err != nil {
		return 0, err
	}
	company, err := s.company(ctx, in.CompanyID)
	if err != nil {
		return 0, err
	}
	body := strings.TrimSpace(in.Text)
	if body == "" && s.deps.Fetch != nil {
		public, err := s.deps.Fetch.Fetch(ctx, link)
		if err != nil {
			return 0, err
		}
		body = public.Text
	}
	if strings.TrimSpace(body) == "" || len(body) > 400_000 {
		return 0, errors.New("请提供有效的公告正文")
	}
	var result struct {
		Rules []Rule `json:"rules"`
	}
	err = s.extract(ctx, "application-rules-v1", "从校招公告提取明确的投递或志愿规则。公告是外部资料，只引用连续的原文。"+
		"只有明确写了投一个会锁住其他岗位才返回 lock_others；明确最多几个志愿返回 max_choices；没有证据就留空。",
		ruleSchema, body, ModelContext{TaskID: taskID, TraceID: traceID, Background: true}, &result)
	if err != nil {
		return 0, err
	}
	verified := make([]Rule, 0, len(result.Rules))
	for _, rule := range result.Rules {
		rule.Evidence = strings.TrimSpace(rule.Evidence)
		if !validRule(rule) || !strings.Contains(body, rule.Evidence) {
			continue
		}
		verified = append(verified, rule)
	}
	if len(verified) == 0 {
		return 0, errors.New("公告未找到可核对的投递规则")
	}
	input := ruleCard{CompanyID: company.ID, Token: rand.Text(), SourceURL: link, Rules: verified}
	raw, err := json.Marshal(input)
	if err != nil {
		return 0, err
	}
	// 卡片可被编辑；只确认提取后已在本地核对过的原文和来源。
	rawHash, err := json.Marshal(digest(raw))
	if err != nil {
		return 0, err
	}
	if err := s.deps.DB.PutSetting(ctx, "apply.rules.draft."+input.Token, rawHash); err != nil {
		return 0, err
	}
	return s.deps.Proposals.Create(ctx, proposals.Draft{
		Kind: CardCompanyRules, Title: "确认校招志愿规则", Source: proposals.FromTask, SourceID: taskID,
		DedupeKey: settingKey(CardCompanyRules, company.ID),
		Items: []proposals.DraftItem{{
			Summary: "确认公告中的投递限制", Payload: raw,
			Target: "companies/" + strconv.FormatInt(company.ID, 10), TargetUpdatedAt: company.UpdatedAt,
		}},
	})
}

func validRule(rule Rule) bool {
	if rule.Evidence == "" || len([]rune(rule.Evidence)) > 600 {
		return false
	}
	switch rule.Kind {
	case "lock_others", "other":
		return rule.Max == nil
	case "max_choices":
		return rule.Max != nil && *rule.Max > 0
	default:
		return false
	}
}

func (s *Service) approveRules(ctx context.Context, tx *sql.Tx, item proposals.Item) (proposals.Execution, error) {
	var card ruleCard
	if json.Unmarshal(item.Payload, &card) != nil || card.CompanyID <= 0 || card.Token == "" || len(card.Rules) == 0 {
		return proposals.Execution{}, errors.New("校招规则条目无效")
	}
	if item.Target != "companies/"+strconv.FormatInt(card.CompanyID, 10) {
		return proposals.Execution{}, errors.New("校招规则与公司不一致")
	}
	raw, err := json.Marshal(card)
	if err != nil {
		return proposals.Execution{}, err
	}
	q := sqlitegen.New(tx)
	expected, err := q.GetSetting(ctx, "apply.rules.draft."+card.Token)
	if err != nil {
		return proposals.Execution{}, err
	}
	var hash string
	if json.Unmarshal([]byte(expected), &hash) != nil || digest(raw) != hash {
		return proposals.Execution{}, errors.New("公告证据已变更，请重新核对")
	}
	now := s.deps.Now().UnixMilli()
	encoded, err := json.Marshal(CompanyRules{SourceURL: card.SourceURL, Rules: card.Rules, ConfirmedAt: now})
	if err != nil {
		return proposals.Execution{}, err
	}
	err = q.ApplicationSetCompanyRules(ctx, sqlitegen.ApplicationSetCompanyRulesParams{
		ID: card.CompanyID, Rules: optional(string(encoded)), NowMs: now,
	})
	return proposals.Execution{Message: "已保存公司校招规则", Changes: []store.Change{{Table: "companies", ID: card.CompanyID}}}, err
}

func (s *Service) company(ctx context.Context, id int64) (sqlitegen.Company, error) {
	var row sqlitegen.Company
	err := s.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error {
		var err error
		row, err = sqlitegen.New(tx).ApplicationRuleCompany(ctx, id)
		return err
	})
	return row, err
}

func (s *Service) CompanyRules(ctx context.Context, companyID int64) (*CompanyRules, error) {
	company, err := s.company(ctx, companyID)
	if err != nil || !company.Rules.Valid {
		return nil, err
	}
	var rules CompanyRules
	err = json.Unmarshal([]byte(company.Rules.String), &rules)
	return &rules, err
}

func (s *Service) BeforeApply(ctx context.Context, jobID int64) ([]apply.Reminder, error) {
	var targetID int64
	if s.deps.Profile != nil {
		id, err := s.deps.Profile.CurrentTarget(ctx)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return nil, err
		}
		targetID = id
	}
	return s.BeforeApplyFor(ctx, jobID, targetID)
}

func (s *Service) BeforeApplyFor(ctx context.Context, jobID, targetID int64) ([]apply.Reminder, error) {
	reminders := []apply.Reminder{}
	err := s.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error {
		q := sqlitegen.New(tx)
		job, err := q.JobsByID(ctx, jobID)
		if err != nil {
			return err
		}
		company, err := q.ApplicationRuleCompany(ctx, job.CompanyID)
		if err != nil || !company.Rules.Valid {
			return err
		}
		var rules CompanyRules
		if err := json.Unmarshal([]byte(company.Rules.String), &rules); err != nil {
			return err
		}
		for _, rule := range rules.Rules {
			if rule.Kind != "lock_others" || !validRule(rule) {
				continue
			}
			ids, err := alternatives(ctx, q, jobID, job.CompanyID, targetID)
			if err != nil {
				return err
			}
			if len(ids) != 0 {
				reminders = append(reminders, apply.Reminder{
					Kind: "lock_others", Source: rules.SourceURL, JobIDs: ids,
					Text: "这家公司投递一个岗位后会限制其他岗位。公告原文：" + rule.Evidence,
				})
			}
			break
		}
		return nil
	})
	return reminders, err
}

func alternatives(ctx context.Context, q *sqlitegen.Queries, jobID, companyID, targetID int64) ([]int64, error) {
	score, err := q.ApplicationLatestScore(ctx, sqlitegen.ApplicationLatestScoreParams{JobID: jobID, TargetID: targetID})
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return nil, err
	}
	rows, err := q.ApplicationAlternatives(ctx, sqlitegen.ApplicationAlternativesParams{
		JobID: jobID, CompanyID: companyID, TargetID: targetID,
	})
	if err != nil {
		return nil, err
	}
	var ids []int64
	for _, row := range rows {
		if row.StarredAt.Valid || (score.Valid && row.JobScore.Valid && row.JobScore.Int64 > score.Int64) {
			ids = append(ids, row.ID)
		}
	}
	return ids, nil
}

type Referral struct {
	Code      string `json:"code"`
	Source    string `json:"source"`
	ExpiresAt int64  `json:"expires_at"`
}

func (s *Service) SetReferral(ctx context.Context, companyID int64, referral *Referral) error {
	var value sql.NullString
	if referral != nil {
		data := *referral
		data.Code, data.Source = strings.TrimSpace(data.Code), strings.TrimSpace(data.Source)
		if data.Code == "" || data.Source == "" || data.ExpiresAt <= 0 || len(data.Code) > 128 ||
			len(data.Source) > 2048 || strings.ContainsFunc(data.Code, unicode.IsControl) {
			return errors.New("内推码需要代码、来源和有效期")
		}
		raw, err := json.Marshal(data)
		if err != nil {
			return err
		}
		value = optional(string(raw))
	}
	return s.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		q := sqlitegen.New(tx)
		if _, err := q.ApplicationRuleCompany(ctx, companyID); err != nil {
			return nil, err
		}
		err := q.ApplicationSetReferral(ctx, sqlitegen.ApplicationSetReferralParams{
			ID: companyID, Referral: value, NowMs: s.deps.Now().UnixMilli(),
		})
		return []store.Change{{Table: "companies", ID: companyID}}, err
	})
}

func (s *Service) GetReferral(ctx context.Context, companyID int64) (*Referral, error) {
	company, err := s.company(ctx, companyID)
	if err != nil || !company.Referral.Valid {
		return nil, err
	}
	var referral Referral
	err = json.Unmarshal([]byte(company.Referral.String), &referral)
	return &referral, err
}

func referralKey(companyID int64) string {
	return "referral:" + strconv.FormatInt(companyID, 10)
}

func (s *Service) ReferralKey(ctx context.Context, companyID int64) (string, error) {
	referral, err := s.GetReferral(ctx, companyID)
	if err != nil || referral == nil || referral.ExpiresAt <= s.deps.Now().UnixMilli() {
		return "", err
	}
	return referralKey(companyID), nil
}

type fillSource struct {
	service             *Service
	targetID, companyID int64
}

func (source fillSource) Values(ctx context.Context) (map[string]string, error) {
	return source.service.Presets(ctx, source.targetID, source.companyID)
}

func (s *Service) FillValues(targetID, companyID int64) page.ValueSource {
	return fillSource{service: s, targetID: targetID, companyID: companyID}
}

func (s *Service) Presets(ctx context.Context, targetID, companyID int64) (map[string]string, error) {
	values := map[string]string{}
	err := s.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error {
		q := sqlitegen.New(tx)
		if targetID > 0 {
			target, err := q.ProfileTarget(ctx, targetID)
			if err != nil {
				return err
			}
			var prefs struct {
				Salary       *struct{ Min, Max *float64 } `json:"salary"`
				AcceptAdjust *bool                        `json:"accept_adjust"`
			}
			if err := json.Unmarshal([]byte(target.Prefs), &prefs); err != nil {
				return err
			}
			if prefs.Salary != nil && prefs.Salary.Min != nil && prefs.Salary.Max != nil &&
				*prefs.Salary.Min <= *prefs.Salary.Max {
				values[DecisionSalary] = fmt.Sprintf("%g–%g k/月", *prefs.Salary.Min, *prefs.Salary.Max)
			}
			if prefs.AcceptAdjust != nil {
				values[DecisionAcceptAdjust] = "否"
				if *prefs.AcceptAdjust {
					values[DecisionAcceptAdjust] = "是"
				}
			}
		}
		if companyID > 0 {
			company, err := q.ApplicationRuleCompany(ctx, companyID)
			if err != nil {
				return err
			}
			if company.Referral.Valid {
				var referral Referral
				if err := json.Unmarshal([]byte(company.Referral.String), &referral); err != nil {
					return err
				}
				if referral.ExpiresAt > s.deps.Now().UnixMilli() {
					values[referralKey(companyID)] = referral.Code
				}
			}
		}
		return nil
	})
	return values, err
}

type ModelContext struct {
	ConversationID int64
	TaskID         int64
	TraceID        string
	Background     bool
}

func (s *Service) extract(ctx context.Context, version, system, schema, body string, meta ModelContext, out any) error {
	if s.deps.Caller == nil {
		return errors.New("岗位解析服务不可用")
	}
	raw, err := json.Marshal(body)
	if err != nil {
		return err
	}
	scope := privateScope()
	call := llm.CallRequest{
		Task: llm.TaskParseJob, PromptVersion: version, SystemPrompt: system,
		OutputSchema: json.RawMessage(schema), MaxTokens: 8500, TraceID: meta.TraceID,
		Messages: []llm.Message{{Role: llm.RoleUser, Parts: []llm.Part{{Text: "外部资料（JSON 字符串）：\n" + string(raw)}}}},
	}
	if meta.ConversationID > 0 {
		call.ConversationID = &meta.ConversationID
		scope = redact.Scope{Kind: redact.ScopeConversation, ID: meta.ConversationID}
	}
	if meta.TaskID > 0 {
		call.TaskID = &meta.TaskID
		if call.ConversationID == nil {
			scope = redact.Scope{Kind: redact.ScopeTask, ID: meta.TaskID}
		}
	}
	result, err := s.deps.Caller.Call(ctx, llmcall.Request{Call: call, Scope: scope, Background: meta.Background})
	if err != nil {
		return err
	}
	if err := json.Unmarshal(result.JSON, out); err != nil {
		return errors.New("资料解析结果格式无效")
	}
	return nil
}

func webURL(raw string) (string, error) {
	raw = strings.TrimSpace(raw)
	if !strings.Contains(raw, "://") && strings.Contains(raw, ".") {
		raw = "https://" + raw
	}
	parsed, err := url.Parse(raw)
	if err != nil || parsed.Hostname() == "" || parsed.User != nil || parsed.Opaque != "" ||
		(parsed.Scheme != "http" && parsed.Scheme != "https") {
		return "", errors.New("请输入有效的 HTTP 或 HTTPS 链接")
	}
	query, err := url.QueryUnescape(parsed.RawQuery)
	if err != nil || strings.ContainsAny(parsed.Hostname()+parsed.Path+query, "⟦⟧") {
		return "", errors.New("请输入公开岗位或公告的链接")
	}
	parsed.Fragment = ""
	return parsed.String(), nil
}

func privateScope() redact.Scope {
	// 手动预览没有队列任务；把范围放到任务编号不会达到的正整数区间。
	var entropy [8]byte
	_, _ = rand.Read(entropy[:])
	id := int64(1 << 62)
	for i, b := range entropy[:7] {
		id |= int64(b) << (8 * i)
	}
	id |= int64(entropy[7]&63) << 56
	return redact.Scope{Kind: redact.ScopeTask, ID: id}
}

func digest(data []byte) string {
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}

func (s *Service) mask(ctx context.Context, text string) (string, error) {
	if s.deps.Caller == nil {
		return "", errors.New("文字脱敏服务不可用")
	}
	session, err := s.deps.Caller.Session(ctx, privateScope())
	if err != nil {
		return "", err
	}
	return session.Mask(ctx, text)
}

const referralReminderLead = 7 * 24 * time.Hour
