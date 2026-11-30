# 第 6 步对外动作与后台调度

| 验收项 | 测试与证据 |
| --- | --- |
| OUT-01、OUT-02 | `TestOutwardCrashRecovery` 在认领和点击后的两个故障点退出，关闭并重开同一份 SQLite。到期前保留租约，到期后任务进入 `waiting_user`，动作进入 `unknown`，各生成一张卡。测试点击次数分别为 0 和 1，恢复后未执行处理函数。没有绑定任务的意图保留。 |
| OUT-03 | `TestOutwardRunOutcomes` 验证携带 `ErrNotClicked` 的错误落为 `failed`，同对象可重新登记。另覆盖回读前 `clicked` 已提交、回读确认时存回执、点击或回读结果不明时转人工核实。 |
| OUT-04、OUT-05 | `TestOutwardCrashRecovery` 通过真实卡片服务核对互斥选项。确认没发出可重新登记，确认已发出触发唯一约束。两种情况下旧任务均取消。 `TestMissingUnknownCardRecovered` 验证动作已提交而卡片提交失败时，下次恢复补出卡片。 |
| OUT-06～08 | `TestOutwardDedupe` 验证同岗位分别拦截二次打招呼和投递，同一张卡片同一条消息只登记一次，两张卡片中的同一句消息点击两次，同对象换简历版本后可以再次登记。 |
| OUT-09 | `TestOutwardTaskTrace` 对比 SQLite 动作、模拟调用写入的 `usage` 与本地 JSONL 的 `trace_id`，三者均等于任务的追踪编号。 |
| OUT-10 | `TestPlatformIssueCards` 传入图形验证码、滑块、短信、额度提示四种 `BlockedError`。同平台停止租约，任务保留尝试次数，卡片附任务标签和当前进度，其他平台仍可运行。同意卡片后恢复平台。 `TestBlockedOutwardActionStillRequiresReview` 验证已认领的提交结果不明时，平台验证和人工核实各保留一张卡。 |
| BRW-06、BRW-07 | `TestPageYieldAndSharedActionIntervals` 拨时钟到第 59 秒和第 60 秒，核对站点独立让出、BOSS 3 秒和其他平台 1 秒的动作间隔、前后台共用动作间隔及设置覆盖。旧 `TestPlatformLeaseIsSerial` 核对同平台串行、其他平台可同时持租约。 |
| BRW-08 | `TestOfflineProbeAndRecovery` 用断网、DNS 错误和拒绝连接验证网络任务无损回队列，本地任务继续；拨时钟验证两次探测间隔一分钟、网络恢复后继续执行和状态通知。测试使用注入的探测函数。 |
| BRW-12 | `TestPauseAllStopsRunningAtNextAction` 核对进行中状态、进度、全局暂停持久化、在跑任务下次调用闸门时返回队列及解除暂停后重新执行。 |
| BRW-16 | `TestPlatformIssueCards/structure` 核对暂停、等你处理、结构大纲、任务进度、站点恢复和任务重新排队。 |

```sh
go test -race ./internal/outward ./internal/tasks
go vet ./internal/outward ./internal/tasks
go test ./internal/... ./cmd/...
```

本工单以真实临时 SQLite、故障注入及 Go 页面回调验证后端。实际 WebKit 夹具中的点击、验证检测、前台事件以及托盘和待处理界面的截图由本批对应接线验收。

## 记账与接线

- 在启动 `queue.Run(ctx)` 前构造 `outward.New(outward.Deps{DB: db, Queue: queue, Proposals: cards, Log: logger.Log})`，将 `s.CardHandlers()` 的三项依次交给 `cards.Register`。 `Now` 默认为系统时间；测试中的队列、卡片和记账共用注入时钟。 `Fault` 接受 `outward.after_intent` 与 `outward.after_click`。
- 构造时自动注册 `s.Recover(ctx)`。启动及每轮 `queue.Tick` 先回收过期租约，再恢复动作并补卡片；单步调试也走这条路径。发生站点暂停时，暂停与任务状态同事务提交，卡片服务在提交后写入。
- 已同意的普通 `outward.*` 卡片可直接使用条目里的 `outward_action_id`。无卡片动作调用 `Reserve`。打招呼和投递用同一对象引用，发简历用对象及正数 `resume_version_id`，聊天用 `proposal:<卡片编号>:<条目下标>`（下标从 0 开始）。原始 Payload 只保存 SHA-256。
- 从持有有效租约的任务处理函数调用 `Run(ctx, id, task, act, verify)`，把其错误交回队列。 `act` 负责一次点击，`verify` 回读时只返回无个人信息的结构化回执。页面准备、站点验证检测和可在点击前完成的操作放在 `Run` 前。认领后只有明确的 `ErrNotClicked` 可以把动作记为失败并释放去重键。结果不明时暂停该任务等核实；此时同时收到平台验证也会暂停整个平台。
- 模型调用透传 `task.TraceID`；动作认领时从数据库中的任务读取同一编号，记账日志只记录动作编号和状态。

## 卡片

| 种类 | 标题示例 | 操作与载荷 |
| --- | --- | --- |
| `outward.unknown` | 投递 · jobs/12 结果不明 | 「确认已发出」「确认没发出」互斥，分别提交 `{"action_id":12,"sent":true}` 和 `{"action_id":12,"sent":false}`。标题只展示受支持的本地记录编号，其他对象显示动作编号。 |
| `platform.blocked` | BOSS 直聘出现滑块验证 | 唯一可选条目为「已完成验证」。条目载荷包含 `platform`、`kind`、`pause_id`、`tasks`。界面将 `tasks` 渲染为只读列表，显示各项的 `kind_label` 和 `progress`。 |
| `platform.structure` | BOSS 直聘页面结构不符 | 唯一可选条目为「已处理，恢复」。载荷与平台验证相同，并附 `expected` 和 `outline`。空字符串可省略。 |

三种卡片皆为任务来源，无默认到期。批准使用卡片当前的 `updated_at`；互斥卡片的两个条目默认都是已勾选，提交时将未选项的 `checked` 设为 `false`。平台卡片中的 `pause_id` 随本次暂停产生，旧卡片不能恢复新暂停。「等你处理」的动作由卡片执行核实，或由同一核心服务调用 `Resolve(ctx, actionID, sent)`。

## 调度与状态

- 后台工具以 `queue` 作为 `browser.Gate`，前台工具用 `queue.ForegroundGate()`。每次页面动作调用 `Wait(ctx, platform)`，读取快照沿用页面工具约定。前台窗口操作调用 `queue.Yield(platform, browser.YieldFor)`；同一平台的再次操作延长让出期。在跑的后台任务下一次调用闸门时看到暂停。任务启动和页面动作各自保留按平台计算的间隔。
- `queue.PausePlatform(ctx, platform, reason, kind)` 手动暂停平台，`queue.ResumePlatform(ctx, platform)` 解除；`queue.SetPausedAll(ctx, paused)` 控制全部后台任务。 `BlockedError` 使任务回队列，`StructureError` 使任务等待人工处理；解除站点暂停时仅重新排入本次暂停所致的结构异常任务。
- `queue.RegisterWith(kind, handler, tasks.TaskOptions{Network: true})` 标记网络任务。 `Register` 沿用旧行为。网络错误时进入离线；默认每分钟依次尝试向 `captive.apple.com:80`、`www.baidu.com:443` 建 TCP 连接，任一可连即恢复。 `tasks.Options.Probe` 可注入 `func(context.Context) bool`。
- `queue.Status(ctx)` 提供下方快照。 `queue.OnStatus(func())` 返回取消订阅函数，回调可来自不同 goroutine，由 App 接到界面事件与托盘刷新。任务处理函数可用 `tasks.SetProgress(ctx, "第 6 页")` 更新一句进度；使用不含登记字段的描述。实时进度驻留内存，卡片保存产生时的任务摘要。

```json
{
  "offline": false,
  "paused_all": false,
  "paused_platforms": {
    "boss": {
      "reason": "出现滑块验证",
      "kind": "slider",
      "started_at": 1764500000000,
      "tasks": [
        {"id": 12, "kind": "jobs.collect", "kind_label": "采集岗位", "platform": "boss", "progress": "第 6 页"}
      ]
    }
  },
  "running": [
    {"id": 13, "kind": "jobs.collect", "kind_label": "采集岗位", "platform": "other", "progress": "第 2 页"}
  ]
}
```

- `tasks.platform_intervals` 的初始值为 `{"boss":"3s","*":"1s"}`，设置值是 Go 时长字符串。 `SetPlatformInterval(platform, duration)` 供当前进程临时覆盖。
- `tasks.paused_platforms` 保存平台键与 `reason`、`kind`、`started_at`，另附恢复用的暂停编号和站点异常详情。 `tasks.paused_all` 保存 JSON 布尔值。所有时间戳均为 Unix 毫秒。让出时间、探测时钟和离线状态驻留内存。
