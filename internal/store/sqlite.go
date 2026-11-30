package store

import (
	"context"
	"database/sql"
	"fmt"
	"strconv"
	"strings"

	_ "modernc.org/sqlite"
)

// CheckSQLite 在内存库中验证设置，并检查触发 secure-delete 的 FTS5 写操作。
func CheckSQLite(ctx context.Context) (string, error) {
	db, err := sql.Open("sqlite", ":memory:")
	if err != nil {
		return "", err
	}
	defer db.Close()
	db.SetMaxOpenConns(1)
	var version string
	if err := db.QueryRowContext(ctx, "SELECT sqlite_version()").Scan(&version); err != nil {
		return "", err
	}
	parts := strings.Split(version, ".")
	if len(parts) < 2 {
		return version, fmt.Errorf("无法识别 SQLite 版本 %q", version)
	}
	major, errMajor := strconv.Atoi(parts[0])
	minor, errMinor := strconv.Atoi(parts[1])
	if errMajor != nil || errMinor != nil || major < 3 || (major == 3 && minor < 44) {
		return version, fmt.Errorf("SQLite %s 低于 3.44 或版本无效", version)
	}
	for _, statement := range []string{
		"CREATE VIRTUAL TABLE resume_idx USING fts5(body)",
		"INSERT INTO resume_idx(resume_idx, rank) VALUES('secure-delete', 1)",
		"INSERT INTO resume_idx(rowid, body) VALUES(1, 'canarydocument')",
		"DELETE FROM resume_idx WHERE rowid=1",
	} {
		if _, err := db.ExecContext(ctx, statement); err != nil {
			return version, err
		}
	}
	var format, hits, enabled int
	if err := db.QueryRowContext(ctx, `SELECT
		(SELECT v FROM resume_idx_config WHERE k='version'),
		(SELECT count(*) FROM resume_idx WHERE resume_idx MATCH 'canarydocument'),
		(SELECT v FROM resume_idx_config WHERE k='secure-delete')`).Scan(&format, &hits, &enabled); err != nil {
		return version, err
	}
	if format < 5 || hits != 0 || enabled != 1 {
		return version, fmt.Errorf("FTS5 删除校验失败（格式 %d，命中 %d，开关 %d）", format, hits, enabled)
	}
	return version, nil
}
