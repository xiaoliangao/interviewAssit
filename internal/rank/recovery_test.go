package rank

import (
	"database/sql"
	"os"
	"path/filepath"
	"testing"
	"time"

	"cv/internal/jobs"
	"cv/internal/store"
	"github.com/pressly/goose/v3"
)

func TestRequeueLegacyScoreBatchOnce(t *testing.T) {
	ctx := t.Context()
	dir := t.TempDir()
	conn, err := sql.Open("sqlite", filepath.Join(dir, "app.db"))
	must(t, err)
	defer conn.Close()
	provider, err := goose.NewProvider(goose.DialectSQLite3, conn, os.DirFS("../store/migrations"), goose.WithDisableGlobalRegistry(true))
	must(t, err)
	_, err = provider.UpTo(ctx, 10)
	must(t, err)
	const content = "解析岗位描述失败：模型回答未通过结构校验"
	const params = `{"job_ids":[162,163,164]}`
	cases := []struct {
		kind, state, reason string
		requeue             bool
	}{
		{jobs.RankTask, "waiting_user", content, true},
		{jobs.RankTask, "waiting_user", "岗位打分失败：模型回答不完整", true},
		{jobs.RankTask, "waiting_user", "JD 解析结果格式无效", true},
		{jobs.RankTask, "waiting_user", "解析岗位描述失败：模型服务商不可用", false},
		{jobs.RankTask, "canceled", content, false},
		{"jobs.check", "waiting_user", content, false},
	}
	for i, tc := range cases {
		_, err := conn.ExecContext(ctx, `INSERT INTO tasks(id,kind,state,last_error,params,attempts,next_run_at,trace_id,created_at,updated_at)
			VALUES(?,?,?,?,?,2,1,'test',1,1)`, i+184, tc.kind, tc.state, tc.reason, params)
		must(t, err)
	}
	db, err := store.Open(ctx, dir)
	must(t, err)
	for i, tc := range cases {
		task, err := db.TaskByID(ctx, int64(i+184))
		must(t, err)
		if task.Params != params || task.Attempts != 2 {
			t.Fatalf("任务 %d 批次参数或尝试次数改变", task.ID)
		}
		if tc.requeue {
			if task.State != "queued" || task.LastError.Valid || task.NextRunAt > time.Now().UnixMilli() {
				t.Fatalf("任务 %d 未就绪，状态 %q，原因 %q", task.ID, task.State, task.LastError.String)
			}
		} else if task.State != tc.state || task.LastError.String != tc.reason {
			t.Fatalf("任务 %d 被误恢复", task.ID)
		}
	}
	must(t, db.Close())
	// 再次出现相同诊断，模拟后续启动，迁移不得重复恢复。
	_, err = conn.ExecContext(ctx, "UPDATE tasks SET state='waiting_user',last_error=? WHERE id=184", content)
	must(t, err)
	db, err = store.Open(ctx, dir)
	must(t, err)
	defer db.Close()
	task, err := db.TaskByID(ctx, 184)
	must(t, err)
	if task.State != "waiting_user" || task.LastError.String != content {
		t.Fatal("同一个批次被重复恢复")
	}
}
