package main

// 第 7 步的端到端自检（setup，SET-01～03、08）：一次性数据目录第一次打开时走三步。
// 模型（已经前端绑定配好）→ 经历：用 Typst 排一份带金丝雀的旧简历 PDF，导入（隐藏页面里 pdf.js 读文字），
// 假模型按原文切分，其中一条故意改写过，应当被丢掉；指着第三条时左边那句加深；勾掉一条再确认 →
// 目标：填岗位方向和校招字段，完成后进 App。假模型收到的请求最后由 demo-check.sh 扫金丝雀。

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"cv/internal/resume"

	"github.com/egoist/mygo"
)

// demoResume 是导入用的旧简历原文。假模型（scripts/fake-model.py）按这里的句子原样切分。
const demoResume = `金丝雀甲
199 0000 0001 · canary@example.invalid

教育经历
北京邮电大学 计算机科学与技术 本科 2023.09–2027.06

实习经历
美团 后端开发实习生 2025.07–2025.10
· 参与订单服务读写分离改造，实现读写路由与主从延迟下的读一致性兜底
· 用 Kafka 做下单削峰，高峰期下单接口不再超时
· 用 JMeter 阶梯压测下单接口，定位库存扣减的行锁竞争，峰值吞吐从 1.2k QPS 提到 4k QPS

项目经历
校园二手交易平台 Go / Gin / MySQL / Redis 2024
· 商品搜索与下单服务，Redis 缓存热门商品，服务日活 2000 的校园用户
分布式 KV 存储（课程设计） Go / Raft 2024
· 实现 Raft 选主与日志复制

获奖
ACM-ICPC 区域赛铜牌 2023`

func runSetupDemo(ctx context.Context, t demoTools) bool {
	t.note("## 第一次打开（第 7 步）")
	onModel := t.waitText("下一步", 5*time.Second)
	t.shoot("0a-onboarding-model")
	_, _ = t.eval(`[...document.querySelectorAll("button")].find((b) => b.textContent === "下一步")?.click(); return true`)
	onExperience := t.waitText("导入简历", 5*time.Second)
	t.shoot("0b-onboarding-experience")
	t.note("三步：模型 %v → 经历 %v", onModel, onExperience)

	pdf, err := demoResumePDF(ctx)
	if err != nil {
		t.note("排旧简历 PDF 失败：%v", err)
		return false
	}
	im, err := checkCore.Intake.ImportFile(ctx, pdf)
	if err != nil {
		t.note("导入失败：%v", err)
		return false
	}
	review := t.waitText("从简历中提取", 60*time.Second)
	view, _ := checkCore.Intake.Get(ctx, im.ID)
	claims := 0
	for _, x := range view.Draft.Experiences {
		claims += len(x.Claims)
	}
	t.note("导入 PDF：切分完成 %v，状态 %s，条目 %d，与原文不符丢掉 %d 条，需要填姓名 %v", review, view.Status, claims, view.Dropped, view.NeedsName)

	// 指着第三条（压测）：左边对应的句子换成加深的底色并滚到眼前
	hover, _ := t.eval(`const rows = [...document.querySelectorAll('[role="checkbox"]')];
rows[2]?.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
await new Promise((r) => setTimeout(r, 400));
const mark = document.querySelector("mark.bg-mark");
return mark ? mark.textContent : ""`)
	t.note("指着第三条，左边加深的是：%v", hover)
	t.shoot("0c-onboarding-review")

	// 勾掉第二条（Kafka），确认
	_, _ = t.eval(`document.querySelectorAll('[role="checkbox"]')[1].click(); await new Promise((r) => setTimeout(r, 400)); return true`)
	label, _ := t.eval(`return [...document.querySelectorAll("button")].find((b) => b.textContent.startsWith("确认"))?.textContent ?? ""`)
	_, _ = t.eval(`[...document.querySelectorAll("button")].find((b) => b.textContent.startsWith("确认")).click(); return true`)
	onTarget := t.waitText("求职类型", 10*time.Second)
	exps, _ := checkCore.Profile.Experiences(ctx)
	kept, kafka := 0, false
	for _, x := range exps {
		for _, c := range x.Claims {
			kept++
			kafka = kafka || strings.Contains(c.Text, "Kafka")
		}
	}
	reg, _ := checkCore.Profile.RegistryFields(ctx)
	var regSet []string
	for _, e := range reg {
		if e.Set {
			regSet = append(regSet, e.Key+"="+e.Display)
		}
	}
	t.note("按钮「%v」；确认后经历库 %d 条，勾掉的 Kafka 那条入库了：%v；登记库：%s", label, kept, kafka, strings.Join(regSet, "，"))
	t.shoot("0d-onboarding-target")

	// 目标：后端开发 · 校招，填几个字段后完成
	_, err = t.eval(`const set = (el, v) => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(el, v);
  el.dispatchEvent(new Event("input", { bubbles: true }));
};
const row = (label) => [...document.querySelectorAll("dt")].find((d) => d.textContent.trim() === label)?.nextElementSibling;
set(row("岗位方向").querySelector("input"), "后端开发");
await new Promise((r) => setTimeout(r, 100));
// 城市是 BOSS 式的选项面板（12-02）：点开，在「热门城市」里点北京、上海，Esc 关掉
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const cell = (sel, test) => [...document.querySelectorAll(sel)].find(test);
row("城市").querySelector("button").click();
await wait(300);
for (const city of ["北京", "上海"]) {
  cell('[role="option"]', (b) => b.textContent === city).click();
  await wait(100);
}
document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
await wait(300);
const salary = row("期望月薪").querySelectorAll("input");
set(salary[0], "25"); set(salary[1], "30");
set(row("届次").querySelector("input"), "2027");
// 到岗时间是选日期浮层：点标题换到月份，翻到 2027 年，点 7 月，再点 1 日
row("到岗时间").querySelector("button").click();
await wait(300);
cell("button", (b) => (b.getAttribute("aria-label") ?? "").endsWith("换月份")).click();
await wait(150);
for (let i = 0; i < 10; i++) {
  const year = Number(cell("button", (b) => (b.getAttribute("aria-label") ?? "").endsWith("换年份")).textContent.slice(0, 4));
  if (year === 2027) break;
  document.querySelector(year < 2027 ? 'button[aria-label="下一年"]' : 'button[aria-label="上一年"]').click();
  await wait(150);
}
cell('[role="gridcell"]', (b) => b.textContent === "7 月").click();
await wait(150);
cell('[role="gridcell"]', (b) => (b.getAttribute("aria-label") ?? "").startsWith("7 月 1 日")).click();
await wait(200);
row("接受调剂").querySelectorAll("button")[0].click();
await new Promise((r) => setTimeout(r, 200));
return true`)
	if err != nil {
		t.note("填目标失败：%v", err)
	}
	t.shoot("0e-onboarding-target-filled")
	_, _ = t.eval(`[...document.querySelectorAll("button")].find((b) => b.textContent === "完成").click(); return true`)
	inApp := false
	for range 50 {
		if ok, _ := t.eval(`return !!document.querySelector("aside")`); ok == true {
			inApp = true
			break
		}
		time.Sleep(100 * time.Millisecond)
	}
	targets, _ := checkCore.Profile.Targets(ctx)
	if len(targets) > 0 {
		t.note("目标页：%v；完成后进 App：%v；方向「%s」%s，字段 %v，简历母版 #%d", onTarget, inApp, targets[0].Name, targets[0].JobType, targets[0].Prefs, targets[0].MasterID)
	} else {
		t.note("目标页：%v；没有建成方向", onTarget)
	}
	return inApp
}

// runProfileDemo 在资料页截四个分页，和原型 r4-profile、r8-profile-target 对照；再建一个实习方向，用 ⌃N（它的创建序号）切过去。
func runProfileDemo(ctx context.Context, t demoTools) {
	t.note("## 资料（第 7 步）")
	exps, _ := checkCore.Profile.Experiences(ctx)
	var press int64
	for _, x := range exps {
		for _, c := range x.Claims {
			if strings.Contains(c.Text, "JMeter") {
				press = c.ID
			}
		}
	}
	_, _ = t.eval(`location.hash = "#/profile/experience/` + strconv.FormatInt(press, 10) + `"; return true`)
	ok := t.waitText("尚无出处", 5*time.Second)
	t.note("经历：压测那条数字没有出处，详情里出朱红提示：%v", ok)
	t.shoot("19-profile-experience")

	intern, err := checkCore.Profile.CreateTarget(ctx, "算法工程师", "intern")
	if err != nil {
		t.note("建实习方向失败：%v", err)
	}
	_, _ = t.eval(`location.hash = "#/profile/target"; return true`)
	t.waitText("算法工程师", 5*time.Second)
	_, _ = t.eval(`const b = document.querySelector("aside button[aria-haspopup]");
b?.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, pointerType: "mouse" }));
await new Promise((r) => setTimeout(r, 400)); return true`)
	t.shoot("20-profile-target")
	// ⌃N 按创建顺序切方向（SET-06）；前面的能力场景也会建方向，所以按实习方向的实际位置按键（12-01 改）
	key := 0
	if all, err := checkCore.Profile.Targets(ctx); err == nil {
		for i, x := range all {
			if x.ID == intern.ID {
				key = i + 1
			}
		}
	}
	_, _ = t.eval(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); await new Promise((r) => setTimeout(r, 200));
window.dispatchEvent(new KeyboardEvent("keydown", { key: "` + strconv.Itoa(key) + `", ctrlKey: true })); await new Promise((r) => setTimeout(r, 600)); return true`)
	cur, _ := checkCore.Profile.CurrentTarget(ctx)
	switched := t.waitText("算法工程师", 2*time.Second)
	t.note("目标：⌃%d 切到实习方向 %v（当前 #%d，实习方向 #%d）；实习方向有自己的母版 #%d", key, cur == intern.ID && switched && key > 0, cur, intern.ID, intern.MasterID)

	_, _ = t.eval(`location.hash = "#/profile/registry"; return true`)
	masked := t.waitText("199 **** 0001", 5*time.Second)
	t.note("登记：手机打码显示 %v", masked)
	t.shoot("21-profile-registry")

	_, _ = t.eval(`location.hash = "#/profile/attachments"; return true`)
	t.waitText("简历", 3*time.Second)
	t.shoot("22-profile-attachments")
}

// demoResumePDF 用 App 自带的 Typst 把 demoResume 排成 PDF（每行一段），放在一次性目录里。
func demoResumePDF(ctx context.Context) (string, error) {
	resources, err := mygo.App.Path(mygo.PathResources)
	if err != nil {
		return "", err
	}
	dir := filepath.Join(demoCheckDir, "resume")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return "", err
	}
	var src strings.Builder
	src.WriteString("#set page(paper: \"a4\", margin: 2cm)\n#set text(font: \"Hiragino Sans GB\", size: 10pt)\n#set par(spacing: 0.6em)\n")
	for line := range strings.Lines(demoResume) {
		line = strings.TrimRight(line, "\n")
		if line == "" {
			src.WriteString("#v(0.6em)\n")
			continue
		}
		src.WriteString("#\"" + strings.ReplaceAll(line, "\"", "\\\"") + "\"\n\n")
	}
	typ := filepath.Join(dir, "简历_2025.typ")
	pdf := filepath.Join(dir, "简历_2025.pdf")
	if err := os.WriteFile(typ, []byte(src.String()), 0o600); err != nil {
		return "", err
	}
	cmd := exec.CommandContext(ctx, resume.ResourceTypst(resources), "compile",
		"--font-path", "/System/Library/Fonts", typ, pdf)
	if out, err := cmd.CombinedOutput(); err != nil {
		return "", fmt.Errorf("%v：%s", err, strings.TrimSpace(string(out)))
	}
	return pdf, nil
}
