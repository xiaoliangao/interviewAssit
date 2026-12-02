package main

// 第 8 步自检（岗位库和打分，原型 r8-agent-jobs、f-look-b、r8-settings-web）：本机起几页带 JobPosting 的招聘页和假搜索服务
// （AnySearch、DeepSeek 都是 websim），在助手里说「找 2027 届还在招后端的校招公告」，走「搜索 → 读招聘页 → 去重入库 →
// 打分 → 提定时卡片」；再看岗位页、收藏筛选、设置的两节，最后在浏览器窗口里把一个岗位页「收进岗位库」。

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"html"
	"net/http"
	"net/http/httptest"
	"strings"
	"time"

	"cv/internal/browser"
	"cv/internal/web"
	"cv/internal/web/websim"

	"github.com/egoist/mygo"
)

type demoJob struct {
	path, company, title, city, id, deadline string
	jd                                       []string
}

var demoJobs = []demoJob{
	{"/jobs/bytedance-backend.html", "字节跳动", "后端开发工程师", "北京", "BD-7301", "2027-03-31", []string{
		"岗位职责：",
		"负责抖音电商交易链路的后端开发，包括下单、库存、履约等核心服务",
		"参与高并发场景下的系统设计与性能优化",
		"任职要求：",
		"2027 届本科及以上学历，计算机相关专业",
		"熟悉 Go 或 Java，了解 MySQL、Redis、Kafka 等常用中间件",
	}},
	{"/jobs/meituan-backend.html", "美团", "后端开发", "北京", "MT-5512", "2027-02-28", []string{
		"岗位职责：",
		"负责到店业务交易与营销系统的研发",
		"任职要求：",
		"2027 届本科及以上，计算机相关专业",
		"熟悉 Java 或 Go，熟悉 MySQL 与消息队列",
		"能接受大小周，具备抗压能力",
	}},
	{"/jobs/jd-java.html", "京东", "Java 开发工程师", "北京", "JD-2210", "2026-12-31", []string{
		"岗位职责：",
		"负责零售供应链系统的后端开发",
		"任职要求：",
		"2026 届本科及以上学历",
		"熟悉 Java，了解 MySQL",
	}},
	// 不在搜索结果里：自检最后在浏览器窗口里打开它，点「收进岗位库」
	{"/jobs/tencent-backend.html", "腾讯", "后台开发", "深圳", "TX-8807", "2027-03-15", []string{
		"岗位职责：",
		"负责微信支付后台服务的设计与开发",
		"任职要求：",
		"2027 届本科及以上学历，计算机相关专业",
		"熟悉 Go 或 C++，了解 MySQL、Redis",
	}},
}

func (j demoJob) page() string {
	var body strings.Builder
	for _, line := range j.jd {
		body.WriteString("<p>" + html.EscapeString(line) + "</p>")
	}
	ld, _ := json.Marshal(map[string]any{
		"@context": "https://schema.org", "@type": "JobPosting", "title": j.title,
		"description":        body.String(),
		"hiringOrganization": map[string]any{"@type": "Organization", "name": j.company},
		"identifier":         map[string]any{"@type": "PropertyValue", "value": j.id},
		"jobLocation":        map[string]any{"@type": "Place", "address": map[string]any{"addressLocality": j.city}},
		"validThrough":       j.deadline, "employmentType": "FULL_TIME",
	})
	return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>` + html.EscapeString(j.title+" · "+j.company) +
		`</title><script type="application/ld+json">` + string(ld) + `</script>
<style>body{font:15px/1.7 -apple-system,sans-serif;max-width:720px;margin:48px auto;padding:0 24px;color:#222}</style></head>
<body><main><div>` + html.EscapeString(j.company) + `</div><h1>` + html.EscapeString(j.title) + `</h1><p>` +
		html.EscapeString(j.city+" · 校园招聘 · "+j.id) + `</p>` + body.String() + `</main></body></html>`
}

// 岗位自检用此地址匹配本轮夹具的链接。
var demoJobsURL string

// 自检只搜索本机夹具，正式搜索服务使用默认地址。
func startDemoWeb() (web.Options, func()) {
	mux := http.NewServeMux()
	for _, j := range demoJobs {
		page := j.page()
		mux.HandleFunc(j.path, func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
			_, _ = w.Write([]byte(page))
		})
	}
	pages := httptest.NewServer(mux)
	demoJobsURL = pages.URL
	type item struct {
		Title   string `json:"title"`
		URL     string `json:"url"`
		Snippet string `json:"snippet"`
	}
	results := []item{{"2027 届校园招聘正式启动", "https://example.org/campus-2027", "各大公司 2027 届校招公告汇总"}}
	for _, j := range demoJobs[:3] {
		results = append(results, item{j.company + " · " + j.title, pages.URL + j.path, strings.Join(j.jd[1:2], "")})
	}
	raw, _ := json.Marshal(map[string]any{"results": results})
	anysearch, deepseek, stopSearch := websim.Start(websim.Config{AnyJSON: raw, DeepSeekJSON: raw})
	return web.Options{TestMode: true, AnySearchURL: anysearch, DeepSeekURL: deepseek}, func() { stopSearch(); pages.Close() }
}

func runJobsDemo(ctx context.Context, win *mygo.Window, t demoTools) {
	// 按第一次打开时建的「后端开发 · 校招」打分
	if targets, err := checkCore.Profile.Targets(ctx); err == nil && len(targets) > 0 {
		_ = checkCore.Profile.SetCurrentTarget(ctx, targets[0].ID)
	}
	_, _ = t.eval(`location.hash = "#/jobs"; await new Promise((r) => setTimeout(r, 600)); return true`)
	_, _ = t.eval(`if (!document.querySelector('textarea[placeholder="消息"]')) document.querySelector('[aria-label="打开助手"]')?.click();
await new Promise((r) => setTimeout(r, 400));
document.querySelector('[aria-label="新对话"]')?.click();
await new Promise((r) => setTimeout(r, 300)); return true`)
	_, _ = t.eval(`const ta = document.querySelector('textarea[placeholder="消息"]');
const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set;
set.call(ta, "找 2027 届还在招后端的校招公告，北京或上海。");
ta.dispatchEvent(new Event("input", { bubbles: true }));
await new Promise((r) => setTimeout(r, 100));
document.querySelector('button[aria-label="发送"]').click();
return true`)
	steps := t.waitText("读取招聘官网", 60*time.Second)
	reply := t.waitText("个新岗位已加入「岗位」", 90*time.Second)
	card := t.waitText("每天搜索新的校招公告", 20*time.Second)
	time.Sleep(800 * time.Millisecond)
	t.shoot("23-agent-jobs")

	var added, fromSearch, scored, excluded int
	var refs []string
	_ = checkCore.DB.ReadTx(ctx, func(tx *sql.Tx) error {
		_ = tx.QueryRowContext(ctx, `SELECT count(*), count(*) FILTER (WHERE source = 'search' AND source_ref LIKE 'http%') FROM jobs`).Scan(&added, &fromSearch)
		_ = tx.QueryRowContext(ctx, `SELECT count(DISTINCT job_id) FROM job_scores`).Scan(&scored)
		_ = tx.QueryRowContext(ctx, `SELECT count(DISTINCT job_id) FROM job_scores WHERE json_array_length(detail, '$.excluded') > 0`).Scan(&excluded)
		rows, err := tx.QueryContext(ctx, `SELECT source_ref FROM jobs ORDER BY id`)
		if err == nil {
			defer rows.Close()
			for rows.Next() {
				var s string
				_ = rows.Scan(&s)
				refs = append(refs, strings.TrimPrefix(s, demoJobsURL))
			}
		}
		return nil
	})
	t.note("## 联网搜岗位（第 8 步，原型 r8-agent-jobs）\n步骤出现：%v；回答出现：%v；定时卡片出现：%v\n入库 %d 个，来源记为联网搜索且带链接 %d 个（%s）；打过分 %d 个，其中被硬门槛排除 %d 个",
		steps, reply, card, added, fromSearch, strings.Join(refs, "、"), scored, excluded)
	var searches int
	_ = checkCore.DB.ReadTx(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, `SELECT count(*) FROM usage WHERE kind = 'search'`).Scan(&searches)
	})
	t.note("搜索记账 %d 次", searches)

	// 再搜一次同样的东西：不应重复入库
	if _, err := checkCore.Web.JobSearch(ctx, webJobSearch()); err != nil {
		t.note("第二次联网搜岗位失败：%v", err)
	}
	var again int
	_ = checkCore.DB.ReadTx(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, `SELECT count(*) FROM jobs`).Scan(&again)
	})
	t.note("同样的搜索再跑一次，岗位数 %d → %d（不重复）", added, again)

	// 岗位页：收起助手，看列表和详情（原型 f-look-b）
	_, _ = t.eval(`const c = document.querySelector('[aria-label="收起"]'); if (c) c.click();
location.hash = "#/jobs"; await new Promise((r) => setTimeout(r, 800)); return true`)
	t.waitText("简历匹配", 10*time.Second)
	time.Sleep(500 * time.Millisecond)
	t.shoot("24-jobs")
	// 收藏第一条，切到「收藏」
	_, _ = t.eval(`document.querySelector('main [aria-label="收藏"]').click(); await new Promise((r) => setTimeout(r, 600));
[...document.querySelectorAll('[role="radio"]')].find((b) => b.innerText === "收藏").click();
await new Promise((r) => setTimeout(r, 600)); return true`)
	starredOnly, _ := mygo.EvalAs[int](win.Page(), `return document.querySelectorAll('section [aria-label="已收藏"]').length`)
	t.shoot("25-jobs-starred")
	t.note("## 岗位页（原型 f-look-b）\n收藏后「收藏」筛选下的岗位数：%d", starredOnly)
	_, _ = t.eval(`[...document.querySelectorAll('[role="radio"]')].find((b) => b.innerText === "全部").click(); return true`)

	// 被排除的那条：详情里写明原因
	var excludedID int64
	_ = checkCore.DB.ReadTx(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, `SELECT job_id FROM job_scores WHERE json_array_length(detail, '$.excluded') > 0 LIMIT 1`).Scan(&excludedID)
	})
	if excludedID != 0 {
		_, _ = t.eval(fmt.Sprintf(`location.hash = "#/jobs/%d"; await new Promise((r) => setTimeout(r, 800)); return true`, excludedID))
		t.shoot("26-jobs-excluded")
	}

	// 设置的两节
	_, _ = t.eval(`location.hash = "#/settings/models"; await new Promise((r) => setTimeout(r, 800)); return true`)
	webOK := t.waitText("AnySearch", 5*time.Second)
	t.shoot("27-settings-web")
	_, _ = t.eval(`location.hash = "#/settings/jobs"; await new Promise((r) => setTimeout(r, 800)); return true`)
	jobsOK := t.waitText("目标匹配的权重", 5*time.Second)
	t.shoot("28-settings-jobs")
	t.note("## 设置\n模型 · 搜索：%v；岗位与打分：%v", webOK, jobsOK)

	// 浏览器窗口：打开一个不在库里的岗位页，地址栏旁出现「收进岗位库」，点了入库
	if checkCore.Browser == nil || checkCore.Browser.Show() != nil {
		t.note("浏览器窗口打不开")
		return
	}
	address := demoJobsURL + demoJobs[3].path
	if err := checkCore.Browser.OpenURL(browser.SessionJobs, address); err != nil {
		t.note("打开岗位页失败：%v", err)
		return
	}
	var chrome *mygo.WebView
	for range 100 {
		chrome, _, _ = checkCore.Browser.DebugViews()
		if s := checkCore.Browser.State(); chrome != nil && !s.Loading && s.URL == address {
			break
		}
		time.Sleep(100 * time.Millisecond)
	}
	if chrome == nil {
		t.note("没找到浏览器窗口")
		return
	}
	inBrowser := func(script string) bool {
		ok, _ := mygo.EvalAs[bool](chrome.Page(), script)
		return ok
	}
	button := false
	for range 50 {
		if button = inBrowser(`return [...document.querySelectorAll("button")].some((b) => b.innerText.trim() === "收进岗位库")`); button {
			break
		}
		time.Sleep(200 * time.Millisecond)
	}
	shootBrowser(t, "29-browser-job")
	inBrowser(`const b = [...document.querySelectorAll("button")].find((b) => b.innerText.trim() === "收进岗位库"); if (b) b.click(); return true`)
	saved := false
	for range 50 {
		if saved = inBrowser(`return [...document.querySelectorAll("button")].some((b) => b.innerText.trim() === "已收进")`); saved {
			break
		}
		time.Sleep(200 * time.Millisecond)
	}
	shootBrowser(t, "30-browser-saved")
	var source string
	_ = checkCore.DB.ReadTx(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, `SELECT source FROM jobs WHERE external_id = ?`, demoJobs[3].id).Scan(&source)
	})
	t.note("## 收进岗位库（JOB-20）\n按钮出现：%v；点了显示「已收进」：%v；库里来源：%s", button, saved, source)
}

func webJobSearch() web.JobSearchInput {
	return web.JobSearchInput{Query: "2027 届 校招 后端", Cities: []string{"北京", "上海"}, Limit: 10}
}
