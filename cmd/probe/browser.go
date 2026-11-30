package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"html/template"
	"net"
	"net/http"
	"sync/atomic"
	"time"

	"cv/internal/browser"
	"cv/pagescripts"
	"github.com/egoist/mygo"
	"github.com/egoist/mygo/ui"
)

type localProbe struct {
	main, frame string
	close       func()
}

func newLocalProbe() (localProbe, error) {
	first, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		return localProbe{}, err
	}
	second, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		_ = first.Close()
		return localProbe{}, err
	}
	_, framePort, _ := net.SplitHostPort(second.Addr().String())
	p := localProbe{main: "http://" + first.Addr().String(), frame: "http://localhost:" + framePort}
	doc := template.Must(template.ParseFS(files, "fixture.html"))
	mux := http.NewServeMux()
	mux.HandleFunc("GET /forms", func(w http.ResponseWriter, _ *http.Request) {
		_ = doc.Execute(w, struct{ Frame string }{p.frame + "/frame"})
	})
	mux.HandleFunc("GET /popup", func(w http.ResponseWriter, _ *http.Request) {
		http.SetCookie(w, &http.Cookie{Name: "popup", Value: "shared", Path: "/", MaxAge: 300, SameSite: http.SameSiteLaxMode})
		_, _ = fmt.Fprint(w, `<!doctype html><meta charset="utf-8"><title>登录弹窗</title>`)
	})
	mux.HandleFunc("GET /session", func(w http.ResponseWriter, r *http.Request) {
		marker := r.URL.Query().Get("seed")
		switch marker {
		case "boss", "jobs", "normal":
			http.SetCookie(w, &http.Cookie{Name: "profile", Value: marker, Path: "/", MaxAge: 300, SameSite: http.SameSiteLaxMode})
		}
		_, _ = fmt.Fprint(w, `<!doctype html><meta charset="utf-8"><title>会话夹具</title><h1>会话夹具</h1>`)
	})
	frame := http.NewServeMux()
	frame.HandleFunc("GET /frame", func(w http.ResponseWriter, r *http.Request) {
		http.ServeFileFS(w, r, files, "frame.html")
	})
	left := &http.Server{Handler: mux, ReadHeaderTimeout: 3 * time.Second}
	right := &http.Server{Handler: frame, ReadHeaderTimeout: 3 * time.Second}
	go func() { _ = left.Serve(first) }()
	go func() { _ = right.Serve(second) }()
	p.close = func() { _ = left.Close(); _ = right.Close() }
	return p, nil
}

func (p localProbe) check(ctx context.Context, mode string, s browser.Sessions) error {
	profiles := []struct {
		marker  string
		session *mygo.Session
	}{{"boss", s.Boss}, {"jobs", s.Jobs}, {"normal", s.Normal}}
	if mode == "seed" || mode == "restart" {
		for _, profile := range profiles {
			if err := p.cookie(ctx, mode, profile.marker, profile.session); err != nil {
				return err
			}
		}
		return nil
	}
	return errors.Join(
		runCheck(ctx, "", func(ctx context.Context) error { return p.forms(ctx, s.Jobs) }),
		runCheck(ctx, "MYGO-07", func(ctx context.Context) error { return p.popup(ctx, s.Jobs) }),
		runCheck(ctx, "MYGO-09", func(ctx context.Context) error { return p.composite(ctx, s) }),
		runCheck(ctx, "隐藏页面", checkHidden),
	)
}

func runCheck(ctx context.Context, id string, check func(context.Context) error) error {
	ctx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()
	err := check(ctx)
	if id == "" {
		return err
	}
	return report(id, err)
}

func report(id string, err error) error {
	if err != nil {
		fmt.Printf("%s FAIL %s\n", id, err)
		return fmt.Errorf("%s: %w", id, err)
	}
	return nil
}

func fixtureWindow(session *mygo.Session) *mygo.Window {
	return mygo.NewWindow(mygo.WindowOptions{
		Hidden: true,
		Page:   mygo.PageOptions{Session: session, Untrusted: true, BackgroundThrottling: mygo.ThrottlingOff},
	})
}

func (p localProbe) cookie(ctx context.Context, mode, marker string, session *mygo.Session) error {
	win := fixtureWindow(session)
	defer win.Destroy()
	address := p.main + "/session"
	if mode == "seed" {
		address += "?seed=" + marker
	}
	if err := browser.Load(ctx, win.Page(), address); err != nil {
		return err
	}
	got, err := win.Page().EvalContext(ctx, `document.cookie`)
	if err != nil || got != "profile="+marker {
		return fmt.Errorf("%s %s Cookie 得到 %v，错误 %v", mode, marker, got, err)
	}
	fmt.Printf("MYGO-01/02 %s %s Cookie=%s\n", mode, marker, got)
	return nil
}

func (p localProbe) popup(ctx context.Context, session *mygo.Session) error {
	win := fixtureWindow(session)
	defer win.Destroy()
	if err := browser.Load(ctx, win.Page(), p.main+"/session"); err != nil {
		return err
	}
	before, err := win.Page().EvalContext(ctx, `document.cookie.includes("popup=shared")`)
	if err != nil || before != false {
		return fmt.Errorf("弹窗打开前 Cookie=%v，错误 %v", before, err)
	}
	var opened atomic.Bool
	children := make(chan *mygo.Window, 1)
	defer mygo.App.OnWindowCreated(func(child *mygo.Window) {
		child.Page().OnWillNavigate(func(e *mygo.NavigateEvent) {
			if e.URL != p.main+"/popup" {
				e.PreventDefault()
			}
		})
		children <- child
	})()
	win.Page().SetWindowOpenHandler(func(req mygo.WindowOpenRequest) *mygo.WindowOptions {
		if req.URL != p.main+"/popup" {
			return nil
		}
		opened.Store(true)
		return &mygo.WindowOptions{Hidden: true, Page: mygo.PageOptions{Untrusted: true}}
	})
	if _, err := win.Page().EvalContext(ctx, `window.open("/popup"); return null;`); err != nil {
		return err
	}
	var child *mygo.Window
	select {
	case child = <-children:
		defer child.Destroy()
	case <-ctx.Done():
		return fmt.Errorf("未创建登录弹窗（允许打开 %t）: %w", opened.Load(), ctx.Err())
	}
	if err := waitFor(ctx, func() bool {
		got, _ := win.Page().EvalContext(ctx, `document.cookie.includes("popup=shared")`)
		return got == true
	}); err != nil {
		return fmt.Errorf("弹窗 %s 的 Cookie 未同步: %w", child.Page().URL(), err)
	}
	related, err := child.Page().EvalContext(ctx, `window.opener !== null`)
	if err != nil || related != true {
		return fmt.Errorf("弹窗的 opener=%v，错误 %v", related, err)
	}
	fmt.Println("MYGO-07 native popup=true opener=true main cookie=popup=shared")
	return nil
}

func (p localProbe) forms(ctx context.Context, session *mygo.Session) error {
	win := fixtureWindow(session)
	defer win.Destroy()
	world, err := browser.AttachWorld(win, p.frame)
	if err != nil {
		return fmt.Errorf("MYGO-03/04/05/08: %w", err)
	}
	if err := browser.Load(ctx, win.Page(), p.main+"/forms"); err != nil {
		return err
	}
	return errors.Join(
		report("MYGO-03", checkWorld(ctx, win, world)),
		report("MYGO-04", checkPDF(ctx, win, world)),
		report("MYGO-05", checkSelect(ctx, win, world)),
		report("MYGO-08", checkFrame(ctx, win, world)),
	)
}

func checkWorld(ctx context.Context, win *mygo.Window, world *browser.World) error {
	result, err := world.Eval(ctx, false, `
		globalThis.cvProbeValue = data;
		return {marker: globalThis.cvProbeValue, sharedDOM: document.title};
	`, 17)
	if err != nil || string(result) != `{"marker":17,"sharedDOM":"MyGo 表单夹具"}` {
		return fmt.Errorf("隔离脚本得到 %s，错误 %v", result, err)
	}
	value, err := win.Page().EvalContext(ctx, `typeof globalThis.cvProbeValue`)
	if err != nil || value != "undefined" {
		return fmt.Errorf("页面看到变量 %v，错误 %v", value, err)
	}
	fmt.Printf("MYGO-03 isolated=%s pageWorld=%v\n", result, value)
	return nil
}

func checkPDF(ctx context.Context, win *mygo.Window, world *browser.World) error {
	pdf, err := files.ReadFile("sample.pdf")
	if err != nil {
		return err
	}
	input, err := pagescripts.NewPDFInput("#pdf", "sample.pdf", pdf)
	if err != nil {
		return err
	}
	if _, err := world.Eval(ctx, false, pagescripts.UploadPDF, input); err != nil {
		return err
	}
	var received string
	if err := waitFor(ctx, func() bool {
		value, _ := win.Page().EvalContext(ctx, `document.querySelector("#uploaded").textContent`)
		received, _ = value.(string)
		return received != ""
	}); err != nil {
		return err
	}
	var result struct {
		Name  string
		Size  int
		Magic string
	}
	if err := json.Unmarshal([]byte(received), &result); err != nil {
		return err
	}
	if result.Name != "sample.pdf" || result.Size != len(pdf) || result.Magic != "%PDF-" {
		return fmt.Errorf("页面收到 %s", received)
	}
	fmt.Printf("MYGO-04 change=%s\n", received)
	return nil
}

func checkSelect(ctx context.Context, win *mygo.Window, world *browser.World) error {
	search := pagescripts.NewSearchInput("#search", "#options [role=option]", "杭", "杭州", 3*time.Second)
	result, err := world.Eval(ctx, false, pagescripts.SelectOption, search)
	if err != nil || string(result) != `{"label":"杭州"}` {
		return fmt.Errorf("搜索结果 %s，错误 %v", result, err)
	}
	selected, err := win.Page().EvalContext(ctx, `document.querySelector("#selected").textContent`)
	if err != nil || selected != "杭州" {
		return fmt.Errorf("页面选择 %v，错误 %v", selected, err)
	}
	fmt.Printf("MYGO-05 async option=%s selected=%v\n", result, selected)
	return nil
}

func checkFrame(ctx context.Context, win *mygo.Window, world *browser.World) error {
	value, err := win.Page().EvalContext(ctx, `document.querySelector("iframe").contentDocument === null`)
	if err != nil || value != true {
		return fmt.Errorf("父页面应看不到跨源 DOM，得到 %v，错误 %v", value, err)
	}
	read, err := world.Eval(ctx, true, `return document.querySelector("#name").value;`, nil)
	if err != nil || string(read) != `"姓名"` {
		return fmt.Errorf("跨源读取 %s，错误 %v", read, err)
	}
	written, err := world.Eval(ctx, true, `
		const input = document.querySelector("#name");
		input.value = data;
		input.dispatchEvent(new Event("input", {bubbles: true}));
		return document.querySelector("#readback").value;
	`, "测试姓名")
	if err != nil || string(written) != `"测试姓名"` {
		return fmt.Errorf("跨源回读 %s，错误 %v", written, err)
	}
	fmt.Printf("MYGO-08 parentBlocked=%v read=%s readback=%s\n", value, read, written)
	return nil
}

func (p localProbe) composite(ctx context.Context, s browser.Sessions) error {
	var views []*mygo.WebView
	win := mygo.NewWindow(mygo.WindowOptions{
		Title: "MyGo 多视图验证", Width: 840, Height: 480, Hidden: true,
		Content: ui.View(func(c *ui.Context) {
			ui.Column(c).Fill().Gap(8).Children(func() {
				ui.Text(c, "站点列表、站点页面、填表面板")
				ui.Row(c).Grow(1).Gap(8).Children(func() {
					for _, view := range views {
						ui.WebView(c, view).Grow(1)
					}
				})
			})
		}),
	})
	defer win.Destroy()
	var createErr error
	mygo.RunOnMain(func() {
		for _, session := range []*mygo.Session{s.Boss, s.Jobs, s.Normal} {
			view, err := win.NewWebView(mygo.WebViewOptions{
				Page: mygo.PageOptions{Session: session, Untrusted: true},
			})
			if err != nil {
				createErr = err
				return
			}
			views = append(views, view)
		}
		win.ShowInactive()
		win.Invalidate()
	})
	if createErr != nil {
		return createErr
	}
	for i, marker := range []string{"boss", "jobs", "normal"} {
		view := views[i]
		address := p.main + "/session"
		if err := browser.Load(ctx, view.Page(), address+"?seed="+marker); err != nil {
			return err
		}
	}
	for i, marker := range []string{"boss", "jobs", "normal"} {
		view := views[i]
		value, err := view.Page().EvalContext(ctx, `document.cookie.split("; ").filter(cookie => cookie.startsWith("profile=")).join("; ")`)
		if err != nil || value != "profile="+marker || view.Window() != win {
			return fmt.Errorf("视图 %s Cookie=%v，错误 %v", marker, value, err)
		}
	}
	win.Close()
	if err := waitFor(ctx, func() bool {
		return win.IsDestroyed() && views[0].IsDestroyed() && views[1].IsDestroyed() && views[2].IsDestroyed()
	}); err != nil {
		return fmt.Errorf("关窗未释放全部视图: %w", err)
	}
	fmt.Println("MYGO-09 native windows=1 views=3 session cookies=distinct closed views=3")
	return nil
}

func checkHidden(ctx context.Context) error {
	hidden, err := browser.NewHiddenPages("cv-probe-assets", files)
	if err != nil {
		return err
	}
	var win *mygo.Window
	err = hidden.WithPage(ctx, "hidden.html", func(w *mygo.Window) error {
		win = w
		if win.IsVisible() {
			return errors.New("后台页面可见")
		}
		waitCtx, cancel := context.WithTimeout(ctx, 100*time.Millisecond)
		defer cancel()
		if _, err := hidden.Eval(waitCtx, "hidden.html", `1`); !errors.Is(err, context.DeadlineExceeded) {
			return fmt.Errorf("第二个后台任务没有排队: %v", err)
		}
		return nil
	})
	if err != nil || !win.IsDestroyed() {
		return fmt.Errorf("后台窗口未正常销毁: %v", err)
	}
	value, err := hidden.Eval(ctx, "hidden.html", `({result: document.querySelector("#result").value})`)
	if err != nil || string(value) != `{"result":"内置页面"}` {
		return fmt.Errorf("后台页面返回 %s，错误 %v", value, err)
	}
	fmt.Printf("隐藏页面 visible=false queue=1 destroyed=true JSON=%s\n", value)
	return nil
}

func waitFor(ctx context.Context, ready func() bool) error {
	ticker := time.NewTicker(40 * time.Millisecond)
	defer ticker.Stop()
	for ctx.Err() == nil {
		if ready() {
			return nil
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-ticker.C:
		}
	}
	return ctx.Err()
}
