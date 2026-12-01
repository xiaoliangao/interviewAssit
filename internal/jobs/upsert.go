package jobs

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"reflect"
	"strings"

	"cv/internal/store"
	"cv/internal/store/sqlitegen"
	"cv/internal/tasks"
)

func (s *Service) Upsert(ctx context.Context, postings []Posting) (UpsertResult, error) {
	result := UpsertResult{Added: []int64{}, Updated: []int64{}, Unchanged: []int64{}}
	if len(postings) == 0 {
		return result, nil
	}
	if s.queue == nil {
		return UpsertResult{}, errors.New("岗位打分任务队列尚未接入")
	}
	now := s.now()
	err := s.db.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		q := sqlitegen.New(tx)
		companies, err := q.JobsCompanies(ctx)
		if err != nil {
			return nil, err
		}
		aliases, err := readCustomAliases(companies)
		if err != nil {
			return nil, err
		}
		byName := make(map[string]sqlitegen.Company, len(companies))
		for _, company := range companies {
			byName[company.Name] = company
		}

		var changes []store.Change
		var rankIDs []int64
		rankSeen := make(map[int64]bool)
		watched := make(map[int64][]int64)
		for i, posting := range postings {
			p, err := preparePosting(posting)
			if err != nil {
				return nil, fmt.Errorf("第 %d 条岗位：%w", i+1, err)
			}
			company, exists := aliases[p.Company]
			if !exists {
				company, exists = byName[p.Company]
			}
			if !exists {
				company, err = q.JobsInsertCompany(ctx, sqlitegen.JobsInsertCompanyParams{
					Name: p.Company, Ats: optional(atsPlatform(p.Platform)), NowMs: now.UnixMilli(),
				})
				if err != nil {
					return nil, err
				}
				byName[company.Name] = company
				changes = append(changes, store.Change{Table: "companies", ID: company.ID})
			}
			write, err := upsertJob(ctx, q, company, p, now.UnixMilli())
			if err != nil {
				return nil, err
			}
			switch {
			case write.added:
				result.Added = append(result.Added, write.id)
				if company.StarredAt.Valid {
					watched[company.ID] = append(watched[company.ID], write.id)
				}
			case write.updated:
				result.Updated = append(result.Updated, write.id)
			default:
				result.Unchanged = append(result.Unchanged, write.id)
			}
			if write.changed {
				changes = append(changes, store.Change{Table: "jobs", ID: write.id})
			}
			if write.rank && !rankSeen[write.id] {
				rankSeen[write.id] = true
				rankIDs = append(rankIDs, write.id)
			}
		}
		if len(rankIDs) == 0 {
			return changes, nil
		}
		raw, _ := json.Marshal(RankParams{JobIDs: rankIDs})
		task, err := s.queue.EnqueueTx(ctx, tx, tasks.Spec{Kind: RankTask, Params: raw})
		if err != nil {
			return nil, err
		}
		changes = append(changes, store.Change{Table: "tasks", ID: task.ID})
		for _, company := range companies {
			if ids := watched[company.ID]; len(ids) > 0 {
				change, err := mergeWatch(ctx, q, company.ID, company.Name, task.ID, now, "new", ids)
				if err != nil {
					return nil, err
				}
				if change.ID != 0 {
					changes = append(changes, change)
				}
			}
		}
		return changes, nil
	})
	if err != nil {
		return UpsertResult{}, err
	}
	return result, nil
}

func preparePosting(p Posting) (Posting, error) {
	p.Platform = strings.ToLower(strings.TrimSpace(p.Platform))
	p.ExternalID = strings.TrimSpace(p.ExternalID)
	p.URL = strings.TrimSpace(p.URL)
	p.Company = NormalizeCompany(p.Company)
	p.Title = strings.TrimSpace(p.Title)
	p.City = strings.TrimSpace(p.City)
	p.Category = strings.TrimSpace(p.Category)
	if p.Company == "" || p.Title == "" || p.Platform == "" {
		return p, errors.New("岗位需要平台、公司和标题")
	}
	if p.URL != "" {
		identity, err := normalizeURL(p.URL)
		if err != nil {
			return p, err
		}
		if p.ExternalID == "" {
			p.ExternalID = identity
		}
	}
	if p.ExternalID == "" {
		return p, errors.New("岗位需要平台岗位编号或链接")
	}
	if p.Category == "" {
		p.Category = Category(p.Title)
	}
	if p.Detail == "" {
		p.Detail = Full
	}
	if p.Source == "" && p.Platform == PlatformManual {
		p.Source = FromManual
	}
	return p, nil
}

type jobWrite struct {
	id      int64
	added   bool
	updated bool
	changed bool
	rank    bool
}

func upsertJob(ctx context.Context, q *sqlitegen.Queries, company sqlitegen.Company, p Posting, now int64) (jobWrite, error) {
	old, err := q.JobsByIdentity(ctx, sqlitegen.JobsByIdentityParams{Platform: p.Platform, ExternalID: p.ExternalID})
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return jobWrite{}, err
	}
	fields := sql.NullString{}
	if p.Fields != nil {
		raw, err := json.Marshal(p.Fields)
		if err != nil {
			return jobWrite{}, fmt.Errorf("岗位结构化字段无效：%w", err)
		}
		fields = optional(string(raw))
	}
	url := optional(p.URL)
	jd, city, kind := optional(p.JD), optional(p.City), optional(string(p.JobType))
	deadline := sql.NullInt64{Int64: p.Deadline, Valid: p.Deadline != 0}
	if old.ID == 0 {
		id, err := q.JobsInsert(ctx, sqlitegen.JobsInsertParams{
			Platform: p.Platform, ExternalID: p.ExternalID, Url: url, CompanyID: company.ID,
			Title: p.Title, City: city, JobType: kind, JdText: jd, PageFields: fields,
			DedupeKey: dedupeKey(company.Name, p.Title, p.City), NowMs: now, Source: string(p.Source),
			SourceRef: optional(p.SourceRef), Detail: string(p.Detail), Deadline: deadline, Category: optional(p.Category),
		})
		return jobWrite{id: id, added: true, changed: true, rank: true}, err
	}
	if p.Detail == Summary && old.Detail == string(Full) {
		// 列表页可能只提供部分字段，已读到的详情要留给打分。
		p.Detail, jd, fields = Full, old.JdText, old.PageFields
		if !city.Valid {
			city = old.City
		}
		if !kind.Valid {
			kind = old.JobType
		}
		if !deadline.Valid {
			deadline = old.Deadline
		}
	}
	if !url.Valid {
		url = old.Url
	}
	same, err := samePageFields(old.PageFields, fields)
	if err != nil {
		return jobWrite{}, fmt.Errorf("岗位 %d 的页面字段无效：%w", old.ID, err)
	}
	jdChanged := jd != old.JdText || !same
	ref, category := optional(p.SourceRef), optional(p.Category)
	key := dedupeKey(company.Name, p.Title, city.String)
	updated := old.Title != p.Title || jdChanged || old.City != city || old.Deadline != deadline
	rank := updated || old.Detail != string(p.Detail) ||
		old.CompanyID != company.ID || old.JobType != kind || old.Category != category
	changed := rank || old.Url != url || old.Source != string(p.Source) || old.SourceRef != ref || old.DedupeKey != key
	if !changed {
		count, err := q.JobsRefreshFetch(ctx, sqlitegen.JobsRefreshFetchParams{ID: old.ID, NowMs: now})
		return jobWrite{id: old.ID, changed: count != 0}, err
	}
	err = q.JobsUpdate(ctx, sqlitegen.JobsUpdateParams{
		ID: old.ID, Url: url, CompanyID: company.ID, Title: p.Title, City: city, JobType: kind,
		DedupeKey: key, NowMs: now, Source: string(p.Source), SourceRef: ref,
		Detail: string(p.Detail), Deadline: deadline, Category: category,
	})
	if err != nil {
		return jobWrite{}, err
	}
	if jdChanged {
		if err := q.JobsUpdateJD(ctx, sqlitegen.JobsUpdateJDParams{ID: old.ID, JdText: jd, PageFields: fields}); err != nil {
			return jobWrite{}, err
		}
	}
	return jobWrite{id: old.ID, updated: updated, changed: true, rank: rank}, nil
}

func samePageFields(old, current sql.NullString) (bool, error) {
	if old == current || !old.Valid || !current.Valid {
		return old == current, nil
	}
	var before, after any
	if err := json.Unmarshal([]byte(old.String), &before); err != nil {
		return false, err
	}
	if err := json.Unmarshal([]byte(current.String), &after); err != nil {
		return false, err
	}
	return reflect.DeepEqual(before, after), nil
}

func (s *Service) AddManual(ctx context.Context, p Posting) (int64, error) {
	p.Platform, p.Source, p.SourceRef = PlatformManual, FromManual, ""
	if strings.TrimSpace(p.URL) == "" {
		p.ExternalID = rand.Text()
	}
	if p.Detail == "" {
		p.Detail = Full
	}
	result, err := s.Upsert(ctx, []Posting{p})
	if err != nil {
		return 0, err
	}
	for _, ids := range [][]int64{result.Added, result.Updated, result.Unchanged} {
		if len(ids) != 0 {
			return ids[0], nil
		}
	}
	return 0, sql.ErrNoRows
}

func atsPlatform(platform string) string {
	switch platform {
	case PlatformFeishu, PlatformMoka, PlatformBeisen:
		return platform
	default:
		return ""
	}
}
