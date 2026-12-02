package main

// --demo-check <目录> <假模型地址>：第 3～8 步的端到端自检。用一次性数据目录，在真窗口里经前端绑定配好本机假模型，
// 在助手面板里发消息、让助手提一张定时卡片、在对话里同意，每步截图，写 report.md，然后退出。
// 假模型（scripts/fake-model.py）记下收到的每个请求；scripts/demo-check.sh 跑完扫一遍有没有明文的电话和邮箱。

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/egoist/mygo"
)

// 仅供 demo-check 和 lab-check 驱动访问本轮宿主。
var checkCore *core

// 仅在 demo-check 时设置。
var demoCheckDir, demoModelURL string

func runDemoCheck(win *mygo.Window) {
	defer mygo.App.Quit()
	ctx, cancel := context.WithTimeout(context.Background(), 16*time.Minute)
	defer cancel()
	var report strings.Builder
	note := func(format string, args ...any) {
		fmt.Fprintf(&report, format+"\n", args...)
		logf("demo-check: "+format, args...)
	}
	defer func() {
		_ = os.WriteFile(filepath.Join(demoCheckDir, "report.md"), []byte(report.String()), 0o644)
	}()
	eval := func(script string) (any, error) { return win.Page().EvalContext(ctx, script) }
	shoot := func(name string) {
		png, err := win.CapturePage()
		if err == nil {
			err = os.WriteFile(filepath.Join(demoCheckDir, name+".png"), png, 0o644)
		}
		if err != nil {
			note("截图 %s 失败：%v", name, err)
		}
	}
	// 等页面上出现某段文字
	waitText := func(text string, within time.Duration) bool {
		deadline := time.Now().Add(within)
		for time.Now().Before(deadline) {
			ok, _ := mygo.EvalAs[bool](win.Page(), `return document.body.innerText.includes(`+strconv.Quote(text)+`)`)
			if ok {
				return true
			}
			time.Sleep(200 * time.Millisecond)
		}
		return false
	}
	send := func(text string) error {
		_, err := eval(`const ta = document.querySelector('textarea[placeholder="消息"]');
const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set;
set.call(ta, ` + strconv.Quote(text) + `);
ta.dispatchEvent(new Event("input", { bubbles: true }));
await new Promise((r) => setTimeout(r, 100));
document.querySelector('button[aria-label="发送"]').click();
return true`)
		return err
	}

	win.SetContentSize(1280, 800)
	for range 50 {
		if ok, _ := mygo.EvalAs[bool](win.Page(), `return !!document.querySelector("aside")`); ok {
			break
		}
		time.Sleep(100 * time.Millisecond)
	}

	// 1. 经前端绑定配好假模型：服务商和主模型
	if _, err := eval(`const call = globalThis.mygo.call;
await call("ModelSettings.SaveProvider", { name: "fake", kind: "openai", base_url: ` + strconv.Quote(demoModelURL) + `, api_key: "sk-test-00001234" });
await call("ModelSettings.SetMain", { provider: "fake", model: "fake-model" });
location.hash = "#/settings/models";
await new Promise((r) => setTimeout(r, 800));
return true`); err != nil {
		note("配置假模型失败：%v", err)
		return
	}
	// 独立能力场景需要保留无方向状态，其余场景仍先走三步建档。
	only := os.Getenv("CV_DEMO_ONLY")
	abilityOnly := strings.TrimSpace(only) == "ability"
	if abilityOnly {
		if err := checkCore.Profile.DismissOnboarding(ctx); err != nil {
			note("能力自检无法进入无方向状态：%v", err)
			return
		}
	} else if !runSetupDemo(ctx, demoTools{note: note, shoot: shoot, eval: eval, waitText: waitText}) {
		return
	}
	_, _ = eval(`location.hash = "#/settings/models"; await new Promise((r) => setTimeout(r, 800)); return true`)
	note("## 设置 · 模型\n已经前端绑定保存服务商 fake 和主模型。")
	shoot("1-settings-models")

	// 只跑指定的几步，改界面时快速出图。
	if only != "" {
		quick := demoTools{note: note, shoot: shoot, eval: eval, waitText: waitText}
		for _, name := range strings.Split(only, ",") {
			switch strings.TrimSpace(name) {
			case "adjust":
				win.SetContentSize(1280, 800)
				runAdjustDemo(ctx, win, quick)
			case "followup":
				runFollowupDemo(ctx, win, quick)
			case "ability":
				runAbilityDemo(ctx, win, quick, abilityOnly)
			case "conversation":
				// 先说一句，第一轮之后才有自动命名
				_, _ = eval(`window.dispatchEvent(new KeyboardEvent("keydown", { key: "j", metaKey: true })); await new Promise((r) => setTimeout(r, 300)); return true`)
				if err := send("你好"); err == nil && waitText("收到。你刚才说的是", 30*time.Second) {
					runConversationDemo(ctx, win, quick)
				}
			default:
				note("CV_DEMO_ONLY 里的「%s」没有对应的步骤", name)
			}
		}
		return
	}

	// 2. 打开助手面板，发一句带电话和邮箱的话
	if _, err := eval(`window.dispatchEvent(new KeyboardEvent("keydown", { key: "j", metaKey: true })); await new Promise((r) => setTimeout(r, 300)); return true`); err != nil {
		note("打开面板失败：%v", err)
		return
	}
	if err := send("你好，我的手机是 199 0000 0001，邮箱 canary@example.invalid。"); err != nil {
		note("发送失败：%v", err)
		return
	}
	ok := waitText("收到。你刚才说的是", 30*time.Second)
	// 回答里的占位符在界面上要还原成原文
	restored := waitText("199 0000 0001，邮箱 canary@example.invalid。", 5*time.Second)
	note("## 第一轮\n回答出现：%v；占位符还原成原文：%v", ok, restored)
	shoot("2-panel-reply")

	// 3. 让助手提一张定时卡片
	if err := send("以后每天 8 点帮我抓新岗位，建个定时任务。"); err != nil {
		note("发送失败：%v", err)
		return
	}
	card := waitText("每天 8 点采集岗位", 30*time.Second)
	after := waitText("请在卡片上确认", 10*time.Second)
	note("## 第二轮\n卡片出现在对话里：%v；提卡片后本轮停下、没有再请求模型：%v", card, !after)
	shoot("3-panel-card")

	// 同一张卡片也在「待处理」里
	_, _ = eval(`location.hash = "#/inbox"; await new Promise((r) => setTimeout(r, 800)); return true`)
	inInbox, _ := mygo.EvalAs[bool](win.Page(), `return [...document.querySelectorAll("main, section")].some((el) => el.innerText.includes("每天 8 点采集岗位"))`)
	note("「待处理」里有这张卡片：%v", inInbox)
	shoot("4-inbox")

	// 4. 在对话里同意
	_, err := eval(`const btn = [...document.querySelectorAll('aside[aria-label="助手"] button')].find((b) => b.innerText.trim() === "同意");
if (!btn) return false;
btn.click();
await new Promise((r) => setTimeout(r, 1500));
return true`)
	done := waitText("已创建定时规则", 10*time.Second)
	note("## 同意\n点了同意：%v；结果「已创建定时规则」显示：%v", err == nil, done)
	shoot("5-approved")

	// 收起再打开：还是这段对话
	_, _ = eval(`document.querySelector('[aria-label="收起"]').click(); await new Promise((r) => setTimeout(r, 300));
document.querySelector('[aria-label="打开助手"]').click(); await new Promise((r) => setTimeout(r, 300)); return true`)
	kept := waitText("每天 8 点采集岗位", 3*time.Second)
	note("## 收起再打开\n对话还在：%v", kept)

	// 窄窗口下浮窗照样在右下角
	win.SetContentSize(820, 800)
	time.Sleep(400 * time.Millisecond)
	shoot("6-narrow")

	// 会话：自动命名、推荐问题、删除（AGT-31、32、33）
	win.SetContentSize(1280, 800)
	tools := demoTools{note: note, shoot: shoot, eval: eval, waitText: waitText}
	runConversationDemo(ctx, win, tools)

	// 5. 记忆（第 5 步）
	runMemoryDemo(ctx, win, tools)

	// 第 8 步放在第 6 步之前：第 6 步故意让联网任务断网（假任务一直报断网），之后的联网都会停
	win.SetContentSize(1280, 800)
	runJobsDemo(ctx, win, tools)
	win.SetContentSize(1280, 800)
	runResumeDemo(ctx, win, tools)
	runApplicationsDemo(ctx, tools)
	// 第 10、11 步放在第 6 步之前：要模型和本机测试站，第 6 步之后联网任务都停
	win.SetContentSize(1280, 800)
	runFollowupDemo(ctx, win, tools)
	// 第 12 步：GitHub（假接口在本机，放在第 6 步断网之前）
	win.SetContentSize(1280, 800)
	runGitHubDemo(ctx, win, tools)
	// 第 13 步：方案调整（选日期、Jev、网申级别 3、实时语音快慢脑）
	win.SetContentSize(1280, 800)
	runAdjustDemo(ctx, win, tools)
	// 能力评估和方向推荐要访问本机假模型，在浏览器注入断网前运行。
	runAbilityDemo(ctx, win, tools, false)

	// 6. 浏览器层（第 6 步）
	win.SetContentSize(1280, 800)
	runBrowserDemo(ctx, win, tools)

	// 7. 资料（第 7 步）
	win.SetContentSize(1280, 800)
	runProfileDemo(ctx, tools)
}
