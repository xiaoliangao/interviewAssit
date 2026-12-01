// Package github 从本机仓库副本提取带出处的待确认要点。
package github

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"path/filepath"
	"sync"
	"time"

	"cv/internal/applog"
	"cv/internal/core/llmcall"
	"cv/internal/core/proposals"
	"cv/internal/profile"
	"cv/internal/secrets"
	"cv/internal/store"
	"cv/internal/store/sqlitegen"
	"cv/internal/tasks"
)

const (
	TaskExtract         = "github.extract"
	CardUnbacked        = "github.unbacked"
	SettingMaxFiles     = "github.max_files"
	SettingCommitEmails = "github.commit_emails"
	tokenKey            = "github.token"
	accountKey          = "github.account"
)

type Deps struct {
	DB        *store.DB
	Queue     *tasks.Queue
	Caller    llmcall.Caller
	Proposals proposals.Creator
	Profile   *profile.Service
	Secrets   *secrets.File
	Layout    store.Layout
	APIBase   string
	HTTP      *http.Client
	Now       func() time.Time
	Log       *applog.Logger
	TestMode  bool
}

type Service struct {
	deps Deps
	// 同步、断开和提取不能同时改动同一份本机副本。
	mu sync.Mutex
}

func New(deps Deps) *Service {
	if deps.Now == nil {
		deps.Now = time.Now
	}
	if deps.Layout.Root == "" && deps.DB != nil {
		deps.Layout = deps.DB.Layout
	}
	s := &Service{deps: deps}
	if deps.Queue != nil {
		deps.Queue.RegisterWith(TaskExtract, s.runExtract, tasks.TaskOptions{Network: !deps.TestMode})
	}
	return s
}

type Status struct {
	Connected bool   `json:"connected"`
	Login     string `json:"login"`
	TokenMask string `json:"token_mask"`
}

type account struct {
	Login string `json:"login"`
	ID    int64  `json:"id"`
}

type Repo struct {
	ID           int64    `json:"id"`
	Name         string   `json:"name"`
	FullName     string   `json:"full_name"`
	Language     string   `json:"language"`
	URL          string   `json:"url"`
	Stars        int      `json:"stars"`
	CommitCount  *int     `json:"commit_count"`
	Year         int      `json:"year"`
	Organization bool     `json:"organization"`
	Private      bool     `json:"private"`
	Selected     bool     `json:"selected"`
	Confirmed    bool     `json:"confirmed"`
	SyncedAt     *int64   `json:"synced_at"`
	HasDraft     bool     `json:"has_draft"`
	UploadBytes  int64    `json:"upload_bytes,omitempty"`
	Warning      *Warning `json:"warning,omitempty"`
}

type RepoGroups struct {
	GitHub  []Repo `json:"github"`
	Uploads []Repo `json:"uploads"`
}

type remoteRepo struct {
	Name         string `json:"name"`
	Owner        string `json:"owner"`
	Language     string `json:"language"`
	URL          string `json:"url"`
	RemoteURL    string `json:"remote_url"`
	Description  string `json:"description"`
	Homepage     string `json:"homepage"`
	Branch       string `json:"branch"`
	Stars        int    `json:"stars"`
	Year         int    `json:"year"`
	Organization bool   `json:"organization"`
	Private      bool   `json:"private"`
}

type uploadRepo struct {
	Key      string `json:"key"`
	Name     string `json:"name"`
	Root     string `json:"root"`
	Language string `json:"language"`
	Year     int    `json:"year"`
	Bytes    int64  `json:"bytes"`
}

type repoMeta struct {
	Remote       *remoteRepo `json:"remote,omitempty"`
	Upload       *uploadRepo `json:"upload,omitempty"`
	Confirmed    bool        `json:"confirmed,omitempty"`
	Warning      *Warning    `json:"warning,omitempty"`
	Version      string      `json:"version,omitempty"`
	CommitCount  *int        `json:"commit_count,omitempty"`
	Draft        *Draft      `json:"draft,omitempty"`
	LastTask     int64       `json:"last_task,omitempty"`
	ExperienceID int64       `json:"experience_id,omitempty"`
}

type repoRecord struct {
	row  sqlitegen.GithubRepo
	meta repoMeta
}

func decodeRepo(row sqlitegen.GithubRepo) (repoRecord, error) {
	r := repoRecord{row: row}
	err := json.Unmarshal([]byte(row.Meta), &r.meta)
	return r, err
}

func queryRepo(ctx context.Context, q *sqlitegen.Queries, id int64) (repoRecord, error) {
	row, err := q.GitHubRepo(ctx, id)
	if errors.Is(err, sql.ErrNoRows) {
		return repoRecord{}, errors.New("找不到项目")
	}
	if err != nil {
		return repoRecord{}, err
	}
	return decodeRepo(row)
}

func (s *Service) repo(ctx context.Context, id int64) (repoRecord, error) {
	var r repoRecord
	err := s.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error {
		var err error
		r, err = queryRepo(ctx, sqlitegen.New(tx), id)
		return err
	})
	return r, err
}

func (r repoRecord) save(ctx context.Context, q *sqlitegen.Queries) error {
	raw, err := json.Marshal(r.meta)
	if err != nil {
		return err
	}
	return q.GitHubSaveRepo(ctx, sqlitegen.GitHubSaveRepoParams{
		ID: r.row.ID, Selected: r.row.Selected, Meta: string(raw), SyncedAt: r.row.SyncedAt,
	})
}

func repoChange(id int64) store.Change { return store.Change{Table: "github_repos", ID: id} }

func (s *Service) saveRepo(ctx context.Context, r repoRecord) error {
	return s.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		return []store.Change{repoChange(r.row.ID)}, r.save(ctx, sqlitegen.New(tx))
	})
}

func (r repoRecord) view() Repo {
	rep := Repo{
		ID: r.row.ID, FullName: r.row.FullName, Selected: r.row.Selected == 1,
		Confirmed: r.meta.Confirmed, HasDraft: r.meta.Draft != nil,
		CommitCount: r.meta.CommitCount, Warning: r.meta.Warning,
	}
	if r.row.SyncedAt.Valid {
		rep.SyncedAt = &r.row.SyncedAt.Int64
	}
	if u := r.meta.Upload; u != nil {
		rep.Name, rep.FullName, rep.Year, rep.UploadBytes, rep.Language = u.Name, u.Name, u.Year, u.Bytes, u.Language
	}
	if g := r.meta.Remote; g != nil {
		rep.Name, rep.Language, rep.Year, rep.Stars = g.Name, g.Language, g.Year, g.Stars
		rep.Organization, rep.Private, rep.URL = g.Organization, g.Private, g.URL
	}
	return rep
}

func (s *Service) Repos(ctx context.Context) (RepoGroups, error) {
	list := RepoGroups{GitHub: []Repo{}, Uploads: []Repo{}}
	err := s.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error {
		rows, err := sqlitegen.New(tx).GitHubRepos(ctx)
		if err != nil {
			return err
		}
		for _, row := range rows {
			r, err := decodeRepo(row)
			if err != nil {
				return err
			}
			if r.meta.Upload != nil {
				list.Uploads = append(list.Uploads, r.view())
			} else if r.meta.Remote != nil {
				list.GitHub = append(list.GitHub, r.view())
			}
		}
		return nil
	})
	return list, err
}

func (s *Service) cacheRoot() string {
	return filepath.Join(s.deps.Layout.Cache, "github")
}

func (s *Service) repoCache(r repoRecord) string {
	g := r.meta.Remote
	return filepath.Join(s.cacheRoot(), g.Owner+"__"+g.Name)
}

func (s *Service) projectDir(r repoRecord) string {
	if u := r.meta.Upload; u != nil {
		return filepath.Join(s.deps.Layout.Imports, u.Key, "project", u.Root)
	}
	return filepath.Join(s.repoCache(r), r.meta.Version)
}

func (s *Service) Draft(ctx context.Context, id int64) (*Draft, error) {
	r, err := s.repo(ctx, id)
	return r.meta.Draft, err
}
