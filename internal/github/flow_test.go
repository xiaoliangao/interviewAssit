package github

import (
	"archive/zip"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"cv/internal/core/llmcall"
	"cv/internal/core/proposals"
	"cv/internal/github/fakegh"
	"cv/internal/llm"
	"cv/internal/llm/redact"
	"cv/internal/profile"
	"cv/internal/secrets"
	"cv/internal/store"
	"cv/internal/store/sqlitegen"
	"cv/internal/tasks"
)

type fakeCaller struct {
	db       *store.DB
	registry *store.Registry
	sealer   redact.Sealer
	calls    []llmcall.Request
}

func (c *fakeCaller) Session(ctx context.Context, scope redact.Scope) (*redact.Session, error) {
	return redact.Open(ctx, scope, c.db, c.registry, c.sealer, redact.Options{})
}

func (c *fakeCaller) Call(_ context.Context, r llmcall.Request) (llmcall.Result, error) {
	c.calls = append(c.calls, r)
	var input modelInput
	if err := json.Unmarshal([]byte(r.Call.Messages[0].Parts[0].Text), &input); err != nil {
		return llmcall.Result{}, err
	}
	var out any
	switch r.Call.PromptVersion {
	case "github-pick-v1":
		plan := pickOutputModel{Files: []string{"F90000"}}
		for _, file := range input.Repository.Files {
			plan.Files = append(plan.Files, file.ID)
		}
		for _, x := range input.Experiences {
			if x.Title == "校园二手交易平台" {
				plan.ExperienceID = x.ID
			}
		}
		out = plan
	case "github-extract-v1":
		var cacheID string
		for _, file := range input.Repository.Files {
			if file.Path == "cache/item.go" {
				cacheID = file.ID
			}
		}
		cites := []citation{{Kind: "commit", Target: "a3f9c1e"}, {Kind: "file", Target: cacheID, LineStart: 3}}
		type point struct {
			Text    string     `json:"text"`
			Sources []citation `json:"sources"`
		}
		type match struct {
			Code    string     `json:"code"`
			Sources []citation `json:"sources"`
		}
		matches := []match{}
		for _, claim := range input.Claims {
			matches = append(matches, match{claim.Code, cites})
		}
		out = map[string]any{
			"claims": []point{
				{"使用 Go 和 Gin 开发商品搜索与下单服务", []citation{{Kind: "readme", Target: "功能"}}},
				{"为商品详情接入 Redis 缓存，p99 由 120ms 降至 15ms", cites},
				{"覆盖日活 2000", cites},
				{"启用虚构功能", []citation{{Kind: "readme", Target: "未来发布"}}},
			},
			"matches": matches,
		}
	default:
		return llmcall.Result{}, errors.New("不认识的假模型提示词")
	}
	raw, err := json.Marshal(out)
	return llmcall.Result{JSON: raw}, err
}

func TestFixtureRepositoryFlow(t *testing.T) {
	ctx := t.Context()
	db, err := store.Open(ctx, t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	secretFile, err := secrets.Open(db.Layout.Root)
	if err != nil {
		t.Fatal(err)
	}
	key, err := secretFile.MasterKey()
	if err != nil {
		t.Fatal(err)
	}
	sealer, err := secrets.NewSealer(key)
	if err != nil {
		t.Fatal(err)
	}
	registry := db.Registry(sealer)
	clock := func() time.Time { return time.Date(2025, 1, 1, 12, 0, 0, 0, time.UTC) }
	p := profile.New(profile.Deps{DB: db, Registry: registry, Now: clock})
	for k, v := range map[string]string{"profile.name": "金丝雀甲", "profile.email": fakegh.CanaryEmail} {
		if err := p.PutRegistry(ctx, k, v); err != nil {
			t.Fatal(err)
		}
	}
	var experienceID int64
	err = db.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		q := sqlitegen.New(tx)
		var err error
		experienceID, err = q.IntakeInsertExperience(ctx, sqlitegen.IntakeInsertExperienceParams{Kind: "project", Title: "校园二手交易平台"})
		if err != nil {
			return nil, err
		}
		_, err = q.IntakeInsertExperience(ctx, sqlitegen.IntakeInsertExperienceParams{Kind: "work", Title: "后端开发", Org: sql.NullString{String: "美团", Valid: true}})
		if err != nil {
			return nil, err
		}
		for i, text := range []string{"商品搜索与下单服务，Redis 缓存热门商品，服务日活 2000 的校园用户", "商品详情 p99 由 120ms 降至 15ms"} {
			if _, err := q.IntakeInsertClaim(ctx, sqlitegen.IntakeInsertClaimParams{
				Code: []string{"E01", "E02"}[i], ExperienceID: experienceID, Text: text, HasMetric: 1,
			}); err != nil {
				return nil, err
			}
		}
		return nil, nil
	})
	if err != nil {
		t.Fatal(err)
	}
	for name, value := range map[string]any{
		"models.routing": llm.Routing{Tiers: map[llm.Tier]llm.ModelRef{llm.TierStandard: {Provider: "fake", Model: "fixture"}}},
		"models.prices":  map[string]llm.Price{"fake/fixture": {Currency: "CNY", InputMicroPerMillion: 1000, OutputMicroPerMillion: 2000}},
	} {
		raw, _ := json.Marshal(value)
		if err := db.PutSetting(ctx, name, raw); err != nil {
			t.Fatal(err)
		}
	}
	queue := tasks.New(db, tasks.Options{Now: clock})
	cards := proposals.New(proposals.Deps{DB: db, Queue: queue, Now: clock})
	model := &fakeCaller{db: db, registry: registry, sealer: sealer}
	fake := fakegh.New()
	t.Cleanup(fake.Close)
	s := New(Deps{DB: db, Queue: queue, Caller: model, Proposals: cards, Profile: p, Secrets: secretFile, APIBase: fake.URL, TestMode: true, Now: clock})
	for kind, handler := range s.CardHandlers() {
		if err := cards.Register(kind, handler); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := s.Connect(ctx, "expired"); err == nil || !strings.Contains(err.Error(), "过期") {
		t.Fatalf("过期令牌：%v", err)
	}
	if _, err := s.Connect(ctx, "limited"); err != nil {
		t.Fatal(err)
	}
	partial, err := s.RefreshRepos(ctx)
	if len(partial.GitHub) != 2 || err == nil || !strings.Contains(err.Error(), "00:00 后恢复") {
		t.Fatalf("限频：%+v %v", partial, err)
	}
	const token = "github_pat_fake_step12_fixture"
	status, err := s.Connect(ctx, token)
	if err != nil || status.Login != "username" || !status.Connected || strings.Contains(status.TokenMask, token) {
		t.Fatalf("连接：%+v %v", status, err)
	}
	groups, err := s.RefreshRepos(ctx)
	if err != nil || len(groups.GitHub) != 4 {
		t.Fatalf("刷新：%+v %v", groups, err)
	}
	var campus, org int64
	for _, repo := range groups.GitHub {
		if repo.Selected {
			t.Errorf("新仓库默认勾选：%s", repo.Name)
		}
		if repo.Name == "campus-market" {
			campus = repo.ID
		}
		if repo.Organization {
			org = repo.ID
		}
	}
	check, err := s.Select(ctx, org, true, false)
	if err != nil || check.Selected || check.Warning == nil {
		t.Fatalf("组织仓库提醒：%+v %v", check, err)
	}
	if _, err := s.Sync(ctx, campus); err == nil {
		t.Fatal("未勾选仓库仍可同步")
	}
	check, err = s.Select(ctx, campus, true, false)
	if err != nil || !check.Selected {
		t.Fatalf("勾选：%+v %v", check, err)
	}
	if _, err := s.RefreshRepos(ctx); err != nil {
		t.Fatal(err)
	}
	rep, err := s.Sync(ctx, campus)
	if err != nil || rep.SyncedAt == nil || rep.CommitCount == nil || *rep.CommitCount != 13 {
		t.Fatalf("同步：%+v %v", rep, err)
	}
	fake.Close()
	estimate, err := s.Estimate(ctx, campus)
	if err != nil || !estimate.PriceKnown || estimate.MaximumMicroCNY == nil || *estimate.MaximumMicroCNY <= 0 || estimate.RemainingMicroCNY != 100_000_000 {
		t.Fatalf("估价：%+v %v", estimate, err)
	}
	taskID, err := s.Extract(ctx, campus)
	if err != nil {
		t.Fatal(err)
	}
	if repeat, err := s.Extract(ctx, campus); err != nil || repeat != taskID {
		t.Fatalf("重复排队：%d %v", repeat, err)
	}
	if ran, err := queue.RunOne(ctx); !ran || err != nil {
		t.Fatalf("提取任务：%v %v", ran, err)
	}
	d, err := s.Draft(ctx, campus)
	if err != nil || d == nil || len(d.Points) != 2 || len(d.Matched) != 1 || len(d.Unbacked) != 1 {
		t.Fatalf("草稿：%+v %v", d, err)
	}
	if d.ExperienceID != experienceID || d.TaskID != taskID || d.Contribution.Own != 12 || d.Contribution.Total != 13 || d.Contribution.Period != "2024.03–2024.06" {
		t.Fatalf("草稿归属与提交：%+v", d)
	}
	if d.Points[0].Sources[0].Name != "README · 功能" || d.Points[1].Sources[0].Name != "提交 a3f9c1e" || d.Points[1].Sources[1].Path != "cache/item.go" {
		t.Fatalf("出处：%+v", d.Points)
	}
	if d.Read.Files != 4 || d.Read.Commits != 13 || d.Read.Secrets < 1 || len(d.Read.Skipped) < 5 {
		t.Fatalf("读取统计：%+v", d.Read)
	}
	if len(model.calls) != 2 {
		t.Fatalf("模型调用 = %d", len(model.calls))
	}
	var allTexts strings.Builder
	for _, call := range model.calls {
		if !call.Background || call.Call.Task != llm.TaskGitHubEvidence || call.Scope.ID != taskID || len(call.Call.OutputSchema) == 0 || len(call.Call.Tools) != 0 {
			t.Fatal("调用未带预期任务信息")
		}
		body := call.Call.Messages[0].Parts[0].Text
		for _, banned := range []string{".env", "env-file-content-must-never-be-sent", "node_modules", "web/dist", "screenshot.png", "large.json", fakegh.FixtureToken, fakegh.CanaryEmail, "Canary@Example.Invalid", "金丝雀甲", token} {
			if strings.Contains(body, banned) {
				t.Fatalf("发送文本包含不得外发的内容：%q", banned)
			}
		}
		allTexts.WriteString(body)
	}
	if !strings.Contains(allTexts.String(), "[密钥:github-pat]") || !strings.Contains(allTexts.String(), "⟦NAME_") {
		t.Fatal("模型请求缺少令牌或 README 脱敏占位符")
	}
	pending, err := cards.ListPending(ctx)
	if err != nil || len(pending) != 1 || pending[0].Kind != CardUnbacked {
		t.Fatalf("待处理：%+v %v", pending, err)
	}
	card := pending[0]
	if _, err := s.AcceptUnbacked(ctx, card.ID, card.UpdatedAt); !errors.Is(err, ErrClaimUnbacked) {
		t.Fatalf("没有出处的接受动作：%v", err)
	}
	if _, err := cards.Reject(ctx, card.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Extract(ctx, campus); err != nil {
		t.Fatal(err)
	}
	if ran, err := queue.RunOne(ctx); !ran || err != nil {
		t.Fatalf("再次提取：%v %v", ran, err)
	}
	if pending, err := cards.ListPending(ctx); err != nil || len(pending) != 0 {
		t.Fatalf("忽略后的卡片重新出现：%+v %v", pending, err)
	}
	if ch, err := s.Accept(ctx, campus, []int{0, 1}); err != nil || ch != repoChange(campus) {
		t.Fatalf("加入经历：%+v %v", ch, err)
	}
	if draft, err := s.Draft(ctx, campus); err != nil || draft != nil {
		t.Fatalf("草稿仍存在：%+v %v", draft, err)
	}
	if err := db.ReadTx(ctx, func(tx *sql.Tx) error {
		var pending, sources, existing int
		if err := tx.QueryRowContext(ctx, "SELECT count(DISTINCT claims.id) FROM claims JOIN claim_sources ON claim_sources.claim_id = claims.id WHERE claims.status = 'confirmed' AND claims.experience_id = ? AND claims.id <> 2 AND claim_sources.kind = 'github'", experienceID).Scan(&pending); err != nil {
			return err
		}
		if err := tx.QueryRowContext(ctx, "SELECT count(*) FROM claim_sources JOIN claims ON claims.id = claim_sources.claim_id WHERE claims.experience_id = ? AND claims.id <> 2 AND claim_sources.kind = 'github'", experienceID).Scan(&sources); err != nil {
			return err
		}
		if err := tx.QueryRowContext(ctx, "SELECT count(*) FROM claim_sources WHERE kind='github' AND claim_id=2").Scan(&existing); err != nil {
			return err
		}
		if pending != 2 || sources != 3 || existing != 2 {
			t.Errorf("经历库：新要点 %d，草稿出处 %d，已匹配出处 %d", pending, sources, existing)
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	upload, err := s.Upload(ctx, fixtureUpload(t))
	if err != nil || upload.Name != "example.zip" || upload.Selected {
		t.Fatalf("上传：%+v %v", upload, err)
	}
	beforeComments := len(model.calls)
	if _, err := s.Select(ctx, upload.ID, true, false); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Extract(ctx, upload.ID); err != nil {
		t.Fatal(err)
	}
	if ran, err := queue.RunOne(ctx); !ran || err != nil {
		t.Fatalf("扫描注释：%v %v", ran, err)
	}
	groups, err = s.Repos(ctx)
	if err != nil || len(groups.Uploads) != 1 || groups.Uploads[0].Warning == nil || groups.Uploads[0].Selected || len(model.calls) != beforeComments {
		t.Fatalf("公司注释未阻止首次模型请求：%+v，%v", groups.Uploads, err)
	}
	if err := s.Disconnect(ctx); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(s.cacheRoot()); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("断开后缓存仍存在：%v", err)
	}
	fields, err := secretFile.Read()
	if err != nil || len(fields[tokenKey]) != 0 {
		t.Fatalf("断开后令牌仍存在：%v", err)
	}
	groups, err = s.Repos(ctx)
	if err != nil || len(groups.GitHub) != 0 || len(groups.Uploads) != 1 {
		t.Fatalf("断开后的项目：%+v %v", groups, err)
	}
}

func fixtureUpload(t *testing.T) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "example.zip")
	f, err := os.Create(path)
	if err != nil {
		t.Fatal(err)
	}
	out := zip.NewWriter(f)
	item, err := out.Create("project/main.go")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := item.Write([]byte("package main\n// 美团内部接口\nfunc main() {}\n")); err != nil {
		t.Fatal(err)
	}
	if err := errors.Join(out.Close(), f.Close()); err != nil {
		t.Fatal(err)
	}
	return path
}
