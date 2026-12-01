package github

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"strconv"
	"time"

	"cv/internal/core/proposals"
	"cv/internal/profile"
	"cv/internal/store"
	"cv/internal/store/sqlitegen"
)

func (r repoRecord) sourceKind() profile.SourceKind {
	if r.meta.Upload != nil {
		return profile.FromUpload
	}
	return profile.FromGitHub
}

func profileSources(sources []Source) []profile.GitHubSource {
	out := make([]profile.GitHubSource, 0, len(sources))
	for _, source := range sources {
		out = append(out, profile.GitHubSource{Ref: source.Ref, Excerpt: source.Excerpt, AbilityCodeVerified: source.AbilityCodeVerified})
	}
	return out
}

func (s *Service) persistDraft(ctx context.Context, r repoRecord, draft *Draft) error {
	return s.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		q := sqlitegen.New(tx)
		changes := []store.Change{repoChange(r.row.ID)}
		matched := draft.Matched[:0]
		for _, check := range draft.Matched {
			claim, err := q.ProfileClaim(ctx, check.ClaimID)
			if errors.Is(err, sql.ErrNoRows) {
				continue
			}
			if err != nil {
				return nil, err
			}
			if claim.Text != check.Text || claim.Code != check.Code || claim.ExperienceID != draft.ExperienceID {
				continue
			}
			part, err := s.deps.Profile.AddGitHubSourcesTx(ctx, tx, check.ClaimID, r.sourceKind(), profileSources(check.Sources))
			if err != nil {
				return nil, err
			}
			changes = append(changes, part...)
			matched = append(matched, check)
		}
		draft.Matched = matched
		r.meta.Draft, r.meta.LastTask = draft, draft.TaskID
		return changes, r.save(ctx, q)
	})
}

func (s *Service) Accept(ctx context.Context, id int64, indexes []int) (store.Change, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.deps.Profile == nil {
		return store.Change{}, errors.New("经历库尚未接入")
	}
	if len(indexes) == 0 {
		return store.Change{}, errors.New("请至少勾选一条要点")
	}
	change := repoChange(id)
	err := s.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		q := sqlitegen.New(tx)
		r, err := queryRepo(ctx, q, id)
		if err != nil {
			return nil, err
		}
		d := r.meta.Draft
		if d == nil {
			return nil, errors.New("项目没有可添加的草稿")
		}
		seen := make(map[int]bool)
		for _, i := range indexes {
			if i < 0 || i >= len(d.Points) || seen[i] {
				return nil, errors.New("要点编号无效或重复")
			}
			seen[i] = true
		}
		experienceID := d.ExperienceID
		if experienceID == 0 {
			experienceID = r.meta.ExperienceID
		}
		changes := []store.Change{change}
		if experienceID != 0 {
			_, err := q.IntakeExperience(ctx, experienceID)
			if errors.Is(err, sql.ErrNoRows) {
				if experienceID == d.ExperienceID {
					return nil, errors.New("对应的经历已删除，请重新提取")
				}
				experienceID = 0
			} else if err != nil {
				return nil, err
			}
		}
		if experienceID == 0 {
			experienceID, err = s.deps.Profile.AddGitHubProjectTx(ctx, tx, r.view().Name, d.Contribution.Period)
			if err != nil {
				return nil, err
			}
			changes = append(changes, store.Change{Table: "experiences", ID: experienceID})
		}
		for i, point := range d.Points {
			if !seen[i] {
				continue
			}
			part, err := s.deps.Profile.AddGitHubClaimTx(ctx, tx, experienceID, point.Text, len(numbers(point.Text)) > 0, r.sourceKind(), profileSources(point.Sources))
			if err != nil {
				return nil, err
			}
			changes = append(changes, part...)
		}
		r.meta.Draft, r.meta.ExperienceID = nil, experienceID
		return changes, r.save(ctx, q)
	})
	if err != nil {
		return store.Change{}, err
	}
	return change, nil
}

func (s *Service) Skip(ctx context.Context, id int64) (store.Change, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	r, err := s.repo(ctx, id)
	if err != nil {
		return store.Change{}, err
	}
	r.meta.Draft = nil
	if err := s.saveRepo(ctx, r); err != nil {
		return store.Change{}, err
	}
	return repoChange(id), nil
}

type UnbackedCard struct {
	ClaimID        int64    `json:"claim_id"`
	ClaimCode      string   `json:"claim_code"`
	Text           string   `json:"text"`
	MissingNumbers []string `json:"missing_numbers"`
	RepoID         int64    `json:"repo_id"`
	RepoName       string   `json:"repo_name"`
}

func (s *Service) ensureCards(ctx context.Context, r repoRecord, taskID int64, unbacked []CitationCheck) error {
	for _, missing := range unbacked {
		key := unbackedKey(r.row.FullName, missing.ClaimID)
		var claim sqlitegen.Claim
		var existing bool
		err := s.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error {
			q := sqlitegen.New(tx)
			var err error
			claim, err = q.ProfileClaim(ctx, missing.ClaimID)
			if err != nil {
				return err
			}
			_, err = q.GitHubUnbackedCard(ctx, key)
			existing = err == nil
			if errors.Is(err, sql.ErrNoRows) {
				return nil
			}
			return err
		})
		if errors.Is(err, sql.ErrNoRows) {
			continue
		}
		if err != nil {
			return err
		}
		if existing || claim.Text != missing.Text || claim.Code != missing.Code {
			continue
		}
		raw, err := json.Marshal(UnbackedCard{
			ClaimID: claim.ID, ClaimCode: claim.Code, Text: claim.Text, MissingNumbers: missing.MissingNumbers,
			RepoID: r.row.ID, RepoName: r.view().FullName,
		})
		if err != nil {
			return err
		}
		_, err = s.deps.Proposals.Create(ctx, proposals.Draft{
			Kind: CardUnbacked, Title: claim.Code + " 的数字需要出处", Source: proposals.FromTask, SourceID: taskID, DedupeKey: key,
			Items: []proposals.DraftItem{{
				Summary: "补充出处", Payload: raw, Target: "claims/" + strconv.FormatInt(claim.ID, 10), TargetUpdatedAt: claim.UpdatedAt,
			}},
		})
		if err != nil {
			return err
		}
	}
	return nil
}

var ErrClaimUnbacked = errors.New("这条要点还没有出处")

func (s *Service) CardHandlers() map[string]proposals.Handler {
	return map[string]proposals.Handler{
		CardUnbacked: {DefaultTTL: 7 * 24 * time.Hour, Execute: func(ctx context.Context, tx *sql.Tx, item proposals.Item) (proposals.Execution, error) {
			if err := verifyUnbacked(ctx, sqlitegen.New(tx), item); err != nil {
				return proposals.Execution{}, err
			}
			return proposals.Execution{Message: "已核对出处"}, nil
		}},
	}
}

func verifyUnbacked(ctx context.Context, q *sqlitegen.Queries, item proposals.Item) error {
	var card UnbackedCard
	if json.Unmarshal(item.Payload, &card) != nil || card.ClaimID <= 0 || item.Target != "claims/"+strconv.FormatInt(card.ClaimID, 10) {
		return errors.New("待补充出处的条目无效")
	}
	backed, err := q.GitHubClaimBacked(ctx, card.ClaimID)
	if err == nil && !backed {
		return ErrClaimUnbacked
	}
	return err
}

// AcceptUnbacked 先向界面报告缺少出处，避免卡片核心把它记录为一次失败执行。
func (s *Service) AcceptUnbacked(ctx context.Context, id, updatedAt int64) (proposals.Proposal, error) {
	service, ok := s.deps.Proposals.(interface {
		Get(context.Context, int64) (proposals.Proposal, error)
		Approve(context.Context, int64, proposals.Approval) (proposals.Proposal, error)
	})
	if !ok {
		return proposals.Proposal{}, errors.New("待处理卡片尚未接入")
	}
	card, err := service.Get(ctx, id)
	if err != nil {
		return card, err
	}
	if card.Kind != CardUnbacked || len(card.Items) != 1 {
		return card, errors.New("待补充出处的卡片无效")
	}
	if card.Status != "pending" {
		return card, proposals.ErrNotPending
	}
	if card.UpdatedAt != updatedAt {
		return card, proposals.ErrCardChanged
	}
	if err := s.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error {
		return verifyUnbacked(ctx, sqlitegen.New(tx), card.Items[0])
	}); err != nil {
		return card, err
	}
	return service.Approve(ctx, id, proposals.Approval{UpdatedAt: updatedAt})
}
