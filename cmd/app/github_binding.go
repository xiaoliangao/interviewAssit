package main

// 第 12 步 GitHub 给界面的方法（GH-01～09、COST-10）。读写都在 internal/github；这里只做三件事：
// 选压缩包的系统对话框、把两组仓库拼成一个列表并补上提取任务的状态、把草稿整理成界面直接能显示的样子。

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"strings"
	"unicode/utf8"

	"github.com/egoist/mygo"

	"cv/internal/core/proposals"
	"cv/internal/github"
)

type GitHubBinding struct{ c *core }

type GitHubStatus struct {
	Connected bool   `json:"connected"`
	Login     string `json:"login"`
	TokenHint string `json:"token_hint"`
}

type GitHubRepo struct {
	ID       int64  `json:"id"`
	Kind     string `json:"kind"` // github、upload
	Name     string `json:"name"`
	FullName string `json:"full_name"`
	Language string `json:"language"`
	Stars    int    `json:"stars"`
	Commits  int    `json:"commits"`
	Year     int    `json:"year"`
	Size     int64  `json:"size"`
	Org      bool   `json:"org"`
	Selected bool   `json:"selected"`
	SyncedAt int64  `json:"synced_at"`
	HasDraft bool   `json:"has_draft"`
	Task     string `json:"task"` // 最近一次提取：queued、running；结束了为空
	Progress string `json:"progress"`
	Error    string `json:"error"`
	Warning  string `json:"warning"`
}

type GitHubSelection struct {
	Selected bool     `json:"selected"`
	Warning  string   `json:"warning"`
	Reasons  []string `json:"reasons"`
}

type GitHubEstimate struct {
	MicroCNY          int64  `json:"micro_cny"`
	RemainingMicroCNY int64  `json:"remaining_micro_cny"`
	Known             bool   `json:"known"`
	Files             int    `json:"files"`
	CanStart          bool   `json:"can_start"`
	Message           string `json:"message"`
}

type GitHubSourceLabel struct {
	Label string `json:"label"`
}

type GitHubClaim struct {
	Index   int                 `json:"index"`
	Text    string              `json:"text"`
	Sources []GitHubSourceLabel `json:"sources"`
}

type GitHubCheck struct {
	ClaimID   int64  `json:"claim_id"`
	ClaimCode string `json:"claim_code"`
	Text      string `json:"text"`   // 要点里相关的那一句
	Number    string `json:"number"` // 没找到出处的数字所在的那一句
	Backed    bool   `json:"backed"`
	Source    string `json:"source"` // 对上的出处显示名
}

type GitHubDraft struct {
	RepoID   int64         `json:"repo_id"`
	Period   string        `json:"period"`
	OwnShare float64       `json:"own_share"` // 0～1；没有提交记录时为 -1
	Claims   []GitHubClaim `json:"claims"`
	Checks   []GitHubCheck `json:"checks"`
	Files    int           `json:"files"`
	Commits  int           `json:"commits"`
	Secrets  int           `json:"secrets"`
}

func (b GitHubBinding) svc() (*github.Service, error) {
	if b.c.GitHub == nil {
		return nil, errors.New("GitHub 连接尚未就绪")
	}
	return b.c.GitHub, nil
}

func gitHubStatus(st github.Status) GitHubStatus {
	return GitHubStatus{Connected: st.Connected, Login: st.Login, TokenHint: st.TokenMask}
}

func (b GitHubBinding) Status(ctx context.Context) (GitHubStatus, error) {
	s, err := b.svc()
	if err != nil {
		return GitHubStatus{}, err
	}
	st, err := s.Status(ctx)
	return gitHubStatus(st), err
}

// Connect 校验通过才保存令牌。令牌只经过这一个参数，不写日志。
func (b GitHubBinding) Connect(ctx context.Context, token string) (GitHubStatus, error) {
	s, err := b.svc()
	if err != nil {
		return GitHubStatus{}, err
	}
	st, err := s.Connect(ctx, strings.TrimSpace(token))
	return gitHubStatus(st), err
}

func (b GitHubBinding) Disconnect(ctx context.Context) error {
	s, err := b.svc()
	if err != nil {
		return err
	}
	return s.Disconnect(ctx)
}

func (b GitHubBinding) Repos(ctx context.Context) ([]GitHubRepo, error) {
	s, err := b.svc()
	if err != nil {
		return nil, err
	}
	groups, err := s.Repos(ctx)
	if err != nil {
		return nil, err
	}
	return b.repoList(ctx, groups)
}

// Refresh 重新拉 GitHub 上的仓库列表。限频时已取得的部分照样落库，错误照样返回。
func (b GitHubBinding) Refresh(ctx context.Context) ([]GitHubRepo, error) {
	s, err := b.svc()
	if err != nil {
		return nil, err
	}
	groups, err := s.RefreshRepos(ctx)
	if err != nil {
		return nil, err
	}
	return b.repoList(ctx, groups)
}

// Upload 选一个项目压缩包，解到新目录登记成「上传的项目」。取消返回 nil。
func (b GitHubBinding) Upload(ctx context.Context) (*GitHubRepo, error) {
	s, err := b.svc()
	if err != nil {
		return nil, err
	}
	paths, err := chooseFiles("上传项目压缩包", false, []mygo.FileFilter{{Name: "ZIP", Extensions: []string{"zip"}}})
	if err != nil || len(paths) == 0 {
		return nil, err
	}
	repo, err := s.Upload(ctx, paths[0])
	if err != nil {
		return nil, err
	}
	out := b.repo(ctx, repo, "upload")
	return &out, nil
}

func (b GitHubBinding) Select(ctx context.Context, id int64, on, confirmed bool) (GitHubSelection, error) {
	s, err := b.svc()
	if err != nil {
		return GitHubSelection{}, err
	}
	sel, err := s.Select(ctx, id, on, confirmed)
	out := GitHubSelection{Selected: sel.Selected, Reasons: []string{}}
	if sel.Warning != nil {
		out.Warning, out.Reasons = sel.Warning.Message, sel.Warning.Reasons
	}
	return out, err
}

func (b GitHubBinding) Sync(ctx context.Context, id int64) (GitHubRepo, error) {
	s, err := b.svc()
	if err != nil {
		return GitHubRepo{}, err
	}
	repo, err := s.Sync(ctx, id)
	return b.repo(ctx, repo, "github"), err
}

// Estimate 提取前的报价（COST-10）：最多花多少、本月还剩多少；你确认后界面才调 Extract。
func (b GitHubBinding) Estimate(ctx context.Context, id int64) (GitHubEstimate, error) {
	s, err := b.svc()
	if err != nil {
		return GitHubEstimate{}, err
	}
	est, err := s.Estimate(ctx, id)
	if err != nil {
		return GitHubEstimate{}, err
	}
	files := 200
	if raw, err := b.c.DB.GetSetting(ctx, github.SettingMaxFiles); err == nil {
		_ = json.Unmarshal(raw, &files)
	}
	out := GitHubEstimate{RemainingMicroCNY: est.RemainingMicroCNY, Known: est.PriceKnown, Files: files, Message: est.Message}
	if est.MaximumMicroCNY != nil {
		out.MicroCNY = *est.MaximumMicroCNY
	}
	out.CanStart = out.Known && out.MicroCNY <= out.RemainingMicroCNY
	if out.Known && !out.CanStart && out.Message == "" {
		out.Message = "本月剩余额度不足"
	}
	return out, nil
}

func (b GitHubBinding) Extract(ctx context.Context, id int64) (int64, error) {
	s, err := b.svc()
	if err != nil {
		return 0, err
	}
	return s.Extract(ctx, id)
}

func (b GitHubBinding) Draft(ctx context.Context, id int64) (*GitHubDraft, error) {
	s, err := b.svc()
	if err != nil {
		return nil, err
	}
	d, err := s.Draft(ctx, id)
	if err != nil || d == nil {
		return nil, err
	}
	out := &GitHubDraft{
		RepoID: d.RepoID, Period: d.Contribution.Period, OwnShare: -1,
		Claims: []GitHubClaim{}, Checks: []GitHubCheck{},
		Files: d.Read.Files, Commits: d.Read.Commits, Secrets: d.Read.Secrets,
	}
	if d.Contribution.Ratio != nil {
		out.OwnShare = *d.Contribution.Ratio
	}
	for i, p := range d.Points {
		c := GitHubClaim{Index: i, Text: p.Text, Sources: []GitHubSourceLabel{}}
		for _, src := range p.Sources {
			c.Sources = append(c.Sources, GitHubSourceLabel{Label: src.Name})
		}
		out.Claims = append(out.Claims, c)
	}
	for _, m := range d.Matched {
		check := GitHubCheck{ClaimID: m.ClaimID, ClaimCode: m.Code, Text: clause(m.Text, ""), Backed: true}
		if len(m.Sources) > 0 {
			check.Source = m.Sources[0].Name
		}
		out.Checks = append(out.Checks, check)
	}
	for _, u := range d.Unbacked {
		number := ""
		if len(u.MissingNumbers) > 0 {
			number = clause(u.Text, u.MissingNumbers[0])
		}
		out.Checks = append(out.Checks, GitHubCheck{ClaimID: u.ClaimID, ClaimCode: u.Code, Text: clause(u.Text, ""), Number: number})
	}
	return out, nil
}

// Accept 写入勾选的要点（下标从 0 开始）。
func (b GitHubBinding) Accept(ctx context.Context, id int64, indexes []int) error {
	s, err := b.svc()
	if err != nil {
		return err
	}
	_, err = s.Accept(ctx, id, indexes)
	return err
}

func (b GitHubBinding) Skip(ctx context.Context, id int64) error {
	s, err := b.svc()
	if err != nil {
		return err
	}
	_, err = s.Skip(ctx, id)
	return err
}

// AcceptUnbacked 是「数字没找到出处」卡片的「已补充」：要点已有可作证的出处才完成。
func (b GitHubBinding) AcceptUnbacked(ctx context.Context, cardID, updatedAt int64) (proposals.Proposal, error) {
	s, err := b.svc()
	if err != nil {
		return proposals.Proposal{}, err
	}
	return s.AcceptUnbacked(ctx, cardID, updatedAt)
}

func (b GitHubBinding) repoList(ctx context.Context, groups github.RepoGroups) ([]GitHubRepo, error) {
	out := make([]GitHubRepo, 0, len(groups.GitHub)+len(groups.Uploads))
	for _, r := range groups.GitHub {
		out = append(out, b.repo(ctx, r, "github"))
	}
	for _, r := range groups.Uploads {
		out = append(out, b.repo(ctx, r, "upload"))
	}
	return out, nil
}

func (b GitHubBinding) repo(ctx context.Context, r github.Repo, kind string) GitHubRepo {
	out := GitHubRepo{
		ID: r.ID, Kind: kind, Name: r.Name, FullName: r.FullName, Language: r.Language, Stars: r.Stars,
		Year: r.Year, Size: r.UploadBytes, Org: r.Organization, Selected: r.Selected, HasDraft: r.HasDraft,
	}
	if r.CommitCount != nil {
		out.Commits = *r.CommitCount
	}
	if r.SyncedAt != nil {
		out.SyncedAt = *r.SyncedAt
	}
	if r.Warning != nil {
		out.Warning = r.Warning.Message
	}
	b.extractState(ctx, &out)
	return out
}

// extractState 补上这个仓库最近一次提取任务的状态：排队、在跑（带进度），或者失败的原因。
func (b GitHubBinding) extractState(ctx context.Context, r *GitHubRepo) {
	var id int64
	var state string
	var lastErr sql.NullString
	err := b.c.DB.ReadTx(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, `SELECT id, state, last_error FROM tasks
WHERE kind = 'github.extract' AND CAST(json_extract(params, '$.repo_id') AS INTEGER) = ?
ORDER BY id DESC LIMIT 1`, r.ID).Scan(&id, &state, &lastErr)
	})
	if err != nil {
		return
	}
	switch state {
	case "queued", "running":
		r.Task = state
		if st, err := b.c.Queue.Status(ctx); err == nil {
			for _, t := range st.Running {
				if t.ID == id {
					r.Progress = t.Progress
				}
			}
		}
	case "done", "canceled":
		if !r.HasDraft && lastErr.Valid && lastErr.String != "" {
			r.Error = lastErr.String
		}
	}
}

// clause 取要点里含某个数字的那一句（按逗号、分号、句号分）；number 为空时取整条，太长取第一句。
func clause(text, number string) string {
	parts := strings.FieldsFunc(text, func(r rune) bool { return strings.ContainsRune("，,；;。", r) })
	if number != "" {
		for _, p := range parts {
			if strings.Contains(p, number) {
				return strings.TrimSpace(p)
			}
		}
		return number
	}
	if utf8.RuneCountInString(text) > 28 && len(parts) > 0 {
		return strings.TrimSpace(parts[0])
	}
	return text
}
