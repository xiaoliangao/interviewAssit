package store

import (
	"os"
	"testing"
)

func TestMaintainWaitsForQueueThenReclaimsPages(t *testing.T) {
	db := openTest(t)
	ctx := t.Context()
	if _, err := db.writer.ExecContext(ctx, `
		INSERT INTO tasks(kind, params, state, next_run_at, trace_id, created_at, updated_at)
		  VALUES ('test', '{}', 'running', 0, 'test', 1, 1);
		CREATE TABLE scratch (id INTEGER PRIMARY KEY, data BLOB);
		INSERT INTO scratch VALUES (1, zeroblob(6291456)), (2, x'42');
		DELETE FROM scratch WHERE id=1;`); err != nil {
		t.Fatal(err)
	}
	if err := db.CheckpointWAL(ctx); err != nil {
		t.Fatal(err)
	}
	stats := func() (int64, int) {
		t.Helper()
		file, err := os.Stat(db.Layout.Database)
		if err != nil {
			t.Fatal(err)
		}
		var free int
		if err := db.reader.QueryRowContext(ctx, "PRAGMA freelist_count").Scan(&free); err != nil {
			t.Fatal(err)
		}
		return file.Size(), free
	}
	before, free := stats()
	if finished, err := db.Maintain(ctx); finished || err != nil {
		t.Fatalf("有任务时应延后维护：%v, %v", finished, err)
	}
	if current, left := stats(); current != before || left != free {
		t.Fatal("任务运行期间压实了数据库")
	}
	if _, err := db.writer.ExecContext(ctx, "UPDATE tasks SET state='done'"); err != nil {
		t.Fatal(err)
	}
	if finished, err := db.Maintain(ctx); !finished || err != nil {
		t.Fatalf("空闲时未完成维护：%v, %v", finished, err)
	}
	after, left := stats()
	if before-after < maintenanceBytes || left != 0 {
		t.Fatalf("压实前 %d 字节、%d 空页；压实后 %d 字节、%d 空页", before, free, after, left)
	}
	var data string
	if err := db.reader.QueryRowContext(ctx, "SELECT hex(data) FROM scratch WHERE id=2").Scan(&data); err != nil || data != "42" {
		t.Fatalf("保留行读取异常：%q, %v", data, err)
	}
}

func TestMaintainRetriesPinnedWAL(t *testing.T) {
	db := openTest(t)
	ctx := t.Context()
	tx, err := db.reader.BeginTx(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	var count int
	if err := tx.QueryRowContext(ctx, "SELECT count(*) FROM tasks").Scan(&count); err != nil {
		t.Fatal(err)
	}
	if _, err := db.writer.ExecContext(ctx, "CREATE TABLE scratch(data BLOB); INSERT INTO scratch VALUES(zeroblob(5242880))"); err != nil {
		t.Fatal(err)
	}
	wal := db.Layout.Database + "-wal"
	before, err := os.Stat(wal)
	if err != nil || before.Size() <= maintenanceBytes {
		t.Fatal("未生成超过 4 MiB 的 WAL", err)
	}
	if done, err := db.Maintain(ctx); done || err != nil {
		t.Fatalf("旧读快照尚在，应稍后重试：%v, %v", done, err)
	}
	if err := tx.Commit(); err != nil {
		t.Fatal(err)
	}
	if done, err := db.Maintain(ctx); !done || err != nil {
		t.Fatalf("读事务结束后未完成维护：%v, %v", done, err)
	}
	after, err := os.Stat(wal)
	if err != nil || after.Size() != 0 {
		t.Fatal("读事务结束后 WAL 未截断", err)
	}
	t.Logf("WAL %d → %d 字节", before.Size(), after.Size())
}
