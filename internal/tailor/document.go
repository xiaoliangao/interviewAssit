package tailor

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strconv"
	"strings"

	"cv/internal/profile"
	"cv/internal/resume"
	"cv/internal/store/sqlitegen"
)

type renderInput struct {
	row      sqlitegen.ResumeVersion
	content  Content
	document resume.Resume
}

func (s *Service) renderInput(ctx context.Context, row sqlitegen.ResumeVersion) (renderInput, error) {
	if s.Renderer == nil || s.ReadPDF == nil || s.Registry == nil {
		return renderInput{}, errors.New("简历排版依赖尚未接入")
	}
	content, err := decodeContent(row.Content)
	if err != nil {
		return renderInput{}, err
	}
	m, err := s.materials(ctx)
	if err != nil {
		return renderInput{}, err
	}
	if row.Kind == "master" && (!row.FrozenAt.Valid || content.Schema == 0) {
		content = baseline(content, m)
	}
	values, err := s.Registry.Values(ctx)
	if err != nil {
		return renderInput{}, errors.New("无法读取排版所需的登记资料")
	}
	var intent string
	if row.JobID.Valid && s.Jobs != nil {
		job, err := s.Jobs.Get(ctx, row.JobID.Int64)
		if err != nil {
			return renderInput{}, err
		}
		intent = job.Title
	}
	doc := resume.Resume{
		Name: values["profile.name"], Phone: values["profile.phone"], Email: values["profile.email"],
		GitHub: values["profile.github"], Intent: intent,
		Education: educationEntries(values),
		Summary:   renderItems(content.Summary), Skills: renderItems(content.Skills),
	}
	byExperience := make(map[int64]profile.Experience, len(m.experiences))
	for _, experience := range m.experiences {
		byExperience[experience.ID] = experience
	}
	for _, section := range content.Sections {
		items := renderItems(section.Lines)
		if len(items) == 0 {
			continue
		}
		exp := byExperience[section.ExperienceID]
		start, end := splitPeriod(exp.Period)
		entry := resume.Entry{Title: exp.Title, Detail: exp.Org, Start: start, End: end, Items: items}
		switch section.Kind {
		case profile.Work:
			doc.Work = append(doc.Work, entry)
		case profile.Project:
			doc.Projects = append(doc.Projects, entry)
		case profile.Award:
			doc.Awards = append(doc.Awards, entry)
		case profile.Education:
			linkEducation(&doc, entry)
		}
	}
	return renderInput{row: row, content: content, document: doc}, nil
}

func educationEntries(values map[string]string) []resume.Entry {
	seen := make(map[int]bool)
	var indexes []int
	for key := range values {
		prefix, _, ok := strings.Cut(key, "].")
		if !ok || !strings.HasPrefix(prefix, "edu[") {
			continue
		}
		i, err := strconv.Atoi(strings.TrimPrefix(prefix, "edu["))
		if err == nil && i >= 0 && !seen[i] {
			seen[i] = true
			indexes = append(indexes, i)
		}
	}
	slices.Sort(indexes)
	var entries []resume.Entry
	for _, index := range indexes {
		prefix := fmt.Sprintf("edu[%d].", index)
		entry := resume.Entry{
			Title: values[prefix+"school"], Detail: values[prefix+"major"], Degree: values[prefix+"degree"],
			Start: values[prefix+"start"], End: values[prefix+"end"], Note: values[prefix+"gpa"],
		}
		if entry.Title != "" || entry.Detail != "" || entry.Degree != "" || entry.Start != "" || entry.End != "" || entry.Note != "" {
			entries = append(entries, entry)
		}
	}
	return entries
}

func linkEducation(doc *resume.Resume, entry resume.Entry) {
	for i := range doc.Education {
		education := &doc.Education[i]
		if education.Title != "" && (education.Title == entry.Detail || education.Title == entry.Title) {
			education.Items = append(education.Items, entry.Items...)
			return
		}
	}
	doc.Education = append(doc.Education, entry)
}

func splitPeriod(period string) (start, end string) {
	for _, separator := range []string{"–", "—", "~", "～", "至", " - "} {
		if before, after, ok := strings.Cut(period, separator); ok {
			return strings.TrimSpace(before), strings.TrimSpace(after)
		}
	}
	return strings.TrimSpace(period), ""
}

func renderItems(lines []Line) []resume.Item {
	var items []resume.Item
	for _, line := range lines {
		if line.Status != Deleted {
			items = append(items, resume.Item{ID: line.ID, Parts: markedParts(line)})
		}
	}
	return items
}

func markedParts(line Line) []resume.Part {
	letters := []rune(line.Text)
	var parts []resume.Part
	lastKey := ""
	start := 0
	for i := range letters {
		var marks []string
		for j, f := range line.Findings {
			if f.Start <= i && i < f.End {
				marks = append(marks, strconv.Itoa(j))
			}
		}
		key := ""
		if len(marks) != 0 {
			key = line.ID + "~" + strings.Join(marks, "~")
		}
		if i != 0 && key != lastKey {
			parts = append(parts, resume.Part{Text: string(letters[start:i]), ClaimID: lastKey})
			start = i
		}
		lastKey = key
	}
	return append(parts, resume.Part{Text: string(letters[start:]), ClaimID: lastKey})
}
