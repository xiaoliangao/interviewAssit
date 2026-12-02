package boss

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"log/slog"
	"testing"
	"testing/synctest"
	"time"

	"cv/internal/browser"
	"cv/internal/jobs"
	"cv/internal/store"
)

func TestKanzhunSalary(t *testing.T) {
	font := "kanzhun-mix, kanzhun-Regular"
	text, mapped := decodeListSalary("\uE030\uE031\uE032\uE033\uE034\uE035\uE036\uE037\uE038\uE039\uE03A\uE03B", &font)
	if !mapped || text != "\uE0300123456789\uE03B" {
		t.Fatal(text)
	}
	for _, other := range []string{"", "FixtureSalary"} {
		if _, mapped := decodeListSalary("\uE032K", &other); mapped {
			t.Fatalf("误用字体 %q", other)
		}
	}
	for _, tc := range []struct {
		raw  string
		want pay
	}{
		{"\uE032\uE036-\uE033\uE036K·\uE032\uE034薪", pay{jobs.Range{Min: 15, Max: 25}, false, "13"}},
		{"\uE03AK", pay{jobs.Range{Min: 9, Max: 9}, false, ""}},
		{" \uE032\uE031\uE031-\uE033\uE031\uE031 元/天 ", pay{jobs.Range{Min: 100, Max: 200}, true, ""}},
		{"\uE03A500 元/月", pay{jobs.Range{Min: 9.5, Max: 9.5}, false, ""}},
	} {
		text, mapped := decodeListSalary(tc.raw, &font)
		if got, ok := parsePay(text); !mapped || !ok || got != tc.want {
			t.Errorf("%q 得到 %+v", tc.raw, got)
		}
	}
}

func TestSearchSalaryValidation(t *testing.T) {
	ctx := t.Context()
	db, err := store.Open(ctx, t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	const raw = "\uE032\uE036-\uE033\uE036K·\uE032\uE034薪"
	var plain string
	open := func(_ context.Context, _ browser.SessionKind, url string, _ bool) (browser.Page, func(), error) {
		p := fullTestPage(url)
		_, id := jobURL(url, false)
		switch id {
		case "":
			p.data.State = signals{ListRoot: true}
			p.nextCards = func() []card {
				var cards []card
				for _, id := range []string{"pair", "list", "other"} {
					c := card{Href: fixtureJobURL + id + ".html", Title: "示例岗位", Company: "示例公司", Tags: []string{}, Salary: raw, SalaryRaw: raw, SalaryFont: "kanzhun-Regular"}
					if id == "other" {
						c.SalaryFont = "Other"
					}
					cards = append(cards, c)
				}
				return cards
			}
		case "pair":
			p.data.Detail.Salary, p.data.Detail.SalaryRaw = plain, plain
		case "other":
			p.data.Detail.Salary, p.data.Detail.SalaryRaw = raw, raw
		}
		return p, func() {}, nil
	}
	for _, tc := range []struct {
		detail    string
		bad, warn bool
	}{
		{"18-25K·13薪", true, true}, {"15-25K·14薪", true, true}, {"", true, false}, {"15000-25000 元/月·13薪", false, false},
	} {
		plain = tc.detail
		var buf bytes.Buffer
		c := New(Deps{DB: db, Open: open, Gate: readGate{}, Log: slog.New(slog.NewJSONHandler(&buf, nil)), Pause: func(context.Context, time.Duration) error { return nil }})
		if err := c.SetDailyJobs(ctx, 60); err != nil {
			t.Fatal(err)
		}
		rows, err := c.Search(ctx, Query{Keyword: "岗位"}, nil)
		if err != nil || len(rows) != 3 {
			t.Fatalf("%v %v", rows, err)
		}
		if f := rows[1].Fields; f.SalaryRaw != raw || (f.Salary == nil) != tc.bad || f.Salary != nil && *f.Salary != (jobs.Range{Min: 15, Max: 25}) {
			t.Fatal(f)
		}
		if rows[2].Fields.Salary != nil || rows[2].Fields.SalaryRaw != raw {
			t.Fatal(rows[2])
		}
		if plain != "" && (rows[0].Fields.Salary == nil || rows[0].Fields.SalaryRaw != raw) {
			t.Fatal(rows[0])
		}
		mark, err := db.GetSetting(ctx, badSalaryMap)
		if tc.bad && (err != nil || string(mark) != "true") || !tc.bad && !errors.Is(err, sql.ErrNoRows) {
			t.Fatalf("标记 %s，错误 %v", mark, err)
		}
		warns := 0
		unknowns := map[string]int{}
		d := json.NewDecoder(&buf)
		for d.More() {
			var m map[string]any
			if err := d.Decode(&m); err != nil {
				t.Fatal(err)
			}
			switch m["msg"] {
			case "薪资未识别":
				unknowns[m["external_id"].(string)]++
			case "BOSS 薪资字体映射不符":
				warns++
				if m["level"] != "WARN" || m["external_id"] != "pair" || m["list_salary"] != "15-25K·13薪" || m["detail_salary"] != plain {
					t.Fatal(m)
				}
			}
		}
		if (tc.warn && warns != 1) || (!tc.warn && warns != 0) || unknowns["other"] != 1 {
			t.Fatalf("警告 %d，未识别 %v", warns, unknowns)
		}
		for id, count := range unknowns {
			if count > 1 {
				t.Fatal(id, count)
			}
		}
	}
}

type yieldGate struct{}

func (yieldGate) Wait(ctx context.Context, _ string) error { return wait(ctx, 30*time.Second) }

func TestSearchAfterForegroundYield(t *testing.T) {
	db, err := store.Open(t.Context(), t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	synctest.Test(t, func(t *testing.T) {
		start := time.Now()
		var opened []string
		deps := CollectTestDeps(db, &opened)
		original := deps.Open
		deps.Gate = yieldGate{}
		deps.Open = func(ctx context.Context, k browser.SessionKind, u string, b bool) (browser.Page, func(), error) {
			deadline, ok := ctx.Deadline()
			if !ok || time.Until(deadline) != pageTimeout || time.Since(start) < 30*time.Second {
				t.Fatalf("让路 %v，页面剩余 %v", time.Since(start), time.Until(deadline))
			}
			page, closePage, err := original(ctx, k, u, b)
			if _, id := jobURL(u, false); id == "" && err == nil {
				list := page.(detailTestPage)
				list.nextCards = func() []card { return list.data.Cards }
				page = list
			}
			return page, closePage, err
		}
		c := New(deps)
		ctx, cancel := context.WithTimeout(t.Context(), 4*time.Minute)
		defer cancel()
		rows, err := c.Search(ctx, Query{Keyword: "示例"}, nil)
		if err != nil || len(rows) != 3 || len(opened) != 3 {
			t.Fatalf("读取 %d，打开 %v，错误 %v", len(rows), opened, err)
		}
		short, stop := context.WithTimeout(ctx, 10*time.Second)
		defer stop()
		if _, err := c.GreetingDetail(short, fixtureJobURL+"other.html"); !errors.Is(err, context.DeadlineExceeded) || len(opened) != 3 {
			t.Fatal(opened, err)
		}
	})
}
