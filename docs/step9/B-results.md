# 第 9 步 B · BOSS 招呼与简历发送

## 接线

用 BOSS 登录会话构造页面客户端，向调度器注册服务与确认卡片处理器。现有 `outward.Service.CardHandlers()` 仍负责结果不明和平台暂停卡片。

```go
chat := boss.New(boss.Deps{
    Open: sessions.OpenHidden, // 或包装宿主的 OpenHidden
    Gate: queue,
})
service := outreach.New(outreach.Deps{
    DB: db, Queue: queue, Caller: caller, Boss: chat, Open: chat.OpenChat,
    Apps: apps, Resumes: resumes, Policy: apps, Gate: gates.New(),
    Proposals: cards, Outward: ledger, Log: logger,
})
for kind, handler := range service.CardHandlers() {
    if err := cards.Register(kind, handler); err != nil { return err }
}
```

`New` 注册 `apply.GreetTask`（`outreach.greet`）、`apply.SendResumeTask`（`outreach.send_resume`）以及两种内部任务。任务通过下面的方法建立本机请求。普通的 `Queue.Enqueue` 参数独立于本机请求，直接排同名任务不会发送。级别 2 的勾选由既有 `proposals.Approve` 保存，对外账本在同一次批准中登记。调度器在运行周期内接手已经批准的条目。

| Go 方法 | 宿主动作 |
| --- | --- |
| `RequestGreet(ctx, GreetParams) (tasks.Task, error)` | 用户选择岗位和 BOSS 会话后调用。一次请求支持多个岗位。缺会话时只生成草稿。应用可选传入已确认要点编号，省略时取该岗位、方向最近一次评分引用的要点。 |
| `RequestGreetDraft(ctx, GreetParams, idempotencyKey string) (tasks.Task, error)` | 助手的草稿工具使用。服务清除会话，按给定幂等键排队。 |
| `RequestResume(ctx, ResumeParams) (tasks.Task, error)` | 用户点击发简历后调用。接受同一岗位和方向的定制版。级别 0 用户自行处理；级别 1 和 2 上传后等待用户发送；级别 3 在这次用户触发后自动发送。 |
| `Result(ctx, taskID) (Result, error)` / `EditGreeting(ctx, draftID, text) (Draft, error)` | 读取草稿、确认卡片编号、签发时的额度或简历发送状态。编辑只覆盖本机未提交草稿，并重跑闸门。级别 2 从卡片按原协议编辑条目。实时额度读 `Policy.Quota(ctx, "greet")`。 |
| `StageGreeting(ctx, p, draftID)` / `ConfirmGreeting(ctx, p, draftID)` | 级别 1。传可见且已选定同一会话的 `browser.Page`，服务填好输入框。用户点击发送后调用 `ConfirmGreeting` 回读。 |
| `StageResume(ctx, p, taskID)` / `ConfirmResume(ctx, p, taskID)` | 级别 1 和 2。任务返回 `ready_to_fill` 后传当前可见的 BOSS 聊天页，用户点网页发送后调用确认。 |
| `StageGreetingImage(ctx, p, draftID)` / `ConfirmGreetingImage(ctx, p, draftID)` | `image_state` 为 `ready_for_user` 时使用。发图和招呼是两个单独的网页回执。 |
| `Threads(ctx, p)` / `Read(ctx, p, recipient)` | 前台会话列表、已选聊天回读。回读写入本机 `messages`，发现招呼后新出现的对方消息时排简历图任务。自动发图须有原招呼流程的授权，手动流程的图会回到 `ready_for_user`。 |

用户触发例。会话键和网址取自 `Threads` 或宿主当前已核对的会话。填写与确认时宿主把同一会话的可见页传给 Go。

```json
{
  "items": [
    {
      "application_id": 12,
      "job_id": 34,
      "target_id": 5,
      "thread": {"key": "fixture-thread", "url": "https://www.zhipin.com/web/geek/chat", "job_key": "fixture-job"},
      "claim_codes": ["E05"],
      "resume_version_id": 7,
      "attach_image": true
    }
  ]
}
```

发简历使用同样的 `application_id`、`job_id`、`target_id`、`thread` 和 `resume_version_id`，作为单个对象直接传入 `RequestResume`。省略 `application_id` 时，确认发出后按岗位和方向创建或复用投递记录。

## 界面数据

级别 2 的 `outward.greet` 每个条目附同一份当日额度，标题可显示次数，取消勾选用既有的 `edits`。批准后的选择人数高于剩余额度时，仅实际额度内的条目可发送。

```json
{
  "summary": "示例公司 · 后端开发",
  "target": "jobs/34",
  "target_updated_at": 1796060000000,
  "checked": true,
  "payload": {
    "draft_id": "81:0",
    "target_ref": "jobs/34",
    "text": "您好，我是2027届，期待进一步交流。",
    "attach_image": true,
    "resume_version_id": 7,
    "quota": {"kind": "greet", "limit": 40, "used": 3, "remaining": 37}
  }
}
```

草稿卡 `outreach.draft` 的条目载荷是 `Draft`。`needs_edit` 用于展示闸门标记，位置按 Unicode 码点计数；`stale` 的旧稿可以从同一任务结果中找到新生成的引用。

```json
{
  "task_id": 81,
  "drafts": [{
    "id": "81:0",
    "job_id": 34,
    "target_id": 5,
    "text": "您好，我主导过后端开发。",
    "findings": [{"gate":"overclaim","start":4,"end":6,"token":"主导","detail":"参与程度须有经历要点支持","hard":false}],
    "status": "needs_edit",
    "updated_at": 1796060000000
  }],
  "quota": {"kind":"greet","limit":40,"used":3,"remaining":37}
}
```

账本例。发送结果不明时，`outward.unknown` 由既有服务生成。手动核实后调度器补本机状态和快照。

```json
{
  "task_id": 92,
  "resume": {"status":"confirmed","action_id":45,"application_id":12}
}
```

```json
{
  "state": "confirmed",
  "receipt": {"kind":"text","own_messages":1,"confirmed_at":1796060000000}
}
```

招呼草稿常见状态为 `draft`、`needs_edit`、`ready_to_fill`、`staged`、`queued`、`stale`、`quota`、`duplicate`、`stopped` 和账本状态（`confirmed`、`failed`、`unknown`）。简历图另用 `image_state`，可显示 `waiting_reply`、`ready_for_user`、`staged`、`queued` 或账本状态。

短文走 `llm.TaskGreeting` 的标准档。JD 放在 JSON 外部内容块，已确认要点保留编号；届次和方向名以无编号的方向事实进入提示和闸门。所有文本由 `llmcall.Caller` 脱敏。聊天原文只进本机记录与页面回读。简历图经 `FirstPage(versionID, true)` 生成，图片确实发出后将原招呼语和图片一并冻结为新的招呼快照。

## 验收

| 项目 | 证据 |
| --- | --- |
| APP-22、INJ-10 | 假模型覆盖带外部 JD、编号要点、方向和届次的结构化请求、带标记重写一次、失败保留草稿。发送由代码按设置及请求状态决定。 |
| APP-24 | SQLite 验证默认 40、批准超过剩余额度时只发送一条、平台余量提示产生暂停；Bun 检查余量与上限文案，Probe 再检查验证、滑块和受限。 |
| APP-25 | 一张卡两条，分别验证取消勾选和超额批准。确认卡片 UI 由宿主验收。 |
| APP-26 | SQLite 验证用户显式触发、同岗位同版本去重及新版本发送；Bun 与 Probe 覆盖聊天内直接上传，以及先上传再选择本次新建的账号附件。 |
| 发前重读及回执 | Go 验证有新消息重写并停止、两条自己的消息结果不明以及同岗位去重。Bun 与 Probe 覆盖零、一、两条自己的消息及填入后竞态。 |
| APP-40 | Go 验证传入 `maskContacts=true`、只有招呼后出现新对方消息才排队、重复读取不重复排队、发出后保存图文快照。Bun 与 Probe 覆盖回复前禁图。真实图上的电话、邮箱遮挡和 OCR 由定制简历 worker 与宿主验收。 |

本机通过 `go test ./internal/outreach/... ./internal/browser/boss/...`、`go vet ./internal/outreach/... ./internal/browser/boss/...`、`bun test pagescripts`（24 项），以及 `go test ./pagescripts/... ./cmd/probe`。Seedmux 的命令验收为 `accept=ok`。范围检查同时计入并行 worker 和主持人的改动，回执列出本工单文件供主持人核对。

在 macOS 图形终端运行 `bash scripts/step9-probe.sh B`。它在隔离 WebKit 会话访问本机 `B-chat.html` 夹具，打印各项 `PASS`，退出码 0 表示通过。

真实账号待核对会话列表、已选会话键、消息和按钮的 DOM，以及真实账号的直传或附件库流程、名额限制和回复后可发图行为。当前适配器从已经可识别的 BOSS 聊天入口开始，岗位详情里的「立即沟通」是否会直接发默认消息需先用真实窗口核实。若真站还没有该会话或 DOM 不匹配，宿主仍可返回草稿，页面操作停止。
