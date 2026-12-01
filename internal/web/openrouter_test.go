package web

import (
	"database/sql"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"cv/internal/llm"
	"cv/internal/web/websim"
)

// 搜索的备用选 OpenRouter：AnySearch 失败后用服务商里 OpenRouter 的 key 调联网搜索插件（Exa），
// 结果来自 url_citation 标注和正文里的链接；记录用量；没有 OpenRouter 服务商时说清楚。
func TestSearchFallbackOpenRouter(t *testing.T) {
	var body map[string]any
	var auth, path string
	router := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		path, auth = r.URL.Path, r.Header.Get("Authorization")
		_ = json.NewDecoder(r.Body).Decode(&body)
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"choices":[{"message":{"role":"assistant",
			"content":"[官方文档](https://docs.example.org/reference)\n[另一篇](https://docs.example.org/guide)",
			"annotations":[{"type":"url_citation","url_citation":{"url":"https://docs.example.org/reference","title":"官方文档","content":"示例摘要"}}]}}],
			"usage":{"prompt_tokens":900,"completion_tokens":40,"cost":0.0081}}`))
	}))
	defer router.Close()
	host, _ := url.Parse(router.URL)
	defer func(old string) { llm.OpenRouterHost = old }(llm.OpenRouterHost)
	llm.OpenRouterHost = host.Hostname()

	anyURL, deepURL, stop := websim.Start(websim.Config{AnyStatus: http.StatusBadGateway})
	defer stop()
	s := setupWeb(t, func(d *Deps, _ *fakeCaller) {
		d.Options = Options{AnySearchURL: anyURL, DeepSeekURL: deepURL, searchTimeout: 350 * time.Millisecond}
	})
	ctx := t.Context()
	if err := s.SetFallback(ctx, OpenRouter); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Search(ctx, "Go 官方文档", SearchOptions{Limit: 3}); err == nil || !strings.Contains(err.Error(), "添加 OpenRouter") {
		t.Fatalf("没有 OpenRouter 服务商时应说清楚：%v", err)
	}
	status, err := s.Status(ctx)
	if err != nil || status.Fallback != OpenRouter || status.OpenRouter != "" || status.Providers[1].Name != OpenRouter || status.Providers[1].State != "no_key" {
		t.Fatalf("没有 OpenRouter 服务商时的状态：%+v %v", status, err)
	}

	if err := s.deps.Secrets.Update(func(fields map[string]json.RawMessage) error {
		fields["providers"] = json.RawMessage(`{"or":{"kind":"openai","base_url":"` + router.URL + `/api/v1","api_key":"router-key"}}`)
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	got, err := s.Search(ctx, "Go 官方文档", SearchOptions{Limit: 3, TraceID: "trace-or"})
	if err != nil || got.Provider != OpenRouter || len(got.Items) != 2 || got.Items[0].Snippet != "示例摘要" || got.Items[1].URL != "https://docs.example.org/guide" {
		t.Fatalf("OpenRouter 搜索结果：%+v %v", got, err)
	}
	plugins, _ := body["plugins"].([]any)
	plugin, _ := plugins[0].(map[string]any)
	messages, _ := body["messages"].([]any)
	last, _ := messages[len(messages)-1].(map[string]any)
	if path != "/api/v1/chat/completions" || auth != "Bearer router-key" || body["model"] != openRouterSearchModel ||
		plugin["id"] != "web" || plugin["engine"] != "exa" || plugin["max_results"] != float64(3) || last["content"] != "Go 官方文档" {
		t.Fatalf("OpenRouter 请求：%s %s %v", path, auth, body)
	}
	status, err = s.Status(ctx)
	if err != nil || status.OpenRouter != "or" || status.Providers[1].State != "ok" || status.Providers[1].Today != 1 {
		t.Fatalf("OpenRouter 状态：%+v %v", status, err)
	}
	if err := s.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error {
		var model string
		var input, output int64
		if err := tx.QueryRowContext(ctx, "SELECT model, input_tokens, output_tokens FROM usage WHERE provider='openrouter' AND trace_id='trace-or'").Scan(&model, &input, &output); err != nil {
			return err
		}
		if model != openRouterSearchModel || input != 900 || output != 40 {
			t.Fatalf("OpenRouter 用量：%s %d %d", model, input, output)
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if err := s.SetFallback(ctx, "bing"); err == nil {
		t.Fatal("备用只能是 DeepSeek 或 OpenRouter")
	}
}
