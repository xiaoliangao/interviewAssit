package github

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"

	"cv/internal/codescan"
	"cv/internal/store"
	"cv/internal/store/sqlitegen"

	gh "github.com/google/go-github/v84/github"
)

const maxArchiveBytes = 100 << 20
const maxCommits = 1000
const snapshotFile = "snapshot.json"

type commit struct {
	Hash    string    `json:"hash"`
	Message string    `json:"message"`
	Login   string    `json:"login,omitempty"`
	Email   string    `json:"email,omitempty"`
	At      time.Time `json:"at"`
}

type snapshot struct {
	Revision      string   `json:"revision"`
	Root          string   `json:"root"`
	ReadmePath    string   `json:"readme_path"`
	Readme        string   `json:"readme"`
	Tree          []string `json:"tree"`
	TreeTruncated bool     `json:"tree_truncated"`
	Commits       []commit `json:"commits"`
	CommitsCapped bool     `json:"commits_capped"`
}

func (s *Service) Sync(ctx context.Context, id int64) (Repo, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	r, err := s.repo(ctx, id)
	if err != nil {
		return Repo{}, err
	}
	if r.meta.Remote == nil {
		return Repo{}, errors.New("上传项目无需同步")
	}
	if r.row.Selected == 0 {
		return Repo{}, errors.New("请先勾选仓库")
	}
	client, token, err := s.authenticated()
	if err != nil {
		return Repo{}, err
	}
	g := r.meta.Remote
	current, res, err := client.Repositories.Get(ctx, g.Owner, g.Name)
	if err != nil {
		return Repo{}, s.apiError(ctx, res, err)
	}
	if err := s.rateLimit(res.Header, res.StatusCode); err != nil {
		return Repo{}, err
	}
	updated, ok := remoteMetadata(current)
	if !ok || !strings.EqualFold(g.Owner, updated.Owner) || !strings.EqualFold(g.Name, updated.Name) {
		return Repo{}, errors.New("GitHub 仓库已更名，请刷新仓库列表")
	}
	// 大小写变化不能改变已登记的缓存路径。
	updated.Owner, updated.Name = g.Owner, g.Name
	g = &updated
	data, err := s.fetchSnapshot(ctx, client, g)
	if err != nil {
		return Repo{}, err
	}

	parent := s.repoCache(r)
	if err := os.MkdirAll(parent, 0700); err != nil {
		return Repo{}, err
	}
	stage, err := os.MkdirTemp(parent, ".sync-")
	if err != nil {
		return Repo{}, err
	}
	defer os.RemoveAll(stage)
	zip := filepath.Join(stage, "repo.zip")
	if err := s.download(ctx, client.BaseURL, token, g, data.Revision, zip); err != nil {
		return Repo{}, err
	}
	unpacked, err := codescan.Unzip(zip, filepath.Join(stage, "project"), codescan.Limits{})
	if err != nil {
		return Repo{}, errors.Join(errors.New("无法解开仓库压缩包，请上传精简后的 ZIP"), err)
	}
	data.Root = unpacked.Root
	if err := os.Remove(zip); err != nil {
		return Repo{}, err
	}
	raw, err := json.Marshal(data)
	if err != nil {
		return Repo{}, err
	}
	if err := os.WriteFile(filepath.Join(stage, snapshotFile), raw, 0600); err != nil {
		return Repo{}, err
	}

	old := r.meta.Version
	r.meta.Version = rand.Text()
	published := filepath.Join(parent, r.meta.Version)
	if err := os.Rename(stage, published); err != nil {
		return Repo{}, err
	}
	count := len(data.Commits)
	r.meta.Remote, r.meta.CommitCount = g, &count
	r.row.SyncedAt = sql.NullInt64{Int64: s.deps.Now().UnixMilli(), Valid: true}
	if err := s.saveRepo(ctx, r); err != nil {
		return Repo{}, errors.Join(err, os.RemoveAll(published))
	}
	if old != "" {
		if err := os.RemoveAll(filepath.Join(parent, old)); err != nil && s.deps.Log != nil {
			_ = s.deps.Log.Log(context.WithoutCancel(ctx), "github-sync", slog.LevelWarn, "无法清理上一版 GitHub 缓存")
		}
	}
	return r.view(), nil
}

func (s *Service) fetchSnapshot(ctx context.Context, client *gh.Client, g *remoteRepo) (snapshot, error) {
	var data snapshot
	opts := &gh.CommitsListOptions{SHA: g.Branch, ListOptions: gh.ListOptions{PerPage: 100}}
	for {
		rows, res, err := client.Repositories.ListCommits(ctx, g.Owner, g.Name, opts)
		if err != nil {
			if res != nil && res.StatusCode == http.StatusConflict {
				return data, errors.New("GitHub 仓库没有可同步的提交")
			}
			return data, s.apiError(ctx, res, err)
		}
		for _, row := range rows {
			if len(data.Commits) == maxCommits {
				data.CommitsCapped = true
				break
			}
			hash := row.GetSHA()
			if !validHash(hash) {
				continue
			}
			details := row.GetCommit()
			author := details.GetAuthor()
			data.Commits = append(data.Commits, commit{
				Hash: hash, Message: details.GetMessage(),
				Login: row.GetAuthor().GetLogin(), Email: author.GetEmail(), At: author.GetDate().Time,
			})
		}
		if err := s.rateLimit(res.Header, res.StatusCode); err != nil {
			return data, err
		}
		if res.NextPage <= opts.Page || len(data.Commits) >= maxCommits {
			data.CommitsCapped = data.CommitsCapped || res.NextPage > opts.Page
			break
		}
		opts.Page = res.NextPage
	}
	if len(data.Commits) == 0 {
		return data, errors.New("GitHub 仓库没有可同步的提交")
	}
	data.Revision = data.Commits[0].Hash
	var err error
	var res *gh.Response
	data.ReadmePath, data.Readme, res, err = s.fetchReadme(ctx, client, g, data.Revision)
	if err != nil {
		return data, err
	}
	if err := s.rateLimit(res.Header, res.StatusCode); err != nil {
		return data, err
	}
	tree, res, err := client.Git.GetTree(ctx, g.Owner, g.Name, data.Revision, true)
	if err != nil {
		return data, s.apiError(ctx, res, err)
	}
	if err := s.rateLimit(res.Header, res.StatusCode); err != nil {
		return data, err
	}
	data.TreeTruncated = tree.GetTruncated()
	for _, entry := range tree.Entries {
		if entry.GetType() == "blob" || entry.GetType() == "commit" {
			data.Tree = append(data.Tree, entry.GetPath())
		}
	}
	return data, nil
}

func (s *Service) fetchReadme(ctx context.Context, client *gh.Client, g *remoteRepo, ref string) (string, string, *gh.Response, error) {
	file, res, err := client.Repositories.GetReadme(ctx, g.Owner, g.Name, &gh.RepositoryContentGetOptions{Ref: ref})
	if err != nil {
		if res != nil && res.StatusCode == http.StatusNotFound && s.rateLimit(res.Header, res.StatusCode) == nil {
			return "", "", res, nil
		}
		return "", "", res, s.apiError(ctx, res, err)
	}
	if codescan.Skip(file.GetPath(), int64(file.GetSize()), nil) != "" {
		return file.GetPath(), "", res, nil
	}
	body, err := file.GetContent()
	if err != nil {
		return "", "", res, errors.New("无法读取 GitHub README 内容")
	}
	return file.GetPath(), body, res, nil
}

func (s *Service) download(ctx context.Context, base *url.URL, token string, g *remoteRepo, rev, dest string) error {
	endpoint := base.JoinPath("repos", g.Owner, g.Name, "zipball", rev)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint.String(), nil)
	if err != nil {
		return errors.New("无法创建仓库下载请求")
	}
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Accept", "application/vnd.github+json")
	client := s.httpClient(base, func(u *url.URL) bool {
		return sameOrigin(u, base) || !s.deps.TestMode && strings.EqualFold(base.Host, "api.github.com") &&
			u.Scheme == "https" && strings.EqualFold(u.Host, "codeload.github.com")
	})
	res, err := client.Do(req)
	if err != nil {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		return errors.New("无法下载仓库压缩包，请检查网络连接")
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return s.apiStatus(res.Header, res.StatusCode)
	}
	limitErr := errors.New("仓库压缩包超过 100 MB，请上传精简后的 ZIP")
	if res.ContentLength > maxArchiveBytes {
		return limitErr
	}
	f, err := os.OpenFile(dest, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		return err
	}
	n, err := io.Copy(f, io.LimitReader(res.Body, maxArchiveBytes+1))
	err = errors.Join(err, f.Close())
	if n > maxArchiveBytes {
		return limitErr
	}
	if err != nil {
		return errors.New("仓库压缩包下载未完成")
	}
	return nil
}

func (s *Service) loadSnapshot(r repoRecord) (snapshot, error) {
	var data snapshot
	if r.meta.Remote == nil || r.meta.Version == "" {
		return data, errors.New("请先同步仓库")
	}
	raw, err := os.ReadFile(filepath.Join(s.projectDir(r), snapshotFile))
	if err != nil {
		return data, errors.New("无法读取仓库缓存，请重新同步")
	}
	if err := json.Unmarshal(raw, &data); err != nil {
		return data, errors.New("仓库缓存无效，请重新同步")
	}
	return data, nil
}

func (s *Service) Upload(ctx context.Context, zipPath string) (Repo, error) {
	if strings.TrimSpace(zipPath) == "" {
		return Repo{}, errors.New("请选择项目压缩包")
	}
	info, err := os.Stat(zipPath)
	if err != nil || !info.Mode().IsRegular() {
		return Repo{}, errors.New("无法读取项目压缩包")
	}
	parent, err := os.MkdirTemp(s.deps.Layout.Imports, "github-")
	if err != nil {
		return Repo{}, err
	}
	saved := false
	defer func() {
		if !saved {
			_ = os.RemoveAll(parent)
		}
	}()
	project := filepath.Join(parent, "project")
	data, err := codescan.Unzip(zipPath, project, codescan.Limits{})
	if err != nil {
		return Repo{}, err
	}
	u := uploadRepo{
		Key: filepath.Base(parent), Root: data.Root, Name: filepath.Base(zipPath),
		Language: primaryLanguage(filepath.Join(project, data.Root)), Year: s.deps.Now().Year(), Bytes: info.Size(),
	}
	r := repoRecord{meta: repoMeta{Upload: &u, Version: u.Key}}
	r.row.FullName = "upload:" + u.Key
	raw, err := json.Marshal(r.meta)
	if err != nil {
		return Repo{}, err
	}
	err = s.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		id, err := sqlitegen.New(tx).GitHubInsertUpload(ctx, sqlitegen.GitHubInsertUploadParams{FullName: r.row.FullName, Meta: string(raw)})
		r.row.ID = id
		return []store.Change{repoChange(id)}, err
	})
	saved = err == nil
	return r.view(), err
}
