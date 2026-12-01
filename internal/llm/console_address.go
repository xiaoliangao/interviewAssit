package llm

import (
	"fmt"
	"net/url"
	"strings"
)

// 常见的「把控制台网址当成接口地址」：填的是登录后看 key 的网站，不是 API。保存和测试连接时直接指出正确的接口地址。
var consoleHosts = map[string]struct{ product, api string }{
	"platform.deepseek.com":      {"DeepSeek 控制台", "https://api.deepseek.com"},
	"chat.deepseek.com":          {"DeepSeek 对话网页", "https://api.deepseek.com"},
	"www.deepseek.com":           {"DeepSeek 官网", "https://api.deepseek.com"},
	"bailian.console.aliyun.com": {"百炼控制台", "https://dashscope.aliyuncs.com/compatible-mode/v1"},
	"platform.openai.com":        {"OpenAI 控制台", "https://api.openai.com/v1"},
	"platform.moonshot.cn":       {"Kimi 开放平台", "https://api.moonshot.cn/v1"},
}

// ConsoleAddressError：地址是控制台或官网时返回一句说明（附正确的接口地址），否则返回 nil。
// OpenRouter 的接口在 /api/v1 下面，只填域名也算。
func ConsoleAddressError(baseURL string) error {
	u, err := url.Parse(strings.TrimSpace(baseURL))
	if err != nil {
		return nil
	}
	host := strings.ToLower(u.Hostname())
	if c, ok := consoleHosts[host]; ok {
		return fmt.Errorf("这是%s的网址，不是接口地址；接口地址填 %s", c.product, c.api)
	}
	if host == "openrouter.ai" && !strings.HasPrefix(u.Path, "/api/") {
		return fmt.Errorf("OpenRouter 的接口地址是 https://openrouter.ai/api/v1")
	}
	return nil
}
