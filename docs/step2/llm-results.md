# 模型层验收与接线

| 项目 | 验收结果 |
| --- | --- |
| LLM-02 | `TestGatewayStructuredOutput` 验证按 JSON Schema 请求，校验失败后重试一次，再失败返回 `*llm.StructuredOutputError`。覆盖本地 `$ref`、大整数和多余 JSON 值。 |
| LLM-03 | `TestGatewayFallbackAndAccounting` 验证 429、503、429 后切换备用模型，4 次请求各生成一笔账。`TestProviderErrorsAreClassified` 核对 HTTP 实际请求次数，确认 SDK 未另行重试。 |
| LLM-04 服务商错误 | 本地 HTTP 和脚本测试覆盖无效密钥、额度不足、Anthropic 余额不足、取消以及服务商归属。 |
| LLM-05 | `TestProviderRequestsAndStreaming` 检查 Anthropic 的最后一个工具说明、系统提示、「关于你」和最新消息各有缓存标记，也检查 OpenAI 载荷无缓存标记。两边都验证流式文字、思考、多个工具调用和缓存读写用量。 |
| LLM-06 | `llmcheck anthropic-cache` 连续发两次同一份合成对话，第二次缓存读取量为零时退出失败。真实服务和真实密钥待验。 |
| LLM-07 | 同一测试检查 App 事件与相邻用户消息合并、多个工具结果保留其对应调用编号。OpenAI Chat Completions 的协议为每个调用单独发送一条 `tool` 消息，所以一批结果在其线上可以出现连续的 `tool` 角色。 |
| LLM-08 | `TestGatewayFallbackAndAccounting` 验证返回换模型事件，旧模型的思考从备用请求移除，文字和工具调用保留。 |
| LLM-09 | `TestRoutingTaskTiersAndOverrides` 验证三档、任务覆盖和备用模型。`TaskReadWeb` 独立调用时走快档，账单任务字段为 `web.fetch`。 |
| LLM-10 | 结构化校验和切换备用模型的测试检查结果的模型和提示词版本。 |
| LLM-11 | `TestGatewayRestoresOnlyCompleteSentences` 覆盖跨片占位符、跨片小数和正常结束时的最后一句。取消、截断测试确认未完成的尾句没有发出。 |

运行项目验收命令

```sh
go test ./internal/llm/ ./internal/llm/faux/... ./internal/llm/chat/... ./internal/voice/... ./cmd/llmcheck/... && go vet ./internal/llm/ ./internal/llm/faux/... ./cmd/llmcheck/...
```

## 调用编排与助手接线

- 配置 `llm.Gateway{Routing, Providers, Prices, Record}`。`Routing.Resolve(task)` 取任务单独指定的模型或任务档位。备用模型也在任务覆盖中设置。同一任务需要改档时可填 `TaskRoute.Tier`。网关配置在使用期间保持只读。
- `Gateway.Call(ctx, llm.CallRequest{…})` 接收已脱敏的系统提示、关于你、消息和工具描述。解析任务传 `OutputSchema` 并用 `result.JSON` 获取已校验、尚未还原的 JSON。网关把原始 schema 加入系统提示，两种接口都使用 Go 校验最终结果。工具参数的类型转换和校验由助手处理。
- `result.Model` 是实际选中的服务商与配置模型。`result.ReportedModel` 是服务商报告的型号，可能是配置别名对应的版本。`result.PromptVersion` 回传请求的提示词版本。
- `Message.Parts` 按原顺序存文字、带来源和必要签名的思考、工具调用和结果。将 `result.Message` 作为助手记录，工具结果用 `RoleTool` 与 `ToolResult{CallID, Text, IsError}`。保留调用顺序和编号。按模型约束映射的工具名会在解析响应时还原。工具参数用字符串保留原始片段，助手可校验或标记中断。中断后应补齐每个已保存调用的结果再组装历史。
- 输入 `PreviousModel` 后，网关会在切换当次的输入加入换模型通知。保存该次结果时，可用 `result.ModelChange.Message()` 写一条持久事件，再把当前模型作为下一次的 `PreviousModel`。普通 App 通知用 `Message{Role: RoleEvent, Event: &ConversationEvent{Text: …}}`。
- `OnSentence` 同步回调。展示或合成前传入 `Restorer` 并检查 `Sentence.RestoreError`。`Sentence.Attempt` 从 1 开始，可用于处理重试期间已收到的分句。成功结果的 `Attempt` 对应最终答案。输出截断时返回 `*llm.IncompleteOutputError` 和已收集的部分回答，未完成的文字尾句留在原始响应中。
- `*llm.ProviderError` 带 `Provider`、`Kind` 和状态码。`ErrorKey`、`ErrorBalance` 可由上游送入待处理，`ErrorContextLength` 和 `*llm.IncompleteOutputError` 可接助手压缩重试。每个模型最多尝试三次可重试的服务错误，退避尊重 `Retry-After`。调用预算、任务持久化和助手循环由上游编排。
- `Record` 对每次取回的请求结果同步调用一次。取消推理时仍使用可写的上下文记账，记账失败返回 `*llm.AccountingError`。`TokenUsage.InputTokens` 含缓存读写。`Reported` 为假时，映射数据库对应的可空用量。价格单位为每百万 token 的原币种微单位，四类价格分别对应未缓存输入、输出、缓存读、缓存写。合计四舍五入到微单位。价格或用量未知时 `CostMicro` 为空。`TraceID`、`TaskID`、`ConversationID` 由调用者填写。
- `faux.New(faux.Step{…}, ...)` 可作为 `llm.Provider` 注入。`Deltas` 模拟分片，`Parts` 可带多个工具调用，`Wait` 用于控制取消时机，`Err` 支持服务商错误与截断，`Requests()` 供测试核对实际发送的历史。

## 真实调用

命令读取应用数据目录中权限为 `0600` 的 `secrets.json`，`-provider` 对应其中 `providers` 的键。可传 `-secrets` 指向其他文件。Anthropic 缓存检查使用合成前缀达到常见模型的缓存门槛。 [Anthropic 缓存最低长度与用量字段](https://platform.claude.com/docs/en/build-with-claude/prompt-caching#cache-limitations)

```sh
go run ./cmd/llmcheck anthropic-cache -provider anthropic -model "$CLAUDE_MODEL"
go run ./cmd/llmcheck stream-tool -provider anthropic -model "$CLAUDE_MODEL"
go run ./cmd/llmcheck stream-tool -provider deepseek -model "$DEEPSEEK_MODEL"
```

缓存检查以第二行 `cache_read_tokens > 0` 为通过。工具检查发送一次合成工具请求，再回填本地固定文字，最后打印 `tool_calls=1` 和收到的分句数。

两条命令已通过本地假服务端检查。缓存命令两次发送相同请求，第二行报告合成的 `cache_read_tokens=5000`。工具命令完成一次调用和回填，报告 `tool_calls=1 streamed_sentences=1`。
