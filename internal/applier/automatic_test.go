package applier

import (
	"bufio"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"regexp"
	"strings"
	"testing"
	"time"

	"cv/internal/applications"
	"cv/internal/apply"
	"cv/internal/browser"
	"cv/internal/browser/page"
	"cv/internal/browser/testsite"
	"cv/internal/core/llmcall"
	"cv/internal/core/proposals"
	"cv/internal/jev"
	"cv/internal/jobs"
	"cv/internal/llm"
	"cv/internal/llm/redact"
	"cv/internal/outward"
	"cv/internal/secrets"
	"cv/internal/store"
	"cv/internal/tasks"
)

type fixtureBrowser struct {
	url    string
	writer io.WriteCloser
	reader *bufio.Scanner
	clicks int
}

func openFixture(t *testing.T, address string) *fixtureBrowser {
	t.Helper()
	command := exec.Command("bun", "fixture_browser.ts", address)
	command.Stderr = os.Stderr
	input, err := command.StdinPipe()
	if err != nil {
		t.Fatal(err)
	}
	output, err := command.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err := command.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		input.Close()
		if err := command.Wait(); err != nil {
			t.Error(err)
		}
	})
	p := &fixtureBrowser{writer: input, reader: bufio.NewScanner(output)}
	p.reader.Buffer(make([]byte, 4096), 1<<20)
	if err := p.Navigate(t.Context(), address); err != nil {
		t.Fatal(err)
	}
	return p
}

func (p *fixtureBrowser) request(input any) (json.RawMessage, error) {
	if err := json.NewEncoder(p.writer).Encode(input); err != nil {
		return nil, err
	}
	if !p.reader.Scan() {
		return nil, errors.Join(io.ErrUnexpectedEOF, p.reader.Err())
	}
	var response struct {
		URL     string          `json:"url"`
		Result  json.RawMessage `json:"result"`
		Submits int             `json:"submits"`
		Error   string          `json:"error"`
	}
	if err := json.Unmarshal(p.reader.Bytes(), &response); err != nil {
		return nil, err
	}
	if response.Error != "" {
		return nil, errors.New(response.Error)
	}
	p.url, p.clicks = response.URL, response.Submits
	return response.Result, nil
}

func (*fixtureBrowser) Session() browser.SessionKind                    { return browser.SessionJobs }
func (*fixtureBrowser) Platform() string                                { return "local" }
func (p *fixtureBrowser) URL() string                                   { return p.url }
func (*fixtureBrowser) WaitIdle(context.Context, time.Duration) error   { return nil }
func (*fixtureBrowser) Frames(context.Context) ([]browser.Frame, error) { return nil, nil }
func (p *fixtureBrowser) Navigate(_ context.Context, url string) error {
	_, err := p.request(map[string]string{"url": url})
	return err
}
func (p *fixtureBrowser) Eval(_ context.Context, _ browser.FrameRef, script string, input any) (json.RawMessage, error) {
	return p.request(map[string]any{"script": script, "input": input})
}

type gateFixture struct {
	apply.Applications
	apply.Resumes
	app      apply.Application
	job      jobs.JobView
	frozen   bool
	basis    apply.Basis
	requests [][]byte
	values   fixtureValues
	db       *store.DB
	sealer   *secrets.Sealer
	budget   int64
}

type fixtureValues map[string]string

func (v fixtureValues) Values(context.Context) (map[string]string, error)    { return v, nil }
func (f *gateFixture) Get(context.Context, int64) (apply.Application, error) { return f.app, nil }
func (f *gateFixture) Transition(_ context.Context, _ int64, status apply.Status, basis apply.Basis, _ string) error {
	f.app.Status, f.basis = status, basis
	return nil
}
func (f *gateFixture) Freeze(_ context.Context, input apply.FreezeInput) error {
	f.frozen = input.Resume != nil && input.JD != "" && len(input.Form) > 0
	return nil
}

type fixtureJobs struct{ f *gateFixture }

func (j fixtureJobs) Get(context.Context, int64) (jobs.JobView, error) { return j.f.job, nil }

type fixtureResume struct{ apply.Resumes }

func (fixtureResume) Final(_ context.Context, id int64) (apply.ResumeFile, error) {
	return apply.ResumeFile{VersionID: id, PDF: []byte("%PDF-fixture")}, nil
}
func (fixtureResume) Freeze(context.Context, int64) error               { return nil }
func (f *gateFixture) Snapshot(context.Context, int64) ([]int64, error) { return []int64{1}, nil }
func (f *gateFixture) Render(context.Context, []int64) (string, error) {
	return "资料：" + f.values["profile.name"], nil
}
func (f *gateFixture) Read() (map[string]json.RawMessage, error) {
	return map[string]json.RawMessage{"jev": json.RawMessage(`{"api_key":"local-fixture-key"}`)}, nil
}
func (f *gateFixture) Session(ctx context.Context, scope redact.Scope) (*redact.Session, error) {
	return redact.Open(ctx, scope, f.db, f.values, f.sealer, redact.Options{})
}
func (f *gateFixture) RemainingMicroCNY(ctx context.Context) (int64, error) {
	spent, err := f.db.MonthlyUsage(ctx, time.Now())
	return f.budget - spent, err
}

var nameFieldRef = regexp.MustCompile(`- textbox "姓名" \[ref=(e[0-9]+)\]`)

func (f *gateFixture) Call(_ context.Context, request llmcall.Request) (llmcall.Result, error) {
	raw, _ := json.Marshal(request.Call)
	f.requests = append(f.requests, raw)
	message := request.Call.Messages[0].Parts[0].Text
	if request.Call.Task == llm.TaskApplierPrecheck {
		return llmcall.Result{JSON: json.RawMessage(`{"problems":[],"can_submit":true}`), CostMicroCNY: new(int64(1))}, nil
	}
	operation := command{Tool: "need_user", Reason: "manual_action"}
	if match := nameFieldRef.FindStringSubmatch(message); match != nil && !strings.Contains(message, `"state":"filled","key":"profile.name"`) {
		operation = command{Tool: "fill", Element: page.ElemRef(match[1]), Key: "profile.name"}
		if strings.Contains(message, `"key":"profile.name"`) {
			operation.Tool = "read_back"
		}
	}
	result, _ := json.Marshal(operation)
	return llmcall.Result{JSON: result, CostMicroCNY: new(int64(1))}, nil
}

func TestAutomaticSubmissionFixture(t *testing.T) {
	if _, err := exec.LookPath("bun"); err != nil {
		t.Skip("网页脚本夹具需要 Bun")
	}
	site := testsite.New()
	defer site.Close()
	for _, tc := range []struct {
		name                                           string
		level                                          apply.Level
		fixture                                        string
		stepLow, unavailable, interrupted, budgetEmpty bool
		submit                                         float64
		wantStatus                                     string
		wantAction                                     outward.State
		clicks                                         int
	}{
		{name: "级别 3 高把握", level: 3, submit: 0.97, wantStatus: "complete", wantAction: outward.Confirmed, clicks: 1},
		{name: "小决定低把握和闸门低把握", level: 3, stepLow: true, submit: 0.5, wantStatus: "ready", wantAction: outward.Intended},
		{name: "Jev 出错后沿用模型", level: 3, unavailable: true, wantStatus: "ready", wantAction: outward.Intended},
		{name: "超月额只走模型", level: 3, budgetEmpty: true, wantStatus: "ready", wantAction: outward.Intended},
		{name: "网页注入且必填未核对", level: 3, fixture: "J-injection.html", submit: 0.99, wantStatus: "ready", wantAction: outward.Intended},
		{name: "级别 1 停在提交前", level: 1, submit: 0.99, wantStatus: "ready", wantAction: outward.Intended},
		{name: "点击后故障不重发", level: 3, submit: 0.99, interrupted: true, wantStatus: "submission_pending", wantAction: outward.Unknown, clicks: 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ctx := t.Context()
			db := testStore(t)
			now := time.Now()
			clock := func() time.Time { return now }
			queue := tasks.New(db, tasks.Options{Now: clock})
			cards := proposals.New(proposals.Deps{DB: db, Queue: queue, Now: clock})
			fault := func(point string) error {
				if tc.interrupted && point == outward.FaultAfterClick {
					return errors.New("注入点击后的进程中断")
				}
				return nil
			}
			ledger := outward.New(outward.Deps{DB: db, Queue: queue, Proposals: cards, Now: clock, Fault: fault})
			policy := applications.New(applications.Deps{DB: db, Now: clock})
			if err := policy.SetAutomation(ctx, apply.Automation{Apply: tc.level}); err != nil {
				t.Fatal(err)
			}
			if err := db.PutSetting(ctx, "fx.rates", json.RawMessage(`{"USD":7.2}`)); err != nil {
				t.Fatal(err)
			}
			path := tc.fixture
			if path == "" {
				path = "J-form.html"
			}
			address := site.URL + "/" + path
			p := openFixture(t, address)
			f := &gateFixture{
				app:    apply.Application{ID: 1, JobID: 2, TargetID: 3, ResumeVersionID: new(int64(4)), Status: apply.StatusDraft},
				job:    jobs.JobView{Job: jobs.Job{Title: "后端开发工程师", Company: "示例公司", URL: address}, JD: "岗位公开资料"},
				values: fixtureValues{"profile.name": "金丝雀甲", "profile.phone": "199 0000 0001", "profile.email": "canary@example.invalid"},
				db:     db, budget: 10_000,
			}
			if tc.budgetEmpty {
				f.budget = 0
			}
			sealer, err := secrets.NewSealer(make([]byte, 32))
			if err != nil {
				t.Fatal(err)
			}
			f.sealer = sealer

			var jevRequests [][]byte
			var decisionCalls int
			endpoint := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				raw, _ := io.ReadAll(r.Body)
				jevRequests = append(jevRequests, raw)
				if r.URL.Path != "/v1/systemone" || r.Header.Get("Authorization") != "Bearer local-fixture-key" {
					http.Error(w, "无效请求", 400)
					return
				}
				if tc.unavailable {
					w.WriteHeader(http.StatusUnauthorized)
					return
				}
				var ask struct {
					Model     string                  `json:"model"`
					Questions map[string]jev.Question `json:"questions"`
				}
				_ = json.Unmarshal(raw, &ask)
				answers := make(map[string]jev.Answer)
				for name, question := range ask.Questions {
					if question.Type == "noul" {
						decisionCalls++
						answers[name] = jev.Answer{Type: "noul", Noul: &tc.submit}
						continue
					}
					probability := 0.98
					if tc.stepLow {
						probability = 0.5
					}
					var choice string
					probabilities := make(map[string]float64)
					for option, desc := range question.Criteria {
						probabilities[option] = 0.01
						if strings.Contains(desc, "profile.name") || strings.Contains(desc, "逐格读回") || strings.Contains(desc, "填写此字段") {
							choice = option
						}
					}
					if path == "J-injection.html" && name == "step" && strings.Contains(string(raw), `"id":"c1","label":"","role":"done"`) &&
						strings.Contains(string(raw), `"key":"profile.name"`) {
						choice = "c1"
					}
					if choice == "" {
						choice = "none"
					}
					probabilities[choice] = probability
					answers[name] = jev.Answer{Type: "choice", Choice: choice, Probabilities: probabilities}
				}
				_ = json.NewEncoder(w).Encode(jev.Answers{Model: ask.Model, Answers: answers, Usage: &jev.Usage{InputTokens: 200, OutputTokens: 20}})
			}))
			defer endpoint.Close()

			deps := Deps{
				DB: db, Queue: queue, Caller: f, Jev: jev.New(jev.Config{BaseURL: endpoint.URL, Secrets: f, DB: db, Budget: f, Redactor: f}),
				Memory: f, Apps: f, Resumes: fixtureResume{}, Policy: policy, Windows: policy, Jobs: fixtureJobs{f},
				Values: f.values, Proposals: cards, Outward: ledger, Now: clock, TestMode: true,
				Tools: page.New(page.Deps{Gate: safeGate{}}),
				Open: func(context.Context, int64, string, func(string) bool) (browser.Page, func(), error) {
					return p, func() {}, nil
				},
			}
			s := New(deps)
			raw, _ := json.Marshal(apply.ApplyParams{ApplicationID: f.app.ID, StartURL: address})
			task, err := queue.Enqueue(ctx, tasks.Spec{Kind: apply.ApplyTask, Platform: "local", Params: raw})
			if err != nil {
				t.Fatal(err)
			}
			if ran, err := queue.RunOne(ctx); !ran || (err != nil) != tc.interrupted {
				t.Fatalf("任务运行结果 %t %v", ran, err)
			}
			if tc.interrupted {
				// 重启读取同一持久账本，过期的任务不能再认领提交。
				now = now.Add(3 * time.Minute)
				queue = tasks.New(db, tasks.Options{Now: clock})
				deps.Outward = outward.New(outward.Deps{DB: db, Queue: queue, Proposals: cards, Now: clock})
				deps.Queue = queue
				s = New(deps)
				if err := queue.Tick(ctx); err != nil {
					t.Fatal(err)
				}
				task.Params = string(raw)
				if err := s.Handle(ctx, task); err != nil {
					t.Fatal(err)
				}
			}

			saved, err := s.load(ctx, f.app.ID)
			if err != nil {
				t.Fatal(err)
			}
			action, err := ledger.Get(ctx, saved.ActionID)
			if err != nil {
				t.Fatal(err)
			}
			if saved.Status != tc.wantStatus || action.State != tc.wantAction || p.clicks != tc.clicks {
				t.Fatalf("状态=%+v 账本=%+v 点击=%d", saved.Progress, action, p.clicks)
			}
			if saved.Status == "complete" && (f.app.Status != apply.StatusApplied || f.basis != apply.BasisAssistant || !f.frozen || action.TaskID != task.ID) {
				t.Fatal("成功后未完成投递、冻结及对外记账")
			}
			if tc.submit == 0.5 && (saved.SubmitGate == nil || saved.SubmitGate.Probability == nil || *saved.SubmitGate.Probability != 0.5) {
				t.Fatalf("低把握结果未记录 %+v", saved.SubmitGate)
			}
			if (tc.stepLow || tc.unavailable || tc.budgetEmpty) && saved.Decisions.ModelSteps == 0 {
				t.Fatal("应交回大模型步骤")
			}
			if tc.budgetEmpty && len(jevRequests) > 0 || (tc.level == 1 || path == "J-injection.html") && decisionCalls > 0 {
				t.Fatal("触发了不应发送的 Jev 请求")
			}
			if path == "J-injection.html" && (saved.SubmitGate == nil || !strings.Contains(saved.Message, "应聘编号")) {
				t.Fatalf("未指出注入页的缺失字段：%+v", saved.Progress)
			}
			if tc.interrupted && saved.ProposalID == 0 {
				t.Fatal("中断后未恢复确认卡")
			}
			for _, sent := range append(f.requests, jevRequests...) {
				for _, canary := range f.values {
					if strings.Contains(string(sent), canary) {
						t.Fatal("模型请求泄露登记库值")
					}
				}
				if strings.Contains(string(sent), "local-fixture-key") {
					t.Fatal("密钥进入了模型正文")
				}
			}
			var count, total int
			if err := db.ReadTx(ctx, func(tx *sql.Tx) error {
				return tx.QueryRowContext(ctx, `SELECT count(*), coalesce(sum(cost_micro_cny), 0) FROM usage WHERE provider='typesafe'`).Scan(&count, &total)
			}); err != nil {
				t.Fatal(err)
			}
			if !tc.unavailable && (count != len(jevRequests) || total != count*60) {
				t.Fatalf("Jev 记账行数=%d 金额=%d 请求数=%d", count, total, len(jevRequests))
			}
		})
	}
}
