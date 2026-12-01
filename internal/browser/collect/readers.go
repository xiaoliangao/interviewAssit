package collect

import (
	"context"
	"errors"
	"net/url"
	"regexp"
	"strings"
	"time"

	"cv/internal/browser"
	"cv/internal/browser/boss"
	"cv/internal/jobs"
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

func checkState(data document, now time.Time) jobs.CheckState {
	if isClosed(data) {
		return jobs.CheckClosed
	}
	if data.HTTPStatus >= 400 || strings.TrimSpace(data.Text) == "" && data.HTTPStatus < 200 {
		return jobs.CheckUnreachable
	}
	deadline := deadlineFrom(data.Fixed.Deadline)
	if entries := structuredJobs(data.JSONLD); len(entries) == 1 {
		if structured := deadlineFrom(entries[0].ValidThrough); structured != 0 {
			deadline = structured
		}
	}
	if deadline != 0 && deadline < now.UnixMilli() {
		return jobs.CheckDeadline
	}
	return jobs.CheckOK
}

func (s *Service) Check(ctx context.Context, ref jobs.JobRef) (jobs.CheckState, error) {
	kind := browser.SessionJobs
	if ref.Platform == jobs.PlatformBOSS {
		kind = browser.SessionBoss
	}
	state := jobs.CheckUnreachable
	err := s.withPage(ctx, kind, ref.URL, func(ctx context.Context, p browser.Page) error {
		if kind == browser.SessionBoss {
			if err := s.boss.CheckAccess(ctx, p); err != nil {
				return err
			}
		}
		data, err := s.inspect(ctx, p)
		if err != nil {
			return err
		}
		state = checkState(data, s.deps.Now())
		return nil
	})
	if err == nil {
		return state, nil
	}
	var blocked *browser.BlockedError
	switch {
	case ctx.Err() != nil:
		return jobs.CheckUnreachable, ctx.Err()
	case errors.As(err, &blocked), errors.Is(err, browser.ErrPaused), errors.Is(err, browser.ErrOffline),
		errors.Is(err, boss.ErrDailyLimit), errors.Is(err, boss.ErrLoginRequired):
		return jobs.CheckUnreachable, err
	default:
		return jobs.CheckUnreachable, nil
	}
}
