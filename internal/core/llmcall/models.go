package llmcall

import (
	"context"
	"time"

	"cv/internal/llm"
)

type cachedCatalog struct {
	config  llm.ProviderConfig
	data    llm.ModelCatalog
	expires time.Time
	err     error
}

// 「测试连接」每次都探测；其它调用共用型号和窗口，也短暂记住暂不可用的列表。
func (s *Service) modelCatalog(ctx context.Context, name string, config llm.ProviderConfig, refresh bool) (llm.ModelCatalog, error) {
	s.mu.Lock()
	cached, ok := s.catalogs[name]
	s.mu.Unlock()
	if !refresh && ok && cached.config == config && s.deps.Now().Before(cached.expires) {
		return cached.data, cached.err
	}
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	data, err := llm.ListModelCatalog(ctx, name, config, nil)
	if ctx.Err() == context.Canceled {
		return data, err
	}
	life := time.Hour
	if err != nil {
		life = time.Minute
	}
	s.mu.Lock()
	s.catalogs[name] = cachedCatalog{config: config, data: data, err: err, expires: s.deps.Now().Add(life)}
	s.mu.Unlock()
	return data, err
}

func (s *Service) ContextWindow(ctx context.Context) (int, error) {
	config, err := s.snapshot(ctx)
	if err != nil {
		return 0, err
	}
	main, _, err := config.routing.Resolve(llm.TaskAssistant)
	provider, ok := config.providers[main.Provider]
	if err != nil || !ok {
		return 0, nil
	}
	catalog, err := s.modelCatalog(ctx, main.Provider, provider, false)
	if err != nil {
		return 0, ctx.Err()
	}
	return catalog.Windows[main.Model], nil
}
