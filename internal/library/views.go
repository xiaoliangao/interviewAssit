package library

import (
	"context"
	"database/sql"
	"errors"
	"slices"
	"strings"

	"cv/internal/followup"
	"cv/internal/llm/redact"
	"cv/internal/store/sqlitegen"
)

type QuestionGroup struct {
	Kind  string `json:"kind"`
	Label string `json:"label"`
	Count int    `json:"count"`
}

func questionDetails(ctx context.Context, q *sqlitegen.Queries, d QuestionDetail, rawSources string,
	appID int64, allowedClaims map[int64]bool,
) (QuestionDetail, error) {
	links, err := decodeQuestionSources(rawSources)
	if err != nil {
		return QuestionDetail{}, err
	}
	d.SourceInfo = make([]QuestionSource, 0)
	for _, item := range links {
		link, site, err := sourceURL(item.URL)
		if err != nil || slices.Contains(d.Sources, link) {
			continue
		}
		source := QuestionSource{Origin: d.Origin, URL: link, Site: site, Title: site, At: &d.LastSeenAt}
		if item.CitationID != 0 {
			citation, err := q.LibraryAnswerSource(ctx, sqlitegen.LibraryAnswerSourceParams{ID: item.CitationID, Url: link})
			switch {
			case err == nil:
				source.At = &citation.CreatedAt
				source.Summary = oneSentence(redact.MaskForLog(citation.Excerpt))
				if citation.Title.String != "" {
					source.Title = citation.Title.String
				}
			case !errors.Is(err, sql.ErrNoRows):
				return QuestionDetail{}, err
			}
		}
		if d.LatestSourceAt == nil || *source.At > *d.LatestSourceAt {
			d.LatestSourceAt = source.At
		}
		d.Sources = append(d.Sources, link)
		d.SourceInfo = append(d.SourceInfo, source)
	}
	notes, err := q.LibraryQuestionNotes(ctx, sqlitegen.LibraryQuestionNotesParams{
		QuestionID: d.ID, ApplicationID: appID,
	})
	if err != nil {
		return QuestionDetail{}, err
	}
	d.MentionedNotes = len(notes)
	for _, n := range notes {
		at := n.CreatedAt
		if n.PublishedAt.Valid {
			at = n.PublishedAt.Int64
		}
		if d.LatestSourceAt == nil || at > *d.LatestSourceAt {
			d.LatestSourceAt = &at
		}
		source := QuestionSource{
			Origin: n.Origin, Site: n.Site, Summary: n.Summary, NoteID: n.ID, At: &at,
			ApplicationID: milliseconds(n.ApplicationID),
		}
		if n.Origin == "public" {
			source.URL = n.Url
			source.Title = n.Company + " · " + n.Role + "面经"
			if !slices.Contains(d.Sources, n.Url) {
				d.Sources = append(d.Sources, n.Url)
			}
		} else {
			source.Title = "个人面经"
		}
		d.SourceInfo = append(d.SourceInfo, source)
	}
	if d.Weak {
		d.WeakReason = "模拟面试中，这道题的回答被标记为含糊。"
	}
	claims, err := q.LibraryQuestionClaims(ctx, d.ID)
	if err != nil {
		return QuestionDetail{}, err
	}
	d.ClaimInfo = make([]ClaimLink, 0)
	for _, c := range claims {
		if allowedClaims != nil && !allowedClaims[c.ID] {
			continue
		}
		title := c.Title
		if title == "" {
			title = c.ExperienceTitle
		}
		d.Claims = append(d.Claims, c.Code)
		d.ClaimInfo = append(d.ClaimInfo, ClaimLink{
			ID: c.ID, Code: c.Code, Title: title, ExperienceID: c.ExperienceID, ExperienceTitle: c.ExperienceTitle,
			ExperienceOrg: c.ExperienceOrg, ExperienceKind: c.ExperienceKind, ResumeUses: c.ResumeUses,
		})
	}
	return d, nil
}

func rowDetails(ctx context.Context, q *sqlitegen.Queries, row sqlitegen.Question) (QuestionDetail, error) {
	return questionDetails(ctx, q, QuestionDetail{
		Question: followup.Question{
			ID: row.ID, Kind: row.Kind, Origin: row.Origin, Text: row.Text, Answer: row.Answer.String,
			Mentions: int(row.Mentions), Weak: row.WeakAt.Valid,
		},
		CompanyID: milliseconds(row.CompanyID), Role: row.Role.String,
		LastSeenAt: row.LastSeenAt, WeakAt: milliseconds(row.WeakAt),
	}, row.Sources, 0, nil)
}

func (s *Service) Question(ctx context.Context, id int64) (QuestionDetail, error) {
	var detail QuestionDetail
	err := s.read(ctx, func(q *sqlitegen.Queries) error {
		row, err := loadQuestion(ctx, q, id)
		if err != nil {
			return err
		}
		detail, err = rowDetails(ctx, q, row)
		return err
	})
	return detail, err
}

func (s *Service) ListQuestions(ctx context.Context, filter QuestionFilter) ([]QuestionDetail, error) {
	if filter.Kind != "" && !validKind(filter.Kind) {
		return nil, errors.New("题目分类无效")
	}
	limit := filter.Limit
	if limit <= 0 {
		limit = 50
	}
	result := make([]QuestionDetail, 0)
	err := s.read(ctx, func(q *sqlitegen.Queries) error {
		rows, err := q.LibraryQuestions(ctx, sqlitegen.LibraryQuestionsParams{
			Kind: filter.Kind, Search: strings.TrimSpace(filter.Search), MaxRows: int64(min(limit, 100)),
			SkipRows: int64(max(0, filter.Offset)),
		})
		if err != nil {
			return err
		}
		for _, row := range rows {
			d, err := rowDetails(ctx, q, row)
			if err != nil {
				return err
			}
			result = append(result, d)
		}
		return nil
	})
	return result, err
}

func groups(counts map[string]int) []QuestionGroup {
	return []QuestionGroup{
		{Kind: "project", Label: "项目追问", Count: counts["project"]},
		{Kind: "basics", Label: "基础知识", Count: counts["basics"]},
		{Kind: "coding", Label: "手写代码", Count: counts["coding"]},
		{Kind: "hr", Label: "HR", Count: counts["hr"]},
	}
}

func (s *Service) QuestionGroups(ctx context.Context) ([]QuestionGroup, error) {
	counts := make(map[string]int)
	err := s.read(ctx, func(q *sqlitegen.Queries) error {
		rows, err := q.LibraryAllQuestionGroups(ctx)
		for _, row := range rows {
			counts[row.Kind] = int(row.Total)
		}
		return err
	})
	return groups(counts), err
}

func applicationQuestionArgs(app sqlitegen.LibraryApplicationRow, appID int64, limit int64) sqlitegen.LibraryApplicationQuestionsParams {
	return sqlitegen.LibraryApplicationQuestionsParams{
		ApplicationID: idValue(appID), CompanyID: app.CompanyID, Role: app.Role, MaxRows: limit,
	}
}

func applicationDetails(ctx context.Context, q *sqlitegen.Queries, app sqlitegen.LibraryApplicationRow, limit int64,
) ([]QuestionDetail, error) {
	rows, err := q.LibraryApplicationQuestions(ctx, applicationQuestionArgs(app, app.ID, limit))
	if err != nil {
		return nil, err
	}
	var allowedClaims map[int64]bool
	if app.ResumeVersionID.Valid {
		allowedClaims = make(map[int64]bool)
		claims, err := q.LibraryClaimContext(ctx, app.ResumeVersionID.Int64)
		if err != nil {
			return nil, err
		}
		for _, c := range claims {
			allowedClaims[c.ID] = true
		}
	}
	result := make([]QuestionDetail, 0, len(rows))
	for _, row := range rows {
		d, err := questionDetails(ctx, q, QuestionDetail{
			Question: followup.Question{
				ID: row.ID, Kind: row.Kind, Origin: row.Origin, Text: row.Text, Answer: row.Answer.String,
				Mentions: int(row.ScopedMentions), Weak: row.WeakAt.Valid,
			},
			CompanyID: milliseconds(row.CompanyID), Role: row.Role.String,
			LastSeenAt: row.LastSeenAt, WeakAt: milliseconds(row.WeakAt),
		}, row.Sources, app.ID, allowedClaims)
		if err != nil {
			return nil, err
		}
		result = append(result, d)
	}
	return result, nil
}

func (s *Service) Questions(ctx context.Context, appID int64, limit int) ([]followup.Question, error) {
	questions := make([]followup.Question, 0)
	if limit <= 0 {
		limit = -1
	}
	err := s.read(ctx, func(q *sqlitegen.Queries) error {
		app, err := application(ctx, q, appID)
		if err != nil {
			return err
		}
		rows, err := applicationDetails(ctx, q, app, int64(limit))
		for _, row := range rows {
			questions = append(questions, row.Question)
		}
		return err
	})
	return questions, err
}
