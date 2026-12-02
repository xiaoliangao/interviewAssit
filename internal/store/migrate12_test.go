package store

import (
	"database/sql"
	"io/fs"
	"path/filepath"
	"testing"
	"time"

	"github.com/pressly/goose/v3"
)

func TestMigration12ResetUnreachableChecks(t *testing.T) {
	ctx := t.Context()
	db, err := sql.Open("sqlite", sqliteURL(filepath.Join(t.TempDir(), "app.db"), "_pragma=foreign_keys(1)"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	files, err := fs.Sub(migrations, "migrations")
	if err != nil {
		t.Fatal(err)
	}
	p, err := goose.NewProvider(goose.DialectSQLite3, db, files, goose.WithDisableGlobalRegistry(true))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := p.UpTo(ctx, 11); err != nil {
		t.Fatal(err)
	}
	if _, err := db.ExecContext(ctx, "INSERT INTO companies(id,name,updated_at) VALUES(1,'示例公司',1)"); err != nil {
		t.Fatal(err)
	}
	start := time.Date(2026, 12, 2, 14, 0, 0, 0, time.UTC)
	end := start.Add(3 * time.Hour)
	cases := []struct {
		status, state string
		at            int64
		reset         bool
	}{
		{"open", "unreachable", start.UnixMilli() - 1, false},
		{"open", "unreachable", start.UnixMilli(), true},
		{"open", "unreachable", end.UnixMilli() - 1, true},
		{"open", "unreachable", end.UnixMilli(), false},
		{"open", "ok", start.UnixMilli(), false},
		{"expired", "unreachable", start.UnixMilli(), false},
		{"expired", "closed", start.UnixMilli(), false},
		{"expired", "deadline", start.UnixMilli(), false},
		{"archived", "unreachable", start.UnixMilli(), false},
	}
	for i, tc := range cases {
		_, err := db.ExecContext(ctx, `INSERT INTO jobs(id,platform,external_id,company_id,title,dedupe_key,fetched_at,created_at,updated_at,status,check_state,checked_at)
			VALUES(?1,'feishu','ext-'||?1,1,'示例岗位','key-'||?1,1,1,1,?2,?3,?4)`, i+1, tc.status, tc.state, tc.at)
		if err != nil {
			t.Fatal(err)
		}
	}
	if _, err := p.UpTo(ctx, 12); err != nil {
		t.Fatal(err)
	}
	for i, tc := range cases {
		var status string
		var state sql.NullString
		var at sql.NullInt64
		if err := db.QueryRowContext(ctx, "SELECT status,check_state,checked_at FROM jobs WHERE id=?", i+1).Scan(&status, &state, &at); err != nil {
			t.Fatal(err)
		}
		wantState := sql.NullString{String: tc.state, Valid: true}
		wantAt := sql.NullInt64{Int64: tc.at, Valid: true}
		if tc.reset {
			wantState, wantAt = sql.NullString{}, sql.NullInt64{}
		}
		if status != tc.status || state != wantState || at != wantAt {
			t.Errorf("第 %d 条迁移后为 %s、%v、%v，期待 %s、%v、%v", i+1, status, state, at, tc.status, wantState, wantAt)
		}
	}
}
