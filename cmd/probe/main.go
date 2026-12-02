package main

import (
	"context"
	"embed"
	"errors"
	"flag"
	"fmt"
	"log"
	"os"
	"time"

	"cv/internal/browser"
	"cv/internal/store"
	"github.com/egoist/mygo"
)

//go:embed fixture.html frame.html hidden.html sample.pdf
var files embed.FS

func main() {
	if len(os.Args) > 1 && os.Args[1] == "transcribe" {
		if err := probeTranscribe(os.Args[2:]); err != nil {
			log.Fatal(err)
		}
		return
	}
	mode := flag.String("mode", "browser", "browser, seed, restart, sqlite, pagetools, host, hidden-perf, collect, apply 或 greet")
	run := flag.String("run", "manual", "两次启动之间共用的夹具会话名")
	flag.Parse()
	if err := execute(*mode, *run); err != nil {
		log.Fatal(err)
	}
}

func execute(mode, run string) error {
	if mode == "sqlite" {
		version, err := store.CheckSQLite(context.Background())
		if err == nil {
			fmt.Printf("MYGO-11 SQLite %s FTS5 secure-delete=1 format=5 MATCH=0\n", version)
		}
		return err
	}
	if mode == "collect" {
		return runStep8Collect()
	}
	// 第 9 步：A 网申助手、B BOSS 打招呼的真实 WebKit 验证，各自在 step9_A.go、step9_B.go 里
	if mode == "apply" {
		return runStep9A()
	}
	if mode == "greet" {
		return runStep9B()
	}
	if mode == "pagetools" || mode == "host" || mode == "hidden-perf" {
		return runStep6(mode)
	}
	if mode != "browser" && mode != "seed" && mode != "restart" {
		return fmt.Errorf("未知验证模式 %q", mode)
	}
	probe, err := newLocalProbe()
	if err != nil {
		return err
	}
	defer probe.close()
	mygo.App.SetName("CV-Step1-Probe")
	dir, err := os.MkdirTemp("", "cv-step1-app-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(dir)
	mygo.App.SetPath(mygo.PathUserData, dir)
	// 两个阶段都要能跨窗口关闭继续执行。
	mygo.App.OnWindowAllClosed(func() {})

	done := make(chan error, 1)
	mygo.App.WhenReady(func() {
		go func() {
			ctx, cancel := context.WithTimeout(context.Background(), 35*time.Second)
			defer cancel()
			done <- probe.check(ctx, mode, browser.ProbeSessions(run))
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
