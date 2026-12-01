package tailor

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"slices"
	"strings"
	"unicode"

	"cv/internal/apply"
	"cv/internal/profile"
	"cv/internal/resume"
	"cv/internal/store"
	"cv/internal/store/sqlitegen"
)

type LineStatus string

const (
	Normal  LineStatus = "normal"
	Marked  LineStatus = "marked"
	Deleted LineStatus = "deleted"
)

type Line struct {
	ID         string          `json:"id"`
	Text       string          `json:"text"`
	Original   string          `json:"original,omitempty"`
	ClaimCodes []string        `json:"claim_codes"`
	Op         apply.LineOp    `json:"op"`
	Findings   []apply.Finding `json:"findings,omitempty"`
	Releases   []apply.Release `json:"releases,omitempty"`
	Status     LineStatus      `json:"status"`
}

type Section struct {
	ExperienceID int64                  `json:"experience_id"`
	Kind         profile.ExperienceKind `json:"kind"`
	Lines        []Line                 `json:"lines"`
}

type Content struct {
	Schema         int       `json:"schema"`
	ClaimIDs       []int64   `json:"claim_ids"`
	AllClaims      bool      `json:"all_claims,omitempty"`
	MasterRevision string    `json:"master_revision,omitempty"`
	MasterOrder    []string  `json:"master_order,omitempty"`
	Sections       []Section `json:"sections"`
	Summary        []Line    `json:"summary"`
	Skills         []Line    `json:"skills"`
}

type Version struct {
	ID            int64   `json:"id"`
	TargetID      int64   `json:"target_id"`
	ParentID      *int64  `json:"parent_id"`
	JobID         *int64  `json:"job_id"`
	Kind          string  `json:"kind"`
	Title         string  `json:"title"`
	Template      string  `json:"template"`
	Pages         int     `json:"pages"`
	Density       *int64  `json:"density"`
	FrozenAt      *int64  `json:"frozen_at"`
	MasterUpdated bool    `json:"master_updated"`
	CreatedAt     int64   `json:"created_at"`
	UpdatedAt     int64   `json:"updated_at"`
	Content       Content `json:"content"`
}

type MasterEdit struct {
	AllClaims bool    `json:"all_claims"`
	ClaimIDs  []int64 `json:"claim_ids"`
	Template  string  `json:"template,omitempty"`
	Pages     int     `json:"pages,omitempty"`
}

type claimSource struct {
	claim          profile.Claim
	experience     profile.Experience
	promptText     string
	experienceText string
}

type materials struct {
	experiences []profile.Experience
	claims      map[string]claimSource
	private     *regexp.Regexp
}

func (m materials) safe(text string) string {
	text = resume.CleanText(text)
	if m.private != nil {
		text = m.private.ReplaceAllString(text, "〈登记资料〉")
	}
	return text
}

func (s *Service) materials(ctx context.Context) (materials, error) {
	experiences, err := s.Profile.Experiences(ctx)
	if err != nil {
		return materials{}, err
	}
	m := materials{experiences: experiences, claims: make(map[string]claimSource)}
	if s.Registry != nil {
		// 模型和版本都只用过滤后的要点，登记值由排版器单独填入。
		values, err := s.Registry.Values(ctx)
		if err != nil {
			return materials{}, errors.New("无法核对登记资料的脱敏")
		}
		var literals []string
		for key, value := range values {
			value := strings.TrimSpace(resume.CleanText(value))
			if value == "" {
				continue
			}
			literals = append(literals, regexp.QuoteMeta(value))
			if key == "profile.phone" {
				var digits []string
				for _, char := range value {
					if unicode.IsDigit(char) {
						digits = append(digits, regexp.QuoteMeta(string(char)))
					}
				}
				if len(digits) >= 7 {
					literals = append(literals, strings.Join(digits, `[\p{Zs}	()（）-]*`))
				}
			}
		}
		slices.SortFunc(literals, func(a, b string) int {
			if len(a) != len(b) {
				return len(b) - len(a)
			}
			return strings.Compare(a, b)
		})
		if len(literals) > 0 {
			m.private = regexp.MustCompile("(?i:" + strings.Join(literals, "|") + ")")
		}
	}
	for _, experience := range experiences {
		var other []string
		for _, claim := range experience.Claims {
			other = append(other, m.safe(claim.Text))
		}
		group := strings.Join(other, "\n")
		for _, claim := range experience.Claims {
			m.claims[claim.Code] = claimSource{claim, experience, m.safe(claim.Text), group}
		}
	}
	return m, nil
}

func decodeContent(raw string) (Content, error) {
	var content Content
	if err := json.Unmarshal([]byte(raw), &content); err != nil {
		return Content{}, errors.New("简历内容无法读取")
	}
	if content.Schema == 0 && len(content.ClaimIDs) == 0 {
		content.AllClaims = true
	}
	return content, nil
}

func baseline(content Content, m materials) Content {
	out := Content{
		Schema: 1, ClaimIDs: []int64{}, AllClaims: content.AllClaims,
		Sections: []Section{}, Summary: []Line{}, Skills: []Line{},
	}
	var ids []int64
	sources := make(map[int64]claimSource)
	for _, experience := range m.experiences {
		for _, claim := range experience.Claims {
			sources[claim.ID] = m.claims[claim.Code]
			ids = append(ids, claim.ID)
		}
	}
	if !content.AllClaims {
		ids = content.ClaimIDs
	}
	sectionIndexes := make(map[int64]int)
	seen := make(map[int64]bool)
	for _, id := range ids {
		source, ok := sources[id]
		if !ok || seen[id] || strings.TrimSpace(source.promptText) == "" {
			continue
		}
		seen[id] = true
		out.ClaimIDs = append(out.ClaimIDs, id)
		experience := source.experience
		index, exists := sectionIndexes[experience.ID]
		if !exists {
			index = len(out.Sections)
			sectionIndexes[experience.ID] = index
			out.Sections = append(out.Sections, Section{ExperienceID: experience.ID, Kind: experience.Kind})
		}
		out.Sections[index].Lines = append(out.Sections[index].Lines, Line{
			ID: source.claim.Code, Text: source.promptText, Original: source.promptText, ClaimCodes: []string{source.claim.Code},
			Op: apply.OpKeep, Status: Normal,
		})
	}
	return out
}

func revision(base Content) string {
	// 改版式不会让定制版的正文过期。
	body, _ := json.Marshal(struct {
		ClaimIDs []int64
		Sections []Section
	}{base.ClaimIDs, base.Sections})
	sum := sha256.Sum256(body)
	return hex.EncodeToString(sum[:])
}

func description(row sqlitegen.ResumeVersion, content Content) Version {
	return Version{
		ID: row.ID, TargetID: row.TargetID, ParentID: nullableMS(row.ParentID), JobID: nullableMS(row.JobID), Kind: row.Kind,
		Title: row.Title, Pages: int(row.PageTarget), Template: row.Template, Density: nullableMS(row.Density),
		FrozenAt: nullableMS(row.FrozenAt), CreatedAt: row.CreatedAt, UpdatedAt: row.UpdatedAt, Content: content,
	}
}

func (s *Service) Master(ctx context.Context, targetID int64) (Version, error) {
	row, err := s.masterRow(ctx, targetID)
	if err != nil {
		return Version{}, err
	}
	return s.Get(ctx, row.ID)
}

func (s *Service) masterRow(ctx context.Context, targetID int64) (row sqlitegen.ResumeVersion, err error) {
	if targetID == 0 {
		targetID, err = s.Profile.CurrentTarget(ctx)
		if err != nil {
			return row, err
		}
	}
	err = s.read(ctx, func(q *sqlitegen.Queries) error {
		row, err = q.TailorMaster(ctx, targetID)
		return err
	})
	return row, err
}

func (s *Service) Get(ctx context.Context, id int64) (Version, error) {
	row, err := s.row(ctx, id)
	if err != nil {
		return Version{}, err
	}
	content, err := decodeContent(row.Content)
	if err != nil {
		return Version{}, err
	}
	version := description(row, content)
	if row.FrozenAt.Valid {
		return version, nil
	}
	if row.Kind == "master" || row.ParentID.Valid {
		m, err := s.materials(ctx)
		if err != nil {
			return Version{}, err
		}
		return s.describe(ctx, row, content, m)
	}
	return version, nil
}

func (s *Service) describe(ctx context.Context, row sqlitegen.ResumeVersion, content Content, m materials) (Version, error) {
	if row.Kind == "master" && !row.FrozenAt.Valid {
		content = baseline(content, m)
	}
	v := description(row, content)
	if row.ParentID.Valid && !row.FrozenAt.Valid {
		master, err := s.row(ctx, row.ParentID.Int64)
		if err != nil {
			return Version{}, err
		}
		parent, err := decodeContent(master.Content)
		if err != nil {
			return Version{}, err
		}
		v.MasterUpdated = content.MasterRevision != revision(baseline(parent, m))
	}
	return v, nil
}

func (s *Service) List(ctx context.Context, targetID, jobID int64) ([]Version, error) {
	if targetID == 0 {
		current, err := s.Profile.CurrentTarget(ctx)
		if err != nil {
			return nil, err
		}
		targetID = current
	}
	var rows []sqlitegen.ResumeVersion
	if err := s.read(ctx, func(q *sqlitegen.Queries) error {
		var err error
		rows, err = q.TailorVersions(ctx, sqlitegen.TailorVersionsParams{TargetID: targetID, JobID: jobID})
		return err
	}); err != nil {
		return nil, err
	}
	if len(rows) == 0 {
		return []Version{}, nil
	}
	m, err := s.materials(ctx)
	if err != nil {
		return nil, err
	}
	versions := make([]Version, 0, len(rows))
	for _, row := range rows {
		content, err := decodeContent(row.Content)
		if err != nil {
			return nil, err
		}
		v, err := s.describe(ctx, row, content, m)
		if err != nil {
			return nil, err
		}
		versions = append(versions, v)
	}
	return versions, nil
}

func (s *Service) save(ctx context.Context, row sqlitegen.ResumeVersion, content Content, template string, pages int, notifyChildren bool) (sqlitegen.ResumeVersion, error) {
	if row.FrozenAt.Valid {
		return row, ErrFrozen
	}
	raw, err := json.Marshal(content)
	if err != nil {
		return row, err
	}
	updated := max(row.UpdatedAt+1, s.Now().UnixMilli())
	err = s.write(ctx, func(q *sqlitegen.Queries) ([]store.Change, error) {
		n, err := q.TailorSave(ctx, sqlitegen.TailorSaveParams{
			ID: row.ID, PreviousAt: row.UpdatedAt, UpdatedAt: updated,
			Content: string(raw), Template: template, PageTarget: int64(pages),
		})
		if err != nil {
			return nil, err
		}
		if n != 1 {
			return nil, ErrChanged
		}
		ids := []int64{row.ID}
		if notifyChildren {
			drafts, err := q.TailorDrafts(ctx, nullID(row.ID))
			if err != nil {
				return nil, err
			}
			ids = append(ids, drafts...)
		}
		return changes(ids...), nil
	})
	if err == nil {
		row.Content, row.Template, row.PageTarget, row.UpdatedAt, row.Density = string(raw), template, int64(pages), updated, sql.NullInt64{}
	}
	return row, err
}

func (s *Service) UpdateMaster(ctx context.Context, versionID int64, edit MasterEdit) error {
	s.editMu.Lock()
	defer s.editMu.Unlock()
	row, err := s.row(ctx, versionID)
	if err != nil {
		return err
	}
	if row.FrozenAt.Valid {
		return ErrFrozen
	}
	if row.Kind != "master" {
		return errors.New("请选择一份母版")
	}
	old, err := decodeContent(row.Content)
	if err != nil {
		return err
	}
	m, err := s.materials(ctx)
	if err != nil {
		return err
	}
	input := old
	if edit.AllClaims || edit.ClaimIDs != nil {
		input = Content{ClaimIDs: edit.ClaimIDs, AllClaims: edit.AllClaims}
	}
	next := baseline(input, m)
	if edit.ClaimIDs != nil && !edit.AllClaims && !slices.Equal(edit.ClaimIDs, next.ClaimIDs) {
		return errors.New("母版包含不存在或重复的经历要点")
	}
	format, pages := row.Template, int(row.PageTarget)
	if edit.Template != "" {
		format = edit.Template
	}
	if edit.Pages != 0 {
		pages = edit.Pages
	}
	if edit.Template != "" || edit.Pages != 0 {
		if err := s.checkFormat(format, pages); err != nil {
			return err
		}
	}
	changed := revision(baseline(old, m)) != revision(next)
	row, err = s.save(ctx, row, next, format, pages, changed)
	if err == nil {
		s.schedulePreview(row)
	}
	return err
}

func (s *Service) SyncMaster(ctx context.Context, versionID int64) error {
	s.editMu.Lock()
	defer s.editMu.Unlock()
	row, err := s.row(ctx, versionID)
	if err != nil {
		return err
	}
	if row.FrozenAt.Valid {
		return ErrFrozen
	}
	if !row.ParentID.Valid {
		return errors.New("这版简历没有母版")
	}
	master, err := s.row(ctx, row.ParentID.Int64)
	if err != nil {
		return err
	}
	content, err := decodeContent(master.Content)
	if err != nil {
		return err
	}
	before, err := decodeContent(row.Content)
	if err != nil {
		return err
	}
	m, err := s.materials(ctx)
	if err != nil {
		return err
	}
	next := baseline(content, m)
	next.MasterRevision = revision(next)
	if next.MasterRevision == before.MasterRevision {
		return nil
	}
	next.MasterOrder = masterOrder(next)
	next.AllClaims = false
	mergeMaster(&next, before)
	next.ClaimIDs = usedClaims(next, m)
	row, err = s.save(ctx, row, next, row.Template, int(row.PageTarget), false)
	if err == nil {
		s.schedulePreview(row)
	}
	return err
}

func mergeMaster(next *Content, previous Content) {
	old := make(map[string]Line)
	for _, section := range previous.Sections {
		for _, line := range section.Lines {
			old[line.ID] = line
		}
	}
	newLines, _ := masterLines(*next)
	canKeep := func(line Line) bool {
		for _, code := range line.ClaimCodes {
			current, ok := newLines[code]
			prev, existed := old[code]
			if !ok || !existed || current.Text != prev.Original {
				return false
			}
		}
		return true
	}
	for i := range next.Sections {
		for j := range next.Sections[i].Lines {
			line := &next.Sections[i].Lines[j]
			if prev, ok := old[line.ID]; ok && line.Text == prev.Original && canKeep(prev) {
				*line = prev
				if line.Op == apply.OpReorder {
					line.Op = apply.OpKeep
				}
			}
		}
	}
	for _, line := range previous.Summary {
		if canKeep(line) {
			next.Summary = append(next.Summary, line)
		}
	}
	for _, line := range previous.Skills {
		if canKeep(line) {
			next.Skills = append(next.Skills, line)
		}
	}
	checkDuplicates(next)
}

func foreachLine(content *Content, fn func(apply.TextKind, *Line)) {
	for i := range content.Sections {
		for j := range content.Sections[i].Lines {
			fn(apply.TextResumeLine, &content.Sections[i].Lines[j])
		}
	}
	for i := range content.Summary {
		fn(apply.TextSummary, &content.Summary[i])
	}
	for i := range content.Skills {
		fn(apply.TextSkills, &content.Skills[i])
	}
}

func (s *Service) checkFormat(template string, pages int) error {
	if pages < 1 {
		return errors.New("目标页数至少为一页")
	}
	if s.Renderer == nil {
		return errors.New("简历排版器未接入")
	}
	for _, option := range s.Renderer.Templates() {
		if option.Key == template {
			if !option.Available {
				return fmt.Errorf("版式%s缺少字体，请选择其他版式", option.Name)
			}
			return nil
		}
	}
	return errors.New("简历版式无效")
}

func masterOrder(content Content) []string {
	var order []string
	for _, section := range content.Sections {
		for _, line := range section.Lines {
			order = append(order, line.ID)
		}
	}
	return order
}
