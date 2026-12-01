package web

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"strings"
	"time"

	"cv/internal/llm"
	"cv/internal/store/sqlitegen"
)

type WebStatus struct {
	Providers []ProviderStatus `json:"providers"`
	// Fallback 是搜索的备用（deepseek 或 openrouter）；OpenRouter 是服务商里 OpenRouter 的名称，没有时为空。
	Fallback   string `json:"fallback"`
	OpenRouter string `json:"openrouter"`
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
	via, err := s.Fallback(ctx)
	if err != nil {
		return WebStatus{}, err
	}
	account, routerErr := llm.FindOpenRouter(fields)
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
	if via == OpenRouter {
		fallback = ProviderStatus{Name: OpenRouter, Role: "fallback", Today: counts[OpenRouter], State: "ok", Detail: "使用服务商中 OpenRouter 的密钥"}
		if errors.Is(routerErr, llm.ErrNoOpenRouter) {
			fallback.State, fallback.Detail = "no_key", routerErr.Error()
		} else if routerErr != nil || s.providerErrs[OpenRouter] {
			fallback.State, fallback.Detail = "error", "OpenRouter 设置或最近一次搜索有误"
		}
	} else if _, err := deepSeekKey(fields); errors.Is(err, errNoDeepSeekKey) {
		fallback.State, fallback.Detail = "no_key", err.Error()
	} else if err != nil || s.providerErrs[DeepSeek] {
		fallback.State, fallback.Detail = "error", "DeepSeek 密钥设置或最近一次搜索有误"
	}
	return WebStatus{Providers: []ProviderStatus{primary, fallback}, Fallback: via, OpenRouter: account.Provider}, nil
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
