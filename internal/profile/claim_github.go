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

type GitHubSource struct {
	Ref                 string
	Excerpt             string
	AbilityCodeVerified bool
}

func (s *Service) AddGitHubProjectTx(ctx context.Context, tx *sql.Tx, title, period string) (int64, error) {
	now := s.now().UnixMilli()
	return sqlitegen.New(tx).IntakeInsertExperience(ctx, sqlitegen.IntakeInsertExperienceParams{
		Kind: string(Project), Title: title, Period: optional(period), CreatedAt: now, UpdatedAt: now,
	})
}

// AddGitHubClaimTx 写入你在草稿页勾选的要点。草稿页就是确认这一步，所以直接是已确认的要点。
func (s *Service) AddGitHubClaimTx(ctx context.Context, tx *sql.Tx, experienceID int64, text string, hasNumbers bool, kind SourceKind, sources []GitHubSource) ([]store.Change, error) {
	if strings.TrimSpace(text) == "" || len(sources) == 0 {
		return nil, errors.New("要点必须有内容和出处")
	}
	q := sqlitegen.New(tx)
	now := s.now().UnixMilli()
	var hasMetric int64
	if hasNumbers {
		hasMetric = 1
	}
	id, err := q.GitHubInsertClaim(ctx, sqlitegen.GitHubInsertClaimParams{
		ExperienceID: experienceID, Text: text, HasMetric: hasMetric, CreatedAt: now, UpdatedAt: now,
	})
	if err != nil {
		return nil, err
	}
	if err := q.IntakeSetClaimCode(ctx, sqlitegen.IntakeSetClaimCodeParams{ID: id, Code: fmt.Sprintf(ClaimCode, id)}); err != nil {
		return nil, err
	}
	changes, err := s.AddGitHubSourcesTx(ctx, tx, id, kind, sources)
	return append([]store.Change{{Table: "claims", ID: id}}, changes...), err
}

// AddGitHubSourcesTx 在保存核对结果时一并记入已验证的出处。
func (s *Service) AddGitHubSourcesTx(ctx context.Context, tx *sql.Tx, claimID int64, kind SourceKind, sources []GitHubSource) ([]store.Change, error) {
	if kind != FromGitHub && kind != FromUpload {
		return nil, errors.New("项目出处类型无效")
	}
	q := sqlitegen.New(tx)
	now := s.now().UnixMilli()
	var changes []store.Change
	for _, source := range sources {
		if strings.TrimSpace(source.Ref) == "" {
			return nil, errors.New("项目出处不能为空")
		}
		var verified int64
		if source.AbilityCodeVerified && strings.TrimSpace(source.Excerpt) != "" {
			verified = 1
		}
		id, err := q.GitHubInsertClaimSource(ctx, sqlitegen.GitHubInsertClaimSourceParams{
			ClaimID: claimID, Kind: string(kind), Ref: source.Ref, Excerpt: optional(source.Excerpt), CreatedAt: now,
			AbilityCodeVerified: verified,
		})
		if errors.Is(err, sql.ErrNoRows) && verified == 1 {
			id, err = q.GitHubVerifyClaimSource(ctx, sqlitegen.GitHubVerifyClaimSourceParams{
				ClaimID: claimID, Kind: string(kind), Ref: source.Ref, Excerpt: optional(source.Excerpt),
			})
		}
		if errors.Is(err, sql.ErrNoRows) {
			continue
		}
		if err != nil {
			return nil, err
		}
		changes = append(changes, store.Change{Table: "claim_sources", ID: id})
	}
	return changes, nil
}
