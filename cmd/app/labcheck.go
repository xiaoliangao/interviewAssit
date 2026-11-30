package main

// --lab-check <目录>：打开主窗口，依次点四套模板和「超长 · 定稿版」，把结果和截图存进目录。
// 只给验收用，正式页面做出来后删掉。

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/egoist/mygo"
)

var labCheckDir string

// 点一下，等排版结束（状态清空、没有半透明的旧页），返回右栏结果。
const labStep = `
const sel = %q;
if (sel) document.querySelector(sel).click();
await new Promise(r => setTimeout(r, 400));
const t0 = Date.now();
while (Date.now() - t0 < 60000) {
  const busy = document.querySelector("#status").textContent === "排版中…" || document.querySelector(".pdf .page.stale");
  if (!busy && document.querySelector(".pdf .page")) break;
  await new Promise(r => setTimeout(r, 100));
}
await new Promise(r => setTimeout(r, 300));
const facts = [...document.querySelectorAll("#result dt")].map(dt => dt.textContent + "：" + dt.nextElementSibling.textContent);
return {
  status: document.querySelector("#status").textContent,
  facts,
  issues: [...document.querySelectorAll("#issues li")].map(li => li.textContent),
  pages: document.querySelectorAll(".pdf .page").length,
  marks: document.querySelectorAll(".pdf .mark").length,
};
`

func runLabCheck(win *mygo.Window) {
	defer mygo.App.Quit()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Minute)
	defer cancel()
	shoot := func(name string) {
		png, err := win.CapturePage()
		if err == nil {
			err = os.WriteFile(filepath.Join(labCheckDir, name+".png"), png, 0o644)
		}
		if err != nil {
			logf("lab-check %s 截图：%v", name, err)
		}
	}
	visit := func(hash string) {
		_, _ = win.Page().EvalContext(ctx, `location.hash = `+strconv.Quote(hash)+`; await new Promise(r => setTimeout(r, 600)); return true`)
	}
	key := func(script string) {
		_, _ = win.Page().EvalContext(ctx, script+`; await new Promise(r => setTimeout(r, 300)); return true`)
	}
	// 先等 App 的页面真正加载完：刚启动时页面还在加载，这时读写本机存储会落空（记不下你的设置，也清不掉）
	ready := func() bool {
		ok, _ := mygo.EvalAs[bool](win.Page(), `return document.readyState === "complete" && !!document.querySelector('[aria-label="打开助手"]')`)
		return ok
	}
	for i := 0; i < 100 && !ready(); i++ {
		time.Sleep(100 * time.Millisecond)
	}
	// 自检和 App 共用本机存储：先记下你拖好的栏宽、侧栏钉没钉，测完放回去；测的时候从默认开始
	saved, err := mygo.EvalAs[string](win.Page(), `return JSON.stringify({ panes: localStorage.getItem("cv.panes"), sidebar: localStorage.getItem("cv.sidebar") })`)
	if err != nil || saved == "" {
		logf("lab-check 读不到本机存储里的栏宽和侧栏设置：%v", err)
		saved = `{"panes":null,"sidebar":null}`
	}
	defer func() {
		_, _ = win.Page().Eval(`const v = ` + saved + `; for (const [k, x] of [["cv.panes", v.panes], ["cv.sidebar", v.sidebar]]) { if (x) localStorage.setItem(k, x); else localStorage.removeItem(k) } return true`)
		// 等存储落盘再退出，不然下次打开还是自检改过的样子
		time.Sleep(time.Second)
	}()
	// 清掉后重载。WebKit 的本机存储是异步落盘的：删完马上重载，新页面读到的还是旧值，所以隔 300ms 再重载；
	// 等到确实是新页面（旧页面上的记号没了）、存储也确实空了再往下，不然侧栏会沿用旧状态
	key(`window.__cvStale = true; localStorage.removeItem("cv.panes"); localStorage.removeItem("cv.sidebar"); setTimeout(() => location.reload(), 300)`)
	fresh := false
	for i := 0; i < 50 && !fresh; i++ {
		time.Sleep(100 * time.Millisecond)
		fresh, _ = mygo.EvalAs[bool](win.Page(), `return !window.__cvStale && document.readyState === "complete" && !!document.querySelector('[aria-label="打开助手"]') && localStorage.getItem("cv.sidebar") === null`)
	}
	if !fresh {
		logf("lab-check 清不掉上次留下的栏宽和侧栏设置，下面侧栏一项可能不准")
	}

	// 外壳：宽、中、窄三种宽度
	win.SetContentSize(1280, 800)
	time.Sleep(300 * time.Millisecond)
	visit("#/inbox")
	shoot("0-inbox-1280")
	visit("#/settings/models")
	shoot("0-settings-models-1280")
	win.SetContentSize(960, 800)
	time.Sleep(300 * time.Millisecond)
	visit("#/inbox")
	shoot("0-inbox-960")
	win.SetContentSize(680, 800)
	time.Sleep(300 * time.Millisecond)
	visit("#/settings")
	shoot("0-settings-680")

	// 侧栏钉住：880 宽默认收起；点「显示侧栏」后再点侧栏里的一页，侧栏应当还在
	win.SetContentSize(880, 800)
	time.Sleep(300 * time.Millisecond)
	visit("#/inbox")
	sidebarState := func() string {
		v, _ := mygo.EvalAs[string](win.Page(), `return (document.querySelector('[aria-label="隐藏侧栏"]') && !document.querySelector('[aria-label="显示侧栏"]') ? "钉住" : "收起") + "/" + (localStorage.getItem("cv.sidebar") ?? "auto")`)
		return v
	}
	before := sidebarState()
	key(`document.querySelector('[aria-label="显示侧栏"]').click()`)
	key(`[...document.querySelectorAll("aside a")].find((a) => a.textContent.includes("设置")).click()`)
	pinned := sidebarState()
	shoot("0-sidebar-pinned-880")
	key(`document.querySelector('[aria-label="隐藏侧栏"]').click()`)
	hidden := sidebarState()
	sidebarVerdict := "通过"
	if before != "收起/auto" || pinned != "钉住/shown" || hidden != "收起/hidden" {
		sidebarVerdict = "失败"
	}
	sidebarLine := fmt.Sprintf("%s：880 宽默认 %s → 点显示侧栏、再换一页 %s → 点隐藏侧栏 %s", sidebarVerdict, before, pinned, hidden)
	logf("lab-check 侧栏 %s", sidebarLine)
	win.SetContentSize(1280, 800)
	time.Sleep(300 * time.Millisecond)
	key(`document.querySelector('[aria-label="显示侧栏"]').click()`)

	// 助手：右下角的小墨点一下打开浮窗，浮窗不占栏宽
	visit("#/settings/models")
	shoot("0-launcher")
	key(`document.querySelector('[aria-label="打开助手"]').click()`)
	launcherHidden, _ := mygo.EvalAs[bool](win.Page(), `return document.querySelector('[aria-label="打开助手"]').offsetParent === null && !!document.querySelector('aside[aria-label="助手"]').offsetParent`)
	logf("lab-check 点小墨打开浮窗、小墨藏起：%v", launcherHidden)
	// 输入框随内容长高、清空后缩回（输入法选词时不动高度，见 AssistantPanel 的 resize）
	grow, _ := mygo.EvalAs[string](win.Page(), `const ta = document.querySelector('textarea[placeholder="消息"]');
const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set;
const h = () => Math.round(ta.getBoundingClientRect().height);
const one = h();
set.call(ta, "第一行\n第二行\n第三行\n第四行"); ta.dispatchEvent(new Event("input", { bubbles: true }));
await new Promise((r) => setTimeout(r, 200));
const four = h();
set.call(ta, ""); ta.dispatchEvent(new Event("input", { bubbles: true }));
await new Promise((r) => setTimeout(r, 200));
return "field-sizing=" + CSS.supports("field-sizing", "content") + " 一行 " + one + " → 四行 " + four + " → 清空 " + h()`)
	logf("lab-check 输入框：%s", grow)
	shoot("0-settings-panel-1280")
	// 拖栏：用键盘把列表加宽 64、浮窗加宽 64；滚动后的滚动条
	key(`const h = document.querySelector('[aria-label="调整列表宽度"]'); h.focus(); h.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", shiftKey: true, bubbles: true }))`)
	key(`const h = document.querySelector('[aria-label="调整助手宽度"]'); h.focus(); h.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", shiftKey: true, bubbles: true }))`)
	key(`document.querySelector("main .overflow-y-auto").scrollTop = 200`)
	key(`document.activeElement?.blur()`)
	shoot("0-settings-resized-scrolling")
	widths, _ := mygo.EvalAs[string](win.Page(), `return localStorage.getItem("cv.panes") ?? ""`)
	logf("lab-check 栏宽：%s", widths)
	key(`for (const n of ["调整列表宽度", "调整助手宽度"]) document.querySelector('[aria-label="' + n + '"]').dispatchEvent(new MouseEvent("dblclick", { bubbles: true }))`)
	reset, _ := mygo.EvalAs[string](win.Page(), `return localStorage.getItem("cv.panes") ?? ""`)
	logf("lab-check 双击恢复后：%s", reset)
	key(`document.querySelector('[aria-label="放大"]').click()`)
	shoot("0-panel-expanded")
	key(`document.querySelector('[aria-label="还原"]').click()`)
	key(`document.querySelector('[aria-label="收起"]').click()`)

	// 外观：加 3 个色点（一次性数据目录里存，不碰你的设置），浅色、深色各截一张，再切回跟随系统
	visit("#/settings/appearance")
	for range 3 {
		key(`document.querySelector('[aria-label="加一个色点"]').click()`)
	}
	key(`document.querySelector('[aria-label="浅色"]').click(); await new Promise(r => setTimeout(r, 500))`)
	shoot("0-appearance-light")
	key(`document.querySelector('[aria-label="深色"]').click(); await new Promise(r => setTimeout(r, 500))`)
	shoot("0-appearance-dark")
	visit("#/inbox")
	shoot("0-inbox-theme-dark")
	theme, _ := mygo.EvalAs[string](win.Page(), `return JSON.stringify(await globalThis.mygo.call("Appearance.Get"))`)
	logf("lab-check 外观：%s", theme)
	visit("#/settings/appearance")
	key(`document.querySelector('[aria-label="恢复默认颜色"]').click(); document.querySelector('[aria-label="跟随系统"]').click(); await new Promise(r => setTimeout(r, 500))`)

	visit("#/resume")
	for {
		ready, _ := mygo.EvalAs[bool](win.Page(), `return !!document.querySelector("#templates button")`)
		if ready {
			break
		}
		select {
		case <-ctx.Done():
			logf("lab-check：页面一直没准备好")
			return
		case <-time.After(200 * time.Millisecond):
		}
	}
	steps := []struct{ name, click string }{
		{"1-classic", ""},
		{"2-modern", `#templates button[data-key="modern"]`},
		{"3-twocol", `#templates button[data-key="twocol"]`},
		{"4-timeline", `#templates button[data-key="timeline"]`},
		{"5-classic-long2-final", `#templates button[data-key="classic"]`},
	}
	var report strings.Builder
	for i, step := range steps {
		if i == 4 {
			// 先切到超长样例和定稿版，再点回 classic
			for _, click := range []string{`#sample button[data-value="long2"]`, `#mode button[data-value="final"]`} {
				if _, err := win.Page().EvalContext(ctx, fmt.Sprintf(labStep, click)); err != nil {
					logf("lab-check：%v", err)
					return
				}
			}
		}
		value, err := win.Page().EvalContext(ctx, fmt.Sprintf(labStep, step.click))
		if err != nil {
			logf("lab-check %s：%v", step.name, err)
			return
		}
		raw, _ := json.MarshalIndent(value, "", "  ")
		fmt.Fprintf(&report, "## %s\n%s\n\n", step.name, raw)
		png, err := win.CapturePage()
		if err == nil {
			err = os.WriteFile(filepath.Join(labCheckDir, step.name+".png"), png, 0o644)
		}
		if err != nil {
			logf("lab-check %s 截图：%v", step.name, err)
		}
	}
	// 语音面板只截一张静态图：真的开始要百炼 key 和麦克风。
	shoot("5-resume")
	visit("#/interviews")
	shoot("6-voice")
	// DATA-09 的后半：后端写一条设置，页面要收到 data:changed。
	_, _ = win.Page().EvalContext(ctx, `globalThis.__seen = []; globalThis.mygo.on("data:changed", (c) => globalThis.__seen.push(c)); return true`)
	if err := appCore.DB.PutSetting(ctx, "labcheck.ping", json.RawMessage(strconv.Quote(time.Now().Format(time.RFC3339)))); err != nil {
		logf("lab-check 写设置：%v", err)
	}
	var seen any
	for range 20 {
		seen, _ = win.Page().EvalContext(ctx, `return globalThis.__seen`)
		if list, ok := seen.([]any); ok && len(list) > 0 {
			break
		}
		time.Sleep(100 * time.Millisecond)
	}
	raw, _ := json.Marshal(seen)
	fmt.Fprintf(&report, "## 侧栏钉住\n%s\n\n", sidebarLine)
	fmt.Fprintf(&report, "## data:changed\n页面收到：%s\n", raw)
	if err := os.WriteFile(filepath.Join(labCheckDir, "report.md"), []byte(report.String()), 0o644); err != nil {
		logf("lab-check：%v", err)
	}
}
