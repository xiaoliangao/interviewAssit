package jobs

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"cv/internal/profile"
	"cv/internal/store"
	"cv/internal/store/sqlitegen"
)

const RecentDaysSetting = "jobs.recent_days"

type Filter struct {
	Status   string `json:"status,omitempty"`
	Starred  bool   `json:"starred,omitempty"`
	Query    string `json:"query,omitempty"`
	Category string `json:"category,omitempty"`
	TargetID int64  `json:"target_id,omitempty"`
}

type Job struct {
	ID             int64           `json:"id"`
	Platform       string          `json:"platform"`
	ExternalID     string          `json:"external_id"`
	URL            string          `json:"url,omitempty"`
	CompanyStarred bool            `json:"company_starred"`
	CompanyID      int64           `json:"company_id"`
	Company        string          `json:"company"`
	Title          string          `json:"title"`
	City           string          `json:"city,omitempty"`
	JobType        profile.JobType `json:"job_type,omitempty"`
	Category       string          `json:"category"`
	Source         Source          `json:"source"`
	SourceRef      string          `json:"source_ref,omitempty"`
	Detail         Detail          `json:"detail"`
	Deadline       *int64          `json:"deadline"`
	Status         string          `json:"status"`
	StarredAt      *int64          `json:"starred_at"`
	CheckState     CheckState      `json:"check_state,omitempty"`
	CheckedAt      *int64          `json:"checked_at"`
	FetchedAt      int64           `json:"fetched_at"`
	CreatedAt      int64           `json:"created_at"`
	TouchedAt      *int64          `json:"touched_at"`
	UpdatedAt      int64           `json:"updated_at"`
	ResumeScore    *int64          `json:"resume_score"`
	TargetScore    *int64          `json:"target_score"`
	ResumeSwing    int             `json:"resume_swing"`
	TargetSwing    int             `json:"target_swing"`
	Excluded       bool            `json:"excluded"`
}

type Group struct {
	DedupeKey string `json:"dedupe_key"`
	Head      Job    `json:"head"`
	Jobs      []Job  `json:"jobs"`
}

type JobView struct {
	Job
	TargetID          int64        `json:"target_id"`
	JD                string       `json:"jd,omitempty"`
	JDFields          *JDFields    `json:"jd_fields"`
	ScoreDetail       *ScoreDetail `json:"score_detail"`
	RecentApplication *Applied     `json:"recent_application"`
	Related           []Job        `json:"related"`
}

type Applied struct {
	Title     string `json:"title"`
	AppliedAt int64  `json:"applied_at"`
	Status    string `json:"status"`
}

func jobFromRow(row sqlitegen.Job, company string) Job {
	category := row.Category.String
	if category == "" {
		category = Category(row.Title)
	}
	return Job{
		ID: row.ID, Platform: row.Platform, ExternalID: row.ExternalID, URL: row.Url.String,
		CompanyID: row.CompanyID, Company: company, Title: row.Title, City: row.City.String,
		JobType: profile.JobType(row.JobType.String), Category: category,
		Source: Source(row.Source), SourceRef: row.SourceRef.String, Detail: Detail(row.Detail),
		Deadline: msPtr(row.Deadline), Status: row.Status, StarredAt: msPtr(row.StarredAt),
		CheckState: CheckState(row.CheckState.String), CheckedAt: msPtr(row.CheckedAt),
		FetchedAt: row.FetchedAt, CreatedAt: row.CreatedAt, TouchedAt: msPtr(row.TouchedAt), UpdatedAt: row.UpdatedAt,
	}
}

func scoredJob(row sqlitegen.JobsListRow) (Job, error) {
	job := jobFromRow(row.Job, row.Company)
	job.CompanyStarred = row.CompanyStarredAt.Valid
	job.ResumeScore, job.TargetScore = msPtr(row.ResumeScore), msPtr(row.TargetScore)
	if row.ScoreDetail.Valid {
		var summary struct {
			Excluded    []json.RawMessage `json:"excluded"`
			ResumeSwing int               `json:"resume_swing"`
			TargetSwing int               `json:"target_swing"`
		}
		if err := json.Unmarshal([]byte(row.ScoreDetail.String), &summary); err != nil {
			return Job{}, fmt.Errorf("岗位 %d 的分数详情格式无效：%w", job.ID, err)
		}
		job.ResumeSwing, job.TargetSwing, job.Excluded = summary.ResumeSwing, summary.TargetSwing, len(summary.Excluded) > 0
	}
	return job, nil
}

func knownScore(job Job) float64 {
	if job.Excluded {
		return -2
	}
	switch {
	case job.ResumeScore != nil && job.TargetScore != nil:
		return float64(*job.ResumeScore+*job.TargetScore) / 2
	case job.ResumeScore != nil:
		return float64(*job.ResumeScore)
	case job.TargetScore != nil:
		return float64(*job.TargetScore)
	default:
		return -1
	}
}

func compareJobs(a, b Job) int {
	scoreA, scoreB := knownScore(a), knownScore(b)
	switch {
	case scoreA > scoreB, scoreA == scoreB && a.ID > b.ID:
		return -1
	case scoreA < scoreB, a.ID < b.ID:
		return 1
	default:
		return 0
	}
}

var searchEscape = strings.NewReplacer("!", "!!", "%", "!%", "_", "!_")

func (s *Service) List(ctx context.Context, filter Filter) ([]Group, error) {
	if filter.Status == "" {
		filter.Status = "open"
	}
	switch filter.Status {
	case "open", "archived", "expired":
	default:
		return nil, errors.New("岗位状态无效")
	}
	target := filter.TargetID
	if target == 0 {
		var err error
		target, err = s.profile.CurrentTarget(ctx)
		if err != nil {
			return nil, err
		}
	}
	params := sqlitegen.JobsListParams{
		TargetID: target, JobID: int64(0), Status: filter.Status, Starred: filter.Starred,
		Category: filter.Category, DedupeKey: "", Query: "", Fts: "",
	}
	query := strings.TrimSpace(filter.Query)
	switch {
	case query == "":
	case utf8.RuneCountInString(query) < 3:
		params.Query = "%" + searchEscape.Replace(query) + "%"
	default:
		params.Fts = "\"" + strings.ReplaceAll(query, "\"", "\"\"") + "\""
	}

	groups := []Group{}
	err := s.db.ReadTx(ctx, func(tx *sql.Tx) error {
		rows, err := sqlitegen.New(tx).JobsList(ctx, params)
		if err != nil {
			return err
		}
		positions := make(map[string]int)
		for _, row := range rows {
			job, err := scoredJob(row)
			if err != nil {
				return err
			}
			if filter.Category != "" && job.Category != filter.Category {
				continue
			}
			key := row.Job.DedupeKey
			index, exists := positions[key]
			if !exists {
				index = len(groups)
				groups = append(groups, Group{DedupeKey: key})
				positions[key] = index
			}
			groups[index].Jobs = append(groups[index].Jobs, job)
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	for i := range groups {
		slices.SortFunc(groups[i].Jobs, compareJobs)
		groups[i].Head = groups[i].Jobs[0]
	}
	slices.SortFunc(groups, func(a, b Group) int { return compareJobs(a.Head, b.Head) })
	return groups, nil
}

func (s *Service) Get(ctx context.Context, id int64) (JobView, error) {
	if id <= 0 {
		return JobView{}, sql.ErrNoRows
	}
	target, err := s.profile.CurrentTarget(ctx)
	if err != nil {
		return JobView{}, err
	}
	view := JobView{TargetID: target, Related: []Job{}}
	err = s.db.ReadTx(ctx, func(tx *sql.Tx) error {
		q := sqlitegen.New(tx)
		base := sqlitegen.JobsListParams{TargetID: target, JobID: id, Status: "", Starred: false,
			Category: "", DedupeKey: "", Query: "", Fts: ""}
		rows, err := q.JobsList(ctx, base)
		if err != nil {
			return err
		}
		if len(rows) == 0 {
			return sql.ErrNoRows
		}
		row := rows[0]
		view.Job, err = scoredJob(row)
		if err != nil {
			return err
		}
		view.JD = row.Job.JdText.String
		if row.Job.JdFields.Valid {
			if err := json.Unmarshal([]byte(row.Job.JdFields.String), &view.JDFields); err != nil {
				return err
			}
		}
		if row.ScoreDetail.Valid {
			if err := json.Unmarshal([]byte(row.ScoreDetail.String), &view.ScoreDetail); err != nil {
				return err
			}
		}
		view.RecentApplication, err = recentApplication(ctx, q, view.CompanyID, view.Category, s.now())
		if err != nil {
			return err
		}
		base.JobID, base.DedupeKey = int64(0), row.Job.DedupeKey
		related, err := q.JobsList(ctx, base)
		if err != nil {
			return err
		}
		for _, match := range related {
			if match.Job.ID == id {
				continue
			}
			job, err := scoredJob(match)
			if err != nil {
				return err
			}
			view.Related = append(view.Related, job)
		}
		slices.SortFunc(view.Related, compareJobs)
		return nil
	})
	if err != nil {
		return JobView{}, err
	}
	return view, nil
}

func (s *Service) RecentApplication(ctx context.Context, companyID int64, category string) (*Applied, error) {
	var result *Applied
	err := s.db.ReadTx(ctx, func(tx *sql.Tx) error {
		var err error
		result, err = recentApplication(ctx, sqlitegen.New(tx), companyID, category, s.now())
		return err
	})
	return result, err
}

func recentApplication(ctx context.Context, q *sqlitegen.Queries, companyID int64, category string, now time.Time) (*Applied, error) {
	days := 180
	setting, err := q.GetSetting(ctx, RecentDaysSetting)
	switch {
	case err == nil:
		if err := json.Unmarshal([]byte(setting), &days); err != nil || days <= 0 {
			return nil, errors.New("最近投递的天数须为正整数")
		}
	case !errors.Is(err, sql.ErrNoRows):
		return nil, err
	}
	rows, err := q.JobsRecentApplications(ctx, sqlitegen.JobsRecentApplicationsParams{
		CompanyID: companyID, Category: optional(category), StartMs: now.AddDate(0, 0, -days).UnixMilli(), NowMs: now.UnixMilli(),
	})
	if err != nil {
		return nil, err
	}
	for _, row := range rows {
		firstCategory := row.Category.String
		if firstCategory == "" {
			firstCategory = Category(row.Title)
		}
		if firstCategory == category {
			return &Applied{Title: row.Title, Status: row.Status, AppliedAt: row.AppliedAt}, nil
		}
	}
	return nil, nil
}

func (s *Service) Touch(ctx context.Context, id int64) error {
	now := s.now().UnixMilli()
	return s.db.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		count, err := sqlitegen.New(tx).JobsTouch(ctx, sqlitegen.JobsTouchParams{ID: id, NowMs: now})
		return changedRow("jobs", id, count, err)
	})
}

func (s *Service) StarJob(ctx context.Context, id int64) error {
	return s.setJobStar(ctx, id, true)
}

func (s *Service) UnstarJob(ctx context.Context, id int64) error {
	return s.setJobStar(ctx, id, false)
}

func (s *Service) setJobStar(ctx context.Context, id int64, star bool) error {
	now := s.now().UnixMilli()
	return s.db.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		count, err := sqlitegen.New(tx).JobsSetStar(ctx, sqlitegen.JobsSetStarParams{
			ID: id, StarredAt: sql.NullInt64{Int64: now, Valid: star}, NowMs: now,
		})
		return changedRow("jobs", id, count, err)
	})
}

func (s *Service) Dismiss(ctx context.Context, id int64) error {
	return s.setJobStatus(ctx, id, "archived")
}

func (s *Service) Restore(ctx context.Context, id int64) error {
	return s.setJobStatus(ctx, id, "open")
}

func (s *Service) setJobStatus(ctx context.Context, id int64, status string) error {
	now := s.now().UnixMilli()
	return s.db.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		count, err := sqlitegen.New(tx).JobsSetStatus(ctx, sqlitegen.JobsSetStatusParams{
			ID: id, Status: status, NowMs: now,
		})
		return changedRow("jobs", id, count, err)
	})
}

func (s *Service) StarredOpen(ctx context.Context, companyID int64) ([]Job, error) {
	result := []Job{}
	err := s.db.ReadTx(ctx, func(tx *sql.Tx) error {
		q := sqlitegen.New(tx)
		rows, err := q.JobsStarredOpen(ctx, companyID)
		if err != nil || len(rows) == 0 {
			return err
		}
		company, err := q.JobsCompanyByID(ctx, companyID)
		if err != nil {
			return err
		}
		for _, row := range rows {
			job := jobFromRow(row, company.Name)
			job.CompanyStarred = company.StarredAt.Valid
			result = append(result, job)
		}
		return nil
	})
	return result, err
}
