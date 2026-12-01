package library

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"slices"
	"strconv"
	"strings"

	"cv/internal/followup"
	"cv/internal/store"
	"cv/internal/store/sqlitegen"
)

const (
	OriginNotes  = "mianjing"
	OriginAnswer = "qa"
	OriginManual = "manual"
)

type QuestionInput struct {
	ApplicationID int64    `json:"application_id,omitempty"`
	Kind          string   `json:"kind"`
	Text          string   `json:"text"`
	Answer        string   `json:"answer"`
	Sources       []string `json:"sources"`
	Claims        []string `json:"claims,omitempty"`
}

type QuestionFilter struct {
	Kind   string `json:"kind,omitempty"`
	Search string `json:"search,omitempty"`
	Limit  int    `json:"limit,omitempty"`
	Offset int    `json:"offset,omitempty"`
}

type ClaimLink struct {
	ID              int64  `json:"id"`
	Code            string `json:"code"`
	Title           string `json:"title"`
	ExperienceID    int64  `json:"experience_id"`
	ExperienceTitle string `json:"experience_title"`
	ExperienceOrg   string `json:"experience_org,omitempty"`
	ExperienceKind  string `json:"experience_kind"`
	ResumeUses      int64  `json:"resume_uses"`
}

type QuestionSource struct {
	Origin        string `json:"origin"`
	URL           string `json:"url,omitempty"`
	Site          string `json:"site,omitempty"`
	Title         string `json:"title,omitempty"`
	Summary       string `json:"summary,omitempty"`
	NoteID        int64  `json:"note_id,omitempty"`
	ApplicationID *int64 `json:"application_id,omitempty"`
	At            *int64 `json:"at,omitempty"`
}

type QuestionDetail struct {
	followup.Question
	CompanyID      *int64           `json:"company_id,omitempty"`
	Role           string           `json:"role,omitempty"`
	LastSeenAt     int64            `json:"last_seen_at"`
	MentionedNotes int              `json:"mentioned_notes"`
	LatestSourceAt *int64           `json:"latest_source_at,omitempty"`
	WeakReason     string           `json:"weak_reason,omitempty"`
	WeakAt         *int64           `json:"weak_at,omitempty"`
	SourceInfo     []QuestionSource `json:"source_details"`
	ClaimInfo      []ClaimLink      `json:"claim_details"`
}

type AnswerInput struct {
	ConversationID int64   `json:"conversation_id"`
	TurnTaskID     int64   `json:"turn_task_id"`
	CitationIDs    []int64 `json:"citation_ids"`
	Kind           string  `json:"kind"`
	Text           string  `json:"text"`
	Answer         string  `json:"answer"`
	DedupeKey      string  `json:"-"`
}

func validKind(kind string) bool {
	switch kind {
	case "project", "basics", "coding", "hr":
		return true
	default:
		return false
	}
}

func sourceURL(raw string) (string, string, error) {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || u.User != nil || u.Hostname() == "" || (u.Scheme != "http" && u.Scheme != "https") {
		return "", "", errors.New("出处须为有效的 HTTP 或 HTTPS 链接")
	}
	return u.String(), strings.ToLower(u.Hostname()), nil
}

func questionURLs(raw []string) ([]string, error) {
	urls := make([]string, 0, len(raw))
	for _, item := range raw {
		link, _, err := sourceURL(item)
		if err != nil {
			return nil, err
		}
		if !slices.Contains(urls, link) {
			urls = append(urls, link)
		}
	}
	return urls, nil
}

func cleanQuestion(in QuestionInput) (QuestionInput, error) {
	in.Text = strings.TrimSpace(in.Text)
	in.Answer = strings.TrimSpace(in.Answer)
	if !validKind(in.Kind) || in.Text == "" {
		return QuestionInput{}, errors.New("请填写题目并选择有效的分类")
	}
	var err error
	in.Sources, err = questionURLs(in.Sources)
	return in, err
}

type questionSourceRef struct {
	URL        string `json:"url"`
	CitationID int64  `json:"citation_id"`
}

func encodeQuestionSources(links []string, citations map[string]int64) (string, error) {
	sources := make([]any, 0, len(links))
	for _, link := range links {
		if id := citations[link]; id != 0 {
			sources = append(sources, questionSourceRef{URL: link, CitationID: id})
		} else {
			sources = append(sources, link)
		}
	}
	raw, err := json.Marshal(sources)
	return string(raw), err
}

func decodeQuestionSources(raw string) ([]questionSourceRef, error) {
	var entries []json.RawMessage
	if err := json.Unmarshal([]byte(raw), &entries); err != nil {
		return nil, err
	}
	sources := make([]questionSourceRef, 0, len(entries))
	for _, entry := range entries {
		var source questionSourceRef
		if err := json.Unmarshal(entry, &source.URL); err != nil {
			if err := json.Unmarshal(entry, &source); err != nil {
				return nil, err
			}
		}
		sources = append(sources, source)
	}
	return sources, nil
}

func insertQuestion(ctx context.Context, q *sqlitegen.Queries, in QuestionInput, origin string,
	app sqlitegen.LibraryApplicationRow, now int64, citations map[string]int64,
) (int64, error) {
	raw, err := encodeQuestionSources(in.Sources, citations)
	if err != nil {
		return 0, err
	}
	return q.LibraryInsertQuestion(ctx, sqlitegen.LibraryInsertQuestionParams{
		CompanyID: idValue(app.CompanyID), Role: nullable(app.Role), Kind: in.Kind, Text: in.Text,
		Origin: origin, Answer: nullable(in.Answer), Sources: raw, NowMs: now,
	})
}

func (s *Service) AddQuestion(ctx context.Context, input QuestionInput) (int64, error) {
	in, err := cleanQuestion(input)
	if err != nil {
		return 0, err
	}
	var id int64
	err = s.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		q := sqlitegen.New(tx)
		var app sqlitegen.LibraryApplicationRow
		if in.ApplicationID != 0 {
			var err error
			app, err = application(ctx, q, in.ApplicationID)
			if err != nil {
				return nil, err
			}
		}
		var err error
		id, err = insertQuestion(ctx, q, in, OriginManual, app, s.deps.Now().UnixMilli(), nil)
		if err != nil {
			return nil, err
		}
		return []store.Change{{Table: "questions", ID: id}}, linkClaims(ctx, q, id, in.Claims)
	})
	return id, err
}

func (s *Service) UpdateQuestion(ctx context.Context, id int64, input QuestionInput) error {
	in, err := cleanQuestion(input)
	if err != nil {
		return err
	}
	return s.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		q := sqlitegen.New(tx)
		row, err := loadQuestion(ctx, q, id)
		if err != nil {
			return nil, err
		}
		old, err := decodeQuestionSources(row.Sources)
		if err != nil {
			return nil, err
		}
		refs := make(map[string]int64)
		for _, item := range old {
			refs[item.URL] = item.CitationID
		}
		raw, err := encodeQuestionSources(in.Sources, refs)
		if err != nil {
			return nil, err
		}
		if err := q.LibraryUpdateQuestion(ctx, sqlitegen.LibraryUpdateQuestionParams{
			ID: id, Kind: in.Kind, Text: in.Text, Answer: nullable(in.Answer),
			Sources: raw, UpdatedAt: s.deps.Now().UnixMilli(),
		}); err != nil {
			return nil, err
		}
		if in.Claims != nil {
			if err := q.LibraryClearClaims(ctx, id); err != nil {
				return nil, err
			}
			if err := linkClaims(ctx, q, id, in.Claims); err != nil {
				return nil, err
			}
		}
		return []store.Change{{Table: "questions", ID: id}}, nil
	})
}

func (s *Service) DeleteQuestion(ctx context.Context, id int64) error {
	return s.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		count, err := sqlitegen.New(tx).LibraryDeleteQuestion(ctx, id)
		if err != nil || count == 0 {
			return nil, err
		}
		return []store.Change{{Table: "questions", ID: id}}, nil
	})
}

func (s *Service) MarkWeak(ctx context.Context, questionIDs []int64) error {
	if len(questionIDs) == 0 {
		return nil
	}
	now := s.deps.Now().UnixMilli()
	return s.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		q := sqlitegen.New(tx)
		var changes []store.Change
		for _, id := range questionIDs {
			n, err := q.LibraryMarkQuestionWeak(ctx, sqlitegen.LibraryMarkQuestionWeakParams{
				ID: id, WeakAt: idValue(now), UpdatedAt: now,
			})
			if err != nil {
				return nil, err
			}
			if n > 0 {
				changes = append(changes, store.Change{Table: "questions", ID: id})
			}
		}
		return changes, nil
	})
}

func loadQuestion(ctx context.Context, q *sqlitegen.Queries, id int64) (sqlitegen.Question, error) {
	row, err := q.LibraryQuestion(ctx, id)
	if errors.Is(err, sql.ErrNoRows) {
		err = errors.New("找不到该题目")
	}
	return row, err
}

func linkClaims(ctx context.Context, q *sqlitegen.Queries, questionID int64, codes []string) error {
	for _, code := range codes {
		if err := q.LibraryLinkClaim(ctx, sqlitegen.LibraryLinkClaimParams{QuestionID: questionID, Code: code}); err != nil {
			return err
		}
	}
	return nil
}

func (s *Service) AddAnswer(ctx context.Context, input AnswerInput) (int64, error) {
	in, err := cleanQuestion(QuestionInput{Kind: input.Kind, Text: input.Text, Answer: input.Answer})
	if err != nil {
		return 0, err
	}
	if input.ConversationID <= 0 || input.TurnTaskID <= 0 || in.Answer == "" || len(input.CitationIDs) == 0 || len(input.CitationIDs) > 20 {
		return 0, errors.New("请填写答案要点并选择本轮读过的网页出处")
	}
	ids := slices.Clone(input.CitationIDs)
	slices.Sort(ids)
	ids = slices.Compact(ids)
	rawIDs, err := json.Marshal(ids)
	if err != nil {
		return 0, err
	}
	marker := ""
	if input.DedupeKey != "" {
		marker = fmt.Sprintf("library.answer.%x", sha256.Sum256([]byte(input.DedupeKey)))
	}
	now := s.deps.Now().UnixMilli()
	var id int64
	err = s.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		q := sqlitegen.New(tx)
		citations, err := q.LibraryAnswerCitations(ctx, sqlitegen.LibraryAnswerCitationsParams{
			ConversationID: idValue(input.ConversationID), TaskID: idValue(input.TurnTaskID), Ids: string(rawIDs),
		})
		if err != nil {
			return nil, err
		}
		if len(citations) != len(ids) {
			return nil, errors.New("出处须来自本轮读过的网页")
		}
		if marker != "" {
			value, err := q.LibraryMarker(ctx, marker)
			if err == nil {
				id, err = strconv.ParseInt(value, 10, 64)
				return nil, err
			}
			if !errors.Is(err, sql.ErrNoRows) {
				return nil, err
			}
		}
		refs := make(map[string]int64)
		for _, citation := range citations {
			link, _, err := sourceURL(citation.Url)
			if err != nil {
				return nil, err
			}
			if refs[link] == 0 {
				in.Sources = append(in.Sources, link)
				refs[link] = citation.ID
			}
		}
		id, err = insertQuestion(ctx, q, in, OriginAnswer, sqlitegen.LibraryApplicationRow{}, now, refs)
		if err != nil {
			return nil, err
		}
		if marker != "" {
			if err := q.LibrarySetMarker(ctx, sqlitegen.LibrarySetMarkerParams{
				Key: marker, Value: strconv.FormatInt(id, 10), UpdatedAt: now,
			}); err != nil {
				return nil, err
			}
		}
		return []store.Change{{Table: "questions", ID: id}}, nil
	})
	return id, err
}
