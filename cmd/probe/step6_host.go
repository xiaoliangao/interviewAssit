package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"html/template"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing/fstest"
	"time"

	"cv/internal/browser"
	"cv/internal/browser/host"
	"cv/internal/clipboard"
	"cv/internal/secrets"
	"cv/internal/store"
	"github.com/egoist/mygo"
	"github.com/egoist/mygo/transfer"
)

type hostYield struct {
	platform string
	duration time.Duration
}

type hostYielder chan hostYield

func (y hostYielder) Yield(platform string, duration time.Duration) {
	select {
	case y <- hostYield{platform, duration}:
	default:
	}
}

func hostProbe(ctx context.Context) error {
	dir, err := os.MkdirTemp("", "cv-step6-host-db-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(dir)
	db, err := store.Open(ctx, dir)
	if err != nil {
		return err
	}
	defer db.Close()
	sealer, err := secrets.NewSealer(make([]byte, 32))
	if err != nil {
		return err
	}
	registry := db.Registry(sealer)
	network, err := newLocalProbe()
	if err != nil {
		return err
	}
	defer network.close()
	fixture := hostFixture(network.frame + "/frame")
	defer fixture.Close()

	yielded := make(hostYielder, 8)
	deps := host.Deps{Sessions: browser.ProbeSessions("host"), Yielder: yielded, DB: db, Registry: registry, TestMode: true}
	h := host.New(deps)
	mygo.BindAs("Browser", h.Bindings())
	mygo.SetFrontend(fstest.MapFS{"index.html": {Data: []byte(`<!doctype html><meta charset="utf-8"><title>浏览器夹具界面</title>
		<style>body{font:18px system-ui;margin:0;background:transparent}
		#drag{position:absolute;left:840px;top:75px;width:180px;height:45px;display:grid;place-items:center;border:1px dashed;border-radius:10px;box-sizing:border-box}</style>
		<span id="drag">拖动夹具简历 PDF</span>`)}})
	if err := h.Show(); err != nil {
		return err
	}
	var win *mygo.Window
	for _, w := range mygo.Windows() {
		if w.Title() == "浏览器" {
			win = w
		}
	}
	if win == nil {
		return errors.New("没有创建浏览器窗")
	}
	defer win.Destroy()
	if err := h.SetSlot(host.Rect{X: 48, Y: 75, Width: 770, Height: 500}); err != nil {
		return err
	}
	manual := os.Getenv("CV_STEP6_HOST_INPUT") == "1"
	var pages []browser.Page
	var checks = []struct {
		id, evidence string
		run          func(context.Context) error
	}{
		{"BRW-01", "三个站点视图各自读到 Cookie，仅清除了 jobs", func(ctx context.Context) (err error) {
			pages, err = hostCookies(ctx, h, network.main)
			return err
		}},
		{"BRW-02", "本机版本读取成功并通过持久会话检查", func(context.Context) error {
			version, err := browser.OSVersion()
			if err != nil {
				return err
			}
			return browser.CheckOS(version)
		}},
		{"BRW-03 / MYGO-03、08", "站点视图隔离、跨源子框架读写、旧编号作废及异步 DOM 安静检测通过", func(ctx context.Context) error {
			return hostWorld(ctx, h, fixture.URL)
		}},
		{"BRW-06 / MYGO-07", "脚本点击未触发让出，脚本弹窗被拦截；真实交互见手动项", func(ctx context.Context) error {
			return hostScriptInput(ctx, h, yielded)
		}},
		{"BRW-09 / 11", "登记库显示值已打码，PDF 列表与隔离环境上传读回通过", func(ctx context.Context) error {
			return hostCopyMode(ctx, h, db, registry)
		}},
		{"BRW-10", "使用同一计时逻辑缩短时长，原值清除，新内容保留", hostClipboard},
		{"BRW-13", "DuckDuckGo 为默认，必应和百度可换，SQLite 重载后仍选百度", func(context.Context) error {
			if h.SearchEngine() != "duckduckgo" {
				return errors.New("默认搜索引擎不符")
			}
			for _, engine := range []string{"bing", "baidu"} {
				if err := h.SetSearchEngine(engine); err != nil || h.SearchEngine() != engine {
					return errors.New("搜索引擎切换失败")
				}
			}
			if host.New(deps).SearchEngine() != "baidu" {
				return errors.New("搜索引擎没有持久化")
			}
			return nil
		}},
		{"BRW-14 隐藏页", "第二个隐藏页等待且可取消，与内置隐藏页共用名额", func(ctx context.Context) error {
			return hostHidden(ctx, h, network.main+"/session")
		}},
	}
	var all []error
	for _, check := range checks {
		ctx, cancel := context.WithTimeout(ctx, 12*time.Second)
		all = append(all, hostCheck(ctx, check.id, check.evidence, check.run))
		cancel()
	}
	if manual {
		manualCtx, cancel := context.WithTimeout(ctx, 70*time.Second)
		all = append(all, hostCheck(manualCtx, "BRW-06 / 09 / MYGO-07 实际输入", "真实输入触发一次让出，同会话弹窗写入 Cookie，PDF 拖入文件框", func(ctx context.Context) error {
			return hostRealInput(ctx, h, fixture.URL, yielded)
		}))
		cancel()
	}

	all = append(all, hostCheck(ctx, "BRW-14 关窗", "三个站点视图 IsDestroyed，旧 Page 返回 ErrPageClosed", func(ctx context.Context) error {
		win.Close()
		if !win.IsDestroyed() || h.ActivePage() != nil || len(pages) != 3 {
			return errors.New("关窗后未清空浏览器宿主")
		}
		for _, page := range pages {
			if _, err := page.Eval(ctx, "", "return null;", nil); !errors.Is(err, browser.ErrPageClosed) {
				return errors.New("站点视图仍可执行脚本")
			}
		}
		return nil
	}))
	return errors.Join(all...)
}

func hostCheck(ctx context.Context, id, evidence string, run func(context.Context) error) error {
	if err := run(ctx); err != nil {
		fmt.Printf("%s 不过：%v\n", id, err)
		return fmt.Errorf("%s：%w", id, err)
	}
	fmt.Printf("%s 过：%s\n", id, evidence)
	return nil
}

func hostCookies(ctx context.Context, h *host.Host, address string) ([]browser.Page, error) {
	kinds := []browser.SessionKind{browser.SessionBoss, browser.SessionJobs, browser.SessionNormal}
	pages := make([]browser.Page, 0, len(kinds))
	for _, kind := range kinds {
		if err := h.OpenURL(kind, address+"/session?seed="+string(kind)); err != nil {
			return pages, err
		}
		page := h.ActivePage()
		if page == nil || page.Session() != kind {
			return pages, errors.New("活动会话不符")
		}
		if err := page.WaitIdle(ctx, 50*time.Millisecond); err != nil {
			return pages, err
		}
		pages = append(pages, page)
	}
	for i, page := range pages {
		if err := hostCookie(ctx, page, "profile="+string(kinds[i])); err != nil {
			return pages, err
		}
	}
	if err := h.ClearSession(browser.SessionJobs); err != nil {
		return pages, err
	}
	for i, page := range pages {
		if err := page.Navigate(ctx, address+"/session"); err != nil {
			return pages, err
		}
		want := "profile=" + string(kinds[i])
		if kinds[i] == browser.SessionJobs {
			want = ""
		}
		if err := hostCookie(ctx, page, want); err != nil {
			return pages, err
		}
	}
	if err := h.Open("jobs:local"); err != nil || h.ActivePage() != pages[1] {
		return pages, errors.New("切换站点重新创建了原视图")
	}
	return pages, nil
}

func hostCookie(ctx context.Context, page browser.Page, want string) error {
	raw, err := page.Eval(ctx, "", `return document.cookie.split("; ").filter(value => value.startsWith("profile=")).join("; ");`, nil)
	var got string
	if err != nil || json.Unmarshal(raw, &got) != nil || got != want {
		return fmt.Errorf("会话 %s 的 Cookie 隔离或清除不符", page.Session())
	}
	return nil
}

var hostHTML = template.Must(template.New("host").Parse(`<!doctype html>
<meta charset="utf-8"><title>第 6 步浏览器宿主夹具</title>
<style>body{font:18px system-ui;margin:28px} input {display:block;margin-top:30px;padding:18px;border:1px dashed}</style>
<button id="inspect" onclick="document.querySelector('#isolation').value = typeof window.cvProbePrivate; setTimeout(() => { document.querySelector('#late').value = '渲染完成' }, 110)">核对隔离和异步渲染</button>
<output id="isolation"></output><output id="late"></output>
<button id="activity" type="button">真实操作测试</button>
<a id="popup" target="_blank" href="/popup" rel="opener">打开登录弹窗</a>
<input aria-label="简历 PDF" type="file" accept="application/pdf">
<output id="upload"></output>
<iframe title="跨源子页面" src="{{.}}"></iframe>
<script>
document.getElementById('activity').addEventListener('click', e => {
    document.body.dataset.trusted = String(e.isTrusted);
});
document.querySelector('input').addEventListener('change', async e => {
    const file = e.target.files[0];
    const prefix = await file.slice(0,5).text();
    document.getElementById('upload').value = prefix + ':' + file.size;
    document.getElementById('upload').dataset.trusted = String(e.isTrusted);
});
</script>`))

func hostFixture(frame string) *httptest.Server {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /", func(w http.ResponseWriter, r *http.Request) {
		_ = hostHTML.Execute(w, frame)
	})
	mux.HandleFunc("GET /popup", func(w http.ResponseWriter, r *http.Request) {
		http.SetCookie(w, &http.Cookie{Name: "cvfixture-popup", Value: "shared", Path: "/"})
		_, _ = fmt.Fprint(w, `<!doctype html><meta charset="utf-8"><title>宿主登录夹具</title><button onclick="window.close()">关闭登录夹具</button>`)
	})
	return httptest.NewServer(mux)
}

func hostWorld(ctx context.Context, h *host.Host, address string) error {
	if browser.ValidateURL(address, false) == nil || browser.ValidateURL("http://example.com", true) == nil ||
		browser.ValidateURL("https://example.com", false) != nil {
		return errors.New("HTTPS 或测试模式网址策略不符")
	}
	if err := h.OpenURL(browser.SessionJobs, address); err != nil {
		return err
	}
	page := h.ActivePage()
	if err := page.WaitIdle(ctx, 50*time.Millisecond); err != nil {
		return err
	}
	if _, err := page.Eval(ctx, "", `
		globalThis.cvProbePrivate = input;
		document.getElementById("inspect").click();
		return null;
	`, 17); err != nil {
		return err
	}
	idleStart := time.Now()
	if err := page.WaitIdle(ctx, 170*time.Millisecond); err != nil {
		return err
	}
	if time.Since(idleStart) < 250*time.Millisecond {
		return errors.New("异步 DOM 变化后还未连续安静")
	}
	raw, err := page.Eval(ctx, "", `return [cvProbePrivate, document.querySelector("#isolation").value, document.querySelector("#late").value, document.querySelector("iframe").contentDocument === null];`, nil)
	if err != nil || string(raw) != `[17,"undefined","渲染完成",true]` {
		return errors.New("隔离环境或异步渲染回读不符")
	}
	frames, err := page.Frames(ctx)
	if err != nil || len(frames) != 2 || frames[0].Ref != "" || frames[1].Ref == "" || !strings.HasPrefix(frames[1].Origin, "http://localhost:") {
		return fmt.Errorf("跨源子框架登记不符（%d 个）：%v", len(frames), err)
	}
	raw, err = page.Eval(ctx, frames[1].Ref, `
		const field = document.querySelector("input");
		field.value = input;
		return field.value;
	`, "姓名")
	if err != nil || string(raw) != `"姓名"` {
		return errors.New("跨源子框架回读不符")
	}
	if err := page.Navigate(ctx, address+"/?reopened=1"); err != nil {
		return err
	}
	if _, err := page.Eval(ctx, frames[1].Ref, "return 1;", nil); err == nil {
		return errors.New("导航后旧框架编号仍可执行")
	}
	return nil
}

func hostScriptInput(ctx context.Context, h *host.Host, yielded hostYielder) error {
	page := h.ActivePage()
	if page == nil {
		return errors.New("活动站点视图不可用")
	}
	raw, err := page.Eval(ctx, "", `
		document.querySelector("#activity").click();
		dispatchEvent(new PointerEvent("pointerdown"));
		dispatchEvent(new KeyboardEvent("keydown"));
		dispatchEvent(new WheelEvent("wheel"));
		document.querySelector("#popup").click();
		window.open("/popup");
		setTimeout(() => document.querySelector("#popup").click(), 50);
		return document.body.dataset.trusted;
	`, nil)
	if err != nil || string(raw) != `"false"` {
		return errors.New("夹具脚本点击检查失败")
	}
	select {
	case <-yielded:
		return errors.New("脚本事件触发了让出")
	case <-time.After(400 * time.Millisecond):
	case <-ctx.Done():
		return ctx.Err()
	}
	for _, window := range mygo.Windows() {
		if window.Parent() != nil {
			return errors.New("脚本打开了弹窗")
		}
	}
	return nil
}

func hostCopyMode(ctx context.Context, h *host.Host, db *store.DB, registry *store.Registry) error {
	for key, value := range map[string]string{"profile.name": "姓名", "profile.phone": "138 0000 0000", "profile.email": "name@example.com", "edu[0].school": "测试大学"} {
		if err := registry.Put(ctx, key, value, "fixture"); err != nil {
			return err
		}
	}
	fields, err := h.CopyFields(ctx)
	if err != nil {
		return err
	}
	want := map[string]string{"profile.name": "•••", "profile.phone": "138 **** 0000", "profile.email": "****@example.com", "edu[0].school": "测试大学"}
	if len(fields) != len(want) {
		return errors.New("可复制字段数不符")
	}
	for _, field := range fields {
		if field.Label == "" || field.Group == "" || field.Display != want[field.Key] {
			return errors.New("字段标签、分组或打码结果不符")
		}
	}
	pdf, err := files.ReadFile("sample.pdf")
	if err != nil {
		return err
	}
	if err := os.WriteFile(filepath.Join(db.Layout.Attachments, "sample.pdf"), pdf, 0600); err != nil {
		return err
	}
	if err := db.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		_, err := tx.ExecContext(ctx, `INSERT INTO attachments (id, kind, title, path, sha256, size, created_at)
			VALUES (1, 'resume', '夹具简历', 'sample.pdf', '', ?, 1)`, len(pdf))
		return nil, err
	}); err != nil {
		return err
	}
	got, err := h.CopyFiles(ctx)
	if err != nil || len(got) != 1 || got[0].ID != 1 || got[0].Size != int64(len(pdf)) {
		return errors.New("简历附件列表不符")
	}
	if err := h.SetFileDragSlots(ctx, []host.FileDragSlot{{ID: 1, Rect: host.Rect{X: 840, Y: 75, Width: 180, Height: 45}}}); err != nil {
		return err
	}
	if err := h.UploadToActive(ctx, 1); err != nil {
		return err
	}
	return readHostUpload(ctx, h.ActivePage(), len(pdf), false)
}

func readHostUpload(ctx context.Context, page browser.Page, size int, trusted bool) error {
	want := fmt.Sprintf(`"%%PDF-:%d:%t"`, size, trusted)
	var readErr error
	err := waitFor(ctx, func() bool {
		var raw json.RawMessage
		raw, readErr = page.Eval(ctx, "", `
			const out = document.querySelector("#upload");
			return out.value + ":" + out.dataset.trusted;
		`, nil)
		return readErr != nil || string(raw) == want
	})
	if err != nil || readErr != nil {
		return errors.New("PDF 上传事件读回不符")
	}
	return nil
}

func hostClipboard(ctx context.Context) error {
	saved, err := mygo.Clipboard.Read()
	if err != nil {
		return fmt.Errorf("读取并保留原剪贴板失败：%w", err)
	}
	const secret, replacement = "138 0000 0000", "第 6 步剪贴板夹具"
	defer func() {
		mygo.RunOnMain(func() {
			current := mygo.Clipboard.ReadText()
			if len(mygo.Clipboard.Formats()) == 0 || current == secret || current == replacement {
				_ = mygo.Clipboard.Write(saved)
			}
		})
	}()
	const ttl = 300 * time.Millisecond
	copier := clipboard.NewSystem(ttl)
	if err := copier.CopySecret(secret); err != nil {
		return err
	}
	if mygo.Clipboard.ReadText() != secret {
		return errors.New("保密复制后读回失败")
	}
	if err := waitFor(ctx, func() bool { return len(mygo.Clipboard.Formats()) == 0 }); err != nil {
		return errors.New("原值到期后仍未清除")
	}
	if err := copier.CopySecret(secret); err != nil {
		return err
	}
	if err := mygo.Clipboard.Write(transfer.TextData(replacement)); err != nil {
		return err
	}
	select {
	case <-time.After(ttl + 150*time.Millisecond):
	case <-ctx.Done():
		return ctx.Err()
	}
	if mygo.Clipboard.ReadText() != replacement {
		return errors.New("后复制的内容未保留")
	}
	return nil
}

func hostHidden(ctx context.Context, h *host.Host, address string) error {
	front := h.ActivePage()
	first, release, err := h.OpenHidden(ctx, browser.SessionJobs, address)
	if err != nil {
		return err
	}
	defer release()
	blocked, cancel := context.WithTimeout(ctx, 120*time.Millisecond)
	defer cancel()
	if _, release, err := h.OpenHidden(blocked, browser.SessionBoss, address); !errors.Is(err, context.DeadlineExceeded) {
		if release != nil {
			release()
		}
		return errors.New("第二个隐藏页没有等待和取消")
	}
	hidden, err := browser.NewHiddenPages("cv-step6-host-asset", files)
	if err != nil {
		return err
	}
	blocked, cancelAsset := context.WithTimeout(ctx, 120*time.Millisecond)
	defer cancelAsset()
	err = hidden.WithPage(blocked, "hidden.html", func(*mygo.Window) error { return errors.New("内置后台页提前打开") })
	if !errors.Is(err, context.DeadlineExceeded) {
		return errors.New("隐藏网页与内置后台页未共用名额")
	}
	release()
	if _, err := first.Frames(ctx); !errors.Is(err, browser.ErrPageClosed) {
		return errors.New("隐藏页释放后仍然可用")
	}
	_, releaseNext, err := h.OpenHidden(ctx, browser.SessionBoss, address)
	if err != nil {
		return err
	}
	releaseNext()
	if h.ActivePage() != front {
		return errors.New("后台工作改变了可见页面")
	}
	return nil
}

func hostRealInput(ctx context.Context, h *host.Host, address string, yielded hostYielder) error {
	page := h.ActivePage()
	if page == nil {
		return errors.New("活动站点视图不可用")
	}
	if err := page.Navigate(ctx, address); err != nil {
		return err
	}
	fmt.Println("请点击浏览器夹具的「真实操作测试」。")
	select {
	case got := <-yielded:
		if got.platform != "local" || got.duration != browser.YieldFor {
			return errors.New("前台让出的平台或时长不符")
		}
	case <-ctx.Done():
		return ctx.Err()
	}
	if err := waitFor(ctx, func() bool {
		raw, err := page.Eval(ctx, "", `return document.body.dataset.trusted;`, nil)
		return err == nil && string(raw) == `"true"`
	}); err != nil {
		return errors.New("页面未收到真实点击")
	}
	select {
	case <-yielded:
		return errors.New("一次点击触发了多次让出")
	case <-time.After(250 * time.Millisecond):
	case <-ctx.Done():
		return ctx.Err()
	}
	fmt.Println("请打开「打开登录弹窗」，然后关闭登录夹具。")
	if err := waitFor(ctx, func() bool {
		raw, err := page.Eval(ctx, "", `return document.cookie.includes("cvfixture-popup=shared");`, nil)
		return err == nil && string(raw) == "true"
	}); err != nil {
		return errors.New("登录弹窗没有共享会话")
	}
	fmt.Println("请从窗口右侧的附件手柄（窗口内 x=840–1020，y=75–120）拖到站点 PDF 上传框。")
	pdf, err := files.ReadFile("sample.pdf")
	if err != nil {
		return err
	}
	return readHostUpload(ctx, page, len(pdf), true)
}
