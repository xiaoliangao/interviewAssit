package interview

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"

	"cv/internal/applications"
	"cv/internal/apply"
	"cv/internal/jobs"
	"cv/internal/profile"
	"cv/internal/resume"
	"cv/internal/store/sqlitegen"
	"cv/internal/tailor"
)

const (
	SourceApplication = "application"
	SourcePlatform    = "platform"
	SourceMaster      = "master"
)

type ResumeSource struct {
	Kind          string `json:"kind"`
	Notice        string `json:"notice"`
	ApplicationID int64  `json:"application_id,omitempty"`
	SnapshotID    int64  `json:"snapshot_id,omitempty"`
	Version       int64  `json:"version,omitempty"`
	CreatedAt     int64  `json:"created_at,omitempty"`
	TargetID      int64  `json:"target_id,omitempty"`
}

type resumeLine struct {
	Code           string `json:"claim_code"`
	ExperienceID   int64  `json:"experience_id"`
	Experience     string `json:"experience"`
	Text           string `json:"text"`
	Period         string `json:"period,omitempty"`
	Rewritten      bool   `json:"rewritten,omitempty"`
	MetricUnbacked bool   `json:"metric_unbacked,omitempty"`
}

type material struct {
	Source ResumeSource      `json:"source"`
	Text   string            `json:"text,omitempty"`
	Lines  []resumeLine      `json:"lines"`
	JD     string            `json:"jd,omitempty"`
	Job    jobs.JobView      `json:"-"`
	App    apply.Application `json:"-"`
	Target int64             `json:"-"`
}

type claimOrigin struct {
	experience profile.Experience
	claim      profile.Claim
}

func selectSnapshot(versions applications.Versions, accept func(applications.Snapshot) bool) (selected applications.Snapshot) {
	for _, snap := range versions.Items {
		if !accept(snap) {
			continue
		}
		if versions.Selected != nil && snap.ID == *versions.Selected {
			return snap
		}
		if selected.ID == 0 || snap.Version > selected.Version {
			selected = snap
		}
	}
	return selected
}

func snapshotSource(snap applications.Snapshot, kind string) ResumeSource {
	notice := "基于这次投递的简历快照"
	if kind == SourcePlatform {
		notice = "没有投递简历快照，按 BOSS 在线简历快照"
	}
	return ResumeSource{Kind: kind, Notice: notice, SnapshotID: snap.ID,
		ApplicationID: snap.ApplicationID, Version: snap.Version, CreatedAt: snap.CreatedAt}
}

func (s *Service) loadMaterial(ctx context.Context, appID int64, pinned *ResumeSource) (material, error) {
	var m material
	var err error
	if appID > 0 {
		m.App, err = s.deps.Apps.Get(ctx, appID)
		if err != nil {
			return m, err
		}
		m.Target = m.App.TargetID
		m.Job, err = s.deps.Jobs.Get(ctx, m.App.JobID)
		if err != nil {
			return m, err
		}
		m.JD = m.Job.JD
		jds, err := s.deps.Apps.Versions(ctx, appID, applications.SnapshotJD)
		if err != nil {
			return m, err
		}
		jd := selectSnapshot(jds, func(applications.Snapshot) bool { return true })
		if jd.ID != 0 {
			part := "body"
			if jd.HasRedactedText {
				part = "redacted_text"
			}
			raw, err := s.deps.Apps.SnapshotBytes(ctx, appID, jd.ID, part)
			if err != nil {
				return m, err
			}
			m.JD = string(raw)
		}
	} else if pinned == nil || pinned.Kind != SourceMaster || pinned.TargetID <= 0 {
		m.Target, err = s.deps.Profile.CurrentTarget(ctx)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return m, err
		}
	}
	if pinned != nil {
		m.Source = *pinned
		if pinned.Kind == SourceMaster && pinned.TargetID > 0 {
			m.Target = pinned.TargetID
		}
	} else {
		m.Source, err = s.resumeSource(ctx, appID)
		if err != nil {
			return m, err
		}
	}
	origins, err := s.origins(ctx)
	if err != nil {
		return m, err
	}
	m.Lines = []resumeLine{}
	if m.Source.Kind == SourceMaster {
		m.Source.TargetID = m.Target
		m.Lines, err = s.masterLines(ctx, m.Target, origins)
		return m, err
	}
	m.Text, m.Lines, err = s.snapshotLines(ctx, m.Source, m.Target, origins)
	return m, err
}

func (s *Service) resumeSource(ctx context.Context, appID int64) (ResumeSource, error) {
	master := ResumeSource{Kind: SourceMaster, Notice: "没有投递快照，按主简历"}
	if appID > 0 {
		versions, err := s.deps.Apps.Versions(ctx, appID, applications.SnapshotResume)
		if err != nil {
			return ResumeSource{}, err
		}
		sent := selectSnapshot(versions, func(s applications.Snapshot) bool { return s.Origin != "platform" })
		if sent.ID != 0 {
			if sent.ApplicationID == 0 {
				sent.ApplicationID = appID
			}
			return snapshotSource(sent, SourceApplication), nil
		}
		platform := selectSnapshot(versions, func(s applications.Snapshot) bool { return s.Origin == "platform" })
		if platform.ID != 0 {
			if platform.ApplicationID == 0 {
				platform.ApplicationID = appID
			}
			return snapshotSource(platform, SourcePlatform), nil
		}
	}
	if appID == 0 {
		return master, nil
	}
	var candidates []sqlitegen.Snapshot
	err := s.read(ctx, func(q *sqlitegen.Queries) error {
		var err error
		candidates, err = q.InterviewPlatformResumes(ctx)
		return err
	})
	if err != nil || len(candidates) == 0 {
		return master, err
	}
	r := candidates[0]
	return snapshotSource(applications.Snapshot{ID: r.ID, ApplicationID: r.ApplicationID, Version: r.Version, CreatedAt: r.CreatedAt}, SourcePlatform), nil
}

func (s *Service) origins(ctx context.Context) (map[string]claimOrigin, error) {
	experiences, err := s.deps.Profile.Experiences(ctx)
	if err != nil {
		return nil, err
	}
	origins := make(map[string]claimOrigin)
	for _, exp := range experiences {
		for _, claim := range exp.Claims {
			origins[claim.Code] = claimOrigin{exp, claim}
		}
	}
	return origins, nil
}

func makeLine(o claimOrigin, text, period string, rewritten bool) resumeLine {
	runes := []rune(text)
	var unbacked bool
	for _, metric := range profile.Metrics(text) {
		value := normalizeNumber(string(runes[runeIndex(runes, metric.Start):runeIndex(runes, metric.End)]))
		if !slices.ContainsFunc(o.claim.Sources, func(source profile.Source) bool {
			return slices.Contains(profile.BackedKinds, source.Kind) &&
				(slices.Contains(numbers(source.Excerpt), value) ||
					(source.Excerpt == "" && slices.Contains(numbers(o.claim.Text), value)))
		}) {
			unbacked = true
			break
		}
	}
	return resumeLine{Code: o.claim.Code, ExperienceID: o.experience.ID, Experience: o.experience.Title, Text: text,
		Period: period, Rewritten: rewritten, MetricUnbacked: unbacked}
}

func (s *Service) masterLines(ctx context.Context, target int64, origins map[string]claimOrigin) ([]resumeLine, error) {
	var content tailor.Content
	if target > 0 {
		err := s.read(ctx, func(q *sqlitegen.Queries) error {
			row, err := q.TailorMaster(ctx, target)
			if err != nil {
				return err
			}
			return json.Unmarshal([]byte(row.Content), &content)
		})
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return nil, err
		}
	}
	ids := make(map[int64]bool)
	for _, id := range content.ClaimIDs {
		ids[id] = true
	}
	lines := []resumeLine{}
	for _, o := range origins {
		if content.AllClaims || (content.Schema == 0 && len(ids) == 0) || ids[o.claim.ID] {
			lines = append(lines, makeLine(o, o.claim.Text, o.experience.Period, false))
		}
	}
	slices.SortFunc(lines, func(a, b resumeLine) int { return strings.Compare(a.Code, b.Code) })
	return lines, nil
}

func (s *Service) snapshotLines(ctx context.Context, ref ResumeSource, target int64, origins map[string]claimOrigin) (string, []resumeLine, error) {
	raw, err := s.deps.Apps.SnapshotBytes(ctx, ref.ApplicationID, ref.SnapshotID, "redacted_text")
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return "", nil, err
	}
	text := string(raw)
	source, err := s.deps.Apps.SnapshotBytes(ctx, ref.ApplicationID, ref.SnapshotID, "typst_source")
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return "", nil, err
	}
	if len(source) > 0 {
		doc, ok := frozenTypst(source)
		if ok {
			lines, err := s.renderedLines(ctx, doc, target, origins)
			return strings.Join(doc.publicText(), "\n"), lines, err
		}
	}
	if text == "" && ref.Kind == SourcePlatform {
		raw, err = s.deps.Apps.SnapshotBytes(ctx, ref.ApplicationID, ref.SnapshotID, "body")
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return "", nil, err
		}
		if utf8.Valid(raw) && !strings.HasPrefix(string(raw), "%PDF-") &&
			!strings.ContainsFunc(string(raw), func(r rune) bool { return unicode.IsControl(r) && !unicode.IsSpace(r) }) {
			text = string(raw)
		}
	}
	if text == "" {
		return "", nil, errors.New("这份简历快照没有可读取的文字")
	}
	return text, matchedLines(text, origins), nil
}

var inlineCode = regexp.MustCompile(`\bE[0-9]{2,}\b`)

func normalizedText(s string) string {
	return strings.Map(func(r rune) rune {
		if unicode.IsSpace(r) {
			return -1
		}
		return unicode.ToLower(r)
	}, resume.CleanText(s))
}

func matchedLines(text string, origins map[string]claimOrigin) []resumeLine {
	lines := []resumeLine{}
	byCode := make(map[string]bool)
	for line := range strings.SplitSeq(text, "\n") {
		for _, code := range inlineCode.FindAllString(line, -1) {
			o, ok := origins[code]
			if !ok || byCode[code] || normalizedText(strings.Replace(line, code, "", 1)) == "" {
				continue
			}
			lineText := strings.Trim(strings.Replace(line, code, "", 1), " \t[]【】：:-")
			lines = append(lines, makeLine(o, lineText, "", false))
			byCode[code] = true
		}
	}
	body := normalizedText(text)
	for code, o := range origins {
		phrase := normalizedText(o.claim.Text)
		if !byCode[code] && phrase != "" && strings.Contains(body, phrase) {
			lines = append(lines, makeLine(o, o.claim.Text, "", false))
		}
	}
	slices.SortFunc(lines, func(a, b resumeLine) int { return strings.Compare(a.Code, b.Code) })
	return lines
}

type frozenItem struct {
	Parts []struct {
		Text string `json:"text"`
		URI  string `json:"uri"`
	} `json:"parts"`
	Marker string `json:"markerUri"`
}

func (item frozenItem) text() string {
	var text strings.Builder
	for _, p := range item.Parts {
		text.WriteString(p.Text)
	}
	return text.String()
}

func (item frozenItem) id() string {
	for _, uri := range append([]string{item.Marker}, item.partURIs()...) {
		if id, ok := strings.CutPrefix(uri, "cv://item/"); ok {
			id, _, _ = strings.Cut(id, "/")
			id, _ = url.PathUnescape(id)
			return id
		}
	}
	return ""
}

func (item frozenItem) partURIs() []string {
	uris := make([]string, 0, len(item.Parts))
	for _, p := range item.Parts {
		uris = append(uris, p.URI)
	}
	return uris
}

type frozenEntry struct {
	Title, Detail, Start, End string
	Items                     []frozenItem
}

type frozenDocument struct {
	Work, Projects, Awards, Education []frozenEntry
	Skills, Summary                   []frozenItem
}

func (doc frozenDocument) entries() []frozenEntry {
	result := []frozenEntry{{Items: doc.Summary}, {Items: doc.Skills}}
	result = append(result, doc.Work...)
	result = append(result, doc.Projects...)
	result = append(result, doc.Awards...)
	for _, entry := range doc.Education {
		// 教育登记资料不用于挑题，保留经历要点原句。
		result = append(result, frozenEntry{Items: entry.Items})
	}
	return result
}

func (doc frozenDocument) publicText() []string {
	var lines []string
	for _, entry := range doc.entries() {
		lines = append(lines, entry.Title, entry.Detail, entry.Start, entry.End)
		for _, item := range entry.Items {
			lines = append(lines, item.text())
		}
	}
	return lines
}

func frozenTypst(raw []byte) (frozenDocument, bool) {
	var doc frozenDocument
	first, _, _ := strings.Cut(string(raw), "\n")
	literal, ok := strings.CutPrefix(first, "#let data = json(bytes(")
	if !ok {
		return doc, false
	}
	literal, ok = strings.CutSuffix(literal, "))")
	var text string
	if !ok || json.Unmarshal([]byte(literal), &text) != nil {
		return doc, false
	}
	return doc, json.Unmarshal([]byte(text), &doc) == nil
}

func (s *Service) renderedLines(ctx context.Context, doc frozenDocument, target int64, origins map[string]claimOrigin) ([]resumeLine, error) {
	var versions []string
	if err := s.read(ctx, func(q *sqlitegen.Queries) error {
		var err error
		versions, err = q.InterviewFrozenVersions(ctx, target)
		return err
	}); err != nil {
		return nil, err
	}
	type itemKey struct{ id, text string }
	byItem := make(map[itemKey]tailor.Line)
	ambiguous := make(map[itemKey]bool)
	for _, raw := range versions {
		var content tailor.Content
		if err := json.Unmarshal([]byte(raw), &content); err != nil {
			return nil, fmt.Errorf("无法读取冻结的简历要点：%w", err)
		}
		sets := [][]tailor.Line{content.Summary, content.Skills}
		for _, section := range content.Sections {
			sets = append(sets, section.Lines)
		}
		for _, set := range sets {
			for _, line := range set {
				if line.Status == tailor.Deleted {
					continue
				}
				key := itemKey{line.ID, normalizedText(line.Text)}
				if previous, ok := byItem[key]; ok && !slices.Equal(previous.ClaimCodes, line.ClaimCodes) {
					ambiguous[key] = true
				}
				byItem[key] = line
			}
		}
	}
	var lines []resumeLine
	for _, entry := range doc.entries() {
		for _, item := range entry.Items {
			text, id := item.text(), item.id()
			key := itemKey{id, normalizedText(text)}
			line, ok := byItem[key]
			codes := line.ClaimCodes
			if !ok || ambiguous[key] {
				codes = []string{id}
			}
			for _, code := range codes {
				if o, ok := origins[code]; ok {
					period := strings.Trim(strings.Join([]string{entry.Start, entry.End}, "–"), "–")
					rewritten := line.Op == apply.OpReword || line.Op == apply.OpMerge
					lines = append(lines, makeLine(o, text, period, rewritten))
				}
			}
		}
	}
	return lines, nil
}
