package store

import (
	"context"
	"database/sql"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/pressly/goose/v3"
)

func openTest(t testing.TB) *DB {
	t.Helper()
	db, err := Open(t.Context(), t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	return db
}

func TestMigration(t *testing.T) {
	db := openTest(t)
	ctx := t.Context()
	for _, tt := range []struct {
		name, query, want string
		conn              *sql.DB
	}{
		{"goose 版本", "SELECT max(version_id) FROM goose_db_version WHERE is_applied = 1", fmt.Sprint(latestMigration), db.reader},
		{"WAL", "PRAGMA journal_mode", "wal", db.reader},
		{"写池外键", "PRAGMA foreign_keys", "1", db.writer},
		{"读池外键", "PRAGMA foreign_keys", "1", db.reader},
		{"读池只读", "PRAGMA query_only", "1", db.reader},
		{"清零删除", "PRAGMA secure_delete", "1", db.writer},
		{"忙等待", "PRAGMA busy_timeout", "5000", db.writer},
	} {
		t.Run(tt.name, func(t *testing.T) {
			var got string
			if err := tt.conn.QueryRowContext(ctx, tt.query).Scan(&got); err != nil || got != tt.want {
				t.Fatalf("得到 %q, %v；期望 %q", got, err, tt.want)
			}
		})
	}
	if db.writer.Stats().MaxOpenConnections != 1 || db.reader.Stats().MaxOpenConnections <= 1 {
		t.Fatal("读写连接池未按预期分开")
	}
	if _, err := db.reader.ExecContext(ctx, "DELETE FROM settings"); err == nil {
		t.Fatal("读池允许写入")
	}
	if _, err := db.writer.ExecContext(ctx, "INSERT INTO settings VALUES ('test', '错误 JSON', 1)"); err == nil {
		t.Fatal("迁移没有限制 JSON")
	}

	rows, err := db.reader.QueryContext(ctx, `
		SELECT schema.name, fk."from"
		FROM sqlite_schema AS schema JOIN pragma_foreign_key_list(schema.name) AS fk
		WHERE schema.type = 'table'
		  AND NOT EXISTS (
		    SELECT 1 FROM pragma_index_list(schema.name) AS idx
		      JOIN pragma_index_info(idx.name) AS col
		    WHERE idx.partial = 0 AND col.seqno = 0 AND col.name = fk."from"
		  )
		  AND NOT EXISTS (
		    SELECT 1 FROM pragma_table_info(schema.name) AS col
		    WHERE col.name = fk."from" AND col.type = 'INTEGER' AND col.pk = 1
		      AND (SELECT count(*) FROM pragma_table_info(schema.name) WHERE pk <> 0) = 1
		  )
	`)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	for rows.Next() {
		var table, column string
		if err := rows.Scan(&table, &column); err != nil {
			t.Fatal(err)
		}
		t.Errorf("外键 %s.%s 缺少可用索引", table, column)
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
}

func TestMigrationExistingDatabase(t *testing.T) {
	for _, tt := range []struct {
		name       string
		bootstrap  string
		wantError  string
		wantBackup bool
		wantFailed bool
	}{
		{"低版本", "", "", true, false},
		{"未来版本", fmt.Sprintf("INSERT INTO goose_db_version(version_id, is_applied) VALUES (%d, 1)", latestMigration+1), "请升级 App", false, false},
		{"失败回滚", "CREATE TABLE settings (value TEXT)", "数据库迁移失败", true, true},
	} {
		t.Run(tt.name, func(t *testing.T) {
			ctx := t.Context()
			dir := t.TempDir()
			file := filepath.Join(dir, "app.db")
			old, err := sql.Open("sqlite", sqliteURL(file))
			if err != nil {
				t.Fatal(err)
			}
			_, err = old.ExecContext(ctx, `CREATE TABLE goose_db_version (
				id INTEGER PRIMARY KEY AUTOINCREMENT, version_id INTEGER NOT NULL, is_applied INTEGER NOT NULL, tstamp TIMESTAMP DEFAULT CURRENT_TIMESTAMP
			); INSERT INTO goose_db_version(version_id, is_applied) VALUES (0, 1)`)
			if err == nil && tt.bootstrap != "" {
				_, err = old.ExecContext(ctx, tt.bootstrap)
			}
			old.Close()
			if err != nil {
				t.Fatal(err)
			}
			db, err := Open(ctx, dir)
			if tt.wantError == "" {
				if err != nil {
					t.Fatal(err)
				}
				defer db.Close()
			} else if err == nil || !strings.Contains(err.Error(), tt.wantError) {
				t.Fatalf("Open = %v", err)
			}
			backups, err := filepath.Glob(filepath.Join(dir, "backups", "migrations", "migration-*", "app.db"))
			if err != nil || (len(backups) == 1) != tt.wantBackup {
				t.Fatalf("迁移备份 = %v, %v", backups, err)
			}
			if tt.wantFailed {
				reopened, err := sql.Open("sqlite", sqliteURL(file))
				if err != nil {
					t.Fatal(err)
				}
				defer reopened.Close()
				var tables int
				err = reopened.QueryRowContext(ctx, "SELECT count(*) FROM sqlite_schema WHERE name IN ('settings','targets','tasks')").Scan(&tables)
				if err != nil || tables != 1 {
					t.Fatalf("失败迁移留下了表：%d, %v", tables, err)
				}
			}
		})
	}
}

func TestRemoveLegacyCampusSource(t *testing.T) {
	ctx := t.Context()
	dir := t.TempDir()
	v7, err := sql.Open("sqlite", sqliteURL(filepath.Join(dir, "app.db"), "_pragma=foreign_keys(1)"))
	if err != nil {
		t.Fatal(err)
	}
	defer v7.Close()
	files, err := fs.Sub(migrations, "migrations")
	if err != nil {
		t.Fatal(err)
	}
	provider, err := goose.NewProvider(goose.DialectSQLite3, v7, files, goose.WithDisableGlobalRegistry(true))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := provider.UpTo(ctx, 7); err != nil {
		t.Fatal(err)
	}
	_, err = v7.ExecContext(ctx, `
		INSERT INTO feed_sources(id,kind,name,url,etag,last_modified) VALUES
		    (1,'chickener','旧来源','https://example.com/old','',''),
		    (2,'rss','订阅','https://example.com/feed','etag','上次更新');
		INSERT INTO feed_posts(id,source_id,external_id,company,position,job_type,cohort,degree,ownership,industry,location,
		    update_date,deadline,deadline_raw,apply_url,email,announcement_url,notes,title,link,published_at,
		    first_seen_at,changed_at,content_hash,state,relevance,reason,updated_at)
		    SELECT id,id,'GUID','示例公司','开发','秋招','27届','本科起','民企','软件','杭州',
		           '2026-12-02','','','','','','','开发','',0,
		           1,1,'hash','new','unknown','',1 FROM feed_sources;
		INSERT INTO feed_facets VALUES (1,'location','杭州'),(2,'location','上海');
		INSERT INTO proposals(id,kind,title,items,status,source,created_at,updated_at) VALUES
		    (1,'feeds.campus','旧公告','{"items":[{"target":"feed_posts/1"}]}','pending','task',1,1),
		    (2,'feeds.campus','用户订阅','{"items":[{"target":"feed_posts/2"}]}','pending','task',1,1),
		    (3,'feeds.campus','已处理','{"items":[{"target":"feed_posts/1"}]}','done','task',1,1),
		    (4,'other','其他卡片','{"items":[{"target":"feed_posts/1"}]}','pending','task',1,1);`)
	if err != nil {
		t.Fatal(err)
	}
	if err := v7.Close(); err != nil {
		t.Fatal(err)
	}
	db, err := Open(ctx, dir)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	for _, check := range []struct{ query, want string }{
		{"SELECT group_concat(id) FROM feed_sources", "2"},
		{"SELECT group_concat(id) FROM feed_posts", "2"},
		{"SELECT group_concat(post_id) FROM feed_facets", "2"},
		{"SELECT etag || last_modified FROM feed_sources WHERE id=2", ""},
		{"SELECT group_concat(status, ',') FROM (SELECT status FROM proposals ORDER BY id)", "expired,pending,done,pending"},
		{"SELECT decided_at IS NOT NULL AND updated_at>1 FROM proposals WHERE id=1", "1"},
	} {
		var got string
		if err := db.reader.QueryRowContext(ctx, check.query).Scan(&got); err != nil || got != check.want {
			t.Errorf("%s：得到 %q，期望 %q，错误 %v", check.query, got, check.want, err)
		}
	}
}

func seedApplication(t testing.TB, db *DB) {
	t.Helper()
	if err := db.Write(t.Context(), func(tx *sql.Tx) ([]Change, error) {
		_, err := tx.ExecContext(t.Context(), `
			INSERT INTO companies (id, name, updated_at) VALUES (1, '示例公司', 1);
			INSERT INTO jobs (id, platform, external_id, company_id, title, dedupe_key, fetched_at, created_at, updated_at)
				VALUES (1, 'manual', 'example', 1, '后端开发', 'example', 1, 1, 1);
			INSERT INTO targets (id, name, job_type, created_at, updated_at) VALUES (1, '示例方向', 'intern', 1, 1);
			INSERT INTO applications (id, job_id, target_id, channel, status, created_at, updated_at)
				VALUES (1, 1, 1, 'manual', 'draft', 1, 1);
		`)
		return nil, err
	}); err != nil {
		t.Fatal(err)
	}
}

func TestJobSearchIndex(t *testing.T) {
	db := openTest(t)
	seedApplication(t, db)
	ctx := t.Context()
	for _, tt := range []struct {
		update string
		query  string
		want   int
	}{
		{"", "后端开发", 1},
		{"", "后端", 1},
		{"", "%", 0},
		{"UPDATE jobs SET jd_text = '事件驱动', title = '基础平台' WHERE id = 1", "事件驱动", 1},
		{"", "后端开发", 0},
		{"DELETE FROM applications; DELETE FROM jobs", "事件驱动", 0},
	} {
		if tt.update != "" {
			_, err := db.writer.ExecContext(ctx, tt.update)
			if err != nil {
				t.Fatal(err)
			}
		}
		jobs, err := db.SearchJobs(ctx, tt.query, 10)
		if err != nil || len(jobs) != tt.want {
			t.Fatalf("搜索 %q = %d, %v；期望 %d", tt.query, len(jobs), err, tt.want)
		}
	}
}

func TestSubscribeAfterWrite(t *testing.T) {
	db := openTest(t)
	ctx := t.Context()
	var events []Change
	stop := db.Subscribe(func(change Change) {
		if _, err := db.GetSetting(ctx, "hello"); err != nil {
			t.Error("提交前收到了事件", err)
		}
		events = append(events, change)
	})
	defer stop()
	if err := db.Write(ctx, func(tx *sql.Tx) ([]Change, error) {
		_, err := tx.ExecContext(ctx, "INSERT INTO settings VALUES ('hello', 'true', 1)")
		return []Change{{Table: "settings", ID: 1}}, err
	}); err != nil {
		t.Fatal(err)
	}
	err := db.Write(ctx, func(tx *sql.Tx) ([]Change, error) {
		return []Change{{Table: "settings", ID: 2}}, fmt.Errorf("模拟事务失败")
	})
	if err == nil || len(events) != 1 || events[0] != (Change{Table: "settings", ID: 1}) {
		t.Fatalf("变更通知 = %+v；事务错误 = %v", events, err)
	}
}

func sqlTestExec(ctx context.Context, t *testing.T, db *DB, statements string) {
	t.Helper()
	if _, err := db.writer.ExecContext(ctx, statements); err != nil {
		t.Fatal(err)
	}
}

func modeOf(t *testing.T, path string) os.FileMode {
	t.Helper()
	info, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	return info.Mode().Perm()
}

func TestReadTxAndCheckpoint(t *testing.T) {
	ctx := context.Background()
	db := openTest(t)
	if err := db.PutSetting(ctx, "test.key", []byte(`1`)); err != nil {
		t.Fatal(err)
	}
	err := db.ReadTx(ctx, func(tx *sql.Tx) error {
		var v string
		return tx.QueryRowContext(ctx, "SELECT value FROM settings WHERE key = 'test.key'").Scan(&v)
	})
	if err != nil {
		t.Fatalf("ReadTx: %v", err)
	}
	if err := db.CheckpointWAL(ctx); err != nil {
		t.Fatalf("CheckpointWAL: %v", err)
	}
}
