package boss_test

import (
	"bytes"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"slices"
	"testing"
	"time"

	"cv/internal/browser/boss"
	"cv/internal/browser/collect"
	"cv/internal/jobs"
	"cv/internal/store"
	"cv/internal/tasks"
)

func TestCollectBackfillsAndRanks(t *testing.T) {
	const jobURL = "https://www.zhipin.com/job_detail/"
	for _, tc := range []struct {
		limit, filled int
		at            string
	}{
		{4, 0, "BOSS 岗位详情 2/2"},
		{6, 2, "BOSS 补读岗位 2/2"},
	} {
		t.Run(fmt.Sprint(tc.limit), func(t *testing.T) {
			ctx := t.Context()
			db, err := store.Open(ctx, t.TempDir())
			if err != nil {
				t.Fatal(err)
			}
			defer db.Close()
			library := jobs.New(jobs.Deps{DB: db, Queue: tasks.New(db, tasks.Options{})})
			var seed []jobs.Posting
			for _, id := range []string{"old", "recent", "archived", "past", "summary", "known"} {
				p := jobs.Posting{Platform: jobs.PlatformBOSS, ExternalID: id, URL: jobURL + id + ".html", Company: "示例公司", Title: "示例岗位", Detail: jobs.Summary, Source: jobs.FromCollect}
				if id == "known" {
					p.Detail, p.JD = jobs.Full, "已有的完整职位描述"
				}
				if id == "past" {
					p.Deadline = 1
				}
				seed = append(seed, p)
			}
			added, err := library.Upsert(ctx, seed)
			if err != nil {
				t.Fatal(err)
			}
			if err := library.Dismiss(ctx, added.Added[2]); err != nil {
				t.Fatal(err)
			}
			if err := db.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
				_, err := tx.ExecContext(ctx, `INSERT INTO job_marks VALUES('boss','removed','deleted','已删除',1)`)
				return nil, err
			}); err != nil {
				t.Fatal(err)
			}
			var opened []string
			var logs bytes.Buffer
			fixture := boss.CollectTestDeps(db, &opened, "archived", "removed")
			s := collect.New(collect.Deps{DB: db, Store: library, Open: fixture.Open, Gate: fixture.Gate, Pause: fixture.Pause,
				Log: slog.New(slog.NewJSONHandler(&logs, nil))})
			if err := s.SetDailyJobs(ctx, tc.limit); err != nil {
				t.Fatal(err)
			}
			if err := s.SetQueries(ctx, []boss.Query{{Keyword: "示例"}}); err != nil {
				t.Fatal(err)
			}
			if _, err := s.Collect(ctx, 1, jobs.CollectParams{Platforms: []string{jobs.PlatformBOSS}}); err != nil {
				t.Fatal(err)
			}
			result, err := s.Result(ctx, 1)
			if err != nil || len(result.Platforms) != 1 {
				t.Fatalf("采集结果 %+v %v", result, err)
			}
			r := result.Platforms[0]
			if r.SkippedMarked != 2 || r.Read != 5 || r.Added != 1 || r.Stopped != "daily_limit" || r.At != tc.at || r.DetailFull == nil || *r.DetailFull != 2 || r.BackfillFull == nil || *r.BackfillFull != tc.filled {
				t.Fatalf("采集结果 %+v", r)
			}
			if r.DetailJobs == nil || *r.DetailJobs != 2 || r.BackfillJobs == nil || *r.BackfillJobs != tc.filled || r.JobsLeft == nil || *r.JobsLeft != 2 || r.PagesToday == nil || *r.PagesToday != 3+tc.filled {
				t.Fatalf("采集用量 %+v", r)
			}
			wantOrder := []string{"new", "summary", "recent", "old"}[:2+tc.filled]
			if !slices.Equal(opened, wantOrder) {
				t.Fatalf("详情读取顺序 %v", opened)
			}
			var summary map[string]any
			if err := json.Unmarshal(logs.Bytes(), &summary); err != nil {
				t.Fatal(err)
			}
			for key, want := range map[string]any{"level": "INFO", "msg": "BOSS 采集小结", "list_pages": 1.0, "list_rows": 5.0, "skipped_marked": 2.0, "detail_known_skipped": 1.0,
				"detail_attempted": 2.0, "detail_full": 2.0, "detail_incomplete": 0.0, "backfill_attempted": float64(tc.filled), "backfill_full": float64(tc.filled), "detail_jobs": 2.0, "backfill_jobs": float64(tc.filled), "jobs_left": 2.0, "pages_today": float64(3 + tc.filled), "stopped": "daily_limit"} {
				if summary[key] != want {
					t.Errorf("小结 %s=%v，期望 %v", key, summary[key], want)
				}
			}
			known, err := library.Get(ctx, added.Added[5])
			if err != nil || known.JD != seed[5].JD || known.Detail != jobs.Full || known.SourceRef != "task:1" {
				t.Fatalf("摘要刷新原详情失败：%+v %v", known, err)
			}
			var freshID int64
			if err := db.ReadTx(ctx, func(tx *sql.Tx) error {
				return tx.QueryRowContext(ctx, `SELECT j.id FROM jobs j JOIN tasks t ON t.kind='rank.score'
                    JOIN json_each(t.params,'$.job_ids') ids ON ids.value=j.id WHERE j.external_id='new'`).Scan(&freshID)
			}); err != nil {
				t.Fatal(err)
			}
			fresh, err := library.Get(ctx, freshID)
			if err != nil || fresh.JD == "" || fresh.JDFields == nil || fresh.JDFields.Salary == nil || fresh.JDFields.Salary.Min != 15 {
				t.Fatalf("新岗位不能立即查看：%+v %v", fresh, err)
			}
			if tc.filled > 0 {
				var raw string
				if err := db.ReadTx(ctx, func(tx *sql.Tx) error {
					return tx.QueryRow("SELECT params FROM tasks WHERE kind='rank.score' ORDER BY id DESC LIMIT 1").Scan(&raw)
				}); err != nil {
					t.Fatal(err)
				}
				var rank jobs.RankParams
				if json.Unmarshal([]byte(raw), &rank) != nil || !slices.Equal(rank.JobIDs, []int64{added.Added[1], added.Added[0]}) {
					t.Fatal(raw)
				}
				for _, id := range rank.JobIDs {
					row, err := library.Get(ctx, id)
					if err != nil || row.Detail != jobs.Full || row.JD == "" {
						t.Fatalf("补读未入库：%+v %v", row, err)
					}
				}
			}
			c := boss.New(fixture)
			for range 2 {
				if _, err := c.GreetingDetail(ctx, jobURL+"known.html"); err != nil {
					t.Fatal(err)
				}
			}
			if _, err := c.GreetingDetail(ctx, jobURL+"known.html"); !errors.Is(err, boss.ErrDailyLimit) {
				t.Fatal(err)
			}
		})
	}
}

func TestCollectRestoresOnlyMissingBOSSPay(t *testing.T) {
	ctx := t.Context()
	db, err := store.Open(ctx, t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	const raw = "\ue032\ue031\ue031-\ue033\ue031\ue031元/天"
	legacy := `{"salary_raw":"` + raw + `","tags":["实习"],"extra":1}`
	cases := []struct {
		id, platform, fields string
		restore              bool
	}{
		{"legacy", "boss", legacy, true},
		{"known-font", "boss", `{"salary_raw":"` + raw + `","salary_font":"kanzhun-mix"}`, true},
		{"other-font", "boss", `{"salary_raw":"` + raw + `","salary_font":"Other"}`, false},
		{"empty-font", "boss", `{"salary_raw":"` + raw + `","salary_font":""}`, false},
		{"monthly", "boss", `{"salary_raw":"` + raw + `","salary":{"min":10,"max":15}}`, false},
		{"daily", "boss", `{"salary_raw":"` + raw + `","daily_pay":{"min":300,"max":400}}`, false},
		{"unsupported", "boss", `{"salary_raw":"待定"}`, false},
		{"other-platform", "official", legacy, false},
	}
	if err := db.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		if _, err := tx.ExecContext(ctx, `INSERT INTO companies(id,name,updated_at) VALUES(1,'示例公司',1)`); err != nil {
			return nil, err
		}
		for _, tc := range cases {
			_, err := tx.ExecContext(ctx, `INSERT INTO jobs(platform,external_id,company_id,title,dedupe_key,created_at,updated_at,fetched_at,page_fields,jd_fields,source)
                VALUES(?,?,1,'示例岗位','fixture',1,2,3,?,'{"degree":"本科"}','collect')`, tc.platform, tc.id, tc.fields)
			if err != nil {
				return nil, err
			}
		}
		return nil, nil
	}); err != nil {
		t.Fatal(err)
	}
	library := jobs.New(jobs.Deps{DB: db})
	s := collect.New(collect.Deps{DB: db, Store: library})
	if err := s.SetQueries(ctx, []boss.Query{}); err != nil {
		t.Fatal(err)
	}
	for i, bad := range []bool{true, false, false} {
		if err := db.WriteSetting(ctx, "boss.salary_font_map_bad", bad); err != nil {
			t.Fatal(err)
		}
		if _, err := s.Collect(ctx, int64(i+1), jobs.CollectParams{Platforms: []string{jobs.PlatformBOSS}}); err != nil {
			t.Fatal(err)
		}
		if err := db.ReadTx(ctx, func(tx *sql.Tx) error {
			for _, tc := range cases {
				var actual, want, parsed string
				var updated, fetched int
				restore := !bad && tc.restore
				err := tx.QueryRowContext(ctx, `SELECT page_fields,
                    CASE WHEN ? THEN json_set(?,'$.daily_pay',json_object('min',100.0,'max',200.0)) ELSE ? END,
                    jd_fields,updated_at,fetched_at FROM jobs WHERE external_id=?`, restore, tc.fields, tc.fields, tc.id).Scan(&actual, &want, &parsed, &updated, &fetched)
				if err != nil {
					return err
				}
				if actual != want || parsed != `{"degree":"本科"}` || updated != 2 || fetched != 3 {
					t.Errorf("补算 %s 得到 %s，预期 %s；JD %s，时间 %d/%d", tc.id, actual, want, parsed, updated, fetched)
				}
			}
			var n int
			if err := tx.QueryRowContext(ctx, `SELECT count(*) FROM tasks WHERE kind='rank.score'`).Scan(&n); err != nil {
				return err
			}
			if n != 0 {
				t.Errorf("补算排了 %d 个打分任务", n)
			}
			return nil
		}); err != nil {
			t.Fatal(err)
		}
	}
}

func TestCollectReportsDailyPageLimit(t *testing.T) {
	ctx := t.Context()
	db, err := store.Open(ctx, t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	library := jobs.New(jobs.Deps{DB: db})
	var opened []string
	deps := boss.CollectTestDeps(db, &opened)
	now := time.Date(2026, 12, 2, 12, 0, 0, 0, time.UTC)
	var logs bytes.Buffer
	s := collect.New(collect.Deps{DB: db, Store: library, Open: deps.Open, Gate: deps.Gate, Now: func() time.Time { return now }, Log: slog.New(slog.NewJSONHandler(&logs, nil))})
	if err := s.SetDailyJobs(ctx, 10); err != nil {
		t.Fatal(err)
	}
	if err := s.SetQueries(ctx, []boss.Query{{Keyword: "示例"}}); err != nil {
		t.Fatal(err)
	}
	if err := db.WriteSetting(ctx, "boss.daily_usage", boss.DailyBudget{Day: "2026-12-02", Pages: 90}); err != nil {
		t.Fatal(err)
	}
	result, err := s.Collect(ctx, 1, jobs.CollectParams{Platforms: []string{jobs.PlatformBOSS}})
	if err != nil || len(result.Platforms) != 1 {
		t.Fatal(result, err)
	}
	r := result.Platforms[0]
	if r.Stopped != "daily_limit" || r.JobsLeft == nil || *r.JobsLeft != 10 || r.ListPages == nil || *r.ListPages != 0 || r.PagesToday == nil || *r.PagesToday != 90 || len(opened) != 0 || !bytes.Contains(logs.Bytes(), []byte("BOSS 当日页面安全上限")) {
		t.Fatal(r, opened, logs.String())
	}
}
