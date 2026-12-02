package rank

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"cv/internal/core/llmcall"
	"cv/internal/jobs"
	"cv/internal/llm"
	"cv/internal/llm/redact"
	"cv/internal/memory"
	"cv/internal/profile"
	"cv/internal/secrets"
	"cv/internal/store"
	"cv/internal/tasks"
)

type testProfile struct {
	targets     []profile.Target
	experiences []profile.Experience
	registry    []profile.RegistryEntry
	values      map[string]string
}

func (p *testProfile) Targets(context.Context) ([]profile.Target, error) { return p.targets, nil }
func (p *testProfile) Experiences(context.Context) ([]profile.Experience, error) {
	return p.experiences, nil
}
func (p *testProfile) RegistryFields(context.Context) ([]profile.RegistryEntry, error) {
	return p.registry, nil
}
func (p *testProfile) RevealRegistry(_ context.Context, key string) (string, error) {
	return p.values[key], nil
}

type testMemory struct {
	memory.Store
	items map[memory.Attr][]memory.Memory
}

func (m testMemory) Existing(_ context.Context, attr memory.Attr, _ int64) ([]memory.Memory, error) {
	return m.items[attr], nil
}

type modelStub struct {
	db           *store.DB
	sealer       *secrets.Sealer
	requests     []llmcall.Request
	sessionCount int
	respond      func(llmcall.Request) (string, error)
}

var testModel = llm.ModelRef{Provider: "test", Model: "fast"}

func (m *modelStub) Session(ctx context.Context, scope redact.Scope) (*redact.Session, error) {
	m.sessionCount++
	return redact.Open(ctx, scope, m.db, m.db.Registry(m.sealer), m.sealer, redact.Options{})
}

func (m *modelStub) Call(_ context.Context, req llmcall.Request) (llmcall.Result, error) {
	m.requests = append(m.requests, req)
	if m.respond == nil {
		return llmcall.Result{}, errors.New("意外的模型调用")
	}
	output, err := m.respond(req)
	return llmcall.Result{JSON: json.RawMessage(output), Model: testModel, PromptVersion: req.Call.PromptVersion}, err
}

type fixture struct {
	s     *Service
	db    *store.DB
	p     *testProfile
	model *modelStub
	queue *tasks.Queue
	now   time.Time
}

func newFixture(t *testing.T) *fixture {
	t.Helper()
	db, err := store.Open(t.Context(), t.TempDir())
	must(t, err)
	t.Cleanup(func() { _ = db.Close() })
	sealer, err := secrets.NewSealer(make([]byte, 32))
	must(t, err)
	p := &testProfile{targets: []profile.Target{
		{ID: 1, Name: "后端开发", JobType: profile.Intern, Prefs: map[string]any{
			"cities": []string{"上海"}, "daily_pay": map[string]any{"min": 250, "max": 350},
			"start_date": "2027-06-01", "intern_months": 4, "days_per_week": 4,
		}},
	}, experiences: []profile.Experience{{Kind: profile.Project, Claims: []profile.Claim{
		{Code: "E05", Title: "订单服务压测", Text: "用 Go 为订单服务编写压测脚本", Involvement: profile.Member, HasMetric: true},
	}}}}
	f := &fixture{db: db, p: p, model: &modelStub{db: db, sealer: sealer},
		now: time.Date(2026, 11, 30, 12, 0, 0, 0, time.UTC)}
	clock := func() time.Time { return f.now }
	f.queue = tasks.New(db, tasks.Options{Now: clock})
	f.s = New(Deps{DB: db, Queue: f.queue, Caller: f.model, Profile: p, Now: clock})
	writeFixture(t, db, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(t.Context(), `INSERT INTO companies (id,name,updated_at) VALUES (1,'样例公司',0);
			INSERT INTO targets (id,name,job_type,created_at,updated_at) VALUES (1,'后端开发','intern',0,0)`)
		return err
	})
	return f
}

func must(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

func writeFixture(t *testing.T, db *store.DB, write func(*sql.Tx) error) {
	t.Helper()
	must(t, db.Write(t.Context(), func(tx *sql.Tx) ([]store.Change, error) { return nil, write(tx) }))
}

func (f *fixture) addJob(t *testing.T, id int64, detail jobs.Detail, text string, page *jobs.JDFields, status string) {
	t.Helper()
	var pageFields any
	if page != nil {
		raw, err := json.Marshal(page)
		must(t, err)
		pageFields = string(raw)
	}
	writeFixture(t, f.db, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(t.Context(), `INSERT INTO jobs
			(id, platform, external_id, company_id, title, job_type, jd_text, page_fields, detail, status,
			dedupe_key, fetched_at, created_at, updated_at, category)
			VALUES (?, 'manual', ?, 1, '开发实习', 'intern', ?, ?, ?, ?, 'dedupe', 0, 0, 0, '后端开发')`,
			id, fmt.Sprint(id), text, pageFields, detail, status)
		return err
	})
}

func dimensionsByKey(items []jobs.Dimension, key string) *int {
	for _, item := range items {
		if item.Key == key {
			return item.Score
		}
	}
	return nil
}

func TestSummaryAndKnownExclusionDoNotCallModel(t *testing.T) {
	f := newFixture(t)
	ctx := t.Context()
	f.p.registry = []profile.RegistryEntry{{RegistryField: profile.RegistryField{Key: "edu[0].degree"}, Set: true, Display: "本科"}}
	f.addJob(t, 1, jobs.Summary, "摘要写了每周五天、要求硕士、地点北京。", &jobs.JDFields{
		Cities: []string{"上海"}, DailyPay: &jobs.Range{Min: 200, Max: 300}, DaysPerWeek: 5, Degree: "博士",
	}, "open")
	f.addJob(t, 2, jobs.Full, "本岗位还要求 Go。", &jobs.JDFields{Degree: "硕士"}, "open")
	must(t, f.s.Score(ctx, []int64{1, 2}, 1))
	summary, err := f.s.Explain(ctx, 1, 1)
	must(t, err)
	if !summary.Detail.Summary || summary.ResumeScore != nil || !sameScore(summary.TargetScore, scoreValue(75)) ||
		dimensionsByKey(summary.Detail.Target, "timing") != nil || dimensionsByKey(summary.Detail.Target, "direction") != nil {
		t.Fatalf("摘要评分 %+v", summary)
	}
	excluded, err := f.s.Explain(ctx, 2, 1)
	must(t, err)
	if excluded.ResumeScore != nil || excluded.TargetScore != nil || len(excluded.Detail.Excluded) != 1 ||
		excluded.Detail.Excluded[0].Reason != "要求硕士及以上，不符合你的学历。" {
		t.Fatalf("排除评分 %+v", excluded)
	}
	if len(f.model.requests) != 0 || f.model.sessionCount != 0 {
		t.Fatalf("纯本地评分使用了模型：%d 次调用，%d 次会话", len(f.model.requests), f.model.sessionCount)
	}
	f.addJob(t, 3, jobs.Full, "要求硕士及以上。", nil, "open")
	f.model.respond = func(req llmcall.Request) (string, error) {
		if req.Call.Task != llm.TaskParseJob {
			t.Fatal("解析发现硬门槛不符后仍调用模型评分")
		}
		return `{"degree":{"value":"硕士","quote":"要求硕士及以上"}}`, nil
	}
	must(t, f.s.Score(ctx, []int64{3}, 1))
	parsedExclusion, err := f.s.Explain(ctx, 3, 1)
	must(t, err)
	if len(f.model.requests) != 1 || len(parsedExclusion.Detail.Excluded) != 1 ||
		parsedExclusion.ResumeScore != nil || parsedExclusion.TargetScore != nil {
		t.Fatalf("解析后排除的结果 %+v", parsedExclusion)
	}
}

func TestValidateClaims(t *testing.T) {
	raw := assessments{Dimensions: map[string]assessment{
		"skills":     {Score: scoreValue(85), Claims: []string{"E99", "E05", "E05"}, Quote: "熟练 Go"},
		"internship": {Score: scoreValue(80), Claims: []string{"E99"}, Quote: "接受有实习经历者"},
		"projects":   {Score: scoreValue(40), Claims: []string{"E99"}, Quote: "要求项目经验"},
		"education":  {Score: scoreValue(92), Claims: []string{"E05"}, Quote: "JD 没写的要求"},
	}}
	dims, refs := validatedDimensions(jobs.ResumeDimensions, raw,
		"熟练 Go。接受有实习经历者，要求项目经验。", map[string]bool{"E05": true}, true)
	if !slices.Equal(refs, []string{"E05"}) || !slices.Equal(dims[0].Claims, refs) ||
		!sameScore(dimensionsByKey(dims, "skills"), scoreValue(85)) ||
		dimensionsByKey(dims, "internship") != nil || dimensionsByKey(dims, "education") != nil ||
		!sameScore(dimensionsByKey(dims, "projects"), scoreValue(40)) || len(dims[2].Claims) > 0 {
		t.Fatalf("维度 %+v，引用 %v", dims, refs)
	}
}

func readExternal(t *testing.T, req llmcall.Request) string {
	t.Helper()
	if req.Call.Messages[0].Role != llm.RoleUser {
		t.Fatal("JD 应在用户消息")
	}
	parts := req.Call.Messages[0].Parts
	var block externalBlock
	must(t, json.Unmarshal([]byte(parts[len(parts)-1].Text), &block))
	return block.Text
}

func TestTagsKeepScoresAndJDRefreshes(t *testing.T) {
	f := newFixture(t)
	ctx := t.Context()
	const salaryRaw = "\uE032\uE036-\uE033\uE036K"
	f.addJob(t, 1, jobs.Full, "熟练 Go", &jobs.JDFields{Cities: []string{"上海"}, SalaryRaw: salaryRaw}, "open")
	var sent []string
	f.model.respond = func(req llmcall.Request) (string, error) {
		payload, err := json.Marshal(req.Call.Messages)
		must(t, err)
		if strings.Contains(string(payload), salaryRaw) || strings.Contains(string(payload), "salary_raw") {
			t.Fatal("模型消息含薪资诊断字段")
		}
		jd := readExternal(t, req)
		if req.Call.Task == llm.TaskParseJob {
			return `{"skills":{"value":["Go"],"quote":"熟练 Go"}}`, nil
		}
		sent = append(sent, jd)
		if strings.Contains(jd, "大小周") || strings.Contains(jd, "抗压") {
			return `{"dimensions":{"skills":{"score":12,"quote":"熟练 Go"}}}`, nil
		}
		return `{"dimensions":{"skills":{"score":84,"claims":["E05","E99"],"quote":"熟练 Go","reason":"要点提供 Go 实践。"}}}`, nil
	}
	must(t, f.s.Score(ctx, []int64{1}, 1))
	must(t, f.s.Score(ctx, []int64{1}, 1))
	writeFixture(t, f.db, func(tx *sql.Tx) error {
		// J 在正文变化时失效合并后的字段。
		_, err := tx.ExecContext(ctx, "UPDATE jobs SET jd_text = ?, jd_fields = NULL WHERE id = 1", "熟练 Go 并能抗压。大小周。")
		return err
	})
	must(t, f.s.Score(ctx, []int64{1}, 1))
	history, err := f.s.History(ctx, 1, 1)
	must(t, err)
	if len(history) != 3 || len(f.model.requests) != 5 || len(sent) != 3 || sent[0] != sent[1] || sent[1] != sent[2] ||
		!sameScore(history[0].ResumeScore, history[2].ResumeScore) || !sameScore(history[0].TargetScore, history[2].TargetScore) ||
		!slices.Equal(history[0].Detail.Tags, []string{"大小周", "抗压"}) {
		t.Fatalf("历史 %+v，JD %v，调用 %d", history, sent, len(f.model.requests))
	}
	view, err := f.s.Explain(ctx, 1, 1)
	must(t, err)
	if view.ClaimTitles["E05"] != "订单服务压测" || len(view.ClaimTitles) != 1 || view.Detail.ResumeSwing != 63 ||
		!slices.Equal(view.ResumeDimensions, jobs.ResumeDimensions) || !slices.Equal(view.TargetDimensions, jobs.TargetDimensions) {
		t.Fatalf("解释数据 %+v", view)
	}
}

func TestWeightChangeAppendsHistory(t *testing.T) {
	f := newFixture(t)
	ctx := t.Context()
	f.addJob(t, 1, jobs.Summary, "", &jobs.JDFields{Cities: []string{"上海"}, DailyPay: &jobs.Range{Min: 100, Max: 200}}, "open")
	f.addJob(t, 2, jobs.Summary, "", nil, "archived")
	writeFixture(t, f.db, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `INSERT INTO targets (id,name,job_type,created_at,updated_at)
		VALUES (2,'后端服务','intern',0,0)`)
		return err
	})
	f.p.targets = append(f.p.targets, profile.Target{ID: 2, JobType: profile.Intern, Prefs: f.p.targets[0].Prefs})
	must(t, f.s.Score(ctx, []int64{1, 2}, 1))
	for _, input := range []jobs.Weights{{"city": 6}, {"unknown": 1}, {"city": -1}} {
		if err := f.s.SetWeights(ctx, input); err == nil {
			t.Fatalf("接受了无效权重 %v", input)
		}
	}
	must(t, f.s.SetWeights(ctx, jobs.Weights{"city": 3}))
	must(t, f.s.SetWeights(ctx, jobs.Weights{"city": 3}))
	ran, err := f.queue.RunOne(ctx)
	must(t, err)
	if !ran {
		t.Fatal("权重修改没有排任务")
	}
	ran, err = f.queue.RunOne(ctx)
	must(t, err)
	if ran {
		t.Fatal("同一权重修改重复排任务")
	}
	rows, err := f.s.History(ctx, 1, 1)
	must(t, err)
	if len(rows) != 2 || rows[0].ID <= rows[1].ID || !sameScore(rows[0].TargetScore, scoreValue(75)) ||
		!sameScore(rows[1].TargetScore, scoreValue(50)) || rows[0].Detail.Weights["city"] != 3 || rows[1].Detail.Weights["city"] != 1 {
		t.Fatalf("评分历史 %+v", rows)
	}
	for _, test := range []struct {
		job, target int64
		count       int
	}{{1, 2, 1}, {2, 1, 1}, {2, 2, 0}} {
		rows, err := f.s.History(ctx, test.job, test.target)
		must(t, err)
		if len(rows) != test.count {
			t.Fatalf("岗位 %d 方向 %d 的历史 %+v", test.job, test.target, rows)
		}
	}
}

func TestEvalUsesStoredInputsAndRedactsCanaries(t *testing.T) {
	f := newFixture(t)
	ctx := t.Context()
	f.p.values = map[string]string{
		"profile.name": "金丝雀甲", "profile.phone": "199 0000 0001", "profile.email": "canary@example.invalid",
		"edu[0].major": "示例登记专业", "edu[0].school": "示例登记院校",
	}
	for key, value := range f.p.values {
		identity := strings.HasPrefix(key, "profile.")
		display := value
		if identity {
			display = "•••"
		}
		f.p.registry = append(f.p.registry, profile.RegistryEntry{
			RegistryField: profile.RegistryField{Key: key, Identity: identity}, Set: true, Display: display,
		})
		must(t, f.db.Registry(f.model.sealer).Put(ctx, key, value, "manual"))
	}
	canaries := "金丝雀甲、199 0000 0001、canary@example.invalid、示例登记专业、示例登记院校"
	f.p.experiences[0].Claims[0].Text = "用 Go 为订单服务编写压测脚本。" + canaries
	f.s.memory = testMemory{items: map[memory.Attr][]memory.Memory{
		memory.PrefCompanyLike: {{Status: memory.Active, Content: "从不外发的偏好全句，" + canaries, SendForm: "偏好国企"}},
	}}
	f.addJob(t, 1, jobs.Full, "熟练 Go。公司类型为国企。联系人为 "+canaries, nil, "open")
	var sent modelInput
	f.model.respond = func(req llmcall.Request) (string, error) {
		for _, m := range req.Call.Messages {
			for _, part := range m.Parts {
				for _, value := range f.p.values {
					if strings.Contains(part.Text, value) {
						t.Fatalf("发出的资料包含登记值 %q", value)
					}
				}
				if strings.Contains(part.Text, "从不外发的偏好全句") {
					t.Fatal("发送了记忆全文")
				}
			}
		}
		if req.Call.Task == llm.TaskParseJob {
			return "{}", nil
		}
		var input modelInput
		must(t, json.Unmarshal([]byte(req.Call.Messages[0].Parts[0].Text), &input))
		if input.Mode == "target" {
			if !slices.Equal(input.Preferences, []string{"偏好国企"}) {
				t.Fatalf("公司类型偏好 %+v", input.Preferences)
			}
			return `{"dimensions":{"company_type":{"score":90,"quote":"公司类型为国企"}}}`, nil
		}
		sent = input
		return fmt.Sprintf(`{"dimensions":{"skills":{"score":88,"claims":["E05","E99"],"quote":"熟练 Go","reason":%q}}}`, canaries), nil
	}
	must(t, f.s.Score(ctx, []int64{1}, 1))
	f.p.experiences[0].Claims[0].Text = "后来编辑的经历"
	writeFixture(t, f.db, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, "UPDATE jobs SET jd_text = '评分后更新的 JD', jd_fields = NULL WHERE id = 1")
		return err
	})
	input := EvalInput{JobID: 1, TargetID: 1, Corrected: EvalCorrection{
		ResumeScore: scoreValue(91), Dimensions: map[string]*int{"skills": scoreValue(93)},
	}, Note: canaries}
	path, err := f.s.AddEval(ctx, input)
	must(t, err)
	if filepath.Dir(path) != filepath.Join(f.db.Layout.Evals, "rank") || !sampleName.MatchString(filepath.Base(path)) {
		t.Fatalf("评测文件位置无效 %s", path)
	}
	raw, err := os.ReadFile(path)
	must(t, err)
	for _, value := range append([]string{"后来编辑的经历", "评分后更新的 JD"}, strings.Split(canaries, "、")...) {
		if strings.Contains(string(raw), value) {
			t.Fatalf("样例含不应持久化的文本 %q", value)
		}
	}
	var example evalSample
	must(t, json.Unmarshal(raw, &example))
	if example.PromptVersion != scoreVersion || example.ParseVersion != parseVersion ||
		len(example.Claims) != 1 || example.Claims[0] != sent.Claims[0] ||
		example.ResumeOutput == nil || !sameScore(example.ResumeOutput.Dimensions["skills"].Score, scoreValue(88)) ||
		!slices.Equal(example.ResumeOutput.Dimensions["skills"].Claims, []string{"E05", "E99"}) ||
		example.CompanyOutput == nil || !sameScore(example.CompanyOutput.Dimensions["company_type"].Score, scoreValue(90)) ||
		!sameScore(example.Corrected.ResumeScore, scoreValue(91)) {
		t.Fatalf("样例内容 %+v", example)
	}
	status, err := f.s.Evals(ctx, "rank")
	must(t, err)
	if status.Count != 1 || status.MinSamples != 20 || status.Ready {
		t.Fatalf("评测状态 %+v", status)
	}
}
