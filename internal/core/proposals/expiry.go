package proposals

import (
	"context"
	"database/sql"
	"errors"
	"strconv"
	"strings"
	"time"

	"cv/internal/store"
	"cv/internal/store/sqlitegen"
	"cv/internal/tasks"
)

func (s *Service) expiration(d Draft, now time.Time) sql.NullInt64 {
	if isSystem(d.Kind, d.Source) {
		return sql.NullInt64{}
	}
	if d.Expires != nil {
		return sql.NullInt64{Int64: d.Expires.UnixMilli(), Valid: true}
	}
	switch {
	case d.Kind == "outward.greet":
		return sql.NullInt64{Int64: now.Add(24 * time.Hour).UnixMilli(), Valid: true}
	case strings.HasPrefix(d.Kind, "change."):
		return sql.NullInt64{Int64: now.Add(7 * 24 * time.Hour).UnixMilli(), Valid: true}
	}
	if ttl := s.handler(d.Kind).DefaultTTL; ttl > 0 {
		return sql.NullInt64{Int64: now.Add(ttl).UnixMilli(), Valid: true}
	}
	return sql.NullInt64{}
}

func followsJobExpiry(kind string) bool {
	return kind == "outward.apply" || kind == "application"
}

func jobID(target string) (int64, bool) {
	key, ok := strings.CutPrefix(target, "jobs/")
	if !ok {
		return 0, false
	}
	id, err := strconv.ParseInt(key, 10, 64)
	return id, err == nil && id > 0
}

func jobIsExpired(ctx context.Context, q *sqlitegen.Queries, item Item) (bool, error) {
	id, ok := jobID(item.Target)
	if !ok {
		return false, nil
	}
	status, err := q.ProposalJobStatus(ctx, id)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	return status == "expired", err
}

func isExpired(ctx context.Context, q *sqlitegen.Queries, card Proposal, now int64) (bool, error) {
	if isSystem(card.Kind, card.Source) {
		return false, nil
	}
	if card.ExpiresAt != nil && *card.ExpiresAt <= now {
		return true, nil
	}
	if !followsJobExpiry(card.Kind) || len(card.Items) == 0 {
		return false, nil
	}
	// 多岗位卡片保留未过期的条目。只有所有岗位都过期时，才关闭整张卡片。
	for _, item := range card.Items {
		expired, err := jobIsExpired(ctx, q, item)
		if err != nil || !expired {
			return false, err
		}
	}
	return true, nil
}

func (s *Service) SweepExpired(ctx context.Context) (int, error) {
	var expired []Proposal
	err := s.db.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		q := sqlitegen.New(tx)
		now := s.now().UnixMilli()
		rows, err := q.ExpirableProposals(ctx, sql.NullInt64{Int64: now, Valid: true})
		if err != nil {
			return nil, err
		}
		var changes []store.Change
		for _, row := range rows {
			card, saved, err := decodeProposal(row)
			if err != nil {
				return nil, err
			}
			due, err := isExpired(ctx, q, card, now)
			if err != nil {
				return nil, err
			}
			if !due {
				continue
			}
			card, err = finish(ctx, q, card, saved, "expired", now)
			if err != nil {
				return nil, err
			}
			expired = append(expired, card)
			changes = append(changes, proposalChange(card.ID))
		}
		return changes, nil
	})
	if err != nil {
		return 0, err
	}
	return len(expired), s.notifyAll(ctx, expired)
}

func (s *Service) Run(ctx context.Context) error {
	var delay tasks.RetryDelay
	for ctx.Err() == nil {
		if _, err := s.SweepExpired(ctx); err != nil {
			delay.Wait(ctx, s.log, "卡片过期扫描失败", err)
			continue
		}
		delay = 0
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(time.Hour):
		}
	}
	return ctx.Err()
}
