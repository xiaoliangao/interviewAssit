package main

// 第 12 步的端到端自检：设置 · 连接 GitHub（小提示、令牌）→ 资料 · 从 GitHub 导入：默认不勾、组织仓库先提醒、
// 同步、报价确认后提取 → 草稿（每条带出处、本人提交占比）→ 数字没找到出处的待处理卡片 → 添加进经历库。
// 用本机假 GitHub 接口（internal/github/fakegh）和假模型（scripts/fake_model/github.py），不碰真站。

import (
	"context"
	"database/sql"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/egoist/mygo"
)

// demoGitHubToken 是自检用的占位令牌，假接口只认格式不认值；demo-check.sh 会检查它没出现在发给模型的请求里。
const demoGitHubToken = "github_pat_fake_step12_fixture"

func runGitHubDemo(ctx context.Context, win *mygo.Window, t demoTools) {
	num := func(query string, args ...any) int64 {
		var n sql.NullInt64
		_ = appCore.DB.ReadTx(ctx, func(tx *sql.Tx) error { return tx.QueryRowContext(ctx, query, args...).Scan(&n) })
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
	clickLabel := func(label string) bool {
		ok, _ := t.eval(`const b = document.querySelector(` + strconv.Quote(`[aria-label="`+label+`"]`) + `); b?.click(); return !!b`)
		return ok == true
	}
	has := func(text string) bool {
		ok, _ := t.eval(`return document.body.innerText.includes(` + strconv.Quote(text) + `)`)
		return ok == true
	}

	t.note("## GitHub（第 12 步，原型 r6-settings-github、f-settings-github-tip、r6-profile-github）")

	// 1. 设置 · 连接：令牌旁的小提示（GH-09）、密码框、连接（GH-01）
	visit("#/settings/connections")
	form := t.waitText("访问令牌", 5*time.Second)
	password, _ := t.eval(`return document.querySelector('input[type="password"][aria-label="访问令牌"]') !== null`)
	clickLabel("生成 GitHub 访问令牌")
	tip := t.waitText("Fine-grained tokens", 2*time.Second) && has("组织名下的仓库可能需要组织管理员批准") && has("2026-11-29")
	t.shoot("57-settings-github-tip")
	_, _ = t.eval(`document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true })); return true`)
	_, _ = t.eval(`const i = document.querySelector('input[aria-label="访问令牌"]');
Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(i, ` + strconv.Quote(demoGitHubToken) + `);
i.dispatchEvent(new Event("input", { bubbles: true })); return true`)
	click("form", "连接")
	connected := t.waitText("已连接", 10*time.Second) && t.waitText("username", 2*time.Second)
	// 令牌只在 0600 的密钥文件里：不进数据库
	inSecrets := false
	if values, err := appCore.Secrets.Read(); err == nil {
		_, inSecrets = values["github.token"]
	}
	inDB := num(`SELECT (SELECT count(*) FROM settings WHERE value LIKE ?) + (SELECT count(*) FROM github_repos WHERE meta LIKE ?)`,
		"%"+demoGitHubToken+"%", "%"+demoGitHubToken+"%")
	t.shoot("58-settings-github")
	t.note("设置 · 连接：令牌是密码框 %v（表单 %v）；小提示五步、组织审批和核对日期 %v；连接后显示「已连接」和登录名 %v；令牌在密钥文件 %v、数据库里出现 %d 次",
		password == true, form, tip, connected, inSecrets, inDB)

	// 2. 资料 · 从 GitHub 导入：第一次进来拉列表，默认都不勾（GH-02）
	visit("#/profile/github")
	listed := t.waitText("campus-market", 10*time.Second)
	selected := num(`SELECT count(*) FROM github_repos WHERE selected = 1`)
	t.shoot("59-github-repos")

	// 3. 组织仓库先提醒（GH-04）：取消后仍不勾
	clickLabel("选用 order-service")
	warned := t.waitText("保密协议", 5*time.Second)
	t.shoot("60-github-company")
	click(`[role="dialog"]`, "取消")
	time.Sleep(500 * time.Millisecond)
	orgSelected := num(`SELECT selected FROM github_repos WHERE full_name = 'acme-corp/order-service'`)
	t.note("仓库列表出现 %v，默认勾选 %d 个；勾组织仓库先提醒「可能含公司代码」%v，取消后仍未勾选 %v",
		listed, selected, warned, orgSelected == 0)

	// 4. 勾选 campus-market → 同步（GH-08）→ 报价（COST-10）→ 提取
	campus := num(`SELECT id FROM github_repos WHERE full_name = 'username/campus-market'`)
	if campus == 0 {
		t.note("没有 campus-market，跳过后面")
		return
	}
	clickLabel("选用 campus-market")
	visit("#/profile/github/" + strconv.FormatInt(campus, 10))
	t.waitText("尚未同步", 5*time.Second)
	click("main", "同步")
	synced := until(30*time.Second, func() bool {
		return num(`SELECT count(*) FROM github_repos WHERE id = ? AND synced_at IS NOT NULL`, campus) == 1
	}) && t.waitText("提取要点", 5*time.Second)
	click("main", "提取要点")
	quoted := t.waitText("预计花费", 10*time.Second)
	price, _ := t.eval(`return [...document.querySelectorAll('[role="dialog"] dd')].map((d) => d.innerText).join(" | ")`)
	t.shoot("61-github-estimate")
	started := click(`[role="dialog"]`, "开始")
	drafted := until(90*time.Second, func() bool {
		d, err := appCore.GitHub.Draft(ctx, campus)
		return err == nil && d != nil
	})
	shown := t.waitText("提取的要点", 10*time.Second) && t.waitText("与资料核对", 2*time.Second)
	sources := has("README · 功能") && has("提交 a3f9c1e") && has("cache/item.go")
	share := has("本人提交占")
	missing := has("在仓库中未找到出处")
	t.shoot("62-github-draft")
	t.note("勾选后同步 %v；点「提取要点」先报价 %v（%v），确认开始 %v；草稿生成 %v、页面显示 %v；出处「README · 功能」「提交 a3f9c1e」「cache/item.go」%v；本人提交占比 %v；未找到出处的数字 %v",
		synced, quoted, price, started, drafted, shown, sources, share, missing)

	// 5. 数字没找到出处 → 待处理卡片
	card := num(`SELECT id FROM proposals WHERE kind = 'github.unbacked' AND status = 'pending' ORDER BY id DESC LIMIT 1`)
	cardShown := false
	if card > 0 {
		visit("#/inbox/" + strconv.FormatInt(card, 10))
		cardShown = t.waitText("未找到出处", 5*time.Second) && has("2000")
		t.shoot("63-inbox-github")
	}
	t.note("待处理卡片 #%d：显示要点和没找到出处的数字 %v", card, cardShown)

	// 6. 添加进经历库：勾选的要点写成已确认、带 GitHub 出处
	visit("#/profile/github/" + strconv.FormatInt(campus, 10))
	t.waitText("提取的要点", 5*time.Second)
	added, _ := t.eval(`const b = [...document.querySelectorAll("button")].find((b) => /^添加 \d+ 条$/.test(b.innerText.trim()) && !b.disabled); b?.click(); return b ? b.innerText.trim() : ""`)
	stored := until(10*time.Second, func() bool {
		return num(`SELECT count(DISTINCT c.id) FROM claims c JOIN claim_sources s ON s.claim_id = c.id
WHERE c.status = 'confirmed' AND s.kind = 'github' AND c.code NOT LIKE 'pending:%'`) >= 2
	})
	onProfile := t.waitText("经历", 5*time.Second)
	t.shoot("64-profile-after-github")

	// 7. 发出去的请求：有密钥占位符；令牌、.env 内容、提交邮箱、夹具里的假密钥都不出现（demo-check.sh 另外扫一遍）
	raw, _ := os.ReadFile(filepath.Join(demoCheckDir, "requests.jsonl"))
	body := string(raw)
	t.note("点「%v」后经历库里带 GitHub 出处的要点 ≥ 2：%v，回到经历页 %v；请求里有「[密钥:」占位 %v，令牌 %v、.env 内容 %v、提交邮箱 %v",
		added, stored, onProfile, strings.Contains(body, "[密钥:"), strings.Contains(body, demoGitHubToken),
		strings.Contains(body, "env-file-content-must-never-be-sent"), strings.Contains(body, "canary@example.invalid"))
}
