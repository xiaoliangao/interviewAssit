package boss

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"log/slog"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"cv/internal/browser"
	"cv/internal/store"
)

func TestDailyQuotaMigration(t *testing.T) {
	ctx := t.Context()
	now := time.Date(2026, 12, 2, 23, 59, 0, 0, time.FixedZone("Local", -6*60*60))
	for _, tc := range []struct {
		name               string
		before             map[string]string
		limit, jobs, pages int
	}{
		{"首次使用", nil, 50, 0, 0},
		{"沿用页数设置与当天用量", map[string]string{"boss.daily_pages": "42", "boss.daily_read": `{"day":"2026-12-02","pages":70}`}, 42, 0, 70},
		{"保留零额度", map[string]string{"boss.daily_pages": "0"}, 0, 0, 0},
		{"新键优先", map[string]string{"boss.daily_pages": "42", "boss.daily_jobs": "12", "boss.daily_read": `{"day":"2026-12-02","pages":70}`, "boss.daily_usage": `{"day":"2026-12-02","jobs":3,"pages":9}`}, 12, 3, 9},
	} {
		t.Run(tc.name, func(t *testing.T) {
			db, err := store.Open(ctx, t.TempDir())
			if err != nil {
				t.Fatal(err)
			}
			defer db.Close()
			day := now
			c := New(Deps{DB: db, Now: func() time.Time { return day }})
			for k, v := range tc.before {
				if err := db.PutSetting(ctx, k, []byte(v)); err != nil {
					t.Fatal(err)
				}
			}
			for range 2 {
				b, err := c.Budget(ctx)
				if err != nil || b.DailyJobs != tc.limit || b.Jobs != tc.jobs || b.Pages != tc.pages || b.Day != now.Format(time.DateOnly) {
					t.Fatal(b, err)
				}
			}
			for _, key := range []string{"boss.daily_pages", "boss.daily_read"} {
				if _, err := db.GetSetting(ctx, key); !errors.Is(err, sql.ErrNoRows) {
					t.Fatalf("旧键 %s：%v", key, err)
				}
			}
			if tc.before["boss.daily_read"] != "" {
				raw, err := db.GetSetting(ctx, usageSetting)
				var saved map[string]any
				if err != nil || json.Unmarshal(raw, &saved) != nil || saved["jobs"] != float64(tc.jobs) || saved["pages"] != float64(tc.pages) {
					t.Fatal(string(raw), err)
				}
			}
			day = day.Add(time.Minute)
			b, err := c.Budget(ctx)
			if err != nil || b.Jobs != 0 || b.Pages != 0 || b.DailyJobs != tc.limit || b.Day != "2026-12-03" {
				t.Fatal(b, err)
			}
		})
	}
}

func TestGreetingAndPageSafetyLimit(t *testing.T) {
	ctx := t.Context()
	db, err := store.Open(ctx, t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	var opened []string
	var logs bytes.Buffer
	deps := CollectTestDeps(db, &opened)
	deps.Log = slog.New(slog.NewJSONHandler(&logs, nil))
	c := New(deps)
	if err := c.SetDailyJobs(ctx, 2); err != nil {
		t.Fatal(err)
	}
	if err := db.WriteSetting(ctx, usageSetting, DailyBudget{Day: c.now().Format(time.DateOnly), Jobs: 2, Pages: 64}); err != nil {
		t.Fatal(err)
	}
	job := GreetingJob{Key: "known", URL: fixtureJobURL + "known.html"}
	if _, err := c.GreetingDetail(ctx, job.URL); !errors.Is(err, ErrDailyLimit) {
		t.Fatal(err)
	}
	_, release, err := c.OpenGreeting(ctx, job, nil)
	if err != nil {
		t.Fatal(err)
	}
	release()
	// 「继续沟通」与直接打开聊天共用这项页面额度。
	if err := c.reservePage(ctx, nil); err != nil {
		t.Fatal(err)
	}
	if _, _, err := c.OpenGreeting(ctx, job, nil); !errors.Is(err, ErrDailyLimit) {
		t.Fatal(err)
	}
	if len(opened) != 1 || !strings.Contains(logs.String(), `"level":"WARN","msg":"BOSS 当日页面安全上限"`) {
		t.Fatal(opened, logs.String())
	}
	b, err := c.Budget(ctx)
	if err != nil || b.Jobs != 2 || b.Pages != 66 {
		t.Fatal(b, err)
	}
}

func TestConcurrentDetailReservations(t *testing.T) {
	ctx := t.Context()
	db, err := store.Open(ctx, t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	c := New(Deps{DB: db})
	if err := c.SetDailyJobs(ctx, 5); err != nil {
		t.Fatal(err)
	}
	var successes atomic.Int32
	var wg sync.WaitGroup
	for range 12 {
		wg.Go(func() {
			err := c.reserve(ctx, collectDetail, nil)
			if err == nil {
				successes.Add(1)
			} else if !errors.Is(err, ErrDailyLimit) {
				t.Error(err)
			}
		})
	}
	wg.Wait()
	b, err := c.Budget(ctx)
	if err != nil || successes.Load() != 3 || b.Jobs != 3 || b.Pages != 3 {
		t.Fatal(successes.Load(), b, err)
	}
}

type replyQuotaPage struct{ detailTestPage }

func (p *replyQuotaPage) Session() browser.SessionKind { return browser.SessionBoss }
func (p *replyQuotaPage) Navigate(_ context.Context, address string) error {
	p.address = address
	return nil
}

func TestReplyPollSharesPageBudget(t *testing.T) {
	ctx := t.Context()
	db, err := store.Open(ctx, t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	c := New(Deps{DB: db, Gate: readGate{}, Open: func(_ context.Context, _ browser.SessionKind, address string, _ bool) (browser.Page, func(), error) {
		return &replyQuotaPage{detailTestPage{address: address}}, func() {}, nil
	}})
	const address = "https://www.zhipin.com/web/geek/chat"
	p, release, err := c.OpenChat(ctx, address)
	if err != nil {
		t.Fatal(err)
	}
	defer release()
	for _, tc := range []struct {
		step  chatResult
		pages int
	}{
		{chatResult{Status: "clicked"}, 1},
		{chatResult{Status: "ok", ChatURL: address + "?thread=example"}, 2},
	} {
		if err := c.finishThreadSwitch(ctx, p, tc.step); err != nil {
			t.Fatal(err)
		}
		b, err := c.Budget(ctx)
		if err != nil || b.Jobs != 0 || b.Pages != tc.pages {
			t.Fatal(b, err)
		}
	}
}
