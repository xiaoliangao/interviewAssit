package feeds

import (
	"context"
	"database/sql"
	"encoding/json"

	"fmt"
	"strconv"
	"strings"
	"time"

	"cv/internal/applications"
	"cv/internal/browser/collect"
	"cv/internal/core/proposals"
	"cv/internal/jobs"
	"cv/internal/progress"
	"cv/internal/store"
	"cv/internal/store/sqlitegen"
)

type cardItem struct {
	PostID          int64  `json:"post_id"`
	Company         string `json:"company"`
	Position        string `json:"position"`
	JobType         string `json:"job_type"`
	Cohort          string `json:"cohort"`
	Location        string `json:"location"`
	Deadline        string `json:"deadline"`
	DeadlineRaw     string `json:"deadline_raw"`
	ApplyURL        string `json:"apply_url"`
	AnnouncementURL string `json:"announcement_url"`
	Reason          string `json:"reason"`
}

func (s *Service) issueCard(ctx context.Context, tx *sql.Tx, sourceID, taskID int64) (int64, error) {
	q := sqlitegen.New(tx)
	rows, err := q.FeedPending(ctx, sourceID)
	if err != nil || len(rows) == 0 {
		return 0, err
	}
	d := proposals.Draft{Kind: CardKind, Title: fmt.Sprintf("校招信息 · 新增 %d 条", len(rows)), Source: proposals.FromTask, SourceID: taskID}
	for _, r := range rows {
		payload, err := json.Marshal(cardItem{PostID: r.ID, Company: r.Company, Position: r.Position, JobType: r.JobType, Cohort: r.Cohort, Location: r.Location, Deadline: r.Deadline, DeadlineRaw: r.DeadlineRaw, ApplyURL: r.ApplyUrl, AnnouncementURL: r.AnnouncementUrl, Reason: r.Reason})
		if err != nil {
			return 0, err
		}
		d.Items = append(d.Items, proposals.DraftItem{Summary: strings.TrimSpace(r.Company + " " + r.Position), Target: fmt.Sprintf("feed_posts/%d", r.ID), TargetUpdatedAt: r.UpdatedAt, Payload: payload})
		if err := q.FeedCardIssued(ctx, r.ID); err != nil {
			return 0, err
		}
	}
	return s.deps.Cards.CreateTaskTx(ctx, tx, d)
}

func cardPostID(item proposals.Item) (int64, error) {
	key, _ := strings.CutPrefix(item.Target, "feed_posts/")
	return strconv.ParseInt(key, 10, 64)
}

func (s *Service) handler() proposals.Handler {
	return proposals.Handler{DefaultTTL: 7 * 24 * time.Hour, Execute: func(ctx context.Context, tx *sql.Tx, item proposals.Item) (proposals.Execution, error) {
		id, err := cardPostID(item)
		if err != nil {
			return proposals.Execution{}, err
		}
		ch, err := s.handle(ctx, tx, id, Actions{Site: true, Agenda: true, Rules: true})
		return proposals.Execution{Changes: ch, Message: "已处理校招信息"}, err
	}, Skip: func(ctx context.Context, tx *sql.Tx, item proposals.Item) ([]store.Change, error) {
		id, err := cardPostID(item)
		if err != nil {
			return nil, err
		}
		return s.setState(ctx, tx, id, "seen")
	}}
}

func (s *Service) setState(ctx context.Context, tx *sql.Tx, id int64, state string) ([]store.Change, error) {
	err := sqlitegen.New(tx).FeedState(ctx, sqlitegen.FeedStateParams{ID: id, State: state, NowMs: s.deps.Now().UnixMilli()})
	return []store.Change{{Table: "feed_posts", ID: id}}, err
}

func (s *Service) Dismiss(ctx context.Context, id int64) error {
	return s.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		r, err := sqlitegen.New(tx).FeedPost(ctx, id)
		if err != nil || r.State == "dismissed" {
			return nil, err
		}
		return s.setState(ctx, tx, id, "dismissed")
	})
}

func (s *Service) Handle(ctx context.Context, id int64, actions Actions) error {
	return s.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		return s.handle(ctx, tx, id, actions)
	})
}

const (
	siteDone int64 = 1 << iota
	agendaDone
	rulesDone
)

func (s *Service) handle(ctx context.Context, tx *sql.Tx, id int64, a Actions) ([]store.Change, error) {
	q := sqlitegen.New(tx)
	r, err := q.FeedPost(ctx, id)
	if err != nil {
		return nil, err
	}
	done := r.ActionsDone
	var changes []store.Change
	if a.Site && done&siteDone == 0 && r.Company != "" && careerURL(r.ApplyUrl) {
		if err := s.deps.Collect.AddSiteTx(ctx, tx, collect.Site{Name: r.Company, URL: r.ApplyUrl}); err != nil {
			return nil, err
		}
		done |= siteDone
		changes = append(changes, store.Change{Table: "settings"})
	}
	if a.Agenda && done&agendaDone == 0 && r.Deadline != "" && r.Company != "" {
		start, err := time.ParseInLocation(time.DateOnly, r.Deadline, s.deps.Now().Location())
		if err != nil {
			return nil, err
		}
		id, err := s.deps.Agenda.AddAgendaTx(ctx, tx, progress.ManualAgenda{Title: r.Company + " 网申截止", StartsAt: start.UnixMilli(), AllDay: true, RemindBeforeS: 86400})
		if err != nil {
			return nil, err
		}
		done |= agendaDone
		changes = append(changes, store.Change{Table: "agenda_items", ID: id})
	}
	if a.Rules && done&rulesDone == 0 && r.Company != "" && publicLink(r.AnnouncementUrl, nil) != "" {
		company, created, err := s.company(ctx, q, r.Company)
		if err != nil {
			return nil, err
		}
		if created {
			changes = append(changes, store.Change{Table: "companies", ID: company})
		}
		task, err := s.deps.Applications.QueueCompanyRulesTx(ctx, tx, applications.RuleInput{CompanyID: company, SourceURL: r.AnnouncementUrl})
		if err != nil {
			return nil, err
		}
		done |= rulesDone
		changes = append(changes, store.Change{Table: "tasks", ID: task})
	}
	if done != r.ActionsDone {
		if err := q.FeedActionsDone(ctx, sqlitegen.FeedActionsDoneParams{ID: id, ActionsDone: done}); err != nil {
			return nil, err
		}
	}
	if r.State != "handled" {
		ch, err := s.setState(ctx, tx, id, "handled")
		return append(changes, ch...), err
	}
	return changes, nil
}

func (s *Service) company(ctx context.Context, q *sqlitegen.Queries, raw string) (id int64, created bool, err error) {
	name := jobs.NormalizeCompany(raw)
	rows, err := q.JobsCompanies(ctx)
	if err != nil {
		return 0, false, err
	}
	for _, r := range rows {
		if r.Name == name {
			return r.ID, false, nil
		}
		var aliases []string
		if err := json.Unmarshal([]byte(r.Aliases), &aliases); err != nil {
			return 0, false, err
		}
		for _, alias := range aliases {
			if jobs.NormalizeCompany(alias) == name {
				return r.ID, false, nil
			}
		}
	}
	row, err := q.JobsInsertCompany(ctx, sqlitegen.JobsInsertCompanyParams{Name: name, NowMs: s.deps.Now().UnixMilli()})
	return row.ID, err == nil, err
}
