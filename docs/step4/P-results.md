# 第 4 步确认卡片后端

## 验收证据

测试使用从空库迁移的临时 SQLite。拨动注入的时钟即可复跑。

| 验收项 | 测试及已验证行为 |
| --- | --- |
| AGT-24 | `TestPendingIdentityAndSystemWithdrawal` 验证去重更新复用同一个 ID、列表与单卡共用记录、拒绝和撤下系统卡片的状态。 `TestSweepExpiry` 验证启动扫描、打招呼 24 小时、改规则 7 天、岗位到期及系统卡片保留。 `TestOutwardActionDedupe` 并发同意两张卡片，核对打招呼和投递按对象、发简历按对象与版本、聊天按卡片条目登记。 |
| AGT-25 | `TestApprovalRequiresCurrentCardAndGate` 验证旧卡片版本不能同意、不合格修改保留为待处理、有效修改按原目标版本校验、目标更新的条目提示「需要重出」、取消勾选的条目跳过。 `TestApprovalRollsBackFailedItem` 验证单条执行写入失败时只回滚这条。 |
| AGT-27 | `TestScheduleApprovalPersistsAndQueuesOnce` 验证提议本身不建规则、非法时间被闸门拦截、同意后返回规则编号和两张表的变更。用真队列和测试采集处理函数验证拨到 08:00 后只入队一次。 |
| SHELL-03、AGT-15 后端 | `TestPendingIdentityAndSystemWithdrawal` 验证系统卡片排在首组，其余卡片按创建时间倒序，保留对话或任务来源。拒绝、过期、部分完成和创建规则的测试覆盖对话决定回调。回调可读取已提交的卡片，重复操作不会再次通知。 |

```sh
go test ./internal/core/proposals/...
go vet ./internal/core/proposals/...
go test -race ./internal/core/proposals/...
```

## App 接线

- 构造 `proposals.New(proposals.Deps{DB: db, Queue: queue, Decided: onDecided, Now: now})`。`Now` 留空时使用系统时钟。同一个服务给 A 和 O 的 `proposals.Creator`，也提供 O 的 `Withdraw(ctx, dedupeKey) error`。
- 用 App 生命周期的 context 在后台运行 `service.Run(ctx)`，存储关闭前先取消并等待它退出。启动即扫，每小时再扫一次。测试可手动调用 `SweepExpired(ctx) (int, error)`。`Run` 把扫描错误返回给调用方。
- MyGo 包装层可直接绑定 `ListPending(ctx) ([]Proposal, error)`、`Get(ctx, id) (Proposal, error)`、`Approve(ctx, id, Approval) (Proposal, error)`、`Reject(ctx, id) (Proposal, error)`。对话中的 `proposal_id` 直接传 `Get`。卡片的 `source` 是 `conversation`、`task` 或 `system`，前两种带 `source_id`。
- `Approval` 的 JSON 是 `{"updated_at":1767258000000,"edits":[{"index":0,"payload":{"rule":"daily 08:00","task_kind":"jobs.collect","params":{}}},{"index":1,"checked":false}]}`。下标从 0 开始。`updated_at` 取刚展示的卡片，去重刷新后需重新读取。`edits` 可省略，单条可只传 `checked` 或 `payload`。编辑会替换该条完整的 `payload`，条目的目标由原卡片保留。
- `DecidedFunc` 在事务提交后调用。仅对话来源的拒绝、过期、完成或部分完成回写，参数带原 `ProposalID`、`SourceID`、`Kind`、`Status` 和一句 `Text`。接到 A 的追加事件方法，沿用该方法的对话上下文。若回写失败，`DecisionEventError` 表示卡片决定已提交，可重读卡片。
- 沿用 `db.Subscribe` 发布的 `data:changed`。载荷为 `{"table":"proposals","id":12}`。同意定时卡片调用 `Queue.AddDailyTx`，在同一个事务里写入规则和卡片，另外发布 `schedules` 变更。真实采集时，需要在队列注册与卡片 `task_kind` 对应的处理函数。

卡片返回结构示例，时间戳为 Unix 毫秒。

```json
{
  "id": 12,
  "kind": "schedule",
  "title": "每天 8 点采集岗位",
  "status": "done",
  "source": "conversation",
  "source_id": 7,
  "expires_at": null,
  "decided_at": 1767258000123,
  "created_at": 1767258000000,
  "updated_at": 1767258000123,
  "items": [{
    "summary": "每天 8 点采集岗位",
    "payload": {"rule": "daily 08:00", "task_kind": "jobs.collect", "params": {}},
    "target_updated_at": 0,
    "checked": true,
    "edited": false,
    "result": {"status": "done", "message": "已创建定时规则 #1", "schedule_id": 1}
  }]
}
```

- 有目标的条目带 `target`，例如 `jobs/123`，和创建卡片时读到的 `target_updated_at`。已删除或版本变化的目标返回 `stale`。多岗位投递卡片里，已过期岗位的条目在执行时跳过，所有岗位都过期时整张卡片过期。
- `result.status` 为 `done`、`skipped`、`stale`、`failed`、`reserved` 或 `duplicate`。全部选中条目完成或登记意图时，卡片为 `done`。有作废、执行失败或重复的选中条目时为 `partial`。系统卡片在设置中处理，通过 `Withdraw` 关闭。
- `Register(kind, Handler{Check, Execute, DefaultTTL})` 为后续本地种类接执行和闸门。回调使用传入的事务写库，`Execute` 在 `Execution.Changes` 返回其它表的变更。`change.*`、`application`、`progress` 等待对应实现注册。它们在未接入时仍可提出和拒绝，同意时保留待处理并返回错误。
- `outward.greet`、`outward.apply`、`outward.send_resume`、`outward.chat` 同意时登记 `outward_actions.state=intended`，条目返回 `outward_action_id`。对象可由 `target` 或 `payload.target_ref` 提供，发简历还须带 `payload.resume_version_id`。对外种类可通过 `Register` 补编辑闸门，实际发送由后续步骤接队列。
- 卡片去重键和条目保存在 `proposals.items` 的 JSON 对象中，读取兼容原有数组，无需新增迁移。卡片和队列规则通过同一写事务提交。对话事件由回调另行入库，进程若在两次提交之间退出，卡片决定仍保留。
