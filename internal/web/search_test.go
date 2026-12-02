package web

import (
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"os"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"cv/internal/llm/redact"
	"cv/internal/web/websim"
)

func giveDeepSeekKey(t *testing.T, deps *Deps) {
	t.Helper()
	if err := deps.Secrets.Update(func(fields map[string]json.RawMessage) error {
		fields["providers"] = json.RawMessage(`{"model-alias":{"kind":"openai","base_url":"https://api.deepseek.com","api_key":"sample-deepseek"}}`)
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}

func TestSearchFallbackAndAccounting(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name       string
		anyStatus  int
		toolError  bool
		delay      time.Duration
		deepStatus int
		want       string
		wantDeep   int
	}{
		{name: "主用成功", want: AnySearch},
		{name: "主用超时", delay: 900 * time.Millisecond, want: DeepSeek, wantDeep: 1},
		{name: "MCP 工具出错", toolError: true, want: DeepSeek, wantDeep: 1},
		{name: "HTTP 402", anyStatus: http.StatusPaymentRequired, want: DeepSeek, wantDeep: 1},
		{name: "HTTP 429", anyStatus: http.StatusTooManyRequests, want: DeepSeek, wantDeep: 1},
		{name: "两家均失败", anyStatus: http.StatusBadGateway, deepStatus: http.StatusBadGateway, wantDeep: 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			var deepRequests atomic.Int64
			anyURL, deepURL, stop := websim.Start(websim.Config{
				AnyStatus: tc.anyStatus, AnyToolError: tc.toolError, AnyDelay: tc.delay,
				AnyText: "## Search Results (1 results, 10ms)\n\n### 1. 官方文档\n- **URL**: https://docs.example.org/reference\n- 示例摘要\n\n```yaml\nrequest_id: sample\n```",
				AnyRequest: func(query string, limit int, auth string) {
					if query != "Go 官方文档 site:example.org" || limit != 3 || auth != "Bearer sample-anysearch" {
						t.Errorf("AnySearch 请求格式不符：%q %d %q", query, limit, auth)
					}
				},
				DeepSeekStatus: tc.deepStatus,
				DeepSeekJSON:   json.RawMessage(`{"results":[{"title":"官方文档","url":"https://docs.example.org/reference","snippet":"示例摘要","content":"正文应丢弃"},{"title":"外站","url":"https://example.com/other"}]}`),
				DeepSeekRequest: func(query string, limit int, auth string) {
					deepRequests.Add(1)
					if query != "Go 官方文档 site:example.org" || limit != 3 || auth != "Bearer sample-deepseek" {
						t.Errorf("DeepSeek 请求格式不符：%q %d %q", query, limit, auth)
					}
				},
			})
			defer stop()
			s := setupWeb(t, func(d *Deps, _ *fakeCaller) {
				d.Options = Options{AnySearchURL: anyURL, DeepSeekURL: deepURL, searchTimeout: 350 * time.Millisecond}
				giveDeepSeekKey(t, d)
			})
			ctx := t.Context()
			if err := s.SetAnySearchKey(ctx, "sample-anysearch"); err != nil {
				t.Fatal(err)
			}
			got, err := s.Search(ctx, "Go 官方文档", SearchOptions{Limit: 3, Site: "EXAMPLE.ORG", TraceID: "trace-search"})
			if tc.want == "" {
				if err == nil || !strings.Contains(err.Error(), "暂时都无法搜索") {
					t.Fatalf("没有易读的两家失败提示：%v", err)
				}
			} else if err != nil || got.Provider != tc.want || len(got.Items) != 1 ||
				got.Items[0].Title != "官方文档" || got.Items[0].URL != "https://docs.example.org/reference" || got.Items[0].Snippet != "示例摘要" {
				t.Fatalf("搜索输出不符：%+v，%v", got, err)
			}
			status, err := s.Status(ctx)
			if err != nil || len(status.Providers) != 2 {
				t.Fatalf("状态：%+v，%v", status, err)
			}
			anyStatus, deepStatus := status.Providers[0], status.Providers[1]
			if anyStatus.Today != 1 || anyStatus.DailyLimit == nil || *anyStatus.DailyLimit != 1000 ||
				deepStatus.Today != int64(tc.wantDeep) || deepRequests.Load() != int64(tc.wantDeep) {
				t.Fatalf("今日用量：%+v、%+v，实际备用请求 %d", anyStatus, deepStatus, deepRequests.Load())
			}
			wantPrimaryState := "ok"
			if tc.want != AnySearch {
				wantPrimaryState = "error"
			}
			if anyStatus.State != wantPrimaryState || (tc.want == "" && deepStatus.State != "error") {
				t.Fatalf("异常状态：%+v、%+v", anyStatus, deepStatus)
			}
			if err := s.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error {
				var count int
				err := tx.QueryRowContext(ctx, "SELECT count(*) FROM usage WHERE kind='search' AND task='web.search' AND units=1 AND trace_id='trace-search'").Scan(&count)
				if err != nil || count != 1+tc.wantDeep {
					t.Fatalf("账本：%d 条，%v", count, err)
				}
				return nil
			}); err != nil {
				t.Fatal(err)
			}
		})
	}
}

func TestSearchRedactionAndSettings(t *testing.T) {
	t.Parallel()
	var requests atomic.Int64
	anyURL, deepURL, stop := websim.Start(websim.Config{
		AnyRequest: func(query string, _ int, auth string) {
			requests.Add(1)
			if query != "示例公司 示例大学 校招公告" || auth != "" {
				t.Errorf("公开类别应还原，匿名请求不应带有鉴权头：%q %q", query, auth)
			}
		},
		DeepSeekRequest: func(string, int, string) { requests.Add(1) },
	})
	defer stop()
	s := setupWeb(t, func(d *Deps, f *fakeCaller) {
		d.Options = Options{AnySearchURL: anyURL, DeepSeekURL: deepURL}
		f.options = redact.Options{Organizations: []string{"示例公司"}, Schools: []string{"示例大学"}}
		if err := d.DB.Registry(f.sealer).Put(t.Context(), "profile.name", "金丝雀甲", "test"); err != nil {
			t.Fatal(err)
		}
	})
	for _, query := range []string{"查找 金丝雀甲", "联系 199 0000 0001", "联系 canary@example.invalid", "查找 ⟦NAME_1⟧", "查找 ⟦ID_1⟧"} {
		if _, err := s.Search(t.Context(), query, SearchOptions{}); !errors.Is(err, redact.ErrExternalIdentity) {
			t.Errorf("身份信息未被拦截：%v", err)
		}
	}
	if stats, err := s.Status(t.Context()); err != nil || stats.Providers[0].Today != 0 ||
		stats.Providers[1].State != "no_key" || requests.Load() != 0 {
		t.Fatalf("隐私拦截仍连接或计费：%+v，%v，请求 %d", stats, err, requests.Load())
	}
	if err := s.SetAnySearchKey(t.Context(), "sample-temporary"); err != nil {
		t.Fatal(err)
	}
	file := s.deps.DB.Layout.Secrets
	if info, err := os.Stat(file); err != nil || info.Mode().Perm() != 0600 {
		t.Fatalf("密钥文件权限：%v，%v", info, err)
	}
	if err := s.ClearAnySearchKey(t.Context()); err != nil {
		t.Fatal(err)
	}
	fields, err := s.deps.Secrets.Read()
	if err != nil || len(fields[AnySearchKey]) != 0 {
		t.Fatalf("AnySearch 密钥仍存在：%v", err)
	}
	for i, query := range []string{"示例公司 示例大学 校招公告", "⟦ORG_1⟧ ⟦SCHOOL_1⟧ 校招公告", "示例公司 ⟦SCHOOL_1⟧ 校招公告"} {
		if got, err := s.Search(t.Context(), query, SearchOptions{}); err != nil || got.Provider != AnySearch || requests.Load() != int64(i+1) {
			t.Fatalf("匿名搜索 %q：%+v，%v，请求 %d", query, got, err, requests.Load())
		}
	}
	// 同一工具范围的 URL，路径和查询参数都按解码后的内容检查。
	link := "https://xhslink.com/⟦ORG_1⟧?school=" + url.QueryEscape("⟦SCHOOL_1⟧") + "&next=a%2Fb"
	page, err := s.Fetch(t.Context(), link)
	wantURL := "https://xhslink.com/" + url.PathEscape("示例公司") + "?school=" + url.QueryEscape("示例大学") + "&next=a%2Fb"
	if !errors.Is(err, ErrLinkOnly) || page.URL != wantURL {
		t.Fatalf("公开链接：%s，%v", page.URL, err)
	}
	if _, err := s.Ask(t.Context(), AskInput{URL: link, Question: "查找 ⟦NAME_1⟧"}); !errors.Is(err, redact.ErrExternalIdentity) {
		t.Fatalf("读网页的问题含有身份代号：%v", err)
	}

}
