package main

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"time"

	"cv/internal/memory/ability"
	"cv/internal/profile"
	"cv/internal/profile/recommend"
)

const abilityDemoRelated = `[...document.querySelectorAll("main h2")].find(h => h.textContent === "相关方向")?.parentElement`

func (d *abilityDemo) recommend() error {
	if err := d.visit(fmt.Sprintf("#/profile/target/%d", d.targetID)); err != nil {
		return err
	}
	if err := d.wait("推荐模型提交「数据服务」的候选标签", 55*time.Second, func() (bool, error) {
		result, err := checkCore.Recommend.Read(d.ctx, d.targetID)
		return slices.ContainsFunc(result.Items, func(item recommend.Item) bool { return item.Name == "数据服务" }), err
	}); err != nil {
		return err
	}
	result, err := checkCore.Recommend.Read(d.ctx, d.targetID)
	if err != nil {
		return err
	}
	if len(result.Items) == 0 || len(result.Items) > 3 {
		return fmt.Errorf("相关方向返回 %d 条，预期 1～3 条", len(result.Items))
	}
	first := result.Items[0]
	if err := d.ui("相关方向显示模型候选和新建入口", fmt.Sprintf(`const related = %s;
const buttons = [...(related?.querySelectorAll("button") ?? [])].filter(b => b.textContent.trim() === "新建方向");
if (!related?.innerText.includes("数据服务 · 实习") || buttons.length !== %d) return false;
related.scrollIntoView({block:"start"}); return true;`, abilityDemoRelated, len(result.Items))); err != nil {
		return err
	}
	if err := d.capture("83-ability-related-targets"); err != nil {
		return err
	}

	before, err := d.targetCounts()
	if err != nil {
		return err
	}
	if err := d.click("("+abilityDemoRelated+")", "button", "新建方向"); err != nil {
		return err
	}
	if err := d.ui("预填了方向名称、实习、杭州和每周 4 天，其他目标字段为空", `const form = document.querySelector("main form");
if (!location.hash.startsWith("#/profile/target/new?") || !form) return false;
const labels = new Map([...form.querySelectorAll("dt")].map(dt => [dt.textContent.trim(), dt.nextElementSibling]));
// 输入框读 value；城市、行业这类选项面板和选日期是按钮（12-02），没选时里面是灰色占位
const pickers = cell => [...cell.querySelectorAll("button[aria-label]:not([role])")];
const picked = b => (b.querySelector(".text-t2") ? "" : b.textContent.trim());
const value = label => {
  const cell = labels.get(label);
  const input = cell?.querySelector("input");
  return input ? input.value : cell && pickers(cell)[0] ? picked(pickers(cell)[0]) : undefined;
};
const filled = [...labels.values()].reduce((n, cell) => n +
  [...cell.querySelectorAll("input")].filter(el => el.value !== "").length +
  pickers(cell).filter(b => picked(b) !== "").length, 0);
const selected = [...form.querySelectorAll('button[role="radio"][aria-checked="true"]')];
return value("岗位方向") === `+strconv.Quote(first.Name)+` && value("城市") === "杭州" &&
  value("每周天数") === "4" && value("行业") === "" && filled === 3 &&
  selected.length === 1 && selected[0].textContent.trim() === "实习";`); err != nil {
		return err
	}
	if err := d.capture("84-ability-target-prefill"); err != nil {
		return err
	}
	if err := d.click("document.querySelector('main form')", "button", "创建"); err != nil {
		return err
	}

	if err := d.wait("实际新增一个目标方向及其母版", 15*time.Second, func() (bool, error) {
		counts, err := d.targetCounts()
		if err != nil {
			return false, err
		}
		if counts[0] > before[0]+1 || counts[1] > before[1]+1 {
			return false, fmt.Errorf("方向或母版增加了超过一条")
		}
		return counts[0] == before[0]+1 && counts[1] == before[1]+1, nil
	}); err != nil {
		return err
	}
	targets, err := checkCore.Profile.Targets(d.ctx)
	if err != nil {
		return err
	}
	i := slices.IndexFunc(targets, func(t profile.Target) bool { return t.Name == first.Name })
	if i < 0 {
		return fmt.Errorf("新建后找不到所选方向")
	}
	created := targets[i]
	want := map[string]any{"cities": []any{"杭州"}, "days_per_week": json.Number("4")}
	if created.MasterID <= 0 || created.JobType != profile.Intern || !reflect.DeepEqual(created.Prefs, want) {
		return fmt.Errorf("新建方向的类型、母版或目标字段与预填断言不符")
	}
	return d.ui("提交后进入新建方向详情", `return location.hash === `+strconv.Quote(fmt.Sprintf("#/profile/target/%d", created.ID))+` &&
  document.querySelector("main h1")?.textContent === `+strconv.Quote(created.Name))
}

func (d *abilityDemo) targetCounts() ([2]int, error) {
	var n [2]int
	err := checkCore.DB.ReadTx(d.ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(d.ctx, `SELECT (SELECT COUNT(*) FROM targets),
  (SELECT COUNT(*) FROM resume_versions WHERE kind = 'master')`).Scan(&n[0], &n[1])
	})
	return n, err
}

func (d *abilityDemo) disableRestore() error {
	if err := d.visit(fmt.Sprintf("#/ability/%d", d.sqlID)); err != nil {
		return err
	}
	if err := d.click("document.querySelector('main')", "button", "停用"); err != nil {
		return err
	}
	if err := d.click("document.querySelector('main')", "button", "确认停用"); err != nil {
		return err
	}
	disabled := `[...document.querySelectorAll("section > div > span")].find(el => el.textContent === "已停用")?.closest("section")`
	if err := d.ui("SQL 出现在已停用分组", `const group = `+disabled+`;
if (!group?.innerText.includes("SQL") || location.hash !== "#/ability") return false;
group.scrollIntoView({block:"center"}); return true;`); err != nil {
		return err
	}
	if err := d.capture("85-ability-disabled"); err != nil {
		return err
	}
	if err := d.click("("+disabled+")", "button", "恢复"); err != nil {
		return err
	}
	if err := d.wait("恢复后的 SQL 重新进入能力列表", 12*time.Second, func() (bool, error) {
		list, err := checkCore.Ability.List(d.ctx, d.targetID)
		return slices.ContainsFunc(list.Groups, func(group ability.Group) bool {
			return slices.ContainsFunc(group.Items, func(item ability.Item) bool { return item.SkillID == d.sqlID })
		}), err
	}); err != nil {
		return err
	}
	return d.ui("恢复后已停用分组消失且列表重新显示 SQL", `return !(`+disabled+`) &&
  [...document.querySelectorAll("section button[aria-selected] span")].some(el => el.textContent === "SQL");`)
}

func (d *abilityDemo) checkPrivacy() error {
	requestPath := filepath.Join(demoCheckDir, "requests.jsonl")
	requests, err := os.ReadFile(requestPath)
	if err != nil {
		return err
	}
	logPaths, err := filepath.Glob(filepath.Join(checkCore.DB.Layout.Logs, "*.jsonl"))
	if err != nil {
		return err
	}
	if len(logPaths) == 0 {
		return fmt.Errorf("没有应用结构化日志")
	}
	logPaths = append(logPaths, filepath.Join(demoCheckDir, "app.log"))

	count := func(text string) int {
		total := 0
		for _, canary := range abilityDemoCanaries {
			total += strings.Count(text, canary)
		}
		return total
	}
	var logHits int
	for _, path := range logPaths {
		raw, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		logHits += count(string(raw))
	}
	requestText := string(requests)
	requestHits := count(requestText)
	var missing []string
	for _, request := range []struct{ kind, prompt string }{
		{"ability.draft", "你为求职方向起草可由用户修改的能力项和五档标准"},
		{"ability.evaluate", "你按用户已确认的 A 至 E 五档逐项核对可观察表现"},
		{"target.recommend.candidates", "你只负责为可能相关的岗位分组选用已提供的名称"},
	} {
		if !strings.Contains(requestText, request.prompt) {
			missing = append(missing, request.kind)
		}
	}
	if requestHits != 0 || logHits != 0 || len(missing) != 0 {
		return fmt.Errorf("金丝雀在请求中出现 %d 次、在日志中出现 %d 次，缺少模型请求 %v", requestHits, logHits, missing)
	}
	d.note("能力自检隐私检查通过，三种模型请求均已记录，金丝雀在请求和日志中均出现 0 次。")
	return nil
}
