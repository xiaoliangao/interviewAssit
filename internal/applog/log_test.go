package applog

import (
	"bufio"
	"encoding/json"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestMaskAndRotate(t *testing.T) {
	dir := t.TempDir()
	now := time.Date(2026, 1, 1, 23, 0, 0, 0, time.UTC)
	secrets := []string{"金丝雀甲", "canary@example.invalid", "example-test-key", "example-test-token"}
	mask := func(s string) string {
		for _, value := range secrets {
			s = strings.ReplaceAll(s, value, "[已脱敏]")
		}
		return s
	}
	logger, err := New(dir, mask, func() time.Time { return now })
	if err != nil {
		t.Fatal(err)
	}
	for _, day := range []int{1, 2, 15, 16} {
		now = time.Date(2026, 1, day, 23, 0, 0, 0, time.UTC)
		if err := logger.Log(t.Context(), "trace-1", slog.LevelInfo, strings.Join(secrets, " ")+"\n示例"); err != nil {
			t.Fatal(err)
		}
	}
	for _, file := range []string{"2026-01-01.jsonl", "2026-01-02.jsonl"} {
		if _, err := os.Stat(filepath.Join(dir, file)); !os.IsNotExist(err) {
			t.Fatalf("超期文件未删除：%s, %v", file, err)
		}
	}
	for _, file := range []string{"2026-01-15.jsonl", "2026-01-16.jsonl"} {
		data, err := os.ReadFile(filepath.Join(dir, file))
		if err != nil {
			t.Fatal(err)
		}
		for _, value := range secrets {
			if strings.Contains(string(data), value) {
				t.Fatalf("日志包含敏感测试值，文件 %s", file)
			}
		}
		var entry struct {
			TraceID string `json:"trace_id"`
			Msg     string `json:"msg"`
		}
		scanner := bufio.NewScanner(strings.NewReader(string(data)))
		if !scanner.Scan() || json.Unmarshal(scanner.Bytes(), &entry) != nil ||
			entry.TraceID != "trace-1" || strings.Count(entry.Msg, "[已脱敏]") != len(secrets) || scanner.Scan() {
			t.Fatalf("日志不是一行带追踪号的脱敏 JSON：%s", file)
		}
	}
}
