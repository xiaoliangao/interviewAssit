package llm

import (
	"context"
	"errors"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

// 设置 · 模型「测试连接」的错误要能看懂：超时说超时（不是英文原文），连不上说原因，控制台网址直接指出正确地址。
func TestListModelsErrors(t *testing.T) {
	slow := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		<-r.Context().Done()
	}))
	defer slow.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 200*time.Millisecond)
	defer cancel()
	_, err := ListModels(ctx, "ds", ProviderConfig{Kind: ProviderOpenAI, BaseURL: slow.URL, APIKey: "probe"}, nil)
	var pe *ProviderError
	if !errors.As(err, &pe) || pe.Kind != ErrorTransport || !strings.Contains(err.Error(), "等待响应超时") {
		t.Fatalf("超时：%v", err)
	}

	// 一个刚关掉的本机端口：连接被拒绝
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	address := "http://" + listener.Addr().String()
	listener.Close()
	_, err = ListModels(context.Background(), "local", ProviderConfig{Kind: ProviderOpenAI, BaseURL: address, APIKey: "probe"}, nil)
	if !errors.As(err, &pe) || pe.Kind != ErrorTransport || !strings.Contains(err.Error(), "连接被拒绝") {
		t.Fatalf("连不上：%v", err)
	}

	for base, want := range map[string]string{
		"https://platform.deepseek.com":      "https://api.deepseek.com",
		"https://bailian.console.aliyun.com": "compatible-mode/v1",
		"https://openrouter.ai":              "https://openrouter.ai/api/v1",
	} {
		if err := ConsoleAddressError(base); err == nil || !strings.Contains(err.Error(), want) {
			t.Fatalf("%s：%v", base, err)
		}
	}
	for _, base := range []string{"https://api.deepseek.com", "https://openrouter.ai/api/v1", "", "https://dashscope.aliyuncs.com/compatible-mode/v1"} {
		if err := ConsoleAddressError(base); err != nil {
			t.Fatalf("%s 不该报错：%v", base, err)
		}
	}
}
