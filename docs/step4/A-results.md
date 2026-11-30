# 第 4 步 A 助手后端接线

## App

在启动任务队列前调用 `agent.New(agent.Deps{DB: db, Queue: queue, Caller: caller, Compactor: compactor, Proposals: proposalService, Publish: publish, Log: logger.Log, Now: now})`。构造时自动注册 `agent_turn` 和持久任务完成观察器。卡片服务的 `Decided` 接 `assistant.ProposalDecided`，可用闭包解决两个服务的构造顺序。普通通知可调 `assistant.AppendEvent(ctx, id, text)`。

`Deps.Direction` 提供当前求职方向的显示名。`Deps.ContextWindow` 提供助手当前路由可用上下文 token 数，可取主备两者较小的已知窗口。返回 0 时使用软上限。

| 方法 | 参数与结果 |
| --- | --- |
| `List(ctx)` | 返回 `Conversation[]`，含 `id`、`title`、`status`、`leaf_id`、`pending_count`、`memory_opt_out`、毫秒 `created_at` 和 `updated_at`。状态为 `active / waiting / done / stopped`。 |
| `Create(ctx, title)` | 返回 `Conversation`。空标题显示「新对话」。 |
| `Show(ctx, id)` | 返回 `{conversation,items}`。记录有 `id,conversation_id,parent_id,kind,content,details,model,tool_state,client_id,created_at`。普通消息的 `content` 为 `llm.Message`（`role`、`parts`、可选 `event`）。文字在本机还原，`details` 保留库中的 JSON。 |
| `Send(ctx, id, input)` | 输入 `{text,client_id,mode,external?}`，`mode` 取 `send / append / interrupt`，`external` 为 `[{text,source}]`。返回 `{task_id?,duplicate}`。 |
| `Stop(ctx, id)` | 返回 `{pending: SendRequest[]}`。用户再次提交退回的草稿时生成新的 `client_id`。 |
| `Organize(ctx, id, focus)` | 异步整理，返回持久任务编号。 |

外部块依次写在所附用户消息之后。每块原文在 `details.raw`，来源在 `details.source`，`content` 是 `{"note":"外部内容，未解析"}`。此批只保存外部块，模型请求中的通知只包含未解析状态。

| 事件 | 载荷 |
| --- | --- |
| `agent:sentence` | `{conversation_id,item_id,request_id,attempt,model,text}`。分句已落库。按请求和尝试编号更新分句预览。 |
| `agent:item` | 和 `Show` 的记录形状相同。分句的 `details.stream=true`，工具开始记录的 `details.journal=true`，退回草稿的去重记录带 `details.withdrawn=true`。最终助手记录及终止通知用 `details.request_id` 标记分句组。工具结果的 `details` 可含 `data,full_text,reference,proposal_id,background_task_id`。 |
| `agent:status` | `Conversation`。 |

事件可以来自队列工作线程，App 接线按 MyGo 的事件线程要求发送。打开或刷新面板时用 `Show` 获取持久数据。

## 本机命令行和提示词

使用 `ipc.StartWithMethods(ctx, dir, jobsList, assistant.IPCMethods())` 启动原有 socket。CLI 命令按 `agent.ToolNames()` 生成。

```sh
go run ./cmd/cli agent show 1
go run ./cmd/cli jobs search '{"query":"后端"}'
go run ./cmd/cli guide read '{"name":"proposals"}'
go run ./cmd/cli schedule create '{"rule":"daily 08:00","task_kind":"jobs.collect","params":{}}' --conversation 1
```

`Queue.AddDailyTx` 供卡片在决定事务内创建规则，调用方提交后发布 `schedules` 变更。定时卡片的条目使用 `{rule,task_kind,params}`。

系统提示在 `internal/agent/prompt/assistant-v1.md`。修订时新增带版本的文件并修改 `PromptVersion`，模型请求和记账沿用该版本。做法说明在 `internal/agent/guides/proposals-v1.md`，目录在 `history.go`，模型通过 `guide.read` 请求正文。

## 验收证据

| 验收项 | 测试和检查结果 |
| --- | --- |
| AGT-01、04、05、13 | `TestTurnQueuesAndStreaming` 检查三次假模型请求、插话先于追加、脱敏和重试去重。每次收到记录或分句事件就回读 SQLite，确认记录已提交。 |
| AGT-02、03 | `TestMixedToolsAndProposalDecision` 检查只读工具和定时卡片按模型顺序回填，卡片使本轮停止。 `TestToolParallelOrderAndLimits` 让第一条只读调用等第二条执行完，核对模型仍先收到第一条结果。 |
| AGT-06、07 | `TestStopReturnsPendingAndInterrupts` 用阻塞的假模型验证取消和退回已还原草稿。 `TestRecoveryFromLease` 在故障前排入追加消息，关闭并重开 SQLite 后验证消息仍在。 |
| AGT-08、09、10 | `TestToolParallelOrderAndLimits` 检查 `"3"` 转成整数、错误结果、非法参数计入 20 次限制、超过 4000 字的脱敏文本截断和引用，以及库中的全文和结构化数据。 |
| AGT-11、12、14 | `TestRecoveryFromLease` 在 `agent.tool_started` 和 `agent.mid_stream` 注入故障，拨钟等原租约过期后恢复同一任务。验证只读工具重跑、提卡片工具补中断结果。 `TestCompressionAndBudget` 检查输出截断时补中断结果。 `TestAgentIPCUsesSameRecordsAndTools` 比对 Unix socket 返回的对话与本机服务记录。 |
| AGT-15 | `TestBackgroundResumesPersistedTurn` 检查后台任务完成后写通知并续轮一次。任务与工具结果在同一事务提交，幂等键由对话、回答和调用编号组成。 `TestMixedToolsAndProposalDecision` 检查卡片决定写通知后模型请求数不变。 |
| AGT-16、26、29 | `TestTreeExternalAndToolCatalog` 检查模型上下文排除未选分支和外部块的原文，并核对原文只通过记录细节渲染。 |
| AGT-17 | `TestCompressionAndBudget` 检查发送前软上限、截断后压缩重试和再失败时停止。 `TestCompressionAfterToolsAndManualOrganize` 检查工具回填后窗口减 16k 的阈值，并执行两次带重点的整理。设置键为 `agent.soft_limit_tokens`，默认 40,000。 |
| AGT-22、23 | `TestTurnQueuesAndStreaming` 检查日期附注只在改变时追加。 `TestAgentIPCUsesSameRecordsAndTools` 检查系统提示只列目录，`guide.read` 返回全文。 `TestTreeExternalAndToolCatalog` 用固定工具清单守住本批权限范围，命令与工具说明从同一张表读取。 |

每轮默认预算为 ¥2，设置键为 `agent.turn_budget_cny`。助手请求按 `CostMicroCNY` 累加，轮次内的压缩也计入预算。模型单价未知时会先停下提示，用户同意后允许通过 `allow_unknown_price: true` 发送下一轮。后台任务完成触发的轮次仍要求已知单价。

```sh
go test ./internal/agent ./internal/tasks/... ./internal/ipc/... ./cmd/cli/...
go vet ./internal/agent ./internal/tasks/... ./internal/ipc/... ./cmd/cli/...
```

窗口关闭后继续运行、App 实际显示和真实模型调用由 App 接线验收。方向名称和模型窗口依赖 App 提供，未知窗口使用 40k 软上限。等待后台任务的测试使用合成任务。本批随工具目录交付的定时工具负责提确认卡片。
