// Package dashboard 汇总进度、月度花费和结案后可以回看的分数。
package dashboard

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"sort"
	"strconv"
	"time"

	"cv/internal/apply"
	"cv/internal/store"
	"cv/internal/store/sqlitegen"
)

type Period string

const (
	Week  Period = "week"
	Month Period = "month"
	All   Period = "all"

	ThresholdKey     = "dashboard.threshold"
	defaultThreshold = 70
	budgetKey        = "budget.monthly_cny"
	defaultBudgetCNY = 100
)

type Deps struct {
	DB  *store.DB
	Now func() time.Time
}

type Service struct{ deps Deps }

func New(deps Deps) *Service {
	if deps.Now == nil {
		deps.Now = time.Now
	}
	return &Service{deps: deps}
}

type Report struct {
	Period      Period      `json:"period"`
	StartAt     *int64      `json:"start_at,omitempty"`
	AsOf        int64       `json:"as_of"`
	Threshold   int         `json:"threshold"`
	Counts      Counts      `json:"counts"`
	Funnel      []FunnelRow `json:"funnel"`
	ByChannel   []ReplyRate `json:"by_channel"`
	ByTarget    []ReplyRate `json:"by_target"`
	MonthlyCost MonthlyCost `json:"monthly_cost"`
	Upcoming    []Upcoming  `json:"upcoming"`
	Feedback    *Feedback   `json:"feedback,omitempty"`
}

type Counts struct {
	Applied   int     `json:"applied"`
	Replied   int     `json:"replied"`
	ReplyRate float64 `json:"reply_rate"`
	Interview int     `json:"interview"`
	Offer     int     `json:"offer"`
}

type FunnelRow struct {
	Key   string `json:"key"`
	Label string `json:"label"`
	Count int    `json:"count"`
}

type ReplyRate struct {
	Key      string  `json:"key"`
	Label    string  `json:"label"`
	TargetID int64   `json:"target_id,omitempty"`
	Total    int     `json:"total"`
	Replied  int     `json:"replied"`
	Rate     float64 `json:"rate"`
}

type MonthlyCost struct {
	StartAt       int64     `json:"start_at"`
	EndAt         int64     `json:"end_at"`
	TotalMicroCNY int64     `json:"total_micro_cny"`
	LimitMicroCNY int64     `json:"limit_micro_cny"`
	ByPurpose     []CostRow `json:"by_purpose"`
}

type CostRow struct {
	Key               string `json:"key"`
	Label             string `json:"label"`
	CostMicroCNY      int64  `json:"cost_micro_cny"`
	Calls             int64  `json:"calls"`
	UnknownPriceCalls int64  `json:"unknown_price_calls"`
}

type Upcoming struct {
	ID            int64  `json:"id"`
	Kind          string `json:"kind"`
	Title         string `json:"title"`
	StartsAt      int64  `json:"starts_at"`
	EndsAt        *int64 `json:"ends_at,omitempty"`
	AllDay        bool   `json:"all_day"`
	ApplicationID *int64 `json:"application_id,omitempty"`
	JobID         *int64 `json:"job_id,omitempty"`
	InterviewID   *int64 `json:"interview_id,omitempty"`
}

type Feedback struct {
	Closed             int          `json:"closed"`
	Interviewed        Distribution `json:"interviewed"`
	NoReply            Distribution `json:"no_reply"`
	SuggestedThreshold *int         `json:"suggested_threshold,omitempty"`
}

type Distribution struct {
	Scored  int        `json:"scored"`
	Average *float64   `json:"average,omitempty"`
	Bins    []ScoreBin `json:"bins"`
}

type ScoreBin struct {
	Min   int `json:"min"`
	Max   int `json:"max"`
	Count int `json:"count"`
}

// Summary 按本地日历划分本周和本月；花费与回流独立于所选周期。
func (s *Service) Summary(ctx context.Context, period Period) (Report, error) {
	now := s.deps.Now()
	start, err := startOf(period, now)
	if err != nil {
		return Report{}, err
	}
	minMillis := int64(math.MinInt64)
	if start != nil {
		minMillis = *start
	}
	report := Report{Period: period, StartAt: start, AsOf: now.UnixMilli(), Upcoming: []Upcoming{}}
	err = s.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error {
		q := sqlitegen.New(tx)
		threshold, err := readThreshold(ctx, q)
		if err != nil {
			return err
		}
		report.Threshold = threshold
		apps, err := q.DashboardApplications(ctx, report.AsOf)
		if err != nil {
			return err
		}
		report.Counts, report.ByChannel, report.ByTarget = countApps(apps, minMillis, report.AsOf)
		report.Feedback = buildFeedback(apps)
		collected, err := q.DashboardCollected(ctx, sqlitegen.DashboardCollectedParams{
			AsOf: report.AsOf, StartAt: minMillis, Threshold: sql.NullInt64{Int64: int64(threshold), Valid: true},
		})
		if err != nil {
			return err
		}
		counts := report.Counts
		report.Funnel = []FunnelRow{
			{"collected", "采集", int(collected.Collected)},
			{"above_threshold", fmt.Sprintf("%d 分以上", threshold), int(collected.AboveThreshold)},
			{"applied", "投递", counts.Applied}, {"replied", "已回复", counts.Replied},
			{"interview", "面试", counts.Interview}, {"offer", "Offer", counts.Offer},
		}
		report.MonthlyCost, err = monthlyCost(ctx, q, now)
		if err != nil {
			return err
		}
		upcoming, err := q.DashboardUpcoming(ctx, sqlitegen.DashboardUpcomingParams{AsOf: report.AsOf, EndAt: now.AddDate(0, 0, 7).UnixMilli()})
		if err != nil {
			return err
		}
		for _, row := range upcoming {
			report.Upcoming = append(report.Upcoming, Upcoming{
				ID: row.ID, Kind: row.Kind, Title: row.Title, StartsAt: row.StartsAt, EndsAt: intPtr(row.EndsAt),
				AllDay: row.AllDay != 0, ApplicationID: intPtr(row.ApplicationID), JobID: intPtr(row.JobID), InterviewID: intPtr(row.InterviewID),
			})
		}
		return nil
	})
	return report, err
}

func startOf(period Period, now time.Time) (*int64, error) {
	var start time.Time
	switch period {
	case Week:
		midnight := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, now.Location())
		start = midnight.AddDate(0, 0, -(int(now.Weekday())+6)%7)
	case Month:
		start = monthStart(now)
	case All:
		return nil, nil
	default:
		return nil, errors.New("请选择本周、本月或全部")
	}
	value := start.UnixMilli()
	return &value, nil
}

func monthStart(now time.Time) time.Time {
	return time.Date(now.Year(), now.Month(), 1, 0, 0, 0, 0, now.Location())
}

func countApps(apps []sqlitegen.DashboardApplicationsRow, start, end int64) (Counts, []ReplyRate, []ReplyRate) {
	var counts Counts
	channels := map[string]ReplyRate{}
	targets := map[int64]ReplyRate{}
	for _, row := range apps {
		date, applied := appliedDate(row)
		inPeriod := applied && date >= start && date <= end
		greetedAt := row.GreetedAt
		if greetedAt == 0 && row.Status == string(apply.StatusGreeted) {
			greetedAt = row.CreatedAt
		}
		greeted := row.Channel == "boss" && (greetedAt != 0 || row.Status == string(apply.StatusGreeted)) && greetedAt >= start && greetedAt <= end
		if greeted || inPeriod {
			key := row.Channel
			if greeted {
				key = "boss_greeting"
			}
			channel := channels[key]
			channel.Key, channel.Label = key, channelLabel(key)
			channels[key] = addReply(channel, row.Replied != 0)
		}
		if !inPeriod {
			continue
		}
		counts.Applied++
		counts.Replied += int(row.Replied)
		counts.Interview += int(row.Interviewed)
		counts.Offer += int(row.Offered)
		target := targets[row.TargetID]
		target.Key, target.Label, target.TargetID = strconv.FormatInt(row.TargetID, 10), row.TargetName, row.TargetID
		targets[row.TargetID] = addReply(target, row.Replied != 0)
	}
	counts.ReplyRate = rate(counts.Replied, counts.Applied)
	byChannel := make([]ReplyRate, 0, len(channels))
	for _, row := range channels {
		byChannel = append(byChannel, row)
	}
	sort.Slice(byChannel, func(i, j int) bool {
		if byChannel[i].Key == "boss_greeting" || byChannel[j].Key == "boss_greeting" {
			return byChannel[i].Key == "boss_greeting"
		}
		return byChannel[i].Key < byChannel[j].Key
	})
	byTarget := make([]ReplyRate, 0, len(targets))
	for _, row := range targets {
		byTarget = append(byTarget, row)
	}
	sort.Slice(byTarget, func(i, j int) bool { return byTarget[i].TargetID < byTarget[j].TargetID })
	return counts, byChannel, byTarget
}

func appliedDate(row sqlitegen.DashboardApplicationsRow) (int64, bool) {
	switch apply.Status(row.Status) {
	case apply.StatusDraft, apply.StatusGreeted:
		return 0, false
	}
	if row.AppliedAt.Valid {
		return row.AppliedAt.Int64, true
	}
	if row.FirstApplied != 0 {
		return row.FirstApplied, true
	}
	// 旧投递没有投递时间时，明确进入正式阶段才用建档时间兜底。
	return row.CreatedAt, row.Status != string(apply.StatusClosed)
}

func rate(replied, total int) float64 {
	if total == 0 {
		return 0
	}
	return float64(replied) / float64(total)
}

func addReply(row ReplyRate, replied bool) ReplyRate {
	row.Total++
	if replied {
		row.Replied++
	}
	row.Rate = rate(row.Replied, row.Total)
	return row
}

func channelLabel(key string) string {
	switch key {
	case "boss_greeting":
		return "BOSS 打招呼"
	case "boss":
		return "BOSS 投递"
	case "official":
		return "官网网申"
	case "referral":
		return "内推"
	case "campus_talk":
		return "宣讲会"
	case "manual":
		return "手动录入"
	}
	return key
}

func intPtr(value sql.NullInt64) *int64 {
	if !value.Valid {
		return nil
	}
	return &value.Int64
}

func readThreshold(ctx context.Context, q *sqlitegen.Queries) (int, error) {
	raw, err := q.GetSetting(ctx, ThresholdKey)
	if errors.Is(err, sql.ErrNoRows) {
		return defaultThreshold, nil
	}
	if err != nil {
		return 0, err
	}
	var threshold *int
	if err := json.Unmarshal([]byte(raw), &threshold); err != nil || threshold == nil || *threshold < 0 || *threshold > 100 {
		return 0, errors.New("过线分须为 0 到 100 的整数")
	}
	return *threshold, nil
}

// SetThreshold 只在用户确认调整分数线时调用。
func (s *Service) SetThreshold(ctx context.Context, threshold int) error {
	if threshold < 0 || threshold > 100 {
		return errors.New("过线分须为 0 到 100 的整数")
	}
	return s.deps.DB.PutSetting(ctx, ThresholdKey, json.RawMessage(strconv.Itoa(threshold)))
}
