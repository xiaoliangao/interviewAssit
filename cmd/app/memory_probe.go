package main

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"runtime"
	"runtime/pprof"

	"cv/internal/ipc"
	"github.com/egoist/mygo"
)

// 本机调试通道按需采样。堆快照只含采样栈，在系统临时目录创建私有文件。
func (c *core) sampleMemory(_ context.Context, params json.RawMessage) (any, error) {
	var request struct{ Heap bool }
	if len(params) > 0 && json.Unmarshal(params, &request) != nil {
		return nil, ipc.ErrInvalidParams
	}
	var m runtime.MemStats
	runtime.ReadMemStats(&m)
	result := map[string]any{
		"pid": os.Getpid(), "heap_alloc_bytes": m.HeapAlloc, "heap_inuse_bytes": m.HeapInuse,
		"heap_idle_bytes": m.HeapIdle, "heap_released_bytes": m.HeapReleased, "stack_inuse_bytes": m.StackInuse,
		"go_sys_bytes": m.Sys, "goroutines": runtime.NumGoroutine(),
	}
	pages := map[string][]int{}
	mygo.RunOnMain(func() {
		for _, w := range mygo.Windows() {
			page := w.Page()
			if page == nil {
				continue
			}
			role := "visible"
			switch {
			case w == c.shell.mainWindow():
				role = "ui"
			case w.Parent() != nil:
				role = "popup"
			case !w.IsVisible():
				role = "hidden"
			}
			pages[role] = append(pages[role], page.ProcessID())
		}
		if c.Browser != nil {
			chrome, active, background := c.Browser.DebugTabPIDs()
			if chrome > 0 {
				pages["browser_ui"] = []int{chrome}
			}
			if active > 0 {
				pages["active_tab"] = []int{active}
			}
			if len(background) > 0 {
				pages["background_tabs"] = background
			}
		}
	})
	result["page_pids"] = pages
	if request.Heap {
		file, err := os.CreateTemp("", "cv-heap-*.pprof")
		if err != nil {
			return nil, err
		}
		err = errors.Join(pprof.WriteHeapProfile(file), file.Close())
		if err != nil {
			_ = os.Remove(file.Name())
			return nil, err
		}
		result["heap_profile"] = file.Name()
	}
	return result, nil
}
