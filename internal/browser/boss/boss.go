package boss

import (
	"context"
	"errors"
	"fmt"
	"math/rand/v2"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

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
	Open      PageOpener
	Gate      browser.Gate
	Now       func() time.Time
	TestMode  bool
	SearchURL string // 只用于本机夹具。
	Pause     func(context.Context, time.Duration) error
}

type Client struct {
	db        *store.DB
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
		db: deps.DB, open: deps.Open, gate: deps.Gate, now: deps.Now,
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
	ErrLoginRequired = errors.New("请在浏览器登录 BOSS 直聘")
	ErrDailyLimit    = errors.New("已达到 BOSS 每日读取页数")
	ErrIncomplete    = errors.New("BOSS 岗位详情不完整")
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
	Href    string   `json:"href"`
	Title   string   `json:"title"`
	Company string   `json:"company"`
	City    string   `json:"city"`
	Salary  string   `json:"salary"`
	Tags    []string `json:"tags"`
}

type view struct {
	State  signals `json:"state"`
	Cards  []card  `json:"cards"`
	Detail struct {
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

func (c *Client) structure(ctx context.Context, p browser.Page, rules page.Structure) error {
	err := c.tools.CheckStructure(ctx, p, rules)
	var mismatch *browser.StructureError
	if errors.As(err, &mismatch) {
		return &browser.StructureError{Platform: jobs.PlatformBOSS, Expected: mismatch.Expected, Outline: mismatch.Outline}
	}
	return err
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

// Open 让 BOSS 的过期检查和详情读取共用会话与每日页数。
func (c *Client) Open(ctx context.Context, address string) (browser.Page, func(), error) {
	if browser.ValidateURL(address, c.testMode) != nil ||
		browser.PlatformOf(address) != jobs.PlatformBOSS && !fixtureURL(address, c.testMode) {
		return nil, nil, errors.New("不是受支持的 BOSS 地址")
	}
	if c.open == nil {
		return nil, nil, errors.New("BOSS 浏览器会话未配置")
	}
	if err := c.gatePage(ctx); err != nil {
		return nil, nil, err
	}
	if _, err := c.reserve(ctx); err != nil {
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

func (c *Client) Search(ctx context.Context, query Query, progress func(int)) ([]jobs.Posting, error) {
	address, err := query.searchURL(c.searchURL)
	if err != nil {
		return nil, err
	}
	list, err := c.searchList(ctx, address, query.JobType, progress)
	if err != nil {
		return list, err
	}
	for i := range list {
		if err := c.pause(ctx, (2*time.Second)+time.Duration(rand.Int64N(int64(4*time.Second)+1))); err != nil {
			return list, err
		}
		full, err := c.openDetail(ctx, list[i].URL)
		if errors.Is(err, ErrIncomplete) {
			continue
		}
		if err != nil {
			var mismatch *browser.StructureError
			if errors.As(err, &mismatch) {
				return nil, err
			}
			return list, err
		}
		if full.ExternalID != list[i].ExternalID {
			return nil, &browser.StructureError{Platform: jobs.PlatformBOSS, Expected: "与列表一致的岗位编号"}
		}
		if full.City == "" {
			full.City = list[i].City
			full.Fields.Cities = list[i].Fields.Cities
		}
		if full.JobType == "" {
			full.JobType = list[i].JobType
		}
		if full.Fields.Salary == nil && full.Fields.DailyPay == nil {
			full.Fields.Salary, full.Fields.DailyPay = list[i].Fields.Salary, list[i].Fields.DailyPay
		}
		for _, tag := range list[i].Fields.Tags {
			if !slices.Contains(full.Fields.Tags, tag) {
				full.Fields.Tags = append(full.Fields.Tags, tag)
			}
		}
		list[i] = full
	}
	return list, nil
}

func (c *Client) searchList(ctx context.Context, address string, kind profile.JobType, progress func(int)) ([]jobs.Posting, error) {
	openCtx, cancel := context.WithTimeout(ctx, pageTimeout)
	p, closePage, err := c.Open(openCtx, address)
	cancel()
	if err != nil {
		return nil, err
	}
	defer closePage()

	var results []jobs.Posting
	seen := make(map[string]bool)
	for number := 1; ; number++ {
		if progress != nil {
			progress(number)
		}
		rows, state, err := c.listScreen(ctx, p, kind)
		if err != nil {
			var mismatch *browser.StructureError
			if errors.As(err, &mismatch) {
				return nil, err
			}
			return results, err
		}
		if state == Empty {
			return results, nil
		}
		for _, row := range rows {
			if !seen[row.ExternalID] {
				seen[row.ExternalID] = true
				results = append(results, row)
			}
		}
		moved, err := c.scroll(ctx, p)
		if err != nil || !moved {
			return results, err
		}
	}
}

func (c *Client) listScreen(ctx context.Context, p browser.Page, kind profile.JobType) ([]jobs.Posting, LoginState, error) {
	ctx, cancel := context.WithTimeout(ctx, pageTimeout)
	defer cancel()
	data, state, err := c.read(ctx, p, "list")
	if err != nil || state == Empty {
		return nil, state, err
	}
	if err := c.structure(ctx, p, ListStructure); err != nil {
		return nil, state, err
	}
	var rows []jobs.Posting
	for _, card := range data.Cards {
		address, id := jobURL(card.Href, c.testMode)
		if id == "" || card.Title == "" || card.Company == "" {
			continue
		}
		rows = append(rows, jobs.Posting{
			Platform: jobs.PlatformBOSS, URL: address, ExternalID: id,
			Company: card.Company, Title: card.Title, City: card.City, JobType: inferType(card, kind),
			Fields: fields(card), Detail: jobs.Summary,
		})
	}
	if len(rows) == 0 {
		return nil, Unexpected, &browser.StructureError{Platform: jobs.PlatformBOSS, Expected: "带有岗位链接、标题和公司的卡片"}
	}
	return rows, state, nil
}

func (c *Client) scroll(ctx context.Context, p browser.Page) (bool, error) {
	ctx, cancel := context.WithTimeout(ctx, pageTimeout)
	defer cancel()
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
	if err := c.gatePage(ctx); err != nil {
		return false, err
	}
	if _, err := c.reserve(ctx); err != nil {
		return false, err
	}
	input.Move = true
	if err := evaluate(ctx, p, "collect-scroll", input, &out); err != nil || !out.CanScroll {
		return false, err
	}
	return true, p.WaitIdle(ctx, 500*time.Millisecond)
}

func (c *Client) openDetail(ctx context.Context, address string) (jobs.Posting, error) {
	ctx, cancel := context.WithTimeout(ctx, pageTimeout)
	defer cancel()
	p, closePage, err := c.Open(ctx, address)
	if err != nil {
		return jobs.Posting{}, err
	}
	defer closePage()
	return c.ReadPosting(ctx, p)
}

func (c *Client) ReadPosting(ctx context.Context, p browser.Page) (jobs.Posting, error) {
	data, _, err := c.read(ctx, p, "detail")
	if err != nil {
		return jobs.Posting{}, err
	}
	if err := c.structure(ctx, p, DetailStructure); err != nil {
		return jobs.Posting{}, err
	}
	detail := data.Detail
	address, id := jobURL(p.URL(), c.testMode)
	if id == "" {
		address, id = jobURL(detail.Href, c.testMode)
	}
	if id == "" || detail.Title == "" || detail.Company == "" || !completeJD(detail.JD) {
		return jobs.Posting{}, ErrIncomplete
	}
	return jobs.Posting{
		URL: address, Platform: jobs.PlatformBOSS, ExternalID: id, Title: detail.Title,
		Company: detail.Company, City: detail.City, JobType: inferType(detail.card, ""), JD: detail.JD, Fields: fields(detail.card), Detail: jobs.Full,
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

func completeJD(jd string) bool {
	plain := strings.TrimSpace(jd)
	return len([]rune(plain)) >= 20 && !strings.Contains(plain, "展开查看") &&
		!strings.Contains(plain, "登录后查看") && !strings.Contains(plain, "暂无职位描述") &&
		!strings.HasSuffix(plain, "…") && !strings.HasSuffix(plain, "...")
}

var salaryRange = regexp.MustCompile(`(?i)^([0-9]+(?:\.[0-9]+)?)(?:\s*[-–~至]\s*([0-9]+(?:\.[0-9]+)?))?\s*(k|千|元\s*/\s*天)(?:[·x×]\s*[0-9]+薪)?$`)

func fields(c card) *jobs.JDFields {
	result := &jobs.JDFields{Tags: c.Tags}
	if c.City != "" {
		result.Cities = []string{c.City}
	}
	if match := salaryRange.FindStringSubmatch(strings.TrimSpace(c.Salary)); len(match) != 0 {
		lo, _ := strconv.ParseFloat(match[1], 64)
		hi, _ := strconv.ParseFloat(match[2], 64)
		if hi == 0 {
			hi = lo
		}
		if lo > 0 && hi >= lo {
			if strings.HasPrefix(match[3], "元") {
				result.DailyPay = &jobs.Range{Min: lo, Max: hi}
			} else {
				result.Salary = &jobs.Range{Min: lo, Max: hi}
			}
		}
	}
	return result
}

func Progress(page int) string { return fmt.Sprintf("BOSS 第 %d 页", page) }
