package web

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptrace"
	"net/netip"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync/atomic"
	"syscall"
	"time"

	"cv/internal/browser"
	"cv/internal/llm/redact"

	trafilatura "github.com/markusmobius/go-trafilatura"
	"golang.org/x/net/html/charset"
	"golang.org/x/net/idna"
	"golang.org/x/time/rate"
)

const (
	pageMaxBytes = 5 * 1024 * 1024
	cacheLife    = 7 * 24 * time.Hour
	hostInterval = time.Second
)

var (
	ErrAddress  = browser.ErrPublicAddress
	ErrLinkOnly = errors.New("小红书页面只存链接")
	ErrPageSize = errors.New("网页超过 5 MB")
)

type Page struct {
	URL       string `json:"url"`
	FinalURL  string `json:"final_url"`
	Title     string `json:"title"`
	Text      string `json:"text"`
	FetchedAt int64  `json:"fetched_at"`
	FromCache bool   `json:"from_cache"`
}

type hostLimit struct {
	limiter *rate.Limiter
	users   int
	idle    *time.Timer
}

func normalizeURL(raw string) (*url.URL, error) {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || u.Hostname() == "" || u.User != nil || u.Opaque != "" ||
		(u.Scheme != "http" && u.Scheme != "https") {
		return nil, ErrAddress
	}
	host := strings.TrimSuffix(strings.ToLower(u.Hostname()), ".")
	query, err := url.QueryUnescape(u.RawQuery)
	if err != nil || strings.ContainsAny(host+u.Path+query, "⟦⟧") {
		return nil, ErrAddress
	}
	ip, ipErr := netip.ParseAddr(host)
	if ipErr == nil {
		if ip.Zone() != "" {
			return nil, ErrAddress
		}
		host = ip.String()
	} else {
		host, err = idna.Lookup.ToASCII(host)
		if err != nil || host == "" || strings.Contains(host, ":") {
			return nil, ErrAddress
		}
	}
	port := u.Port()
	if port != "" {
		number, err := strconv.ParseUint(port, 10, 16)
		if err != nil || number == 0 {
			return nil, ErrAddress
		}
		port = strconv.FormatUint(number, 10)
	}
	if (u.Scheme == "http" && port == "80") || (u.Scheme == "https" && port == "443") {
		port = ""
	}
	u.Host = host
	if port != "" {
		u.Host = net.JoinHostPort(host, port)
	} else if ip.Is6() {
		u.Host = "[" + host + "]"
	}
	if u.Path == "" {
		u.Path = "/"
	}
	u.Fragment, u.RawFragment = "", ""
	return u, nil
}

func domainIs(host, domain string) bool {
	return host == domain || strings.HasSuffix(host, "."+domain)
}

func linkOnly(host string) bool {
	return domainIs(host, "xiaohongshu.com") || domainIs(host, "xhslink.com")
}

func isNowcoder(host string) bool { return domainIs(host, "nowcoder.com") }

// 网页抓取和内置浏览器共用公网地址策略。
var ErrFakeIPPlain = browser.ErrFakeIPPlain

func (s *Service) checkHost(u *url.URL) error {
	return browser.CheckHostLiteral(u.Hostname(), s.deps.Options.TestMode)
}

type linkRedirect struct{ url *url.URL }

func (e *linkRedirect) Error() string { return ErrLinkOnly.Error() }
func (e *linkRedirect) Unwrap() error { return ErrLinkOnly }

type browserRedirect struct{ url *url.URL }

func (e *browserRedirect) Error() string { return "网页需要在内置浏览器中读取" }

// newTransport：http 和 https 各用一个，拨号时才知道能不能放行 fake-ip 地址。
func (s *Service) newTransport(https bool) *http.Transport {
	dialer := &net.Dialer{Control: func(_, addr string, _ syscall.RawConn) error {
		host, _, err := net.SplitHostPort(addr)
		if err != nil {
			return ErrAddress
		}
		ip, err := netip.ParseAddr(host)
		if err != nil {
			return ErrAddress
		}
		return browser.CheckResolvedIP(ip, https)
	}}
	return &http.Transport{
		// 公网检查必须发生在实际连接的目标地址上。
		DialContext: func(ctx context.Context, network, addr string) (net.Conn, error) {
			if host, port, err := net.SplitHostPort(addr); s.deps.Options.TestMode && err == nil && (host == "localhost" || host == "127.0.0.1") {
				return (&net.Dialer{}).DialContext(ctx, network, net.JoinHostPort("127.0.0.1", port))
			}
			return dialer.DialContext(ctx, network, addr)
		},
		ForceAttemptHTTP2: true, IdleConnTimeout: 30 * time.Second,
		MaxIdleConns: 32, MaxResponseHeaderBytes: 1 << 20,
	}
}

func (s *Service) newFetchClient() *http.Client {
	return &http.Client{
		Transport: fetchTransport{service: s, plain: s.newTransport(false), secure: s.newTransport(true)},
		CheckRedirect: func(req *http.Request, via []*http.Request) error {
			if len(via) > 5 {
				return errors.New("网页重定向超过 5 次")
			}
			u, err := normalizeURL(req.URL.String())
			if err != nil {
				return err
			}
			if err = s.checkHost(u); err != nil {
				return err
			}
			if linkOnly(u.Hostname()) {
				return &linkRedirect{url: u}
			}
			if isNowcoder(u.Hostname()) {
				return &browserRedirect{url: u}
			}
			req.URL = u
			req.Header.Del("Referer")
			return nil
		},
	}
}

type fetchTransport struct {
	service *Service
	plain   *http.Transport // http 网址
	secure  *http.Transport // https 网址，允许 fake-ip 地址
}

func (t fetchTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	if err := t.service.waitHost(req.Context(), req.URL.Hostname()); err != nil {
		return nil, err
	}
	if err := req.Context().Err(); err != nil {
		return nil, err
	}
	var sent atomic.Bool
	trace := &httptrace.ClientTrace{WroteHeaders: func() { sent.Store(true) }}
	transport := t.plain
	if req.URL.Scheme == "https" {
		transport = t.secure
	}
	response, err := transport.RoundTrip(req.WithContext(httptrace.WithClientTrace(req.Context(), trace)))
	if !sent.Load() {
		return response, err
	}
	usageErr := t.service.usage(req.Context(), "fetch", "web.fetch", "http")
	if usageErr != nil {
		if response != nil {
			response.Body.Close()
		}
		return nil, errors.New("无法保存网页读取用量")
	}
	return response, err
}

func (s *Service) waitHost(ctx context.Context, host string) error {
	s.mu.Lock()
	entry := s.hosts[host]
	if entry == nil {
		entry = &hostLimit{limiter: rate.NewLimiter(rate.Every(hostInterval), 1)}
		s.hosts[host] = entry
	}
	if entry.idle != nil {
		entry.idle.Stop()
		entry.idle = nil
	}
	entry.users++
	s.mu.Unlock()

	err := entry.limiter.Wait(ctx)
	s.mu.Lock()
	entry.users--
	if entry.users == 0 {
		var timer *time.Timer
		timer = time.AfterFunc(2*hostInterval, func() {
			s.mu.Lock()
			defer s.mu.Unlock()
			if entry.users == 0 && entry.idle == timer {
				delete(s.hosts, host)
				entry.idle = nil
			}
		})
		entry.idle = timer
	}
	s.mu.Unlock()
	return err
}

// 分段还原 URL 中的公开占位符，保留路径分隔、重复查询参数和原有转义。
func externalURL(ctx context.Context, session *redact.Session, raw string) (*url.URL, error) {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || u.User != nil || u.Hostname() == "" || (u.Scheme != "http" && u.Scheme != "https") {
		return nil, ErrAddress
	}
	query, err := url.QueryUnescape(u.RawQuery)
	if err != nil {
		return nil, ErrAddress
	}
	// 先看完整的解码地址，账号等规则需要主机和路径一同判断。
	if _, err = publicText(ctx, session, u.Scheme+"://"+u.Host+u.Path+"?"+query+"#"+u.Fragment); err != nil {
		return nil, err
	}
	if !strings.Contains(u.Host+u.Path+query, "⟦") {
		return normalizeURL(raw)
	}
	host, err := publicText(ctx, session, u.Hostname())
	if err != nil {
		return nil, err
	}
	if host != u.Hostname() {
		if strings.ContainsAny(host, "/?#@:%[]") {
			return nil, ErrAddress
		}
		port := u.Port()
		u.Host = host
		if port != "" {
			u.Host = net.JoinHostPort(host, port)
		}
	}
	segments := strings.Split(u.EscapedPath(), "/")
	for i, segment := range segments {
		segments[i], err = restoreURLPart(session, segment, url.PathUnescape, url.PathEscape)
		if err != nil {
			return nil, err
		}
	}
	u.RawPath = strings.Join(segments, "/")
	u.Path, err = url.PathUnescape(u.RawPath)
	if err != nil {
		return nil, ErrAddress
	}
	fields := strings.Split(u.RawQuery, "&")
	for i, field := range fields {
		pair := strings.SplitN(field, "=", 2)
		for j, part := range pair {
			pair[j], err = restoreURLPart(session, part, url.QueryUnescape, url.QueryEscape)
			if err != nil {
				return nil, err
			}
		}
		fields[i] = strings.Join(pair, "=")
	}
	u.RawQuery = strings.Join(fields, "&")
	return normalizeURL(u.String())
}

func restoreURLPart(session *redact.Session, raw string, unescape func(string) (string, error), escape func(string) string) (string, error) {
	plain, err := unescape(raw)
	if err != nil {
		return "", ErrAddress
	}
	if !strings.Contains(plain, "⟦") {
		return raw, nil
	}
	value, err := session.Restore(plain)
	if err != nil {
		return "", err
	}
	return escape(value), nil
}

func (s *Service) Fetch(ctx context.Context, raw string) (Page, error) {
	session, err := s.deps.Redactor.Session(ctx, meta(ctx).scope())
	if err != nil {
		return Page{}, err
	}
	return s.fetch(ctx, session, raw)
}

func (s *Service) fetch(ctx context.Context, session *redact.Session, raw string) (Page, error) {
	u, err := externalURL(ctx, session, raw)
	if err != nil {
		return Page{}, err
	}
	if err = s.checkHost(u); err != nil {
		return Page{}, err
	}
	if linkOnly(u.Hostname()) {
		return Page{URL: u.String(), FinalURL: u.String()}, ErrLinkOnly
	}
	ctx, cancel := context.WithTimeout(ctx, s.deps.Options.fetchTimeout)
	defer cancel()
	if meta(ctx).traceID == "" {
		ctx = withMeta(ctx, meta(ctx))
	}
	sum := sha256.Sum256([]byte(u.String()))
	path := filepath.Join(s.cache, hex.EncodeToString(sum[:])+".json")
	release, err := s.lockPage(ctx, path)
	if err != nil {
		return Page{}, err
	}
	defer release()
	s.sweepCache(s.deps.Now())
	if page, ok := s.cachedPage(path, u.String()); ok {
		return page, nil
	}
	var page Page
	if isNowcoder(u.Hostname()) {
		page, err = s.readArticle(ctx, u)
	} else {
		page, err = s.readHTTP(ctx, u)
		var redirect *browserRedirect
		if errors.As(err, &redirect) {
			page, err = s.readArticle(ctx, redirect.url)
		}
	}
	if err != nil {
		return page, err
	}
	if err := ctx.Err(); err != nil {
		return Page{}, err
	}
	page.URL, page.FetchedAt = u.String(), s.deps.Now().UnixMilli()
	if err := s.savePage(path, page); err != nil {
		return Page{}, errors.New("保存网页缓存失败")
	}
	return page, nil
}

func (s *Service) readHTTP(ctx context.Context, u *url.URL) (Page, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u.String(), nil)
	if err != nil {
		return Page{}, ErrAddress
	}
	req.Header.Set("Accept", "text/html,application/xhtml+xml")
	res, err := s.fetchClient.Do(req)
	if err != nil {
		// 拨号时被地址检查拦下的，只给检查的结论，不带「dial tcp 地址:端口」
		if errors.Is(err, ErrFakeIPPlain) {
			return Page{}, ErrFakeIPPlain
		}
		if errors.Is(err, ErrAddress) {
			return Page{}, ErrAddress
		}
		var failed *url.Error
		if errors.As(err, &failed) {
			var redirect *linkRedirect
			if errors.As(err, &redirect) {
				return Page{URL: u.String(), FinalURL: redirect.url.String()}, ErrLinkOnly
			}
			// net/http 错误可能含网页地址和查询参数。
			err = failed.Err
		}
		return Page{}, err
	}
	defer res.Body.Close()
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		return Page{}, fmt.Errorf("无法读取网页（HTTP %d）", res.StatusCode)
	}
	if res.ContentLength > pageMaxBytes {
		return Page{}, ErrPageSize
	}
	body, err := io.ReadAll(io.LimitReader(res.Body, pageMaxBytes+1))
	if err != nil {
		return Page{}, err
	}
	if len(body) > pageMaxBytes {
		return Page{}, ErrPageSize
	}
	reader, err := charset.NewReader(bytes.NewReader(body), res.Header.Get("Content-Type"))
	if err != nil {
		return Page{}, errors.New("不支持网页的字符编码")
	}
	article, err := trafilatura.Extract(reader, trafilatura.Options{
		EnableFallback: true, ExcludeComments: true, HtmlDateMode: trafilatura.Disabled,
	})
	if err != nil || strings.TrimSpace(article.ContentText) == "" {
		return Page{}, errors.New("网页没有可读的正文")
	}
	return Page{FinalURL: res.Request.URL.String(), Title: article.Metadata.Title, Text: article.ContentText}, nil
}

func (s *Service) readArticle(ctx context.Context, u *url.URL) (Page, error) {
	if s.deps.Articles == nil {
		return Page{}, errors.New("牛客正文读取尚未连接内置浏览器")
	}
	if err := browser.CheckBrowserHost(ctx, u, s.deps.Options.TestMode); err != nil {
		return Page{}, err
	}
	articles, err := s.deps.Articles.ReadArticles(ctx, []string{u.String()})
	if usageErr := s.usage(ctx, "fetch", "web.fetch", "browser"); usageErr != nil {
		return Page{}, errors.New("无法保存网页读取用量")
	}
	if err != nil {
		return Page{}, err
	}
	if len(articles) == 0 || strings.TrimSpace(articles[0].Text) == "" {
		return Page{}, errors.New("网页没有可读的正文")
	}
	a := articles[0]
	if len(a.Text) > pageMaxBytes {
		return Page{}, ErrPageSize
	}
	finalURL := u
	if a.URL != "" {
		finalURL, err = normalizeURL(a.URL)
		if err != nil || !isNowcoder(finalURL.Hostname()) {
			return Page{}, ErrAddress
		}
	}
	return Page{FinalURL: finalURL.String(), Title: a.Title, Text: a.Text}, nil
}

func (s *Service) lockPage(ctx context.Context, path string) (func(), error) {
	for {
		s.mu.Lock()
		done := s.fetching[path]
		if done == nil {
			done = make(chan struct{})
			s.fetching[path] = done
			s.mu.Unlock()
			return func() {
				s.mu.Lock()
				delete(s.fetching, path)
				close(done)
				s.mu.Unlock()
			}, nil
		}
		s.mu.Unlock()
		select {
		case <-done:
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	}
}

func (s *Service) cachedPage(path, url string) (Page, bool) {
	f, err := os.Open(path)
	if err != nil {
		return Page{}, false
	}
	defer f.Close()
	var page Page
	err = json.NewDecoder(io.LimitReader(f, 6*pageMaxBytes)).Decode(&page)
	age := s.deps.Now().Sub(time.UnixMilli(page.FetchedAt))
	if err != nil || page.URL != url || age < 0 || age >= cacheLife {
		return Page{}, false
	}
	page.FromCache = true
	return page, true
}

func (s *Service) savePage(path string, page Page) error {
	f, err := os.CreateTemp(s.cache, ".web-")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	err = json.NewEncoder(f).Encode(page)
	if closeErr := f.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return err
	}
	// 用页面时钟记录过期时间，便于在重启后清理。
	now := time.UnixMilli(page.FetchedAt)
	if err := os.Chtimes(f.Name(), now, now); err != nil {
		return err
	}
	return os.Rename(f.Name(), path)
}

func (s *Service) sweepCache(now time.Time) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if !s.nextSweep.IsZero() && now.Before(s.nextSweep) {
		return
	}
	s.nextSweep = now.Add(time.Hour)
	entries, err := os.ReadDir(s.cache)
	if err != nil {
		return
	}
	for _, entry := range entries {
		path := filepath.Join(s.cache, entry.Name())
		if len(entry.Name()) != 69 || !strings.HasSuffix(entry.Name(), ".json") || s.fetching[path] != nil {
			continue
		}
		info, err := entry.Info()
		if err == nil && info.Mode().IsRegular() && now.Sub(info.ModTime()) >= cacheLife {
			_ = os.Remove(path)
		}
	}
}
