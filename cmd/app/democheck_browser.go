package main

// 第 6 步「浏览器层」的端到端：本机假招聘网站开在浏览器窗口里、复制模式、设置 · 浏览器、
// 平台验证卡片、提交结果不明卡片、离线。都在一次性数据目录里跑（--demo-check）。

import (
	"bytes"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"image/color"
	"image/draw"
	"image/png"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/egoist/mygo"

	"cv/internal/browser"
	"cv/internal/browser/testsite"
	"cv/internal/outward"
	"cv/internal/store"
	"cv/internal/tasks"
)

// 最小的一页 PDF，只当附件卡片和拖放的样本
const demoPDF = "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n" +
	"3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 595 842]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n"

func runBrowserDemo(ctx context.Context, main *mygo.Window, t demoTools) {
	t.note("## 浏览器层")
	// 登记库（金丝雀资料）和一份简历附件
	reg := checkCore.DB.Registry(checkCore.Sealer)
	for key, value := range map[string]string{
		"profile.name": "金丝雀甲", "profile.phone": "199 0000 0001", "profile.email": "canary@example.invalid",
		"edu[0].school": "示例大学", "edu[0].major": "计算机科学与技术", "edu[0].end": "2027-06",
	} {
		if err := reg.Put(ctx, key, value, "demo"); err != nil {
			t.note("写登记库失败：%v", err)
			return
		}
	}
	pdfPath := filepath.Join(checkCore.DB.Layout.Attachments, "resume-demo.pdf")
	if err := os.WriteFile(pdfPath, []byte(demoPDF), 0o600); err != nil {
		t.note("写附件失败：%v", err)
		return
	}
	sum := sha256.Sum256([]byte(demoPDF))
	_ = checkCore.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		_, err := tx.ExecContext(ctx, `INSERT INTO attachments (kind, title, path, sha256, size, created_at) VALUES ('resume', ?, ?, ?, ?, ?)`,
			"简历_后端开发.pdf", pdfPath, fmt.Sprintf("%x", sum), len(demoPDF), time.Now().UnixMilli())
		return []store.Change{{Table: "attachments"}}, err
	})

	// 1. 浏览器窗口打开假招聘网站，填表面板（复制模式）开着
	site := testsite.New()
	defer site.Close()
	_, _ = t.eval(`localStorage.setItem("cv.browser.panel", "1"); return true`)
	if err := checkCore.Browser.Show(); err != nil {
		t.note("打开浏览器窗口失败：%v", err)
		return
	}
	if err := checkCore.Browser.OpenURL(browser.SessionJobs, site.URL+"/form.html"); err != nil {
		t.note("打开假招聘网站失败：%v", err)
		return
	}
	var chrome *mygo.WebView
	for range 100 {
		chrome, _, _ = checkCore.Browser.DebugViews()
		if s := checkCore.Browser.State(); chrome != nil && !s.Loading && strings.HasPrefix(s.URL, site.URL) {
			break
		}
		time.Sleep(100 * time.Millisecond)
	}
	if chrome == nil {
		t.note("没找到浏览器窗口")
		return
	}
	bw := chrome.Window()
	bw.SetContentSize(1280, 800)
	inBrowser := func(script string) (any, error) { return chrome.Page().EvalContext(ctx, script) }
	waitIn := func(text string) bool {
		for range 50 {
			if ok, _ := mygo.EvalAs[bool](chrome.Page(), `return document.body.innerText.includes(`+jsString(text)+`)`); ok {
				return true
			}
			time.Sleep(100 * time.Millisecond)
		}
		return false
	}
	// 浏览器窗口可能在前面（JOB-20）已经建好，面板开关按它自己的本机记录；没开就点工具栏的「复制资料」
	_, _ = inBrowser(`if (!document.querySelector('[aria-label="复制手机"]')) document.querySelector('[aria-label="复制资料"]')?.click(); return true`)
	masked := waitIn("199 **** 0001") && waitIn("简历_后端开发.pdf")
	raw, _ := mygo.EvalAs[bool](chrome.Page(), `return document.body.innerText.includes("金丝雀甲") || document.body.innerText.includes("199 0000 0001")`)
	time.Sleep(800 * time.Millisecond)
	shootBrowser(t, "12-browser-copy")
	t.note("浏览器窗口打开假招聘网站，复制模式只显示打码后的值：%v；App 这一层没有出现真实值：%v", masked, !raw)

	// 滚动条：滚动时才出现的细条不占布局宽度；一直显示的粗条占 15 左右
	scrollbar := "读不到"
	if p := checkCore.Browser.ActivePage(); p != nil {
		if frames, err := p.Frames(ctx); err == nil {
			for _, f := range frames {
				if !strings.HasPrefix(f.URL, site.URL+"/form.html") {
					continue
				}
				raw, err := p.Eval(ctx, f.Ref, `const d = document.createElement("div");
d.style.cssText = "overflow:scroll;width:100px;height:100px;position:absolute;top:-9999px";
document.body.append(d);
const w = d.offsetWidth - d.clientWidth;
d.remove();
return w;`, nil)
				if err == nil {
					scrollbar = string(raw)
				}
			}
		}
	}
	t.note("站点页面的滚动条宽度：%s（0 表示滚动时才出现）", scrollbar)
	if _, siteView, slot := checkCore.Browser.DebugViews(); siteView != nil {
		t.note("站点区域宽 %.0f，页面缩放 %.2f（按区域宽 ÷ 1280 等比缩小，放不下再按实际宽度缩，最小 0.5）", slot.Width, siteView.Page().ZoomFactor())
	}

	// 2. 点「手机」那一行复制：剪贴板里是真实值（后端从登记库取），这一行打勾
	_, _ = inBrowser(`document.querySelector('[aria-label="复制手机"]').click(); return true`)
	time.Sleep(400 * time.Millisecond)
	var clip string
	mygo.RunOnMain(func() { clip = mygo.Clipboard.ReadText() })
	shootBrowser(t, "13-browser-copied")
	t.note("点「手机」复制后，剪贴板里是登记库的值：%v", clip == "199 0000 0001")
	mygo.RunOnMain(func() { mygo.Clipboard.Clear() })

	// 地址栏输入网址回车：打开、不报错；站点列表收成一列图标
	_, _ = inBrowser(`const input = document.querySelector('input[aria-label="地址"]');
input.focus();
const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
set.call(input, ` + jsString(site.URL+"/steps.html") + `);
input.dispatchEvent(new Event("input", { bubbles: true }));
input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
return true`)
	navigated := false
	for range 50 {
		if s := checkCore.Browser.State(); !s.Loading && strings.HasSuffix(s.URL, "/steps.html") {
			navigated = true
			break
		}
		time.Sleep(100 * time.Millisecond)
	}
	time.Sleep(300 * time.Millisecond)
	addrErr, _ := mygo.EvalAs[string](chrome.Page(), `const p = document.querySelector('input[aria-label="地址"]').parentElement.querySelector("p"); return p ? p.textContent : ""`)
	_, _ = inBrowser(`document.querySelector('button[aria-label="收起站点列表"]').click(); return true`)
	time.Sleep(600 * time.Millisecond)
	shootBrowser(t, "13b-browser-rail")
	_, _ = inBrowser(`document.querySelector('button[aria-label="显示站点列表"]').click(); return true`)
	t.note("地址栏输入网址回车：打开了 %v，没有报错 %v；站点列表收成图标，截图 13b", navigated, addrErr == "")
	bw.Close()

	// 助手面板是记忆那几步留下的，收起来，免得挡住设置和卡片
	_, _ = t.eval(`document.querySelector('button[aria-label="收起"]')?.click(); return true`)

	// 3. 设置 · 浏览器
	_, _ = t.eval(`location.hash = "#/settings/browser"; return true`)
	t.note("设置 · 浏览器：默认 DuckDuckGo：%v", t.waitText("DuckDuckGo", 3*time.Second) && checkCore.Browser.SearchEngine() == "duckduckgo")
	t.shoot("14-settings-browser")

	// 4. 平台验证：BOSS 的任务遇到滑块，平台暂停、出卡片；点「已完成验证」恢复（OUT-10，原型 r5-blocked）
	blockedOnce := false
	checkCore.Queue.Register("demo.boss", func(ctx context.Context, _ tasks.Task) error {
		tasks.SetProgress(ctx, "第 6 页")
		if blockedOnce {
			return nil // 你在窗口里过了验证，恢复后接着跑完
		}
		blockedOnce = true
		return &browser.BlockedError{Platform: "boss", Kind: "slider", Detail: "拖动滑块完成验证"}
	})
	if _, err := checkCore.Queue.Enqueue(ctx, tasks.Spec{Kind: "demo.boss", Platform: "boss", Params: json.RawMessage(`{}`)}); err != nil {
		t.note("排任务失败：%v", err)
		return
	}
	card := waitCard(ctx, outward.CardBlocked)
	paused := false
	if status, err := checkCore.Queue.Status(ctx); err == nil {
		_, paused = status.PausedPlatforms["boss"]
	}
	if card != 0 {
		_, _ = t.eval(fmt.Sprintf(`location.hash = "#/inbox/%d"; return true`, card))
		t.waitText("已完成验证", 3*time.Second)
		time.Sleep(300 * time.Millisecond)
		t.shoot("15-inbox-blocked")
		_, _ = t.eval(`[...document.querySelectorAll("main button, button")].find((b) => b.textContent === "已完成验证").click(); return true`)
		time.Sleep(1500 * time.Millisecond)
	}
	resumed := false
	if status, err := checkCore.Queue.Status(ctx); err == nil {
		_, still := status.PausedPlatforms["boss"]
		resumed = !still
	}
	t.note("BOSS 出现滑块：平台暂停 %v，出了卡片 #%d；点「已完成验证」后恢复：%v", paused, card, resumed)

	// 5. 提交结果不明：投递点了之后回执对不上，记 unknown、出卡片；点「确认没发出」→ 已取消，可以再发（OUT-01～05）
	action, err := checkCore.Outward.Reserve(ctx, outward.Intent{Kind: outward.Apply, TargetRef: "jobs/9001", DedupeKey: "jobs/9001",
		Payload: json.RawMessage(`{"job":9001}`), TraceID: "demo-apply"})
	if err != nil {
		t.note("登记投递意图失败：%v", err)
		return
	}
	clicks := 0
	checkCore.Queue.Register("demo.apply", func(ctx context.Context, task tasks.Task) error {
		_, err := checkCore.Outward.Run(ctx, action.ID, task, func(context.Context, outward.Action) error {
			clicks++
			return nil
		}, func(context.Context, outward.Action) (json.RawMessage, bool, error) {
			return nil, false, errors.New("没认出投递成功页")
		})
		return err
	})
	if _, err := checkCore.Queue.Enqueue(ctx, tasks.Spec{Kind: "demo.apply", Platform: "local", Params: json.RawMessage(`{}`)}); err != nil {
		t.note("排任务失败：%v", err)
		return
	}
	card = waitCard(ctx, outward.CardUnknown)
	if card != 0 {
		_, _ = t.eval(fmt.Sprintf(`location.hash = "#/inbox/%d"; return true`, card))
		t.waitText("确认没发出", 3*time.Second)
		time.Sleep(300 * time.Millisecond)
		t.shoot("16-inbox-unknown")
		_, _ = t.eval(`[...document.querySelectorAll("button")].find((b) => b.textContent === "确认没发出").click(); return true`)
		time.Sleep(1500 * time.Millisecond)
	}
	after, _ := checkCore.Outward.Get(ctx, action.ID)
	_, again := checkCore.Outward.Reserve(ctx, outward.Intent{Kind: outward.Apply, TargetRef: "jobs/9001", DedupeKey: "jobs/9001",
		Payload: json.RawMessage(`{"job":9001}`), TraceID: "demo-apply-2"})
	t.note("投递回执对不上：只点了 %d 次，出了卡片 #%d；点「确认没发出」后记为 %s，同一岗位能再登记：%v", clicks, card, after.State, again == nil)

	// 6. 离线：联网任务遇到网络错误，侧栏底部出「离线」（BRW-08，原型 r8-errors）
	checkCore.Queue.RegisterWith("demo.net", func(context.Context, tasks.Task) error { return browser.ErrOffline }, tasks.TaskOptions{Network: true})
	_, _ = checkCore.Queue.Enqueue(ctx, tasks.Spec{Kind: "demo.net", Platform: "search", Params: json.RawMessage(`{}`)})
	_, _ = t.eval(`location.hash = "#/inbox"; return true`)
	offline := t.waitText("离线", 5*time.Second)
	t.shoot("17-offline")
	t.note("联网任务断网：侧栏出现「离线」：%v", offline)

	// 7. 侧栏收成一列图标（用户 11-30）：只剩图标，悬停显示名称；离线点也在
	_, _ = t.eval(`document.querySelector('[aria-label="隐藏侧栏"]').click(); await new Promise((r) => setTimeout(r, 300)); return true`)
	rail, _ := t.eval(`return document.querySelector("aside").getBoundingClientRect().width`)
	toggle, _ := t.eval(`return document.querySelector('[aria-label="显示侧栏"]')?.getBoundingClientRect().left ?? -1`)
	t.shoot("18-rail")
	_, _ = t.eval(`document.querySelector('[aria-label="显示侧栏"]').click(); return true`)
	t.note("侧栏收起后是一列图标，宽 %v；「显示侧栏」离窗口左边 %v", rail, toggle)
}

// waitCard 等某种卡片出现，返回编号；10 秒没等到返回 0。
func waitCard(ctx context.Context, kind string) int64 {
	for range 100 {
		cards, err := checkCore.Cards.ListPending(ctx)
		if err == nil {
			for _, c := range cards {
				if c.Kind == kind {
					return c.ID
				}
			}
		}
		time.Sleep(100 * time.Millisecond)
	}
	return 0
}

// shootBrowser 把浏览器界面和当前站点视图分别截下来，按站点区域拼成一张（窗口截图不含网页视图）。
func shootBrowser(t demoTools, name string) {
	err := func() error {
		chrome, site, slot := checkCore.Browser.DebugViews()
		if chrome == nil {
			return errors.New("浏览器窗口未打开")
		}
		base, err := capturePNG(chrome)
		if err != nil {
			return err
		}
		canvas := image.NewRGBA(base.Bounds())
		draw.Draw(canvas, canvas.Bounds(), &image.Uniform{color.White}, image.Point{}, draw.Src)
		draw.Draw(canvas, canvas.Bounds(), base, image.Point{}, draw.Over)
		if site != nil && slot.Width > 0 {
			page, err := capturePNG(site)
			if err != nil {
				return err
			}
			scale := float64(page.Bounds().Dx()) / slot.Width
			at := image.Pt(int(slot.X*scale), int(slot.Y*scale))
			draw.Draw(canvas, page.Bounds().Add(at), page, image.Point{}, draw.Src)
		}
		f, err := os.Create(filepath.Join(demoCheckDir, name+".png"))
		if err != nil {
			return err
		}
		defer f.Close()
		return png.Encode(f, canvas)
	}()
	if err != nil {
		t.note("截图 %s 失败：%v", name, err)
	}
}

func capturePNG(v *mygo.WebView) (image.Image, error) {
	raw, err := v.CapturePage()
	if err != nil {
		return nil, err
	}
	return png.Decode(bytes.NewReader(raw))
}

func jsString(s string) string {
	b, _ := json.Marshal(s)
	return string(b)
}
