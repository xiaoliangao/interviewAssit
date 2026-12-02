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

	"cv/internal/memory/ability"
	"cv/internal/profile"
	"cv/internal/store"
	"cv/internal/store/sqlitegen"
)

const RecentDaysSetting = "jobs.recent_days"

type Filter struct {
	ReplyState string `json:"reply_state,omitempty"`
	Archived   *bool  `json:"archived,omitempty"`
	Status     string `json:"status,omitempty"`
	Starred    bool   `json:"starred,omitempty"`
	Query      string `json:"query,omitempty"`
	Category   string `json:"category,omitempty"`
	TargetID   int64  `json:"target_id,omitempty"`
}

type Job struct {
	ReplyState     string          `json:"reply_state"`
	GreetedAt      *int64          `json:"greeted_at"`
	RepliedAt      *int64          `json:"replied_at"`
	ArchiveReason  string          `json:"archive_reason"`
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
	NeedsRescore   bool            `json:"needs_rescore,omitempty"`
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
		ReplyState: row.ReplyState.String, GreetedAt: msPtr(row.GreetedAt), RepliedAt: msPtr(row.RepliedAt), ArchiveReason: row.ArchiveReason,
		Deadline: msPtr(row.Deadline), Status: row.Status, StarredAt: msPtr(row.StarredAt),
		CheckState: CheckState(row.CheckState.String), CheckedAt: msPtr(row.CheckedAt),
		FetchedAt: row.FetchedAt, CreatedAt: row.CreatedAt, TouchedAt: msPtr(row.TouchedAt), UpdatedAt: row.UpdatedAt,
	}
}

// ResumeScoreReader 在岗位读事务内复核现行引用；同方向的列表只复核一次。
type ResumeScoreReader struct {
	q         *sqlitegen.Queries
	targetID  int64
	grades    map[int64]ability.CurrentGrade
	confirmed map[string]bool
}

func NewResumeScoreReader(q *sqlitegen.Queries, targetID int64) *ResumeScoreReader {
	return &ResumeScoreReader{q: q, targetID: targetID}
}

func (r *ResumeScoreReader) Refresh(ctx context.Context, detail *ScoreDetail, score *int) (*int, error) {
	for i, dim := range detail.Resume {
		if dim.Key != "skills" || len(dim.AbilityRefs) == 0 {
			continue
		}
		if r.grades == nil {
			_, grades, err := ability.ReadCurrentGradeIndex(ctx, r.q, r.targetID)
			if err != nil && !errors.Is(err, ability.ErrNoTarget) {
				return nil, err
			}
			r.grades = make(map[int64]ability.CurrentGrade, len(grades))
			for _, grade := range grades {
				r.grades[grade.SkillID] = grade
			}
		}
		stale := slices.ContainsFunc(dim.AbilityRefs, func(ref AbilityRef) bool {
			live := r.grades[ref.SkillID]
			return live.ID == 0 || live.ID != ref.GradeID || live.Grade != ref.Grade ||
				slices.ContainsFunc(ref.Claims, func(code string) bool { return !slices.Contains(live.ClaimCodes, code) })
		})
		if !stale {
			return score, nil
		}
		base, err := r.restoreOriginal(ctx, dim.Key, dim.Original)
		if err != nil {
			return nil, err
		}
		detail.Resume[i] = base
		detail.Claims = nil
		for _, item := range detail.Resume {
			for _, code := range item.Claims {
				if !slices.Contains(detail.Claims, code) {
					detail.Claims = append(detail.Claims, code)
				}
			}
		}
		detail.NeedsRescore = true
		score, detail.ResumeSwing = AggregateScore(detail.Resume, detail.Weights)
		return score, nil
	}
	return score, nil
}

func (r *ResumeScoreReader) restoreOriginal(ctx context.Context, key string, original *OriginalDimension) (Dimension, error) {
	out := Dimension{Key: key}
	if original == nil || original.Score == nil {
		return out, nil
	}
	if len(original.Claims) > 0 && r.confirmed == nil {
		rows, err := r.q.AbilityConfirmedClaims(ctx)
		if err != nil {
			return out, err
		}
		r.confirmed = make(map[string]bool, len(rows))
		for _, row := range rows {
			r.confirmed[row.Code] = true
		}
	}
	for _, code := range original.Claims {
		if r.confirmed[code] {
			out.Claims = append(out.Claims, code)
		}
	}
	if len(out.Claims) > 0 || len(original.Claims) == 0 && *original.Score < 70 {
		out.Score, out.Reason = original.Score, original.Reason
	}
	return out, nil
}

func (r *ResumeScoreReader) scoredJob(ctx context.Context, row sqlitegen.JobsListRow) (Job, *ScoreDetail, error) {
	job := jobFromRow(row.Job, row.Company)
	job.CompanyStarred = row.CompanyStarredAt.Valid
	job.ResumeScore, job.TargetScore = msPtr(row.ResumeScore), msPtr(row.TargetScore)
	if !row.ScoreDetail.Valid {
		return job, nil, nil
	}
	var detail *ScoreDetail
	if err := json.Unmarshal([]byte(row.ScoreDetail.String), &detail); err != nil {
		return Job{}, nil, fmt.Errorf("岗位 %d 的分数详情格式无效：%w", job.ID, err)
	}
	if detail == nil {
		return job, nil, nil
	}
	var original *int
	if job.ResumeScore != nil {
		score := int(*job.ResumeScore)
		original = &score
	}
	score, err := r.Refresh(ctx, detail, original)
	if err != nil {
		return Job{}, nil, err
	}
	if score == nil {
		job.ResumeScore = nil
	} else {
		value := int64(*score)
		job.ResumeScore = &value
	}
	job.ResumeSwing, job.TargetSwing = detail.ResumeSwing, detail.TargetSwing
	job.Excluded, job.NeedsRescore = len(detail.Excluded) > 0, detail.NeedsRescore
	return job, detail, nil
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
	if filter.Archived != nil && *filter.Archived {
		filter.Status = "archived"
	}
	if filter.Archived != nil && !*filter.Archived && filter.Status == "archived" {
		return []Group{}, nil
	}
	switch filter.ReplyState {
	case "", "waiting", "no_reply", "replied":
	default:
		return nil, errors.New("岗位回复状态无效")
	}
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
		TargetID: target, JobID: int64(0), ReplyState: filter.ReplyState, Status: filter.Status, Starred: filter.Starred,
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
		q := sqlitegen.New(tx)
		scoring := NewResumeScoreReader(q, target)
		rows, err := q.JobsList(ctx, params)
		if err != nil {
			return err
		}
		positions := make(map[string]int)
		for _, row := range rows {
			job, _, err := scoring.scoredJob(ctx, row)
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
		scoring := NewResumeScoreReader(q, target)
		view.Job, view.ScoreDetail, err = scoring.scoredJob(ctx, row)
		if err != nil {
			return err
		}
		view.JD = row.Job.JdText.String
		if row.Job.JdFields.Valid {
			if err := json.Unmarshal([]byte(row.Job.JdFields.String), &view.JDFields); err != nil {
				return err
			}
		}
		// 打分仍在队列时，详情可以直接显示页面已给出的薪资。
		if row.Job.Platform == PlatformBOSS && row.Job.PageFields.Valid {
			var fields JDFields
			if err := json.Unmarshal([]byte(row.Job.PageFields.String), &fields); err != nil {
				return err
			}
			if fields.Salary != nil || fields.DailyPay != nil {
				if view.JDFields == nil {
					view.JDFields = &JDFields{}
				}
				if view.JDFields.Salary == nil && view.JDFields.DailyPay == nil {
					view.JDFields.Salary, view.JDFields.DailyPay = fields.Salary, fields.DailyPay
				}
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
			job, _, err := scoring.scoredJob(ctx, match)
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
		reason := ""
		if status == "archived" {
			reason = "手动归档"
		}
		count, err := sqlitegen.New(tx).JobsSetStatus(ctx, sqlitegen.JobsSetStatusParams{
			ID: id, Status: status, ArchiveReason: reason, NowMs: now,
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
