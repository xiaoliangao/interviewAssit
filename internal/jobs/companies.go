package jobs

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"slices"
	"strings"

	"cv/internal/store"
	"cv/internal/store/sqlitegen"
)

type Company struct {
	ID         int64    `json:"id"`
	Name       string   `json:"name"`
	ATS        string   `json:"ats,omitempty"`
	CareersURL string   `json:"careers_url,omitempty"`
	Aliases    []string `json:"aliases"`
	StarredAt  *int64   `json:"starred_at"`
}

func decodeAliases(raw string) ([]string, error) {
	aliases := []string{}
	if err := json.Unmarshal([]byte(raw), &aliases); err != nil {
		return nil, errors.New("公司别名须为字符串数组")
	}
	if aliases == nil {
		aliases = []string{}
	}
	return aliases, nil
}

func (s *Service) Companies(ctx context.Context) ([]Company, error) {
	result := []Company{}
	err := s.db.ReadTx(ctx, func(tx *sql.Tx) error {
		rows, err := sqlitegen.New(tx).JobsCompanies(ctx)
		if err != nil {
			return err
		}
		for _, row := range rows {
			aliases, err := decodeAliases(row.Aliases)
			if err != nil {
				return err
			}
			result = append(result, Company{
				ID: row.ID, Name: row.Name, ATS: row.Ats.String, CareersURL: row.CareersUrl.String,
				Aliases: aliases, StarredAt: msPtr(row.StarredAt),
			})
		}
		return nil
	})
	return result, err
}

func (s *Service) SetCompanyAliases(ctx context.Context, id int64, aliases []string) error {
	now := s.now().UnixMilli()
	return s.db.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		q := sqlitegen.New(tx)
		company, err := q.JobsCompanyByID(ctx, id)
		if err != nil {
			return nil, err
		}
		rows, err := q.JobsCompanies(ctx)
		if err != nil {
			return nil, err
		}
		known, err := readCustomAliases(rows)
		if err != nil {
			return nil, err
		}
		names := []string{}
		keys := make(map[string]bool)
		for _, raw := range aliases {
			name := strings.TrimSpace(raw)
			key := NormalizeCompany(name)
			if key == "" || key == NormalizeCompany(company.Name) || keys[key] {
				continue
			}
			if owner, found := known[key]; found && owner.ID != id {
				return nil, errors.New("这个别名已归属另一家公司")
			}
			keys[key] = true
			names = append(names, name)
		}
		previous, err := decodeAliases(company.Aliases)
		if err != nil {
			return nil, err
		}
		var changes []store.Change
		if !slices.Equal(names, previous) {
			data, _ := json.Marshal(names)
			_, err := q.JobsSetAliases(ctx, sqlitegen.JobsSetAliasesParams{ID: id, Aliases: string(data), NowMs: now})
			if err != nil {
				return nil, err
			}
			changes = append(changes, store.Change{Table: "companies", ID: id})
		}
		// 职位 ID 留在原处，投递和分数仍能关联；公司自己的其他资料保留原记录。
		for _, other := range rows {
			if other.ID == id || !keys[NormalizeCompany(other.Name)] {
				continue
			}
			jobs, err := q.JobsByCompany(ctx, other.ID)
			if err != nil {
				return nil, err
			}
			for _, job := range jobs {
				err := q.JobsMoveCompany(ctx, sqlitegen.JobsMoveCompanyParams{
					ID: job.ID, CompanyID: id, DedupeKey: dedupeKey(company.Name, job.Title, job.City.String), NowMs: now,
				})
				if err != nil {
					return nil, err
				}
				changes = append(changes, store.Change{Table: "jobs", ID: job.ID})
			}
		}
		return changes, nil
	})
}

func readCustomAliases(rows []sqlitegen.Company) (map[string]sqlitegen.Company, error) {
	result := make(map[string]sqlitegen.Company)
	for _, row := range rows {
		aliases, err := decodeAliases(row.Aliases)
		if err != nil {
			return nil, err
		}
		for _, alias := range aliases {
			key := NormalizeCompany(alias)
			if key == "" {
				continue
			}
			if _, exists := result[key]; !exists {
				result[key] = row
			}
		}
	}
	return result, nil
}

func (s *Service) StarCompany(ctx context.Context, id int64) error {
	return s.setCompanyStar(ctx, id, true)
}

func (s *Service) UnstarCompany(ctx context.Context, id int64) error {
	return s.setCompanyStar(ctx, id, false)
}

func (s *Service) setCompanyStar(ctx context.Context, id int64, star bool) error {
	now := s.now().UnixMilli()
	return s.db.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		flag := sql.NullInt64{Int64: now, Valid: star}
		count, err := sqlitegen.New(tx).JobsSetCompanyStar(ctx, sqlitegen.JobsSetCompanyStarParams{
			ID: id, StarredAt: flag, NowMs: now,
		})
		return changedRow("companies", id, count, err)
	})
}
