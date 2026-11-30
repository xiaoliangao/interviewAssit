package llm_test

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"cv/internal/llm"
)

type wireBlock struct {
	Type      string          `json:"type"`
	Text      string          `json:"text"`
	ToolUseID string          `json:"tool_use_id"`
	IsError   bool            `json:"is_error"`
	Cache     json.RawMessage `json:"cache_control"`
}

type wireTool struct {
	Name     string `json:"name"`
	Function struct {
		Name string `json:"name"`
	} `json:"function"`
	Cache       json.RawMessage `json:"cache_control"`
	InputSchema json.RawMessage `json:"input_schema"`
}

type wireRequest struct {
	Stream   bool `json:"stream"`
	System   []wireBlock
	Tools    []wireTool
	Messages []struct {
		Role       string
		Content    json.RawMessage
		ToolCallID string `json:"tool_call_id"`
	}
}

func TestProviderRequestsAndStreaming(t *testing.T) {
	for _, kind := range []llm.ProviderKind{llm.ProviderAnthropic, llm.ProviderOpenAI} {
		t.Run(string(kind), func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, request *http.Request) {
				defer request.Body.Close()
				var body json.RawMessage
				if err := json.NewDecoder(request.Body).Decode(&body); err != nil {
					t.Error(err)
					http.Error(w, "bad request", http.StatusBadRequest)
					return
				}
				var wire wireRequest
				if err := json.Unmarshal(body, &wire); err != nil || !wire.Stream || len(wire.Tools) != 2 {
					t.Errorf("请求体未带流式或工具配置：%s，%v", body, err)
					http.Error(w, "bad request", http.StatusBadRequest)
					return
				}
				w.Header().Set("Content-Type", "text/event-stream")
				switch kind {
				case llm.ProviderAnthropic:
					checkAnthropicRequest(t, request, wire, string(body))
					writeAnthropicStream(w, wire.Tools[0].Name, wire.Tools[1].Name)
				case llm.ProviderOpenAI:
					checkOpenAIRequest(t, request, wire, string(body))
					writeOpenAIStream(w, wire.Tools[0].Function.Name, wire.Tools[1].Function.Name)
				}
			}))
			defer server.Close()
			gateway := testGateway(t, kind, server)
			var sentences []string
			result, err := gateway.Call(t.Context(), llm.CallRequest{
				Task: llm.TaskAssistant, SystemPrompt: "系统提示", AboutYou: "关于你",
				Messages: []llm.Message{
					{Role: llm.RoleUser, Parts: []llm.Part{{Text: "原问题"}}},
					{Role: llm.RoleAssistant, Parts: []llm.Part{
						{Text: "上次回答"},
						{ToolCall: &llm.ToolCall{ID: "first", Name: "web.fetch", Arguments: "{}"}},
						{ToolCall: &llm.ToolCall{ID: "second", Name: "echo", Arguments: "{}"}},
					}},
					{Role: llm.RoleEvent, Event: &llm.ConversationEvent{Text: "工作已完成"}},
					{Role: llm.RoleTool, Parts: []llm.Part{{ToolResult: &llm.ToolResult{CallID: "first", Text: "已中断", IsError: true}}}},
					{Role: llm.RoleTool, Parts: []llm.Part{{ToolResult: &llm.ToolResult{CallID: "second", Text: "已有结果"}}}},
					{Role: llm.RoleUser, Parts: []llm.Part{{Text: "接着做"}}},
				},
				Tools: []llm.ToolDefinition{
					{Name: "web.fetch", Description: "读取页面", InputSchema: map[string]any{
						"type": "object", "properties": map[string]any{"n": map[string]any{"type": "integer"}}, "required": []string{"n"},
					}},
					{Name: "echo", Description: "读取样例"},
				},
				OnSentence: func(sentence llm.Sentence) error {
					sentences = append(sentences, sentence.Text)
					return nil
				},
			})
			if err != nil {
				t.Fatal(err)
			}
			if result.Text() != "收到。" || !reflect.DeepEqual(sentences, []string{"收到。"}) ||
				result.Usage != (llm.TokenUsage{Reported: true, InputTokens: 20, OutputTokens: 4, CacheReadTokens: 8, CacheWriteTokens: 2}) ||
				result.ReportedModel != "seen" {
				t.Fatalf("流式输出或用量错误：%+v，%v", result, sentences)
			}
			var calls []llm.ToolCall
			for _, part := range result.Message.Parts {
				if part.ToolCall != nil {
					calls = append(calls, *part.ToolCall)
				}
				if thought := part.Thinking; thought != nil && (thought.Text != "思考" || thought.Model != result.Model) {
					t.Fatalf("思考来源错误：%+v", thought)
				}
			}
			if !reflect.DeepEqual(calls, []llm.ToolCall{
				{ID: "call0", Name: "web.fetch", Arguments: `{"n":1}`},
				{ID: "call1", Name: "echo", Arguments: "{}"},
			}) || len(result.Message.Parts) != 4 {
				t.Fatalf("工具调用顺序、参数或思考块错误：%+v，%+v", calls, result.Message.Parts)
			}
		})
	}
}

func checkAnthropicRequest(t *testing.T, request *http.Request, wire wireRequest, raw string) {
	t.Helper()
	if request.URL.Path != "/v1/messages" || request.Header.Get("X-Api-Key") != "sample-test-key" {
		t.Errorf("Anthropic 路径或鉴权头错误：%s", request.URL.Path)
	}
	if strings.Count(raw, `"cache_control"`) != 4 || len(wire.System) != 2 || len(wire.Messages) != 3 {
		t.Errorf("Anthropic 请求未包含四个正确的缓存位置：%s", raw)
		return
	}
	if len(wire.Tools[0].Cache) != 0 || len(wire.Tools[1].Cache) == 0 ||
		len(wire.System[0].Cache) == 0 || len(wire.System[1].Cache) == 0 ||
		!strings.Contains(string(wire.Tools[0].InputSchema), `"required":["n"]`) {
		t.Errorf("工具或系统缓存位置错误：%s", raw)
	}
	var last []wireBlock
	if err := json.Unmarshal(wire.Messages[2].Content, &last); err != nil || len(last) != 4 {
		t.Errorf("Anthropic 用户、事件和工具结果未合并：%s", raw)
		return
	}
	if wire.Messages[0].Role != "user" || wire.Messages[1].Role != "assistant" || wire.Messages[2].Role != "user" ||
		last[0].ToolUseID != "first" || !last[0].IsError || last[1].ToolUseID != "second" ||
		last[2].Text != "[App 通知] 工作已完成" || len(last[2].Cache) != 0 ||
		last[3].Text != "接着做" || len(last[3].Cache) == 0 {
		t.Errorf("Anthropic 历史或缓存标记错误：%s", raw)
	}
}

func checkOpenAIRequest(t *testing.T, request *http.Request, wire wireRequest, raw string) {
	t.Helper()
	if request.URL.Path != "/chat/completions" || request.Header.Get("Authorization") != "Bearer sample-test-key" {
		t.Errorf("OpenAI 路径或鉴权头错误：%s", request.URL.Path)
	}
	if strings.Contains(raw, `"cache_control"`) || len(wire.Messages) != 6 {
		t.Errorf("兼容接口的消息体错误：%s", raw)
		return
	}
	var roles []string
	for _, message := range wire.Messages {
		roles = append(roles, message.Role)
	}
	if !reflect.DeepEqual(roles, []string{"system", "user", "assistant", "tool", "tool", "user"}) ||
		wire.Messages[3].ToolCallID != "first" || wire.Messages[4].ToolCallID != "second" ||
		!strings.Contains(string(wire.Messages[3].Content), "[工具出错]") ||
		!strings.Contains(string(wire.Messages[5].Content), `[App 通知] 工作已完成\n\n接着做`) {
		t.Errorf("工具结果或事件未按接口要求编码：%s", raw)
	}
}

func writeAnthropicStream(w http.ResponseWriter, first, second string) {
	for _, data := range []string{
		`{"type":"message_start","message":{"id":"msg","type":"message","role":"assistant","model":"seen","content":[],"stop_reason":null,"usage":{"input_tokens":10,"output_tokens":1,"cache_read_input_tokens":8,"cache_creation_input_tokens":2}}}`,
		`{"type":"content_block_start","index":0,"content_block":{"type":"thinking","thinking":"","signature":""}}`,
		`{"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"思考"}}`,
		`{"type":"content_block_delta","index":0,"delta":{"type":"signature_delta","signature":"sample-signature"}}`,
		`{"type":"content_block_stop","index":0}`,
		`{"type":"content_block_start","index":1,"content_block":{"type":"text","text":""}}`,
		`{"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":"收到。"}}`,
		`{"type":"content_block_stop","index":1}`,
		fmt.Sprintf(`{"type":"content_block_start","index":2,"content_block":{"type":"tool_use","id":"call0","name":%q,"input":{}}}`, first),
		`{"type":"content_block_delta","index":2,"delta":{"type":"input_json_delta","partial_json":"{\"n\":"}}`,
		`{"type":"content_block_delta","index":2,"delta":{"type":"input_json_delta","partial_json":"1}"}}`,
		`{"type":"content_block_stop","index":2}`,
		fmt.Sprintf(`{"type":"content_block_start","index":3,"content_block":{"type":"tool_use","id":"call1","name":%q,"input":{}}}`, second),
		`{"type":"content_block_stop","index":3}`,
		`{"type":"message_delta","delta":{"stop_reason":"tool_use"},"usage":{"output_tokens":4}}`,
		`{"type":"message_stop"}`,
	} {
		var event struct{ Type string }
		_ = json.Unmarshal([]byte(data), &event)
		fmt.Fprintf(w, "event: %s\ndata: %s\n\n", event.Type, data)
	}
}

func writeOpenAIStream(w http.ResponseWriter, first, second string) {
	for _, data := range []string{
		`{"model":"seen","choices":[{"index":0,"delta":{"reasoning_content":"思考"}}]}`,
		fmt.Sprintf(`{"model":"seen","choices":[{"index":0,"delta":{"content":"收到。","tool_calls":[{"index":1,"id":"call1","type":"function","function":{"name":%q,"arguments":"{}"}},{"index":0,"id":"call0","type":"function","function":{"name":%q,"arguments":"{\"n\":"}}]}}]}`, second, first),
		`{"model":"seen","choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"function":{"arguments":"1}"}}]},"finish_reason":"tool_calls"}]}`,
		`{"model":"seen","choices":[],"usage":{"prompt_tokens":20,"completion_tokens":4,"prompt_cache_hit_tokens":8,"prompt_tokens_details":{"cache_write_tokens":2}}}`,
		"[DONE]",
	} {
		fmt.Fprintf(w, "data: %s\n\n", data)
	}
}

func TestProviderErrorsAreClassified(t *testing.T) {
	for _, test := range []struct {
		kind   llm.ProviderKind
		status int
		body   string
		want   llm.ErrorKind
		times  int
	}{
		{llm.ProviderOpenAI, 401, `{"error":{"code":"invalid_api_key","message":"sample-private-error"}}`, llm.ErrorKey, 1},
		{llm.ProviderOpenAI, 429, `{"error":{"code":"insufficient_quota","message":"sample-private-error"}}`, llm.ErrorBalance, 1},
		{llm.ProviderOpenAI, 503, "sample-private-error", llm.ErrorService, 3},
		{llm.ProviderAnthropic, 400, `{"type":"error","error":{"type":"invalid_request_error","message":"Your credit balance is too low. sample-private-error"}}`, llm.ErrorBalance, 1},
		{llm.ProviderAnthropic, 200, "event: error\ndata: {\"type\":\"error\",\"error\":{\"type\":\"overloaded_error\",\"message\":\"sample-private-error\"}}\n\n", llm.ErrorService, 3},
	} {
		t.Run(fmt.Sprintf("%s %d", test.kind, test.status), func(t *testing.T) {
			var requests atomic.Int32
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				requests.Add(1)
				if test.status == 200 {
					w.Header().Set("Content-Type", "text/event-stream")
				} else {
					w.Header().Set("Content-Type", "application/json")
				}
				w.WriteHeader(test.status)
				fmt.Fprint(w, test.body)
			}))
			defer server.Close()
			gateway := testGateway(t, test.kind, server)
			result, err := gateway.Call(t.Context(), llm.CallRequest{
				Task:     llm.TaskAssistant,
				Messages: []llm.Message{{Role: llm.RoleUser, Parts: []llm.Part{{Text: "样例"}}}},
			})
			var serviceErr *llm.ProviderError
			if !errors.As(err, &serviceErr) || serviceErr.Kind != test.want ||
				serviceErr.Provider != "test" || result.Attempt != test.times || strings.Contains(err.Error(), "sample-private-error") {
				t.Fatalf("错误分类、重试次数或错误内容不符：%v，%+v", err, result)
			}
			if len := int(requests.Load()); len != test.times {
				t.Errorf("HTTP 实际请求 %d 次，预期 %d 次", len, test.times)
			}
		})
	}
}

func testGateway(t *testing.T, kind llm.ProviderKind, server *httptest.Server) llm.Gateway {
	t.Helper()
	provider, err := llm.NewProvider("test", llm.ProviderConfig{Kind: kind, BaseURL: server.URL, APIKey: "sample-test-key"}, server.Client())
	if err != nil {
		t.Fatal(err)
	}
	return llm.Gateway{
		Providers: map[string]llm.Provider{"test": provider},
		Routing: llm.Routing{Tiers: map[llm.Tier]llm.ModelRef{
			llm.TierStrong: {Provider: "test", Model: "configured"},
		}},
		RetryBase: time.Millisecond,
	}
}
