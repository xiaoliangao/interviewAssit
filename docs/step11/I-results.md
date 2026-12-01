# 第 11 步 I：备面与模拟面试

## 宿主接口

宿主用 `interview.New(interview.Deps{DB, Layout, Queue, Caller, Proposals, Apps, Profile, Jobs, Library, Search, Now, Log})` 构造服务，将 `CardHandlers()` 注册到确认卡片服务。宿主关闭数据库前调用 `Close()`，等待异步补搜和评证完成记账。队列注册 `interview.brief` 与 `interview.debrief`，通过数据库表变更订阅刷新简报、覆盖和复盘。前端绑定可按下表直接映射，时间戳均为 Unix 毫秒。

| 方法 | 参数与返回 | 用法 |
| --- | --- | --- |
| `Upcoming` | `fromMs, untilMs → []ScheduleItem` | 列出与半开区间相交的真实面试和笔试／测评。已知时长时返回 `ends_at` |
| `EnqueueBrief` | `applicationID, interviewID? → taskID` | 按关联投递生成简报。可传下一轮编号，简报读取该轮之前的速记和复盘 |
| `Brief` | `applicationID → *Brief` | 简报尚未完成时为 `nil`。顶部显示 `source.notice` |
| `Consistency` | `applicationID → []Difference` | 单独读取同一家公司投递的写法差异 |
| `Prepare` | `MockOptions → interviewID` | 按投递快照和冻结 JD 准备模拟。选定投递为空时按当前方向主简历。默认 45 分钟、¥5、每段经历四次追问 |
| `EstimateMicroCNY` | `interviewID → int64` | 读取已配置的模型单价与汇率估算，语音层另加转写和合成估价 |
| `Turn` | `interviewID, Answer, emit(Sentence) → TurnResult` | 空回答开启。当前端收到 `done=true` 时，结束该场并排复盘。语音等待播报确认完成再结束 |
| `Played` | `interviewID, turn, index, startMs, endMs` | 语音实际播过的面试官句子才写转写。可在该轮取消返回后调用，对同一句重试安全 |
| `SwitchToText` | `interviewID` | 语音退回文字时保持同一编号。宿主在上一轮和其 `Played` 调用完成后切换，再走文字 `Turn`。取消的正式轮丢弃这次回答，宿主可重提交 |
| `Coverage` | `interviewID → []CoverageItem` | 提供右栏当前经历状态、题数及追问数。状态为 `asking`（正在问）、`asked`（问过）、`unasked`（没问） |
| `End` | `interviewID, reason` | 取消并等待本场补搜与评证结算，封存转写，并在结束事务排复盘。可重复调用 |
| `Transcript` | `interviewID → Transcript` | 读取本机 `transcripts/<interviewID>.json`。文件权限 0600 |
| `Review` | `interviewID → *Review` | 读取经历等级、逐题记录、新事实及对应卡片编号。任务尚未生成时为 `nil` |
| `Practice` | `interviewID, questionIndex, MockOptions → interviewID` | 建一场单题练习，逐字使用所选问题。答毕收尾并可沿用正常复盘入口 |
| `SaveRecap` / `Recap` | `interviewID, Recap` / `interviewID → *Recap` | 保存和读取三项速记及 `skipped`。K 可继续读取 `interviews.recap` |
| `CaptureFact` | `interviewID, claimCode, quote → proposalID` | 备面或看复盘时补了一句新数字原话，立即建立待确认卡。数字已知时返回 0。为简报选定一场面试即可使用 |
| `CardHandlers` | `map[string]proposals.Handler` | 注册 `interview.claim`，确认后按资料库编号规则写入要点 |

前端收到 `Sentence` 的 `turn`、`index` 和 `text` 后可以逐句显示或送合成。面试官内部提问标记在 Go 端消费。短暂停顿的 `partial=true` 即使跑出文字也不入转写或覆盖，费用计入。语音负责在试跑时抑制播报。会话花费合并已结算的模型、联网与累计语音费用，达到上限即停止开启下一轮。服务商在单次调用后报告实耗，正在执行的请求可能使实际金额跨过上限。结束后的独立复盘按月度模型预算计价。

## 简报 JSON

`application_briefs.content.brief` 存此对象，`library` 由 K 更新。以下号码、时间与内容为假模型样例。

```json
{
  "application_id": 1,
  "interview_id": 30,
  "source": {
    "kind": "application",
    "notice": "基于这次投递的简历快照",
    "application_id": 1,
    "snapshot_id": 3,
    "version": 2,
    "created_at": 1796040000000
  },
  "deep_dives": [
    {"claim_code": "E05", "question": "怎样压测？", "why": "岗位需要", "metric_unbacked": true}
  ],
  "numbers": [
    {
      "claim_code": "E05",
      "experience_id": 1,
      "text": "参与 Redis 压测 3k QPS，峰值 4k QPS",
      "number": "3k QPS",
      "range": {"start": 12, "end": 18},
      "backed": true,
      "sources": [{"id": 1, "kind": "github", "ref": "example-commit", "name": "example-commit", "excerpt": "压测 3k QPS"}]
    },
    {
      "claim_code": "E05",
      "experience_id": 1,
      "text": "参与 Redis 压测 3k QPS，峰值 4k QPS",
      "number": "4k QPS",
      "range": {"start": 22, "end": 28},
      "backed": false,
      "sources": []
    }
  ],
  "questions": [
    {"id": 7, "kind": "basics", "origin": "mianjing", "text": "如何验证 Redis 缓存方案？", "mentions": 6, "sources": ["https://redis.io/docs/"]}
  ],
  "prior_rounds": [
    {"interview_id": 29, "kind": "real", "round": "第一轮", "recap": {"asked": ["如何压测？"], "weak": [], "revealed": "下一轮看验证"}}
  ],
  "consistency": [],
  "model": "fixture/script",
  "prompt_version": "brief-v1"
}
```

另外两种 `source.kind` 为 `platform` 和 `master`。顶部对应显示「没有投递简历快照，按 BOSS 在线简历快照」与「没有投递快照，按主简历」。BOSS 降级来源读取已存在的 `origin=platform` 快照。采用的定制行从冻结 Typst 内嵌文字和行号核对，导入文本通过可核对的显式编号或原句匹配。资料页「补充出处」可拿 `claim_code` 定位要点，调用既有的附件证据接口。含单位的指标有独立证据才标为 `backed`。

## 写法对比 JSON

`kind` 的四种值为 `number`（数字不同）、`role`（角色不同）、`time`（时间不同）、`added`（本次新增）。两侧范围均为 rune 下标，左闭右开。前端可对文本用 `Array.from(text)` 后按范围切片。各侧的版本日期取对应快照的 `created_at`，可用其 `application_id`、`snapshot_id` 打开本机快照。

```json
[
  {
    "claim_code": "E05",
    "experience": "订单服务",
    "kind": "role",
    "current": "参与 Redis 压测",
    "previous": "负责 Redis 压测",
    "current_source": {"kind": "application", "notice": "基于这次投递的简历快照", "application_id": 1, "snapshot_id": 3, "version": 2, "created_at": 1796040000000},
    "previous_source": {"kind": "application", "notice": "基于这次投递的简历快照", "application_id": 2, "snapshot_id": 1, "version": 1, "created_at": 1775952000000},
    "previous_job": "后端实习",
    "previous_target": "2026 暑期实习",
    "current_ranges": [{"start": 0, "end": 2}],
    "previous_ranges": [{"start": 0, "end": 2}]
  }
]
```

## 转写、覆盖和复盘 JSON

```json
{
  "interview_id": 32,
  "lines": [
    {"speaker": "interviewer", "start_ms": 1800000001000, "end_ms": 1800000002000, "text": "你怎样验证 Redis 方案？", "turn": 1, "index": 0},
    {"speaker": "candidate", "start_ms": 1800000003000, "end_ms": 1800000005000, "text": "峰值测到了 4k QPS。", "turn": 2, "index": 0},
    {"speaker": "interviewer", "start_ms": 1800000005500, "end_ms": 1800000006800, "text": "具体怎样回切？", "turn": 2, "index": 0}
  ]
}
```

```json
[
  {"experience_id": 1, "experience": "订单服务", "state": "asked", "questions": 2, "follow_ups": 1},
  {"experience_id": 2, "experience": "服务测试", "state": "asking", "questions": 1, "follow_ups": 0},
  {"experience_id": 3, "experience": "课程项目", "state": "unasked", "questions": 0, "follow_ups": 0}
]
```

```json
{
  "interview_id": 32,
  "experiences": [
    {"experience_id": 1, "experience": "订单服务", "status": "回答含糊", "questions": 1, "gap": "没有说明压测时长"},
    {"experience_id": 2, "experience": "服务测试", "status": "回答清晰", "questions": 1},
    {"experience_id": 3, "experience": "课程项目", "status": "未涉及", "questions": 0}
  ],
  "questions": [
    {"index": 0, "turn": 1, "experience_id": 1, "claim_code": "E05", "library_id": 7, "question": "你怎样验证 Redis 方案？", "answer": "峰值测到了 4k QPS。", "gap": "没有说明压测时长", "weak": true},
    {"index": 1, "turn": 2, "experience_id": 2, "claim_code": "E07", "question": "具体怎样回切？", "answer": "先切灰度再回读。"}
  ],
  "facts": [
    {"interview_id": 32, "experience_id": 1, "claim_code": "E05", "title": "峰值吞吐", "quote": "峰值测到了 4k QPS", "source": "面试里你说的"}
  ],
  "proposal_id": 1,
  "model": "fixture/script",
  "prompt_version": "debrief-v1"
}
```

`interview.claim` 单条 payload 同 `facts` 条目。核对逐字原话和所属经历后才建卡。用户确认后，仅该条进入经历库，`claim_sources.ref` 为 `interview:32`，来源依实际类别显示「模拟面试」或「真实面试」。这类来源可保留自述，“有独立证据”由资料库的证据来源判定。

## 验收范围

```sh
go test ./internal/interview/... ./internal/profile/...
go vet ./internal/interview/...
go test -count=50 -run 'TestVoiceInterruptionPartialFallbackAndCost|TestEndWaitsForAnswerAccounting' ./internal/interview/...
go test -race ./internal/interview/...
```

假模型和临时 SQLite 验证三种简报来源、共享简报键、要点核对、数字出处、差异标注、速记、时段、追问限制、语音累计花费和中断、转写、逐题复盘和重练、新事实确认及搜索词隐私。重复 50 次和竞态检查均通过，覆盖了结束前等待取消请求的费用落盘。真实供应商、BOSS 快照采集、前端截图及语音实机体验由宿主接线后验收。既有上传 PDF 快照若缺少脱敏文字，且没有可读的冻结 Typst，当前会返回这份快照无法读取，由宿主在投递详情处理。
