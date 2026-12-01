// Package boss 从 BOSS 直聘的登录会话只读采集岗位。
package boss

import (
	"context"
	"database/sql"
	_ "embed"
	"encoding/json"
	"errors"
	"net/url"
	"slices"
	"strings"
	"time"

	"cv/internal/profile"
	"cv/internal/store"
	"cv/internal/store/sqlitegen"
)

const (
	QueriesSetting    = "boss.queries"
	DailyPagesSetting = "boss.daily_pages"
	usageSetting      = "boss.daily_read"
	DefaultDailyPages = 10
	searchAddress     = "https://www.zhipin.com/web/geek/jobs"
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

func (c *Client) DailyPages(ctx context.Context) (int, error) {
	raw, err := c.db.GetSetting(ctx, DailyPagesSetting)
	return dailyPages(string(raw), err)
}

func (c *Client) SetDailyPages(ctx context.Context, pages int) error {
	if pages < 0 {
		return errors.New("BOSS 每日页数不能为负数")
	}
	raw, err := json.Marshal(pages)
	if err != nil {
		return err
	}
	return c.db.PutSetting(ctx, DailyPagesSetting, raw)
}

func dailyPages(raw string, err error) (int, error) {
	if errors.Is(err, sql.ErrNoRows) {
		return DefaultDailyPages, nil
	}
	if err != nil {
		return 0, err
	}
	var pages int
	if err := json.Unmarshal([]byte(raw), &pages); err != nil {
		return 0, err
	}
	return pages, nil
}

type usage struct {
	Day   string `json:"day"`
	Pages int    `json:"pages"`
}

func (u *usage) reserve(now time.Time, limit int) bool {
	day := now.Format(time.DateOnly)
	if u.Day != day {
		u.Day, u.Pages = day, 0
	}
	if u.Pages >= limit {
		return false
	}
	u.Pages++
	return true
}

// reserve 把采集和过期检查计入同一个本地自然日。
func (c *Client) reserve(ctx context.Context) (int, error) {
	var used usage
	err := c.db.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		q := sqlitegen.New(tx)
		limit, err := dailyPages(q.GetSetting(ctx, DailyPagesSetting))
		if err != nil {
			return nil, err
		}
		raw, err := q.GetSetting(ctx, usageSetting)
		switch {
		case err == nil:
			if err := json.Unmarshal([]byte(raw), &used); err != nil {
				return nil, err
			}
		case !errors.Is(err, sql.ErrNoRows):
			return nil, err
		}
		now := c.now()
		if !used.reserve(now, limit) {
			return nil, ErrDailyLimit
		}
		value, err := json.Marshal(used)
		if err != nil {
			return nil, err
		}
		err = q.SaveCollectSetting(ctx, sqlitegen.SaveCollectSettingParams{
			Key: usageSetting, Value: string(value), UpdatedAt: now.UnixMilli(),
		})
		return []store.Change{{Table: "settings"}}, err
	})
	return used.Pages, err
}
