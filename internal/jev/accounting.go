package jev

import (
	"context"
	"database/sql"
	"time"

	"cv/internal/store/sqlitegen"
)

func (c *Client) recordUsage(ctx context.Context, req Request, model string, usage *Usage) error {
	var input, output sql.NullInt64
	if usage != nil {
		input = sql.NullInt64{Int64: usage.InputTokens, Valid: true}
		output = sql.NullInt64{Int64: usage.OutputTokens, Valid: true}
	}
	var taskID sql.NullInt64
	if req.TaskID != nil {
		taskID = sql.NullInt64{Int64: *req.TaskID, Valid: true}
	}
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
	defer cancel()
	_, err := c.config.DB.InsertUsage(ctx, sqlitegen.InsertUsageParams{
		Kind: "llm", Task: req.Task, Provider: "typesafe", Model: sql.NullString{String: model, Valid: true},
		InputTokens: input, OutputTokens: output,
		TaskID: taskID, TraceID: req.TraceID, CreatedAt: c.config.Now().UnixMilli(),
	})
	return err
}
