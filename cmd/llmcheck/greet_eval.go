package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"cv/internal/apply"
	"cv/internal/core/llmcall"
	"cv/internal/core/proposals"
	"cv/internal/gates"
	"cv/internal/llm"
	"cv/internal/llm/faux"
	"cv/internal/outreach"
	"cv/internal/secrets"
	"cv/internal/store"
	"cv/internal/store/sqlitegen"
)

// 评测复用模型脱敏与路由，服务商出错时直接报告给终端。
type evalActions struct{}

func (evalActions) Create(context.Context, proposals.Draft) (int64, error) {
	return 0, errors.New("评测期间无法创建服务商卡片")
}
func (evalActions) Resume(context.Context, int64) error {
	return errors.New("评测期间无法恢复队列任务")
}
func (evalActions) Withdraw(context.Context, string) error {
	return errors.New("评测期间无法修改卡片")
}

type fauxGreeting struct{}

func (fauxGreeting) Generate(ctx context.Context, req llm.ProviderRequest, emit func(string) error) (llm.ProviderResponse, error) {
	var facts struct {
		Claims   []struct{ Code, Text string } `json:"claims"`
		Identity apply.GreetingIdentity        `json:"identity_facts"`
	}
	parts := req.Messages[0].Parts
	if err := json.Unmarshal([]byte(parts[0].Text), &facts); err != nil {
		return llm.ProviderResponse{}, err
	}
	id := facts.Identity
	hook := id.Cohort
	if hook == "" && id.GraduationYear > 0 {
		hook = fmt.Sprintf("%02d届", id.GraduationYear%100)
	}
	hook += id.Degree
	if id.DaysPerWeek > 0 {
		if hook != "" {
			hook += "，"
		}
		hook += fmt.Sprintf("每周可实习%g天", id.DaysPerWeek)
	}
	if id.InternMonths > 0 {
		if id.DaysPerWeek > 0 {
			hook += fmt.Sprintf("，共%g个月", id.InternMonths)
		} else {
			if hook != "" {
				hook += "，"
			}
			hook += fmt.Sprintf("可实习%g个月", id.InternMonths)
		}
	}
	if hook != "" {
		hook += "，"
	}
	const opening, closing = "您好，", "方便发您简历吗？"
	codes := []string{}
	experience := ""
	if len(facts.Claims) > 0 {
		c := facts.Claims[0]
		codes = append(codes, c.Code)
		experience = fauxGreetingExcerpt(c.Text, gates.GreetingLimit-utf8.RuneCountInString(opening+hook+"。"+closing), false) + "。"
	}
	type item struct {
		Text  string   `json:"text"`
		Codes []string `json:"claim_codes"`
	}
	candidates := []item{
		{experience + "希望能进一步交流。", codes},
		{opening + hook + experience + closing, codes},
		{"我非常感兴趣，期待进一步沟通。", []string{}},
	}
	if len(parts) > 2 {
		candidates = candidates[1:2]
		var revision struct {
			MaxChars int      `json:"max_chars"`
			Codes    []string `json:"previous_claim_codes"`
		}
		if err := json.Unmarshal([]byte(parts[2].Text), &revision); err != nil {
			return llm.ProviderResponse{}, err
		}
		if revision.MaxChars > 0 {
			for _, c := range facts.Claims {
				if slices.Contains(revision.Codes, c.Code) {
					budget := revision.MaxChars - utf8.RuneCountInString(opening+hook+"。"+closing)
					excerpt := fauxGreetingExcerpt(c.Text, budget, true)
					candidates[0] = item{opening + hook + excerpt + "。" + closing, []string{c.Code}}
					break
				}
			}
		}
	}
	raw, err := json.Marshal(map[string]any{"candidates": candidates})
	if err != nil {
		return llm.ProviderResponse{}, err
	}
	return faux.New(faux.Step{Deltas: []string{string(raw)}, StopReason: "stop"}).Generate(ctx, req, emit)
}

// faux 只摘取来源里的完整分句，长要点优先保留带指标的分句。
func fauxGreetingExcerpt(text string, limit int, compress bool) string {
	text = strings.TrimRight(strings.TrimSpace(text), "。，；;")
	quantified := gates.GreetingHasResultNumber(text)
	if utf8.RuneCountInString(text) <= limit && !strings.ContainsAny(text, "；;\r\n") {
		return text
	}
	cuts := []string{"。；;\n\r", "。；;\n\r，"}
	if compress {
		cuts = append(cuts, "。；;\n\r，：:")
	}
	for _, separators := range cuts {
		for _, clause := range strings.FieldsFunc(text, func(r rune) bool { return strings.ContainsRune(separators, r) }) {
			clause = strings.TrimSpace(clause)
			if utf8.RuneCountInString(clause) <= limit && (!quantified || gates.GreetingHasResultNumber(clause)) {
				return clause
			}
		}
	}
	return text
}

func greetEval(ctx context.Context, args []string) error {
	flags := flag.NewFlagSet("greet-eval", flag.ContinueOnError)
	dir := flags.String("data-dir", os.Getenv("CV_DATA_DIR"), "本机应用数据目录，默认使用 CV 数据目录")
	real := flags.Bool("real", false, "使用本机配置的真实模型")
	target := flags.Int64("target", 0, "求职方向编号，默认当前方向")
	if err := flags.Parse(args); err != nil {
		return err
	}
	if *target < 0 || flags.NArg() == 0 {
		return errors.New("请提供至少一个正整数岗位编号，可用 --target 指定求职方向")
	}
	var jobs []int64
	for _, arg := range flags.Args() {
		id, err := strconv.ParseInt(arg, 10, 64)
		if err != nil || id <= 0 {
			return fmt.Errorf("岗位编号无效：%q", arg)
		}
		jobs = append(jobs, id)
	}
	if *dir == "" {
		base, err := os.UserConfigDir()
		if err != nil {
			return err
		}
		*dir = filepath.Join(base, "CV")
	}
	path, err := filepath.Abs(filepath.Join(*dir, "app.db"))
	if err != nil {
		return err
	}
	addr := url.URL{Scheme: "file", Path: filepath.ToSlash(path), RawQuery: "mode=ro"}
	source, err := sql.Open("sqlite", addr.String())
	if err != nil {
		return err
	}
	defer source.Close()
	if err := source.PingContext(ctx); err != nil {
		return fmt.Errorf("无法只读打开岗位库：%w", err)
	}
	work, err := os.MkdirTemp("", "greet-eval-work-*")
	if err != nil {
		return err
	}
	defer os.RemoveAll(work)
	db, err := store.Open(ctx, work)
	if err != nil {
		return err
	}
	defer db.Close()
	modelFile, err := evalSecrets(*dir, work, *real)
	if err != nil {
		return err
	}
	key, err := modelFile.MasterKey()
	if err != nil {
		return err
	}
	sealer, err := secrets.NewSealer(key)
	clear(key)
	if err != nil {
		return err
	}
	// 模型日志与占位符都写临时库。只复制脱敏必需的原格式登记值和模型设置。
	if err := copyEvalSettings(ctx, db, source); err != nil {
		return err
	}
	actions := evalActions{}
	modelDeps := llmcall.Deps{DB: db, Secrets: modelFile, Sealer: sealer, Proposals: actions, Withdrawer: actions, Queue: actions}
	mode := "real"
	if !*real {
		mode = "faux"
		modelDeps.Providers = func(string, llm.ProviderConfig) (llm.Provider, error) { return fauxGreeting{}, nil }
		if err := db.WriteSetting(ctx, "models.routing", llm.Routing{Main: llm.ModelRef{Provider: "faux", Model: "faux-greet"}}); err != nil {
			return err
		}
	}
	model, err := llmcall.New(modelDeps)
	if err != nil {
		return err
	}
	defer model.Close()
	s := outreach.New(outreach.Deps{DB: db, Registry: db.Registry(sealer), Caller: model, Gate: gates.New()})
	report, err := os.CreateTemp("", "greet-eval-*.md")
	if err != nil {
		return err
	}
	fmt.Fprintln(os.Stderr, "评测报告", report.Name())
	w := io.MultiWriter(os.Stdout, report)
	var md strings.Builder
	fmt.Fprintf(&md, "# 招呼语 v4 评测（%s）\n", mode)
	var failures []error
	for _, job := range jobs {
		fmt.Fprintf(&md, "\n## 岗位 %d\n\n", job)
		call, cancel := context.WithTimeout(ctx, 3*time.Minute)
		d, rounds, err := s.EvaluateGreeting(call, source, job, *target)
		cancel()
		if err != nil {
			failures = append(failures, fmt.Errorf("岗位 %d：%w", job, err))
			fmt.Fprintf(&md, "评测失败。%v\n", err)
			continue
		}
		selection := ""
		for i, round := range rounds {
			for j, c := range round {
				if c.Selected {
					selection = fmt.Sprintf("第 %d 轮候选 %d", i+1, j+1)
				}
				flags := "通过"
				if len(c.Findings) > 0 {
					raw, _ := json.Marshal(c.Findings)
					flags = string(raw)
				}
				evidence := "未引用要点"
				if len(c.QuantifiedClaimCodes) > 0 {
					evidence = "含结果数字的引用：" + strings.Join(c.QuantifiedClaimCodes, "、")
				} else if len(c.ClaimCodes) > 0 {
					evidence = "所引要点中未找到结果数字，可写有依据的定性成果"
				}
				fmt.Fprintf(&md, "- 第 %d 轮候选 %d · %s\n  - 引用 %v，得分 %d（钩子 %+d，成果 %+d，职责 %+d，称呼和请求 %+d，套话 %+d，技术词 %+d，长度 %+d）\n  - 成果依据：%s\n  - 闸门 %s，套话命中 %v\n", i+1, j+1, c.Text, c.ClaimCodes, c.Score.Total, c.Score.Hook, c.Score.Result, c.Score.Duty, c.Score.GreetingRequest, c.Score.Cliche, c.Score.Tech, c.Score.Length, evidence, flags, c.Score.SoftFlags)
				if c.CompressionIssue != "" {
					fmt.Fprintf(&md, "  - 压缩复核：%s\n", c.CompressionIssue)
				}
			}
		}
		fmt.Fprintf(&md, "\n选中%s（%s，%d 分） %s\n", selection, d.Status, d.Score.Total, d.Text)
	}
	_, err = io.WriteString(w, md.String())
	return errors.Join(errors.Join(failures...), err, report.Close())
}

func copyEvalSettings(ctx context.Context, db *store.DB, source *sql.DB) error {
	q := sqlitegen.New(source)
	fields, err := q.ListRegistryFields(ctx)
	if err != nil {
		return err
	}
	return db.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		dst := sqlitegen.New(tx)
		for _, f := range fields {
			err := dst.InsertRegistryField(ctx, sqlitegen.InsertRegistryFieldParams{Key: f.Key, Value: f.Value, Encrypted: f.Encrypted})
			if err != nil {
				return nil, err
			}
		}
		for _, key := range []string{"models.routing", "models.redact_names", "models.blocked"} {
			value, err := q.GetSetting(ctx, key)
			if errors.Is(err, sql.ErrNoRows) {
				continue
			}
			if err != nil {
				return nil, err
			}
			_, err = dst.PutSetting(ctx, sqlitegen.PutSettingParams{Key: key, Value: value})
			if err != nil {
				return nil, err
			}
		}
		return nil, nil
	})
}

// 只在临时目录初始化密钥；faux 不复制服务商凭据。
func evalSecrets(dir, work string, real bool) (*secrets.File, error) {
	var config struct {
		Master    json.RawMessage `json:"master_key"`
		Providers json.RawMessage `json:"providers"`
	}
	path := filepath.Join(dir, "secrets.json")
	info, err := os.Lstat(path)
	if err == nil {
		if !info.Mode().IsRegular() || info.Mode().Perm() != 0600 {
			return nil, errors.New("secrets.json 须为权限 0600 的普通文件")
		}
		f, err := os.Open(path)
		if err != nil {
			return nil, err
		}
		err = json.NewDecoder(f).Decode(&config)
		f.Close()
		if err != nil || len(config.Master) == 0 {
			return nil, errors.New("无法读取本机主密钥")
		}
	} else if real || !errors.Is(err, os.ErrNotExist) {
		return nil, err
	}
	configured := map[string]json.RawMessage{}
	if len(config.Master) > 0 {
		configured["master_key"] = config.Master
	}
	if real {
		configured["providers"] = config.Providers
	} else {
		configured["providers"] = json.RawMessage(`{"faux":{"kind":"openai"}}`)
	}
	raw, err := json.Marshal(configured)
	if err != nil {
		return nil, err
	}
	if err := os.WriteFile(filepath.Join(work, "secrets.json"), raw, 0600); err != nil {
		return nil, err
	}
	return secrets.Open(work)
}
