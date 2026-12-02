package main

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os/exec"
	"strconv"
	"strings"
	"sync/atomic"
	"time"

	"cv/internal/browser"
	"github.com/egoist/mygo"
)

// 用同一个本地网页反复开关，分别观察窗口关闭、名额归还和旧文档是否仍在执行。
func hiddenPerfProbe(ctx context.Context) error {
	var beats atomic.Int64
	mux := http.NewServeMux()
	mux.HandleFunc("GET /beat", func(w http.ResponseWriter, _ *http.Request) {
		beats.Add(1)
		w.WriteHeader(http.StatusNoContent)
	})
	mux.HandleFunc("GET /redirect", func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, "/frames", http.StatusFound)
	})
	mux.HandleFunc("GET /frames", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		fmt.Fprint(w, `<!doctype html><iframe src="/"></iframe><script>window.open("/");</script>`)
	})
	mux.HandleFunc("GET /", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		fmt.Fprint(w, `<!doctype html><title>本地性能夹具</title><script>
		setInterval(() => {
			const until = performance.now() + 2;
			while (performance.now() < until) {}
			fetch("/beat", {cache:"no-store"}).catch(() => {});
		}, 32);
		</script>`)
	})
	server := httptest.NewServer(mux)
	defer server.Close()
	sessions := browser.EphemeralSessions()
	for round := 1; round <= 3; round++ {
		run, cancel := context.WithTimeout(ctx, 20*time.Second)
		err := sampleHidden(run, sessions, server.URL, &beats, round)
		cancel()
		if err != nil {
			return err
		}
	}
	// 模拟重定向和子框架，故意遗漏主动释放，验证看门狗和下一次借用。
	start := time.Now()
	page, release, err := sessions.OpenHidden(ctx, browser.SessionBoss, server.URL+"/redirect", true)
	if err != nil {
		return err
	}
	defer release()
	wins := mygo.Windows()
	if len(wins) != 1 || wins[0].Page() == nil {
		return fmt.Errorf("重定向或弹窗产生了额外窗口")
	}
	pid := wins[0].Page().ProcessID()
	closed := make(chan struct{})
	defer wins[0].OnClosed(func() { close(closed) })()
	select {
	case <-closed:
	case <-ctx.Done():
		return fmt.Errorf("超时的隐藏页仍未关闭：%w", ctx.Err())
	}
	if _, err := page.Frames(ctx); !errors.Is(err, browser.ErrPageClosed) {
		return fmt.Errorf("超时关闭后旧页面仍可使用：%v", err)
	}
	fmt.Printf("timeout_closed_after=%s windows=%d pid=%d\n", time.Since(start).Round(time.Second), len(mygo.Windows()), pid)
	return sampleHidden(ctx, sessions, server.URL, &beats, 4)
}

func sampleHidden(ctx context.Context, sessions browser.Sessions, address string, beats *atomic.Int64, round int) error {
	p, release, err := sessions.OpenHidden(ctx, browser.SessionBoss, address, true)
	if err != nil {
		return fmt.Errorf("第 %d 次打开隐藏页：%w", round, err)
	}
	defer release()
	wins := mygo.Windows()
	if len(wins) != 1 || wins[0].Page() == nil {
		return fmt.Errorf("预期一个隐藏页，实际 %d 个窗口", len(wins))
	}
	win := wins[0]
	closed := make(chan struct{})
	defer win.OnClosed(func() { close(closed) })()
	pid := win.Page().ProcessID()
	if pid < 1 {
		return fmt.Errorf("无法取得夹具内容进程")
	}
	if err := p.WaitIdle(ctx, 100*time.Millisecond); err != nil {
		return fmt.Errorf("隐藏页加载后未就绪：%w", err)
	}
	if round == 1 {
		// 只在本地夹具的隔离环境里统计 WaitIdle 实际跨进程读取了几次。
		_, err := p.Eval(ctx, "", `
			let last = globalThis.__cvLastMutation;
			globalThis.cvProbeReads = 0;
			Object.defineProperty(globalThis, "__cvLastMutation", {
				get() { globalThis.cvProbeReads++; return last },
				set(value) { last = value }
			});
			return true;`, nil)
		if err != nil {
			return err
		}
		start := time.Now()
		if err := p.WaitIdle(ctx, 450*time.Millisecond); err != nil {
			return err
		}
		reads, err := p.Eval(ctx, "", "return globalThis.cvProbeReads", nil)
		if err != nil {
			return err
		}
		fmt.Printf("quiet_ms=450 elapsed_ms=%d dom_reads=%s\n", time.Since(start).Milliseconds(), reads)
	}
	start := beats.Load()
	time.Sleep(3 * time.Second)
	fmt.Printf("round=%d pid=%d live_beats_3s=%d ps(cpu%% rss_KiB)=%s\n", round, pid, beats.Load()-start, probePS(pid))
	release()
	select {
	case <-closed:
	case <-ctx.Done():
		return fmt.Errorf("第 %d 次释放未收到 OnClosed：%w", round, ctx.Err())
	}
	// 允许已经发出的本机请求到达，再计量旧文档的工作量。
	time.Sleep(500 * time.Millisecond)
	start = beats.Load()
	time.Sleep(2 * time.Second)
	delta := beats.Load() - start
	fmt.Printf("round=%d closed=true windows=%d post_close_beats_2s=%d ps(cpu%% rss_KiB)=%s\n", round, len(mygo.Windows()), delta, probePS(pid))
	if len(mygo.Windows()) != 0 || delta != 0 {
		return fmt.Errorf("隐藏页关闭后仍有窗口或网页仍在执行")
	}
	return nil
}

func probePS(pid int) string {
	out, err := exec.Command("ps", "-p", strconv.Itoa(pid), "-o", "%cpu=,rss=").Output()
	if err != nil {
		if exit, ok := err.(*exec.ExitError); ok && exit.ExitCode() == 1 && len(exit.Stderr) == 0 && len(out) == 0 {
			return "exited"
		}
		return "unavailable"
	}
	return strings.TrimSpace(string(out))
}
