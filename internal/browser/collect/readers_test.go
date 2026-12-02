package collect

import (
	"context"
	"errors"
	"testing"

	"cv/internal/browser"
	"cv/internal/browser/boss"
	"cv/internal/jobs"
	"cv/internal/store"
)

func TestDailyCheckChargesBOSSAndKeepsReason(t *testing.T) {
	ctx := context.Background()
	db, err := store.Open(ctx, t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	openErr := boss.ErrLoginRequired
	opened := 0
	s := New(Deps{DB: db, Gate: readGate{}, Open: func(context.Context, browser.SessionKind, string, bool) (browser.Page, func(), error) {
		opened++
		return nil, nil, openErr
	}})
	if err := s.boss.SetDailyJobs(ctx, 6); err != nil {
		t.Fatal(err)
	}
	ref := jobs.JobRef{Platform: jobs.PlatformBOSS, URL: "https://www.zhipin.com/job_detail/example.html"}
	state, err := s.CheckDaily(ctx, ref)
	var reason jobs.PageCheckError
	if state != "" || !errors.Is(err, boss.ErrLoginRequired) || !errors.As(err, &reason) || reason != "登录：请在浏览器登录 BOSS 直聘" {
		t.Fatalf("登录原因：%s, %v", state, err)
	}
	left, err := s.BOSSJobsLeft(ctx)
	if err != nil || left != 5 || opened != 1 {
		t.Fatalf("开页 %d 次，剩余 %d：%v", opened, left, err)
	}
	if err := s.boss.SetDailyJobs(ctx, 1); err != nil {
		t.Fatal(err)
	}
	state, err = s.CheckDaily(ctx, ref)
	if state != "" || !errors.Is(err, boss.ErrDailyLimit) || !errors.As(err, &reason) || reason != "额度：已达到 BOSS 当日读取上限" || opened != 1 {
		t.Fatalf("额度原因：%v，开页 %d 次", err, opened)
	}
	openErr = context.DeadlineExceeded
	ref = jobs.JobRef{Platform: jobs.PlatformOfficial, URL: "https://example.org/jobs/1"}
	if state, err := s.CheckDaily(ctx, ref); state != "" || !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("批量检查超时原因：%v", err)
	}
	if state, err := s.Check(ctx, ref); state != "" || !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("单个检查：%s, %v", state, err)
	}
}
