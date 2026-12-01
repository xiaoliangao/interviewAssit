package llm

import (
	"context"
	"errors"
	"net/http"
	"slices"

	"github.com/anthropics/anthropic-sdk-go"
	anthropicoption "github.com/anthropics/anthropic-sdk-go/option"
	"github.com/openai/openai-go/v3"
	openaioption "github.com/openai/openai-go/v3/option"
)

// maxListedModels 防止异常的接口一直翻页。
const maxListedModels = 2000

// ListModels 读服务商的模型列表（OpenAI 兼容接口 GET {base}/models，Anthropic GET /v1/models），
// 只用 key 鉴权、不发任何对话内容、不花 token。设置 · 模型的「测试连接」和型号候选用。
// 返回按字母排好、去重的型号名；错误同对话调用，是 *ProviderError（状态码 404、405 表示这个接口不提供列表）。
func ListModels(ctx context.Context, name string, config ProviderConfig, client *http.Client) ([]string, error) {
	baseURL, httpClient, err := providerEndpoint(name, config, client)
	if err != nil {
		return nil, err
	}
	var ids []string
	var response *http.Response
	if config.Kind == ProviderAnthropic {
		service := anthropic.NewModelService(
			anthropicoption.WithBaseURL(baseURL), anthropicoption.WithAPIKey(config.APIKey),
			anthropicoption.WithHTTPClient(httpClient), anthropicoption.WithMaxRetries(0),
			anthropicoption.WithResponseInto(&response),
		)
		pager := service.ListAutoPaging(ctx, anthropic.ModelListParams{Limit: anthropic.Int(1000)})
		for len(ids) < maxListedModels && pager.Next() {
			ids = append(ids, pager.Current().ID)
		}
		if err := pager.Err(); err != nil {
			return nil, listError(ctx, name, response, err, anthropicStreamError)
		}
	} else {
		service := openai.NewModelService(
			openaioption.WithBaseURL(baseURL), openaioption.WithAPIKey(config.APIKey),
			openaioption.WithHTTPClient(httpClient), openaioption.WithMaxRetries(0),
			openaioption.WithResponseInto(&response),
		)
		pager := service.ListAutoPaging(ctx)
		for len(ids) < maxListedModels && pager.Next() {
			ids = append(ids, pager.Current().ID)
		}
		if err := pager.Err(); err != nil {
			return nil, listError(ctx, name, response, err, openAIStreamError)
		}
	}
	slices.Sort(ids)
	return slices.Compact(ids), nil
}

// listError：读列表时超过调用方给的时限，报成连接超时（不是英文的 context deadline exceeded），其余照对话调用归类。
func listError(ctx context.Context, name string, response *http.Response, err error,
	classify func(context.Context, string, *http.Response, error) error) error {
	if errors.Is(ctx.Err(), context.DeadlineExceeded) {
		return &ProviderError{Provider: name, Kind: ErrorTransport, Cause: transportCause(context.DeadlineExceeded)}
	}
	return classify(ctx, name, response, err)
}
