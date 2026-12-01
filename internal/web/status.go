package web

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"math"
	"strings"
	"time"

	"cv/internal/store/sqlitegen"
)

type WebStatus struct {
	Providers []ProviderStatus `json:"providers"`
}

type ProviderStatus struct {
	Name       string `json:"name"`
	Role       string `json:"role"`
	Today      int64  `json:"today"`
	DailyLimit *int64 `json:"daily_limit"`
	State      string `json:"state"`
	Detail     string `json:"detail"`
}

func (s *Service) setProviderError(name string, failed bool) {
	s.statusMu.Lock()
	s.providerErrs[name] = failed
	s.statusMu.Unlock()
}

func (s *Service) Status(ctx context.Context) (WebStatus, error) {
	fields, err := s.deps.Secrets.Read()
	if err != nil {
		return WebStatus{}, errors.New("无法读取搜索服务设置")
	}
	now := s.deps.Now()
	today := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, now.Location())
	counts := make(map[string]int64, 2)
	err = s.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error {
		rows, err := sqlitegen.New(tx).WebSearchUsageToday(ctx, sqlitegen.WebSearchUsageTodayParams{
			DayStart: today.UnixMilli(), DayEnd: today.AddDate(0, 0, 1).UnixMilli(),
		})
		for _, row := range rows {
			counts[row.Provider] = row.Total
		}
		return err
	})
	if err != nil {
		return WebStatus{}, err
	}
	s.statusMu.Lock()
	defer s.statusMu.Unlock()
	primary := ProviderStatus{Name: AnySearch, Role: "primary", Today: counts[AnySearch], State: "ok", Detail: "匿名搜索"}
	if key, err := anySearchKey(fields); err != nil {
		primary.State, primary.Detail = "error", "AnySearch 密钥格式无效"
	} else if key != "" {
		primary.Detail = "已配置搜索密钥"
		primary.DailyLimit = idPointer(1000)
	}
	if s.providerErrs[AnySearch] && primary.State == "ok" {
		primary.State, primary.Detail = "error", "最近一次搜索未成功"
	}
	fallback := ProviderStatus{Name: DeepSeek, Role: "fallback", Today: counts[DeepSeek], State: "ok", Detail: "使用模型设置中的密钥"}
	if _, err := deepSeekKey(fields); errors.Is(err, errNoDeepSeekKey) {
		fallback.State, fallback.Detail = "no_key", err.Error()
	} else if err != nil || s.providerErrs[DeepSeek] {
		fallback.State, fallback.Detail = "error", "DeepSeek 密钥设置或最近一次搜索有误"
	}
	return WebStatus{Providers: []ProviderStatus{primary, fallback}}, nil
}

func (s *Service) SetAnySearchKey(ctx context.Context, key string) error {
	key = strings.TrimSpace(key)
	if key == "" || strings.ContainsAny(key, "\r\n") {
		return errors.New("请输入有效的 AnySearch 密钥")
	}
	raw, err := json.Marshal(key)
	if err != nil {
		return errors.New("无法编码 AnySearch 密钥")
	}
	return s.updateAnySearchKey(ctx, raw)
}

func (s *Service) ClearAnySearchKey(ctx context.Context) error {
	return s.updateAnySearchKey(ctx, nil)
}

func (s *Service) updateAnySearchKey(ctx context.Context, value json.RawMessage) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	err := s.deps.Secrets.Update(func(fields map[string]json.RawMessage) error {
		if value == nil {
			delete(fields, AnySearchKey)
		} else {
			fields[AnySearchKey] = value
		}
		return nil
	})
	if err != nil {
		return errors.New("无法保存 AnySearch 密钥设置")
	}
	s.setProviderError(AnySearch, false)
	return nil
}

func (s *Service) recordDeepSeek(ctx context.Context, billed bool) error {
	cost := sql.NullInt64{Valid: true}
	if billed {
		// 官方独立搜索接口每一千次有效请求 0.75 美元。
		cost.Int64 = 750
	}
	return s.recordUsage(ctx, "search", "web.search", DeepSeek, "USD", cost)
}

func (s *Service) costInCNY(ctx context.Context, cost sql.NullInt64, currency string) sql.NullInt64 {
	if !cost.Valid || cost.Int64 == 0 || currency == "CNY" {
		return cost
	}
	raw, err := s.deps.DB.GetSetting(ctx, "fx.rates")
	if err != nil {
		return sql.NullInt64{}
	}
	var rates map[string]float64
	if json.Unmarshal(raw, &rates) != nil {
		return sql.NullInt64{}
	}
	value := math.Round(float64(cost.Int64) * rates[currency])
	if rates[currency] <= 0 || value >= float64(math.MaxInt64) {
		return sql.NullInt64{}
	}
	return sql.NullInt64{Int64: int64(value), Valid: true}
}
