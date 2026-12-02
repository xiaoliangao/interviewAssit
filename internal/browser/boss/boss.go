package boss

import (
	"context"
	"errors"
	"log/slog"
	"net/url"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"

	"cv/internal/browser"
	"cv/internal/browser/page"
	"cv/internal/jobs"
	"cv/internal/profile"
	"cv/internal/store"
	"cv/pagescripts"
)

const pageTimeout = 25 * time.Second

type PageOpener func(context.Context, browser.SessionKind, string, bool) (browser.Page, func(), error)

type Deps struct {
	DB        *store.DB
	Log       *slog.Logger
	Open      PageOpener
	Gate      browser.Gate
	Now       func() time.Time
	TestMode  bool
	SearchURL string // 只用于本机夹具。
	Pause     func(context.Context, time.Duration) error
}

type Client struct {
	db        *store.DB
	log       *slog.Logger
	open      PageOpener
	gate      browser.Gate
	now       func() time.Time
	testMode  bool
	searchURL string
	pause     func(context.Context, time.Duration) error
	tools     *page.Tools
}

// 刚经过导航或滚动闸门，检测在同一次页面读取里完成。
type readGate struct{}

func (readGate) Wait(ctx context.Context, _ string) error { return ctx.Err() }

func New(deps Deps) *Client {
	if deps.Log == nil {
		deps.Log = slog.Default()
	}
	if deps.Now == nil {
		deps.Now = time.Now
	}
	if deps.Pause == nil {
		deps.Pause = wait
	}
	address := ""
	if fixtureURL(deps.SearchURL, deps.TestMode) {
		address = deps.SearchURL
	}
	return &Client{
		db: deps.DB, log: deps.Log, open: deps.Open, gate: deps.Gate, now: deps.Now,
		testMode: deps.TestMode, searchURL: address, pause: deps.Pause,
		tools: page.New(page.Deps{Gate: readGate{}}),
	}
}

func wait(ctx context.Context, duration time.Duration) error {
	timer := time.NewTimer(duration)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-timer.C:
		return nil
	}
}

type LoginState string

const (
	Available  LoginState = "available"
	LoggedOut  LoginState = "logged_out"
	Restricted LoginState = "restricted"
	Empty      LoginState = "empty"
	Unexpected LoginState = "unexpected"
)

var (
	ErrLoginRequired  = errors.New("请在浏览器登录 BOSS 直聘")
	ErrDailyLimit     = errors.New("已达到 BOSS 当日读取上限")
	ErrIncomplete     = errors.New("BOSS 岗位详情不完整")
	ErrDetailsStopped = errors.New("连续 3 个 BOSS 详情未读全，本次采集的其余岗位只保留列表摘要")
)

var ListStructure = page.Structure{
	{Name: "岗位卡片", Selector: "li.job-card-wrapper, li.job-card-box", Min: 1},
	{Name: "岗位详情链接", Selector: "li.job-card-wrapper a[href*='/job_detail/'], li.job-card-box a[href*='/job_detail/']", Min: 1},
	{Name: "岗位名称", Selector: "li.job-card-wrapper .job-name, li.job-card-box .job-name", Min: 1},
}

var DetailStructure = page.Structure{
	{Name: "岗位详情区", Selector: ".job-banner, .job-detail-box", Min: 1},
	{Name: "岗位名称", Selector: ".job-banner h1, .job-detail-info .job-name, .job-detail-info h1", Min: 1},
	{Name: "职位描述区", Selector: ".job-sec-text, .job-detail-body .desc, .job-detail-section .desc", Min: 1},
}

type signals struct {
	ListRoot   bool   `json:"list_root"`
	DetailRoot bool   `json:"detail_root"`
	Login      bool   `json:"login"`
	Empty      bool   `json:"empty"`
	Title      string `json:"title"`
	Notice     string `json:"notice"`
	Body       string `json:"body"`
}

var (
	securityPath = regexp.MustCompile(`(?i)/passport/zp/security|security-check|/(?:verify|captcha|slider)(?:[/.]|$)`)
	loginPath    = regexp.MustCompile(`(?i)/web/user(?:[/.]|$)|/passport(?:[/.]|$)`)
	restriction  = regexp.MustCompile(`安全校验|安全验证|访问受限|访问限制|访问过于频繁|操作过于频繁|异常流量|账户异常|账号异常|请完成验证|请进行验证|请求过于频繁|请求频繁|请验证后访问|验证后继续|当前网络环境异常|人机验证|滑块|验证码`)
)

func classify(address string, state signals, mode string) (LoginState, *browser.BlockedError) {
	path := ""
	if address, err := url.Parse(address); err == nil {
		path = address.Path
	}
	hasRoot := state.DetailRoot
	if mode == "list" {
		hasRoot = state.ListRoot
	}
	signal := state.Title + " " + state.Notice
	if !state.Login && !loginPath.MatchString(path) && !hasRoot {
		signal += " " + state.Body
	}
	if securityPath.MatchString(path) || restriction.MatchString(signal) {
		kind := "captcha"
		if strings.Contains(signal, "滑块") || strings.Contains(path, "/slider") {
			kind = "slider"
		}
		return Restricted, &browser.BlockedError{Platform: jobs.PlatformBOSS, Kind: kind, Detail: "BOSS 直聘要求安全验证或限制访问"}
	}
	if loginPath.MatchString(path) || state.Login && !hasRoot {
		return LoggedOut, nil
	}
	if hasRoot {
		return Available, nil
	}
	if mode == "list" && state.Empty {
		return Empty, nil
	}
	return Unexpected, nil
}

type card struct {
	Href       string   `json:"href"`
	Title      string   `json:"title"`
	Company    string   `json:"company"`
	City       string   `json:"city"`
	Salary     string   `json:"salary"`
	SalaryRaw  string   `json:"salary_raw"`
	SalaryFont string   `json:"salary_font"`
	Tags       []string `json:"tags"`
}

type view struct {
	State     signals  `json:"state"`
	Cards     []card   `json:"cards"`
	FontFiles []string `json:"font_files"`
	Detail    struct {
		card
		JD string `json:"jd"`
	} `json:"detail"`
}

func evaluate(ctx context.Context, p browser.Page, name string, input any, dest any) error {
	script := pagescripts.Script("page/" + name)
	raw, err := p.Eval(ctx, "", script.Body, input)
	if err != nil {
		return err
	}
	if script.Decode(raw, dest) != nil {
		return browser.ErrScriptResult
	}
	return nil
}

func (c *Client) read(ctx context.Context, p browser.Page, mode string) (view, LoginState, error) {
	var data view
	if err := evaluate(ctx, p, "collect-boss", map[string]string{"mode": mode}, &data); err != nil {
		return view{}, Unexpected, err
	}
	state, blocked := classify(p.URL(), data.State, mode)
	if blocked != nil {
		return view{}, state, blocked
	}
	if err := c.tools.Detect(ctx, p); err != nil {
		var blocked *browser.BlockedError
		if errors.As(err, &blocked) {
			// 登录页的短信入口是普通登录；已出现的图片和滑块仍然必须停。
			if state != LoggedOut || blocked.Kind != "sms" {
				return view{}, Restricted, &browser.BlockedError{Platform: jobs.PlatformBOSS, Kind: blocked.Kind, Detail: blocked.Detail}
			}
		} else {
			return view{}, Unexpected, err
		}
	}
	if state == LoggedOut {
		return view{}, state, ErrLoginRequired
	}
	return data, state, nil
}

func (c *Client) CheckLogin(ctx context.Context, p browser.Page) (LoginState, error) {
	mode := "list"
	if LooksLikeJob(p.URL()) {
		mode = "detail"
	}
	_, state, err := c.read(ctx, p, mode)
	if errors.Is(err, ErrLoginRequired) {
		err = nil
	}
	return state, err
}

func (c *Client) structure(ctx context.Context, p browser.Page, rules page.Structure, classes []string) (string, error) {
	outline, err := c.tools.CheckStructureWithOutline(ctx, p, rules, classes)
	var mismatch *browser.StructureError
	if errors.As(err, &mismatch) {
		return outline, &browser.StructureError{Platform: jobs.PlatformBOSS, Expected: mismatch.Expected, Outline: outline}
	}
	return outline, err
}

var jobPath = regexp.MustCompile(`^/job_detail/([_~a-zA-Z0-9-]+)\.html$`)

func fixtureURL(raw string, enabled bool) bool {
	return enabled && browser.PlatformOf(raw) == "local" && browser.ValidateURL(raw, true) == nil
}

func LooksLikeJob(raw string) bool {
	_, id := jobURL(raw, false)
	return id != ""
}

func jobURL(raw string, testMode bool) (string, string) {
	if browser.ValidateURL(raw, testMode) != nil || browser.PlatformOf(raw) != jobs.PlatformBOSS && !fixtureURL(raw, testMode) {
		return "", ""
	}
	address, err := url.Parse(raw)
	if err != nil {
		return "", ""
	}
	match := jobPath.FindStringSubmatch(address.Path)
	if len(match) == 0 {
		return "", ""
	}
	address.RawQuery, address.Fragment, address.ForceQuery = "", "", false
	return address.String(), match[1]
}

func (c *Client) gatePage(ctx context.Context) error {
	if c.gate == nil {
		return errors.New("BOSS 页面闸门未配置")
	}
	return c.gate.Wait(ctx, jobs.PlatformBOSS)
}

func (c *Client) waitToOpen(ctx context.Context, address string) error {
	if browser.ValidateURL(address, c.testMode) != nil ||
		browser.PlatformOf(address) != jobs.PlatformBOSS && !fixtureURL(address, c.testMode) {
		return errors.New("不是受支持的 BOSS 地址")
	}
	if c.open == nil {
		return errors.New("BOSS 浏览器会话未配置")
	}
	return c.gatePage(ctx)
}

// Open 用于打开招呼的操作页，详情资料由 GreetingDetail 单独读取。
func (c *Client) Open(ctx context.Context, address string) (browser.Page, func(), error) {
	if err := c.waitToOpen(ctx, address); err != nil {
		return nil, nil, err
	}
	return c.openAfterGate(ctx, address, pageOnly, nil)
}

// WithPage 让前台用完页面后，再为导航和读取共用一份超时预算。
func (c *Client) WithPage(ctx context.Context, address string, read func(context.Context, browser.Page) error) error {
	kind := pageOnly
	if _, id := jobURL(address, c.testMode); id != "" {
		kind = collectDetail
	}
	return c.withPage(ctx, address, kind, nil, read)
}

func (c *Client) withPage(ctx context.Context, address string, kind chargeKind, counted *int, read func(context.Context, browser.Page) error) error {
	if err := c.waitToOpen(ctx, address); err != nil {
		return err
	}
	pageCtx, cancel := context.WithTimeout(ctx, pageTimeout)
	defer cancel()
	p, closePage, err := c.openAfterGate(pageCtx, address, kind, counted)
	if err != nil {
		return err
	}
	defer closePage()
	return read(pageCtx, p)
}

func (c *Client) openAfterGate(ctx context.Context, address string, kind chargeKind, counted *int) (browser.Page, func(), error) {
	var checkID string
	if kind == collectDetail && counted != nil {
		_, checkID = jobURL(address, c.testMode)
	}
	if err := c.reserveForJob(ctx, kind, counted, checkID); err != nil {
		return nil, nil, err
	}
	p, closePage, err := c.open(ctx, browser.SessionBoss, address, c.testMode)
	if err != nil {
		return nil, nil, err
	}
	if err := p.WaitIdle(ctx, 350*time.Millisecond); err != nil {
		closePage()
		return nil, nil, err
	}
	if browser.PlatformOf(p.URL()) != jobs.PlatformBOSS && !fixtureURL(p.URL(), c.testMode) {
		closePage()
		return nil, nil, errors.New("BOSS 页面跳离了当前站点")
	}
	return p, closePage, nil
}

func (c *Client) CheckAccess(ctx context.Context, p browser.Page) error {
	_, _, err := c.read(ctx, p, "detail")
	return err
}

func (run *SearchRun) listScreen(ctx context.Context, p browser.Page, kind profile.JobType) ([]jobs.Posting, LoginState, error) {
	c := run.client
	data, state, err := c.read(ctx, p, "list")
	if err != nil || state == Empty {
		return nil, state, err
	}
	if _, err := c.structure(ctx, p, ListStructure, nil); err != nil {
		return nil, state, err
	}
	var rows []jobs.Posting
	diagnostics := salaryDiagnostics{log: c.log, fontFiles: data.FontFiles, seen: run.unknown, list: true}
	if err := c.db.ReadSetting(ctx, badSalaryMap, &diagnostics.mapBad); err != nil {
		return nil, state, err
	}
	for _, card := range data.Cards {
		address, id := jobURL(card.Href, c.testMode)
		if id == "" || card.Title == "" || card.Company == "" {
			continue
		}
		fields := diagnostics.fields(ctx, id, card)
		var font *string
		if fields.SalaryRaw != "" {
			font = &card.SalaryFont
		}
		rows = append(rows, jobs.Posting{
			Platform: jobs.PlatformBOSS, URL: address, ExternalID: id,
			Company: card.Company, Title: card.Title, City: card.City, JobType: inferType(card, kind),
			Fields: fields, SalaryFont: font, Detail: jobs.Summary,
		})
	}
	if len(rows) == 0 {
		return nil, Unexpected, &browser.StructureError{Platform: jobs.PlatformBOSS, Expected: "带有岗位链接、标题和公司的卡片"}
	}
	return rows, state, nil
}

func (c *Client) scroll(ctx context.Context, p browser.Page, collected *int) (bool, error) {
	input := struct {
		Move      bool     `json:"move"`
		Selectors []string `json:"selectors"`
	}{Selectors: []string{".search-job-result", ".job-list-container", ".job-list-box", ".job-list"}}
	var out struct {
		CanScroll bool `json:"can_scroll"`
	}
	if err := evaluate(ctx, p, "collect-scroll", input, &out); err != nil || !out.CanScroll {
		return false, err
	}
	if err := c.reservePage(ctx, collected); err != nil {
		return false, err
	}
	input.Move = true
	if err := evaluate(ctx, p, "collect-scroll", input, &out); err != nil || !out.CanScroll {
		return false, err
	}
	return true, p.WaitIdle(ctx, 500*time.Millisecond)
}

type detailRead struct {
	listing    *jobs.Posting
	unknown    map[string]bool
	logOutline bool
	address    string
}

func (c *Client) openDetail(ctx context.Context, read detailRead, collected *int) (post jobs.Posting, err error) {
	kind := collectDetail
	if collected == nil {
		kind = greetingDetail
	}
	err = c.withPage(ctx, read.address, kind, collected, func(pageCtx context.Context, p browser.Page) error {
		var err error
		post, err = c.readPosting(pageCtx, p, read)
		return err
	})
	return post, err
}

func (c *Client) ReadPosting(ctx context.Context, p browser.Page) (jobs.Posting, error) {
	post, err := c.readPosting(ctx, p, detailRead{logOutline: true})
	if err != nil {
		return jobs.Posting{}, err
	}
	return post, nil
}

var detailLayoutClasses = []string{
	"job-banner", "job-detail-box", "job-detail-info", "job-detail-header", "job-detail-body", "job-detail-section",
	"job-name", "sider-company", "company-info", "job-company", "company-name", "boss-name", "job-sec-text", "desc",
}

func (c *Client) readPosting(ctx context.Context, p browser.Page, read detailRead) (jobs.Posting, error) {
	data, _, err := c.read(ctx, p, "detail")
	if err != nil {
		return jobs.Posting{}, err
	}
	outline, err := c.structure(ctx, p, DetailStructure, detailLayoutClasses)
	var mismatch *browser.StructureError
	if err != nil && !errors.As(err, &mismatch) {
		return jobs.Posting{}, err
	}
	detail := data.Detail
	address, id := jobURL(p.URL(), c.testMode)
	if id == "" {
		address, id = jobURL(detail.Href, c.testMode)
	}
	logID := id
	if logID == "" {
		_, logID = jobURL(read.address, c.testMode)
	}
	diagnostics := salaryDiagnostics{log: c.log, fontFiles: data.FontFiles, seen: read.unknown}
	fields := diagnostics.fields(ctx, logID, detail.card)
	var font *string
	if fields.SalaryRaw != "" {
		// 详情的未识别原文不能当成 kanzhun 列表样本。
		font = new(string)
	}
	if id != "" && (fields.Salary != nil || fields.DailyPay != nil) {
		if err := c.verifySalary(ctx, id, read.listing, detail.Salary); err != nil {
			return jobs.Posting{}, err
		}
	}
	jd := strings.TrimSpace(detail.JD)
	jdLength := utf8.RuneCountInString(jd)
	jdReason := incompleteJDReason(jd, jdLength)
	var missing []string
	if id == "" {
		missing = append(missing, "id")
	}
	if detail.Title == "" {
		missing = append(missing, "title")
	}
	if detail.Company == "" {
		missing = append(missing, "company")
	}
	if jdReason != "" {
		missing = append(missing, "jd")
	}
	if len(missing) > 0 || mismatch != nil {
		path := ""
		if u, err := url.Parse(p.URL()); err == nil {
			path = u.EscapedPath()
		}
		attrs := []slog.Attr{slog.String("external_id", logID), slog.String("missing", strings.Join(missing, ",")),
			slog.Int("jd_length", jdLength), slog.String("jd_reason", jdReason), slog.String("path", path)}
		if read.logOutline {
			attrs = append(attrs, slog.String("outline", outline))
		}
		if mismatch != nil {
			attrs = append(attrs, slog.String("structure_missing", mismatch.Expected))
		}
		c.log.LogAttrs(ctx, slog.LevelWarn, "BOSS 详情未读全", attrs...)
	}
	if mismatch != nil {
		return jobs.Posting{}, err
	}
	if len(missing) > 0 {
		// 详情不可入库时，已核对编号的原文仍可补在列表摘要上。
		return jobs.Posting{ExternalID: id, Fields: fields, SalaryFont: font}, ErrIncomplete
	}
	return jobs.Posting{
		URL: address, Platform: jobs.PlatformBOSS, ExternalID: id, Title: detail.Title,
		Company: detail.Company, City: detail.City, JobType: inferType(detail.card, ""), JD: detail.JD, Fields: fields, SalaryFont: font, Detail: jobs.Full,
	}, nil
}

func inferType(card card, fallback profile.JobType) profile.JobType {
	text := card.Title + " " + strings.Join(card.Tags, " ")
	switch {
	case strings.Contains(text, "实习"), strings.Contains(text, "天/周"):
		return profile.Intern
	case strings.Contains(text, "校招"), strings.Contains(text, "应届"):
		return profile.Campus
	case strings.Contains(text, "社招"):
		return profile.Social
	}
	return fallback
}

func incompleteJDReason(plain string, length int) string {
	switch {
	case length == 0:
		return "正文为空"
	case strings.Contains(plain, "登录后查看"):
		return "需登录查看"
	case strings.Contains(plain, "展开查看"):
		return "正文待展开"
	case strings.Contains(plain, "暂无职位描述"):
		return "暂无职位描述"
	case strings.HasSuffix(plain, "…"), strings.HasSuffix(plain, "..."):
		return "正文以省略号结尾"
	case length < 20:
		return "正文不足 20 字"
	default:
		return ""
	}
}
