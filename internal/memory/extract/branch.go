package extract

import (
	"context"

	"cv/internal/store/sqlitegen"
)

func (e *Extractor) retireOffBranch(ctx context.Context, conversationID int64) error {
	var rows []sqlitegen.ExtractCandidateEvidenceRow
	err := e.read(ctx, func(q *sqlitegen.Queries) error {
		var err error
		rows, err = q.ExtractCandidateEvidence(ctx, conversationID)
		return err
	})
	if err != nil {
		return err
	}

	byConversation := make(map[int64][]int64)
	for _, row := range rows {
		if row.ItemID.Valid {
			id := row.ConversationID.Int64
			byConversation[id] = append(byConversation[id], row.ItemID.Int64)
		}
	}
	onBranch := make(map[int64]bool)
	for id, items := range byConversation {
		found, err := e.deps.Transcript.OnBranch(ctx, id, items)
		if err != nil {
			return err
		}
		for itemID, on := range found {
			onBranch[itemID] = on
		}
	}
	keep := make(map[int64]bool)
	var facts []int64
	for i, row := range rows {
		if i == 0 || rows[i-1].FactID != row.FactID {
			facts = append(facts, row.FactID)
		}
		// 外部来源或无法回查的证据不能判作已放下的分支。
		if !row.ItemID.Valid || onBranch[row.ItemID.Int64] {
			keep[row.FactID] = true
		}
	}
	for _, factID := range facts {
		if !keep[factID] {
			if err := e.deps.Store.RetireCandidate(ctx, factID, "支持这条记忆的原话已不在当前分支"); err != nil {
				return err
			}
		}
	}
	return nil
}
