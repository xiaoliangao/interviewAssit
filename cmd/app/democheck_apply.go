package main

// demo-check 第 9 步「定制与投递」：给字节的岗位定制一份简历（假模型起草：一行换说法、一行加了没出处的数字），
// 看简历页的预览、浅灰底和朱红标记、标记卡片、版式弹层；处理掉标记后「定稿」可点。
// 要联网（模型调用），所以和第 8 步一样放在第 6 步断网之前。

import (
	"context"
	"database/sql"
	"errors"
	"strconv"
	"time"

	"cv/internal/jobs"
	"cv/internal/tailor"

	"github.com/egoist/mygo"
)

func runResumeDemo(ctx context.Context, win *mygo.Window, t demoTools) {
	t.note("## 定制简历（第 9 步，原型 r11/resume、resume-format）")
	if checkCore.Tailor == nil {
		t.note("简历服务没有就绪")
		return
	}
	target, _ := checkCore.Profile.CurrentTarget(ctx)
	var jobID int64
	if groups, err := checkCore.Jobs.List(ctx, jobs.Filter{}); err == nil {
		for _, g := range groups {
			if g.Head.Company == "字节跳动" {
				jobID = g.Head.ID
			}
		}
	}
	if jobID == 0 {
		t.note("没有找到字节跳动的岗位，跳过")
		return
	}
	task, err := checkCore.Tailor.EnqueueDraft(ctx, tailorDraft(jobID, target))
	if err != nil {
		t.note("排定制任务失败：%v", err)
		return
	}
	var version int64
	deadline := time.Now().Add(90 * time.Second)
	for time.Now().Before(deadline) {
		if version, err = checkCore.Tailor.DraftResult(ctx, task); err == nil || !errors.Is(err, sql.ErrNoRows) {
			break
		}
		time.Sleep(500 * time.Millisecond)
	}
	if version == 0 {
		t.note("定制任务没有结果：%v", err)
		return
	}
	marks := 0
	if v, err := checkCore.Tailor.Get(ctx, version); err == nil {
		marks = openMarks(v.Content)
	}
	t.note("定制任务 %d → 版本 %d，未处理的标记 %d 处", task, version, marks)

	_, _ = t.eval(`location.hash = "#/resume/` + strconv.FormatInt(version, 10) + `"; return true`)
	shown := t.waitText("字节跳动 · 后端开发工程师", 10*time.Second)
	paper, _ := t.eval(`for (let i = 0; i < 100; i++) { if (document.querySelector('img[alt="第 1 页"]')) return true; await new Promise((r) => setTimeout(r, 200)); } return false`)
	counts, _ := t.eval(`return [document.querySelectorAll('[aria-label="和母版不同"]').length, document.querySelectorAll('[aria-label="待核实"]').length]`)
	disabled, _ := t.eval(`return [...document.querySelectorAll("button")].find((b) => b.innerText.trim() === "定稿")?.disabled ?? null`)
	t.note("简历页：标题 %v，PDF 画出 %v，浅灰底 / 朱红标记 %v，「定稿」不可点 %v", shown, paper, counts, disabled)
	t.shoot("31-resume")

	opened, _ := t.eval(`const m = document.querySelector('[aria-label="待核实"]'); if (!m) return false; m.click(); await new Promise((r) => setTimeout(r, 300));
return !!document.querySelector('[data-mark-card]')`)
	card, _ := t.eval(`return document.querySelector('[data-mark-card]')?.innerText ?? ""`)
	t.note("点朱红标记弹出卡片 %v：%q", opened, card)
	t.shoot("32-resume-mark")

	// 每处朱红都「仅这次放行」（一行可能有几处）
	_, _ = t.eval(`for (let n = 0; n < 6; n++) {
  if (!document.querySelector("[data-mark-card]")) { const m = document.querySelector('[aria-label="待核实"]'); if (!m) break; m.click(); await new Promise((r) => setTimeout(r, 300)); }
  const b = [...document.querySelectorAll("[data-mark-card] button")].find((b) => b.innerText.trim() === "仅这次放行");
  if (!b) break;
  b.click(); await new Promise((r) => setTimeout(r, 1500));
}
return true`)
	enabled, _ := t.eval(`for (let i = 0; i < 40; i++) { const b = [...document.querySelectorAll("button")].find((b) => b.innerText.trim() === "定稿"); if (b && !b.disabled) return true; await new Promise((r) => setTimeout(r, 250)); } return false`)
	t.note("「仅这次放行」后「定稿」可点：%v", enabled)

	_, _ = t.eval(`[...document.querySelectorAll("button")].find((b) => /· [12] 页/.test(b.innerText))?.click(); await new Promise((r) => setTimeout(r, 400)); return true`)
	tpls, _ := t.eval(`return [...document.querySelectorAll('[aria-label="模板"] [role="radio"]')].map((b) => b.innerText.split("\n")[0] + (b.getAttribute("aria-checked") === "true" ? "✓" : "")).join(" ")`)
	t.note("版式弹层：%v", tpls)
	t.shoot("33-resume-format")
	_, _ = t.eval(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); return true`)
}

func tailorDraft(jobID, target int64) tailor.DraftParams {
	return tailor.DraftParams{JobID: jobID, TargetID: target}
}

// runApplicationsDemo：在投递页用「添加」补录一份已投的美团岗位（链接和第 8 步搜到的是同一个 → 同名岗位，选「更新已有岗位」），
// 看详情的进度、时间线和冻结的快照；再看设置 · 自动化。网申填表和 BOSS 打招呼由 step9 探针在夹具上验。
func runApplicationsDemo(ctx context.Context, t demoTools) {
	t.note("## 投递（第 9 步，原型 app/application、r9/apps-add、r10/apply-dup）")
	link := demoJobsURL + "/jobs/meituan-backend.html"
	_, _ = t.eval(`location.hash = "#/applications"; await new Promise((r) => setTimeout(r, 600));
document.querySelector('[aria-label="添加投递"]')?.click(); await new Promise((r) => setTimeout(r, 400));
const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
const url = document.querySelector('input[aria-label="链接"]'); set.call(url, ` + strconv.Quote(link) + `); url.dispatchEvent(new Event("input", { bubbles: true }));
const radio = (text) => [...document.querySelectorAll('[role="dialog"] [role="radio"]')].find((b) => b.innerText.trim().startsWith(text));
radio("已投")?.click(); radio("使用已有版本")?.click();
await new Promise((r) => setTimeout(r, 400)); return true`)
	t.shoot("34-apps-add")
	_, _ = t.eval(`[...document.querySelectorAll('[role="dialog"] button')].find((b) => b.innerText.trim() === "添加")?.click(); return true`)
	dup := t.waitText("岗位库中已有同名岗位", 30*time.Second)
	t.shoot("35-apps-dup")
	_, _ = t.eval(`[...document.querySelectorAll('[role="dialog"] button')].find((b) => b.innerText.trim() === "更新已有岗位")?.click(); return true`)
	added := t.waitText("投递时的简历.pdf", 30*time.Second)
	t.shoot("36-application")
	detail, _ := t.eval(`return document.querySelector("main")?.innerText.replace(/\s+/g, " ").slice(0, 200) ?? ""`)
	var apps, jobsN, snaps int
	_ = checkCore.DB.ReadTx(ctx, func(tx *sql.Tx) error {
		_ = tx.QueryRowContext(ctx, `SELECT count(*) FROM applications`).Scan(&apps)
		_ = tx.QueryRowContext(ctx, `SELECT count(*) FROM jobs`).Scan(&jobsN)
		_ = tx.QueryRowContext(ctx, `SELECT count(*) FROM snapshots`).Scan(&snaps)
		return nil
	})
	t.note("添加：出现同名岗位 %v，选「更新已有」后详情出现冻结的简历 %v；投递 %d 份、岗位 %d 个（没有多建）、快照 %d 份\n详情：%v", dup, added, apps, jobsN, snaps, detail)

	// 岗位页「投递」：建一份草稿投递并按 JD 排定制简历，跳到投递详情（有「网申」）
	var bytedance int64
	if groups, err := checkCore.Jobs.List(ctx, jobs.Filter{}); err == nil {
		for _, g := range groups {
			if g.Head.Company == "字节跳动" {
				bytedance = g.Head.ID
			}
		}
	}
	_, _ = t.eval(`location.hash = "#/jobs/` + strconv.FormatInt(bytedance, 10) + `"; await new Promise((r) => setTimeout(r, 800));
[...document.querySelectorAll("button")].find((b) => b.innerText.trim() === "投递")?.click(); return true`)
	where, _ := t.eval(`for (let i = 0; i < 60; i++) { if (location.hash.startsWith("#/applications/")) break; await new Promise((r) => setTimeout(r, 250)); } return location.hash`)
	toApp, _ := t.eval(`for (let i = 0; i < 40; i++) { if ([...document.querySelectorAll("button")].some((b) => b.innerText.trim() === "网申")) return true; await new Promise((r) => setTimeout(r, 250)); } return false`)
	t.note("岗位页点「投递」：跳到 %v，草稿投递出现「网申」按钮 %v", where, toApp)
	t.shoot("38-apply-from-job")

	_, _ = t.eval(`location.hash = "#/settings/automation"; return true`)
	auto := t.waitText("始终人工处理", 10*time.Second)
	t.note("设置 · 自动化：%v", auto)
	t.shoot("37-settings-automation")
}
