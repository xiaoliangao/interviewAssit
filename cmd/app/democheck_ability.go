package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/egoist/mygo"

	"cv/internal/interview"
	"cv/internal/profile"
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
	previous, err := checkCore.Profile.CurrentTarget(ctx)
	if err != nil {
		t.note("能力自检读取当前方向失败：%v", err)
		return
	}
	defer func() {
		win.SetContentSize(1280, 800)
		if previous > 0 && previous != d.targetID {
			if err := checkCore.Profile.SetCurrentTarget(ctx, previous); err != nil {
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
	targets, err := checkCore.Profile.Targets(ctx)
	if err != nil {
		return err
	}
	name := "后端开发"
	if slices.ContainsFunc(targets, func(t profile.Target) bool { return t.Name == name }) {
		// 完整自检已有同名校招方向，使用同一预置方向的别名。
		name = "后端"
	}
	target, err := checkCore.Profile.CreateTarget(ctx, name, profile.Intern, map[string]any{
		"cities": []string{"杭州"}, "days_per_week": 4, "industries": []string{"示例行业"},
	})
	if err != nil {
		return err
	}
	d.targetID = target.ID
	if err := checkCore.Profile.SetCurrentTarget(ctx, target.ID); err != nil {
		return err
	}
	for i, key := range []string{"profile.name", "profile.phone", "profile.email"} {
		if err := checkCore.Profile.PutRegistry(ctx, key, abilityDemoCanaries[i]); err != nil {
			return err
		}
	}
	d.jobID, err = seedAbilityDemoEvidence(ctx, target.ID)
	return err
}

func seedAbilityDemoEvidence(ctx context.Context, targetID int64) (int64, error) {
	now := time.Now().UnixMilli()
	var trackedJob int64
	err := checkCore.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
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
