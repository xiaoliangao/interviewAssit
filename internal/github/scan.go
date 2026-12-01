package github

import (
	"context"
	"database/sql"
	"errors"
	"io"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"

	"cv/internal/codescan"
	"cv/internal/store/sqlitegen"
)

const warningMessage = "可能含公司代码，发给模型可能违反保密协议"

type Warning struct {
	Message string   `json:"message"`
	Reasons []string `json:"reasons"`
}

type Selection struct {
	Selected  bool     `json:"selected"`
	Confirmed bool     `json:"confirmed"`
	Warning   *Warning `json:"warning,omitempty"`
}

type protectedText struct {
	label, text string
}

func companyReasons(org bool, companies []string, inputs ...protectedText) []string {
	reasons := []string{}
	if org {
		reasons = append(reasons, "仓库属于组织账号")
	}
	for _, input := range inputs {
		for _, company := range companies {
			if containsCompany(input.text, company) {
				reasons = append(reasons, input.label+"提及「"+company+"」")
			}
		}
	}
	return reasons
}

func containsCompany(text, company string) bool {
	company = strings.ToLower(strings.TrimSpace(company))
	return company != "" && strings.Contains(strings.ToLower(text), company)
}

func (s *Service) companies(ctx context.Context) ([]string, error) {
	var result []string
	err := s.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error {
		experiences, err := sqlitegen.New(tx).ProfileExperiences(ctx)
		if err != nil {
			return err
		}
		for _, x := range experiences {
			org := strings.TrimSpace(x.Org.String)
			if x.Kind == "work" && org != "" && !slices.Contains(result, org) {
				result = append(result, org)
			}
		}
		return nil
	})
	return result, err
}

func (s *Service) Select(ctx context.Context, id int64, on, confirmed bool) (Selection, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	r, err := s.repo(ctx, id)
	if err != nil {
		return Selection{}, err
	}
	if !on {
		r.row.Selected = 0
		return Selection{Confirmed: r.meta.Confirmed, Warning: r.meta.Warning}, s.saveRepo(ctx, r)
	}
	if r.meta.Confirmed || confirmed {
		r.row.Selected, r.meta.Confirmed, r.meta.Warning = 1, true, nil
		return Selection{Selected: true, Confirmed: true}, s.saveRepo(ctx, r)
	}
	if r.meta.Warning != nil {
		return Selection{Warning: r.meta.Warning}, nil
	}
	companies, err := s.companies(ctx)
	if err != nil {
		return Selection{}, err
	}
	reasons, err := s.selectionReasons(ctx, r, companies)
	if err != nil {
		return Selection{}, err
	}
	if len(reasons) > 0 {
		r.meta.Warning = &Warning{Message: warningMessage, Reasons: reasons}
		r.row.Selected = 0
		return Selection{Warning: r.meta.Warning}, s.saveRepo(ctx, r)
	}
	r.row.Selected = 1
	return Selection{Selected: true}, s.saveRepo(ctx, r)
}

func (s *Service) selectionReasons(ctx context.Context, r repoRecord, companies []string) ([]string, error) {
	if g := r.meta.Remote; g != nil {
		basic := companyReasons(g.Organization, companies,
			protectedText{"仓库描述", g.Description}, protectedText{"仓库主页", g.Homepage},
			protectedText{"远程地址", g.RemoteURL + "\n" + g.URL})
		// 已命中的仓库可以先显示提醒，哪怕令牌没有读取 README 的权限。
		if len(basic) > 0 || len(companies) == 0 {
			return basic, nil
		}
		var readme string
		if r.meta.Version != "" {
			data, err := s.loadSnapshot(r)
			if err != nil {
				return nil, err
			}
			readme = data.Readme
		} else {
			client, _, err := s.authenticated()
			if err != nil {
				return nil, err
			}
			_, readme, _, err = s.fetchReadme(ctx, client, g, g.Branch)
			if err != nil {
				return nil, err
			}
		}
		return companyReasons(false, companies, protectedText{"README ", readme}), nil
	}
	if r.meta.Upload == nil {
		return nil, errors.New("项目尚未登记")
	}
	root, err := os.OpenRoot(s.projectDir(r))
	if err != nil {
		return nil, err
	}
	defer root.Close()
	_, readme, err := localReadme(root)
	if err != nil {
		return nil, err
	}
	remotes, err := readRemoteURLs(root)
	if err != nil {
		return nil, err
	}
	return companyReasons(false, companies,
		protectedText{"README ", readme}, protectedText{"远程地址", strings.Join(remotes, "\n")}), nil
}

var remoteSection = regexp.MustCompile(`(?i)^\[\s*remote\s+"[^"]+"\s*\]$`)

func readRemoteURLs(root *os.Root) ([]string, error) {
	body, err := readConfig(root)
	if errors.Is(err, fs.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var urls []string
	isRemote := false
	for line := range strings.SplitSeq(body, "\n") {
		line = strings.TrimSpace(line)
		if strings.HasPrefix(line, "[") {
			isRemote = remoteSection.MatchString(line)
			continue
		}
		if key, value, ok := strings.Cut(line, "="); isRemote && ok &&
			(strings.EqualFold(strings.TrimSpace(key), "url") || strings.EqualFold(strings.TrimSpace(key), "pushurl")) {
			urls = append(urls, strings.TrimSpace(value))
		}
	}
	return urls, nil
}

func readConfig(root *os.Root) (string, error) {
	f, err := root.Open(filepath.FromSlash(".git/config"))
	if err != nil {
		return "", err
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil || !info.Mode().IsRegular() {
		return "", errors.New("无法读取项目的 Git 远程地址")
	}
	if info.Size() > codescan.MaxFileBytes {
		return "", errors.New("项目的 Git 配置过大")
	}
	data, err := io.ReadAll(io.LimitReader(f, codescan.MaxFileBytes))
	return string(data), err
}

func localReadme(root *os.Root) (string, string, error) {
	entries, err := fs.ReadDir(root.FS(), ".")
	if err != nil {
		return "", "", err
	}
	for _, entry := range entries {
		base := strings.ToLower(entry.Name())
		if entry.Type().IsRegular() && (base == "readme" || strings.HasPrefix(base, "readme.")) {
			body, reason, err := readCode(root, entry.Name(), true)
			if err != nil {
				return "", "", err
			}
			if reason == "" {
				return entry.Name(), body, nil
			}
		}
	}
	return "", "", nil
}

var languages = map[string]string{
	".go": "Go", ".rs": "Rust", ".py": "Python", ".js": "JavaScript", ".ts": "TypeScript",
	".tsx": "TypeScript", ".jsx": "JavaScript", ".swift": "Swift", ".kt": "Kotlin", ".java": "Java",
	".c": "C", ".h": "C", ".hpp": "C++", ".cpp": "C++", ".cc": "C++", ".cs": "C#", ".rb": "Ruby",
	".vue": "Vue", ".php": "PHP", ".zig": "Zig", ".lua": "Lua", ".sh": "Shell", ".m": "Objective-C",
	".scala": "Scala", ".ex": "Elixir", ".dart": "Dart", ".html": "HTML", ".css": "CSS",
}

func primaryLanguage(dir string) string {
	totals := make(map[string]int64)
	_ = fs.WalkDir(os.DirFS(dir), ".", func(rel string, e fs.DirEntry, err error) error {
		if err != nil || e.IsDir() || !e.Type().IsRegular() {
			return err
		}
		lang := languages[strings.ToLower(path.Ext(rel))]
		if lang == "" {
			return nil
		}
		info, err := e.Info()
		if err != nil {
			return err
		}
		if codescan.Skip(rel, info.Size(), nil) == "" {
			totals[lang] += info.Size()
		}
		return nil
	})
	var language string
	for lang, total := range totals {
		if total > totals[language] || total == totals[language] && lang < language {
			language = lang
		}
	}
	return language
}

func readCode(root *os.Root, rel string, full bool) (string, codescan.SkipReason, error) {
	local, err := filepath.Localize(rel)
	if err != nil || rel == "." {
		return "", codescan.SkipVCS, nil
	}
	info, err := root.Lstat(local)
	if err != nil {
		return "", "", err
	}
	if !info.Mode().IsRegular() {
		return "", codescan.SkipVCS, nil
	}
	if reason := codescan.Skip(rel, info.Size(), nil); reason != "" {
		return "", reason, nil
	}
	f, err := root.Open(local)
	if err != nil {
		return "", "", err
	}
	defer f.Close()
	limit := int64(8192)
	if full {
		limit = codescan.MaxFileBytes + 1
	}
	chunk, err := io.ReadAll(io.LimitReader(f, limit))
	if err != nil {
		return "", "", err
	}
	if full {
		infoSize := int64(len(chunk))
		if infoSize > info.Size() {
			return "", codescan.SkipLarge, nil
		}
	}
	if reason := codescan.Skip(rel, info.Size(), chunk[:min(8192, len(chunk))]); reason != "" {
		return "", reason, nil
	}
	return strings.ToValidUTF8(string(chunk), "�"), "", nil
}

// 扫描常见的行注释和块注释。先跳过引号内的 URL 等文本。
func commentText(text string) string {
	var comments strings.Builder
	var quote byte
	for i := 0; i < len(text); {
		if quote != 0 {
			switch text[i] {
			case '\\':
				i += 2
				continue
			case quote:
				quote = 0
			case '\n':
				if quote != '`' {
					quote = 0
				}
			}
			i++
			continue
		}
		rest := text[i:]
		for _, marker := range []struct{ open, close string }{{"/*", "*/"}, {"<!--", "-->"}, {"//", "\n"}, {"#", "\n"}, {"--", "\n"}, {";", "\n"}} {
			if strings.HasPrefix(rest, marker.open) &&
				(marker.open != "#" && marker.open != "--" && marker.open != ";" ||
					i == 0 || text[i-1] == ' ' || text[i-1] == '\t' || text[i-1] == '\n') {
				body := rest[len(marker.open):]
				end := strings.Index(body, marker.close)
				if end < 0 {
					end = len(body)
				}
				comments.WriteString(body[:end])
				comments.WriteByte('\n')
				i += min(len(rest), len(marker.open)+end+len(marker.close))
				rest = ""
				break
			}
		}
		if rest == "" {
			continue
		}
		switch rest[0] {
		case '"', '\'', '`':
			quote = rest[0]
		}
		i++
	}
	return comments.String()
}

func clip(text string, maxBytes int) string {
	if len(text) <= maxBytes {
		return text
	}
	for maxBytes > 0 && !utf8.RuneStart(text[maxBytes]) {
		maxBytes--
	}
	return text[:maxBytes]
}

func safePath(rel string) bool {
	return rel != "." && fs.ValidPath(rel) && !strings.ContainsAny(rel, "\\:") &&
		strings.IndexFunc(rel, unicode.IsControl) == -1
}
