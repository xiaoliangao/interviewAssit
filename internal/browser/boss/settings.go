// Package boss 从 BOSS 直聘的登录会话只读采集岗位。
package boss

import (
	"context"
	"database/sql"
	_ "embed"
	"encoding/json"
	"errors"
	"math"
	"net/url"
	"slices"
	"strings"
	"time"

	"cv/internal/profile"
	"cv/internal/store"
	"cv/internal/store/sqlitegen"
)

const (
	QueriesSetting      = "boss.queries"
	DailyJobsSetting    = "boss.daily_jobs"
	usageSetting        = "boss.daily_usage"
	DefaultDailyJobs    = 50
	greetingReserveJobs = 2
	searchAddress       = "https://www.zhipin.com/web/geek/jobs"
)

//go:embed city_codes.json
var cityCodesJSON []byte

var cityCodes = func() map[string]string {
	var table map[string]string
	if err := json.Unmarshal(cityCodesJSON, &table); err != nil {
		panic(err)
	}
	return table
}()

type Query struct {
	Keyword string          `json:"keyword"`
	City    string          `json:"city,omitempty"`
	JobType profile.JobType `json:"job_type,omitempty"`
}

func DefaultQueries(target profile.Target) []Query {
	cities, _ := target.Prefs["cities"].([]string)
	if values, ok := target.Prefs["cities"].([]any); ok {
		for _, value := range values {
			if city, ok := value.(string); ok {
				cities = append(cities, city)
			}
		}
	}
	if len(cities) == 0 {
		cities = []string{""}
	}
	var queries []Query
	for _, city := range cities {
		query := Query{Keyword: strings.TrimSpace(target.Name), City: strings.TrimSpace(city), JobType: target.JobType}
		if query.valid() && !slices.Contains(queries, query) {
			queries = append(queries, query)
		}
	}
	return queries
}

func cityCode(city string) string {
	if code := cityCodes[city]; code != "" {
		return code
	}
	return cityCodes[strings.TrimSuffix(city, "市")]
}

func (q Query) valid() bool {
	return q.Keyword != "" && (q.City == "" || cityCode(q.City) != "") &&
		(q.JobType == "" || q.JobType == profile.Intern || q.JobType == profile.Campus || q.JobType == profile.Social)
}

func (q Query) searchURL(base string) (string, error) {
	if !q.valid() {
		return "", errors.New("BOSS 搜索需要关键词、已知城市和有效求职类型")
	}
	if base == "" {
		base = searchAddress
	}
	address, err := url.Parse(base)
	if err != nil {
		return "", err
	}
	params := address.Query()
	params.Set("query", q.Keyword)
	if code := cityCode(q.City); code != "" {
		params.Set("city", code)
	}
	switch q.JobType {
	case profile.Campus:
		params.Set("jobType", "1901")
		params.Set("experience", "102")
	case profile.Intern:
		params.Set("jobType", "1902")
	case profile.Social:
		params.Set("jobType", "1901")
	}
	address.RawQuery = params.Encode()
	return address.String(), nil
}

func (c *Client) SavedQueries(ctx context.Context) ([]Query, bool, error) {
	var queries []Query
	raw, err := c.db.GetSetting(ctx, QueriesSetting)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, false, nil
	}
	if err != nil {
		return nil, false, err
	}
	err = json.Unmarshal(raw, &queries)
	return queries, queries != nil, err
}

// nil 恢复自动生成，空数组关闭自动查询。
func (c *Client) SetQueries(ctx context.Context, queries []Query) error {
	out := queries
	if queries != nil {
		out = make([]Query, 0, len(queries))
	}
	for _, query := range queries {
		query.Keyword = strings.TrimSpace(query.Keyword)
		query.City = strings.TrimSpace(query.City)
		if !query.valid() {
			return errors.New("BOSS 搜索需要关键词、已知城市和有效求职类型")
		}
		if !slices.Contains(out, query) {
			out = append(out, query)
		}
	}
	raw, err := json.Marshal(out)
	if err != nil {
		return err
	}
	return c.db.PutSetting(ctx, QueriesSetting, raw)
}

func (c *Client) DailyJobs(ctx context.Context) (int, error) {
	budget, err := c.Budget(ctx)
	return budget.DailyJobs, err
}

func (c *Client) SetDailyJobs(ctx context.Context, count int) error {
	if count < 0 {
		return errors.New("BOSS 每日岗位数不能为负数")
	}
	return c.db.WriteSetting(ctx, DailyJobsSetting, count)
}

type DailyBudget struct {
	DailyJobs int    `json:"-"` // 可单独调整额度，用量始终保存在另一设置中。
	Day       string `json:"day"`
	Jobs      int    `json:"jobs"`
	Pages     int    `json:"pages"`
}

func (b DailyBudget) JobsLeft() int { return max(0, b.DailyJobs-b.Jobs) }

func (b DailyBudget) CollectJobsLeft() int { return max(0, b.JobsLeft()-greetingReserveJobs) }

func (b DailyBudget) pageLimit() int {
	if b.DailyJobs > (math.MaxInt-60)/3 {
		return math.MaxInt
	}
	return 3*b.DailyJobs + 60
}

func (b DailyBudget) PagesExhausted() bool { return b.Pages >= b.pageLimit() }

// 旧页数不能反推出已读岗位数。两组键在同一写事务内交接，新值优先。
func readBudget(ctx context.Context, tx *sql.Tx, now time.Time) (DailyBudget, error) {
	_, err := tx.ExecContext(ctx, `INSERT INTO settings(key,value,updated_at)
        SELECT CASE key WHEN 'boss.daily_pages' THEN ? ELSE ? END,
            CASE key WHEN 'boss.daily_read' THEN json_set(value,'$.jobs',0) ELSE value END, updated_at
        FROM settings WHERE key IN ('boss.daily_pages','boss.daily_read')
        ON CONFLICT(key) DO NOTHING`, DailyJobsSetting, usageSetting)
	if err != nil {
		return DailyBudget{}, err
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM settings WHERE key IN ('boss.daily_pages','boss.daily_read')`); err != nil {
		return DailyBudget{}, err
	}
	b := DailyBudget{DailyJobs: DefaultDailyJobs}
	q := sqlitegen.New(tx)
	if err := store.ReadSetting(ctx, q, DailyJobsSetting, &b.DailyJobs); err != nil {
		return DailyBudget{}, err
	}
	if err := store.ReadSetting(ctx, q, usageSetting, &b); err != nil {
		return DailyBudget{}, err
	}
	if day := now.Format(time.DateOnly); b.Day != day {
		b.Day, b.Jobs, b.Pages = day, 0, 0
	}
	return b, nil
}

func (c *Client) Budget(ctx context.Context) (DailyBudget, error) {
	var b DailyBudget
	err := c.db.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		var err error
		b, err = readBudget(ctx, tx, c.now())
		return nil, err
	})
	return b, err
}

type chargeKind int

const (
	pageOnly chargeKind = iota
	collectDetail
	greetingDetail
)

func (c *Client) reservePage(ctx context.Context, counted *int) error {
	return c.reserve(ctx, pageOnly, counted)
}

// 每次开页先占额度。岗位和页面一起扣，多个后台任务共用同一保留线。
var errMarked = errors.New("岗位已有跳过标记")

func (c *Client) reserve(ctx context.Context, kind chargeKind, counted *int) error {
	return c.reserveForJob(ctx, kind, counted, "")
}

func (c *Client) reserveForJob(ctx context.Context, kind chargeKind, counted *int, id string) error {
	var b DailyBudget
	var denied bool
	err := c.db.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		if id != "" {
			marked, err := sqlitegen.New(tx).CollectIsMarked(ctx, id)
			if err != nil {
				return nil, err
			}
			if marked {
				return nil, errMarked
			}
		}
		now := c.now()
		var err error
		b, err = readBudget(ctx, tx, now)
		if err != nil {
			return nil, err
		}
		if b.PagesExhausted() ||
			(kind == collectDetail && b.CollectJobsLeft() == 0) ||
			(kind == greetingDetail && b.JobsLeft() == 0) {
			denied = true
			return nil, nil // 即使已满，也要提交旧设置的迁移。
		}
		if kind != pageOnly {
			b.Jobs++
		}
		b.Pages++
		if err := store.WriteSetting(ctx, sqlitegen.New(tx), usageSetting, b, now.UnixMilli()); err != nil {
			return nil, err
		}
		return []store.Change{{Table: "settings"}}, nil
	})
	if err != nil {
		return err
	}
	if b.PagesExhausted() {
		c.log.WarnContext(ctx, "BOSS 当日页面安全上限", "pages_today", b.Pages, "page_limit", b.pageLimit())
	}
	if denied {
		return ErrDailyLimit
	}
	if counted != nil {
		*counted++
	}
	return nil
}
