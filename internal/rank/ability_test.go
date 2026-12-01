package rank

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"testing"

	"cv/internal/core/llmcall"
	"cv/internal/jobs"
	"cv/internal/llm"
	"cv/internal/memory/ability"
	"cv/internal/profile"
	"cv/internal/store"
)

func TestMixAbilityCoverageAndClaimGate(t *testing.T) {
	matcher := ability.NewMatcher([]ability.Alias{{Key: "go", Terms: []string{"Go", "Golang"}}, {Key: "sql", Terms: []string{"SQL"}}})
	for _, test := range []struct {
		name  string
		terms []string
		base  *int
		grade string
		codes []string
		want  *int
		used  bool
	}{
		{"同义词只算一次", []string{"Go", "Ｇｏｌａｎｇ", "SQL"}, scoreValue(40), "B", nil, scoreValue(50), true},
		{"未知达到一半", []string{"Go", "SQL"}, nil, "C", nil, scoreValue(60), true},
		{"未知未到一半", []string{"Go", "SQL", "Linux"}, nil, "C", nil, nil, false},
		{"无有效要点的高分保持未知", []string{"Go"}, nil, "B", nil, nil, false},
		{"无有效要点的高分恢复原维度", []string{"Go"}, scoreValue(60), "B", nil, scoreValue(60), false},
		{"有有效要点的混合高分", []string{"Go"}, scoreValue(60), "B", []string{"E01"}, scoreValue(70), true},
		{"未确认或没有需求", []string{"", "Java"}, nil, "A", []string{"E01"}, nil, false},
	} {
		t.Run(test.name, func(t *testing.T) {
			got := mixAbility(jobs.Dimension{Key: "skills", Score: test.base}, test.terms, matcher,
				map[string]ability.CurrentGrade{"go": {ID: 1, SkillID: 1, Grade: test.grade, ClaimCodes: test.codes}})
			if !sameScore(got.Score, test.want) || (len(got.AbilityRefs) != 0) != test.used || (got.Original != nil) != test.used {
				t.Fatalf("技能分与引用 = %+v，期望分数 %v、使用引用 %v", got, test.want, test.used)
			}
		})
	}
}

func TestLiveAbilityScoreWithdrawsSourceAcrossJobViews(t *testing.T) {
	f := newFixture(t)
	f.queue.SetPlatformInterval("ability-target-1", 0)
	ctx := t.Context()
	f.p.targets = append(f.p.targets, profile.Target{ID: 2, Name: "另一方向", JobType: profile.Intern})
	f.addJob(t, 1, jobs.Full, "熟练 Go", nil, "open")
	f.addJob(t, 2, jobs.Full, "熟练 Go", nil, "open")
	writeFixture(t, f.db, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `
INSERT INTO targets (id,name,job_type,created_at,updated_at) VALUES (2,'另一方向','intern',0,0);
INSERT INTO experiences (id,kind,title,created_at,updated_at) VALUES (1,'project','示例项目',0,0);
INSERT INTO claims (id,code,experience_id,text,status,created_at,updated_at) VALUES
 (1,'E01',1,'用 Go 实现并发消费者', 'confirmed',0,0),
 (5,'E05',1,'用 Go 为订单服务编写压测脚本', 'confirmed',0,0);
UPDATE jobs SET jd_fields='{"skills":["Go"]}';`)
		return err
	})
	const implementation = "case <-ctx.Done(): return ctx.Err()"
	var modelScore = `{"dimensions":{"skills":{"score":60,"claims":["E05"],"quote":"熟练 Go","reason":"岗位需要 Go。"}}}`
	f.model.respond = func(req llmcall.Request) (string, error) {
		if req.Call.Task == llm.TaskScore {
			return modelScore, nil
		}
		if req.Call.Task != llm.TaskAssessment {
			return "", fmt.Errorf("意外模型任务 %s", req.Call.Task)
		}
		var input struct {
			Evidence []struct{ ID, Kind, Evidence string }
		}
		if err := json.Unmarshal([]byte(req.Call.Messages[0].Parts[0].Text), &input); err != nil {
			return "", err
		}
		var c, b string
		for _, ref := range input.Evidence {
			if ref.Kind == "claim" && strings.Contains(ref.Evidence, "实现并发消费者") {
				c = fmt.Sprintf(`{"grade":"C","state":"pass","refs":[{"id":%q,"quote":"实现并发消费者"}]}`, ref.ID)
			}
			if ref.Kind == "verified_code" && strings.Contains(ref.Evidence, implementation) {
				b = fmt.Sprintf(`{"grade":"B","state":"pass","refs":[{"id":%q,"quote":%q}]}`, ref.ID, implementation)
			}
		}
		if c == "" {
			return "", fmt.Errorf("假模型未收到已确认经历")
		}
		if b == "" {
			b = `{"grade":"B","state":"unknown","refs":[]}`
		}
		return `{"checks":[{"grade":"A","state":"unknown","refs":[]},` + b + "," + c +
			`,{"grade":"D","state":"unknown","refs":[]},{"grade":"E","state":"unknown","refs":[]}]}`, nil
	}
	abilities, err := ability.New(ability.Deps{DB: f.db, Queue: f.queue, Caller: f.model, Now: f.s.now})
	must(t, err)
	t.Cleanup(abilities.Close)
	for _, preset := range ability.Catalog() {
		if preset.Key != "go" {
			continue
		}
		draft, err := abilities.SaveDraft(ctx, ability.SaveDraftRequest{TargetID: 1, Items: []ability.DraftItem{
			{Key: preset.Key, Name: preset.Name, Aliases: preset.Aliases, Criteria: preset.Criteria},
		}})
		must(t, err)
		_, err = abilities.ConfirmDraft(ctx, ability.ConfirmDraftRequest{TargetID: 1, Revision: draft.Revision, ItemKeys: []string{"go"}})
		must(t, err)
		break
	}
	checkGrade := func(grade string) {
		t.Helper()
		must(t, abilities.Reconcile(ctx))
		ran, err := f.queue.RunOne(ctx)
		must(t, err)
		got, err := abilities.CurrentGrades(ctx, 1)
		must(t, err)
		if !ran || got["go"].Grade != grade {
			t.Fatalf("重新评估 = %+v，期望 %s", got, grade)
		}
	}
	checkGrade("C")
	writeFixture(t, f.db, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `INSERT INTO claim_sources (id,claim_id,kind,ref,excerpt,ability_code_verified,created_at)
VALUES (1,1,'github','sample/worker.go#L1-L1',?,1,1)`, implementation)
		return err
	})
	f.db.Notify(store.Change{Table: "claim_sources", ID: 1})
	checkGrade("B")
	before := len(f.model.requests)
	must(t, f.s.Score(ctx, []int64{1}, 1))
	if len(f.model.requests) != before+1 {
		t.Fatal("能力档位补分增加了模型调用")
	}
	must(t, f.s.Score(ctx, []int64{1}, 2))
	other, err := f.s.Explain(ctx, 1, 2)
	must(t, err)
	if !sameScore(other.ResumeScore, scoreValue(60)) || len(other.Detail.Resume[0].AbilityRefs) != 0 {
		t.Fatalf("跨方向引用 = %+v", other)
	}
	modelScore = `{"dimensions":{}}`
	must(t, f.s.Score(ctx, []int64{2}, 1))
	fresh, err := f.s.Explain(ctx, 1, 1)
	must(t, err)
	if !sameScore(fresh.ResumeScore, scoreValue(70)) || fresh.Detail.NeedsRescore ||
		len(fresh.Detail.Resume[0].AbilityRefs) != 1 || !slices.Equal(fresh.Detail.Resume[0].AbilityRefs[0].Claims, []string{"E01"}) {
		t.Fatalf("评分未保留有效档位与 E 编号：%+v", fresh)
	}
	writeFixture(t, f.db, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, "DELETE FROM claim_sources WHERE id = 1")
		return err
	})
	p := profile.New(profile.Deps{DB: f.db})
	must(t, p.SetCurrentTarget(ctx, 1))
	jobService := jobs.New(jobs.Deps{DB: f.db})
	list, err := jobService.List(ctx, jobs.Filter{TargetID: 1})
	must(t, err)
	if len(list) != 1 || len(list[0].Jobs) != 2 {
		t.Fatalf("列表的岗位折叠错误：%+v", list)
	}
	for _, job := range list[0].Jobs {
		if !job.NeedsRescore || job.ID == 1 && (job.ResumeScore == nil || *job.ResumeScore != 60) ||
			job.ID == 2 && job.ResumeScore != nil {
			t.Fatalf("列表未撤回旧贡献：%+v", job)
		}
	}
	for _, jobID := range []int64{1, 2} {
		get, err := jobService.Get(ctx, jobID)
		must(t, err)
		view, err := f.s.Explain(ctx, jobID, 1)
		must(t, err)
		history, err := f.s.History(ctx, jobID, 1)
		must(t, err)
		visible := get.ScoreDetail.Resume[0]
		if !get.NeedsRescore || !view.Detail.NeedsRescore || len(visible.AbilityRefs) != 0 ||
			len(history[0].Detail.Resume[0].AbilityRefs) != 1 || history[0].Detail.NeedsRescore {
			t.Fatalf("岗位 %d 的最新视图或历史错误", jobID)
		}
		if jobID == 1 && (!sameScore(view.ResumeScore, scoreValue(60)) || !slices.Equal(visible.Claims, []string{"E05"})) ||
			jobID == 2 && (view.ResumeScore != nil || get.ResumeScore != nil || !sameScore(history[0].ResumeScore, scoreValue(80))) {
			t.Fatalf("岗位 %d 未恢复原技能维度：%+v，原历史分 %v", jobID, visible, history[0].ResumeScore)
		}
	}
	writeFixture(t, f.db, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, "DELETE FROM claims WHERE id = 5")
		return err
	})
	last, err := f.s.Explain(ctx, 1, 1)
	must(t, err)
	if last.ResumeScore != nil || len(last.Detail.Resume[0].Claims) != 0 || !last.Detail.NeedsRescore {
		t.Fatalf("原依据也撤回后分数仍有效：%+v", last)
	}
}
