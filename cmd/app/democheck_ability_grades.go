package main

import (
	"fmt"
	"slices"
	"strconv"
	"time"

	"cv/internal/jobs"
	"cv/internal/memory/ability"
)

func (d *abilityDemo) draft() error {
	if err := d.visit("#/ability"); err != nil {
		return err
	}
	if !d.waitText("尚未添加能力项", 12*time.Second) {
		return fmt.Errorf("能力页未显示「尚未添加能力项」")
	}
	if err := d.capture("71-ability-no-skills"); err != nil {
		return err
	}
	if err := d.click("document", "button", "起草能力清单"); err != nil {
		return err
	}
	if err := d.wait("模型草稿中的 SQL C 档标准", 50*time.Second, func() (bool, error) {
		draft, err := checkCore.Ability.GetDraft(d.ctx, d.targetID)
		return draft.State == "ready" && slices.ContainsFunc(draft.Items, func(item ability.DraftItem) bool {
			return item.Name == "SQL" && item.Criteria["C"] == abilityDemoSQLRubric
		}), err
	}); err != nil {
		return err
	}
	if err := d.ui("能力草稿和模型给出的 SQL 标准", `return location.hash === "#/ability/draft" &&
document.querySelector("main h1")?.textContent === "能力清单草稿" &&
[...document.querySelectorAll("main textarea, main input")].some(el => el.value === `+strconv.Quote(abilityDemoSQLRubric)+`)`); err != nil {
		return err
	}
	if err := d.capture("72-ability-draft"); err != nil {
		return err
	}
	if err := d.click("document", "button", "全选"); err != nil {
		return err
	}
	return d.click("document", "button", "确认所选")
}

func (d *abilityDemo) groups() error {
	if err := d.wait("Go B 档、SQL C 档和 HTTP 缺少证据", 65*time.Second, func() (bool, error) {
		list, err := checkCore.Ability.List(d.ctx, d.targetID)
		var goB, sqlC, httpMissing bool
		for _, group := range list.Groups {
			for _, item := range group.Items {
				if item.AssessmentState != "graded" && item.AssessmentState != "missing" {
					return false, err
				}
				switch item.Name {
				case "Go":
					goB = group.Key == "strength" && item.Grade != nil && *item.Grade == "B"
					d.goID = item.SkillID
				case "SQL":
					sqlC = group.Key == "improve" && item.Grade != nil && *item.Grade == "C" && item.AppliedJobs > 0 && item.Mentions > 0
					d.sqlID = item.SkillID
				case "HTTP":
					httpMissing = group.Key == "missing" && item.Grade == nil && item.AssessmentState == "missing"
				}
			}
		}
		return goB && sqlC && httpMissing, err
	}); err != nil {
		return err
	}

	for _, size := range []struct {
		width int
		name  string
	}{{1280, "73-ability-wide"}, {abilityDemoNarrowWidth, "74-ability-narrow"}} {
		d.win.SetContentSize(size.width, 800)
		if err := d.ui("三组能力及相应窗口布局", fmt.Sprintf(`
const groups = new Map([...document.querySelectorAll("section > div > span")].map(label => [label.textContent.trim(), label.closest("section")]));
const row = (group, name, grade) => [...(groups.get(group)?.querySelectorAll("button[aria-selected]") ?? [])].some(button =>
  [...button.querySelectorAll("span")].some(span => span.textContent.trim() === name) &&
  [...button.querySelectorAll("span")].some(span => span.textContent.trim() === grade));
return location.hash === "#/ability" && window.innerWidth === %d && window.innerHeight === 800 &&
  Boolean(document.querySelector('[aria-label="调整列表宽度"]')) === %t &&
  row("待提升", "SQL", "C") && row("优势项", "Go", "B") && row("缺少证据", "HTTP", "—");`, size.width, size.width == 1280)); err != nil {
			return err
		}
		if err := d.capture(size.name); err != nil {
			return err
		}
	}
	d.win.SetContentSize(1280, 800)
	if err := d.openSkill("HTTP"); err != nil {
		return err
	}
	if err := d.ui("HTTP 详情显示尚无能力证据", `return document.querySelector("main h1")?.textContent === "HTTP" &&
  Boolean(document.querySelector("main")?.innerText.includes("尚无能力证据"));`); err != nil {
		return err
	}
	return d.capture("74b-ability-no-evidence")
}

func (d *abilityDemo) openSkill(name string) error {
	return d.ui("能力列表中的 "+name, `const row = [...document.querySelectorAll("section button[aria-selected]")].find(button =>
[...button.querySelectorAll("span")].some(span => span.textContent === `+strconv.Quote(name)+`));
row?.click(); return Boolean(row);`)
}

func (d *abilityDemo) detail() error {
	if err := d.openSkill("Go"); err != nil {
		return err
	}
	goDetail, err := checkCore.Ability.Detail(d.ctx, d.targetID, d.goID)
	if err != nil {
		return fmt.Errorf("读取 Go 能力详情（方向 %d，能力 %d）：%w", d.targetID, d.goID, err)
	}
	goRef := slices.IndexFunc(goDetail.CurrentRefs, func(ref ability.ReferenceView) bool {
		return ref.Kind == "mock_correct" && ref.CanOpen
	})
	if goRef < 0 {
		return fmt.Errorf("Go 详情未返回可打开的正确模拟回答")
	}
	if err := d.click("document.querySelector('main')", "button", "模拟面试正确回答"); err != nil {
		return err
	}
	if err := d.atPage(fmt.Sprintf("#/interviews/review/%d", goDetail.CurrentRefs[goRef].ID), "模拟面试"); err != nil {
		return err
	}
	if !d.waitText("示例查询工具", 8*time.Second) {
		return fmt.Errorf("正确回答打开的模拟复盘未显示夹具经历")
	}
	if err := d.visit("#/ability"); err != nil {
		return err
	}
	if err := d.openSkill("SQL"); err != nil {
		return err
	}
	detail, err := checkCore.Ability.Detail(d.ctx, d.targetID, d.sqlID)
	if err != nil {
		return fmt.Errorf("读取 SQL 能力详情（方向 %d，能力 %d）：%w", d.targetID, d.sqlID, err)
	}
	if len(detail.CurrentRefs) == 0 || len(detail.NextGaps) == 0 || len(detail.Suggestions) != 3 || len(detail.History) == 0 {
		return fmt.Errorf("SQL 详情返回依据 %d 条、缺项 %d 条、建议 %d 条、历史 %d 条",
			len(detail.CurrentRefs), len(detail.NextGaps), len(detail.Suggestions), len(detail.History))
	}
	if err := d.ui("SQL 详情中的当前档依据与下一档缺项", `const headings = [...document.querySelectorAll("main h2")];
const block = headings.find(h => h.textContent === "评分标准")?.parentElement;
const row = text => [...(block?.querySelectorAll("span") ?? [])].find(el => el.textContent === text)?.parentElement?.parentElement;
return document.querySelector("main h1")?.textContent === "SQL" &&
  Boolean(row("当前")?.innerText.includes("经历要点")) && Boolean(row("下一档")?.innerText.includes("经历要点")) &&
  headings.some(h => h.textContent === "提升建议") && headings.some(h => h.textContent === "变化记录");`); err != nil {
		return err
	}
	if err := d.capture("75-ability-sql-detail"); err != nil {
		return err
	}
	if err := d.ui("滚动到提升建议和变化记录", `const title = [...document.querySelectorAll("main h2")].find(h => h.textContent === "提升建议");
title?.scrollIntoView({block:"start"}); return Boolean(title);`); err != nil {
		return err
	}
	if err := d.capture("76-ability-sql-suggestions"); err != nil {
		return err
	}
	if err := d.ui("展开第一条按证据评估的变化记录", `const row = [...document.querySelectorAll("main button")].find(b => b.innerText.includes("按证据评估"));
row?.click(); return Boolean(row);`); err != nil {
		return err
	}
	if err := d.ui("已展开的变化记录包含经历要点", `const row = [...document.querySelectorAll("main button")].find(b => b.innerText.includes("按证据评估"));
const content = row?.nextElementSibling;
if (!content?.innerText.includes("经历要点")) return false;
content.scrollIntoView({block:"center"}); return true;`); err != nil {
		return err
	}
	if err := d.capture("77-ability-sql-history-expanded"); err != nil {
		return err
	}
	claimRef := slices.IndexFunc(detail.CurrentRefs, func(ref ability.ReferenceView) bool {
		return ref.Kind == "claim" && ref.CanOpen
	})
	if claimRef < 0 {
		return fmt.Errorf("SQL 详情未返回可打开的经历要点")
	}
	if err := d.click("document.querySelector('main')", "button", "经历要点"); err != nil {
		return err
	}
	if err := d.atPage(fmt.Sprintf("#/profile/experience/%d", detail.CurrentRefs[claimRef].ID), "查询实现"); err != nil {
		return err
	}
	return d.visit(fmt.Sprintf("#/ability/%d", d.sqlID))
}

func (d *abilityDemo) correct() error {
	// 先按原 C 档打分，后续通过岗位页验证旧引用的失效与重算。
	if err := checkCore.Rank.Score(d.ctx, []int64{d.jobID}, d.targetID); err != nil {
		return err
	}
	job, err := checkCore.Jobs.Get(d.ctx, d.jobID)
	if err != nil {
		return err
	}
	if job.ScoreDetail == nil || !slices.ContainsFunc(job.ScoreDetail.Resume, func(dim jobs.Dimension) bool {
		return dim.Key == "skills" && slices.ContainsFunc(dim.AbilityRefs, func(ref jobs.AbilityRef) bool {
			return ref.SkillID == d.sqlID && ref.Grade == "C" && ref.GradeID > 0
		})
	}) {
		return fmt.Errorf("岗位的简历技能分没有写入 SQL C 档引用")
	}
	before, err := checkCore.Ability.Detail(d.ctx, d.targetID, d.sqlID)
	if err != nil {
		return err
	}

	for i, choice := range []string{"D", "无"} {
		if err := d.click("document", "button", "纠正档位"); err != nil {
			return err
		}
		dialog := `document.querySelector('[role="dialog"]')`
		if err := d.click(dialog, `button[role="radio"]`, choice); err != nil {
			return err
		}
		if err := d.click(dialog, "button", "保存"); err != nil {
			return err
		}
		if err := d.wait("保存「"+choice+"」并新增手动纠正记录", 12*time.Second, func() (bool, error) {
			detail, err := checkCore.Ability.Detail(d.ctx, d.targetID, d.sqlID)
			return len(detail.History) == len(before.History)+i+1 &&
				detail.History[0].Trigger == "manual_correction" &&
				demoAbilityGradeLabel(detail.Item.Grade) == choice && demoAbilityGradeLabel(detail.History[0].Grade) == choice, err
		}); err != nil {
			return err
		}
		if err := d.ui("界面显示已保存的手动纠正", fmt.Sprintf(`
const history = [...document.querySelectorAll("main button")].filter(b => b.innerText.includes("手动纠正"));
if (document.querySelector('[role="dialog"]') || history.length !== %d) return false;
history[0].scrollIntoView({block:"center"}); return true;`, i+1)); err != nil {
			return err
		}
		if err := d.capture([]string{"78-ability-corrected-d", "79-ability-corrected-none"}[i]); err != nil {
			return err
		}
	}
	return nil
}

func demoAbilityGradeLabel(grade *string) string {
	if grade == nil {
		return "无"
	}
	return *grade
}

func (d *abilityDemo) rescore() error {
	job, err := checkCore.Jobs.Get(d.ctx, d.jobID)
	if err != nil {
		return err
	}
	if !job.NeedsRescore {
		return fmt.Errorf("旧 SQL 档位引用还未使岗位需要重算")
	}
	d.win.SetContentSize(abilityDemoNarrowWidth, 800)
	if err := d.visit("#/jobs"); err != nil {
		return err
	}
	row := `document.querySelector(` + strconv.Quote(`button[aria-label="`+abilityDemoCompany+" "+abilityDemoJobTitle+`"]`) + `)`
	if err := d.ui("岗位列表行显示待重新打分", `const row = `+row+`;
if (document.querySelector("main") || !row?.parentElement.innerText.includes("待重新打分")) return false;
row.scrollIntoView({block:"center"}); return true;`); err != nil {
		return err
	}
	if err := d.capture("80-ability-job-list-stale"); err != nil {
		return err
	}
	if err := d.ui("打开自检岗位列表行", `const row = `+row+`; row?.click(); return Boolean(row);`); err != nil {
		return err
	}
	d.win.SetContentSize(1280, 800)
	if err := d.ui("岗位详情显示待重新打分", `return location.hash === `+strconv.Quote(fmt.Sprintf("#/jobs/%d", d.jobID))+` &&
  Boolean(document.querySelector("main")?.innerText.includes("能力档位已变化，分数待重新打分"));`); err != nil {
		return err
	}
	if err := d.capture("81-ability-job-detail-stale"); err != nil {
		return err
	}
	if err := d.ui("打开岗位详情的更多菜单", `const button = document.querySelector('main button[aria-label="更多"]');
if (!button) return false;
button.dispatchEvent(new PointerEvent("pointerdown", {bubbles:true, button:0, pointerType:"mouse"})); return true;`); err != nil {
		return err
	}
	if err := d.click("document", `[role="menuitem"]`, "重新打分"); err != nil {
		return err
	}
	if err := d.wait("岗位重算后不再引用旧档", 30*time.Second, func() (bool, error) {
		job, err := checkCore.Jobs.Get(d.ctx, d.jobID)
		return job.ScoreDetail != nil && !job.NeedsRescore, err
	}); err != nil {
		return err
	}
	if err := d.ui("岗位列表及详情的待重新打分提示均已消失", `const row = `+row+`;
const detail = document.querySelector("main");
return Boolean(row && detail?.innerText.includes(`+strconv.Quote(abilityDemoJobTitle)+`) &&
  !row.parentElement.innerText.includes("待重新打分") && !detail.innerText.includes("能力档位已变化，分数待重新打分"));`); err != nil {
		return err
	}
	return d.capture("82-ability-job-rescored")
}
