package github

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"cv/internal/codescan"
	"cv/internal/llm/redact"
	"cv/internal/profile"
	"cv/internal/store/sqlitegen"
	"cv/internal/tasks"
)

var ErrNeedsConfirmation = errors.New("需要确认：" + warningMessage)

type extractParams struct {
	RepoID  int64  `json:"repo_id"`
	Version string `json:"version"`
}

func (r repoRecord) canExtract() error {
	if r.meta.Warning != nil && !r.meta.Confirmed {
		return ErrNeedsConfirmation
	}
	if r.row.Selected == 0 {
		return errors.New("请先勾选项目")
	}
	if r.meta.Version == "" {
		return errors.New("请先同步仓库")
	}
	return nil
}

func (s *Service) Extract(ctx context.Context, id int64) (int64, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.deps.Queue == nil || s.deps.Caller == nil || s.deps.Proposals == nil || s.deps.Profile == nil {
		return 0, errors.New("项目要点提取尚未接入")
	}
	r, err := s.repo(ctx, id)
	if err != nil {
		return 0, err
	}
	if err := r.canExtract(); err != nil {
		return 0, err
	}
	var active int64
	err = s.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error {
		var err error
		active, err = sqlitegen.New(tx).GitHubRunningExtraction(ctx, sqlitegen.GitHubRunningExtractionParams{RepoID: id, Version: r.meta.Version})
		return err
	})
	if err == nil {
		return active, nil
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return 0, err
	}
	raw, err := json.Marshal(extractParams{RepoID: id, Version: r.meta.Version})
	if err != nil {
		return 0, err
	}
	task, err := s.deps.Queue.Enqueue(ctx, tasks.Spec{Kind: TaskExtract, Params: raw})
	return task.ID, err
}

func (s *Service) runExtract(ctx context.Context, task tasks.Task) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	var in extractParams
	if json.Unmarshal([]byte(task.Params), &in) != nil || in.RepoID <= 0 || in.Version == "" {
		return errors.New("项目提取任务参数无效")
	}
	r, err := s.repo(ctx, in.RepoID)
	if err != nil {
		return err
	}
	if r.meta.LastTask >= task.ID {
		if r.meta.Draft != nil && r.meta.Draft.TaskID == task.ID {
			return s.ensureCards(ctx, r, task.ID, r.meta.Draft.Unbacked)
		}
		return nil
	}
	if r.meta.Version != in.Version {
		return errors.New("项目已重新同步，请查看估价并重新提取")
	}
	if err := r.canExtract(); err != nil {
		return err
	}
	d, err := s.extract(ctx, task, r)
	if err != nil {
		return err
	}
	tasks.SetProgress(ctx, "正在保存要点草稿和出处")
	if err := s.persistDraft(ctx, r, d); err != nil {
		return err
	}
	return s.ensureCards(ctx, r, task.ID, d.Unbacked)
}

type fileCandidate struct {
	id, path string
}

func openProject(s *Service, r repoRecord) (*os.Root, snapshot, error) {
	var data snapshot
	dir := s.projectDir(r)
	if r.meta.Remote != nil {
		var err error
		data, err = s.loadSnapshot(r)
		if err != nil {
			return nil, data, err
		}
		dir = filepath.Join(dir, "project", data.Root)
	}
	root, err := os.OpenRoot(dir)
	if err != nil {
		return nil, data, errors.New("无法读取项目副本")
	}
	if r.meta.Upload != nil {
		data.ReadmePath, data.Readme, err = localReadme(root)
		if err != nil {
			root.Close()
			return nil, data, err
		}
	}
	return root, data, nil
}

func inventory(ctx context.Context, root *os.Root, data snapshot, companies []string, stats *ReadStats) ([]fileCandidate, []string, error) {
	var candidates []fileCandidate
	var reasons []string
	tree := make(map[string]bool, len(data.Tree))
	for _, rel := range data.Tree {
		tree[rel] = true
	}
	err := fs.WalkDir(root.FS(), ".", func(rel string, e fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if err := ctx.Err(); err != nil {
			return err
		}
		if e.IsDir() {
			return nil
		}
		if !safePath(rel) || !e.Type().IsRegular() {
			stats.Skipped[string(codescan.SkipVCS)]++
			return nil
		}
		if data.Revision != "" && !data.TreeTruncated && !tree[rel] {
			return nil
		}
		body, reason, err := readCode(root, rel, len(companies) != 0)
		if err != nil {
			return err
		}
		if reason != "" {
			stats.Skipped[string(reason)]++
			return nil
		}
		if rel == data.ReadmePath {
			return nil
		}
		if len(companies) != 0 {
			find := companyReasons(false, companies, protectedText{"代码注释", commentText(body)})
			if len(find) > 0 {
				reasons = append(reasons, find...)
				return fs.SkipAll
			}
		}
		candidates = append(candidates, fileCandidate{id: fileID(len(candidates)), path: rel})
		return nil
	})
	return candidates, reasons, err
}

func (s *Service) extract(ctx context.Context, task tasks.Task, r repoRecord) (*Draft, error) {
	tasks.SetProgress(ctx, "正在检查本机仓库和公司代码")
	root, data, err := openProject(s, r)
	if err != nil {
		return nil, err
	}
	defer root.Close()
	var companies []string
	if !r.meta.Confirmed {
		companies, err = s.companies(ctx)
		if err != nil {
			return nil, err
		}
		reasons, err := s.selectionReasons(ctx, r, companies)
		if err != nil {
			return nil, err
		}
		if len(reasons) > 0 {
			return nil, s.requireConfirmation(ctx, r, reasons)
		}
	}
	d := &Draft{
		RepoID: r.row.ID, TaskID: task.ID, Points: []Point{}, Matched: []CitationCheck{}, Unbacked: []CitationCheck{},
		Read: ReadStats{Skipped: make(map[string]int)},
	}
	files, reasons, err := inventory(ctx, root, data, companies, &d.Read)
	if err != nil {
		return nil, err
	}
	if len(reasons) > 0 {
		return nil, s.requireConfirmation(ctx, r, reasons)
	}

	var token string
	var who account
	if s.deps.Secrets != nil {
		token, who, err = s.connection()
		if err != nil {
			return nil, err
		}
	}
	if r.meta.Remote != nil && token == "" {
		return nil, errors.New("请先连接 GitHub")
	}
	d.Contribution, err = s.contributions(ctx, who, data)
	if err != nil {
		return nil, err
	}
	experiences, err := s.deps.Profile.Experiences(ctx)
	if err != nil {
		return nil, err
	}
	maxFiles := 200
	if err := s.setting(ctx, SettingMaxFiles, &maxFiles); err != nil {
		return nil, err
	}
	if maxFiles <= 0 || maxFiles > 20000 {
		return nil, errors.New("GitHub 文件上限须为 1 至 20000 的整数")
	}
	scope := redact.Scope{Kind: redact.ScopeTask, ID: task.ID}
	session, err := s.deps.Caller.Session(ctx, scope)
	if err != nil {
		return nil, errors.New("无法打开项目脱敏会话")
	}
	m := newMasker(session, token, who.Login, data)
	evidence := evidenceSet{repo: r, revision: data.Revision, commits: make(map[string]evidenceText), files: make(map[string]evidenceText)}
	common, err := buildRepositoryInput(ctx, m, data, &evidence)
	if err != nil {
		return nil, err
	}
	d.Read.Commits = len(common.Commits)
	tasks.SetProgress(ctx, "正在让模型挑选文件")
	pick := modelInput{Repository: common, MaxFiles: maxFiles}
	b, err := remainingBytes(pick, pickBytes)
	if err != nil {
		return nil, err
	}
	experiencesByID := make(map[int64]profile.Experience)
	for _, x := range experiences {
		title, err := m.mask(ctx, "", x.Title, false)
		if err != nil {
			return nil, err
		}
		item := experienceInput{ID: x.ID, Title: clip(title, 512)}
		if !b.fit(item) {
			break
		}
		pick.Experiences = append(pick.Experiences, item)
		experiencesByID[x.ID] = x
	}
	allowed := make(map[string]fileCandidate)
	maskedPaths := make(map[string]string)
	for _, file := range files {
		path, err := m.mask(ctx, file.path, file.path, true)
		if err != nil {
			return nil, err
		}
		item := fileInput{ID: file.id, Path: path}
		if !b.fit(item) {
			d.Read.Skipped["tree_budget"]++
			continue
		}
		pick.Repository.Files = append(pick.Repository.Files, item)
		allowed[file.id], maskedPaths[file.id] = file, path
	}
	var plan pickOutputModel
	if err := s.call(ctx, task, scope, pickPrompt, pickSchema, "github-pick-v1", pickBytes, pickOutput, pick, &plan); err != nil {
		return nil, err
	}

	tasks.SetProgress(ctx, "正在读取所选文件并替换密钥")
	extract := modelInput{Repository: common}
	b, err = remainingBytes(extract, extractBytes)
	if err != nil {
		return nil, err
	}
	claims := []profile.Claim{}
	if experience, ok := experiencesByID[plan.ExperienceID]; ok {
		d.ExperienceID = experience.ID
		// 现有要点优先保留一部分发送空间，余量留给仓库文件。
		var claimBudget payloadBudget = 12 << 10
		for _, claim := range experience.Claims {
			if len(claims) == 500 {
				break
			}
			body, err := m.mask(ctx, "", claim.Text, false)
			if err != nil {
				return nil, err
			}
			item := claimInput{Code: claim.Code, Text: body}
			if claimBudget.fit(item) && b.fit(item) {
				extract.Claims = append(extract.Claims, item)
				claims = append(claims, claim)
			}
		}
	}
	selected := make(map[string]bool)
	for _, fileID := range plan.Files {
		file, ok := allowed[fileID]
		if !ok || selected[fileID] {
			continue
		}
		if len(selected) >= maxFiles {
			break
		}
		selected[fileID] = true
		body, reason, err := readCode(root, file.path, true)
		if err != nil {
			return nil, err
		}
		if reason != "" {
			d.Read.Skipped[string(reason)]++
			continue
		}
		d.Read.Files++
		body, err = m.mask(ctx, file.path, body, true)
		if err != nil {
			return nil, err
		}
		item := fileInput{ID: fileID, Path: maskedPaths[fileID], Text: body}
		if !b.fit(item) {
			d.Read.Skipped["payload_budget"]++
			continue
		}
		extract.Repository.Files = append(extract.Repository.Files, item)
		evidence.files[fileID] = evidenceText{text: body, path: file.path}
	}
	d.Read.Secrets = m.hits

	tasks.SetProgress(ctx, "正在提取并核对要点出处")
	var out extractedOutput
	if err := s.call(ctx, task, scope, extractPrompt, extractSchema, "github-extract-v1", extractBytes, extractOutput, extract, &out); err != nil {
		return nil, err
	}
	seen := make(map[string]bool)
	for _, item := range out.Claims {
		if point, ok := evidence.point(item.Text, item.Sources); ok && !seen[point.Text] {
			seen[point.Text] = true
			d.Points = append(d.Points, point)
		}
	}
	matches := make(map[string][]citation)
	for _, match := range out.Matches {
		if _, present := matches[match.Code]; !present {
			matches[match.Code] = match.Sources
		}
	}
	for _, claim := range claims {
		sources, missing := evidence.checked(claim.Text, matches[claim.Code])
		check := CitationCheck{ClaimID: claim.ID, Code: claim.Code, Text: claim.Text}
		if len(sources) != 0 && len(missing) == 0 {
			check.Sources = sources
			d.Matched = append(d.Matched, check)
		} else if len(missing) > 0 {
			check.MissingNumbers = missing
			d.Unbacked = append(d.Unbacked, check)
		}
	}
	return d, nil
}

func (s *Service) requireConfirmation(ctx context.Context, r repoRecord, reasons []string) error {
	r.row.Selected = 0
	r.meta.Warning = &Warning{Message: warningMessage, Reasons: slices.Compact(reasons)}
	return errors.Join(ErrNeedsConfirmation, s.saveRepo(ctx, r))
}

func remainingBytes(input modelInput, limit int) (payloadBudget, error) {
	raw, err := json.Marshal(input)
	return payloadBudget(limit - len(raw) - 256), err
}

func buildRepositoryInput(ctx context.Context, m *masker, data snapshot, e *evidenceSet) (repositoryInput, error) {
	var common repositoryInput
	b := payloadBudget(10 << 10)
	if data.Readme != "" && safePath(data.ReadmePath) &&
		codescan.Skip(data.ReadmePath, int64(len(data.Readme)), []byte(data.Readme[:min(8192, len(data.Readme))])) == "" {
		body, err := m.mask(ctx, data.ReadmePath, data.Readme, false)
		if err != nil {
			return common, err
		}
		body = clip(body, 6144)
		order, sections := markdownSections(body, data.ReadmePath)
		if b.fit(body) {
			common.Readme = body
			e.sections = make(map[string]evidenceText)
			for _, title := range order {
				if len(title) > 500 || !b.fit(title) {
					continue
				}
				common.Sections = append(common.Sections, title)
				item := sections[title]
				e.sections[title] = item
				if restored, err := m.session.Restore(title); err == nil && restored != title {
					e.sections[restored] = item
				}
			}
		}
	}
	count := make(map[string]int)
	for _, c := range data.Commits {
		count[shortHash(c.Hash)]++
	}
	b = 9 << 10
	for _, c := range data.Commits[:min(len(data.Commits), maxRecentCommits)] {
		text, err := m.mask(ctx, "", c.Message, false)
		if err != nil {
			return common, err
		}
		hash := shortHash(c.Hash)
		if count[hash] > 1 {
			hash = c.Hash
		}
		text = clip(text, 1200)
		item := commitInput{Hash: hash, Message: text}
		if !b.fit(item) {
			continue
		}
		common.Commits = append(common.Commits, item)
		e.commits[strings.ToLower(hash)] = evidenceText{text: text, hash: c.Hash}
		e.commits[strings.ToLower(c.Hash)] = evidenceText{text: text, hash: c.Hash}
	}
	return common, nil
}
