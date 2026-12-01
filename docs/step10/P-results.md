# 第 10 步 · 进度与日程

`progress.New(progress.Deps{DB, Queue, Caller, Proposals, Apps, Jobs, Offers, Library, Prep, Notifier, Now, Log})` 返回同时实现 `followup.Signals`、`followup.Agenda` 和 `followup.Shield` 的服务。把 `CardHandlers()` 注册到 proposals。App 启动时调用 `EnsureSchedules(ctx)` 建立每天本地 09:00 的 30 天未回复检查，并以 App 退出上下文启动 `Run(ctx)`，驱动护盾和日程提醒。构造投递服务时用闭包把 `applications.Deps.ProgressConfirmed` 接到 `p.ConfirmAssistantProgress`。

## 待处理卡片

- `progress.signal` 有一个条目。收信的 `proposal.source=task`，`source_id` 是 `progress.ingest` 任务编号。截图文字用 `proposal.source=conversation`，并带助手对话编号。条目来源及原话存本机，邮件或聊天原文可按 `source.message_id` 调 `GetMessage(ctx, id)`。
- `progress.stale` 有一个条目，例如 `{"application_id":17,"applied_at":1796029200000,"from_status":"applied","to_status":"closed"}`。确认时再查消息、进度和投递日期，仍符合条件才写「已结束」。同一投递日期只出一张卡片。「已打招呼」、自动回复、打招呼回执和单独的已读标记按各自类型处理。
- `application.progress` 沿用 M 的 schema。确认前允许在原 payload 上修改 `brief`。投递事件、面试、日程和后续排队记录共用确认事务。勾选时后续任务调用 `Prep.EnqueueBrief`。日程保留真实的 `proposal_id` 和 `event_id`。

`progress.signal` 的面试邀请 payload 示例：

```json
{
  "kind": "interview",
  "quote": "邀请您参加后端开发岗位视频一面，时间为 12 月 3 日 14:00，链接将于面试前一天发送。",
  "company": "示例公司",
  "role": "后端开发",
  "round": "一面",
  "format": "视频面试",
  "link_note": "链接将于面试前一天发送",
  "starts_at": 1796277600000,
  "agenda_ends_at": 1796281200000,
  "source": {"kind": "email", "message_id": 45},
  "candidates": [
    {"application_id": 17, "job_id": 86, "company": "示例公司", "role": "后端开发", "status": "applied", "updated_at": 1796029200000}
  ],
  "application_id": 17,
  "from_status": "applied",
  "to_status": "interviewing",
  "requires_manual": false,
  "reply_allowed": true,
  "add_to_agenda": true,
  "remind_before_s": 3600,
  "conflicts": [{"id": 31, "title": "笔试", "starts_at": 1796279400000, "ends_at": 1796283000000}]
}
```

- `quote` 用于「邮件原文 · 只在本机」。`ends_at` 是原文明示的结束时刻，`agenda_ends_at` 是预计落表时段的末端。只有开始时间时预留 1 小时。只有截止时间的测评按单时刻提醒，护盾开关不适用。冲突按实际时段相交列出，空结果是 `[]`。
- 「不是面试」调用 `proposals.Reject`。「确认」调用 `proposals.Approve`。「修改」时复制原 payload，在其上设置选中的 `application_id` 和可选 `edits`，例如 `{"round":"二面","format":"现场","starts_at":1796281200000,"ends_at":1796284800000,"add_to_agenda":true,"remind_before_s":1800}`，然后作为第 0 个条目的 `edits[].payload` 提交。提醒秒数为 0 时关闭该项提醒。`PreviewSignal(ctx, proposalID, applicationID, edits)` 返回新状态和冲突，用于界面预览。批准请求仍以原 payload 加修改字段提交。
- `application_id` 缺省表示需要选择，候选可能为空。也可调用 `AddForCard(ctx, proposalID, {company,role,target_id?,jd?})` 补录，取得新投递 ID 后批准。补录时先建立草稿。公司、岗位可作为最小资料，只有用户补充的 JD 才包含实际岗位职责。已直连的卡片保留原归属。`requires_manual=true` 时打开投递详情手动更正。`reply_allowed=false` 时按 `reply_hint` 展示原邮件操作提示。
- 邮件和聊天经 `messages.parsed.signal` 保存识别结果，兼容原有 `boss_key` 和 `kind`。`Ingest` 可重复调用，稳定任务键复用原任务。已有 `waiting_user` 任务调用 `Queue.Resume`，正常退避中的 `queued` 任务保留重试时间。`signal_at` 标记识别处理完成，`notified_at` 保证一条消息的通知最多发送一次。仅索要联系方式时发 `contact_request`。普通招聘方回复发 `hr_reply`，正文摘要由宿主隐私设置控制，能确定投递归属的索要简历通知带定制简历入口。

## 日程和护盾绑定

- `Week(ctx, anchorMs)` 从本地周一零点开始。`Month(ctx, anchorMs)` 从本地当月 1 日零点开始。返回 `{start,end,items}`，日期范围左闭右开，时段跨边界仍可显示。`GetAgenda(ctx,id)` 可单独取一项。收藏或草稿岗位的网申截止来自 `jobs.deadline`，按岗位资料同步。
- `AddAgenda(ctx,{title,starts_at,ends_at?,all_day?,remind_before_s?})`、`MoveAgenda(ctx,id,startsAt,endsAt)`、`DeleteAgenda(ctx,id)`、`SetAgendaDone(ctx,id,done)`。从岗位同步的截止时间在岗位详情修改。改期后按新时刻提醒一次。
- `SetAgendaShield(ctx,id,enabled)` 改单项开关。真实面试和带时段的笔试、测评默认开启，按 `progress.agenda_shield.<id>` 持久保存选项。`shield_allowed` 表示该日程类型支持自动护盾，`shield_enabled` 是用户选项。
- `State(ctx)`、`Start(ctx,until time.Time)`、`Extend(ctx,d time.Duration)`、`End(ctx)`、`OnChange(func(followup.ShieldState))`。绑定层把 Unix 毫秒或秒转换为 Go 类型，接收状态后切换窗口、托盘、通知与队列暂停。按状态初始化宿主，随后监听变化。真实面试关闭的回调带 `on:false`、`real:true` 和旧 `interview_id`，据此打开速记。相邻两个时段依次发上一段关闭和下一段开启的事件。`TickShield`、`RunReminders` 可单独拨钟运行。
- 日程来源 `source.kind` 可为 `email`、`chat`、`card`、`job` 或 `manual`。按 `message_id` 打开原文，按 `proposal_id` 打开原卡片，`event_id` 定位确认记录，`job_id` 打开岗位。存量日程有事件来源时可从事件恢复链接。

周视图条目和护盾状态示例：

```json
{
  "start": 1795968000000,
  "end": 1796572800000,
  "items": [{
    "id": 42,
    "kind": "interview",
    "title": "示例公司 · 一面",
    "starts_at": 1796277600000,
    "ends_at": 1796281200000,
    "application_id": 17,
    "job_id": 86,
    "interview_id": 5,
    "source": {"kind": "email", "message_id": 45, "proposal_id": 18, "event_id": 13},
    "remind_before_s": 3600,
    "updated_at": 1796029200000,
    "shield_allowed": true,
    "shield_enabled": true
  }]
}
```

```json
{"on":true,"manual":false,"title":"示例公司 · 一面","starts_at":1796277600000,"until":1796281200000,"interview_id":5,"real":true}
```

## 识别 schema 与验证

[signal.schema.json](../../internal/progress/signal.schema.json) 由 `parse_mail` 和 `parse_chat` 共用。必填 `kind` 和 `quote`，种类为 `interview`、`assessment`、`rejection`、`intent`、`offer`、`positive`、`contact_request`、`other`。可选字段包括公司、岗位、轮次、形式、地点、链接、链接说明、时段、截止、正面回复细类。所有非空引用和链接在本机与原文核对。模型输入是已脱敏的 `external_message`，链接用本次调用的别名替代，调用没有工具。已知自己发出、自动回复、打招呼回执和平台消息可走本地规则。时间均为 Unix 毫秒，提醒提前量为秒。

`go test ./internal/progress/... ./internal/applications/...` 覆盖假模型分类、归属与补录、修改或驳回前的确认闸门、原文定位、BOSS 字段兼容、任务恢复、单次通知、截图脱敏、30 天检查、日程提醒以及护盾拨钟。系统通知、托盘、截图识别入口与原型截图由宿主接线后验收。
