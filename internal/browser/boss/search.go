package boss

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"math/rand/v2"
	"slices"
	"time"

	"cv/internal/browser"
	"cv/internal/jobs"
	"cv/internal/profile"
	"cv/internal/store"
	"cv/internal/store/sqlitegen"
)

const (
	maxRunListScreens = 10
	maxListScreens    = 3
	maxBackfill       = 20

	incompleteLimit = 3
)

// SearchRun 的列表预算与详情连续失败次数在本次采集的所有查询间共享。
type SearchRun struct {
	client             *Client
	ListPages          int
	ListRows           int
	DetailKnownSkipped int
	SkippedMarked      int
	marked             map[string]bool
	known              map[string]bool
	DetailAttempted    int
	DetailFull         int
	DetailIncomplete   int
	BackfillAttempted  int
	BackfillFull       int
	incomplete         int
	consecutive        int
	unknown            map[string]bool
}

func (c *Client) NewSearchRun() *SearchRun {
	return &SearchRun{client: c, unknown: make(map[string]bool), marked: make(map[string]bool)}
}

func (c *Client) Search(ctx context.Context, query Query, progress func(int)) ([]jobs.Posting, error) {
	return c.NewSearchRun().Search(ctx, []Query{query}, progress, nil)
}

func (run *SearchRun) Search(ctx context.Context, queries []Query, listProgress func(int), detailProgress func(int, int)) ([]jobs.Posting, error) {
	rows, err := run.search(ctx, queries, listProgress, detailProgress)
	if resolveErr := run.resolveListSalaries(ctx, rows); resolveErr != nil {
		return rows, errors.Join(err, resolveErr)
	}
	return rows, err
}

func (run *SearchRun) search(ctx context.Context, queries []Query, listProgress func(int), detailProgress func(int, int)) ([]jobs.Posting, error) {
	c := run.client
	byID := make(map[string]int)
	var list []jobs.Posting
	for _, query := range queries {
		if run.ListPages >= maxRunListScreens {
			break
		}
		address, err := query.searchURL(c.searchURL)
		if err != nil {
			return list, err
		}
		list, err = run.searchList(ctx, address, query.JobType, list, byID, listProgress)
		if err != nil {
			var structure *browser.StructureError
			if errors.As(err, &structure) {
				return nil, err
			}
			return list, err
		}
	}
	if len(list) == 0 {
		return list, nil
	}
	order, err := run.detailOrder(ctx, list)
	if err != nil {
		return list, err
	}
	err = run.readDetails(ctx, order, false, detailProgress)
	var structure *browser.StructureError
	if errors.As(err, &structure) {
		return nil, err
	}
	return list, err
}

func (run *SearchRun) searchList(ctx context.Context, address string, kind profile.JobType, list []jobs.Posting, byID map[string]int, progress func(int)) ([]jobs.Posting, error) {
	c := run.client
	seen := make(map[string]bool)
	err := c.withPage(ctx, address, pageOnly, &run.ListPages, func(pageCtx context.Context, p browser.Page) error {
		for screen := 1; ; screen++ {
			if screen > 1 {
				if err := c.gatePage(ctx); err != nil {
					return err
				}
				var cancel context.CancelFunc
				pageCtx, cancel = context.WithTimeout(ctx, pageTimeout)
				defer cancel() // 每次查询至多三屏。
				moved, err := c.scroll(pageCtx, p, &run.ListPages)
				if err != nil || !moved {
					return err
				}
			}
			if progress != nil {
				progress(run.ListPages)
			}
			rows, state, err := run.listScreen(pageCtx, p, kind)
			if err != nil || state == Empty {
				return err
			}
			before := len(seen)
			if err := c.db.ReadTx(ctx, func(tx *sql.Tx) error {
				ids, err := sqlitegen.New(tx).CollectMarkedIDs(ctx, searchIDs(rows))
				for _, id := range ids {
					run.skipMarked(id)
				}
				return err
			}); err != nil {
				return err
			}
			for _, row := range rows {
				if !seen[row.ExternalID] {
					seen[row.ExternalID] = true
					run.ListRows++
				}
				if run.marked[row.ExternalID] {
					continue
				}
				if i, ok := byID[row.ExternalID]; ok {
					if list[i].Fields.SalaryRaw == "" {
						list[i].Fields.SalaryRaw, list[i].SalaryFont = row.Fields.SalaryRaw, row.SalaryFont
					}
					continue
				}
				byID[row.ExternalID] = len(list)
				list = append(list, row)
			}
			if len(seen) == before || screen >= maxListScreens || run.ListPages >= maxRunListScreens {
				return nil
			}
		}
	})
	return list, err
}

func (run *SearchRun) skipMarked(id string) {
	if !run.marked[id] {
		run.marked[id] = true
		run.SkippedMarked++
	}
}

// 旧岗位可用列表补薪资；新岗位须等到详情和薪资都已读到。
func (run *SearchRun) ReadyToSave(rows []jobs.Posting) []jobs.Posting {
	return slices.DeleteFunc(slices.Clone(rows), func(p jobs.Posting) bool {
		_, exists := run.known[p.ExternalID]
		return run.marked[p.ExternalID] || !exists && (p.Detail != jobs.Full || p.Fields == nil ||
			p.Fields.Salary == nil && p.Fields.DailyPay == nil)
	})
}

func searchIDs(list []jobs.Posting) string {
	ids := make([]string, len(list))
	for i := range list {
		ids[i] = list[i].ExternalID
	}
	raw, _ := json.Marshal(ids)
	return string(raw)
}

func (run *SearchRun) detailOrder(ctx context.Context, list []jobs.Posting) ([]*jobs.Posting, error) {
	var known []sqlitegen.CollectKnownBOSSJobsRow
	err := run.client.db.ReadTx(ctx, func(tx *sql.Tx) error {
		var err error
		known, err = sqlitegen.New(tx).CollectKnownBOSSJobs(ctx, searchIDs(list))
		return err
	})
	if err != nil {
		return nil, err
	}
	full := make(map[string]bool, len(known))
	for _, row := range known {
		full[row.ExternalID] = row.HasFull != 0
	}
	run.known = full
	var fresh, older []*jobs.Posting
	for i := range list {
		hasJD, exists := full[list[i].ExternalID]
		switch {
		case !exists:
			fresh = append(fresh, &list[i])
		case hasJD:
			run.DetailKnownSkipped++
		default:
			older = append(older, &list[i])
		}
	}
	return append(fresh, older...), nil
}

func (run *SearchRun) Backfill(ctx context.Context, searched []jobs.Posting, progress func(int, int)) ([]jobs.Posting, error) {
	c := run.client
	budget, err := c.Budget(ctx)
	if err != nil {
		return nil, err
	}
	if budget.CollectJobsLeft() == 0 || budget.PagesExhausted() {
		return nil, ErrDailyLimit
	}
	var old []sqlitegen.CollectBOSSBackfillRow
	err = c.db.ReadTx(ctx, func(tx *sql.Tx) error {
		var err error
		old, err = sqlitegen.New(tx).CollectBOSSBackfill(ctx, sqlitegen.CollectBOSSBackfillParams{
			NowMs: store.Int64Value(c.now().UnixMilli()), SearchIds: searchIDs(searched),
			MaxRows: int64(min(maxBackfill, budget.CollectJobsLeft())),
		})
		return err
	})
	if err != nil {
		return nil, err
	}
	var candidates []*jobs.Posting
	for _, row := range old {
		address, id := jobURL(row.Url.String, c.testMode)
		if id == "" || id != row.ExternalID {
			c.log.WarnContext(ctx, "BOSS 补读链接的岗位编号不一致", "job_id", row.ID, "url_id", id)
			continue
		}
		var saved struct {
			jobs.JDFields
			SalaryFont *string `json:"salary_font"`
		}
		if row.PageFields.Valid {
			if err := json.Unmarshal([]byte(row.PageFields.String), &saved); err != nil {
				return nil, err
			}
		}
		candidates = append(candidates, &jobs.Posting{ExternalID: id, URL: address, Fields: &saved.JDFields, SalaryFont: saved.SalaryFont, City: row.City.String,
			JobType: profile.JobType(row.JobType.String), Category: row.Category.String, Deadline: row.Deadline.Int64})
	}
	err = run.readDetails(ctx, candidates, true, progress)
	var updated []jobs.Posting
	for _, candidate := range candidates {
		if candidate.Detail == jobs.Full {
			updated = append(updated, *candidate)
		}
	}
	return updated, errors.Join(err, run.resolveListSalaries(ctx, updated))
}

func (run *SearchRun) readDetails(ctx context.Context, candidates []*jobs.Posting, backfill bool, progress func(int, int)) error {
	c := run.client
	attempted, complete := &run.DetailAttempted, &run.DetailFull
	if backfill {
		attempted, complete = &run.BackfillAttempted, &run.BackfillFull
	}
	if len(candidates) == 0 {
		return nil
	}
	budget, err := c.Budget(ctx)
	if err != nil {
		return err
	}
	total := min(len(candidates), budget.CollectJobsLeft())
	used := 0
	for _, row := range candidates {
		if used >= total {
			return ErrDailyLimit
		}
		if progress != nil {
			progress(used+1, total)
		}
		if err := c.pause(ctx, 2*time.Second+time.Duration(rand.Int64N(int64(4*time.Second)+1))); err != nil {
			return err
		}
		full, err := c.openDetail(ctx, detailRead{address: row.URL, listing: row, unknown: run.unknown, logOutline: run.incomplete < 2}, attempted)
		if errors.Is(err, errMarked) {
			run.skipMarked(row.ExternalID)
			continue
		}
		used++
		if err != nil && !errors.Is(err, ErrIncomplete) {
			return err
		}
		if full.ExternalID != "" && full.ExternalID != row.ExternalID {
			c.log.WarnContext(ctx, "BOSS 详情的岗位编号不一致", "external_id", row.ExternalID, "detail_id", full.ExternalID)
			if !backfill {
				return &browser.StructureError{Platform: jobs.PlatformBOSS, Expected: "与列表一致的岗位编号"}
			}
			err = ErrIncomplete
		}
		if errors.Is(err, ErrIncomplete) {
			if full.ExternalID == row.ExternalID && full.Fields != nil {
				if full.Fields.Salary != nil || full.Fields.DailyPay != nil {
					row.Fields.Salary, row.Fields.DailyPay = full.Fields.Salary, full.Fields.DailyPay
				}
				if row.Fields.SalaryRaw == "" {
					row.Fields.SalaryRaw, row.SalaryFont = full.Fields.SalaryRaw, full.SalaryFont
				}
			}
			if !backfill {
				run.DetailIncomplete++
			}
			run.incomplete++
			run.consecutive++
			if run.consecutive >= incompleteLimit {
				c.log.WarnContext(ctx, ErrDetailsStopped.Error(), "external_id", row.ExternalID)
				return ErrDetailsStopped
			}
			continue
		}
		run.consecutive = 0
		*complete++
		mergeDetail(row, full)
	}
	return nil
}

func mergeDetail(row *jobs.Posting, full jobs.Posting) {
	if full.City == "" {
		full.City, full.Fields.Cities = row.City, row.Fields.Cities
	}
	if full.JobType == "" {
		full.JobType = row.JobType
	}
	if full.Fields.Salary == nil && full.Fields.DailyPay == nil {
		full.Fields.Salary, full.Fields.DailyPay = row.Fields.Salary, row.Fields.DailyPay
	}
	if row.Fields.SalaryRaw != "" {
		full.Fields.SalaryRaw, full.SalaryFont = row.Fields.SalaryRaw, row.SalaryFont
	}
	for _, tag := range row.Fields.Tags {
		if !slices.Contains(full.Fields.Tags, tag) {
			full.Fields.Tags = append(full.Fields.Tags, tag)
		}
	}
	full.Category, full.Deadline = row.Category, row.Deadline
	*row = full
}
