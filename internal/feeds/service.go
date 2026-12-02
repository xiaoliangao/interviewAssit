// Package feeds 把校招公告留在本机，涉及官网、日程或规则的动作交由用户确认。
package feeds

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"slices"
	"strings"
	"sync"
	"time"

	"cv/internal/applications"
	"cv/internal/browser/collect"
	"cv/internal/core/proposals"
	"cv/internal/progress"
	"cv/internal/store"
	"cv/internal/store/sqlitegen"
	"cv/internal/tasks"
)

const CheckTask = "feeds.check"
const CardKind = "feeds.campus"

type Deps struct {
	DB           *store.DB
	Web          reader
	Queue        *tasks.Queue
	Cards        *proposals.Service
	Collect      *collect.Service
	Agenda       *progress.Service
	Applications *applications.Service
	Criteria     func(context.Context) (Criteria, error)
	Now          func() time.Time
}

type Service struct {
	deps    Deps
	checkMu sync.Mutex
}

func New(deps Deps) *Service {
	if deps.Now == nil {
		deps.Now = time.Now
	}
	return &Service{deps: deps}
}

func (s *Service) Register(ctx context.Context, scheduled bool) error {
	s.deps.Queue.RegisterWith(CheckTask, s.check, tasks.TaskOptions{Network: true})
	if err := s.deps.Cards.Register(CardKind, s.handler()); err != nil {
		return err
	}
	if !scheduled {
		return nil
	}
	now := s.deps.Now()
	return s.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		q := sqlitegen.New(tx)
		for _, h := range []int{0, 6, 12, 18} {
			err := q.FeedEnsureSchedule(ctx, sqlitegen.FeedEnsureScheduleParams{Rule: fmt.Sprintf("daily %02d:00", h), CreatedAt: now.UnixMilli(), NowMs: now.UnixMilli()})
			if err != nil {
				return nil, err
			}
		}
		return nil, nil
	})
}

func (s *Service) CheckNow(ctx context.Context) (int64, error) {
	task, err := s.deps.Queue.Enqueue(ctx, tasks.Spec{Kind: CheckTask})
	return task.ID, err
}

func (s *Service) check(ctx context.Context, task tasks.Task) error {
	s.checkMu.Lock()
	defer s.checkMu.Unlock()
	sources, err := s.Sources(ctx)
	if err != nil {
		return err
	}
	now := s.deps.Now()
	slot := time.Date(now.Year(), now.Month(), now.Day(), now.Hour()/6*6, 0, 0, 0, now.Location()).UnixMilli()
	for _, src := range sources {
		if !src.Enabled || (task.ScheduleID.Valid && src.CheckedAt >= slot) {
			continue
		}
		if err := ctx.Err(); err != nil {
			return err
		}
		err = s.checkSource(ctx, src, task.ID)
		if err != nil {
			if ctx.Err() != nil {
				return ctx.Err()
			}
			failure := err.Error()
			if err := s.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
				return []store.Change{{Table: "feed_sources", ID: src.ID}}, sqlitegen.New(tx).FeedError(ctx, sqlitegen.FeedErrorParams{ID: src.ID, CheckedAt: s.deps.Now().UnixMilli(), LastError: failure})
			}); err != nil {
				return err
			}
		}
	}
	return nil
}

func (s *Service) checkSource(ctx context.Context, src Source, taskID int64) error {
	data, err := downloadRSS(ctx, s.deps.Web, src)
	if err != nil {
		return err
	}
	c, err := s.criteria(ctx, src, data)
	if err != nil {
		return err
	}
	return s.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		r, err := sqlitegen.New(tx).FeedSource(ctx, src.ID)
		if errors.Is(err, sql.ErrNoRows) {
			return nil, nil
		}
		if err != nil {
			return nil, err
		}
		if !r.Enabled || r.Version != src.Version {
			return nil, nil
		}
		return s.save(ctx, tx, r, data, c, taskID)
	})
}

// 即使返回 304，已入库的校招条目也要随登记资料和当天日期重新判断。
func (s *Service) criteria(ctx context.Context, src Source, data snapshot) (*Criteria, error) {
	if !src.hasCampus && !slices.ContainsFunc(data.entries, func(e Entry) bool { return e.Source != nil }) {
		return nil, nil
	}
	c, err := s.deps.Criteria(ctx)
	return &c, err
}

func (s *Service) AddSource(ctx context.Context, raw string) (Source, error) {
	raw = strings.TrimSpace(raw)
	data, err := downloadRSS(ctx, s.deps.Web, Source{URL: raw})
	if err != nil {
		return Source{}, err
	}
	c, err := s.criteria(ctx, Source{}, data)
	if err != nil {
		return Source{}, err
	}
	var result Source
	err = s.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		q := sqlitegen.New(tx)
		src, err := q.FeedAddSource(ctx, sqlitegen.FeedAddSourceParams{Name: first(data.name, "RSS / Atom 订阅"), Url: raw})
		if err != nil {
			return nil, fmt.Errorf("无法添加订阅，请检查地址是否已存在：%w", err)
		}
		ch, err := s.save(ctx, tx, src, data, c, 0)
		if err != nil {
			return nil, err
		}
		src, err = q.FeedSource(ctx, src.ID)
		result = sourceView(src)
		return ch, err
	})
	return result, err
}

func (s *Service) save(ctx context.Context, tx *sql.Tx, src sqlitegen.FeedSource, data snapshot, c *Criteria, taskID int64) ([]store.Change, error) {
	q := sqlitegen.New(tx)
	now := s.deps.Now()
	key := ""
	if c != nil {
		key = hash(c) + now.Format(time.DateOnly)
	}
	changes := []store.Change{{Table: "feed_sources", ID: src.ID}}
	if len(data.entries) > 0 || key != src.MatchKey {
		rows, err := q.FeedSourcePosts(ctx, src.ID)
		if err != nil {
			return nil, err
		}
		previous := make(map[string]string, len(rows))
		for _, r := range rows {
			if r.CampusSource.Valid && c != nil && key != src.MatchKey {
				if err := refreshStoredPost(ctx, q, r, *c, now); err != nil {
					return nil, err
				}
			}
			previous[r.ExternalID] = r.ContentHash
		}
		for _, e := range data.entries {
			sum := hash(e)
			if sum == previous[e.ExternalID] {
				continue
			}
			in := e.params()
			in.ContentHash, in.SourceID, in.NowMs = sum, src.ID, now.UnixMilli()
			in.State = "new"
			in.Relevance, in.Reason = "unknown", "订阅条目缺少结构化招聘条件，相关性未知。"
			if e.Source != nil {
				if src.MatchKey == "" && (e.UpdateDate < now.AddDate(0, 0, -2).Format(time.DateOnly) || e.UpdateDate > now.Format(time.DateOnly)) {
					in.State = "seen"
				}
				in.Relevance, in.Reason = match(e, *c, now)
			}
			id, err := q.FeedUpsert(ctx, in)
			if err != nil {
				return nil, err
			}
			if err := setFacets(ctx, q, id, e); err != nil {
				return nil, err
			}
		}
		changes = append(changes, store.Change{Table: "feed_posts"})
	}
	if c != nil && taskID > 0 {
		id, err := s.issueCard(ctx, tx, src.ID, taskID)
		if err != nil {
			return nil, err
		}
		if id > 0 {
			changes = append(changes, store.Change{Table: "proposals", ID: id})
		}
	}
	err := q.FeedChecked(ctx, sqlitegen.FeedCheckedParams{ID: src.ID, CheckedAt: now.UnixMilli(), Version: data.version, Etag: data.etag, LastModified: data.modified, MatchKey: key})
	return changes, err
}

func refreshStoredPost(ctx context.Context, q *sqlitegen.Queries, row sqlitegen.FeedPost, c Criteria, now time.Time) error {
	rel, reason := match(postView(row).Entry, c, now)
	if rel == row.Relevance && reason == row.Reason {
		return nil
	}
	// 筛选条件变化时保留公告的变动时间和用户的处理记录。
	return q.FeedRefreshPost(ctx, sqlitegen.FeedRefreshPostParams{
		ID: row.ID, Relevance: rel, Reason: reason, NowMs: now.UnixMilli(),
	})
}

func setFacets(ctx context.Context, q *sqlitegen.Queries, id int64, e Entry) error {
	if err := q.FeedClearFacets(ctx, id); err != nil {
		return err
	}
	for k, v := range map[string]string{"job_type": e.JobType, "cohort": e.Cohort, "degree": e.Degree, "ownership": e.Ownership, "industry": e.Industry, "location": e.Location} {
		for _, word := range parts(v) {
			if err := q.FeedAddFacet(ctx, sqlitegen.FeedAddFacetParams{PostID: id, Field: k, Value: word}); err != nil {
				return err
			}
		}
	}
	return nil
}
