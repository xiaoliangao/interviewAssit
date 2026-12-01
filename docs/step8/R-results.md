# 第 8 步 R · 岗位打分

## 验收

`go test ./internal/rank/...`、`go vet ./internal/rank/...`、`go test ./internal/...` 和 `go test ./cmd/app` 已通过。测试使用临时 SQLite、固定时钟和假模型。

| 验收 | 证据 |
| --- | --- |
| JOB-13 硬门槛 | `TestHardGates` 对届次、学历、专业、到岗、月份、每周天数和城市逐项跑满足、不满足、含糊、没写四种情况。另测专业大类未收录时警告。`TestEffectiveCompanyExclusions` 测外包、驻场、否定字样、作用域、状态和有效期。`TestSummaryAndKnownExclusionDoNotCallModel` 验证已有学历要求时可直接排除，只能从正文得知要求时先解析一次，两个分均为空。 |
| JOB-14 未知 | `TestAggregate` 验证未知不进分母、两端极值、四舍五入、零权重和全未知。`TestValidateClaims` 验证无 JD 引文或无有效引用的高分都降为未知。`TestSummaryAndKnownExclusionDoNotCallModel` 验证摘要只算卡片城市和薪资，并且完全在本机处理。 |
| JOB-15 引用 | `TestValidateClaims` 验证删除不存在及重复的编号。`TestTagsKeepScoresAndJDRefreshes` 验证 `Explain` 返回 E05 的实际标题。 |
| JOB-16 权重 | `TestWeightChangeAppendsHistory` 验证非法值不写、权重变更只排一项重算、各未归档方向都有新行、已归档岗位保留原行、同毫秒的新行排在前面。 |
| JOB-17 工作安排标签 | `TestTagsKeepScoresAndJDRefreshes` 在原 JD 末尾加入「并能抗压。大小周」，验证两次评分收到的正文相同、两个分不变、标签仍展示。也验证正文不变时复用解析结果，变化后重新解析。 |
| JOB-18 自动打分 | `TestRankTaskUsesFastTierAndMonthlyAccounting` 通过真实任务队列和 `llmcall` 加假服务商验证快档、结构化输出、任务编号与后台参数；两次实际请求合计记账 200 微元，预算触顶后第三次调用未发送，第一条评分仍保留，并生成预算卡片。 |
| JOB-21 加入评测集 | `TestEvalUsesStoredInputsAndRedactsCanaries` 验证评测文件使用评分当时的 JD、最小化要点和两类模型输出；编辑岗位或要点后旧样例仍准确。JD、模型理由、要点和备注中的身份及登记金丝雀均未落入评测文件。手动按钮由主持人验收。 |
| JOB-22 界面数据 | `TestTagsKeepScoresAndJDRefreshes` 验证最新分数、维度标签、要点标题和 swing。双环及截图由主持人验收。 |

`TestMergeJDVerifiesQuotesAndPrefersPage` 另外验证页面字段优先、没有逐字引文的字段丢弃、字段值与引文可核对，以及原文「优先」能补上 `vague`。

## 构造和调用

```go
scorer := rank.New(rank.Deps{
    DB: db, Queue: queue, Caller: caller, Profile: profiles, Memory: memories,
    Evals: db.Layout.Evals, Now: time.Now, Log: logger,
})
err := scorer.Score(ctx, []int64{12, 18}, 3)
```

`*profile.Service` 可直接注入。构造时向队列注册 `jobs.RankTask`（`rank.score`，`Network: true`）。采集入库由 J 按批排任务，联网后需要立即读分时调用 `Score`。以下是显式任务参数。

```json
{"job_ids":[12,18],"target_id":3}
```

`target_id` 为零或省略时执行全部未归档方向。权重变更在同一事务里写 `rank.weights` 并排 `{"job_ids":[]}`，任务运行时读取全部未归档岗位和方向。`Score(ctx, nil, 3)` 直接返回。队列进度示例为「岗位评分 3/6」；月度上限由 `llmcall` 拦截并发出 `system.budget` 卡片，已保存的评分可以照常读取。

- `Weights(ctx) (jobs.Weights, error)` 返回各维度的生效权重。调用 `SetWeights(ctx, jobs.Weights{"skills": 2, "salary": 0})` 替换权重，未传的键取 1。0 权重关闭维度对总分和 swing 的影响。
- `History(ctx, 12, 3) ([]rank.ScoreRow, error)` 返回历史行，按 `created_at` 毫秒、`id` 降序。同一岗位与方向的每次成功重算追加一行。
- `Explain(ctx, 12, 3) (rank.ScoreView, error)` 返回最新一行及标签、要点标题。还未产生分数行时返回 `sql.ErrNoRows`。仅未知或排除时仍有历史行，分数为 `null`。
- `AddEval(ctx, input) (string, error)` 保存最近一次评分的样例，成功返回文件路径。`Evals(ctx, "rank") (rank.EvalStatus, error)` 返回计数与是否达到 20 条。

### 界面 JSON

历史响应是 `ScoreRow` 数组。每项包含下面示例从 `id` 到 `detail` 的字段；`Explain` 另外带两个维度表和 `claim_titles`。行显示名取 `label`，如 `claim_titles["E05"]` 为「订单服务压测」，界面可显示「E05 订单服务压测」。监听数据库的 `job_scores` 变更刷新解释和列表，`settings` 刷新权重，`jobs` 刷新解析的 JD。

```json
{
  "id": 48,
  "job_id": 12,
  "target_id": 3,
  "resume_score": 84,
  "target_score": 100,
  "model": "example/fast",
  "prompt_version": "score-v1",
  "created_at": 1796040000000,
  "detail": {
    "resume": [
      {"key":"skills","score":84,"claims":["E05"],"reason":"要点提供 Go 实践。"},
      {"key":"internship","score":null},
      {"key":"projects","score":null},
      {"key":"education","score":null}
    ],
    "target": [
      {"key":"city","score":100,"reason":"岗位城市符合方向的城市偏好。"},
      {"key":"salary","score":null},
      {"key":"company_type","score":null},
      {"key":"direction","score":100,"reason":"岗位分类符合求职方向。"},
      {"key":"timing","score":null}
    ],
    "resume_swing":63,
    "target_swing":60,
    "tags":["大小周"],
    "claims":["E05"],
    "summary":false,
    "weights":{"skills":1,"internship":1,"projects":1,"education":1,"city":1,"salary":1,"company_type":1,"direction":1,"timing":1}
  },
  "resume_dimensions":[
    {"key":"skills","label":"技能"},
    {"key":"internship","label":"实习经历"},
    {"key":"projects","label":"项目经历"},
    {"key":"education","label":"学历专业"}
  ],
  "target_dimensions":[
    {"key":"city","label":"城市"},
    {"key":"salary","label":"薪资"},
    {"key":"company_type","label":"公司类型"},
    {"key":"direction","label":"方向"},
    {"key":"timing","label":"到岗和时长"}
  ],
  "claim_titles":{"E05":"订单服务压测"}
}
```

有不满足或含糊的门槛时，`detail` 分别带 `excluded` 或 `warnings`，条目形如 `{"key":"degree","reason":"要求硕士及以上，不符合你的学历。","from":"jd"}`。已知权重和为零时对应总分为 `null`，swing 为 0。薪资用岗位薪资区间达到期望下限的占比，达到下限的定值记 100。方向用岗位 `category` 比对方向名，缺分类或分类为「其他」时未知。

## 提示词和 JD

- `internal/rank/prompt/parse-v1.md` 把 JD 封装为用户消息里的 JSON 外部内容块，使用 schema 请求带原文片段的字段。本机核对引文并按字段保留原有 `page_fields`。收到明确的页面条件或生效的记忆排除时先检查硬门槛。需要从正文提取门槛时先解析一次，再决定是否进入评分。J 在正文或页面字段变化时清空 `jd_fields`，R 只把合并后的 `jobs.JDFields` 写回该列。
- `internal/rank/prompt/score-v1.md` 用同一提示词的 `resume` 和 `target` 两种模式，分别给简历维度和公司类型评分。岗位要求须有 JD 引文；简历维度高分须有目前存在的要点编号。要点只发送脱敏文本、编号、经历类型、参与程度以及数字佐证标志。生效的公司偏好按最小发送说法处理，有可用偏好才请求公司类型评分。学历和专业的硬门槛在本机比较。评分正文过滤工作安排标签。

## 评测文件

`AddEval` 的入参示例。

```json
{"job_id":12,"target_id":3,"corrected":{"resume_score":89,"target_score":null,"dimensions":{"skills":90}},"note":"补上对项目经历的核对"}
```

保存到 `evals/rank/20261130T120000.000000000Z-12.json`。一个文件对应一次用户纠正。同一毫秒可保存多份。评分时把已经脱敏的输入和模型回复写入本机 `evals/.rank-scores`，与评分行对上后才允许加入评测。早于此功能的评分或缺少本机快照的评分需要先重算。

```json
{
  "job_id":12,"target_id":3,"score_id":48,"scored_at":1796040000000,"created_at":1796040060000,
  "prompt_version":"score-v1","parse_prompt_version":"parse-v1","model":"example/fast",
  "resume_score":84,"target_score":100,"jd":"熟练 Go。大小周。","scoring_jd":"熟练 Go",
  "claims":[{"code":"E05","kind":"project","text":"为订单服务编写 Go 压测脚本","involvement":"member","has_metric":false,"backed":false}],
  "resume_output":{"dimensions":{"skills":{"score":84,"claims":["E05"],"quote":"熟练 Go"}}},
  "company_output":null,
  "corrected":{"resume_score":89,"target_score":null,"dimensions":{"skills":90}},
  "note":"补上对项目经历的核对"
}
```

有公司类型调用时，`preferences` 保存发送的偏好，`company_output` 保存那次模型回复。样例里的模型输出保留校验前的分数和编号，便于评测引用错误。评测计数示例为 `{"task":"rank","count":1,"min_samples":20,"ready":false}`。达到 20 条时 `ready` 为真，运行器由 1.5 版交付。
