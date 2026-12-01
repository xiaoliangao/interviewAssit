package llm

import (
	"encoding/json"
	"errors"
	"net/url"
	"slices"
	"strings"
)

// OpenRouterHost 是 OpenRouter 的接口域名。自检把它换成本机假服务的地址，平时不改。
var OpenRouterHost = "openrouter.ai"

// ErrNoOpenRouter：Jev 或搜索选了「通过 OpenRouter」，但服务商里没有指向 OpenRouter 的那一个。
var ErrNoOpenRouter = errors.New("服务商里还没有 OpenRouter")

// OpenRouterAccount 是服务商里接口地址指向 OpenRouter 的那一个。Jev 和搜索「通过 OpenRouter」时
// 借它的地址和 key，不另存一份 key。
type OpenRouterAccount struct {
	Provider string // 服务商名称
	BaseURL  string // OpenAI 兼容地址，形如 https://openrouter.ai/api/v1
	APIKey   string
}

// APIRoot 是去掉 /v1 的地址（https://openrouter.ai/api）：Jev 的 System One 接口在它下面的 /v1/systemone。
func (a OpenRouterAccount) APIRoot() string {
	return strings.TrimSuffix(strings.TrimRight(a.BaseURL, "/"), "/v1")
}

// FindOpenRouter 在密钥文件的服务商里找 OpenRouter（OpenAI 兼容接口、地址是 OpenRouter 的域名、填了 key），
// 有几个时取名称排第一的。地址照对话调用的规则检查（非本机须 HTTPS）。
func FindOpenRouter(fields map[string]json.RawMessage) (OpenRouterAccount, error) {
	var providers map[string]ProviderConfig
	if raw := fields["providers"]; len(raw) != 0 {
		if err := json.Unmarshal(raw, &providers); err != nil {
			return OpenRouterAccount{}, errors.New("模型服务商设置格式无效")
		}
	}
	names := make([]string, 0, len(providers))
	for name := range providers {
		names = append(names, name)
	}
	slices.Sort(names)
	for _, name := range names {
		config := providers[name]
		if config.Kind != ProviderOpenAI || strings.TrimSpace(config.APIKey) == "" {
			continue
		}
		endpoint, err := url.Parse(strings.TrimSpace(config.BaseURL))
		if err != nil || !strings.EqualFold(endpoint.Hostname(), OpenRouterHost) {
			continue
		}
		base, _, err := providerEndpoint(name, config, nil)
		if err != nil {
			continue
		}
		return OpenRouterAccount{Provider: name, BaseURL: strings.TrimRight(base, "/"), APIKey: strings.TrimSpace(config.APIKey)}, nil
	}
	return OpenRouterAccount{}, ErrNoOpenRouter
}
