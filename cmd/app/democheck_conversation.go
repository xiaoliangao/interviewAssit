package main

// 端到端自检：助手会话（AGT-31～34，12-01 加）。第一轮回答后标题自动起好（假模型回「求职对话」）；
// 新对话列出推荐问题，后台生成后换成模型给的；新开一段说一句再从对话记录里删掉。

import (
	"context"
	"time"

	"github.com/egoist/mygo"
)

func runConversationDemo(ctx context.Context, win *mygo.Window, t demoTools) {
	const panel = `document.querySelector('aside[aria-label="助手"]')`
	title := func() string {
		v, _ := mygo.EvalAs[string](win.Page(), `return `+panel+`?.querySelector("span.font-semibold")?.innerText.trim() ?? ""`)
		return v
	}
	suggestions := func() []string {
		v, _ := mygo.EvalAs[[]string](win.Page(), `return [...(`+panel+`?.querySelectorAll("button.rounded-xl") ?? [])].map((b) => b.innerText.trim())`)
		return v
	}
	waitFor := func(check func() bool, within time.Duration) bool {
		for end := time.Now().Add(within); time.Now().Before(end); time.Sleep(200 * time.Millisecond) {
			if ctx.Err() != nil {
				return false
			}
			if check() {
				return true
			}
		}
		return check()
	}
	click := func(label string) {
		_, _ = t.eval(`const b = ` + panel + `?.querySelector('[aria-label="` + label + `"]'); if (!b) return false; b.click();
await new Promise((r) => setTimeout(r, 500)); return true`)
	}

	// AGT-32：前面那段对话第一轮已经答完，标题应换成模型起的
	named := waitFor(func() bool { return title() == "求职对话" }, 20*time.Second)
	t.note("## 会话\n第一轮后自动命名（标题「求职对话」）：%v，标题栏现在是「%s」", named, title())

	// AGT-33：新对话先按规则列几句，后台生成后换成模型给的（假模型的句子以「查看」「列出」「帮我」开头）
	click("新对话")
	listed := waitFor(func() bool { return len(suggestions()) >= 3 }, 5*time.Second)
	generated := waitFor(func() bool {
		for _, q := range suggestions() {
			if q == "查看本月模型用量" {
				return true
			}
		}
		return false
	}, 30*time.Second)
	t.note("空对话列出推荐问题：%v；后台生成后换成模型给的：%v；现在是 %q", listed, generated, suggestions())
	t.shoot("6a-suggestions")

	// AGT-31：新开一段，说一句，等回答，然后从对话记录里删掉
	if _, err := t.eval(`const box = ` + panel + `.querySelector('textarea[placeholder="消息"]');
Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(box, "这段对话用来测试删除。");
box.dispatchEvent(new Event("input", { bubbles: true }));
await new Promise((r) => setTimeout(r, 100));
` + panel + `.querySelector('button[aria-label="发送"]').click();
return true`); err != nil {
		t.note("发送失败：%v", err)
		return
	}
	answered := t.waitText("收到。你刚才说的是", 30*time.Second)
	rows := func() []string {
		v, _ := mygo.EvalAs[[]string](win.Page(), `return [...(`+panel+`?.querySelectorAll("[data-conversation]") ?? [])].map((r) => r.querySelector("button span.truncate")?.innerText.trim() ?? "")`)
		return v
	}
	click("对话记录")
	waitFor(func() bool { return len(rows()) >= 2 }, 20*time.Second)
	before := rows()
	t.shoot("6b-history")
	// 点「删除」变「确认删除」，再点才删；删的是最上面那段（刚说过话的）
	deleted, err := t.eval(`const row = ` + panel + `.querySelector("[data-conversation]");
if (!row) return false;
row.querySelector("button").focus();
await new Promise((r) => setTimeout(r, 200));
const find = (text) => [...row.querySelectorAll("button")].find((b) => b.innerText.trim() === text);
find("删除")?.click();
await new Promise((r) => setTimeout(r, 300));
const armed = find("确认删除");
if (!armed) return false;
armed.click();
return true`)
	gone := waitFor(func() bool { return len(rows()) == len(before)-1 }, 10*time.Second)
	t.note("新开一段并得到回答：%v；对话记录 %d 段，点「删除」「确认删除」：%v（%v），删后剩 %d 段：%v",
		answered, len(before), deleted == true, err, len(rows()), gone)
	t.shoot("6c-deleted")
	click("对话记录")

	// AGT-34：说一段超过保留原文范围（约 2 万 token）的话，点「整理对话」，出现「以上对话已整理」，点开能看到摘要
	click("新对话")
	if _, err := t.eval(`const box = ` + panel + `.querySelector('textarea[placeholder="消息"]');
Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(box, "面经记录：" + "二面问了缓存一致性和消息队列的重试。".repeat(1400));
box.dispatchEvent(new Event("input", { bubbles: true }));
await new Promise((r) => setTimeout(r, 100));
` + panel + `.querySelector('button[aria-label="发送"]').click();
return true`); err != nil {
		t.note("发送长消息失败：%v", err)
		return
	}
	long := t.waitText("收到。你刚才说的是", 30*time.Second) && waitFor(func() bool {
		v, _ := mygo.EvalAs[bool](win.Page(), `return !`+panel+`.querySelector('[aria-label="停止"]')`)
		return v
	}, 30*time.Second)
	click("整理对话")
	_, _ = t.eval(`const b = [...` + panel + `.querySelectorAll("button")].find((x) => x.innerText.trim() === "整理"); b?.click();
await new Promise((r) => setTimeout(r, 300)); return !!b`)
	organized := t.waitText("以上对话已整理", 30*time.Second)
	_, _ = t.eval(`const b = [...` + panel + `.querySelectorAll("button")].find((x) => x.innerText.includes("以上对话已整理")); b?.click();
await new Promise((r) => setTimeout(r, 400)); b?.scrollIntoView({ block: "start" }); return !!b`)
	shown := t.waitText("自检：整理对话的摘要", 3*time.Second)
	t.note("长消息答完：%v；点「整理对话」后出现「以上对话已整理」：%v；点开看到摘要：%v", long, organized, shown)
	t.shoot("6d-organized")
}
