package store

import (
	"context"
	"database/sql"
	"io/fs"
	"path/filepath"
	"testing"

	"github.com/pressly/goose/v3"
)

// 0002 重建 claims、claim_sources：旧数据原样保留，外键和索引还在，「了解」能写进去。
func TestMigration2KeepsClaims(t *testing.T) {
	ctx := context.Background()
	writer, err := sql.Open("sqlite", sqliteURL(filepath.Join(t.TempDir(), "app.db"), "_pragma=foreign_keys(1)", "_txlock=immediate"))
	if err != nil {
		t.Fatal(err)
	}
	writer.SetMaxOpenConns(1)
	defer writer.Close()
	source, _ := fs.Sub(migrations, "migrations")
	provider, err := goose.NewProvider(goose.DialectSQLite3, writer, source, goose.WithDisableGlobalRegistry(true))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := provider.UpTo(ctx, 1); err != nil {
		t.Fatal(err)
	}
	for _, stmt := range []string{
		`INSERT INTO experiences (id, kind, title, created_at, updated_at) VALUES (1, 'work', '后端开发实习生', 1, 1)`,
		`INSERT INTO claims (id, code, experience_id, text, involvement, status, created_at, updated_at) VALUES (5, 'E05', 1, '压测下单接口', 'lead', 'confirmed', 1, 1)`,
		`INSERT INTO claim_sources (claim_id, kind, ref, created_at) VALUES (5, 'resume', 'import:1', 1)`,
	} {
		if _, err := writer.ExecContext(ctx, stmt); err != nil {
			t.Fatal(stmt, err)
		}
	}
	if _, err := provider.Up(ctx); err != nil {
		t.Fatal(err)
	}
	var code string
	var sources int
	if err := writer.QueryRowContext(ctx, `SELECT code, (SELECT count(*) FROM claim_sources WHERE claim_id = 5) FROM claims WHERE id = 5`).Scan(&code, &sources); err != nil || code != "E05" || sources != 1 {
		t.Fatalf("旧数据没保留：%v %q %d", err, code, sources)
	}
	if _, err := writer.ExecContext(ctx, `UPDATE claims SET involvement = 'aware' WHERE id = 5`); err != nil {
		t.Fatal("「了解」写不进去：", err)
	}
	if _, err := writer.ExecContext(ctx, `INSERT INTO claim_sources (claim_id, kind, ref, created_at) VALUES (99, 'chat', 'x', 1)`); err == nil {
		t.Fatal("外键没有生效")
	}
	var problems int
	if err := writer.QueryRowContext(ctx, `SELECT count(*) FROM pragma_foreign_key_check`).Scan(&problems); err != nil || problems != 0 {
		t.Fatalf("外键检查：%v %d", err, problems)
	}
	if _, err := writer.ExecContext(ctx, `DELETE FROM claims WHERE id = 5`); err != nil {
		t.Fatal(err)
	}
	if err := writer.QueryRowContext(ctx, `SELECT count(*) FROM claim_sources`).Scan(&sources); err != nil || sources != 0 {
		t.Fatalf("删要点没有连带删出处：%v %d", err, sources)
	}
}

func TestMigration9ResetsOnlyCollectionAndPreservesMarks(t *testing.T) {
	ctx := t.Context()
	writer, err := sql.Open("sqlite", sqliteURL(filepath.Join(t.TempDir(), "app.db"), "_pragma=foreign_keys(1)"))
	if err != nil {
		t.Fatal(err)
	}
	defer writer.Close()
	source, _ := fs.Sub(migrations, "migrations")
	p, err := goose.NewProvider(goose.DialectSQLite3, writer, source, goose.WithDisableGlobalRegistry(true))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := p.UpTo(ctx, 8); err != nil {
		t.Fatal(err)
	}
	if _, err := writer.ExecContext(ctx, `
        INSERT INTO schedules (rule,task_kind,params,created_at,updated_at) VALUES
            ('daily 12:30','jobs.collect','{}',1,1),('daily 09:00','jobs.check','{}',1,1);
        INSERT INTO companies(id,name,updated_at) VALUES(1,'示例公司',1);
        INSERT INTO jobs(id,platform,external_id,company_id,title,dedupe_key,status,fetched_at,created_at,updated_at) VALUES
            (1,'boss','archived',1,'岗位','1','archived',1,1,1),(2,'boss','greeted',1,'岗位','2','open',1,1,1);
        INSERT INTO targets(id,name,job_type,created_at,updated_at) VALUES(1,'方向','social',1,1);
        INSERT INTO applications(job_id,target_id,channel,status,created_at,updated_at) VALUES(2,1,'boss','greeted',1,2);
    `); err != nil {
		t.Fatal(err)
	}
	if _, err := p.Up(ctx); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct{ sql, want string }{
		{"SELECT enabled||' '||rule FROM schedules WHERE task_kind='jobs.collect'", "0 daily 12:30"},
		{"SELECT enabled FROM schedules WHERE task_kind='jobs.check'", "1"},
		{"SELECT mark FROM job_marks WHERE external_id='archived'", "archived"},
		{"SELECT reply_state||' '||greeted_at FROM jobs WHERE id=2", "waiting 2"},
		{"SELECT mark FROM job_marks WHERE external_id='greeted'", "greeted"},
	} {
		var got string
		if err := writer.QueryRowContext(ctx, tc.sql).Scan(&got); err != nil || got != tc.want {
			t.Fatalf("%s 得到 %q, %v", tc.sql, got, err)
		}
	}
	if _, err := writer.ExecContext(ctx, "UPDATE jobs SET status='open' WHERE id=1; DELETE FROM jobs WHERE id=1"); err != nil {
		t.Fatal(err)
	}
	var mark string
	if err := writer.QueryRowContext(ctx, "SELECT group_concat(mark) FROM job_marks WHERE external_id='archived'").Scan(&mark); err != nil || mark != "deleted" {
		t.Fatal(mark, err)
	}
}
