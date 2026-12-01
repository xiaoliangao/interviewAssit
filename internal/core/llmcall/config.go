package llmcall

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"maps"

	"cv/internal/llm"
)

const (
	routingKey = "models.routing"
	blockedKey = "models.blocked"
)

type configuration struct {
	routing   llm.Routing
	providers map[string]llm.ProviderConfig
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

func (s *Service) HasMainModel(ctx context.Context) (bool, error) {
	routing, err := s.readRouting(ctx)
	return routing.Main.Provider != "" && routing.Main.Model != "", err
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
