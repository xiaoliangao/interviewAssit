package interview

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"

	"cv/internal/core/proposals"
	"cv/internal/profile"
	"cv/internal/store"
	"cv/internal/store/sqlitegen"
)

type modelFact struct {
	ClaimCode string `json:"claim_code"`
	Title     string `json:"title"`
	Quote     string `json:"quote"`
}

type ClaimCard struct {
	InterviewID  int64  `json:"interview_id"`
	ExperienceID int64  `json:"experience_id"`
	ClaimCode    string `json:"claim_code"`
	Title        string `json:"title"`
	Quote        string `json:"quote"`
	Source       string `json:"source"`
}

func (s *Service) verifiedFacts(ctx context.Context, row sqlitegen.Interview, m material, facts []modelFact, quotes []string, numericOnly bool) ([]ClaimCard, error) {
	origins, err := s.origins(ctx)
	if err != nil {
		return nil, err
	}
	allowed := make(map[string]int64)
	for _, line := range m.Lines {
		allowed[line.Code] = line.ExperienceID
	}
	out := []ClaimCard{}
	for _, fact := range facts {
		fact.Quote = strings.TrimSpace(fact.Quote)
		exp := allowed[fact.ClaimCode]
		if exp == 0 || fact.Quote == "" || !slices.ContainsFunc(quotes, func(q string) bool { return strings.Contains(q, fact.Quote) }) {
			continue
		}
		if numericOnly && len(numbers(fact.Quote)) == 0 {
			continue
		}
		known := ""
		for _, line := range m.Lines {
			if line.ExperienceID == exp {
				known += "\n" + line.Text
			}
		}
		if origin, ok := origins[fact.ClaimCode]; ok {
			for _, claim := range origin.experience.Claims {
				known += "\n" + claim.Text
			}
		}
		if strings.Contains(normalizedText(known), normalizedText(fact.Quote)) || strings.Contains(normalizedText(m.Text), normalizedText(fact.Quote)) {
			continue
		}
		metrics := numbers(fact.Quote)
		knownMetrics := numbers(known)
		if len(metrics) > 0 && !slices.ContainsFunc(metrics, func(n string) bool { return !slices.Contains(knownMetrics, n) }) {
			continue
		}
		if !slices.ContainsFunc(out, func(c ClaimCard) bool { return c.ExperienceID == exp && c.Quote == fact.Quote }) {
			out = append(out, ClaimCard{InterviewID: row.ID, ExperienceID: exp, ClaimCode: fact.ClaimCode,
				Title: fact.Title, Quote: fact.Quote, Source: "面试里你说的"})
		}
	}
	return out, nil
}

// CaptureFact 接收备面或查看复盘时用户明确补充的原话，核对后立刻出卡。
func (s *Service) CaptureFact(ctx context.Context, id int64, code, quote string) (int64, error) {
	row, err := s.row(ctx, id)
	if err != nil {
		return 0, err
	}
	var source *ResumeSource
	if row.Kind == "mock" {
		state, err := mock(row)
		if err != nil {
			return 0, err
		}
		source = &state.Source
	}
	m, err := s.loadMaterial(ctx, row.ApplicationID.Int64, source)
	if err != nil {
		return 0, err
	}
	facts, err := s.verifiedFacts(ctx, row, m, []modelFact{{ClaimCode: code, Title: "面试补充数字", Quote: quote}}, []string{quote}, true)
	if err != nil || len(facts) == 0 {
		return 0, err
	}
	return s.proposeFacts(ctx, row, 0, facts)
}

func (s *Service) proposeFacts(ctx context.Context, row sqlitegen.Interview, taskID int64, facts []ClaimCard) (int64, error) {
	if len(facts) == 0 {
		return 0, nil
	}
	if s.deps.Proposals == nil {
		return 0, errors.New("确认面试要点需要卡片服务")
	}
	draft := proposals.Draft{Kind: CardClaim, Title: "确认面试里补充的经历要点", Source: proposals.FromTask,
		SourceID: taskID, DedupeKey: fmt.Sprintf("%s:%d:review", CardClaim, row.ID)}
	if taskID == 0 {
		draft.Source = proposals.FromSystem
		draft.DedupeKey = fmt.Sprintf("%s:%d:%x", CardClaim, row.ID, sha256.Sum256([]byte(facts[0].ClaimCode+"\x00"+facts[0].Quote)))
	}
	for _, f := range facts {
		raw, err := json.Marshal(f)
		if err != nil {
			return 0, err
		}
		draft.Items = append(draft.Items, proposals.DraftItem{
			Summary: f.ClaimCode + " · " + shortRunes(f.Quote, 90), Payload: raw,
		})
	}
	return s.deps.Proposals.Create(ctx, draft)
}

func (s *Service) CardHandlers() map[string]proposals.Handler {
	return map[string]proposals.Handler{CardClaim: {DefaultTTL: 7 * 24 * time.Hour, Execute: s.approveFact}}
}

func (s *Service) approveFact(ctx context.Context, tx *sql.Tx, item proposals.Item) (proposals.Execution, error) {
	var card ClaimCard
	if err := json.Unmarshal(item.Payload, &card); err != nil || card.InterviewID <= 0 || card.ExperienceID <= 0 || card.Quote == "" {
		return proposals.Execution{}, errors.New("面试要点卡片格式无效")
	}
	q := sqlitegen.New(tx)
	row, err := q.InterviewGet(ctx, card.InterviewID)
	if err != nil {
		return proposals.Execution{}, err
	}
	claims, err := q.ProfileClaims(ctx)
	if err != nil {
		return proposals.Execution{}, err
	}
	if !slices.ContainsFunc(claims, func(c sqlitegen.Claim) bool {
		return c.Code == card.ClaimCode && c.ExperienceID == card.ExperienceID
	}) {
		return proposals.Execution{}, errors.New("原经历要点已经不存在，请重新选择")
	}
	writer, ok := s.deps.Profile.(interface {
		AddInterviewClaimTx(context.Context, *sql.Tx, int64, string, string, string, profile.SourceKind) (string, []store.Change, error)
	})
	if !ok {
		return proposals.Execution{}, errors.New("资料服务未接入面试要点写入")
	}
	kind := profile.FromInterview
	if row.Kind == "mock" {
		kind = profile.FromMock
	}
	code, changes, err := writer.AddInterviewClaimTx(ctx, tx, card.ExperienceID, card.Title, card.Quote,
		fmt.Sprintf("interview:%d", card.InterviewID), kind)
	return proposals.Execution{Message: "已补充经历要点 " + code, Changes: changes}, err
}
