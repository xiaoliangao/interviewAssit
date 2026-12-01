package main

import (
	"context"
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

	"github.com/egoist/mygo"

	"cv/internal/interview"
	"cv/internal/jobs"
	"cv/internal/memory/ability"
	"cv/internal/profile"
	"cv/internal/profile/recommend"
	"cv/internal/store"
)

const (
	abilityDemoNarrowWidth = 640
	abilityDemoCompany     = "自检示例一号"
	abilityDemoJobTitle    = "后端开发实习生"
	abilityDemoGoAnswer    = "我用 Go 的 context 取消任务，利用有缓冲的通道限制并发，收集第一个错误，并用测试确认取消后全部工作协程退出。"
	abilityDemoSQLClaim    = "我用 SQL 编写连接、聚合和子查询，并校验查询结果。"
	abilityDemoSQLRubric   = "独立编写 SQL 连接、聚合和子查询，并核对查询结果。"
)

var abilityDemoCanaries = []string{"金丝雀甲", "199 0000 0001", "canary@example.invalid", "19900000001"}

type abilityDemo struct {
	demoTools
	ctx                          context.Context
	win                          *mygo.Window
	targetID, jobID, goID, sqlID int64
}

func runAbilityDemo(ctx context.Context, win *mygo.Window, t demoTools, showNoTarget bool) {
	d := &abilityDemo{ctx: ctx, win: win, demoTools: t}
	t.note("## 能力与方向推荐（第 14 步）")
	previous, err := appCore.Profile.CurrentTarget(ctx)
	if err != nil {
		t.note("能力自检读取当前方向失败：%v", err)
		return
	}
	defer func() {
		win.SetContentSize(1280, 800)
		if previous > 0 && previous != d.targetID {
			if err := appCore.Profile.SetCurrentTarget(ctx, previous); err != nil {
				t.note("恢复自检前的当前方向失败：%v", err)
			}
		}
	}()
	win.SetContentSize(1280, 800)

	// 步骤在造数前注册，指针接收器让后续步骤读到刚写入的编号。
	steps := []struct {
		name string
		run  func() error
	}{
		{"建立实习方向、岗位投递、面经、经历出处和文字复盘夹具", d.seed},
		{"能力空态、假模型草稿与全选确认", d.draft},
		{"评估后显示三组，截图两种宽度及 HTTP 无证据状态", d.groups},
		{"Go 依据打开对应复盘，SQL 详情与历史显示依据且能打开要点", d.detail},
		{"纠正为 D 档及无档，各追加一条手动纠正记录", d.correct},
		{"旧档位引用在岗位列表和详情显示待重新打分，重新打分后消失", d.rescore},
		{"相关方向展示模型标签，按预填表单新建一个方向和一个母版", d.recommend},
		{"停用 SQL 后进入已停用组，并可恢复", d.disableRestore},
	}
	if showNoTarget {
		steps = append([]struct {
			name string
			run  func() error
		}{{"尚未设置求职方向", d.noTarget}}, steps...)
	}
	for i, step := range steps {
		if err := step.run(); err != nil {
			t.note("能力自检「%s」失败：%v", step.name, err)
			t.shoot(fmt.Sprintf("70-ability-failed-%02d", i+1))
			break
		}
		t.note("能力自检「%s」通过。", step.name)
	}
	if err := d.checkPrivacy(); err != nil {
		t.note("能力自检隐私检查失败：%v", err)
	}
}

func (d *abilityDemo) wait(what string, within time.Duration, ready func() (bool, error)) error {
	waitCtx, cancel := context.WithTimeout(d.ctx, within)
	defer cancel()
	ticker := time.NewTicker(180 * time.Millisecond)
	defer ticker.Stop()
	for {
		ok, err := ready()
		if err != nil {
			return fmt.Errorf("%s：%w", what, err)
		}
		if ok {
			return nil
		}
		select {
		case <-waitCtx.Done():
			return fmt.Errorf("等待「%s」超时，当前状态仍未满足", what)
		case <-ticker.C:
		}
	}
}

func (d *abilityDemo) ui(what, script string) error {
	return d.wait(what, 18*time.Second, func() (bool, error) {
		result, err := d.eval(script)
		return result == true, err
	})
}

func (d *abilityDemo) visit(hash string) error {
	if _, err := d.eval(`location.hash = ` + strconv.Quote(hash) + `; return true`); err != nil {
		return err
	}
	return d.atPage(hash, "")
}

func (d *abilityDemo) atPage(hash, heading string) error {
	return d.ui("打开 "+hash, `const heading = `+strconv.Quote(heading)+`;
return location.hash === `+strconv.Quote(hash)+` &&
  (heading === "" || document.querySelector("main h1")?.textContent === heading);`)
}

func (d *abilityDemo) click(root, selector, label string) error {
	return d.ui("可点击的「"+label+"」", `const root = `+root+`;
const control = [...(root?.querySelectorAll(`+strconv.Quote(selector)+`) ?? [])].find(el =>
  el.textContent.trim() === `+strconv.Quote(label)+` && !el.disabled && el.getAttribute("aria-disabled") !== "true");
if (!control) return false;
control.click(); return true`)
}

func (d *abilityDemo) capture(name string) error {
	// 内容出现时侧栏选中底色可能还在过渡。
	select {
	case <-d.ctx.Done():
		return d.ctx.Err()
	case <-time.After(250 * time.Millisecond):
	}
	d.shoot(name)
	info, err := os.Stat(filepath.Join(demoCheckDir, name+".png"))
	if err != nil {
		return err
	}
	if info.Size() == 0 {
		return fmt.Errorf("截图 %s 为空", name)
	}
	return nil
}

func (d *abilityDemo) noTarget() error {
	if err := d.visit("#/ability"); err != nil {
		return err
	}
	if !d.waitText("尚未设置求职方向", 10*time.Second) {
		return fmt.Errorf("能力页未显示「尚未设置求职方向」")
	}
	return d.capture("70-ability-no-target")
}

func (d *abilityDemo) seed() error {
	ctx := d.ctx
	targets, err := appCore.Profile.Targets(ctx)
	if err != nil {
		return err
	}
	name := "后端开发"
	if slices.ContainsFunc(targets, func(t profile.Target) bool { return t.Name == name }) {
		// 完整自检已有同名校招方向，使用同一预置方向的别名。
		name = "后端"
	}
	target, err := appCore.Profile.CreateTarget(ctx, name, profile.Intern, map[string]any{
		"cities": []string{"杭州"}, "days_per_week": 4, "industries": []string{"示例行业"},
	})
	if err != nil {
		return err
	}
	d.targetID = target.ID
	if err := appCore.Profile.SetCurrentTarget(ctx, target.ID); err != nil {
		return err
	}
	for i, key := range []string{"profile.name", "profile.phone", "profile.email"} {
		if err := appCore.Profile.PutRegistry(ctx, key, abilityDemoCanaries[i]); err != nil {
			return err
		}
	}
	d.jobID, err = seedAbilityDemoEvidence(ctx, target.ID)
	return err
}

func seedAbilityDemoEvidence(ctx context.Context, targetID int64) (int64, error) {
	now := time.Now().UnixMilli()
	var trackedJob int64
	err := appCore.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		// 入库一次提交，避免能力或推荐任务在夹具只写了一半时读取。
		return []store.Change{{Table: "jobs"}, {Table: "applications"}, {Table: "questions"},
			{Table: "claims"}, {Table: "claim_sources"}, {Table: "interviews"}}, func() error {
			var trackedApp, goQuestion int64
			for i, title := range []string{abilityDemoJobTitle, "检索数据服务", "索引数据服务", "交互数据服务"} {
				company := []string{abilityDemoCompany, "自检示例二号", "自检示例三号", "自检示例四号"}[i]
				identity := fmt.Sprintf("ability-demo-%d", i+1)
				skills, jd, question := `{"skills":["Go","SQL","HTTP"]}`, "熟悉 Go、SQL 和 HTTP。", "怎样验证 Go 并发任务在取消后退出？"
				if i == 0 {
					skills, jd, question = `{"skills":["SQL"]}`, "熟悉 SQL，能独立编写查询。", "怎样核对 SQL 连接和聚合的结果？"
				}

				var companyID, jobID, appID, noteID, questionID int64
				if err := tx.QueryRowContext(ctx, "INSERT INTO companies (name, updated_at) VALUES (?, ?) RETURNING id", company, now).Scan(&companyID); err != nil {
					return err
				}
				if err := tx.QueryRowContext(ctx, `INSERT INTO jobs (platform, external_id, company_id, title, city, job_type, jd_text,
jd_fields, dedupe_key, category, fetched_at, created_at, updated_at)
VALUES ('manual', ?, ?, ?, '杭州', 'intern', ?, ?, ?, '后端开发', ?, ?, ?) RETURNING id`,
					identity, companyID, title, jd, skills, identity, now, now, now).Scan(&jobID); err != nil {
					return err
				}
				if err := tx.QueryRowContext(ctx, `INSERT INTO applications (job_id, target_id, channel, status, applied_at, created_at, updated_at)
VALUES (?, ?, 'manual', 'applied', ?, ?, ?) RETURNING id`, jobID, targetID, now, now, now).Scan(&appID); err != nil {
					return err
				}
				if i == 0 {
					trackedJob, trackedApp = jobID, appID
				}
				if err := tx.QueryRowContext(ctx, `INSERT INTO mianjing (company_id, role, url, site, summary, created_at, origin, application_id)
VALUES (?, ?, ?, '自检', '能力自检的个人面经', ?, 'personal', ?) RETURNING id`,
					companyID, title, fmt.Sprintf("personal:%d", appID), now, appID).Scan(&noteID); err != nil {
					return err
				}
				if err := tx.QueryRowContext(ctx, `INSERT INTO questions (company_id, role, kind, text, last_seen_at, created_at, updated_at)
VALUES (?, ?, 'basics', ?, ?, ?, ?) RETURNING id`, companyID, title, question, now, now, now).Scan(&questionID); err != nil {
					return err
				}
				if _, err := tx.ExecContext(ctx, "INSERT INTO question_sources (question_id, mianjing_id) VALUES (?, ?)", questionID, noteID); err != nil {
					return err
				}
				if i == 1 {
					goQuestion = questionID
				}
			}

			var expID, claimID int64
			if err := tx.QueryRowContext(ctx, `INSERT INTO experiences (kind, title, created_at, updated_at)
VALUES ('project', '示例查询工具', ?, ?) RETURNING id`, now, now).Scan(&expID); err != nil {
				return err
			}
			claim := abilityDemoSQLClaim + "登记信息：" + strings.Join(abilityDemoCanaries[:3], "，") + "。"
			if err := tx.QueryRowContext(ctx, `INSERT INTO claims (code, experience_id, title, text, status, created_at, updated_at)
VALUES ('pending:ability-demo', ?, '查询实现', ?, 'confirmed', ?, ?) RETURNING id`, expID, claim, now, now).Scan(&claimID); err != nil {
				return err
			}
			if _, err := tx.ExecContext(ctx, "UPDATE claims SET code = ? WHERE id = ?", fmt.Sprintf(profile.ClaimCode, claimID), claimID); err != nil {
				return err
			}
			if _, err := tx.ExecContext(ctx, `INSERT INTO claim_sources (claim_id, kind, ref, excerpt, created_at)
VALUES (?, 'manual', 'ability-demo', ?, ?)`, claimID, abilityDemoSQLClaim, now); err != nil {
				return err
			}

			var interviewID int64
			if err := tx.QueryRowContext(ctx, `INSERT INTO interviews (application_id, kind, mode, meta, created_at, updated_at, ended_at, duration_s)
VALUES (?, 'mock', 'text', json_object('target_id', ?), ?, ?, ?, 120) RETURNING id`,
				trackedApp, targetID, now-120000, now, now).Scan(&interviewID); err != nil {
				return err
			}
			review, err := json.Marshal(interview.Review{
				InterviewID: interviewID, Model: "fake-model", PromptVersion: "debrief-v2",
				Experiences: []interview.ExperienceReview{{
					ExperienceID: expID, Experience: "示例查询工具", Status: interview.ReviewClear, Questions: 1,
				}}, Facts: []interview.ClaimCard{},
				Questions: []interview.QuestionReview{{
					Index: 0, Turn: 1, LibraryID: goQuestion, Question: "怎样验证 Go 并发任务在取消后退出？",
					Answer: abilityDemoGoAnswer, AnswerVerdict: "correct", AnswerQuote: abilityDemoGoAnswer,
				}},
			})
			if err != nil {
				return err
			}
			_, err = tx.ExecContext(ctx, "UPDATE interviews SET review = ? WHERE id = ?", string(review), interviewID)
			return err
		}()
	})
	return trackedJob, err
}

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
		draft, err := appCore.Ability.GetDraft(d.ctx, d.targetID)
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
		list, err := appCore.Ability.List(d.ctx, d.targetID)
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
	goDetail, err := appCore.Ability.Detail(d.ctx, d.targetID, d.goID)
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
	detail, err := appCore.Ability.Detail(d.ctx, d.targetID, d.sqlID)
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
	if err := appCore.Rank.Score(d.ctx, []int64{d.jobID}, d.targetID); err != nil {
		return err
	}
	job, err := appCore.Jobs.Get(d.ctx, d.jobID)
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
	before, err := appCore.Ability.Detail(d.ctx, d.targetID, d.sqlID)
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
			detail, err := appCore.Ability.Detail(d.ctx, d.targetID, d.sqlID)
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
	job, err := appCore.Jobs.Get(d.ctx, d.jobID)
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
		job, err := appCore.Jobs.Get(d.ctx, d.jobID)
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

const abilityDemoRelated = `[...document.querySelectorAll("main h2")].find(h => h.textContent === "相关方向")?.parentElement`

func (d *abilityDemo) recommend() error {
	if err := d.visit(fmt.Sprintf("#/profile/target/%d", d.targetID)); err != nil {
		return err
	}
	if err := d.wait("推荐模型提交「数据服务」的候选标签", 55*time.Second, func() (bool, error) {
		result, err := appCore.Recommend.Read(d.ctx, d.targetID)
		return slices.ContainsFunc(result.Items, func(item recommend.Item) bool { return item.Name == "数据服务" }), err
	}); err != nil {
		return err
	}
	result, err := appCore.Recommend.Read(d.ctx, d.targetID)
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
const value = label => labels.get(label)?.querySelector("input")?.value;
const selected = [...form.querySelectorAll('button[role="radio"][aria-checked="true"]')];
return value("岗位方向") === `+strconv.Quote(first.Name)+` && value("城市") === "杭州" &&
  value("每周天数") === "4" && value("行业") === "" &&
  [...form.querySelectorAll("input")].filter(el => el.value !== "").length === 3 &&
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
	targets, err := appCore.Profile.Targets(d.ctx)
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
	err := appCore.DB.ReadTx(d.ctx, func(tx *sql.Tx) error {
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
		list, err := appCore.Ability.List(d.ctx, d.targetID)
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
	logPaths, err := filepath.Glob(filepath.Join(appCore.DB.Layout.Logs, "*.jsonl"))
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
