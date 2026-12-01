package profile

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"

	"cv/internal/store"
	"cv/internal/store/sqlitegen"
)

// InterviewPrivateValues 供搜索词在本机排除登记值。
func (s *Service) InterviewPrivateValues(ctx context.Context) ([]string, error) {
	if s.registry == nil {
		return nil, nil
	}
	values, err := s.registry.Values(ctx)
	if err != nil {
		return nil, errors.New("无法校验面试材料中的登记值")
	}
	out := make([]string, 0, len(values))
	for _, value := range values {
		out = append(out, value)
	}
	return out, nil
}

// AddInterviewClaimTx 随卡片确认一起提交，来源中的自述不算独立的数字证据。
func (s *Service) AddInterviewClaimTx(ctx context.Context, tx *sql.Tx, experienceID int64, title, text, ref string, kind SourceKind) (string, []store.Change, error) {
	text = strings.TrimSpace(text)
	if text == "" || experienceID <= 0 || ref == "" || (kind != FromMock && kind != FromInterview) {
		return "", nil, errors.New("面试要点的内容或出处无效")
	}
	q := sqlitegen.New(tx)
	claims, err := q.ProfileClaims(ctx)
	if err != nil {
		return "", nil, err
	}
	for _, claim := range claims {
		if claim.ExperienceID == experienceID && strings.TrimSpace(claim.Text) == text {
			return claim.Code, nil, nil
		}
	}
	now := s.now().UnixMilli()
	var hasMetric int64
	if len(Metrics(text)) > 0 {
		hasMetric = 1
	}
	id, err := q.IntakeInsertClaim(ctx, sqlitegen.IntakeInsertClaimParams{
		Code: fmt.Sprintf("pending:interview:%d", experienceID), ExperienceID: experienceID,
		Title: optional(title), Text: text, HasMetric: hasMetric, CreatedAt: now, UpdatedAt: now,
	})
	if err != nil {
		return "", nil, err
	}
	code := fmt.Sprintf(ClaimCode, id)
	if err := q.IntakeSetClaimCode(ctx, sqlitegen.IntakeSetClaimCodeParams{ID: id, Code: code}); err != nil {
		return "", nil, err
	}
	sourceID, err := q.ProfileInsertSource(ctx, sqlitegen.ProfileInsertSourceParams{
		ClaimID: id, Kind: string(kind), Ref: ref, Excerpt: optional(text), CreatedAt: now,
	})
	return code, []store.Change{{Table: "claims", ID: id}, {Table: "claim_sources", ID: sourceID}}, err
}
