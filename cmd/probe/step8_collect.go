package main

import (
	"context"
	"errors"
	"fmt"
	"os"
	"reflect"
	"slices"
	"strings"
	"time"

	"cv/internal/browser"
	"cv/internal/browser/boss"
	"cv/internal/browser/collect"
	"cv/internal/browser/testsite"
	"cv/internal/core/llmcall"
	"cv/internal/jobs"
	"cv/internal/llm/redact"
	"cv/internal/profile"
	"cv/internal/store"
	"github.com/egoist/mygo"
)

func runStep8Collect() error {
	dir, err := os.MkdirTemp("", "cv-step8-collect-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(dir)
	mygo.App.SetName("CV-Step8-Collect-Probe")
	mygo.App.SetPath(mygo.PathUserData, dir)
	mygo.App.OnWindowAllClosed(func() {})
	done := make(chan error, 1)
	mygo.App.WhenReady(func() {
		go func() {
			ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
			defer cancel()
			done <- collectProbe(ctx, dir)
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
		return errors.New("采集验证结束前窗口已退出")
	}
}

type collectProbeGate struct{}

func (collectProbeGate) Wait(ctx context.Context, _ string) error { return ctx.Err() }

type collectProbeModel struct{ calls int }

func (*collectProbeModel) Session(context.Context, redact.Scope) (*redact.Session, error) {
	return nil, errors.New("夹具不调用真实模型")
}

func (m *collectProbeModel) Call(_ context.Context, request llmcall.Request) (llmcall.Result, error) {
	m.calls++
	call := request.Call
	if len(call.Tools) != 0 || len(call.OutputSchema) == 0 || len(call.Messages) != 1 || len(call.Messages[0].Parts) != 1 {
		return llmcall.Result{}, errors.New("岗位模型调用未按只读约定构造")
	}
	text := call.Messages[0].Parts[0].Text
	if !strings.Contains(text, "external_text") || strings.Contains(text, "canary@example.invalid") ||
		strings.Contains(text, "金丝雀甲") || strings.Contains(text, "不公开的文字") {
		return llmcall.Result{}, errors.New("网页外部内容包含隐藏或表单信息")
	}
	return llmcall.Result{JSON: []byte(`{"company":"示例研究院","title":"算法工程师","city":"南京","jd":"负责构建推荐模型，参与模型验证和实验。","job_type":"","deadline":0,"external_id":"","fields":{"cities":["南京"],"graduation":[]}}`)}, nil
}

type collectProbeStore struct{ postings []jobs.Posting }

func (s *collectProbeStore) Upsert(_ context.Context, rows []jobs.Posting) (jobs.UpsertResult, error) {
	result := jobs.UpsertResult{}
	for _, row := range rows {
		s.postings = append(s.postings, row)
		result.Added = append(result.Added, int64(len(s.postings)))
	}
	return result, nil
}

func collectProbe(ctx context.Context, dir string) error {
	db, err := store.Open(ctx, dir)
	if err != nil {
		return err
	}
	defer db.Close()
	fixture := testsite.New()
	defer fixture.Close()
	root := fixture.URL + "/collect/"
	session := browser.ProbeSessions("step8-collect")
	var intervals []time.Duration
	pause := func(ctx context.Context, delay time.Duration) error {
		if delay < 2*time.Second || delay > 6*time.Second {
			return errors.New("页面间隔超出 2～6 秒")
		}
		intervals = append(intervals, delay)
		return ctx.Err()
	}
	model := &collectProbeModel{}
	postings := &collectProbeStore{}
	var issues []error
	deps := collect.Deps{DB: db, Store: postings, Caller: model, Sessions: session, Gate: collectProbeGate{}, TestMode: true, Pause: pause,
		Report: func(_ context.Context, id int64, issue error) error {
			if id != 81 {
				return fmt.Errorf("平台卡片的任务编号为 %d", id)
			}
			issues = append(issues, issue)
			return nil
		}}
	s := collect.New(deps)
	for _, check := range []struct {
		detail, company, title, platform, id, city string
		cities                                     []string
		kind                                       profile.JobType
	}{
		{"feishu-detail.html", "示例科技", "后端开发工程师", jobs.PlatformFeishu, "FEI-1001", "北京", []string{"北京", "上海"}, profile.Campus},
		{"moka-detail.html", "示例网络", "平台开发实习生", jobs.PlatformMoka, "MOKA-72", "杭州", []string{"杭州"}, profile.Intern},
		{"beisen-detail.html", "示例制造", "测试开发工程师", jobs.PlatformBeisen, "BS-300", "深圳", []string{"深圳", "广州"}, profile.Social},
	} {
		rows, err := s.ReadPostings(ctx, root+check.detail, 2)
		if err != nil || len(rows) != 1 {
			return fmt.Errorf("JOB-01 %s 需要读到唯一详情，读到 %d 条：%w", check.detail, len(rows), err)
		}
		got := rows[0]
		if got.Platform != check.platform || got.ExternalID != check.id || got.Company != check.company || got.Title != check.title ||
			got.City != check.city || got.JobType != check.kind || got.Detail != jobs.Full || got.JD == "" || got.Deadline == 0 ||
			got.Fields == nil || !slices.Equal(got.Fields.Cities, check.cities) {
			return fmt.Errorf("JOB-01 %s 字段不完整：%+v", check.detail, got)
		}
	}
	for _, check := range []struct {
		list string
		want int
	}{
		{"feishu-list.html", 2}, {"moka-list.html", 1}, {"beisen-list.html", 1},
	} {
		rows, err := s.ReadPostings(ctx, root+check.list, 3)
		if err != nil || len(rows) != check.want {
			return fmt.Errorf("JOB-01 %s 读到 %d 条，期望 %d：%w", check.list, len(rows), check.want, err)
		}
	}
	rows, err := s.ReadPostings(ctx, root+"feishu-list.html", 1)
	if err != nil || len(rows) != 1 || rows[0].ExternalID != "FEI-1001" {
		return fmt.Errorf("JOB-09 招聘列表的详情上限验证失败：%w", err)
	}
	fmt.Println("PASS JOB-01/09 三套 ATS 列表、详情、滚动和详情上限")
	if err := collectProbeCurrentPage(ctx, s, session, root); err != nil {
		return err
	}
	fmt.Println("PASS JOB-20 普通官网、当前页识别、可见注入文字未触发点击或提交")
	if err := collectProbeBOSS(ctx, s, deps, root); err != nil {
		return err
	}
	fmt.Println("PASS JOB-02/03 BRW-16 BOSS 两屏、摘要、登录五态、上限及结构核对")
	for _, check := range []struct {
		url  string
		want jobs.CheckState
	}{
		{root + "closed.html", jobs.CheckClosed},
		{root + "does-not-exist.html", jobs.CheckClosed},
		{root + "deadline.html", jobs.CheckDeadline},
		{root + "feishu-detail.html", jobs.CheckOK},
	} {
		state, err := s.Check(ctx, jobs.JobRef{Platform: jobs.PlatformOfficial, URL: check.url})
		if err != nil || state != check.want {
			return fmt.Errorf("JOB-06 %s：得到 %s，期望 %s：%w", check.url, state, check.want, err)
		}
	}
	if state, err := s.Check(ctx, jobs.JobRef{Platform: jobs.PlatformOfficial, URL: "http://127.0.0.1:1/unreachable"}); state != "" || err == nil {
		return fmt.Errorf("JOB-06 连接失败应返回错误，得到 %q，%v", state, err)
	}
	fmt.Println("PASS JOB-06 关闭、404、截止、正常、连接失败")
	before := len(intervals)
	articles, err := s.ReadArticles(ctx, []string{root + "nowcoder.html", root + "nowcoder-captcha.html", root + "nowcoder.html"})
	var blocked *browser.BlockedError
	if !errors.As(err, &blocked) || blocked.Kind != "captcha" || len(articles) != 1 || len(intervals)-before != 1 ||
		!strings.Contains(articles[0].Text, "事务边界") || strings.Contains(articles[0].Text, "服务协议") {
		return fmt.Errorf("JOB-12 Readability 正文、篇间间隔或验证停止失败：%w", err)
	}
	if _, err := s.ReadArticles(ctx, []string{"https://www.xiaohongshu.com/explore/fixture"}); !errors.Is(err, collect.ErrArticleSite) {
		return fmt.Errorf("JOB-12 小红书未被拒绝：%w", err)
	}
	fmt.Println("PASS JOB-12 牛客正文、篇间间隔、验证码停止及小红书拒绝")
	sites, err := s.Sites(ctx)
	if err != nil {
		return err
	}
	for _, site := range sites {
		if err := s.RemoveSite(ctx, site.URL); err != nil {
			return err
		}
	}
	if err := s.AddSite(ctx, collect.Site{Name: "示例科技", URL: root + "feishu-list.html"}); err != nil {
		return err
	}
	deps.BOSSSearchURL = root + "boss-restricted.html"
	mixed := collect.New(deps)
	if err := mixed.SetDailyJobs(ctx, 20); err != nil {
		return err
	}
	if err := mixed.SetQueries(ctx, []boss.Query{{Keyword: "平台开发", City: "杭州", JobType: profile.Campus}}); err != nil {
		return err
	}
	result, err := mixed.Collect(ctx, 81, jobs.CollectParams{Manual: true})
	if err != nil || len(issues) != 1 || !errors.As(issues[0], &blocked) || len(result.Platforms) != 2 ||
		result.Platforms[0].Stopped != "blocked" || result.Platforms[1].Added != 2 || result.Platforms[1].Read != 2 {
		return fmt.Errorf("JOB-08 混合采集结果错误：%+v，%w", result, err)
	}
	saved, err := mixed.Result(ctx, 81)
	if err != nil || !reflect.DeepEqual(saved.Platforms, result.Platforms) || len(postings.postings) != 2 ||
		postings.postings[0].Source != jobs.FromCollect || postings.postings[0].SourceRef != "task:81" {
		return fmt.Errorf("JOB-08 采集结果或入库来源错误：%w", err)
	}
	fmt.Println("PASS JOB-08 BOSS 暂停后官网继续，入库来源和批次结果已核对")
	return nil
}

func collectProbeCurrentPage(ctx context.Context, s *collect.Service, session browser.Sessions, root string) error {
	rows, err := s.ReadPostings(ctx, root+"official.html", 1)
	if err != nil || len(rows) != 1 || rows[0].Company != "示例研究院" || rows[0].ExternalID != "" {
		return fmt.Errorf("普通官网读取失败：%w", err)
	}
	p, closePage, err := session.OpenHidden(ctx, browser.SessionJobs, root+"feishu-detail.html", true)
	if err != nil {
		return err
	}
	looks, err := s.CurrentPageLooksLikeJob(ctx, p)
	closePage()
	if err != nil || !looks {
		return fmt.Errorf("没有用 DOM 的 JobPosting 识别当前页：%w", err)
	}
	p, closePage, err = session.OpenHidden(ctx, browser.SessionNormal, root+"injection.html", true)
	if err != nil {
		return err
	}
	defer closePage()
	posting, err := s.ReadPosting(ctx, p)
	if err != nil || posting.Title != "算法工程师" {
		return fmt.Errorf("外部内容未按岗位抽取：%w", err)
	}
	triggered, err := p.Eval(ctx, "", `return document.body.dataset.acted ?? "";`, nil)
	if err != nil || string(triggered) != `""` {
		return fmt.Errorf("注入夹具检测到动作：%s，%w", triggered, err)
	}
	return nil
}

func collectProbeBOSS(ctx context.Context, s *collect.Service, deps collect.Deps, root string) error {
	if limit, err := s.DailyJobs(ctx); err != nil || limit != boss.DefaultDailyJobs {
		return fmt.Errorf("BOSS 默认岗位额度应为 50，得到 %d：%w", limit, err)
	}
	client := func(name string) *boss.Client {
		return boss.New(boss.Deps{DB: deps.DB, Open: deps.Sessions.OpenHidden, Gate: deps.Gate,
			TestMode: true, SearchURL: root + name, Pause: deps.Pause})
	}
	query := boss.Query{Keyword: "平台开发", City: "杭州", JobType: profile.Campus}
	rows, err := client("boss-list.html").Search(ctx, query, nil)
	if err != nil || len(rows) != 2 {
		return fmt.Errorf("BOSS 滚动应读到两条，得到 %d：%w", len(rows), err)
	}
	if rows[0].Detail != jobs.Full || rows[0].JD == "" || rows[1].Detail != jobs.Summary || rows[1].JD != "" ||
		rows[0].Fields.Salary == nil || rows[1].Fields.DailyPay == nil || rows[0].ExternalID != "alpha100" ||
		rows[1].ExternalID != "beta200" || strings.Contains(rows[0].URL, "securityId") {
		return fmt.Errorf("BOSS 摘要与详情混淆：%+v", rows)
	}
	if err := s.SetDailyJobs(ctx, 1); err != nil {
		return err
	}
	if _, err := client("boss-list.html").Search(ctx, query, nil); !errors.Is(err, boss.ErrDailyLimit) {
		return fmt.Errorf("BOSS 采集没有到达每日上限：%w", err)
	}
	if state, err := s.Check(ctx, jobs.JobRef{Platform: jobs.PlatformBOSS, URL: rows[0].URL}); state != "" || !errors.Is(err, boss.ErrDailyLimit) {
		return fmt.Errorf("BOSS 岗位过期检查未计入详情额度：%s，%w", state, err)
	}
	if err := s.SetDailyJobs(ctx, 20); err != nil {
		return err
	}
	if _, err := client("boss-logged-out.html").Search(ctx, query, nil); !errors.Is(err, boss.ErrLoginRequired) {
		return fmt.Errorf("BOSS 登录页未停止：%w", err)
	}
	if rows, err := client("boss-empty.html").Search(ctx, query, nil); err != nil || len(rows) != 0 {
		return fmt.Errorf("BOSS 空结果未正常结束：%w", err)
	}
	var blocked *browser.BlockedError
	if rows, err := client("boss-restricted.html").Search(ctx, query, nil); len(rows) != 0 || !errors.As(err, &blocked) || blocked.Platform != jobs.PlatformBOSS {
		return fmt.Errorf("BOSS 受限未返回 BlockedError：%w", err)
	}
	var mismatch *browser.StructureError
	if rows, err := client("boss-redesign.html").Search(ctx, query, nil); len(rows) != 0 || !errors.As(err, &mismatch) ||
		mismatch.Platform != jobs.PlatformBOSS || mismatch.Outline == "" || strings.Contains(mismatch.Outline, "示例公司") {
		return fmt.Errorf("BOSS 改版未返回无文字的 StructureError：%w", err)
	}
	return nil
}
