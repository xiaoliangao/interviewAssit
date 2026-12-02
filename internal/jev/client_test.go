package jev

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"cv/internal/llm"
	"cv/internal/llm/redact"
	"cv/internal/llm/sentlog"
	"cv/internal/secrets"
	"cv/internal/store"
)

type fixture struct {
	db     *store.DB
	fields map[string]json.RawMessage
	sealer *secrets.Sealer
}

func (f *fixture) Read() (map[string]json.RawMessage, error) { return f.fields, nil }
func (f *fixture) Values(context.Context) (map[string]string, error) {
	return map[string]string{"profile.name": "金丝雀甲"}, nil
}
func (f *fixture) Session(ctx context.Context, scope redact.Scope) (*redact.Session, error) {
	return redact.Open(ctx, scope, f.db, f, f.sealer, redact.Options{})
}

// Jev 通过 OpenRouter：地址换成服务商里 OpenRouter 的地址根（/api/v1/systemone），用它的 key，
// 型号用 typesafe/ 名下的小版本；没有 OpenRouter 服务商时不算配置好；切回官方用 jev 一节的 key。
func TestDecideViaOpenRouter(t *testing.T) {
	ctx := t.Context()
	var gotPath, gotAuth, gotModel string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var ask struct {
			Model string `json:"model"`
		}
		_ = json.NewDecoder(r.Body).Decode(&ask)
		gotPath, gotAuth, gotModel = r.URL.Path, r.Header.Get("Authorization"), ask.Model
		answer := 0.9
		_ = json.NewEncoder(w).Encode(Answers{Model: strings.TrimPrefix(ask.Model, "typesafe/"),
			Answers: map[string]Answer{"ready": {Type: "noul", Noul: &answer}}, Usage: &Usage{InputTokens: 100}})
	}))
	defer server.Close()
	host, _ := url.Parse(server.URL)
	defer func(old string) { llm.OpenRouterHost = old }(llm.OpenRouterHost)
	llm.OpenRouterHost = host.Hostname()

	db, err := store.Open(ctx, t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	sealer, err := secrets.NewSealer(make([]byte, 32))
	if err != nil {
		t.Fatal(err)
	}
	f := &fixture{db: db, sealer: sealer, fields: map[string]json.RawMessage{
		"jev": json.RawMessage(`{"api_key":"official-key"}`),
	}}
	if err := db.Registry(sealer).Put(ctx, "profile.name", "金丝雀甲", "test"); err != nil {
		t.Fatal(err)
	}
	history, err := sentlog.Open(db.Layout.Root, time.Now)
	if err != nil {
		t.Fatal(err)
	}
	var logs []string
	client := New(Config{BaseURL: server.URL + "/official", Secrets: f, DB: db, Redactor: f, SentLog: history, Log: func(_ context.Context, _ string, _ slog.Level, text string) error {
		logs = append(logs, text)
		return nil
	}})
	request := Request{Task: "test", Scope: redact.Scope{Kind: redact.ScopeTask, ID: 1}, State: map[string]string{"page": "提交前 金丝雀甲"},
		Questions: map[string]Question{"ready": {Type: "noul", Instructions: "可以提交吗"}}}

	if err := db.PutSetting(ctx, ViaSetting, json.RawMessage(`"openrouter"`)); err != nil {
		t.Fatal(err)
	}
	if client.Configured(ctx) {
		t.Fatal("没有 OpenRouter 服务商时不应算配置好")
	}
	if _, err := client.Decide(ctx, request); !errors.Is(err, llm.ErrNoOpenRouter) {
		t.Fatalf("没有 OpenRouter 服务商：%v", err)
	}
	f.fields["providers"] = json.RawMessage(`{"or":{"kind":"openai","base_url":"` + server.URL + `/api/v1","api_key":"router-key"}}`)
	if !client.Configured(ctx) {
		t.Fatal("有 OpenRouter 服务商后应算配置好")
	}
	if _, err := client.Decide(ctx, request); err != nil {
		t.Fatal(err)
	}
	if gotPath != "/api/v1/systemone" || gotAuth != "Bearer router-key" || gotModel != "typesafe/jev-1.14" {
		t.Fatalf("OpenRouter：路径 %s 鉴权 %s 型号 %s", gotPath, gotAuth, gotModel)
	}

	if err := db.PutSetting(ctx, ViaSetting, json.RawMessage(`"official"`)); err != nil {
		t.Fatal(err)
	}
	if _, err := client.Decide(ctx, request); err != nil {
		t.Fatal(err)
	}
	if gotPath != "/official/v1/systemone" || gotAuth != "Bearer official-key" || gotModel != DefaultModel {
		t.Fatalf("官方：路径 %s 鉴权 %s 型号 %s", gotPath, gotAuth, gotModel)
	}
	records, err := history.Recent(10)
	if err != nil || len(records) != 2 || records[0].Provider != "typesafe" || records[1].Provider != "or" ||
		records[0].Replacements != 1 || records[0].InputTokens == nil || *records[0].InputTokens != 100 ||
		records[0].Parts[1].Text != `{"page":"提交前 ⟦NAME_1⟧"}` {
		t.Fatalf("Jev 发送记录：%+v，%v", records, err)
	}
	if messages := strings.Join(logs, "\n"); len(logs) != 2 || strings.Contains(messages, "提交前") || strings.Contains(messages, "可以提交吗") || !strings.Contains(messages, "status=200") {
		t.Fatalf("诊断日志：%v", logs)
	}

}

// OpenRouter 回的型号可能带 typesafe/ 前缀、~ 别名或发布日期（12-01 实测 typesafe/jev-1.14-20261014）
func TestSameModel(t *testing.T) {
	for _, got := range []string{"jev-1.14.0", "typesafe/jev-1.14", "~typesafe/jev-1.14", "typesafe/jev-1.14-20261014", "jev-1.14.2"} {
		if !sameModel(got, "typesafe/jev-1.14") {
			t.Fatalf("%s 应算同一型号", got)
		}
	}
	for _, got := range []string{"typesafe/jev-1.15-20261014", "typesafe/jev-router", "jev-1.1", "other/jev-1.14"} {
		if sameModel(got, "typesafe/jev-1.14") {
			t.Fatalf("%s 不该算同一型号", got)
		}
	}
}
