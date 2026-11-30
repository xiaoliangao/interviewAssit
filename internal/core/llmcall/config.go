package llmcall

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"math"
	"strings"

	"cv/internal/llm"
)

const (
	routingKey       = "models.routing"
	priceKey         = "models.prices"
	fxKey            = "fx.rates"
	budgetKey        = "budget.monthly_cny"
	blockedKey       = "models.blocked"
	defaultBudgetCNY = 100
	microsPerCNY     = 1_000_000
)

type configuration struct {
	routing   llm.Routing
	providers map[string]llm.ProviderConfig
	prices    map[llm.ModelRef]llm.Price
	rates     map[string]json.Number
	epochs    map[string]uint64
}

func (s *Service) snapshot(ctx context.Context) (configuration, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	result := configuration{epochs: maps.Clone(s.providerEpoch)}
	var err error
	result.providers, err = s.readProviders()
	if err != nil {
		return result, err
	}
	result.routing, err = s.readRouting(ctx)
	if err != nil {
		return result, err
	}
	prices, err := s.readPrices(ctx)
	if err != nil {
		return result, err
	}
	result.prices = make(map[llm.ModelRef]llm.Price, len(prices))
	for key, price := range prices {
		name, model, ok := strings.Cut(key, "/")
		if ok && name != "" && model != "" && hasPrice(price) {
			result.prices[llm.ModelRef{Provider: name, Model: model}] = price
		}
	}
	err = s.readSetting(ctx, fxKey, &result.rates)
	return result, err
}

func (s *Service) readSetting(ctx context.Context, key string, target any) error {
	raw, err := s.deps.DB.GetSetting(ctx, key)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	if err := json.Unmarshal(raw, target); err != nil {
		return fmt.Errorf("设置 %s 的格式无效", key)
	}
	return nil
}

func (s *Service) putSetting(ctx context.Context, key string, value any) error {
	raw, err := json.Marshal(value)
	if err != nil {
		return err
	}
	return s.deps.DB.PutSetting(ctx, key, raw)
}

func (s *Service) readRouting(ctx context.Context) (llm.Routing, error) {
	var routing llm.Routing
	err := s.readSetting(ctx, routingKey, &routing)
	if routing.Tiers == nil {
		routing.Tiers = make(map[llm.Tier]llm.ModelRef)
	}
	if routing.Tasks == nil {
		routing.Tasks = make(map[llm.Task]llm.TaskRoute)
	}
	return routing, err
}

func (s *Service) readPrices(ctx context.Context) (map[string]llm.Price, error) {
	prices := make(map[string]llm.Price)
	err := s.readSetting(ctx, priceKey, &prices)
	if prices == nil {
		prices = make(map[string]llm.Price)
	}
	return prices, err
}

func (s *Service) readProviders() (map[string]llm.ProviderConfig, error) {
	fields, err := s.deps.Secrets.Read()
	if err != nil {
		return nil, err
	}
	return decodeProviders(fields["providers"])
}

func decodeProviders(raw json.RawMessage) (map[string]llm.ProviderConfig, error) {
	var providers map[string]llm.ProviderConfig
	if len(raw) != 0 {
		if err := json.Unmarshal(raw, &providers); err != nil {
			return nil, errors.New("密钥文件中的模型服务商格式无效")
		}
	}
	if providers == nil {
		providers = make(map[string]llm.ProviderConfig)
	}
	return providers, nil
}

func (s *Service) readBudget(ctx context.Context) (int64, error) {
	value := float64(defaultBudgetCNY)
	if err := s.readSetting(ctx, budgetKey, &value); err != nil {
		return 0, err
	}
	return budgetMicros(value)
}

func budgetMicros(cny float64) (int64, error) {
	micro := math.Round(cny * microsPerCNY)
	if math.IsNaN(micro) || cny < 0 || micro >= math.Exp2(63) {
		return 0, errors.New("月度上限须为有效的非负人民币金额")
	}
	return int64(micro), nil
}

func validCurrency(value string) bool {
	if len(value) != 3 {
		return false
	}
	for i := range len(value) {
		if value[i] < 'A' || value[i] > 'Z' {
			return false
		}
	}
	return true
}

func hasPrice(price llm.Price) bool {
	return validCurrency(price.Currency) && price.InputMicroPerMillion >= 0 && price.OutputMicroPerMillion >= 0 &&
		price.ReadMicroPerMillion >= 0 && price.WriteMicroPerMillion >= 0
}
