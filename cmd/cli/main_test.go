package main

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"os"
	"runtime"
	"testing"

	"cv/internal/ipc"
	"cv/internal/store"
)

func TestCommandLineUsesAppSocket(t *testing.T) {
	ctx := t.Context()
	// macOS 的 Unix socket 地址上限比默认临时目录路径短。
	dir, err := os.MkdirTemp("", "cv-cli-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(dir) })
	var output bytes.Buffer
	if err := run(ctx, []string{"status"}, dir, &output); !errors.Is(err, ipc.ErrNotRunning) || output.Len() != 0 {
		t.Fatalf("App 未启动：%q, %v", output.String(), err)
	}
	db, err := store.Open(ctx, dir)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if err := db.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		_, err := tx.ExecContext(ctx, `
			INSERT INTO companies(id, name, updated_at) VALUES (1, '示例公司', 1);
			INSERT INTO jobs (platform, external_id, company_id, title, dedupe_key, fetched_at, created_at, updated_at)
				VALUES ('manual', 'example', 1, '示例岗位', 'example', 1, 1, 1);
		`)
		return nil, err
	}); err != nil {
		t.Fatal(err)
	}
	server, err := ipc.Start(ctx, dir, func(ctx context.Context) (any, error) { return db.ListJobs(ctx) })
	if err != nil {
		t.Fatal(err)
	}
	defer server.Close()
	info, err := os.Lstat(ipc.SocketPath(dir))
	if err != nil || info.Mode()&os.ModeSocket == 0 || (runtime.GOOS != "windows" && info.Mode().Perm() != 0600) {
		t.Fatalf("socket 权限：%v, %v", info, err)
	}
	if err := run(ctx, []string{"status"}, dir, &output); err != nil {
		t.Fatal(err)
	}
	var status ipc.Status
	if err := json.Unmarshal(output.Bytes(), &status); err != nil || !status.Running {
		t.Fatalf("cv status = %q, %v", output.String(), err)
	}
	output.Reset()
	if err := run(ctx, []string{"jobs", "list", "--json"}, dir, &output); err != nil {
		t.Fatal(err)
	}
	var jobs []store.Job
	if err := json.Unmarshal(output.Bytes(), &jobs); err != nil || len(jobs) != 1 || jobs[0].Title != "示例岗位" {
		t.Fatalf("cv jobs list --json = %q, %v", output.String(), err)
	}
}
