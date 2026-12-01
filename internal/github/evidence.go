package github

import (
	"fmt"
	"net/url"
	"path"
	"regexp"
	"strconv"
	"strings"
	"unicode/utf8"
)

type Source struct {
	Kind                string `json:"kind"`
	Ref                 string `json:"ref"`
	Name                string `json:"name"`
	Excerpt             string `json:"excerpt"`
	Path                string `json:"path,omitempty"`
	Section             string `json:"section,omitempty"`
	Commit              string `json:"commit,omitempty"`
	LineStart           int    `json:"line_start,omitempty"`
	LineEnd             int    `json:"line_end,omitempty"`
	AbilityCodeVerified bool   `json:"ability_code_verified,omitempty"`
}

type Point struct {
	Text    string   `json:"text"`
	Sources []Source `json:"sources"`
}

type CitationCheck struct {
	ClaimID        int64    `json:"claim_id"`
	Code           string   `json:"code"`
	Text           string   `json:"text"`
	MissingNumbers []string `json:"missing_numbers,omitempty"`
	Sources        []Source `json:"sources,omitempty"`
}

type ReadStats struct {
	Files   int            `json:"files"`
	Commits int            `json:"commits"`
	Secrets int            `json:"secrets"`
	Skipped map[string]int `json:"skipped"`
}

type Draft struct {
	RepoID       int64           `json:"repo_id"`
	TaskID       int64           `json:"task_id"`
	ExperienceID int64           `json:"experience_id"`
	Points       []Point         `json:"points"`
	Matched      []CitationCheck `json:"matched"`
	Unbacked     []CitationCheck `json:"unbacked"`
	Read         ReadStats       `json:"read"`
	Contribution Contribution    `json:"contribution"`
}

type citation struct {
	Kind      string `json:"kind"`
	Target    string `json:"target"`
	LineStart int    `json:"line_start"`
	LineEnd   int    `json:"line_end"`
}

type evidenceText struct {
	text  string
	path  string
	title string
	hash  string
}

type evidenceSet struct {
	repo     repoRecord
	revision string
	sections map[string]evidenceText
	commits  map[string]evidenceText
	files    map[string]evidenceText
}

var hashText = regexp.MustCompile(`^[0-9a-fA-F]{7,64}$`)

func validHash(hash string) bool { return hashText.MatchString(hash) }

func (e evidenceSet) checked(text string, citations []citation) ([]Source, []string) {
	var result []Source
	var originals []string
	seen := make(map[string]bool)
	if len(citations) == 0 || len(citations) > 8 {
		return nil, missingNumbers(text, nil)
	}
	for _, citation := range citations {
		source, original, ok := e.resolve(citation)
		if !ok {
			return nil, missingNumbers(text, nil)
		}
		if !seen[source.Ref] {
			seen[source.Ref] = true
			originals = append(originals, original)
			result = append(result, source)
		}
	}
	return result, missingNumbers(text, originals)
}

func (e evidenceSet) resolve(c citation) (Source, string, bool) {
	c.Target = strings.TrimSpace(c.Target)
	if c.Target == "" || c.LineStart < 0 || c.LineEnd < 0 ||
		c.Kind != "file" && (c.LineStart != 0 || c.LineEnd != 0) {
		return Source{}, "", false
	}
	source := Source{Kind: c.Kind}
	var item evidenceText
	var ok bool
	switch c.Kind {
	case "readme":
		item, ok = e.sections[c.Target]
		source.Path, source.Section = item.path, item.title
		source.Name = "README · " + item.title
		source.Ref = e.ref(item.path, markdownAnchor(item.title), false)
	case "commit":
		item, ok = e.commits[strings.ToLower(c.Target)]
		source.Commit = item.hash
		if ok {
			source.Name = "提交 " + shortHash(item.hash)
			source.Ref = e.ref(item.hash, "", true)
		}
	case "file":
		item, ok = e.files[c.Target]
		source.Path, source.Name = item.path, item.path
		fragment := ""
		if c.LineStart > 0 {
			end := max(c.LineStart, c.LineEnd)
			if c.LineEnd != 0 && c.LineEnd < c.LineStart {
				return Source{}, "", false
			}
			lines := strings.Split(strings.TrimSuffix(item.text, "\n"), "\n")
			if end > len(lines) {
				return Source{}, "", false
			}
			item.text = strings.Join(lines[c.LineStart-1:end], "\n")
			source.LineStart, source.LineEnd = c.LineStart, end
			fragment = "L" + strconv.Itoa(c.LineStart)
			source.Name += ":" + strconv.Itoa(c.LineStart)
			if end > c.LineStart {
				fragment += "-L" + strconv.Itoa(end)
				source.Name += "–" + strconv.Itoa(end)
			}
		} else if c.LineEnd != 0 {
			return Source{}, "", false
		}
		source.Ref = e.ref(item.path, fragment, false)
	default:
		return Source{}, "", false
	}
	if !ok || strings.TrimSpace(item.text) == "" {
		return Source{}, "", false
	}
	source.Excerpt = clip(strings.TrimSpace(item.text), 1200)
	source.AbilityCodeVerified = source.Kind == "file" && source.LineStart > 0 &&
		source.LineEnd >= source.LineStart && source.Excerpt != "" && sourceCodePath(source.Path)
	return source, item.text, true
}

func sourceCodePath(name string) bool {
	switch strings.ToLower(path.Ext(name)) {
	case ".go", ".rs", ".py", ".js", ".mjs", ".cjs", ".jsx", ".ts", ".tsx", ".java", ".kt", ".kts",
		".c", ".h", ".cc", ".cpp", ".hpp", ".cs", ".swift", ".rb", ".php", ".scala", ".sh", ".ps1",
		".sql", ".lua", ".zig", ".dart", ".ex", ".exs", ".vue", ".svelte", ".r", ".jl":
		return true
	}
	return false
}

func (e evidenceSet) ref(path, fragment string, isCommit bool) string {
	if e.repo.meta.Upload != nil {
		return (&url.URL{Scheme: "upload", Opaque: e.repo.meta.Upload.Key + "/" + (&url.URL{Path: path}).EscapedPath(), Fragment: fragment}).String()
	}
	if e.repo.meta.Remote == nil {
		return path + "#" + fragment
	}
	prefix := "/" + e.repo.row.FullName + "/"
	if isCommit {
		prefix += "commit/"
	} else {
		prefix += "blob/" + e.revision + "/"
	}
	return (&url.URL{Scheme: "https", Host: "github.com", Path: prefix + path, Fragment: fragment}).String()
}

func shortHash(hash string) string { return hash[:min(7, len(hash))] }

var hashHeading = regexp.MustCompile(`^[ ]{0,3}#{1,6}[ \t]+(.+?)\s*#*\s*$`)
var underlineHeading = regexp.MustCompile(`^[ ]{0,3}(?:=+|-+)[ \t]*$`)
var markdownFence = regexp.MustCompile("^ {0,3}(`{3,}|~{3,})")
var anchorStrip = regexp.MustCompile(`[^\pL\pN _-]`)

func markdownAnchor(title string) string {
	return strings.ReplaceAll(anchorStrip.ReplaceAllString(strings.ToLower(title), ""), " ", "-")
}

func markdownSections(text, path string) ([]string, map[string]evidenceText) {
	lines := strings.Split(text, "\n")
	var order []string
	sections := make(map[string]evidenceText)
	title := ""
	start := 0
	fence := ""
	closeSection := func(end int) {
		if title != "" {
			order = append(order, title)
			sections[title] = evidenceText{text: strings.Join(lines[start:end], "\n"), title: title, path: path}
		}
	}
	for i, line := range lines {
		if marker := markdownFence.FindStringSubmatch(line); len(marker) > 0 {
			switch {
			case fence == "":
				fence = marker[1]
			case strings.HasPrefix(marker[1], fence):
				fence = ""
			}
			continue
		}
		if fence != "" {
			continue
		}
		if heading := hashHeading.FindStringSubmatch(line); len(heading) > 0 {
			closeSection(i)
			title, start = strings.TrimSpace(heading[1]), i
		} else if i > 0 && underlineHeading.MatchString(line) &&
			strings.TrimSpace(lines[i-1]) != "" && !hashHeading.MatchString(lines[i-1]) {
			closeSection(i - 1)
			title, start = strings.TrimSpace(lines[i-1]), i-1
		}
	}
	closeSection(len(lines))
	return order, sections
}

var placeholderNumber = regexp.MustCompile(`⟦[^⟧]*⟧|\[密钥:[^\]]*\]`)
var digits = regexp.MustCompile(`[0-9]+(?:,[0-9]{3})*(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?|[零〇一二两三四五六七八九十百千万亿]+(?:点[零〇一二两三四五六七八九]+)?`)
var suffix = regexp.MustCompile(`(?i)^[ \t]*(?:ms|μs|µs|ns|us|fps|qps|rps|tps|[kmgt]i?b(?:/s)?|s|min|h|%|‰|毫秒|秒|分钟|小时|日活|月活|倍|万|亿|千|条|次|人|个|台|天|年|月|家|元|项|份|位|[kmb])`)

type quantity struct{ value, unit, display string }

func numbers(text string) []quantity {
	text = placeholderNumber.ReplaceAllString(text, " ")
	text = strings.Map(func(r rune) rune {
		if '！' <= r && r <= '～' {
			return r - '！' + '!'
		}
		return r
	}, text)
	var result []quantity
	for _, pos := range digits.FindAllStringIndex(text, -1) {
		value := text[pos[0]:pos[1]]
		unit := suffix.FindString(text[pos[1]:])
		if unit != "" {
			last, _ := utf8.DecodeLastRuneInString(unit)
			next, _ := utf8.DecodeRuneInString(text[pos[1]+len(unit):])
			if asciiLetter(last) && (asciiLetter(next) || next >= '0' && next <= '9') {
				unit = ""
			}
		}
		first, _ := utf8.DecodeRuneInString(value)
		if first > 127 && unit == "" && utf8.RuneCountInString(value) == 1 &&
			!strings.ContainsRune("十百千万亿", first) {
			continue
		}
		q := quantity{value: strings.ToLower(strings.ReplaceAll(value, ",", "")), unit: strings.ToLower(strings.TrimSpace(unit)), display: strings.TrimSpace(value + unit)}
		result = append(result, q)
	}
	return result
}

func asciiLetter(r rune) bool { return r >= 'A' && r <= 'Z' || r >= 'a' && r <= 'z' }

func missingNumbers(claim string, originals []string) []string {
	supplied := make(map[[2]string]bool)
	for _, text := range originals {
		for _, q := range numbers(text) {
			supplied[[2]string{q.value, ""}] = true
			supplied[[2]string{q.value, q.unit}] = true
		}
	}
	var missing []string
	for _, q := range numbers(claim) {
		key := [2]string{q.value, q.unit}
		if supplied[key] {
			continue
		}
		supplied[key] = true
		missing = append(missing, q.display)
	}
	return missing
}

func (e evidenceSet) point(text string, cites []citation) (Point, bool) {
	text = strings.TrimSpace(text)
	sources, missing := e.checked(text, cites)
	return Point{Text: text, Sources: sources}, text != "" && utf8.RuneCountInString(text) <= 600 && len(sources) != 0 && len(missing) == 0
}

func unbackedKey(repo string, claimID int64) string {
	return fmt.Sprintf("%s:%s:%d", CardUnbacked, repo, claimID)
}
