package github

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"strconv"
	"strings"
	"time"

	"cv/internal/store"
	"cv/internal/store/sqlitegen"

	gh "github.com/google/go-github/v84/github"
)

const githubAPI = "https://api.github.com/"

var ownerName = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9-]*$`)
var repositoryName = regexp.MustCompile(`^[a-zA-Z0-9_.-]+$`)

func (s *Service) apiBase() (*url.URL, error) {
	base := s.deps.APIBase
	if base == "" && !s.deps.TestMode {
		base = githubAPI
	}
	u, err := url.Parse(strings.TrimRight(base, "/") + "/")
	if err != nil || u.Host == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" {
		return nil, errors.New("GitHub 接口地址无效")
	}
	ip := net.ParseIP(u.Hostname())
	local := ip != nil && ip.IsLoopback() || u.Hostname() == "localhost"
	if s.deps.TestMode && !local {
		return nil, errors.New("自检需要本机 GitHub 夹具")
	}
	if u.Scheme != "https" && !(local && u.Scheme == "http") {
		return nil, errors.New("GitHub 接口必须使用 HTTPS")
	}
	return u, nil
}

func sameOrigin(a, b *url.URL) bool {
	return a.Scheme == b.Scheme && strings.EqualFold(a.Host, b.Host)
}

func (s *Service) httpClient(base *url.URL, redirect func(*url.URL) bool) *http.Client {
	c := &http.Client{Timeout: 2 * time.Minute}
	if s.deps.HTTP != nil {
		*c = *s.deps.HTTP
	}
	original := c.CheckRedirect
	c.CheckRedirect = func(req *http.Request, via []*http.Request) error {
		if len(via) >= 5 || req.URL.User != nil || !redirect(req.URL) {
			return errors.New("GitHub 下载地址无效")
		}
		if !sameOrigin(req.URL, base) {
			req.Header.Del("Authorization")
		}
		if original != nil {
			return original(req, via)
		}
		return nil
	}
	return c
}

func (s *Service) client(token string) (*gh.Client, error) {
	base, err := s.apiBase()
	if err != nil {
		return nil, err
	}
	client := gh.NewClient(s.httpClient(base, func(u *url.URL) bool { return sameOrigin(base, u) })).WithAuthToken(token)
	client.BaseURL = base
	return client, nil
}

func (s *Service) connection() (string, account, error) {
	if s.deps.Secrets == nil {
		return "", account{}, errors.New("GitHub 密钥存储尚未接入")
	}
	fields, err := s.deps.Secrets.Read()
	if err != nil {
		return "", account{}, errors.New("无法读取 GitHub 令牌")
	}
	var token string
	var who account
	if raw := fields[tokenKey]; len(raw) > 0 && json.Unmarshal(raw, &token) != nil {
		return "", who, errors.New("本机 GitHub 令牌格式无效")
	}
	if raw := fields[accountKey]; len(raw) > 0 && json.Unmarshal(raw, &who) != nil {
		return "", who, errors.New("本机 GitHub 账号格式无效")
	}
	return token, who, nil
}

func status(token string, who account) Status {
	if token == "" {
		return Status{}
	}
	prefix := ""
	for _, marker := range []string{"github_pat_", "ghp_", "gho_", "ghu_", "ghs_", "ghr_"} {
		if strings.HasPrefix(token, marker) {
			prefix = marker
			break
		}
	}
	if tail := strings.TrimPrefix(token, prefix); len(tail) > 10 {
		prefix += tail[:4]
	}
	return Status{Connected: true, Login: who.Login, TokenMask: prefix + "••••••••"}
}

func (s *Service) Status(ctx context.Context) (Status, error) {
	if err := ctx.Err(); err != nil {
		return Status{}, err
	}
	token, who, err := s.connection()
	return status(token, who), err
}

func (s *Service) Connect(ctx context.Context, token string) (Status, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	token = strings.TrimSpace(token)
	if token == "" || strings.ContainsAny(token, " \t\r\n") {
		return Status{}, errors.New("请输入有效的 GitHub 令牌")
	}
	client, err := s.client(token)
	if err != nil {
		return Status{}, err
	}
	user, response, err := client.Users.Get(ctx, "")
	if err != nil {
		return Status{}, s.apiError(ctx, response, err)
	}
	who := account{Login: user.GetLogin(), ID: user.GetID()}
	if who.Login == "" {
		return Status{}, errors.New("GitHub 未返回当前账号")
	}
	_, previous, err := s.connection()
	if err != nil {
		return Status{}, err
	}
	if previous.Login != "" && !strings.EqualFold(who.Login, previous.Login) &&
		(who.ID == 0 || who.ID != previous.ID) {
		if err := s.forgetRepos(ctx); err != nil {
			return Status{}, err
		}
	}
	rawToken, _ := json.Marshal(token)
	rawAccount, _ := json.Marshal(who)
	if err := s.deps.Secrets.Update(func(fields map[string]json.RawMessage) error {
		fields[tokenKey], fields[accountKey] = rawToken, rawAccount
		return nil
	}); err != nil {
		return Status{}, errors.New("无法保存 GitHub 令牌")
	}
	return status(token, who), nil
}

func (s *Service) Disconnect(ctx context.Context) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.deps.Secrets == nil {
		return errors.New("GitHub 密钥存储尚未接入")
	}
	if err := s.deps.Secrets.Update(func(fields map[string]json.RawMessage) error {
		delete(fields, tokenKey)
		delete(fields, accountKey)
		return nil
	}); err != nil {
		return errors.New("无法删除本机 GitHub 令牌")
	}
	return s.forgetRepos(ctx)
}

func (s *Service) forgetRepos(ctx context.Context) error {
	if err := os.RemoveAll(s.cacheRoot()); err != nil {
		return errors.New("无法删除本机 GitHub 仓库缓存")
	}
	return s.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		return []store.Change{repoChange(0)}, sqlitegen.New(tx).GitHubForgetRepos(ctx)
	})
}

func (s *Service) authenticated() (*gh.Client, string, error) {
	token, _, err := s.connection()
	if err != nil {
		return nil, "", err
	}
	if token == "" {
		return nil, "", errors.New("请先连接 GitHub")
	}
	client, err := s.client(token)
	return client, token, err
}

func (s *Service) rateLimit(h http.Header, status int) error {
	if h.Get("X-RateLimit-Remaining") != "0" && status != http.StatusTooManyRequests &&
		!(status == http.StatusForbidden && h.Get("Retry-After") != "") {
		return nil
	}
	unix, _ := strconv.ParseInt(h.Get("X-RateLimit-Reset"), 10, 64)
	retry, _ := strconv.Atoi(h.Get("Retry-After"))
	now := s.deps.Now()
	switch {
	case retry > 0:
		return fmt.Errorf("GitHub 请求次数已用完，%s 后恢复", now.Add(time.Duration(retry)*time.Second).Format("15:04"))
	case unix > 0:
		return fmt.Errorf("GitHub 请求次数已用完，%s 后恢复", time.Unix(unix, 0).In(now.Location()).Format("15:04"))
	default:
		return errors.New("GitHub 请求次数已用完，请稍后重试")
	}
}

func (s *Service) apiError(ctx context.Context, r *gh.Response, cause error) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	if r != nil {
		return s.apiStatus(r.Header, r.StatusCode)
	}
	var limited *gh.RateLimitError
	if errors.As(cause, &limited) {
		if err := s.rateLimit(limited.Response.Header, limited.Response.StatusCode); err != nil {
			return err
		}
	}
	return errors.New("连不上 GitHub，请检查网络连接")
}

func (s *Service) apiStatus(headers http.Header, code int) error {
	if err := s.rateLimit(headers, code); err != nil {
		return err
	}
	switch code {
	case http.StatusUnauthorized:
		expires, _ := time.Parse("2006-01-02 15:04:05 -0700", headers.Get("GitHub-Authentication-Token-Expiration"))
		if !expires.IsZero() && !s.deps.Now().Before(expires) {
			return errors.New("GitHub 令牌已过期")
		}
		return errors.New("GitHub 令牌无效或已过期")
	case http.StatusForbidden:
		return errors.New("GitHub 令牌权限不足，请检查仓库授权和只读权限")
	case http.StatusNotFound:
		return errors.New("GitHub 找不到仓库内容，或令牌没有读取权限")
	default:
		return fmt.Errorf("GitHub 请求未完成（HTTP %d）", code)
	}
}

func (s *Service) RefreshRepos(ctx context.Context) (RepoGroups, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	client, _, err := s.authenticated()
	if err != nil {
		return RepoGroups{}, err
	}
	opts := &gh.RepositoryListByAuthenticatedUserOptions{
		Affiliation: "owner,collaborator,organization_member",
		ListOptions: gh.ListOptions{PerPage: 100},
	}
	for {
		repos, res, err := client.Repositories.ListByAuthenticatedUser(ctx, opts)
		if err != nil {
			return RepoGroups{}, s.apiError(ctx, res, err)
		}
		if err := s.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
			q := sqlitegen.New(tx)
			changes := make([]store.Change, 0, len(repos))
			for _, repo := range repos {
				item, ok := remoteMetadata(repo)
				if !ok {
					continue
				}
				raw, err := json.Marshal(item)
				if err != nil {
					return nil, err
				}
				id, err := q.GitHubUpsertRepo(ctx, sqlitegen.GitHubUpsertRepoParams{
					FullName: item.Owner + "/" + item.Name, Remote: string(raw),
				})
				if err != nil {
					return nil, err
				}
				changes = append(changes, repoChange(id))
			}
			return changes, nil
		}); err != nil {
			return RepoGroups{}, err
		}
		if res.NextPage <= opts.Page {
			break
		}
		if err := s.rateLimit(res.Header, res.StatusCode); err != nil {
			groups, readErr := s.Repos(ctx)
			return groups, errors.Join(err, readErr)
		}
		opts.Page = res.NextPage
	}
	return s.Repos(ctx)
}

func remoteMetadata(repo *gh.Repository) (remoteRepo, bool) {
	owner := repo.GetOwner()
	login, name := owner.GetLogin(), repo.GetName()
	if !ownerName.MatchString(login) || !repositoryName.MatchString(name) || name == "." || name == ".." {
		return remoteRepo{}, false
	}
	year := 0
	if t := repo.GetCreatedAt().Time; !t.IsZero() {
		year = t.Year()
	}
	return remoteRepo{
		Name: name, Owner: login, URL: repo.GetHTMLURL(), RemoteURL: repo.GetCloneURL(),
		Language: repo.GetLanguage(), Stars: repo.GetStargazersCount(), Year: year,
		Organization: strings.EqualFold(owner.GetType(), "Organization"),
		Private:      repo.GetPrivate(), Description: repo.GetDescription(), Homepage: repo.GetHomepage(),
		Branch: repo.GetDefaultBranch(),
	}, true
}
