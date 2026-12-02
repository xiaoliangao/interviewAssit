package memory

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"

	"cv/internal/core/proposals"
	"cv/internal/store/sqlitegen"
)

func overlaps(a, b Memory) bool {
	return a.Attr == b.Attr && (a.TargetID == b.TargetID || a.TargetID == 0 || b.TargetID == 0) &&
		(a.Condition == b.Condition || a.Condition == "" || b.Condition == "") &&
		(a.ValidTo == nil || b.ValidFrom == nil || !a.ValidTo.Before(*b.ValidFrom)) &&
		(b.ValidTo == nil || a.ValidFrom == nil || !b.ValidTo.Before(*a.ValidFrom))
}

func judgeConflict(incoming, base Memory, existing []Memory) (rival Memory, losers []Memory, lost bool) {
	for _, old := range existing {
		if old.Status == Retired || old.Status == Disputed || !overlaps(old, incoming) ||
			old.Content == incoming.Content {
			continue
		}
		switch {
		case old.Source != Stated || (incoming.Source == Stated && old.ID == base.ID):
			losers = append(losers, old)
		case incoming.Source == Stated || old.Status == Active:
			if rival.ID == 0 {
				rival = old
			}
		default:
			lost = true
		}
	}
	return rival, losers, lost
}

const (
	keepOriginal   = "keep_original"
	useReplacement = "use_replacement"
)

type conflictChoice struct {
	Choice               string `json:"choice"`
	OriginalVersionID    int64  `json:"original_version_id"`
	ReplacementVersionID int64  `json:"replacement_version_id"`
	ReplacementUpdatedAt int64  `json:"replacement_updated_at"`
}

func (s *Service) createConflictCard(ctx context.Context, origin Origin, original, replacement Memory) int64 {
	if origin.Kind == "user" || origin.Kind == "" {
		return 0
	}
	if s.deps.Proposals == nil {
		s.logConflictFailure(ctx, replacement.FactID)
		return 0
	}
	draft := proposals.Draft{
		Kind: CardConflict, Title: "记忆冲突：" + Attrs[original.Attr].Label,
		Source: proposals.Source(origin.Kind), SourceID: origin.ID,
		DedupeKey: fmt.Sprintf("%s:%d", CardConflict, replacement.ID),
	}
	for _, option := range []struct{ choice, label string }{
		{keepOriginal, "保留原来的"}, {useReplacement, "换成新的"},
	} {
		payload, err := json.Marshal(conflictChoice{
			Choice: option.choice, OriginalVersionID: original.ID, ReplacementVersionID: replacement.ID,
			ReplacementUpdatedAt: replacement.UpdatedAt,
		})
		if err != nil {
			s.logConflictFailure(ctx, replacement.FactID)
			return 0
		}
		// 由前端按编号读详情，卡片不留可被删除的原文副本。
		draft.Items = append(draft.Items, proposals.DraftItem{
			Summary: option.label, Payload: payload, Target: fmt.Sprintf("memories/%d", original.ID),
			TargetUpdatedAt: original.UpdatedAt,
		})
	}
	id, err := s.deps.Proposals.Create(ctx, draft)
	if err != nil {
		s.logConflictFailure(ctx, replacement.FactID)
	}
	return id
}

func (s *Service) logConflictFailure(ctx context.Context, factID int64) {
	if s.deps.Log != nil {
		message := fmt.Sprintf("记忆冲突卡片创建失败（事实 %d）", factID)
		_ = s.deps.Log(context.WithoutCancel(ctx), "memory", slog.LevelWarn, message)
	}
}

func (s *Service) CardHandlers() map[string]proposals.Handler {
	return map[string]proposals.Handler{
		CardConflict: {
			Exclusive: true,
			Check: func(context.Context, *sql.Tx, proposals.Item) error {
				return errors.New("记忆冲突卡片只能选择，不能修改选项")
			},
			Execute: s.resolveConflict,
		},
	}
}

func (s *Service) resolveConflict(ctx context.Context, tx *sql.Tx, item proposals.Item) (proposals.Execution, error) {
	var choice conflictChoice
	if err := json.Unmarshal(item.Payload, &choice); err != nil {
		return proposals.Execution{}, err
	}
	if choice.OriginalVersionID <= 0 || choice.ReplacementVersionID <= 0 ||
		choice.OriginalVersionID == choice.ReplacementVersionID ||
		item.Target != fmt.Sprintf("memories/%d", choice.OriginalVersionID) {
		return proposals.Execution{}, ErrStale
	}

	q := sqlitegen.New(tx)
	all, err := memoriesByID(ctx, q, []int64{choice.OriginalVersionID, choice.ReplacementVersionID})
	if err != nil {
		return proposals.Execution{}, err
	}
	if len(all) != 2 || all[0].UpdatedAt != item.TargetUpdatedAt || all[1].UpdatedAt != choice.ReplacementUpdatedAt ||
		all[0].FactID == all[1].FactID || all[0].SupersededAt != nil || all[1].SupersededAt != nil ||
		(all[0].Status != Active && all[0].Status != Candidate) || all[1].Status != Disputed ||
		!overlaps(all[0], all[1]) {
		return proposals.Execution{}, ErrStale
	}

	now := s.deps.Now()
	for _, m := range all {
		deleted, err := q.HasMemoryTombstone(ctx, m.FactID)
		if err != nil {
			return proposals.Execution{}, err
		}
		if deleted != 0 || (m.ValidTo != nil && now.After(*m.ValidTo)) {
			return proposals.Execution{}, ErrStale
		}
	}

	winner, loser := all[0], all[1]
	message := "已保留原来的记忆"
	switch choice.Choice {
	case keepOriginal:
	case useReplacement:
		winner, loser = loser, winner
		message = "已换成新的记忆"
	default:
		return proposals.Execution{}, errors.New("记忆冲突选项无效")
	}
	next := winner
	next.Status = Active
	_, changes, err := insertVersion(ctx, q, winner, next, nil, now.UnixMilli())
	if err != nil {
		return proposals.Execution{}, err
	}
	if _, err := setStatus(ctx, q, loser, Retired, now.UnixMilli()); err != nil {
		return proposals.Execution{}, err
	}
	return proposals.Execution{Message: message, Changes: append(changes, memoryChange(loser.ID))}, nil
}
