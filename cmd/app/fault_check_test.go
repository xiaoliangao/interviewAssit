package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"cv/internal/agent"
	"cv/internal/browser"
	"cv/internal/core/llmcall"
	"cv/internal/llm"
	"cv/internal/memory"
	"cv/internal/outward"
	"cv/internal/store"
	"cv/internal/tasks"
	"cv/internal/web"
)

// scripts/fault-check.py 为每个故障点启动一个独立的测试进程，再用同一目录重开宿主服务。
func TestFaultCheckWorker(t *testing.T) {
	dir := os.Getenv("CV_CHECK_WORK")
	if dir == "" {
		t.Skip("由 fault-check.py 在一次性目录内运行")
	}
	point := os.Getenv("CV_CHECK_POINT")
	demoCheckDir, demoModelURL = dir, os.Getenv("CV_CHECK_MODEL")
	ctx := t.Context()
	c, err := openCore(filepath.Join(dir, "data"), &appShell{sessions: browser.EphemeralSessions()}, web.Options{TestMode: true})
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	must(c.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		_, err := tx.ExecContext(ctx, "UPDATE schedules SET enabled=0")
		return nil, err
	}))
	c.Queue.Register("fault.probe", func(context.Context, tasks.Task) error { return nil })
	c.Queue.Register("fault.click", func(ctx context.Context, task tasks.Task) error {
		_, err := c.Outward.Run(ctx, 1, task, func(context.Context, outward.Action) error {
			f, err := os.OpenFile(filepath.Join(dir, "clicks"), os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0600)
			if err != nil {
				return err
			}
			_, err = f.WriteString("click\n")
			return errors.Join(err, f.Close())
		}, func(context.Context, outward.Action) (json.RawMessage, bool, error) { return nil, true, nil })
		return err
	})
	drain := func() {
		for range 40 {
			ran, err := c.Queue.RunOne(ctx)
			must(err)
			if !ran {
				return
			}
		}
		t.Fatal("队列未清空")
	}
	if os.Getenv("CV_FAULT") == "" {
		switch point {
		case "backup.mid":
			entries, err := os.ReadDir(c.DB.Layout.Backups)
			must(err)
			if len(entries) != 0 {
				t.Fatal("重启后仍有未完成的备份")
			}
			_, err = c.DB.Backup(ctx, time.Now())
			must(err)
		case "memory.purge_mid":
			_, err := c.Memory.Read(ctx, 1)
			if !errors.Is(err, memory.ErrDeleted) {
				t.Fatalf("删除标记失效：%v", err)
			}
		}
		drain()
		return
	}
	switch point {
	case "outward.after_intent", "outward.after_click":
		_, err = c.Outward.Reserve(ctx, outward.Intent{Kind: outward.Apply, TargetRef: "jobs/1", TraceID: "check"})
		must(err)
		_, err = c.Queue.Enqueue(ctx, tasks.Spec{Kind: "fault.click"})
		must(err)
	case "task.leased":
		_, err = c.Queue.Enqueue(ctx, tasks.Spec{Kind: "fault.probe"})
		must(err)
	case "backup.mid":
		_, err = c.DB.Backup(ctx, time.Now())
		must(err)
	case "memory.purge_mid":
		w, err := c.Memory.Commit(ctx, memory.Write{Attr: memory.PrefCity, Content: "意向城市：北京", SendForm: "意向城市：北京", Source: memory.Stated, Evidence: []memory.Evidence{{SourceKind: "conversation_item", SourceRef: "conversation_items/1", Quote: "北京", At: time.Now()}}}, memory.Origin{Kind: "user"})
		must(err)
		must(c.Memory.Forget(ctx, w.Memory.FactID, nil))
	case "agent.tool_started", "agent.mid_stream", "compaction.before_write":
		settings := c.Models.Settings()
		must(settings.SaveProvider(ctx, llmcall.ProviderInput{Name: "fake", Kind: llm.ProviderOpenAI, BaseURL: demoModelURL, APIKey: "sk-test-00001234"}))
		must(settings.SetMain(ctx, llm.ModelRef{Provider: "fake", Model: "fake"}))
		conv, err := c.Assistant.Create(ctx, "自检")
		must(err)
		message := "测试流式回复。"
		if point == "agent.tool_started" {
			message = "定时采集岗位"
			if os.Getenv("CV_CHECK_READ") == "1" {
				message = "自检：读取做法"
			}
		}
		if point == "compaction.before_write" {
			message = strings.Repeat("二面问了缓存一致性和消息队列的重试。", 1600)
		}
		_, err = c.Assistant.Send(ctx, conv.ID, agent.SendRequest{ClientID: "check", Text: message})
		must(err)
		if point == "compaction.before_write" {
			drain()
			_, err = c.Assistant.Organize(ctx, conv.ID, "")
			must(err)
		}
	}
	drain()
	t.Fatalf("未触发 %s", point)
}
