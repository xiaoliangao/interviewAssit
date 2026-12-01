package llm

import (
	"fmt"
	"net"
	"net/http"
	"net/url"
	"strings"

	"github.com/anthropics/anthropic-sdk-go"
	anthropicoption "github.com/anthropics/anthropic-sdk-go/option"
	"github.com/openai/openai-go/v3"
	openaioption "github.com/openai/openai-go/v3/option"
)

type ProviderKind string

const (
	ProviderOpenAI    ProviderKind = "openai"
	ProviderAnthropic ProviderKind = "anthropic"
)

type ProviderConfig struct {
	Kind    ProviderKind `json:"kind"`
	BaseURL string       `json:"base_url"`
	APIKey  string       `json:"api_key"`
}

func NewProvider(name string, config ProviderConfig, client *http.Client) (Provider, error) {
	baseURL, httpClient, err := providerEndpoint(name, config, client)
	if err != nil {
		return nil, err
	}
	if config.Kind == ProviderAnthropic {
		service := anthropic.NewMessageService(
			anthropicoption.WithBaseURL(baseURL), anthropicoption.WithAPIKey(config.APIKey),
			anthropicoption.WithHTTPClient(httpClient), anthropicoption.WithMaxRetries(0),
		)
		return &anthropicProvider{service: service}, nil
	}
	service := openai.NewChatCompletionService(
		openaioption.WithBaseURL(baseURL), openaioption.WithAPIKey(config.APIKey),
		openaioption.WithHTTPClient(httpClient), openaioption.WithMaxRetries(0),
	)
	return &openAIProvider{service: service}, nil
}

// providerEndpoint 检查 key 和接口地址（非本机须 HTTPS），返回地址和不跟随跳转的 HTTP 客户端。
func providerEndpoint(name string, config ProviderConfig, client *http.Client) (string, *http.Client, error) {
	if strings.TrimSpace(config.APIKey) == "" {
		return "", nil, &ProviderError{Provider: name, Kind: ErrorKey}
	}
	defaults := map[ProviderKind]string{
		ProviderOpenAI:    "https://api.openai.com/v1",
		ProviderAnthropic: "https://api.anthropic.com",
	}
	defaultEndpoint, ok := defaults[config.Kind]
	if !ok {
		return "", nil, fmt.Errorf("模型服务商 %q 的接口类型不受支持", name)
	}
	baseURL := strings.TrimSpace(config.BaseURL)
	if baseURL == "" {
		baseURL = defaultEndpoint
	}
	endpoint, err := url.Parse(baseURL)
	if err != nil || endpoint.Hostname() == "" || endpoint.User != nil ||
		endpoint.ForceQuery || endpoint.RawQuery != "" || endpoint.Fragment != "" {
		return "", nil, fmt.Errorf("模型服务商 %q 的接口地址无效", name)
	}
	host := endpoint.Hostname()
	if endpoint.Scheme != "https" &&
		!(endpoint.Scheme == "http" && (strings.EqualFold(host, "localhost") || net.ParseIP(host).IsLoopback())) {
		return "", nil, fmt.Errorf("模型服务商 %q 的非本机接口须使用 HTTPS", name)
	}
	httpClient := http.Client{}
	if client != nil {
		httpClient = *client
	}
	// 避免将鉴权头或请求正文转发到别的地址。
	httpClient.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	return baseURL, &httpClient, nil
}
