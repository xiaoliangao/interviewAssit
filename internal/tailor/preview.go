package tailor

import (
	"context"
	"database/sql"
	"math"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"time"

	"cv/internal/apply"
	"cv/internal/resume"
	"cv/internal/store"
	"cv/internal/store/sqlitegen"
)

type Rect struct {
	Page   int        `json:"page"`
	Bounds [4]float64 `json:"rect"`
}

type PageSize struct {
	Width  float64 `json:"width"`
	Height float64 `json:"height"`
}

type PreviewLine struct {
	ID        string `json:"id"`
	Positions []Rect `json:"positions"`
}

type MarkPosition struct {
	LineID    string        `json:"line_id"`
	Finding   apply.Finding `json:"finding"`
	Positions []Rect        `json:"positions"`
}

type LineChange struct {
	LineID    string       `json:"line_id"`
	Op        apply.LineOp `json:"op"`
	Original  string       `json:"original,omitempty"`
	Text      string       `json:"text,omitempty"`
	Positions []Rect       `json:"positions"`
}

type PreviewResult struct {
	VersionID     int64          `json:"version_id"`
	PDF           []byte         `json:"pdf,omitempty"`
	Pages         []PageSize     `json:"pages"`
	Lines         []PreviewLine  `json:"lines"`
	Changes       []LineChange   `json:"changes"`
	Marks         []MarkPosition `json:"marks"`
	Template      string         `json:"template,omitempty"`
	PageTarget    int            `json:"page_target,omitempty"`
	Density       int            `json:"density"`
	OverflowLines int            `json:"overflow_lines"`
	Rendering     bool           `json:"rendering"`
	MasterUpdated bool           `json:"master_updated"`
	RenderError   string         `json:"render_error,omitempty"`
}

type FormatOption struct {
	Key          string   `json:"key"`
	Name         string   `json:"name"`
	Version      string   `json:"version"`
	Available    bool     `json:"available"`
	MissingFonts []string `json:"missing_fonts"`
}

func (s *Service) Templates() []FormatOption {
	out := []FormatOption{}
	if s.Renderer != nil {
		for _, option := range s.Renderer.Templates() {
			out = append(out, FormatOption(option))
		}
	}
	return out
}

func (s *Service) SetFormat(ctx context.Context, versionID int64, template string, pages int) error {
	s.editMu.Lock()
	defer s.editMu.Unlock()
	row, err := s.row(ctx, versionID)
	if err != nil {
		return err
	}
	if row.FrozenAt.Valid {
		return ErrFrozen
	}
	if err := s.checkFormat(template, pages); err != nil {
		return err
	}
	if row.Template == template && int(row.PageTarget) == pages {
		return nil
	}
	content, err := decodeContent(row.Content)
	if err != nil {
		return err
	}
	row, err = s.save(ctx, row, content, template, pages, false)
	if err == nil {
		s.schedulePreview(row)
	}
	return err
}

type previewSlot struct {
	revision  int64
	cancel    context.CancelFunc
	done      chan struct{}
	rendering bool
	last      PreviewResult
}

func (s *Service) schedulePreview(row sqlitegen.ResumeVersion) {
	if s.Renderer != nil && s.ReadPDF != nil && s.Registry != nil {
		s.queuePreview(row, 300*time.Millisecond, false)
	}
}

func (s *Service) queuePreview(row sqlitegen.ResumeVersion, delay time.Duration, force bool) *previewSlot {
	s.previewMu.Lock()
	defer s.previewMu.Unlock()
	old := s.previews[row.ID]
	if old != nil {
		if old.revision > row.UpdatedAt || (old.revision == row.UpdatedAt && (!force || old.rendering)) {
			return old
		}
		old.cancel()
	}
	ctx, cancel := context.WithCancel(context.Background())
	slot := &previewSlot{revision: row.UpdatedAt, cancel: cancel, done: make(chan struct{}), rendering: true}
	if old != nil {
		slot.last = old.last
		slot.last.RenderError = ""
	}
	s.previews[row.ID] = slot
	go s.renderPreview(ctx, row, slot, delay)
	return slot
}

func (s *Service) renderPreview(ctx context.Context, row sqlitegen.ResumeVersion, slot *previewSlot, delay time.Duration) {
	defer close(slot.done)
	defer slot.cancel()
	if delay > 0 {
		timer := time.NewTimer(delay)
		defer timer.Stop()
		select {
		case <-ctx.Done():
			return
		case <-timer.C:
		}
	}
	var result resume.Result
	var preview PreviewResult
	input, err := s.renderInput(ctx, row)
	if err == nil {
		result, err = s.Renderer.Render(ctx, input.document, resume.Options{
			Template: row.Template, TargetPages: int(row.PageTarget), Preview: true,
		}, s.ReadPDF)
		if err == nil {
			preview = previewData(input, result)
		}
	}
	if ctx.Err() != nil {
		return
	}
	s.previewMu.Lock()
	if s.previews[row.ID] != slot {
		s.previewMu.Unlock()
		return
	}
	if err == nil {
		slot.last = preview
	} else {
		// 排版诊断可能含有资料原文，预览通知只回报可公开的错误。
		slot.last.RenderError = "简历排版失败，请检查模板字体或重试。"
	}
	slot.rendering = false
	s.previewMu.Unlock()

	_ = s.write(ctx, func(q *sqlitegen.Queries) ([]store.Change, error) {
		if !row.FrozenAt.Valid {
			n, writeErr := q.TailorDensity(ctx, sqlitegen.TailorDensityParams{
				ID: row.ID, UpdatedAt: row.UpdatedAt,
				Density: sql.NullInt64{Int64: int64(result.Density), Valid: err == nil},
			})
			if writeErr != nil || n != 1 {
				return nil, writeErr
			}
		}
		return changes(row.ID), nil
	})
}

func (s *Service) RefreshPreview(ctx context.Context, versionID int64) error {
	row, err := s.row(ctx, versionID)
	if err != nil {
		return err
	}
	s.queuePreview(row, 0, true)
	return nil
}

func (s *Service) Preview(ctx context.Context, versionID int64) (PreviewResult, error) {
	row, err := s.row(ctx, versionID)
	if err != nil {
		return PreviewResult{}, err
	}
	version, err := s.Get(ctx, versionID)
	if err != nil {
		return PreviewResult{}, err
	}
	slot := s.queuePreview(row, 0, false)
	s.previewMu.Lock()
	wait := slot.rendering && len(slot.last.PDF) == 0
	s.previewMu.Unlock()
	if wait {
		select {
		case <-slot.done:
		case <-ctx.Done():
			return PreviewResult{}, ctx.Err()
		}
	}
	s.previewMu.Lock()
	defer s.previewMu.Unlock()
	current := s.previews[versionID]
	preview := current.last
	preview.VersionID = row.ID
	preview.Rendering = current.rendering
	preview.MasterUpdated = version.MasterUpdated
	return preview, nil
}

type findingKey struct {
	line  string
	index int
}

type positions struct {
	lines map[string][]Rect
	marks map[findingKey][]Rect
}

func linkPositions(pdf resume.PDFReadback) positions {
	p := positions{lines: make(map[string][]Rect), marks: make(map[findingKey][]Rect)}
	for i, page := range pdf.Pages {
		for _, link := range page.Links {
			pos := Rect{Page: i + 1, Bounds: link.Rect}
			if rest, ok := strings.CutPrefix(link.URI, "cv://item/"); ok {
				escaped, _, found := strings.Cut(rest, "/")
				id, err := url.PathUnescape(escaped)
				if found && err == nil {
					p.lines[id] = append(p.lines[id], pos)
				}
				continue
			}
			if rest, ok := strings.CutPrefix(link.URI, "cv://claim/"); ok {
				id, err := url.PathUnescape(rest)
				if err != nil {
					continue
				}
				parts := strings.Split(id, "~")
				if len(parts) < 2 {
					continue
				}
				p.lines[parts[0]] = append(p.lines[parts[0]], pos)
				for _, raw := range parts[1:] {
					if index, err := strconv.Atoi(raw); err == nil {
						key := findingKey{line: parts[0], index: index}
						p.marks[key] = append(p.marks[key], pos)
					}
				}
			}
		}
	}
	return p
}

func mergeRects(rects []Rect) []Rect {
	if len(rects) == 0 {
		return []Rect{}
	}
	// 同一显示行先分组，再沿水平方向合并相接的字体块。
	var groups [][]Rect
	for _, rect := range rects {
		group := slices.IndexFunc(groups, func(group []Rect) bool {
			a, b := group[0].Bounds, rect.Bounds
			centerDelta := math.Abs((a[1] + a[3] - b[1] - b[3]) / 2)
			return group[0].Page == rect.Page && centerDelta <= max(1, min(a[3]-a[1], b[3]-b[1])*.35)
		})
		if group < 0 {
			groups = append(groups, []Rect{rect})
		} else {
			groups[group] = append(groups[group], rect)
		}
	}
	var merged []Rect
	for _, group := range groups {
		slices.SortStableFunc(group, func(a, b Rect) int { return compareFloat(a.Bounds[0], b.Bounds[0]) })
		merged = append(merged, group[0])
		for _, next := range group[1:] {
			last := &merged[len(merged)-1].Bounds
			if next.Bounds[0] > last[2]+2 {
				merged = append(merged, next)
				continue
			}
			last[1] = min(last[1], next.Bounds[1])
			last[2] = max(last[2], next.Bounds[2])
			last[3] = max(last[3], next.Bounds[3])
		}
	}
	slices.SortStableFunc(merged, func(a, b Rect) int {
		if a.Page != b.Page {
			return a.Page - b.Page
		}
		if a.Bounds[1] != b.Bounds[1] {
			return compareFloat(a.Bounds[1], b.Bounds[1])
		}
		return compareFloat(a.Bounds[0], b.Bounds[0])
	})
	return merged
}

func compareFloat(a, b float64) int {
	if a < b {
		return -1
	}
	if a > b {
		return 1
	}
	return 0
}

func previewData(input renderInput, result resume.Result) PreviewResult {
	out := PreviewResult{
		VersionID: input.row.ID, PDF: result.PDF, Template: input.row.Template, PageTarget: int(input.row.PageTarget),
		Density: result.Density, OverflowLines: result.OverflowLines,
		Pages: []PageSize{}, Lines: []PreviewLine{}, Changes: []LineChange{}, Marks: []MarkPosition{},
	}
	for _, page := range result.Readback.Pages {
		out.Pages = append(out.Pages, PageSize{Width: page.Width, Height: page.Height})
	}
	pos := linkPositions(result.Readback)
	moved := movedLines(input.content)
	foreachLine(&input.content, func(kind apply.TextKind, line *Line) {
		var lineRects = []Rect{}
		if line.Status != Deleted {
			lineRects = mergeRects(pos.lines[line.ID])
			out.Lines = append(out.Lines, PreviewLine{ID: line.ID, Positions: lineRects})
			for i, finding := range line.Findings {
				out.Marks = append(out.Marks, MarkPosition{LineID: line.ID, Finding: finding,
					Positions: mergeRects(pos.marks[findingKey{line: line.ID, index: i}])})
			}
		}
		if input.row.Kind == "tailored" {
			op := line.Op
			if op == apply.OpKeep && moved[line.ID] {
				op = apply.OpReorder
			}
			if op != apply.OpKeep || kind != apply.TextResumeLine {
				out.Changes = append(out.Changes, LineChange{
					LineID: line.ID, Op: op, Original: line.Original, Text: line.Text, Positions: lineRects,
				})
			}
		}
	})
	return out
}

func movedLines(content Content) map[string]bool {
	order := make(map[string]int, len(content.MasterOrder))
	for i, id := range content.MasterOrder {
		order[id] = i
	}
	var actual []string
	for _, section := range content.Sections {
		for _, line := range section.Lines {
			if _, ok := order[line.ID]; ok && line.Status != Deleted {
				actual = append(actual, line.ID)
			}
		}
	}
	expected := slices.Clone(actual)
	slices.SortFunc(expected, func(a, b string) int { return order[a] - order[b] })
	moved := make(map[string]bool)
	for i, id := range actual {
		moved[id] = id != expected[i]
	}
	return moved
}
