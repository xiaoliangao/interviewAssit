package interview

import (
	"context"
	"regexp"
	"slices"
	"strings"

	"cv/internal/applications"
	"cv/internal/store"
	"cv/internal/store/sqlitegen"
)

type Difference struct {
	ClaimCode      string       `json:"claim_code"`
	Kind           string       `json:"kind"`
	Current        string       `json:"current"`
	Previous       string       `json:"previous"`
	CurrentSource  ResumeSource `json:"current_source"`
	PreviousSource ResumeSource `json:"previous_source"`
	Experience     string       `json:"experience"`
	PreviousJob    string       `json:"previous_job"`
	PreviousTarget string       `json:"previous_target"`
	CurrentRanges  []RuneRange  `json:"current_ranges"`
	PreviousRanges []RuneRange  `json:"previous_ranges"`
}

func (s *Service) Consistency(ctx context.Context, applicationID int64) ([]Difference, error) {
	m, err := s.loadMaterial(ctx, applicationID, nil)
	if err != nil {
		return nil, err
	}
	return s.compare(ctx, m)
}

func (s *Service) compare(ctx context.Context, current material) ([]Difference, error) {
	out := []Difference{}
	if current.Source.SnapshotID == 0 || current.Job.CompanyID == 0 || len(current.Lines) == 0 {
		return out, nil
	}
	before := current.App.CreatedAt
	if current.App.AppliedAt != nil {
		before = *current.App.AppliedAt
	}
	var previous []sqlitegen.InterviewPreviousApplicationsRow
	err := s.read(ctx, func(q *sqlitegen.Queries) error {
		var err error
		previous, err = q.InterviewPreviousApplications(ctx, sqlitegen.InterviewPreviousApplicationsParams{
			CompanyID: current.Job.CompanyID, ApplicationID: current.App.ID, BeforeMs: store.Int64Value(before),
		})
		return err
	})
	if err != nil {
		return nil, err
	}
	origins, err := s.origins(ctx)
	if err != nil {
		return nil, err
	}
	for _, app := range previous {
		row, err := s.deps.Apps.Get(ctx, app.ID)
		if err != nil {
			return nil, err
		}
		versions, err := s.deps.Apps.Versions(ctx, app.ID, applications.SnapshotResume)
		if err != nil {
			return nil, err
		}
		cutoff := max(before, current.Source.CreatedAt)
		snap := selectSnapshot(versions, func(snap applications.Snapshot) bool {
			return (snap.CreatedAt == 0 || snap.CreatedAt <= cutoff) && snap.Origin != "platform"
		})
		kind := SourceApplication
		if snap.ID == 0 {
			snap = selectSnapshot(versions, func(snap applications.Snapshot) bool {
				return (snap.CreatedAt == 0 || snap.CreatedAt <= cutoff) && snap.Origin == "platform"
			})
			kind = SourcePlatform
		}
		if snap.ID == 0 || snap.ID == current.Source.SnapshotID {
			continue
		}
		snap.ApplicationID = app.ID
		source := snapshotSource(snap, kind)
		_, lines, err := s.snapshotLines(ctx, source, row.TargetID, origins)
		if err != nil {
			return nil, err
		}
		out = append(out, compareLines(current.Source, source, app.Title, app.TargetName, current.Lines, lines)...)
	}
	return out, nil
}

var dateTerm = regexp.MustCompile(`(?:19|20)[0-9]{2}(?:[.年/-](?:0?[1-9]|1[0-2])(?:[.月/-](?:0?[1-9]|[12][0-9]|3[01])日?)?)?|至今|(?i:present)`)
var roleTerms = []struct {
	kind  string
	terms *regexp.Regexp
}{
	{"lead", regexp.MustCompile(`主导|牵头|带领|(?i:\b(?:led|lead|headed|owned)\b)`)},
	{"responsible", regexp.MustCompile(`独立完成|负责|(?i:\b(?:responsible for|in charge of)\b)`)},
	{"member", regexp.MustCompile(`参与|协助|配合|(?i:\b(?:participated|contributed|assisted|helped)\b)`)},
	{"aware", regexp.MustCompile(`了解|熟悉|(?i:\b(?:familiar with|learned about)\b)`)},
}

type feature struct {
	value string
	span  RuneRange
}

func roleFeatures(text string) []feature {
	out := []feature{}
	for _, term := range roleTerms {
		for _, indexes := range term.terms.FindAllStringIndex(text, -1) {
			out = append(out, feature{term.kind, runeRange(text, indexes)})
		}
	}
	slices.SortFunc(out, func(a, b feature) int { return a.span.Start - b.span.Start })
	return out
}

func dateFeatures(text string) []feature {
	out := []feature{}
	for _, indexes := range dateTerm.FindAllStringIndex(text, -1) {
		date := text[indexes[0]:indexes[1]]
		date = strings.Trim(strings.NewReplacer("年", ".", "月", ".", "日", "", "/", ".", "-", ".").Replace(normalizedText(date)), ".")
		parts := strings.Split(date, ".")
		for j := 1; j < len(parts); j++ {
			parts[j] = strings.TrimLeft(parts[j], "0")
		}
		out = append(out, feature{strings.Join(parts, "."), runeRange(text, indexes)})
	}
	return out
}

func numberFeatures(text string) []feature {
	out := []feature{}
	for _, part := range numberParts(text, true) {
		out = append(out, feature(part))
	}
	return out
}

func changedRanges(a, b []feature) []RuneRange {
	out := []RuneRange{}
	counts := make(map[string]int)
	for _, f := range b {
		counts[f.value]++
	}
	for _, f := range a {
		if counts[f.value] > 0 {
			counts[f.value]--
		} else {
			out = append(out, f.span)
		}
	}
	if len(out) == 0 && len(a) > 1 && len(a) == len(b) {
		for i, f := range a {
			if f.value != b[i].value {
				out = append(out, f.span)
			}
		}
	}
	slices.SortFunc(out, func(a, b RuneRange) int { return a.Start - b.Start })
	return out
}

func compareLines(current, previous ResumeSource, job, target string, recent, old []resumeLine) []Difference {
	result := []Difference{}
	// 没核对到旧快照的任何编号时，无法断言该版本缺少哪些要点。
	if len(old) == 0 {
		return result
	}
	byCode := make(map[string]resumeLine)
	for _, line := range old {
		if _, ok := byCode[line.Code]; !ok {
			byCode[line.Code] = line
		}
	}
	seen := make(map[string]bool)
	for _, line := range recent {
		if seen[line.Code] {
			continue
		}
		seen[line.Code] = true
		base := Difference{ClaimCode: line.Code, CurrentSource: current, PreviousSource: previous,
			PreviousJob: job, PreviousTarget: target, Experience: line.Experience}
		earlier, ok := byCode[line.Code]
		if !ok {
			item := base
			item.Kind, item.Current = "added", line.Text
			item.CurrentRanges = []RuneRange{{End: len([]rune(line.Text))}}
			item.PreviousRanges = []RuneRange{}
			result = append(result, item)
			continue
		}
		for _, check := range []struct {
			kind    string
			extract func(string) []feature
		}{
			{"number", numberFeatures}, {"role", roleFeatures}, {"time", dateFeatures},
		} {
			a, b := line.Text, earlier.Text
			if check.kind == "time" {
				a, b = strings.TrimSpace(line.Period+" "+a), strings.TrimSpace(earlier.Period+" "+b)
			}
			l, r := check.extract(a), check.extract(b)
			left, right := changedRanges(l, r), changedRanges(r, l)
			if len(left) == 0 && len(right) == 0 {
				continue
			}
			item := base
			item.Kind, item.Current, item.Previous = check.kind, a, b
			item.CurrentRanges, item.PreviousRanges = left, right
			result = append(result, item)
		}
	}
	return result
}
