package applications

import (
	"context"
	"database/sql"
	"errors"
	"strconv"
	"time"

	"cv/internal/apply"
	"cv/internal/store"
	"cv/internal/store/sqlitegen"
)

const (
	NeverImageCaptcha     = "image_captcha_or_slider"
	NeverSMSCode          = "sms_code"
	NeverOnlineAssessment = "online_assessment"
	NeverSMSRegistration  = "sms_verified_registration"
	applyWindowLength     = 2 * time.Hour
	applyPerWindow        = 2
)

type AutomationSettings struct {
	apply.Automation
	NeverAutomatic []string `json:"never_automatic"`
}

func (s *Service) AutomationSettings(ctx context.Context) (AutomationSettings, error) {
	settings, err := s.Automation(ctx)
	return AutomationSettings{Automation: settings, NeverAutomatic: []string{
		NeverImageCaptcha, NeverSMSCode, NeverOnlineAssessment, NeverSMSRegistration,
	}}, err
}

func (s *Service) Automation(ctx context.Context) (apply.Automation, error) {
	var levels apply.Automation
	err := s.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error {
		q := sqlitegen.New(tx)
		for _, field := range []struct {
			key string
			dst *apply.Level
			max apply.Level
		}{
			{"automation.apply", &levels.Apply, apply.LevelAutomat},
			{"automation.greet", &levels.Greet, apply.LevelAutomat},
			{"automation.send_resume", &levels.SendResume, apply.LevelAutomat},
		} {
			value, err := intSetting(ctx, q, field.key, int(apply.LevelFill))
			if err != nil {
				return err
			}
			*field.dst = apply.Level(value)
			if field.dst == &levels.Apply && *field.dst == apply.LevelQueue {
				return errors.New("网申没有级别 2")
			}
			if *field.dst < apply.LevelDraft || *field.dst > field.max {
				return errors.New("自动化级别设置无效")
			}
		}
		return nil
	})
	return levels, err
}

func (s *Service) SetAutomation(ctx context.Context, levels apply.Automation) error {
	if levels.Apply == apply.LevelQueue {
		return errors.New("网申没有级别 2")
	}
	if levels.Apply < apply.LevelDraft || levels.Apply > apply.LevelAutomat ||
		levels.Greet < apply.LevelDraft || levels.Greet > apply.LevelAutomat ||
		levels.SendResume < apply.LevelDraft || levels.SendResume > apply.LevelAutomat {
		return errors.New("网申级别须为 0、1 或 3，打招呼和发简历须为 0 到 3")
	}
	return s.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		q, now := sqlitegen.New(tx), s.deps.Now().UnixMilli()
		for _, field := range []struct {
			key   string
			value apply.Level
		}{
			{"automation.apply", levels.Apply}, {"automation.greet", levels.Greet},
			{"automation.send_resume", levels.SendResume},
		} {
			if err := putSetting(ctx, q, field.key, strconv.Itoa(int(field.value)), now); err != nil {
				return nil, err
			}
		}
		return []store.Change{{Table: "settings"}}, nil
	})
}

func intSetting(ctx context.Context, q *sqlitegen.Queries, key string, fallback int) (int, error) {
	raw, err := q.GetSetting(ctx, key)
	if errors.Is(err, sql.ErrNoRows) {
		return fallback, nil
	}
	if err != nil {
		return 0, err
	}
	value, err := strconv.Atoi(raw)
	if err != nil {
		return 0, errors.New("设置须为整数")
	}
	return value, nil
}

func quotaDefault(kind string) (int, error) {
	switch kind {
	case "apply":
		return 10, nil
	case "greet":
		return 40, nil
	default:
		return 0, errors.New("额度类型无效")
	}
}

func (s *Service) SetQuota(ctx context.Context, kind string, limit int) error {
	if _, err := quotaDefault(kind); err != nil {
		return err
	}
	if limit < 0 {
		return errors.New("每日额度不能为负数")
	}
	return s.deps.DB.PutSetting(ctx, "quota."+kind, []byte(strconv.Itoa(limit)))
}

func (s *Service) Quota(ctx context.Context, kind string) (apply.Quota, error) {
	now := s.deps.Now()
	day := localDay(now)
	var result apply.Quota
	err := s.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error {
		var err error
		result, err = quota(ctx, sqlitegen.New(tx), kind, day, day.AddDate(0, 0, 1))
		return err
	})
	return result, err
}

func quota(ctx context.Context, q *sqlitegen.Queries, kind string, day, next time.Time) (apply.Quota, error) {
	fallback, err := quotaDefault(kind)
	if err != nil {
		return apply.Quota{}, err
	}
	limit, err := intSetting(ctx, q, "quota."+kind, fallback)
	if err != nil {
		return apply.Quota{}, err
	}
	if limit < 0 {
		return apply.Quota{}, errors.New("每日额度设置无效")
	}
	used, err := countQuota(ctx, q, kind, day, next)
	return apply.Quota{Kind: kind, Limit: limit, Used: used, Remaining: max(0, limit-used)}, err
}

func countQuota(ctx context.Context, q *sqlitegen.Queries, kind string, start, end time.Time) (int, error) {
	count, err := q.ApplicationQuotaUsed(ctx, sqlitegen.ApplicationQuotaUsedParams{
		Kind: kind, FromMs: start.UnixMilli(), UntilMs: end.UnixMilli(),
	})
	return int(count), err
}

func localDay(now time.Time) time.Time {
	return time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, now.Location())
}

type ApplyAllowance struct {
	Quota     apply.Quota `json:"quota"`
	Available bool        `json:"available"`
	NextAt    *int64      `json:"next_at"`
}

// ApplyWindow 按本地日历日和从午夜起的两小时段计，意图和待核实动作已占额度。
func (s *Service) ApplyWindow(ctx context.Context) (ApplyAllowance, error) {
	now := s.deps.Now()
	day := localDay(now)
	nextDay := day.AddDate(0, 0, 1)
	start := day.Add(now.Sub(day).Truncate(applyWindowLength))
	end := start.Add(applyWindowLength)
	if end.After(nextDay) {
		end = nextDay
	}
	var result ApplyAllowance
	err := s.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error {
		q := sqlitegen.New(tx)
		daily, err := quota(ctx, q, "apply", day, nextDay)
		if err != nil {
			return err
		}
		result.Quota = daily
		if daily.Remaining == 0 {
			next := nextDay.UnixMilli()
			result.NextAt = &next
			return nil
		}
		used, err := countQuota(ctx, q, "apply", start, end)
		if err != nil {
			return err
		}
		if used >= applyPerWindow {
			next := end.UnixMilli()
			result.NextAt = &next
			return nil
		}
		result.Available = true
		return nil
	})
	return result, err
}

func (s *Service) NextApplyWindow(ctx context.Context) (time.Time, error) {
	available, err := s.ApplyWindow(ctx)
	if err != nil || available.NextAt == nil {
		return time.Time{}, err
	}
	return time.UnixMilli(*available.NextAt), nil
}
