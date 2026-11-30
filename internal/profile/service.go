package profile

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"time"

	"cv/internal/store"
	"cv/internal/store/sqlitegen"
)

type Deps struct {
	DB       *store.DB
	Registry *store.Registry
	Now      func() time.Time
}

type Service struct {
	db       *store.DB
	registry *store.Registry
	now      func() time.Time
}

func New(deps Deps) *Service {
	if deps.Now == nil {
		deps.Now = time.Now
	}
	return &Service{db: deps.DB, registry: deps.Registry, now: deps.Now}
}

func (s *Service) read(ctx context.Context, fn func(*sqlitegen.Queries) error) error {
	return s.db.ReadTx(ctx, func(tx *sql.Tx) error {
		return fn(sqlitegen.New(tx))
	})
}

func (s *Service) write(ctx context.Context, fn func(*sqlitegen.Queries) ([]store.Change, error)) error {
	return s.db.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		return fn(sqlitegen.New(tx))
	})
}

func setting(ctx context.Context, q *sqlitegen.Queries, key string, out any) error {
	raw, err := q.GetSetting(ctx, key)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	if err := json.Unmarshal([]byte(raw), out); err != nil {
		return errors.New("资料设置格式无效")
	}
	return nil
}

func optional(text string) sql.NullString {
	return sql.NullString{String: text, Valid: text != ""}
}
