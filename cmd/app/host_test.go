package main

import (
	"bytes"
	"encoding/json"
	"log/slog"
	"testing"
	"time"

	"cv/internal/secrets"
	"cv/internal/store"
)

func TestLogRecord(t *testing.T) {
	for _, tc := range []struct {
		name, trace, want string
		attrs             []slog.Attr
	}{
		{"模块名", "applier", "记录 step=1", []slog.Attr{slog.Int("step", 1)}},
		{"追踪号", "job-2", "记录 nested.step=2", []slog.Attr{slog.String("trace_id", "job-2"), slog.Group("nested", "step", 2)}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			r := slog.NewRecord(time.Now(), slog.LevelInfo, "记录", 0)
			r.AddAttrs(tc.attrs...)
			trace, msg := (appLogHandler{module: "applier"}).record(r)
			if trace != tc.trace || msg != tc.want {
				t.Fatalf("%q %q", trace, msg)
			}
		})
	}
}

func TestIsolatedData(t *testing.T) {
	for _, tc := range []struct {
		dir                       string
		generate, check, isolated bool
	}{
		{"", false, false, false}, {"dir", false, false, true}, {"", true, false, true}, {"", false, true, true},
	} {
		if useIsolatedData(tc.dir, tc.generate, tc.check) != tc.isolated {
			t.Fatal(tc)
		}
	}
}

func TestFaultMode(t *testing.T) {
	t.Setenv("CV_FAULT", "task.leased")
	if faultFromEnv(false).hook() != nil || faultFromEnv(true) != "task.leased" {
		t.Fatal("故障点应只在自检模式启用")
	}
}

// 首次引导和设置修改发生在日志装配之后，用同一个处理器核对新值立即生效。
func TestServiceLogRefresh(t *testing.T) {
	ctx := t.Context()
	db, err := store.Open(ctx, t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	sealer, err := secrets.NewSealer(make([]byte, 32))
	if err != nil {
		t.Fatal(err)
	}
	registry := db.Registry(sealer)
	l, off, err := openLog(ctx, db, registry)
	if err != nil {
		t.Fatal(err)
	}
	defer off()
	if err := registry.Put(ctx, "profile.name", "金丝雀甲", "test"); err != nil {
		t.Fatal(err)
	}
	if err := db.PutSetting(ctx, "models.redact_names", json.RawMessage(`["自检学校"]`)); err != nil {
		t.Fatal(err)
	}
	for _, module := range []string{"outreach", "applier", "inbound"} {
		handler := appLogHandler{log: l, module: module}
		record := slog.NewRecord(time.Now(), slog.LevelWarn, "自检 金丝雀甲", 0)
		record.AddAttrs(slog.String("school", "自检学校"))
		if err := handler.Handle(ctx, record); err != nil {
			t.Fatal(err)
		}
		rows, err := l.ByTrace(ctx, module)
		if err != nil || len(rows) != 1 || bytes.Contains(rows[0], []byte("金丝雀甲")) || bytes.Contains(rows[0], []byte("自检学校")) || bytes.Count(rows[0], []byte("[已脱敏]")) != 2 {
			t.Fatalf("%s 日志未正确写入或打码", module)
		}
		t.Log(string(rows[0]))
	}
}
