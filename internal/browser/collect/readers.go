package collect

import (
	"context"
	"errors"
	"fmt"
	"net/url"
	"regexp"
	"strings"
	"time"

	"cv/internal/browser"
	"cv/internal/browser/boss"
	"cv/internal/jobs"
	"cv/internal/tasks"
)

const maxArticles = 5

var ErrArticleSite = errors.New("正文读取只支持牛客链接，小红书仅保留链接")

func (s *Service) articleURL(raw string) bool {
	if s.validate(raw) != nil {
		return false
	}
	u, _ := url.Parse(raw)
	host := strings.ToLower(strings.TrimSuffix(u.Hostname(), "."))
	return domainIs(host, "nowcoder.com") || s.deps.TestMode && isFixture(raw)
}

func (s *Service) ReadArticles(ctx context.Context, urls []string) ([]jobs.Article, error) {
	urls = urls[:min(len(urls), maxArticles)]
	for _, address := range urls {
		if !s.articleURL(address) {
			return nil, ErrArticleSite
		}
	}
	articles := make([]jobs.Article, 0, len(urls))
	for i, address := range urls {
		if i != 0 {
			if err := s.deps.Pause(ctx, randomInterval()); err != nil {
				return articles, err
			}
		}
		err := s.withPage(ctx, browser.SessionJobs, address, func(ctx context.Context, p browser.Page) error {
			if !s.articleURL(p.URL()) {
				return ErrArticleSite
			}
			if err := s.tools.Detect(ctx, p); err != nil {
				return err
			}
			var article jobs.Article
			if err := evaluate(ctx, p, "collect-article", nil, &article); err != nil {
				return err
			}
			if article.Text == "" {
				return errors.New("页面未读到正文")
			}
			article.URL = p.URL()
			articles = append(articles, article)
			return nil
		})
		if err != nil {
			return articles, err
		}
	}
	return articles, nil
}

var (
	closedText = regexp.MustCompile(`^(?:该|此|抱歉[，, ]*)?(?:该|此|您查看的)?(?:职位|岗位)(?:已(?:经)?关闭|已(?:经)?下线|已停止招聘|已过期|不存在|已被删除|停止招聘|暂未开放)[。！! .]*$`)
	notFound   = regexp.MustCompile(`(?i)^(?:404(?:\s*[-–：:]?\s*(?:(?:page )?not found|页面未找到|找不到页面))?|(?:page )?not found|页面不存在|找不到该页面|找不到页面)[。!. ]*$`)
)

func isClosed(data document) bool {
	if data.HTTPStatus == 404 || data.HTTPStatus == 410 {
		return true
	}
	for _, text := range []string{data.StatusText, data.DocumentTitle, data.Text} {
		for _, line := range strings.Split(text, "\n") {
			line = strings.TrimSpace(line)
			if closedText.MatchString(line) || notFound.MatchString(line) ||
				line == "停止招聘" || line == "已下线" || line == "职位已关闭" {
				return true
			}
		}
	}
	return false
}

func checkState(data document, now time.Time) (jobs.CheckState, error) {
	if data.HTTPStatus >= 400 && data.HTTPStatus != 404 && data.HTTPStatus != 410 {
		return "", tasks.HTTPError(data.HTTPStatus)
	}
	if isClosed(data) {
		return jobs.CheckClosed, nil
	}
	// 只认站点明确给出的错误标题，岗位说明里也可能提到同样的词。
	for _, title := range []string{data.StatusText, data.DocumentTitle} {
		switch strings.TrimSpace(title) {
		case "页面暂时不可用", "页面暂时无法访问":
			return jobs.CheckUnreachable, nil
		}
	}
	deadline := deadlineFrom(data.Fixed.Deadline)
	entries := structuredJobs(data.JSONLD)
	if len(entries) == 1 {
		if structured := deadlineFrom(entries[0].ValidThrough); structured != 0 {
			deadline = structured
		}
	}
	if deadline != 0 && deadline < now.UnixMilli() {
		return jobs.CheckDeadline, nil
	}
	if strings.TrimSpace(data.Text) == "" && data.Fixed.JD == "" && len(entries) == 0 {
		return "", jobs.PageCheckError("页面：未读到正文或有效响应")
	}
	return jobs.CheckOK, nil
}

func (s *Service) BOSSJobsLeft(ctx context.Context) (int, error) {
	budget, err := s.boss.Budget(ctx)
	return budget.JobsLeft(), err
}

func (s *Service) checkPage(ctx context.Context, ref jobs.JobRef) (jobs.CheckState, string, error) {
	stage := "打开岗位页"
	kind := browser.SessionJobs
	if ref.Platform == jobs.PlatformBOSS {
		kind = browser.SessionBoss
	}
	var state jobs.CheckState
	err := s.withPage(ctx, kind, ref.URL, func(ctx context.Context, p browser.Page) error {
		if kind == browser.SessionBoss {
			stage = "核对 BOSS 访问状态"
			if err := s.boss.CheckAccess(ctx, p); err != nil {
				return err
			}
		}
		stage = "读取岗位页"
		data, err := s.inspect(ctx, p)
		if err != nil {
			return err
		}
		state, err = checkState(data, s.deps.Now())
		return err
	})
	return state, stage, err
}

// 原生错误可能附带网址或页面文字，只给日志固定的阶段和类型。
func (s *Service) Check(ctx context.Context, ref jobs.JobRef) (jobs.CheckState, error) {
	state, stage, err := s.checkPage(ctx, ref)
	if ctx.Err() != nil {
		return "", ctx.Err()
	}
	if err == nil {
		return state, nil
	}
	var reason jobs.PageCheckError
	switch {
	case errors.Is(err, boss.ErrDailyLimit):
		reason = jobs.PageCheckError("额度：" + boss.ErrDailyLimit.Error())
	case errors.Is(err, boss.ErrLoginRequired):
		reason = jobs.PageCheckError("登录：" + boss.ErrLoginRequired.Error())
	case errors.As(err, &reason):
		return "", err
	default:
		// 仅原样记录浏览器定义的固定错误；原生脚本异常可能含页面原文。
		switch msg := err.Error(); msg {
		case "网页加载失败", "浏览器会话未初始化", "页面视图不可用", "指定子页面已经关闭或导航", "脚本没有返回 JSON 值", "页面脚本执行失败":
			reason = jobs.PageCheckError("页面：" + stage + "时，" + msg)
		case "浏览器采集闸门未配置", "BOSS 页面闸门未配置":
			reason = jobs.PageCheckError("闸门：" + msg)
		case "浏览器只允许打开 HTTPS 网址", "后台采集只打开公开站点", "不是受支持的 BOSS 地址":
			reason = jobs.PageCheckError("地址：" + msg)
		default:
			reason = jobs.PageCheckError(fmt.Sprintf("页面：%s失败（%T）", stage, err))
		}
	}
	return "", errors.Join(err, reason)
}

func (s *Service) CheckDaily(ctx context.Context, ref jobs.JobRef) (jobs.CheckState, error) {
	return s.Check(ctx, ref)
}
