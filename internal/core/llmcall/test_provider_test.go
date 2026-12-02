package llmcall

import (
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"

	"cv/internal/llm"
	"cv/internal/llm/faux"
)

// 设置 · 模型「测试连接」：读模型列表不花 token；列出三档里不在列表里的型号；
// key 无效直接报错；接口不提供列表时退回 1 token 的请求。
func TestTestProvider(t *testing.T) {
	status := http.StatusOK
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/models" || r.Header.Get("Authorization") != "Bearer test-key-1234" {
			http.NotFound(w, r)
			return
		}
		if status != http.StatusOK {
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(status)
			_, _ = w.Write([]byte(`{"error":{"message":"bad","type":"invalid_request_error","code":"invalid_api_key"}}`))
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"object":"list","data":[{"id":"zeta","object":"model"},{"id":"alpha","object":"model","context_length":123456},{"id":"alpha","object":"model"}]}`))
	}))
	defer server.Close()

	app := newTestApp(t, map[string]*faux.Provider{providerName: faux.New(faux.Step{Deltas: []string{"OK"}})})
	ctx := t.Context()
	must(t, app.s.Settings().SaveProvider(ctx, ProviderInput{Name: providerName, Kind: llm.ProviderOpenAI,
		BaseURL: server.URL + "/v1", APIKey: "test-key-1234"}))

	got, err := app.s.Settings().TestProvider(ctx, providerName)
	must(t, err)
	if !got.OK || !got.Listed || !slices.Equal(got.Models, []string{"alpha", "zeta"}) || !slices.Equal(got.Missing, []string{mainModel.Model}) {
		t.Fatalf("列表成功：%+v", got)
	}

	must(t, app.s.Settings().SetTask(ctx, llm.TaskAssistant, llm.TaskRoute{Model: llm.ModelRef{Provider: providerName, Model: "alpha"}}))
	status = http.StatusUnauthorized
	window, err := app.s.ContextWindow(ctx)
	if err != nil || window != 123456 {
		t.Fatalf("助手应读取此型号的缓存窗口：%d %v", window, err)
	}
	got, err = app.s.Settings().TestProvider(ctx, providerName)
	must(t, err)
	if got.OK || got.Message == "" {
		t.Fatalf("key 无效应报错：%+v", got)
	}

	status = http.StatusNotFound
	got, err = app.s.Settings().TestProvider(ctx, providerName)
	must(t, err)
	if !got.OK || got.Listed || len(got.Models) != 0 {
		t.Fatalf("不提供列表时应退回 1 token 请求：%+v", got)
	}

	if err := app.s.Settings().SaveProvider(ctx, ProviderInput{Name: "ds", Kind: llm.ProviderOpenAI,
		BaseURL: "https://platform.deepseek.com", APIKey: "test-key-1234"}); err == nil || !strings.Contains(err.Error(), "https://api.deepseek.com") {
		t.Fatalf("控制台网址应在保存时指出：%v", err)
	}

	if _, err := app.s.Settings().TestProvider(ctx, "nobody"); err == nil {
		t.Fatal("没有的服务商应报错")
	}
}

// 主模型（12-01）：所有任务默认用它，单独指定的任务除外；备用模型全局生效；只配了旧版三档的，启动时迁移成主模型。
func TestMainModelRouting(t *testing.T) {
	ctx := t.Context()
	strong := llm.ModelRef{Provider: providerName, Model: "test-strong"}
	spare := llm.ModelRef{Provider: providerName, Model: "test-spare"}
	routing := llm.Routing{Tiers: map[llm.Tier]llm.ModelRef{llm.TierFast: mainModel, llm.TierStrong: strong},
		Tasks: map[llm.Task]llm.TaskRoute{llm.TaskScore: {Tier: llm.TierFast}, llm.TaskResumeRewrite: {Model: mainModel}}}
	main, _, err := routing.Resolve(llm.TaskParseMail)
	if err != nil || main != mainModel {
		t.Fatalf("没设主模型时按旧版三档：%v %v", main, err)
	}
	routing.Main, routing.Fallback = strong, spare
	for task, want := range map[llm.Task]llm.ModelRef{llm.TaskParseMail: strong, llm.TaskScore: strong, llm.TaskResumeRewrite: mainModel} {
		got, fallback, err := routing.Resolve(task)
		if err != nil || got != want || fallback != spare {
			t.Fatalf("%s：%v / %v，%v", task, got, fallback, err)
		}
	}

	app := newTestApp(t, map[string]*faux.Provider{providerName: faux.New()})
	if err := app.s.putSetting(ctx, routingKey, llm.Routing{Tiers: map[llm.Tier]llm.ModelRef{llm.TierFast: mainModel, llm.TierStrong: strong},
		Tasks: map[llm.Task]llm.TaskRoute{llm.TaskScore: {Tier: llm.TierFast}}}); err != nil {
		t.Fatal(err)
	}
	if err := app.s.migrateRouting(ctx); err != nil {
		t.Fatal(err)
	}
	migrated, err := app.s.readRouting(ctx)
	if err != nil || migrated.Main != strong || len(migrated.Tiers) != 0 || len(migrated.Tasks) != 0 {
		t.Fatalf("迁移：%+v %v", migrated, err)
	}
	if err := app.s.Settings().SetMain(ctx, llm.ModelRef{}); err == nil {
		t.Fatal("主模型不能清空")
	}
	must(t, app.s.Settings().SetFallbackModel(ctx, spare))
	must(t, app.s.Settings().SetFallbackModel(ctx, llm.ModelRef{}))
	view, err := app.s.Settings().View(ctx)
	if err != nil || view.Main != strong || view.Fallback != (llm.ModelRef{}) {
		t.Fatalf("设置页：%+v %v", view.Main, err)
	}
}
