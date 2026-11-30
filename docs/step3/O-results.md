# 第 3 步模型调用编排

| 验收项 | 自动证据 |
| --- | --- |
| LLM-01 | `TestCallOrderRedactionAndAccounting` 读取实际 JSON Lines，核对同一追踪编号下的六个阶段。假模型记录覆盖系统提示、关于你、用户消息、工具结果和 App 事件的脱敏，日志和请求均扫描金丝雀值。结构校验失败一次后重试，闸门收到已还原的 JSON 并拒绝。两次实际请求都入账，按 USD 汇率 7.2 折合人民币 194,400 微元。 |
| LLM-04 | `TestProviderBlockAndRecovery` 用真实 SQLite 和队列检查无效密钥和余额不足都会进入 `waiting_user`，每家服务商只有一张系统卡片。重建服务后再次调用仍被拦截。更换密钥或一次成功的连接测试会撤卡并恢复任务。测试还覆盖先恢复服务商、再由队列提交 `waiting_user` 的顺序。 |
| 预算和单价 | `TestBudgetAndUnknownPrice` 用跨 UTC 月界的本地时区检查记账窗口、达到上限时拦截并出卡、提高上限后撤卡、后台主模型及备用模型缺价时拦截。外币缺汇率时保留原币金额，人民币金额留空。 |
| 取消和设置变更 | `TestCanceledRequestKeepsUsageAndOldSettings` 验证跨片占位符在完整分句内还原，取消前收到的用量仍按调用开始时的单价入库，下一次调用采用新档位。 |
| LLM-12 Go 服务 | 上述测试核对任务花费、密钥提示、其他密钥文件段保留和设置生效。界面绑定、真实连接测试和 LLM-04/12 截图对照由 App 接线后完成。 |

```sh
go test ./internal/core/llmcall/... -v
go vet ./internal/core/llmcall/...
go test -race ./internal/core/llmcall/...
```

## App 接线

构造时把同一个 P 服务传入 `Proposals` 和 `Withdrawer`。`Registry` 省略时，调用服务使用 `DB.Registry(Sealer)`。下例中的 `cards` 是 P 服务，`core` 是 App 的数据层。

```go
models, err := llmcall.New(llmcall.Deps{
    DB: core.DB, Secrets: core.Secrets, Sealer: core.Sealer,
    Proposals: cards, Withdrawer: cards, Queue: core.Queue, Log: core.Log,
})
if err != nil {
    return err
}
mygo.BindAs("ModelSettings", models.Settings())
```

- 把 `models` 作为 `llmcall.Caller` 交给助手、压缩和后台处理函数。调用前填写 `Scope`、`TraceID` 和适用的 `ConversationID`、`TaskID`。后台处理函数填 `Background: true`，并将 `*ProviderBlockedError` 返回队列。未传 `TraceID` 时服务生成一个。助手可用 `Session` 调用同一范围的持久化占位符对照表。
- 队列停止且调用退出后执行 `models.Close()`，再关闭数据库。服务监听任务提交事件，用 `Queue.Resume` 恢复已进入 `waiting_user` 的任务。
- 转发现有的 `data:changed`。收到 `settings` 或 `usage` 变更时刷新 `ModelSettings.view()`，收到 `proposals` 或 `tasks` 变更时刷新「待处理」。`SaveProvider` 和 `DeleteProvider` 直接修改密钥文件，调用成功后刷新 `view()`。数据库订阅回调应异步调度界面刷新。
- 系统卡片使用 `source: "system"`。服务商卡片的 `kind` 为 `system.provider`，首条 `payload` 含 `provider`、`reason` 和 `action: "models.settings"`。预算卡片为 `system.budget`，首条 `payload` 含 `month`（`YYYY-MM`）和同一个 `action`。界面可据此打开模型设置。

## MyGo 绑定

| Go 方法 | 生成的前端方法 | 入参与返回 |
| --- | --- | --- |
| `View` | `ModelSettings.view()` | 返回下方的完整视图。 |
| `SaveProvider` | `ModelSettings.saveProvider(input)` | `{name, kind, base_url, api_key}`。按名称新增或更新，`kind` 为 `openai` 或 `anthropic`。更新时 `api_key` 传空字符串会保留现有密钥。 |
| `DeleteProvider` | `ModelSettings.deleteProvider(name)` | 删除该名称的密钥文件配置。已保存的路由和单价需要在设置中按需调整。 |
| `SetTier` | `ModelSettings.setTier(tier, model)` | `tier` 为 `fast`、`standard` 或 `strong`。模型形状为 `{provider, model}`，两个字段同时为空时清除绑定。 |
| `SetTask` | `ModelSettings.setTask(task, route)` | `route` 为 `{tier?, model?, fallback?}`。全部清空时恢复任务的默认档位。 |
| `SetPrice` | `ModelSettings.setPrice(model, price)` | `price` 形状见下文，传 `null` 清除单价。 |
| `SetMonthlyBudget` | `ModelSettings.setMonthlyBudget(cny)` | `cny` 是非负人民币元数值。已用金额低于新上限时撤掉本月预算卡片。 |
| `RetryConnection` | `ModelSettings.retryConnection(name, model)` | `model` 是型号字符串，可传空字符串以使用失败时的型号或已配置型号。发送一条合成提示，输出上限一个 token。连接测试走预算和账本，账本任务名为 `models.connection_test`。 |

`view()` 返回的字段和示例值如下，示例中的任务列表节录一项。

```json
{
  "providers": [
    {
      "name": "example",
      "kind": "openai",
      "base_url": "https://api.example.invalid/v1",
      "key_hint": "••••1234",
      "blocked": false,
      "block_reason": "",
      "block_kind": ""
    }
  ],
  "tiers": {
    "fast": {"provider": "example", "model": "fast-model"},
    "standard": {"provider": "", "model": ""},
    "strong": {"provider": "", "model": ""}
  },
  "tasks": [
    {
      "task": "web.fetch",
      "label": "读网页后回答问题",
      "default_tier": "fast",
      "tier": "",
      "model": {"provider": "", "model": ""},
      "fallback": {"provider": "", "model": ""},
      "monthly_cny": "0.19"
    }
  ],
  "prices": {
    "example/fast-model": {
      "Currency": "USD",
      "InputMicroPerMillion": 1000000,
      "OutputMicroPerMillion": 2000000,
      "ReadMicroPerMillion": 250000,
      "WriteMicroPerMillion": 1250000
    }
  },
  "monthly_cny": "0.19",
  "limit_cny": "100.00"
}
```

视图列出 16 个任务。设计表共有 13 行，解析岗位、邮件和聊天那一行拆为三个任务，另加对话压缩。金额使用带两位小数的元字符串，本月合计与预算使用同一口径。四类单价以每百万 token 的原币种微单位填写，例如美元输入单价 `1000000` 等于每百万 token 一美元。密钥字段只由 `SaveProvider` 接收，视图至多显示后四位。

## 保存的设置

| 位置 | 键 | 缺省值和说明 |
| --- | --- | --- |
| `secrets.json` | `providers` | 空对象。值为 `{kind, base_url, api_key}`。空 `base_url` 使用适配器默认地址。 |
| SQLite `settings` | `models.routing` | `llm.Routing`。档位初始未绑定，应用使用各任务的默认档位。 |
| SQLite `settings` | `models.prices` | 空对象。键是 `服务商/模型`，值为 `llm.Price`。 |
| SQLite `settings` | `models.redact_names` | 空字符串数组。填写后识别为可还原的公开名称。 |
| SQLite `settings` | `models.blocked` | 空对象。保存每家受阻服务商的错误类型、型号和待恢复任务编号。 |
| SQLite `settings` | `fx.rates` | 空对象。CNY 按 1 折算，其他币种填人民币兑一单位原币的比率，例如 `{"USD":7.2}`。 |
| SQLite `settings` | `budget.monthly_cny` | 100 元。按本地时区自然月和人民币已知金额拦截。 |

每次调用读取配置快照，设置修改在下一次调用生效。模型服务签名的思考块保持原样以供相同模型回放，脱敏覆盖系统提示、关于你、消息文本和工具结果文本。
