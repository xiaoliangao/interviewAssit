package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"path/filepath"
	"strings"
	"time"

	"cv/internal/agent"
	"cv/internal/gates"
	"cv/internal/ipc"
)

func (c *core) cliMethods() map[string]ipc.Handler {
	return map[string]ipc.Handler{
		"status": func(ctx context.Context, _ json.RawMessage) (any, error) {
			counts := map[string]int64{}
			err := c.DB.ReadTx(ctx, func(tx *sql.Tx) error {
				rows, err := tx.QueryContext(ctx, "SELECT state,count(*) FROM tasks GROUP BY state")
				if err != nil {
					return err
				}
				defer rows.Close()
				for rows.Next() {
					var state string
					var count int64
					if err := rows.Scan(&state, &count); err != nil {
						return err
					}
					counts[state] = count
				}
				return rows.Err()
			})
			if err != nil {
				return nil, err
			}
			usage, err := c.DB.MonthlyModelUsage(ctx, time.Now())
			if err != nil {
				return nil, err
			}
			return map[string]any{"running": true, "tasks": counts, "monthly_usage": map[string]int64{"calls": usage.Calls, "tokens": usage.Tokens}}, nil
		},
		"export": func(ctx context.Context, _ json.RawMessage) (any, error) {
			var text strings.Builder
			err := c.DB.ExportClaims(ctx, &text)
			return text.String(), err
		},
		"backup":     func(ctx context.Context, _ json.RawMessage) (any, error) { return c.DB.Backup(ctx, time.Now()) },
		"gates.test": func(ctx context.Context, _ json.RawMessage) (any, error) { return gates.RunCases(ctx) },
		"rank": func(ctx context.Context, raw json.RawMessage) (any, error) {
			id, err := positiveID(raw)
			if err != nil {
				return nil, err
			}
			if c.shielded(ctx) {
				return nil, agent.ErrShielded
			}
			target, err := c.Profile.CurrentTarget(ctx)
			if err != nil {
				return nil, err
			}
			if err := c.Rank.Score(ctx, []int64{id}, target); err != nil {
				return nil, err
			}
			return c.Rank.Explain(ctx, id, target)
		},
		"logs.task": func(ctx context.Context, raw json.RawMessage) (any, error) {
			id, err := positiveID(raw)
			if err != nil {
				return nil, err
			}
			t, err := c.DB.TaskByID(ctx, id)
			if err != nil {
				return nil, err
			}
			return c.Log.ByTrace(ctx, t.TraceID)
		},
		"jobs.import-csv": func(ctx context.Context, raw json.RawMessage) (any, error) {
			var r struct{ Path string }
			if json.Unmarshal(raw, &r) != nil || !filepath.IsAbs(r.Path) {
				return nil, ipc.ErrInvalidParams
			}
			return c.Jobs.ImportCSV(ctx, r.Path)
		},
	}
}

func positiveID(raw json.RawMessage) (int64, error) {
	var r struct{ ID int64 }
	if json.Unmarshal(raw, &r) != nil || r.ID <= 0 {
		return 0, ipc.ErrInvalidParams
	}
	return r.ID, nil
}
