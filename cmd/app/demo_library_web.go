package main

// 自检（--demo-check）时面经采集的联网口：搜索只返回本机测试站的一篇面经，抓取只读本机地址。
// 面经服务在检查模式下不接正式的联网服务（不碰真实网站），由宿主注入这个。

import (
	"context"
	"errors"
	"html"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"

	"cv/internal/browser/testsite"
	"cv/internal/web"
)

type demoLibraryWeb struct{ site *testsite.Site }

func (d demoLibraryWeb) Search(_ context.Context, query string, _ web.SearchOptions) (web.Results, error) {
	return web.Results{Provider: "demo", Items: []web.SearchItem{{
		Title: "后端面经 · 牛客", URL: d.site.URL + "/collect/nowcoder.html", Snippet: "订单状态机、幂等接口、索引与一致性",
	}}}, nil
}

var (
	demoTags  = regexp.MustCompile(`(?s)<(script|style|header|nav)[^>]*>.*?</(script|style|header|nav)>|<[^>]+>`)
	demoSpace = regexp.MustCompile(`[ \t]*\n[\s]*`)
	demoTitle = regexp.MustCompile(`(?s)<title>(.*?)</title>`)
)

func (d demoLibraryWeb) Fetch(ctx context.Context, address string) (web.Page, error) {
	u, err := url.Parse(address)
	if err != nil || (u.Hostname() != "127.0.0.1" && u.Hostname() != "localhost") {
		return web.Page{}, errors.New("自检只读本机测试站")
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, address, nil)
	if err != nil {
		return web.Page{}, err
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		return web.Page{}, err
	}
	defer res.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(res.Body, 1<<20))
	if err != nil {
		return web.Page{}, err
	}
	page := web.Page{URL: address, FinalURL: address, FetchedAt: time.Now().UnixMilli()}
	if m := demoTitle.FindSubmatch(raw); m != nil {
		page.Title = html.UnescapeString(string(m[1]))
	}
	page.Text = strings.TrimSpace(demoSpace.ReplaceAllString(html.UnescapeString(demoTags.ReplaceAllString(string(raw), "\n")), "\n"))
	return page, nil
}
