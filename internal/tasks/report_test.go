package tasks

import (
	"database/sql"
	"errors"
	"testing"

	"cv/internal/browser"
)

// 一个任务报告两个平台的问题：两个平台各自暂停、各出一张卡片，任务本身不被挂起。
func TestReportPlatformIssue(t *testing.T) {
	ctx := t.Context()
	db, q := openQueue(t, Options{})
	task, err := q.Enqueue(ctx, Spec{Kind: "jobs.collect", Params: []byte(`{}`)})
	if err != nil {
		t.Fatal(err)
	}
	if err := q.ReportPlatformIssue(ctx, task.ID, &browser.BlockedError{Platform: "BOSS", Kind: "captcha"}); err != nil {
		t.Fatal(err)
	}
	if err := q.ReportPlatformIssue(ctx, task.ID, &browser.StructureError{Platform: "moka", Expected: "岗位列表"}); err != nil {
		t.Fatal(err)
	}
	if err := q.ReportPlatformIssue(ctx, task.ID, errors.New("别的错误")); err == nil {
		t.Fatal("非平台问题也被接受")
	}
	notices, err := q.PlatformNotices(ctx)
	if err != nil || len(notices) != 2 {
		t.Fatalf("卡片 = %+v, %v", notices, err)
	}
	for _, n := range notices {
		if n.SourceTask != task.ID || (n.Platform == "boss") != (n.Card == "blocked") {
			t.Fatalf("卡片内容不对：%+v", n)
		}
	}
	var state string
	if err := db.ReadTx(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, "SELECT state FROM tasks WHERE id = ?", task.ID).Scan(&state)
	}); err != nil || state != "queued" {
		t.Fatalf("任务被改了状态：%q, %v", state, err)
	}
}
