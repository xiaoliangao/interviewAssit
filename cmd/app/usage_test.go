package main

import (
	"context"
	"database/sql"
	"testing"
	"time"

	"cv/internal/store"
	"cv/internal/store/sqlitegen"
)

func TestUsageMonth(t *testing.T) {
	ctx := context.Background()
	db, err := store.Open(ctx, t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	now := time.Now()
	day1 := time.Date(now.Year(), now.Month(), 1, 10, 0, 0, 0, now.Location())
	lastMonth := day1.AddDate(0, 0, -1)
	n := func(v int64) sql.NullInt64 { return sql.NullInt64{Int64: v, Valid: true} }
	rows := []sqlitegen.InsertUsageParams{
		{Kind: "llm", Task: "assistant", Provider: "deepseek", Model: sql.NullString{String: "deepseek-chat", Valid: true},
			InputTokens: n(1000), OutputTokens: n(200), CacheReadTokens: n(600), CacheWriteTokens: n(100),
			TraceID: "a", CreatedAt: day1.UnixMilli()},
		{Kind: "llm", Task: "applier.step", Provider: "typesafe", Model: sql.NullString{String: "jev-1.14.0", Valid: true},
			InputTokens: n(200), OutputTokens: n(20), TraceID: "b", CreatedAt: day1.UnixMilli()},
		{Kind: "speech", Task: "voice.realtime", Provider: "bailian", InputTokens: n(500), OutputTokens: n(300),
			TraceID: "c", CreatedAt: day1.Add(time.Hour).UnixMilli()},
		{Kind: "search", Task: "web.search", Provider: "anysearch", TraceID: "d", CreatedAt: day1.UnixMilli()},
		// 上个月的不算
		{Kind: "llm", Task: "assistant", Provider: "deepseek", InputTokens: n(100),
			TraceID: "e", CreatedAt: lastMonth.UnixMilli()},
	}
	for _, r := range rows {
		if _, err := db.InsertUsage(ctx, r); err != nil {
			t.Fatal(err)
		}
	}
	m, err := UsageBinding{&core{DB: db}}.Month(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if m.Calls != 4 {
		t.Fatalf("合计 %d", m.Calls)
	}
	if m.Tokens != (UsageTokens{Uncached: 300, CacheWrite: 100, CacheRead: 600, Output: 200}) {
		t.Fatalf("token 构成 %+v", m.Tokens)
	}
	d := m.Daily[0]
	if d.Model != (UsageSeries{Calls: 1, Tokens: 1200}) || d.Jev != (UsageSeries{Calls: 1, Tokens: 220}) ||
		d.Voice != (UsageSeries{Calls: 1, Tokens: 800}) || d.Search.Calls != 1 || d.Input != 1000 || d.CacheRead != 600 || d.Calls != 4 {
		t.Fatalf("1 号 %+v", d)
	}
	labels := map[string]string{}
	for _, g := range m.Tasks {
		labels[g.Key] = g.Label
	}
	if labels["model:assistant"] != "助手" || labels["jev:applier.step"] != "网申小决定（Jev）" || labels["voice:voice.realtime"] != "实时语音面试" {
		t.Fatalf("任务名 %v", labels)
	}
	if len(m.Recent) != 4 || m.Recent[0].Label != "实时语音面试" || m.Recent[0].Tokens != 800 {
		t.Fatalf("最近调用 %+v", m.Recent)
	}
	for _, c := range m.Recent {
		if c.Kind == "jev" && c.Tokens != 220 {
			t.Fatalf("Jev 那一行 %+v", c)
		}
	}
}
