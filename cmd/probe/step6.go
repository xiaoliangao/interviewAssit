package main

// 第 6 步的真实 WebKit 验证入口（主持人维护）。P 写 step6_pagetools.go 的 pageToolsProbe，
// H 写 step6_host.go 的 hostProbe；两人都不改这个文件和 main.go。
// 跑法：bash scripts/step6-probe.sh pagetools|host

import (
	"context"
	"errors"
	"os"
	"time"

	"github.com/egoist/mygo"
)

func runStep6(mode string) error {
	mygo.App.SetName("CV-Step6-Probe")
	dir, err := os.MkdirTemp("", "cv-step6-app-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(dir)
	mygo.App.SetPath(mygo.PathUserData, dir)
	mygo.App.OnWindowAllClosed(func() {})
	done := make(chan error, 1)
	mygo.App.WhenReady(func() {
		go func() {
			budget := 3 * time.Minute
			if mode == "hidden-perf" {
				budget = 5 * time.Minute
			}
			ctx, cancel := context.WithTimeout(context.Background(), budget)
			defer cancel()
			switch mode {
			case "pagetools":
				done <- pageToolsProbe(ctx)
			case "hidden-perf":
				done <- hiddenPerfProbe(ctx)
			default:
				done <- hostProbe(ctx)
			}
			mygo.App.Quit()
		}()
	})
	if err := mygo.App.Run(); err != nil {
		return err
	}
	select {
	case err := <-done:
		return err
	default:
		return errors.New("验证结束前窗口已退出")
	}
}
