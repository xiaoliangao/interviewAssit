package main

// 第 10、11 步的端到端自检：截图识别 → 面试邀请卡片 → 日程 → 备面简报 → 面试护盾与速记 → 面经 →
// 文字模拟面试与复盘 → 语音报价（静态）→ Offer 抽取、对比与收尾 → 进度页。
// 都用假模型（scripts/fake_model/*.py）和本机测试站，不碰真实网站；每步截图，对照原型。

import (
	"context"
	"database/sql"
	"strconv"
	"strings"
	"time"

	"github.com/egoist/mygo"

	"cv/internal/apply"
	"cv/internal/followup"
)

func runFollowupDemo(ctx context.Context, win *mygo.Window, t demoTools) {
	num := func(query string, args ...any) int64 {
		var n sql.NullInt64
		_ = checkCore.DB.ReadTx(ctx, func(tx *sql.Tx) error { return tx.QueryRowContext(ctx, query, args...).Scan(&n) })
		return n.Int64
	}
	until := func(within time.Duration, ok func() bool) bool {
		deadline := time.Now().Add(within)
		for time.Now().Before(deadline) {
			if ok() {
				return true
			}
			time.Sleep(300 * time.Millisecond)
		}
		return false
	}
	visit := func(hash string) {
		_, _ = t.eval(`location.hash = ` + strconv.Quote(hash) + `; await new Promise((r) => setTimeout(r, 900)); return true`)
	}
	click := func(scope, text string) bool {
		ok, _ := t.eval(`const b = [...document.querySelectorAll(` + strconv.Quote(scope+" button") + `)].find((b) => b.innerText.trim() === ` + strconv.Quote(text) + ` && !b.disabled);
b?.click(); return !!b`)
		return ok == true
	}
	id := func(n int64) string { return strconv.FormatInt(n, 10) }

	t.note("## 进度与日程（第 10 步，原型 r6-settings-github、r8-inbox-invite、r12/agenda、r10-shield、r10-recap）")
	app := num(`SELECT a.id FROM applications a JOIN jobs j ON j.id = a.job_id JOIN companies c ON c.id = j.company_id
WHERE c.name = '字节跳动' ORDER BY a.id DESC LIMIT 1`)
	if app == 0 {
		t.note("没有字节跳动的投递，跳过第 10、11 步")
		return
	}
	if err := checkCore.Applications.UpdateStatus(ctx, app, apply.StatusApplied, "", time.Now().Add(-72*time.Hour).UnixMilli()); err != nil {
		t.note("把字节跳动的投递改成已投递失败：%v", err)
	}
	conversation := num(`SELECT max(id) FROM conversations`)

	// 设置 · 隐私：还没有邮箱时直接是添加表单；授权码是密码框
	visit("#/settings/privacy")
	form := t.waitText("授权码", 5*time.Second)
	password, _ := t.eval(`return document.querySelector('input[type="password"][aria-label="授权码"]') !== null`)
	t.shoot("40-settings-mail")
	// 本机截图识别：识别这一页的截图（PRG-16，只在本机，不记识别出的文字）
	shot, _ := win.CapturePage()
	recognized, ocrErr := checkCore.shell.ocr.recognizeText(shot)
	t.note("设置 · 隐私：邮箱表单 %v、授权码是密码框 %v；本机识别这一页截图：%v（含「授权码」%v）",
		form, password, ocrErr == nil, strings.Contains(recognized, "授权码"))

	// 截图识别出的面试邀请 → 待处理卡片 → 确认
	invite := "字节跳动 后端开发工程师 一面邀请：12 月 3 日 14:00 视频面试，时长 1 小时，链接将于面试前一天发送。"
	card, err := checkCore.Progress.FromText(ctx, invite, conversation)
	if err != nil || card == 0 {
		t.note("截图文字识别成面试邀请失败：卡片 %d，%v", card, err)
		return
	}
	visit("#/inbox/" + id(card))
	shown := t.waitText("轮次", 10*time.Second) && t.waitText("视频", 2*time.Second)
	t.shoot("41-inbox-invite")
	confirmed := click("main", "确认")
	scheduled := until(30*time.Second, func() bool {
		return num(`SELECT count(*) FROM agenda_items WHERE kind = 'interview' AND application_id = ?`, app) > 0
	})
	agenda := num(`SELECT id FROM agenda_items WHERE kind = 'interview' AND application_id = ? ORDER BY id DESC LIMIT 1`, app)
	real := num(`SELECT id FROM interviews WHERE kind = 'real' AND application_id = ? ORDER BY id DESC LIMIT 1`, app)
	var status string
	_ = checkCore.DB.ReadTx(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, `SELECT status FROM applications WHERE id = ?`, app).Scan(&status)
	})
	t.note("面试邀请卡片：字段显示 %v；点「确认」%v → 进日程 %v（日程 #%d、面试 #%d），投递状态 %s", shown, confirmed, scheduled, agenda, real, status)

	// 日程：周视图选中这场面试，右侧详情有护盾开关和来源
	visit("#/agenda?item=" + id(agenda))
	detail := t.waitText("面试护盾", 8*time.Second)
	t.shoot("42-agenda-week")
	_, _ = t.eval(`[...document.querySelectorAll('[role="radio"]')].find((r) => r.innerText.trim() === "月")?.click(); await new Promise((r) => setTimeout(r, 500)); return true`)
	t.shoot("43-agenda-month")
	t.note("日程：详情出现面试护盾开关 %v", detail)

	// 备面简报：为这一轮生成
	if _, err := checkCore.Interview.EnqueueBrief(ctx, app, &real); err != nil {
		t.note("排备面简报失败：%v", err)
	}
	briefed := until(90*time.Second, func() bool { b, err := checkCore.Interview.Brief(ctx, app); return err == nil && b != nil })
	visit("#/interviews/brief/" + id(app) + "?interview=" + id(real))
	deep := t.waitText("最可能深挖", 10*time.Second)
	t.shoot("44-brief")
	t.note("## 备面简报（INT-01～07，原型 r8-interview-brief、r10-brief-consistency）\n简报生成 %v，页面出现「最可能深挖」%v", briefed, deep)

	// 面试护盾：把这场面试挪到现在，护盾打开；结束后弹 3 分钟速记
	now := time.Now()
	end := now.Add(time.Minute).UnixMilli()
	if err := checkCore.Progress.MoveAgenda(ctx, agenda, now.Add(-time.Second).UnixMilli(), &end); err != nil {
		t.note("改面试时间失败：%v", err)
	}
	_ = checkCore.Progress.TickShield(ctx)
	covered := t.waitText("面试护盾已开启", 10*time.Second)
	noAssistant, _ := t.eval(`return !document.querySelector('textarea[placeholder="消息"]')`)
	paused := until(3*time.Second, func() bool { s, _ := checkCore.Queue.Status(ctx); return s.PausedAll })
	t.shoot("45-shield")
	_ = checkCore.Progress.End(ctx)
	recap := t.waitText("被问到的问题", 10*time.Second)
	resumed := until(3*time.Second, func() bool { s, _ := checkCore.Queue.Status(ctx); return !s.PausedAll })
	t.shoot("46-recap")
	_, _ = t.eval(`const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set;
const ta = document.querySelectorAll('[role="dialog"] textarea');
set.call(ta[0], "订单服务读写分离怎么兜底\nKafka 削峰的消息丢失怎么处理"); ta[0].dispatchEvent(new Event("input", { bubbles: true }));
set.call(ta[2], "下一轮是交叉面"); ta[2].dispatchEvent(new Event("input", { bubbles: true }));
await new Promise((r) => setTimeout(r, 200)); return true`)
	click(`[role="dialog"]`, "保存")
	saved := until(5*time.Second, func() bool {
		r, err := checkCore.Interview.Recap(ctx, real)
		return err == nil && r != nil && len(r.Asked) == 2
	})
	t.note("## 面试护盾与速记（PRG-14、INT-17）\n护盾打开盖住窗口 %v、助手不出现 %v、后台暂停 %v；结束后弹速记 %v、后台恢复 %v、速记存进这场面试 %v",
		covered, noAssistant, paused, recap, resumed, saved)

	t.note("## 面经（第 11 步，原型 library-r4、library-q-r4）")
	if _, err := checkCore.Library.Refresh(ctx, app); err != nil {
		t.note("收集面经失败：%v", err)
	}
	collected := until(90*time.Second, func() bool {
		return num(`SELECT count(*) FROM tasks WHERE kind = 'library.collect'`) > 0 &&
			num(`SELECT count(*) FROM tasks WHERE kind = 'library.collect' AND state IN ('queued','running')`) == 0
	})
	question := num(`SELECT id FROM questions ORDER BY id LIMIT 1`)
	visit("#/library/" + id(app))
	frequent := t.waitText("高频问题", 10*time.Second)
	t.shoot("47-library")
	visit("#/library/" + id(app) + "/q/" + id(question))
	source := t.waitText("出处", 8*time.Second)
	t.shoot("48-library-q")
	t.note("面经收集完成 %v，题目 #%d；面经页「高频问题」%v，题目详情「出处」%v", collected, question, frequent, source)

	t.note("## 模拟面试（INT-13、14、19，原型 r11/interview-text、r4/review）")
	visit("#/interviews")
	listed := t.waitText("近期安排", 8*time.Second)
	t.shoot("49-interviews")
	mock, err := checkCore.Interview.Prepare(ctx, followup.MockOptions{ApplicationID: &app, Mode: "text"})
	if err != nil {
		t.note("准备模拟面试失败：%v", err)
	} else {
		ready := func() bool {
			ok, _ := t.eval(`const ta = document.querySelector('textarea[aria-label="回答"]'); return !!ta && !ta.disabled && !document.body.innerText.includes("正在准备问题")`)
			return ok == true
		}
		// 面试官在最后一轮之后收尾也算答完：输入框换成「面试官已结束本场」
		answeredTurn := func() bool {
			ended, _ := t.eval(`return document.body.innerText.includes("已结束本场")`)
			return ended == true || ready()
		}
		visit("#/interviews/mock/" + id(mock) + "?application=" + id(app))
		opened := until(60*time.Second, ready)
		answered := 0
		for _, answer := range []string{
			"订单服务做了读写分离，主从延迟时读主库兜底。",
			"压测用 JMeter 阶梯加压，瓶颈在库存行锁。",
			"改成分段库存后吞吐到 4k QPS。",
		} {
			_, _ = t.eval(`const ta = document.querySelector('textarea[aria-label="回答"]');
const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set;
set.call(ta, ` + strconv.Quote(answer) + `); ta.dispatchEvent(new Event("input", { bubbles: true }));
await new Promise((r) => setTimeout(r, 150)); document.querySelector('button[aria-label="提交"]')?.click(); return true`)
			time.Sleep(600 * time.Millisecond)
			if until(60*time.Second, answeredTurn) {
				answered++
			}
		}
		coverage, _ := t.eval(`return !!document.querySelector('aside[aria-label="经历覆盖"]')`)
		t.shoot("50-mock-text")
		click("", "结束")
		time.Sleep(300 * time.Millisecond)
		click("", "确认结束")
		reviewed := until(90*time.Second, func() bool { r, err := checkCore.Interview.Review(ctx, mock); return err == nil && r != nil })
		visit("#/interviews/review/" + id(mock))
		graded := t.waitText("回答", 10*time.Second)
		t.shoot("51-review")
		t.note("面试页「近期安排」%v；文字模拟：开场 %v、答完 %d/3 轮、右栏经历覆盖 %v；结束后复盘生成 %v、页面有评级 %v", listed, opened, answered, coverage, reviewed, graded)
	}

	// 语音模拟只截开场页（12-01 起不报价）：真的开始要麦克风和百炼 key
	visit("#/interviews/mock/new?mode=voice&application=" + id(app))
	ready := t.waitText("实时语音模拟面试", 60*time.Second)
	quoted, _ := t.eval(`return document.body.innerText.includes("预计花费")`)
	ready = ready && quoted != true
	t.shoot("52-voice-start")
	click("", "改用文字")
	t.note("语音模拟开场页出来且不报价 %v", ready)

	t.note("## Offer（PRG-18～21，原型 r7-offer、r7-offer-accept）")
	offerText := "字节跳动 后端开发工程师 Offer：月薪 26k × 15，签字费 3 万，公积金 12%，试用期 3 个月，请于 12 月 22 日前答复。"
	offerCard, err := checkCore.Progress.FromText(ctx, offerText, conversation)
	if err != nil || offerCard == 0 {
		t.note("截图文字识别成 Offer 失败：卡片 %d，%v", offerCard, err)
	} else {
		visit("#/inbox/" + id(offerCard))
		t.waitText("Offer", 10*time.Second)
		t.shoot("53-inbox-offer")
		click("main", "确认")
		extracted := until(90*time.Second, func() bool {
			return num(`SELECT count(*) FROM offers WHERE application_id = ?`, app) > 0 &&
				num(`SELECT count(*) FROM tasks WHERE kind LIKE 'offers.%' AND state IN ('queued','running')`) == 0
		})
		visit("#/offers")
		total := t.waitText("42", 15*time.Second)
		t.shoot("54-offers")
		click("main", "接受")
		drafted := t.waitText("确认接受", 90*time.Second)
		t.shoot("55-offer-accept")
		t.note("Offer 卡片确认后抽取完成 %v；对比页首年总包含「42」%v；点「接受」出收尾卡片 %v", extracted, total, drafted)
	}

	t.note("## 进度页（PRG-17～20，原型 r5-progress）")
	visit("#/progress")
	funnel := t.waitText("投递漏斗", 8*time.Second) && t.waitText("用量", 2*time.Second)
	t.shoot("56-progress")
	t.note("进度页出现投递漏斗和本月用量 %v", funnel)
}
