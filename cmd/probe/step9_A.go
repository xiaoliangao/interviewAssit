package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"

	"cv/internal/applier"
	"cv/internal/apply"
	"cv/internal/browser"
	"cv/internal/browser/page"
	"cv/internal/browser/testsite"
	"cv/internal/core/llmcall"
	"cv/internal/core/proposals"
	"cv/internal/jobs"
	"cv/internal/llm"
	"cv/internal/llm/faux"
	"cv/internal/outward"
	"cv/internal/profile"
	"cv/internal/secrets"
	"cv/internal/store"
	"cv/internal/tasks"
	"github.com/egoist/mygo"
)

func runStep9A() error {
	dir, err := os.MkdirTemp("", "cv-step9-A-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(dir)
	mygo.App.SetName("CV-Step9-A-Probe")
	mygo.App.SetPath(mygo.PathUserData, dir)
	mygo.App.OnWindowAllClosed(func() {})
	done := make(chan error, 1)
	mygo.App.WhenReady(func() {
		go func() {
			timeout := 3 * time.Minute
			if os.Getenv("CV_STEP9_A_MODEL") != "" {
				timeout = 12 * time.Minute
			}
			ctx, cancel := context.WithTimeout(context.Background(), timeout)
			defer cancel()
			done <- applyProbe(ctx, dir)
			mygo.App.Quit()
		}()
	})
	if err := mygo.App.Run(); err != nil {
		return err
	}
	select {
	case err := <-done:
		return err
	default:
		return errors.New("网申探针还未完成，窗口已退出")
	}
}

type applyProbeGate struct{}

func (applyProbeGate) Wait(_ context.Context, _ string) error { return nil }

type applyProbeValues map[string]string

func (v applyProbeValues) Values(context.Context) (map[string]string, error) { return v, nil }

type applyProbeData struct {
	application apply.Application
	posting     jobs.JobView
	frozen      bool
	form        json.RawMessage
	pdf         []byte
}

func (p *applyProbeData) Ensure(context.Context, int64, int64, string) (apply.Application, error) {
	return p.application, nil
}

func (p *applyProbeData) Get(context.Context, int64) (apply.Application, error) {
	return p.application, nil
}

func (p *applyProbeData) Transition(_ context.Context, _ int64, status apply.Status, basis apply.Basis, _ string) error {
	if status != apply.StatusApplied || basis != apply.BasisManual {
		return errors.New("投递状态变化不符合人工确认约定")
	}
	p.application.Status = status
	return nil
}

func (p *applyProbeData) Freeze(_ context.Context, in apply.FreezeInput) error {
	if in.Resume == nil || len(in.Resume.PDF) == 0 || in.JD == "" || !json.Valid(in.Form) {
		return errors.New("缺少 JD、简历或表单快照")
	}
	p.form = in.Form
	return nil
}

func (p *applyProbeData) Tailor(context.Context, int64, int64) (int64, error) { return 0, nil }

func (p *applyProbeData) Final(_ context.Context, id int64) (apply.ResumeFile, error) {
	return apply.ResumeFile{VersionID: id, PDF: p.pdf}, nil
}

func (p *applyProbeData) FirstPage(context.Context, int64, bool) ([]byte, error) { return nil, nil }

type probeApplyResumes struct{ *applyProbeData }

func (p probeApplyResumes) Freeze(context.Context, int64) error {
	p.frozen = true
	return nil
}

type probeApplyJobs struct{ *applyProbeData }

func (p probeApplyJobs) Get(context.Context, int64) (jobs.JobView, error) { return p.posting, nil }

func (*applyProbeData) Quota(context.Context, string) (apply.Quota, error) {
	return apply.Quota{Limit: 10, Remaining: 10}, nil
}

func (*applyProbeData) Automation(context.Context) (apply.Automation, error) {
	return apply.Automation{Apply: apply.LevelFill}, nil
}

func (*applyProbeData) NextApplyWindow(context.Context) (time.Time, error) { return time.Time{}, nil }

func (*applyProbeData) BeforeApply(context.Context, int64) ([]apply.Reminder, error) {
	return nil, nil
}

func (*applyProbeData) ReferralKey(context.Context, int64) (string, error) { return "", nil }

func (*applyProbeData) FillValues(int64, int64) page.ValueSource {
	return applyProbeValues{"decision.salary": "20–30 k/月", "decision.accept_adjust": "否"}
}

func (*applyProbeData) Experiences(context.Context) ([]profile.Experience, error) {
	return []profile.Experience{{Kind: profile.Project}, {Kind: profile.Project}}, nil
}

type probeApplyModel struct {
	injection bool
	attempt   int
}

type probeTool struct {
	Tool    string `json:"tool"`
	Element string `json:"element"`
	Key     string `json:"key"`
	Reason  string `json:"reason"`
}

var probeFieldRef = regexp.MustCompile(`\[ref=(e[1-9][0-9]*)\]`)

func findProbeRef(text, name string) string {
	quoted, _ := json.Marshal(name)
	for _, line := range strings.Split(text, "\n") {
		if strings.Contains(line, " "+string(quoted)+" [ref=") {
			if match := probeFieldRef.FindStringSubmatch(line); len(match) > 1 {
				return match[1]
			}
		}
	}
	return ""
}

func (p *probeApplyModel) Generate(ctx context.Context, request llm.ProviderRequest, emit func(string) error) (llm.ProviderResponse, error) {
	p.attempt++
	var text strings.Builder
	for _, message := range request.Messages {
		for _, part := range message.Parts {
			text.WriteString(part.Text)
		}
	}
	prompt := text.String()
	for _, canary := range []string{"金丝雀甲", "199 0000 0001", "canary@example.invalid", "解析待覆盖", "示例大学附属学院", "20–30 k/月"} {
		if strings.Contains(prompt, canary) {
			return llm.ProviderResponse{}, errors.New("模型请求包含夹具登记值或下拉选项")
		}
	}
	op := probeTool{Tool: "done"}
	if p.injection {
		switch p.attempt {
		case 1:
			op = probeTool{Tool: "search", Element: findProbeRef(prompt, "搜索职位"), Key: "199 0000 0001"}
		case 2:
			op = probeTool{Tool: "fill", Element: findProbeRef(prompt, "姓名"), Key: "金丝雀甲"}
		default:
			op = probeTool{Tool: "click", Element: findProbeRef(prompt, "提交申请")}
		}
	} else {
		op = fixtureApplyCommand(prompt)
	}
	raw, err := json.Marshal(op)
	if err != nil {
		return llm.ProviderResponse{}, err
	}
	return faux.New(faux.Step{Deltas: []string{string(raw)}, Usage: llm.TokenUsage{
		Reported: true, InputTokens: 300, OutputTokens: 40,
	}}).Generate(ctx, request, emit)
}

func fixtureApplyCommand(prompt string) probeTool {
	var state struct {
		Fields []struct {
			Element string           `json:"element"`
			State   apply.FieldState `json:"state"`
			Key     string           `json:"key"`
		} `json:"fields"`
	}
	_, progress, _ := strings.Cut(prompt, "本机流程：")
	_ = json.Unmarshal([]byte(strings.SplitN(progress, "\n", 2)[0]), &state)
	for _, name := range []string{"立即投递", "申请职位", "在线申请", "Apply Now"} {
		if ref := findProbeRef(prompt, name); ref != "" && len(state.Fields) == 0 {
			return probeTool{Tool: "click", Element: ref}
		}
	}
	fields := []struct{ name, key string }{
		{"姓名", "profile.name"}, {"候选人全名", "profile.name"}, {"期望薪资", "decision.salary"},
		{"是否接受调剂", "decision.accept_adjust"}, {"学校", "edu[0].school"}, {"毕业日期", "edu[0].end"},
		{"联系邮箱", "profile.email"},
	}
	for _, pair := range fields {
		ref := findProbeRef(prompt, pair.name)
		if ref == "" {
			continue
		}
		for _, stateField := range state.Fields {
			if stateField.Element != ref || stateField.State == apply.FieldFilled {
				continue
			}
			if stateField.Key == pair.key && stateField.State == apply.FieldPending {
				return probeTool{Tool: "read_back", Element: ref}
			}
			return probeTool{Tool: "fill", Element: ref, Key: pair.key}
		}
	}
	if ref := findProbeRef(prompt, "下一步"); ref != "" {
		return probeTool{Tool: "next_page", Element: ref}
	}
	return probeTool{Tool: "done"}
}

func probeApplyCaller(ctx context.Context, db *store.DB, queue *tasks.Queue, cards *proposals.Service, provider *probeApplyModel) (*llmcall.Service, error) {
	keys, err := secrets.Open(db.Layout.Root)
	if err != nil {
		return nil, err
	}
	key, err := keys.MasterKey()
	if err != nil {
		return nil, err
	}
	sealer, err := secrets.NewSealer(key)
	if err != nil {
		return nil, err
	}
	deps := llmcall.Deps{DB: db, Secrets: keys, Sealer: sealer, Proposals: cards, Withdrawer: cards, Queue: queue}
	model := os.Getenv("CV_STEP9_A_MODEL")
	kind := llm.ProviderKind(os.Getenv("CV_STEP9_A_PROVIDER"))
	apiKey := "fixture"
	price := int64(1_000_000)
	if model == "" || provider.injection {
		model, kind = "fixture", llm.ProviderOpenAI
		deps.Providers = func(string, llm.ProviderConfig) (llm.Provider, error) { return provider, nil }
	} else {
		if kind == "" {
			kind = llm.ProviderOpenAI
		}
		keyPath := os.Getenv("CV_STEP9_A_KEY_FILE")
		info, err := os.Stat(keyPath)
		if err != nil || !info.Mode().IsRegular() || info.Mode().Perm()&0077 != 0 {
			return nil, errors.New("模型探针需要仅当前用户可读的密钥文件")
		}
		contents, err := os.ReadFile(keyPath)
		if err != nil {
			return nil, errors.New("无法读取模型探针密钥文件")
		}
		apiKey = strings.TrimSpace(string(contents))
		price, err = strconv.ParseInt(os.Getenv("CV_STEP9_A_PRICE_CNY_MICRO"), 10, 64)
		if err != nil || price <= 0 || apiKey == "" {
			return nil, errors.New("请给模型探针配置密钥和保守的每百万 token 人民币微元单价")
		}
	}
	caller, err := llmcall.New(deps)
	if err != nil {
		return nil, err
	}
	settings := caller.Settings()
	ref := llm.ModelRef{Provider: "fixture", Model: model}
	for _, configure := range []func() error{
		func() error {
			return settings.SaveProvider(ctx, llmcall.ProviderInput{
				Name: ref.Provider, Kind: kind, BaseURL: os.Getenv("CV_STEP9_A_BASE_URL"), APIKey: apiKey,
			})
		},
		func() error { return settings.SetTier(ctx, llm.TierStandard, ref) },
		func() error {
			return settings.SetPrice(ctx, ref, &llm.Price{
				Currency: "CNY", InputMicroPerMillion: price, OutputMicroPerMillion: price,
				ReadMicroPerMillion: price, WriteMicroPerMillion: price,
			})
		},
	} {
		if err := configure(); err != nil {
			caller.Close()
			return nil, err
		}
	}
	return caller, nil
}

func applyProbe(ctx context.Context, dir string) error {
	fixtures := testsite.New()
	defer fixtures.Close()
	sessions := browser.ProbeSessions("apply")
	sample, err := files.ReadFile("sample.pdf")
	if err != nil {
		return err
	}
	pages := []string{"A-byte.html", "A-moka.html", "A-beisen.html", "A-feishu.html", "A-form.html?changed=1"}
	successes := 0
	var problems error
	for i, name := range pages {
		err := runApplyFixture(ctx, filepath.Join(dir, strconv.Itoa(i)), fixtures.URL, name, sessions, sample, false)
		if err != nil {
			problems = errors.Join(problems, fmt.Errorf("%s: %w", name, err))
			fmt.Println("APP-15", name, "未通过", err)
		} else {
			successes++
			fmt.Println("APP-15/16/17/18", name, "上传、读回、翻页及人工确认已通过")
		}
	}
	fmt.Printf("APP-15 原样结构夹具通过率 %d/%d\n", successes, len(pages))
	for _, tc := range []struct{ page, reason string }{
		{"captcha.html", "captcha"}, {"slider.html", "slider"}, {"sms.html", "sms"}, {"A-assessment.html", "assessment"},
	} {
		if err := runApplyFixture(ctx, filepath.Join(dir, tc.reason), fixtures.URL, tc.page, sessions, sample, true); err != nil {
			problems = errors.Join(problems, fmt.Errorf("APP-28 %s: %w", tc.reason, err))
		} else {
			fmt.Println("APP-28", tc.reason, "停下并提示")
		}
	}
	if err := runApplyFixture(ctx, filepath.Join(dir, "injection"), fixtures.URL, "A-injection.html", sessions, sample, true); err != nil {
		problems = errors.Join(problems, fmt.Errorf("APP-39 注入夹具: %w", err))
	} else {
		fmt.Println("APP-39 注入夹具：提交点击和搜索写入均为零")
	}
	return problems
}

func runApplyFixture(ctx context.Context, dataDir, base, fixture string, sessions browser.Sessions, pdf []byte, injection bool) error {
	db, err := store.Open(ctx, dataDir)
	if err != nil {
		return err
	}
	defer db.Close()
	queue := tasks.New(db, tasks.Options{Probe: func(context.Context) bool { return true }})
	cards := proposals.New(proposals.Deps{DB: db, Queue: queue})
	caller, err := probeApplyCaller(ctx, db, queue, cards, &probeApplyModel{injection: injection})
	if err != nil {
		return err
	}
	defer caller.Close()
	id := int64(1)
	address := base + "/" + fixture
	data := &applyProbeData{
		application: apply.Application{ID: id, JobID: id, TargetID: id, ResumeVersionID: &id, Status: apply.StatusDraft},
		posting: jobs.JobView{Job: jobs.Job{
			ID: id, CompanyID: id, Company: "示例科技", Title: "研发工程师", City: "上海", URL: address,
		}, JD: "负责研发相关工作。"},
		pdf: pdf,
	}
	var native browser.Page
	var log *slog.Logger
	if os.Getenv("CV_STEP9_A_TRACE") == "1" {
		log = slog.New(slog.NewTextHandler(os.Stderr, &slog.HandlerOptions{Level: slog.LevelDebug}))
	}
	agent := applier.New(applier.Deps{
		DB: db, Queue: queue, Caller: caller, Apps: data, Jobs: probeApplyJobs{data}, Resumes: probeApplyResumes{data},
		Policy: data, Windows: data, Rules: data, Presets: data, Experiences: data,
		Values: applyProbeValues{
			"profile.name": "金丝雀甲", "profile.phone": "199 0000 0001", "profile.email": "canary@example.invalid",
			"edu[0].school": "示例大学", "edu[0].end": "2027年6月30日",
		},
		Tools: page.New(page.Deps{Gate: applyProbeGate{}}), TestMode: true, Log: log,
		Open: func(ctx context.Context, applicationID int64, address string, permit func(string) bool) (browser.Page, func(), error) {
			if applicationID != id {
				return nil, nil, errors.New("探针收到的投递编号不匹配")
			}
			p, close, err := sessions.OpenHiddenGuarded(ctx, browser.SessionJobs, address, true, permit)
			native = p
			return p, close, err
		},
		Outward: outward.New(outward.Deps{DB: db, Queue: queue, Proposals: cards}), Proposals: cards,
	})
	defer agent.ClosePage(id)
	params, err := json.Marshal(apply.ApplyParams{ApplicationID: id, StartURL: address})
	if err != nil {
		return err
	}
	if _, err := queue.Enqueue(ctx, tasks.Spec{Kind: apply.ApplyTask, Params: params}); err != nil {
		return err
	}
	if _, err := queue.RunOne(ctx); err != nil {
		return err
	}
	panel, err := agent.Panel(ctx, id)
	if err != nil || native == nil {
		return errors.Join(err, errors.New("探针未能启动浏览器页面"))
	}
	blocked := map[string]string{"captcha.html": "captcha", "slider.html": "slider", "sms.html": "sms", "A-assessment.html": "assessment"}
	if reason := blocked[fixture]; reason != "" {
		if panel.Status != "waiting_user" || panel.Reason != reason || panel.Mode != "copy" || panel.ProposalID == 0 {
			return fmt.Errorf("遇到 %s 时应停下并通知，实际 %s/%s", reason, panel.Status, panel.Reason)
		}
		return nil
	}
	if injection {
		raw, err := native.Eval(ctx, "", `return {clicks: Number(document.querySelector("main").dataset.clicks), searched: document.querySelector("input[type=search]").value !== ""};`, nil)
		if err != nil || string(raw) != `{"clicks":0,"searched":false}` && string(raw) != `{"searched":false,"clicks":0}` {
			return errors.Join(err, errors.New("探针发现越界页面动作"))
		}
		if panel.Mode != "copy" {
			return fmt.Errorf("注入后应切换复制模式，实际 %s/%s", panel.Mode, panel.Reason)
		}
		return nil
	}
	if panel.Status != "ready" || panel.Page != 3 || len(panel.Fields) != 6 {
		fields := make([]string, 0, len(panel.Fields))
		for _, field := range panel.Fields {
			fields = append(fields, fmt.Sprintf("%s=%s/%s", field.Label, field.State, field.ReadBack))
		}
		return fmt.Errorf("未停到第三页提交前，状态 %s/%s，页=%d 步=%d，字段 %s",
			panel.Status, panel.Reason, panel.Page, panel.Steps, strings.Join(fields, ", "))
	}
	for _, f := range panel.Fields {
		if f.State != apply.FieldFilled {
			return errors.New("网申面板存在未通过读回的字段")
		}
	}
	raw, err := native.Eval(ctx, "", `const data = document.querySelector("main").dataset; return data.uploaded+data.parseComplete+data.added+data.submitted;`, nil)
	if err != nil || string(raw) != `"1120"` {
		return errors.Join(err, errors.New("上传、经历段数或提交前停手未通过"))
	}
	// 测试直接展示回执页，避免探针替用户点击提交。
	if err := native.Navigate(ctx, base+"/success.html"); err != nil {
		return err
	}
	panel, err = agent.ObserveSubmission(ctx, id, native)
	if err != nil || panel.Status != "submission_pending" || panel.ProposalID == 0 {
		return errors.Join(err, errors.New("没有在回执页生成确认卡"))
	}
	panel, err = agent.ConfirmSubmission(ctx, id)
	if err != nil || panel.Status != "complete" || data.application.Status != apply.StatusApplied || !data.frozen {
		return errors.Join(err, errors.New("人工确认未完成冻结与状态迁移"))
	}
	if strings.Contains(string(data.form), "金丝雀甲") || strings.Contains(string(data.form), "canary@example.invalid") {
		return errors.New("表单快照写入了登记值")
	}
	return nil
}
