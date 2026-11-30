package store

import (
	"slices"
	"testing"
	"time"
)

func BenchmarkDataLayer(b *testing.B) {
	db := openTest(b)
	ctx := b.Context()
	_, err := db.writer.ExecContext(ctx, `
		INSERT INTO companies (id, name, updated_at) VALUES (1, '示例公司', 1);
		WITH RECURSIVE numbers(n) AS (VALUES(1) UNION ALL SELECT n + 1 FROM numbers WHERE n < 10000)
		INSERT INTO jobs (platform, external_id, company_id, title, jd_text, dedupe_key, fetched_at, created_at, updated_at)
		  SELECT 'manual', n, 1, '后端开发 ' || n, '事件驱动系统与数据存储 ' || n, n, 1, 1, 1 FROM numbers;
	`)
	if err != nil {
		b.Fatal(err)
	}
	b.Run("Search10k", func(b *testing.B) {
		var samples []time.Duration
		for b.Loop() {
			start := time.Now()
			jobs, err := db.SearchJobs(ctx, "后端开发", 30)
			samples = append(samples, time.Since(start))
			if err != nil || len(jobs) != 30 {
				b.Fatalf("搜索 = %d, %v", len(jobs), err)
			}
		}
		reportP95(b, samples)
	})
	b.Run("WriteTransaction", func(b *testing.B) {
		var samples []time.Duration
		for b.Loop() {
			start := time.Now()
			tx, err := db.writer.BeginTx(ctx, nil)
			if err != nil {
				b.Fatal(err)
			}
			if _, err := tx.ExecContext(ctx, "UPDATE jobs SET jd_text = ? WHERE id = ?", "分布式任务处理", len(samples)%10000+1); err != nil {
				_ = tx.Rollback()
				b.Fatal(err)
			}
			if err := tx.Commit(); err != nil {
				b.Fatal(err)
			}
			samples = append(samples, time.Since(start))
		}
		reportP95(b, samples)
	})
}

func reportP95(b *testing.B, samples []time.Duration) {
	slices.Sort(samples)
	index := (95*len(samples)+99)/100 - 1
	b.ReportMetric(float64(samples[index])/float64(time.Millisecond), "ms/p95")
}
