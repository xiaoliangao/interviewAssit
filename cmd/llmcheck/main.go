package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"time"

	"cv/internal/llm"
)

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt)
	defer stop()
	if err := run(ctx, os.Args[1:]); err != nil && !errors.Is(err, flag.ErrHelp) {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

func run(ctx context.Context, args []string) error {
	if len(args) == 0 || args[0] == "-h" || args[0] == "--help" || args[0] == "help" {
		fmt.Fprintln(os.Stderr, "用法：llmcheck {anthropic-cache|stream-tool} -provider 服务商 -model 模型 [-secrets 路径]；llmcheck greet-eval [--real] [--data-dir 目录] [--target 方向编号] 岗位编号...")
		return nil
	}
	mode := args[0]
	if mode == "greet-eval" {
		return greetEval(ctx, args[1:])
	}
	if mode != "anthropic-cache" && mode != "stream-tool" {
		return fmt.Errorf("不支持的检查命令 %q", mode)
	}
	defaultSecrets := ""
	if dir, err := os.UserConfigDir(); err == nil {
		defaultSecrets = filepath.Join(dir, "CV", "secrets.json")
	}
	flags := flag.NewFlagSet(mode, flag.ContinueOnError)
	secrets := flags.String("secrets", defaultSecrets, "权限为 0600 的密钥文件")
	providerName := flags.String("provider", "anthropic", "providers 中的服务商名称")
	model := flags.String("model", "", "模型标识")
	timeout := flags.Duration("timeout", 2*time.Minute, "检查总超时")
	if err := flags.Parse(args[1:]); err != nil {
		return err
	}
	if *secrets == "" || *providerName == "" || *model == "" || *timeout <= 0 || flags.NArg() != 0 {
		return errors.New("请提供密钥文件、服务商名称、模型标识和有效的超时")
	}

	config, err := loadProvider(*secrets, *providerName)
	if err != nil {
		return err
	}
	if mode == "anthropic-cache" && config.Kind != llm.ProviderAnthropic {
		return errors.New("anthropic-cache 需要 Anthropic 接口")
	}
	provider, err := llm.NewProvider(*providerName, config, nil)
	if err != nil {
		return err
	}
	gateway := &llm.Gateway{
		Providers: map[string]llm.Provider{*providerName: provider},
		Routing: llm.Routing{Tiers: map[llm.Tier]llm.ModelRef{
			llm.TierStrong: {Provider: *providerName, Model: *model},
		}},
	}
	ctx, cancel := context.WithTimeout(ctx, *timeout)
	defer cancel()
	if mode == "anthropic-cache" {
		return checkCache(ctx, gateway)
	}
	return checkStreamTool(ctx, gateway)
}

func loadProvider(path, name string) (llm.ProviderConfig, error) {
	var config llm.ProviderConfig
	file, err := os.Open(path)
	if err != nil {
		return config, errors.New("无法打开 secrets.json")
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil || !info.Mode().IsRegular() || info.Mode().Perm() != 0600 {
		return config, errors.New("secrets.json 须为权限 0600 的普通文件")
	}
	var contents struct {
		Providers map[string]llm.ProviderConfig `json:"providers"`
	}
	decoder := json.NewDecoder(file)
	if err := decoder.Decode(&contents); err != nil {
		return config, errors.New("无法解析 secrets.json")
	}
	if _, err := decoder.Token(); err != io.EOF {
		return config, errors.New("无法解析 secrets.json")
	}
	config, ok := contents.Providers[name]
	if !ok {
		return config, fmt.Errorf("secrets.json 缺少服务商 %q", name)
	}
	return config, nil
}

func checkCache(ctx context.Context, gateway *llm.Gateway) error {
	var passages strings.Builder
	for chapter := 1; chapter <= 260; chapter++ {
		fmt.Fprintf(&passages, "Sample chapter %d. The reading room has one cabinet for each year. The clerk records how many books are moved and checks the inventory before closing.\n", chapter)
	}
	request := llm.CallRequest{
		Task: llm.TaskAssistant, PromptVersion: "llmcheck-cache-v1", MaxTokens: 32,
		SystemPrompt: "Reply with only the short confirmation OK. The following synthetic sample is static context.\n\n" + passages.String(),
		AboutYou:     "Synthetic test context for a fictional reader.",
		Messages:     []llm.Message{{Role: llm.RoleUser, Parts: []llm.Part{{Text: "Confirm that the sample is available."}}}},
	}
	for attempt := 1; attempt <= 2; attempt++ {
		result, err := gateway.Call(ctx, request)
		if err != nil {
			return err
		}
		fmt.Printf("request=%d cache_read_tokens=%d cache_write_tokens=%d\n", attempt, result.Usage.CacheReadTokens, result.Usage.CacheWriteTokens)
		if attempt == 2 && result.Usage.CacheReadTokens <= 0 {
			return errors.New("第二次请求未读到 Anthropic 提示词缓存")
		}
	}
	return nil
}

func checkStreamTool(ctx context.Context, gateway *llm.Gateway) error {
	const toolName = "echo_sample"
	request := llm.CallRequest{
		Task: llm.TaskAssistant, PromptVersion: "llmcheck-stream-v1",
		SystemPrompt: "For the initial question call echo_sample exactly once. After receiving its result, answer in one short sentence without calling a tool again.",
		Messages:     []llm.Message{{Role: llm.RoleUser, Parts: []llm.Part{{Text: "Call echo_sample now to read the sample."}}}},
		Tools: []llm.ToolDefinition{{
			Name: toolName, Description: "Returns a locally fixed synthetic sample.",
			InputSchema: map[string]any{"type": "object", "properties": map[string]any{}},
		}},
	}
	first, err := gateway.Call(ctx, request)
	if err != nil {
		return err
	}
	var call *llm.ToolCall
	for _, part := range first.Message.Parts {
		if part.ToolCall != nil {
			if call != nil || part.ToolCall.Name != toolName || part.ToolCall.ID == "" || !json.Valid([]byte(part.ToolCall.Arguments)) {
				return errors.New("收到意外的工具调用")
			}
			call = part.ToolCall
		}
	}
	if call == nil {
		return errors.New("流式响应未返回工具调用")
	}
	request.Messages = append(request.Messages, first.Message, llm.Message{Role: llm.RoleTool, Parts: []llm.Part{{
		ToolResult: &llm.ToolResult{CallID: call.ID, Text: "The synthetic sample is ready."},
	}}})
	sentences := 0
	attempt := 0
	request.OnSentence = func(sentence llm.Sentence) error {
		if sentence.Attempt != attempt {
			attempt, sentences = sentence.Attempt, 0
		}
		sentences++
		return nil
	}
	second, err := gateway.Call(ctx, request)
	if err != nil {
		return err
	}
	for _, part := range second.Message.Parts {
		if part.ToolCall != nil {
			return errors.New("模型收到工具结果后再次调用了工具")
		}
	}
	if sentences == 0 || second.Attempt != attempt {
		return errors.New("最终流式响应未收到文字")
	}
	fmt.Printf("tool_calls=1 streamed_sentences=%d\n", sentences)
	return nil
}
