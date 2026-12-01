package main

// 第 13 步（方案调整，11-30）的端到端自检：选日期浮层（原型 r5/components）；设置 · 连接里填 Jev 密钥（ADJ-01）、
// 设置 · 自动化的网申级别 3（APP-23、ADJ-06）；实时语音快慢脑（ADJ-11～14）经前端绑定跑一场：
// 假实时接口（internal/voice/fakert）当快嘴，假模型（scripts/fake_model/interview.py）当主考官。
// 网申的 Jev 小决定和提交闸门在 internal/applier 的夹具流程测试里跑（TestAutomaticSubmissionFixture），这里不重复。

import (
	"context"
	"database/sql"
	"encoding/json"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/egoist/mygo"
)

// demoJevKey 是自检用的占位密钥；demo-check.sh 检查它没出现在请求记录里。
const demoJevKey = "jev_fake_step13_fixture"

func runAdjustDemo(ctx context.Context, win *mygo.Window, t demoTools) {
	num := func(query string, args ...any) int64 {
		var n sql.NullInt64
		_ = appCore.DB.ReadTx(ctx, func(tx *sql.Tx) error { return tx.QueryRowContext(ctx, query, args...).Scan(&n) })
		return n.Int64
	}
	visit := func(hash string) {
		_, _ = t.eval(`location.hash = ` + strconv.Quote(hash) + `; await new Promise((r) => setTimeout(r, 900)); return true`)
	}
	has := func(text string) bool {
		ok, _ := t.eval(`return document.body.innerText.includes(` + strconv.Quote(text) + `)`)
		return ok == true
	}

	t.note("## 方案调整（第 13 步，验收 ADJ-01～15）")

	// 0. 设置 · 外观（11-30 改）：颜色和位置分开。加两个色点、各选一个颜色，把第二个往左拖，颜色不变；颗粒调到 60%
	visit("#/settings/appearance")
	t.waitText("外观", 3*time.Second)
	theme, _ := t.eval(`const q = (s) => document.querySelector(s);
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const key = (el, k, shift) => el.dispatchEvent(new KeyboardEvent("keydown", { key: k, shiftKey: !!shift, bubbles: true }));
q('[aria-label="加一个色点"]').click(); await pause(150);
q('[role="radio"][aria-label="蓝"]').click(); await pause(150);
q('[aria-label="加一个色点"]').click(); await pause(150);
q('[role="radio"][aria-label="粉"]').click(); await pause(150);
const p2 = q('[aria-label="色点 2"]');
const before = p2.style.background;
p2.focus(); for (let i = 0; i < 3; i++) { key(p2, "ArrowLeft", true); await pause(60); }
key(p2, "ArrowDown", true); await pause(200);
const dial = q('[aria-label="颗粒"]');
dial.focus(); for (let i = 0; i < 12; i++) { key(dial, "ArrowUp"); await pause(30); }
await pause(400);
return JSON.stringify({ before, after: p2.style.background, left: p2.style.left, top: p2.style.top });`)
	t.shoot("64-settings-appearance")
	_, _ = t.eval(`document.querySelector('[aria-label="自定义颜色"]').click(); await new Promise((r) => setTimeout(r, 400)); return true`)
	t.shoot("64b-appearance-custom")
	_, _ = t.eval(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); return true`)
	visit("#/jobs")
	t.shoot("64c-appearance-window")
	// 恢复默认（没有色点），后面的截图照旧
	visit("#/settings/appearance")
	_, _ = t.eval(`document.querySelector('[aria-label="恢复默认颜色"]').click(); await new Promise((r) => setTimeout(r, 300)); return true`)
	t.note("设置 · 外观：选色后拖动色点，颜色不变（拖前 / 拖后 / 位置）%v", theme)

	// 设置 · 花费（11-30 按你给的样子改成看板）、数据与备份
	visit("#/settings/spending")
	spending := t.waitText("本月", 5*time.Second)
	t.shoot("68-settings-spending")
	visit("#/settings/data")
	data := t.waitText("立即备份", 5*time.Second)
	t.shoot("69-settings-data")
	t.note("设置 · 花费页出来 %v；数据与备份页出来 %v", spending, data)

	// 设置 · 通知（11-30 加）：关掉「日程提醒」再打开
	visit("#/settings/notifications")
	t.waitText("系统通知", 5*time.Second)
	notify, _ := t.eval(`const sw = document.querySelector('[aria-label="日程提醒"]');
sw.click(); await new Promise((r) => setTimeout(r, 400));
const off = await globalThis.mygo.call("Notices.Settings");
sw.click(); await new Promise((r) => setTimeout(r, 400));
const on = await globalThis.mygo.call("Notices.Settings");
return JSON.stringify({ afterOff: off.reminder, afterOn: on.reminder, others: off.hr_reply && off.contact_request && off.tray_dot });`)
	t.shoot("70-settings-notifications")
	t.note("设置 · 通知：关掉日程提醒后 / 再打开后 / 其他开关不受影响 %v", notify)

	// 侧栏收成图标列：窗口按钮、「显示侧栏」、搜索框在同一条工具栏上（11-30 改）
	visit("#/settings/models")
	_, _ = t.eval(`document.querySelector('[aria-label="隐藏侧栏"]')?.click(); await new Promise((r) => setTimeout(r, 500)); return true`)
	t.shoot("71-rail-header")
	_, _ = t.eval(`document.querySelector('[aria-label="显示侧栏"]')?.click(); await new Promise((r) => setTimeout(r, 500)); return true`)

	// 1. 选日期：日程 · 添加，点日期字段弹出浮层；今天描边、选中墨色底，方向键移动
	visit("#/agenda")
	_, _ = t.eval(`[...document.querySelectorAll("button")].find((b) => b.innerText.trim() === "添加")?.click(); return true`)
	t.waitText("日期", 3*time.Second)
	_, _ = t.eval(`document.querySelector('button[aria-label="日期"]')?.click(); return true`)
	opened := t.waitText(time.Now().Format("2006 年 1 月"), 3*time.Second)
	_, _ = t.eval(`document.querySelector('[role="grid"]')?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })); return true`)
	time.Sleep(300 * time.Millisecond)
	marks, _ := t.eval(`const today = document.querySelector('[role="gridcell"][aria-current="date"] i');
const sel = document.querySelector('[role="gridcell"][aria-selected="true"] i');
// 今天正好是选中的那天时只显示选中的墨色底（不叠描边）；描边看「今天」不是选中日的情况
const ring = today && today !== sel ? getComputedStyle(today).boxShadow !== "none" : "今天即选中日";
return JSON.stringify({ today: ring, selected: !!sel && getComputedStyle(sel).backgroundColor });`)
	t.shoot("65-date-picker")
	_, _ = t.eval(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); return true`)
	t.note("日程 · 添加的日期字段弹出选日期浮层 %v；今天描边、选中底色 %v", opened, marks)
	_, _ = t.eval(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); return true`)

	// 2. 设置 · 连接：Jev 密钥（密码框、小提示、保存后显示末四位）
	visit("#/settings/connections")
	form := t.waitText("网申中的选项判断与提交闸门", 5*time.Second)
	password, _ := t.eval(`return document.querySelector('input[type="password"][aria-label="Jev 密钥"]') !== null`)
	_, _ = t.eval(`const i = document.querySelector('input[aria-label="Jev 密钥"]');
Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(i, ` + strconv.Quote(demoJevKey) + `);
i.dispatchEvent(new Event("input", { bubbles: true }));
await new Promise((r) => setTimeout(r, 100));
[...i.form.querySelectorAll("button")].find((b) => b.innerText.trim() === "保存")?.click(); return true`)
	saved := t.waitText("已配置", 5*time.Second) && has("••••ture")
	inSecrets := false
	if values, err := appCore.Secrets.Read(); err == nil {
		_, inSecrets = values["jev"]
	}
	inDB := num(`SELECT count(*) FROM settings WHERE value LIKE ?`, "%"+demoJevKey+"%")
	t.shoot("66-settings-jev")
	t.note("设置 · 连接：Jev 表单 %v、密码框 %v；保存后显示「已配置」和末四位 %v；密钥在密钥文件 %v、数据库里出现 %d 次",
		form, password == true, saved, inSecrets, inDB)

	// 3. 设置 · 自动化：网申可选「有把握时提交」（级别 3），没有级别 2
	visit("#/settings/automation")
	t.waitText("有把握时提交", 5*time.Second)
	_, _ = t.eval(`[...document.querySelectorAll('[role="radio"]')].find((b) => b.innerText.trim() === "有把握时提交" && !b.disabled)?.click(); return true`)
	level3 := false
	for range 20 {
		if levels, err := appCore.Applications.Automation(ctx); err == nil && levels.Apply == 3 {
			level3 = true
			break
		}
		time.Sleep(200 * time.Millisecond)
	}
	t.shoot("67-settings-automation")
	// 恢复级别 1，后面的网申自检按停在提交前走
	if levels, err := appCore.Applications.Automation(ctx); err == nil && levels.Apply == 3 {
		levels.Apply = 1
		_ = appCore.Applications.SetAutomation(ctx, levels)
	}
	t.note("设置 · 自动化：网申选「有把握时提交」后级别为 3 %v（之后恢复为 1）", level3)

	// 4. 实时语音快慢脑：经绑定开一场，推约 1.2 秒静音 PCM，假快嘴转写出一段回答 → 过渡语 → 主考官提纲 → 注入后提问
	app := num(`SELECT a.id FROM applications a JOIN jobs j ON j.id = a.job_id JOIN companies c ON c.id = j.company_id
WHERE c.name = '字节跳动' ORDER BY a.id DESC LIMIT 1`)
	if app == 0 {
		t.note("没有字节跳动的投递，跳过实时语音")
		return
	}
	_, _ = t.eval(`globalThis.__voice = []; for (const name of ["voice:ready", "voice:transcript", "voice:examine", "voice:timing", "voice:error", "voice:ended"]) globalThis.mygo.on(name, (e) => globalThis.__voice.push([name, e])); return true`)
	started, err := t.eval(`const call = globalThis.mygo.call;
const est = await call("Voice.Prepare", { applicationId: ` + strconv.FormatInt(app, 10) + ` });
const st = await call("Voice.StartPrepared", est.interviewId, "ready");
globalThis.__voiceSession = st.sessionId;
const frame = btoa(String.fromCharCode(...new Uint8Array(3200)));
await new Promise((r) => setTimeout(r, 1500));
for (let i = 0; i < 12; i++) { await call("Voice.PushAudio", st.sessionId, frame); await new Promise((r) => setTimeout(r, 100)); }
return JSON.stringify({ interview: est.interviewId, state: st.state, known: est.realtimePriceKnown, total: est.totalMicroCny });`)
	if err != nil {
		t.note("实时语音没开起来：%v", err)
		return
	}
	var start struct {
		Interview int64  `json:"interview"`
		State     string `json:"state"`
		Known     bool   `json:"known"`
		Total     int64  `json:"total"`
	}
	_ = json.Unmarshal([]byte(started.(string)), &start)
	// 等主考官的提纲注入快嘴（假模型的第一份提纲是「QPS 是怎么测的？」）
	logPath := filepath.Join(demoCheckDir, "realtime.jsonl")
	injected := false
	for range 60 {
		if raw, err := os.ReadFile(logPath); err == nil && strings.Contains(string(raw), "QPS 是怎么测的") {
			injected = true
			break
		}
		time.Sleep(500 * time.Millisecond)
	}
	time.Sleep(2 * time.Second)
	seen, _ := t.eval(`const kinds = {}; for (const [n, e] of globalThis.__voice) { const k = n === "voice:examine" ? n + ":" + e.state : n === "voice:transcript" ? n + ":" + e.who + (e.final ? ":final" : "") : n; kinds[k] = (kinds[k] || 0) + 1; }
const timing = globalThis.__voice.filter(([n]) => n === "voice:timing").map(([, e]) => e.transitionFirstMs && e.saidDoneMs ? e.transitionFirstMs - e.saidDoneMs : null).filter((x) => x !== null);
return JSON.stringify({ kinds, timing });`)
	_, _ = t.eval(`await globalThis.mygo.call("Voice.Stop", globalThis.__voiceSession); return true`)
	ended := false
	for range 40 {
		if ok, _ := t.eval(`return globalThis.__voice.some(([n]) => n === "voice:ended")`); ok == true {
			ended = true
			break
		}
		time.Sleep(250 * time.Millisecond)
	}
	updates, keyInLog := 0, false
	if raw, err := os.ReadFile(logPath); err == nil {
		updates = strings.Count(string(raw), `"session.update"`)
		keyInLog = strings.Contains(string(raw), "sk-") || strings.Contains(string(raw), demoJevKey)
	}
	usage := num(`SELECT count(*) FROM usage WHERE provider = 'bailian'`)
	t.note("实时语音：开场报价单价已知 %v、预计 %d 微元；开语音 %q；主考官提纲经 session.update 注入快嘴 %v（共 %d 次）；事件 %v；停止后收尾 %v；百炼用量记账 %d 行；指令记录里出现密钥 %v",
		start.Known, start.Total, start.State, injected, updates, seen, ended, usage, keyInLog)
}
