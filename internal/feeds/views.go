package feeds

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"strings"

	"cv/internal/store"
	"cv/internal/store/sqlitegen"
)

type Filter struct {
	Keyword      string `json:"keyword,omitempty"`
	JobType      string `json:"job_type,omitempty"`
	Cohort       string `json:"cohort,omitempty"`
	Degree       string `json:"degree,omitempty"`
	Ownership    string `json:"ownership,omitempty"`
	Industry     string `json:"industry,omitempty"`
	Location     string `json:"location,omitempty"`
	OnlyRelevant bool   `json:"only_relevant,omitempty"`
	State        string `json:"state,omitempty"`
	SourceID     int64  `json:"source_id,omitempty"`
	DateFrom     string `json:"date_from,omitempty"`
	DateTo       string `json:"date_to,omitempty"`
	Offset       int64  `json:"offset,omitempty"`
	Limit        int64  `json:"limit,omitempty"`
}

type Page struct {
	Items   []Post `json:"items"`
	HasMore bool   `json:"has_more"`
}

type Facet struct {
	Field string `json:"field"`
	Value string `json:"value"`
	Count int64  `json:"count"`
}

type Actions struct {
	Site   bool `json:"site,omitempty"`
	Agenda bool `json:"agenda,omitempty"`
	Rules  bool `json:"rules,omitempty"`
}

func (s *Service) Posts(ctx context.Context, f Filter) (Page, error) {
	if f.Limit <= 0 {
		f.Limit = 50
	}
	f.Limit = min(200, f.Limit)
	values := map[string]string{"job_type": f.JobType, "cohort": f.Cohort, "degree": f.Degree, "ownership": f.Ownership, "industry": f.Industry, "location": f.Location}
	for k, v := range values {
		if v == "" {
			delete(values, k)
		}
	}
	filters, _ := json.Marshal(values)
	input := sqlitegen.FeedPostsParams{Keyword: strings.TrimSpace(f.Keyword), SourceID: f.SourceID, State: f.State, DateFrom: f.DateFrom, DateTo: f.DateTo, Filters: string(filters), PageSize: f.Limit + 1, PageOffset: max(0, f.Offset)}
	if f.OnlyRelevant {
		input.OnlyRelevant = 1
	}
	out := Page{Items: []Post{}}
	err := s.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error {
		rows, err := sqlitegen.New(tx).FeedPosts(ctx, input)
		if err != nil {
			return err
		}
		out.HasMore = int64(len(rows)) > f.Limit
		for _, r := range rows[:min(int64(len(rows)), f.Limit)] {
			out.Items = append(out.Items, postView(r))
		}
		return nil
	})
	return out, err
}

func (s *Service) Post(ctx context.Context, id int64) (Post, error) {
	var post Post
	err := s.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error {
		r, err := sqlitegen.New(tx).FeedPost(ctx, id)
		post = postView(r)
		return err
	})
	return post, err
}

func (s *Service) Facets(ctx context.Context) ([]Facet, error) {
	out := []Facet{}
	err := s.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error {
		rows, err := sqlitegen.New(tx).FeedFacets(ctx)
		for _, r := range rows {
			out = append(out, Facet{r.Field, r.Value, r.Count})
		}
		return err
	})
	return out, err
}

func (s *Service) Sources(ctx context.Context) ([]Source, error) {
	out := []Source{}
	err := s.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error {
		rows, err := sqlitegen.New(tx).FeedSources(ctx)
		for _, r := range rows {
			out = append(out, sourceView(r))
		}
		return err
	})
	return out, err
}

func (s *Service) SetEnabled(ctx context.Context, id int64, on bool) error {
	return s.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		n, err := sqlitegen.New(tx).FeedSetEnabled(ctx, sqlitegen.FeedSetEnabledParams{ID: id, Enabled: on})
		if err == nil && n == 0 {
			return nil, errors.New("信息源不存在")
		}
		return []store.Change{{Table: "feed_sources", ID: id}}, err
	})
}

func (s *Service) RemoveSource(ctx context.Context, id int64) error {
	return s.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		q := sqlitegen.New(tx)
		expired, err := q.FeedExpireSourceCards(ctx, sqlitegen.FeedExpireSourceCardsParams{SourceID: id, NowMs: s.deps.Now().UnixMilli()})
		if err != nil {
			return nil, err
		}
		n, err := q.FeedRemoveSource(ctx, id)
		if err == nil && n == 0 {
			return nil, errors.New("信息源不存在")
		}
		changes := []store.Change{{Table: "feed_sources", ID: id}, {Table: "feed_posts"}}
		if expired > 0 {
			changes = append(changes, store.Change{Table: "proposals"})
		}
		return changes, err
	})
}
