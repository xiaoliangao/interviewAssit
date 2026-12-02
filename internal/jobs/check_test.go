package jobs

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"testing"

	"cv/internal/applog"
	"cv/internal/browser"
	"cv/internal/tasks"
)

type budgetChecker struct {
	checkFunc
	left int
}

func (c *budgetChecker) BOSSJobsLeft(context.Context) (int, error) { return c.left, nil }

func (c *budgetChecker) CheckDaily(ctx context.Context, job JobRef) (CheckState, error) {
	if job.Platform == PlatformBOSS {
		c.left--
	}
	return c.Check(ctx, job)
}

func TestCheckRecordsOnlyPageVerdicts(t *testing.T) {
	for _, tc := range []struct {
		name  string
		state CheckState
		err   error
	}{
		{"超时", "", context.DeadlineExceeded},
		{"检查器同时返回状态和错误", CheckUnreachable, errors.New("页面未加载")},
		{"缺少结论", "", nil},
		{"确认关闭", CheckClosed, nil},
		{"站点明确提示不可用", CheckUnreachable, nil},
	} {
		t.Run(tc.name, func(t *testing.T) {
			calls := 0
			ctx, s, now := testService(t, checkFunc(func(context.Context, JobRef) (CheckState, error) {
				calls++
				return tc.state, tc.err
			}))
			batch, err := s.Upsert(ctx, []Posting{samplePosting("1", "测试岗位")})
			must(t, err)
			id := batch.Added[0]
			prior := now.AddDate(0, 0, -1).UnixMilli()
			for _, mode := range []string{"每日", "投递前"} {
				// 今日的技术故障不能覆盖昨日成功的检查。
				writeTestSQL(t, s.db, "UPDATE jobs SET status='open', starred_at=1, check_state='ok', checked_at=? WHERE id=?", prior, id)
				calls = 0
				wantResult := tc.state
				wantState, wantAt := tc.state, now.UnixMilli()
				failed := tc.err != nil || tc.state == ""
				if failed {
					wantResult = ""
					wantState, wantAt = CheckOK, prior
				}
				if mode == "每日" {
					must(t, s.dailyCheck(ctx, tasks.Task{}))
				} else {
					got, err := s.CheckBeforeApply(ctx, id)
					if got != wantResult || (err != nil) != failed || tc.err != nil && !errors.Is(err, tc.err) {
						t.Fatalf("%s返回 %q，%v", mode, got, err)
					}
				}
				var state sql.NullString
				var at sql.NullInt64
				readTestSQL(t, s.db, "SELECT check_state,checked_at FROM jobs WHERE id=?", []any{id}, &state, &at)
				if calls != 1 || state.String != string(wantState) || !at.Valid || at.Int64 != wantAt {
					t.Fatalf("%s调用 %d 次，写入 %v、%v，期待 %q、%d", mode, calls, state, at, wantState, wantAt)
				}
			}
		})
	}
}

func TestDailyCheckLimits(t *testing.T) {
	for _, tc := range []struct {
		left, boss int
	}{
		{50, 10},
		{6, 1},
		{5, 0},
		{0, 0},
	} {
		t.Run(fmt.Sprint(tc.left), func(t *testing.T) {
			calls := map[string]int{}
			checker := &budgetChecker{left: tc.left, checkFunc: func(_ context.Context, job JobRef) (CheckState, error) {
				calls[job.Platform]++
				return CheckOK, nil
			}}
			ctx, s, now := testService(t, checker)
			var postings []Posting
			for i := range 34 {
				p := samplePosting(fmt.Sprint(i), "后端开发")
				if i < 12 {
					p.Platform = PlatformBOSS
				}
				postings = append(postings, p)
			}
			_, err := s.Upsert(ctx, postings)
			must(t, err)
			writeTestSQL(t, s.db, "UPDATE jobs SET starred_at=1")
			for range 2 {
				must(t, s.dailyCheck(ctx, tasks.Task{}))
				if calls[PlatformBOSS] != tc.boss || calls[PlatformFeishu] != 20 {
					t.Fatalf("初始额度 %d，今日开页 %v", tc.left, calls)
				}
			}
			*now = now.AddDate(0, 0, 1)
			checker.left = 50
			must(t, s.dailyCheck(ctx, tasks.Task{}))
			if calls[PlatformBOSS] != tc.boss+10 || calls[PlatformFeishu] != 40 {
				t.Fatalf("跨日未恢复次数：%v", calls)
			}
		})
	}
}

func TestDailyCheckStopsOnThirdConsecutiveFailure(t *testing.T) {
	ctx := context.Background()
	private := "私有页面内容"
	errWithContent := fmt.Errorf("%s: %w", private, context.DeadlineExceeded)
	for _, tc := range []struct {
		name       string
		sequence   []error
		verdict    CheckState
		wantCalls  int
		lastReason string
	}{
		{"连续三次失败", []error{browser.ErrPaused, errWithContent, tasks.HTTPError(503), nil}, CheckOK, 3, "网络：HTTP 503"},
		{"成功后重新计数", []error{errWithContent, errWithContent, nil, browser.ErrOffline, errors.New(private), errWithContent, nil}, CheckOK, 6, "超时"},
		{"连续站点报错页", []error{nil, nil, nil, nil}, CheckUnreachable, 3, "页面：站点明确提示页面暂时不可用"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			calls := 0
			checker := &budgetChecker{left: 50, checkFunc: func(context.Context, JobRef) (CheckState, error) {
				err := tc.sequence[calls]
				calls++
				return tc.verdict, err
			}}
			_, s, now := testService(t, checker)
			var err error
			s.log, err = applog.New(t.TempDir(), func(v string) string { return v }, s.now)
			must(t, err)
			var postings []Posting
			for i := range tc.sequence {
				p := samplePosting(fmt.Sprint(i), "测试岗位")
				if i%2 == 0 {
					p.Platform = PlatformBOSS
				}
				postings = append(postings, p)
			}
			due := samplePosting("due", "到期岗位")
			due.Deadline = now.UnixMilli()
			batch, err := s.Upsert(ctx, append(postings, due))
			must(t, err)
			writeTestSQL(t, s.db, "UPDATE jobs SET starred_at=1 WHERE external_id <> 'due'")
			task := tasks.Task{TraceID: "daily-check"}
			must(t, s.dailyCheck(ctx, task))
			if calls != tc.wantCalls {
				t.Fatalf("检查了 %d 个岗位", calls)
			}
			logs, err := s.log.ByTrace(ctx, task.TraceID)
			must(t, err)
			if len(logs) < 4 || !strings.Contains(string(logs[len(logs)-1]), "过期检查连续失败，已停止，"+tc.lastReason) {
				t.Fatalf("熔断日志：%s", logs)
			}
			for _, record := range logs {
				if strings.Contains(string(record), private) || !strings.Contains(string(record), `"level":"WARN"`) {
					t.Fatalf("不符合要求的日志：%s", record)
				}
			}
			var status string
			readTestSQL(t, s.db, "SELECT status FROM jobs WHERE id=?", []any{batch.Added[len(postings)]}, &status)
			if status != "expired" {
				t.Fatalf("熔断后本地截止状态：%s", status)
			}
		})
	}
}
