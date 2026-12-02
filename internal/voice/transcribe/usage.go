package transcribe

import (
	"context"
	"database/sql"
	"time"

	"cv/internal/store"
	"cv/internal/store/sqlitegen"
	"cv/internal/voice"
)

func BeginUsage(ctx context.Context, db voice.UsageStore, taskID int64, trace string) (int64, error) {
	return db.InsertUsage(ctx, sqlitegen.InsertUsageParams{
		Kind: "speech", Task: Task, Provider: "bailian", Model: sql.NullString{String: Model, Valid: true},
		TaskID: sql.NullInt64{Int64: taskID, Valid: taskID > 0}, TraceID: trace, CreatedAt: time.Now().UnixMilli(),
	})
}

// 提交和轮询属于同一次计费调用；百炼未回报时长时保留 NULL。
func FinishUsage(ctx context.Context, db *store.DB, id int64, seconds *int64) error {
	if seconds == nil {
		return nil
	}
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 3*time.Second)
	defer cancel()
	return db.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		_, err := tx.ExecContext(ctx, "UPDATE usage SET units = ? WHERE id = ? AND task = ?", *seconds, id, Task)
		return []store.Change{{Table: "usage", ID: id}}, err
	})
}
