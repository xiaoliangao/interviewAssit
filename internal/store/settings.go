package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"time"

	"cv/internal/store/sqlitegen"
)

// ReadSetting 在键不存在时保留 dest 的默认值。
func ReadSetting(ctx context.Context, q *sqlitegen.Queries, key string, dest any) error {
	value, err := q.GetSetting(ctx, key)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	return json.Unmarshal([]byte(value), dest)
}

func WriteSetting(ctx context.Context, q *sqlitegen.Queries, key string, value any, now int64) error {
	raw, err := json.Marshal(value)
	if err != nil {
		return err
	}
	_, err = q.PutSetting(ctx, sqlitegen.PutSettingParams{Key: key, Value: string(raw), UpdatedAt: now})
	return err
}

func (db *DB) ReadSetting(ctx context.Context, key string, dest any) error {
	return ReadSetting(ctx, db.read, key, dest)
}

func (db *DB) WriteSetting(ctx context.Context, key string, value any) error {
	if err := WriteSetting(ctx, db.write, key, value, time.Now().UnixMilli()); err != nil {
		return err
	}
	db.publish(Change{Table: "settings"})
	return nil
}
