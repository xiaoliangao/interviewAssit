package memory

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"strings"
	"time"
	"unicode/utf8"

	"cv/internal/store/sqlitegen"
)

func (s *Service) Read(ctx context.Context, versionID int64) (Detail, error) {
	var detail Detail
	err := s.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error {
		q := sqlitegen.New(tx)
		ref, err := q.MemoryFactForVersion(ctx, versionID)
		if errors.Is(err, sql.ErrNoRows) {
			return ErrNotFound
		}
		if err != nil {
			return err
		}
		if ref.Status == string(Deleted) {
			return ErrDeleted
		}
		rows, err := q.MemoryVersions(ctx, sqlitegen.MemoryVersionsParams{FactID: ref.FactID, VersionIds: "[]"})
		if err != nil {
			return err
		}
		detail.Versions = make([]Memory, 0, len(rows))
		for _, row := range rows {
			m, err := decodeMemory(row)
			if err != nil {
				return err
			}
			detail.Versions = append(detail.Versions, m)
			if m.SupersededAt == nil {
				detail.Current = m
			}
		}
		if detail.Current.ID == 0 {
			return ErrNotFound
		}
		evidence, err := q.MemoryEvidenceByFact(ctx, ref.FactID)
		if err != nil {
			return err
		}
		detail.Evidence = make([]Evidence, 0, len(evidence))
		for _, item := range evidence {
			detail.Evidence = append(detail.Evidence, Evidence{
				SourceKind: item.SourceKind, SourceRef: item.SourceRef, Quote: item.Quote.String,
				At: time.UnixMilli(item.CreatedAt).UTC(),
			})
		}
		return nil
	})
	if err != nil {
		return Detail{}, err
	}
	return detail, nil
}

func (s *Service) List(ctx context.Context, filter ListFilter) ([]Memory, error) {
	raw, err := json.Marshal(append([]Status{}, filter.Statuses...))
	if err != nil {
		return nil, err
	}
	params := sqlitegen.MemoryListIDsParams{Statuses: string(raw)}
	if filter.TargetID != nil {
		params.FilterTarget = 1
		params.TargetID = targetValue(*filter.TargetID)
	}

	var result []Memory
	err = s.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error {
		q := sqlitegen.New(tx)
		ids, err := q.MemoryListIDs(ctx, params)
		if err != nil {
			return err
		}
		result, err = memoriesByID(ctx, q, ids)
		return err
	})
	return result, err
}

func (s *Service) Existing(ctx context.Context, attr Attr, targetID int64) ([]Memory, error) {
	if _, ok := Attrs[attr]; !ok {
		return nil, ErrUnknownAttr
	}
	var result []Memory
	err := s.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error {
		var err error
		result, err = existingMemories(ctx, sqlitegen.New(tx), attr, targetID)
		return err
	})
	return result, err
}

func (s *Service) Search(ctx context.Context, query Query) ([]Hit, error) {
	if !validUse(query.Use) {
		return nil, errors.New("检索需要有效的记忆用途")
	}
	limit := query.Limit
	if limit <= 0 {
		limit = 20
	}
	matches, err := s.searchMemories(ctx, query, int64(limit))
	if err != nil {
		return nil, err
	}
	result := make([]Hit, 0, len(matches))
	for _, m := range matches {
		text := sendText(m)
		switch m.Status {
		case Candidate:
			text += "（推断，未确认）"
		case Disputed:
			text += "（有争议）"
		}
		result = append(result, Hit{Memory: m, Text: text})
	}
	return result, nil
}

var likeEscape = strings.NewReplacer("!", "!!", "%", "!%", "_", "!_")

func (s *Service) searchMemories(ctx context.Context, query Query, limit int64) ([]Memory, error) {
	if query.At.IsZero() {
		query.At = s.deps.Now()
	}
	if len(query.Statuses) == 0 {
		query.Statuses = []Status{Active, Candidate}
	}
	statuses, err := json.Marshal(query.Statuses)
	if err != nil {
		return nil, err
	}
	attrs, err := json.Marshal(append([]Attr{}, query.Attrs...))
	if err != nil {
		return nil, err
	}
	text := strings.TrimSpace(query.Text)
	var found []Memory
	err = s.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error {
		q := sqlitegen.New(tx)
		var ids []int64
		var err error
		if utf8.RuneCountInString(text) >= 3 {
			// 引号把用户输入限制为字面短语，避免解释为 FTS 查询语法。
			phrase := `"` + strings.ReplaceAll(text, `"`, `""`) + `"`
			ids, err = q.MemorySearchFTSIDs(ctx, sqlitegen.MemorySearchFTSIDsParams{
				FtsQuery: phrase, TargetID: query.TargetID, Statuses: string(statuses), Attrs: string(attrs),
				MemUse: string(query.Use), AtMs: query.At.UnixMilli(), MaxRows: limit,
			})
		} else {
			var pattern string
			if text != "" {
				pattern = "%" + likeEscape.Replace(text) + "%"
			}
			ids, err = q.MemorySearchIDs(ctx, sqlitegen.MemorySearchIDsParams{
				TargetID: query.TargetID, Statuses: string(statuses), Attrs: string(attrs),
				MemUse: string(query.Use), AtMs: query.At.UnixMilli(), MaxRows: limit, LikePattern: pattern,
			})
		}
		if err != nil {
			return err
		}
		found, err = memoriesByID(ctx, q, ids)
		return err
	})
	return found, err
}
