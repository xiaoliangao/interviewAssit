package main

import (
	"context"
	"database/sql"
	"testing"
	"time"

	"cv/internal/store"
	"cv/internal/store/sqlitegen"
)

func TestSpendingMonth(t *testing.T) {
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
		// 模型：人民币，带缓存
		{Kind: "llm", Task: "assistant", Provider: "deepseek", Model: sql.NullString{String: "deepseek-chat", Valid: true},
			InputTokens: n(1000), OutputTokens: n(200), CacheReadTokens: n(600), CacheWriteTokens: n(100),
			Currency: "CNY", CostMicro: n(3000), CostMicroCny: n(3000), TraceID: "a", CreatedAt: day1.UnixMilli()},
		// Jev：美元，不折算
		{Kind: "llm", Task: "applier.step", Provider: "typesafe", Model: sql.NullString{String: "jev-1.14.0", Valid: true},
			InputTokens: n(200), OutputTokens: n(20), Currency: "USD", CostMicro: n(8), TraceID: "b", CreatedAt: day1.UnixMilli()},
		// 语音：单价未知
		{Kind: "speech", Task: "voice.realtime", Provider: "bailian", InputTokens: n(500), OutputTokens: n(300),
			Currency: "CNY", TraceID: "c", CreatedAt: day1.Add(time.Hour).UnixMilli()},
		// 搜索：免费，不算单价未知
		{Kind: "search", Task: "web.search", Provider: "anysearch", Currency: "CNY", TraceID: "d", CreatedAt: day1.UnixMilli()},
		// 上个月的不算
		{Kind: "llm", Task: "assistant", Provider: "deepseek", Currency: "CNY", CostMicro: n(9), CostMicroCny: n(9),
			TraceID: "e", CreatedAt: lastMonth.UnixMilli()},
	}
	for _, r := range rows {
		if _, err := db.InsertUsage(ctx, r); err != nil {
			t.Fatal(err)
		}
	}
	m, err := SpendingBinding{&core{DB: db}}.Month(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if m.Total != (SpendAmount{CNYMicro: 3000, USDMicro: 8, Calls: 4, Unpriced: 1}) {
		t.Fatalf("合计 %+v", m.Total)
	}
	if m.Tokens != (SpendTokens{Uncached: 300, CacheWrite: 100, CacheRead: 600, Output: 200}) {
		t.Fatalf("token 构成 %+v", m.Tokens)
	}
	d := m.Daily[0]
	if d.Model.CNYMicro != 3000 || d.Jev.USDMicro != 8 || d.Voice.Tokens != 800 || d.Input != 1000 || d.CacheRead != 600 || d.Calls != 4 {
		t.Fatalf("1 号 %+v", d)
	}
	labels := map[string]string{}
	for _, g := range m.Tasks {
		labels[g.Key] = g.Label
	}
	if labels["model:assistant"] != "助手" || labels["jev:applier.step"] != "网申小决定（Jev）" || labels["voice:voice.realtime"] != "实时语音面试" {
		t.Fatalf("任务名 %v", labels)
	}
	if len(m.Recent) != 4 || m.Recent[0].Label != "实时语音面试" || m.Recent[0].CNYMicro != nil || m.Recent[0].USDMicro != nil {
		t.Fatalf("最近调用 %+v", m.Recent)
	}
	for _, c := range m.Recent {
		if c.Kind == "jev" && (c.USDMicro == nil || *c.USDMicro != 8 || c.CNYMicro != nil) {
			t.Fatalf("Jev 那一行 %+v", c)
		}
	}
}
