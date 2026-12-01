package llmcall

import (
	"context"
	"database/sql"
	"time"

	"cv/internal/llm"
	"cv/internal/store/sqlitegen"
)

func (s *Service) recordUsage(ctx context.Context, record llm.UsageRecord) error {
	_, err := s.deps.DB.InsertUsage(ctx, sqlitegen.InsertUsageParams{
		Kind: record.Kind, Task: string(record.Task), Provider: record.Provider,
		Model:            sql.NullString{String: record.Model, Valid: record.Model != ""},
		InputTokens:      sql.NullInt64{Int64: record.InputTokens, Valid: record.Reported},
		OutputTokens:     sql.NullInt64{Int64: record.OutputTokens, Valid: record.Reported},
		CacheReadTokens:  sql.NullInt64{Int64: record.CacheReadTokens, Valid: record.Reported},
		CacheWriteTokens: sql.NullInt64{Int64: record.CacheWriteTokens, Valid: record.Reported},
		ConversationID:   nullInt(record.ConversationID), TaskID: nullInt(record.TaskID),
		TraceID: record.TraceID, CreatedAt: s.deps.Now().UnixMilli(),
	})
	return err
}

func nullInt(value *int64) sql.NullInt64 {
	if value == nil {
		return sql.NullInt64{}
	}
	return sql.NullInt64{Int64: *value, Valid: true}
}

func monthStart(now time.Time) time.Time {
	return time.Date(now.Year(), now.Month(), 1, 0, 0, 0, 0, now.Location())
}
