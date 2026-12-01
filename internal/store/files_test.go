package store

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"testing/fstest"
	"time"
)

func TestImportAndBackup(t *testing.T) {
	db := openTest(t)
	ctx := t.Context()
	layout := db.Layout
	content := fstest.MapFS{"archive/example.txt": &fstest.MapFile{Data: []byte("导入样本")}}
	first, err := layout.SaveImport(ctx, content)
	if err != nil {
		t.Fatal(err)
	}
	second, err := layout.SaveImport(ctx, content)
	if err != nil || first == second || filepath.Dir(first) != layout.Imports {
		t.Fatalf("导入目录 = %q, %q, %v", first, second, err)
	}
	if modeOf(t, first) != 0500 || modeOf(t, filepath.Join(first, "archive")) != 0500 ||
		modeOf(t, filepath.Join(first, "archive", "example.txt")) != 0400 {
		t.Fatal("导入内容仍可写")
	}
	// 测试框架清理临时目录时需要删除权限。
	t.Cleanup(func() {
		for _, dir := range []string{first, second} {
			_ = os.Chmod(dir, 0700)
			_ = os.Chmod(filepath.Join(dir, "archive"), 0700)
		}
	})

	for _, path := range []string{
		layout.Secrets, filepath.Join(layout.Transcripts, "1.json"),
		filepath.Join(layout.Snapshots, "demo"), filepath.Join(layout.Attachments, "demo"),
		filepath.Join(layout.Snapshots, snapshotStagePrefix+"incomplete"),
	} {
		if err := os.WriteFile(path, []byte("{}"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	start := time.Date(2026, 1, 1, 12, 0, 0, 0, time.UTC)
	var last string
	for day := 0; day < 15; day++ {
		last, err = db.Backup(ctx, start.AddDate(0, 0, day))
		if err != nil {
			t.Fatal(err)
		}
	}
	list, err := filepath.Glob(filepath.Join(layout.Backups, "cv-daily-*"))
	if err != nil || len(list) != 14 || filepath.Base(list[0]) != "cv-daily-"+start.AddDate(0, 0, 1).Format(backupTimeFormat) {
		t.Fatalf("保留的日备份 = %v, %v", list, err)
	}
	for _, path := range []string{"app.db", "transcripts/1.json", "snapshots/demo", "attachments/demo"} {
		if _, err := os.Stat(filepath.Join(last, path)); err != nil {
			t.Fatal(err)
		}
	}
	for _, path := range []string{"secrets.json", "imports", "logs", "cache", "app.sock", "snapshots/" + snapshotStagePrefix + "incomplete"} {
		if _, err := os.Stat(filepath.Join(last, path)); !os.IsNotExist(err) {
			t.Fatalf("%s 出现在备份中：%v", path, err)
		}
	}
	backup, err := sql.Open("sqlite", sqliteURL(filepath.Join(last, "app.db"), "mode=ro"))
	if err != nil {
		t.Fatal(err)
	}
	defer backup.Close()
	var integrity string
	if err := backup.QueryRowContext(ctx, "PRAGMA integrity_check").Scan(&integrity); err != nil || integrity != "ok" {
		t.Fatalf("备份完整性 = %q, %v", integrity, err)
	}
}

func TestSnapshotsDeduplicateAndVersion(t *testing.T) {
	db := openTest(t)
	seedApplication(t, db)
	var previousHash string
	for _, tt := range []struct {
		body         string
		wantVersion  int64
		wantSameHash bool
	}{
		{"版本一", 1, false},
		{"版本一", 2, true},
		{"版本二", 3, false},
	} {
		row, err := db.SaveSnapshot(t.Context(), SnapshotInput{
			ApplicationID: 1, Kind: "resume", Body: []byte(tt.body), RedactedText: []byte("脱敏文字"),
		})
		if err != nil {
			t.Fatal(err)
		}
		if row.Version != tt.wantVersion || (row.Sha256 == previousHash) != tt.wantSameHash {
			t.Fatalf("快照版本或去重错误：%+v", row)
		}
		file := filepath.Join(db.Layout.Root, row.Path)
		data, err := os.ReadFile(file)
		if err != nil || string(data) != tt.body || modeOf(t, file) != 0400 || filepath.Base(file) != row.Sha256 {
			t.Fatalf("快照文件错误：%s, %v", file, err)
		}
		previousHash = row.Sha256
	}
	rows, err := db.ListSnapshots(t.Context(), 1, "resume")
	if err != nil || len(rows) != 3 || rows[0].Sha256 != rows[1].Sha256 {
		t.Fatalf("快照历史 = %v, %v", rows, err)
	}
	files, err := os.ReadDir(db.Layout.Snapshots)
	if err != nil || len(files) != 3 {
		t.Fatalf("应有两份简历与一份脱敏文字，得到 %v, %v", files, err)
	}
}

func TestRecordExternal(t *testing.T) {
	db := openTest(t)
	ctx := t.Context()
	sqlTestExec(ctx, t, db, "INSERT INTO conversations (id,title,status,created_at,updated_at) VALUES (1,'示例','active',1,1)")
	raw := "仅供界面核对的原文：示例邮件\n第二行"
	parsed := json.RawMessage(`{"category":"interview"}`)
	id, err := db.RecordExternal(ctx, 1, 0, parsed, raw)
	if err != nil {
		t.Fatal(err)
	}
	var kind, content, details string
	if err := db.reader.QueryRowContext(ctx, "SELECT kind, content, details FROM conversation_items WHERE id = ?", id).
		Scan(&kind, &content, &details); err != nil {
		t.Fatal(err)
	}
	var local struct{ Raw string }
	if err := json.Unmarshal([]byte(details), &local); err != nil || local.Raw != raw || kind != "external" || content != string(parsed) {
		t.Fatalf("外部原文未正确隔离：kind=%s content=%s details=%s", kind, content, details)
	}
}

func TestExportClaimsUsesDatabase(t *testing.T) {
	db := openTest(t)
	ctx := t.Context()
	sqlTestExec(ctx, t, db, `
		INSERT INTO experiences VALUES (1, 'project', '示例经历', NULL, NULL, 1, 1);
		INSERT INTO claims (id, code, experience_id, text, involvement, has_metric, status, created_at, updated_at) VALUES (1, 'E01', 1, '数据库里的经历要点', 'member', 0, 'confirmed', 1, 1);
		INSERT INTO claim_sources (id, claim_id, kind, ref, excerpt, created_at) VALUES (1, 1, 'manual', '示例出处', NULL, 1)
	`)
	var out bytes.Buffer
	if err := db.ExportClaims(context.Background(), &out); err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{"**E01**", "数据库里的经历要点", "示例出处"} {
		if !strings.Contains(out.String(), want) {
			t.Fatalf("Markdown 缺少 %q", want)
		}
	}
	var text string
	if err := db.reader.QueryRowContext(ctx, "SELECT text FROM claims WHERE id = 1").Scan(&text); err != nil || text != "数据库里的经历要点" {
		t.Fatalf("库内容 = %q, %v", text, err)
	}
}
