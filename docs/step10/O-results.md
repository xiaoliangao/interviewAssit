# 第 10 步 O · Offer 与进度页

## 宿主接线

将 `offers.New(offers.Deps{DB, Queue, Caller, Proposals, Outward, Boss, Apps, Agenda, Stoppers, Now, Log})` 注入 `progress.Deps.Offers`，在启动队列前注册 `offers.CardHandlers()`。`Boss` 可直接使用 E 更新后的 `*boss.Client`，发送需要支持 `ChatText + outward.Chat`，客户端的 `SelectThread` 会在读取指定会话前调用。`Agenda` 接 P 的 `Put`，`Apps` 接投递服务，`Stoppers` 接各项同方向的后台活动。`dashboard.New(dashboard.Deps{DB, Now})` 与 Offer 服务可以使用同一个时钟。

| 建议绑定名 | Go 方法与结果 |
| --- | --- |
| `OfferCompare` | `Compare(ctx, jobType, targetID)` 返回 `columns` 和 `rows`。`jobType` 为 `campus`、`intern` 或 `social`，`targetID=0` 查询该类型的全部方向。`kind=intent` 显示「意向」。 |
| `OfferEditField` | `EditField(ctx, offerID, key, text)` 返回已保存的 Offer。传空文本可清除该字段。`monthly_pay` 和 `salary_months` 可分别修改。 |
| `OfferPrepareCloseout` | `PrepareCloseout(ctx, offerID)` 排起草任务，返回 `planID`。 |
| `OfferCloseoutCard` | `CloseoutCard(ctx, planID)` 返回 `proposalID`，起草未完成时返回 `0`。使用 `Inbox.Get` 取得卡片。 |
| `OfferCloseoutResult` | `CloseoutResult(ctx, planID)` 返回已确认条目的结果，按 `index` 对应原卡片。`copy` 可复制 `text`，`open_message` 用卡片的 `message_id` 打开原邮件，`confirmed` 可用 `action_id` 查看 BOSS 账本。 |
| `DashboardSummary` | `Summary(ctx, period)` 接受 `week`、`month`、`all`，返回计数、表格行、费用、近期安排和可用的分数回流。所有时间字段为 Unix 毫秒，回复率为 0 到 1。 |
| `DashboardSetThreshold` | 用户点击应用分数线后调用 `SetThreshold(ctx, score)`，接受 0 到 100 的整数。 |

收尾卡片类型为 `offers.closeout`。第 0 项是接受 Offer 的本地状态变更，保留勾选才能执行其余项。用 `Inbox.Approve(ctx, proposalID, {updated_at, edits})` 提交选择。每条 BOSS 消息各有条目，界面可呈现独立勾选框并在 `edits[].checked` 传回每项选择。修改文案时在完整条目 JSON 里只改 `text`。一个 Stopper 是一个选项，`pending` 列出该方向的全部待办，`Stopper.Stop` 按方向停止。已选的面试保留原记录，在 `meta.canceled_at` 标记并结束本地提醒。普通邮件提供复制文案，ATS 或 noreply 提供原邮件入口。

沿用 `data:changed`。收到 `tasks`、`proposals`、`outward_actions` 或收尾 `settings` 变更时刷新卡片及结果。Offer 比较监听 `offers`、`applications`、`job_scores`。进度页监听 `jobs`、`job_scores`、`applications`、`app_events`、`interviews`、`messages`、`usage`、`agenda_items` 和 `settings`。

## 统计与计算口径

- 进度页以本地周一、本地月初作为周期起点。采集和过线数以岗位入库时间计，过线取各方向最新简历分。投递几项以正式投递时间为队列入口，已回复、面试和 Offer 取截至查询时已记录的进度。面试按取得真实面试机会的投递数统计，模拟面试不计。BOSS 只打过招呼的记录进入单列渠道统计。自动回复、打招呼回执和已读提示不计为回复。
- 本月费用以 `usage.cost_micro_cny` 汇总，`speech` 计入模拟面试，未知单价另计次数。上限读 `budget.monthly_cny`，默认 ¥100。
- 结案样本来自四种终态，回流比较实际有面试和正式投递后无回复的已知简历分。两组平均分均可用且面试平均分更高时，建议值为两组均值的中点取整。`rank`、`jobs` 内未找到现有设置键，显式使用 `dashboard.threshold`，默认 70。
- Offer 保留可追溯的金额原文。可归一时，首年按固定月薪 × 月数加已核对的签字费。社招有明确的往年年终金额时可加入估算，标为 `estimate=true`，与固定金额混合时不标该行最优。实习按日薪 × 每周天数 × 52 ÷ 12，保留两位小数。条件区间、无法统一单位的值保留原文。答复截止按带时分的日期或本地日期存储，只有日期时取当日 23:59 并标全天。来源位于 `sources`，手填来源显示「你填的」。

## 自动验收

```sh
go test ./internal/offers/... ./internal/dashboard/...
go vet ./internal/offers/... ./internal/dashboard/...
```

夹具覆盖三套字段、片段和字段值本机核对、派发日程、手填优先、同方向选择性收尾、先记 `chat` 账本再发送、无邮件账本、资料与快照保留。三个进度周期的数与直接 SQL 对照。19 个结案隐藏回流，20 个显示。画板截图和真实 BOSS 由宿主接线后核验。

## 测试生成的 JSON

### 校招字段

```json
{
  "deadline": {
    "text": "12月22日18:00",
    "at": 1797933600000,
    "sources": [{"kind":"email","message_id":10,"event_id":7,"excerpt":"12月22日18:00前答复"}],
    "observed_at": 1796029200000
  },
  "first_year_total": {
    "text": "420000 元",
    "number": 420000,
    "unit": "CNY",
    "calculation": "固定月薪 × 发薪月数 + 签字费，仅含已核对的薪酬",
    "sources": [{"kind":"email","message_id":10,"event_id":7,"excerpt":"月薪26k"},{"kind":"email","message_id":10,"event_id":7,"excerpt":"15薪"},{"kind":"email","message_id":10,"event_id":7,"excerpt":"签字费3万元"}],
    "observed_at": 1796029200000
  },
  "monthly_pay": {
    "text": "26k",
    "number": 26000,
    "unit": "CNY/月",
    "sources": [{"kind":"email","message_id":10,"event_id":7,"excerpt":"月薪26k"}],
    "observed_at": 1796029200000
  },
  "penalty": {
    "text": "无",
    "number": 0,
    "unit": "CNY",
    "sources": [{"kind":"email","message_id":10,"event_id":7,"excerpt":"三方违约金无"}],
    "observed_at": 1796029200000
  },
  "probation": {
    "text": "3个月",
    "number": 3,
    "unit": "月",
    "sources": [{"kind":"email","message_id":10,"event_id":7,"excerpt":"试用期3个月"}],
    "observed_at": 1796029200000
  },
  "salary_months": {
    "text": "15薪",
    "number": 15,
    "unit": "月",
    "sources": [{"kind":"email","message_id":10,"event_id":7,"excerpt":"15薪"}],
    "observed_at": 1796029200000
  },
  "signing_bonus": {
    "text": "3万元",
    "number": 30000,
    "unit": "CNY",
    "sources": [{"kind":"email","message_id":10,"event_id":7,"excerpt":"签字费3万元"}],
    "observed_at": 1796029200000
  }
}
```

### 实习字段

```json
{
  "conversion_defense": {
    "text": "有",
    "sources": [{"kind":"assistant","quote":"实习意向：日薪350元，每周5天，有转正答辩，往年转正率60%，至少实习3个月。","excerpt":"有转正答辩"}],
    "observed_at": 1796029200000
  },
  "conversion_rate": {
    "text": "60%",
    "number": 60,
    "unit": "%",
    "sources": [{"kind":"assistant","quote":"实习意向：日薪350元，每周5天，有转正答辩，往年转正率60%，至少实习3个月。","excerpt":"往年转正率60%"}],
    "observed_at": 1796029200000
  },
  "daily_pay": {
    "text": "350元",
    "number": 350,
    "unit": "CNY/天",
    "sources": [{"kind":"assistant","quote":"实习意向：日薪350元，每周5天，有转正答辩，往年转正率60%，至少实习3个月。","excerpt":"日薪350元"}],
    "observed_at": 1796029200000
  },
  "days_per_week": {
    "text": "5天",
    "number": 5,
    "unit": "天/周",
    "sources": [{"kind":"assistant","quote":"实习意向：日薪350元，每周5天，有转正答辩，往年转正率60%，至少实习3个月。","excerpt":"每周5天"}],
    "observed_at": 1796029200000
  },
  "min_duration": {
    "text": "3个月",
    "number": 3,
    "unit": "月",
    "sources": [{"kind":"assistant","quote":"实习意向：日薪350元，每周5天，有转正答辩，往年转正率60%，至少实习3个月。","excerpt":"至少实习3个月"}],
    "observed_at": 1796029200000
  },
  "monthly_income": {
    "text": "7583.33 元",
    "number": 7583.33,
    "unit": "CNY/月",
    "calculation": "日薪 × 每周天数 × 52 ÷ 12，不含补贴",
    "sources": [{"kind":"assistant","quote":"实习意向：日薪350元，每周5天，有转正答辩，往年转正率60%，至少实习3个月。","excerpt":"日薪350元"},{"kind":"assistant","quote":"实习意向：日薪350元，每周5天，有转正答辩，往年转正率60%，至少实习3个月。","excerpt":"每周5天"}],
    "observed_at": 1796029200000
  }
}
```

### 社招字段

```json
{
  "annual_bonus": {
    "text": "8万元",
    "number": 80000,
    "unit": "CNY",
    "sources": [{"kind":"assistant","quote":"社招 Offer：固定月薪30k、12薪；历史年终8万元；期权1000份，归属期4年。","excerpt":"历史年终8万元"}],
    "observed_at": 1796029200000
  },
  "equity": {
    "text": "1000份",
    "sources": [{"kind":"assistant","quote":"社招 Offer：固定月薪30k、12薪；历史年终8万元；期权1000份，归属期4年。","excerpt":"期权1000份"}],
    "observed_at": 1796029200000
  },
  "first_year_total": {
    "text": "440000 元",
    "number": 440000,
    "unit": "CNY",
    "calculation": "固定月薪 × 发薪月数 + 往年年终奖，按历史金额估算，未计入股权",
    "estimate": true,
    "sources": [{"kind":"assistant","quote":"社招 Offer：固定月薪30k、12薪；历史年终8万元；期权1000份，归属期4年。","excerpt":"固定月薪30k"},{"kind":"assistant","quote":"社招 Offer：固定月薪30k、12薪；历史年终8万元；期权1000份，归属期4年。","excerpt":"12薪"},{"kind":"assistant","quote":"社招 Offer：固定月薪30k、12薪；历史年终8万元；期权1000份，归属期4年。","excerpt":"历史年终8万元"}],
    "observed_at": 1796029200000
  },
  "monthly_pay": {
    "text": "30k",
    "number": 30000,
    "unit": "CNY/月",
    "sources": [{"kind":"assistant","quote":"社招 Offer：固定月薪30k、12薪；历史年终8万元；期权1000份，归属期4年。","excerpt":"固定月薪30k"}],
    "observed_at": 1796029200000
  },
  "salary_months": {
    "text": "12薪",
    "number": 12,
    "unit": "月",
    "sources": [{"kind":"assistant","quote":"社招 Offer：固定月薪30k、12薪；历史年终8万元；期权1000份，归属期4年。","excerpt":"12薪"}],
    "observed_at": 1796029200000
  },
  "vesting": {
    "text": "4年",
    "sources": [{"kind":"assistant","quote":"社招 Offer：固定月薪30k、12薪；历史年终8万元；期权1000份，归属期4年。","excerpt":"归属期4年"}],
    "observed_at": 1796029200000
  }
}
```

### 校招 Offer 对比表

```json
{
  "columns": [
    {"id":1,"application_id":1,"application_status":"offer","job_type":"campus","kind":"offer","title":"后端开发","company":"示例科技","decision":"pending","deadline":1797933600000},
    {"id":2,"application_id":2,"application_status":"offer","job_type":"campus","kind":"offer","title":"后端开发","company":"演示公司","decision":"pending","deadline":1797782340000}
  ],
  "rows": [
    {"key":"monthly_pay","label":"月薪 × 月数","cells":[{"offer_id":1,"value":{"text":"26k × 15薪","number":390000,"unit":"CNY","calculation":"按月薪 × 发薪月数比较","sources":[{"kind":"email","message_id":10,"event_id":7,"excerpt":"月薪26k"},{"kind":"email","message_id":10,"event_id":7,"excerpt":"15薪"}]},"best":true},{"offer_id":2,"value":{"text":"24k × 16薪","number":384000,"unit":"CNY","calculation":"按月薪 × 发薪月数比较","sources":[{"kind":"chat","message_id":11,"excerpt":"月薪24k"},{"kind":"chat","message_id":11,"excerpt":"16薪"}]}}]},
    {"key":"signing_bonus","label":"签字费","cells":[{"offer_id":1,"value":{"text":"3万元","number":30000,"unit":"CNY","sources":[{"kind":"email","message_id":10,"event_id":7,"excerpt":"签字费3万元"}],"observed_at":1796029200000}},{"offer_id":2}]},
    {"key":"first_year_total","label":"首年总包","cells":[{"offer_id":1,"value":{"text":"420000 元","number":420000,"unit":"CNY","calculation":"固定月薪 × 发薪月数 + 签字费，仅含已核对的薪酬","sources":[{"kind":"email","message_id":10,"event_id":7,"excerpt":"月薪26k"},{"kind":"email","message_id":10,"event_id":7,"excerpt":"15薪"},{"kind":"email","message_id":10,"event_id":7,"excerpt":"签字费3万元"}],"observed_at":1796029200000},"best":true},{"offer_id":2,"value":{"text":"384000 元","number":384000,"unit":"CNY","calculation":"固定月薪 × 发薪月数，仅含已核对的固定薪酬","sources":[{"kind":"chat","message_id":11,"excerpt":"月薪24k"},{"kind":"chat","message_id":11,"excerpt":"16薪"}],"observed_at":1796029200000}}]},
    {"key":"housing_fund","label":"公积金","cells":[{"offer_id":1},{"offer_id":2}]},
    {"key":"housing_allowance","label":"住房补贴","cells":[{"offer_id":1},{"offer_id":2}]},
    {"key":"city","label":"城市","cells":[{"offer_id":1},{"offer_id":2}]},
    {"key":"residency","label":"落户","cells":[{"offer_id":1},{"offer_id":2}]},
    {"key":"probation","label":"试用期","cells":[{"offer_id":1,"value":{"text":"3个月","number":3,"unit":"月","sources":[{"kind":"email","message_id":10,"event_id":7,"excerpt":"试用期3个月"}],"observed_at":1796029200000},"best":true},{"offer_id":2,"value":{"text":"6个月","number":6,"unit":"月","sources":[{"kind":"chat","message_id":11,"excerpt":"试用期6个月"}],"observed_at":1796029200000}}]},
    {"key":"penalty","label":"三方违约金","cells":[{"offer_id":1,"value":{"text":"无","number":0,"unit":"CNY","sources":[{"kind":"email","message_id":10,"event_id":7,"excerpt":"三方违约金无"}],"observed_at":1796029200000},"best":true},{"offer_id":2,"value":{"text":"5000元","number":5000,"unit":"CNY","sources":[{"kind":"chat","message_id":11,"excerpt":"三方违约金5000元"}],"observed_at":1796029200000}}]},
    {"key":"target_match","label":"目标匹配","cells":[{"offer_id":1,"value":{"text":"88 分","number":88,"unit":"分","sources":[{"kind":"job_score","job_score_id":2}]},"best":true},{"offer_id":2,"value":{"text":"70 分","number":70,"unit":"分","sources":[{"kind":"job_score","job_score_id":3}]}}]},
    {"key":"deadline","label":"答复截止","cells":[{"offer_id":1,"value":{"text":"12月22日18:00","at":1797933600000,"sources":[{"kind":"email","message_id":10,"event_id":7,"excerpt":"12月22日18:00前答复"}],"observed_at":1796029200000}},{"offer_id":2,"value":{"text":"2026-12-20","at":1797782340000,"all_day":true,"sources":[{"kind":"chat","message_id":11,"excerpt":"2026-12-20前答复"}],"observed_at":1796029200000},"nearest_deadline":true}]}
  ]
}
```

### 收尾确认卡片

```json
{
  "id": 1,
  "kind": "offers.closeout",
  "title": "接受 示例科技 · 后端开发",
  "status": "pending",
  "items": [
    {"summary":"确认接受 · 示例科技 · 后端开发","payload":{"plan_id":1,"index":0,"kind":"accept","target_id":1,"application_id":1,"offer_id":1,"version":1,"application_version":1},"target":"offers/1","target_updated_at":1,"checked":true,"edited":false},
    {"summary":"回复接受 · 示例科技 · 后端开发","payload":{"plan_id":1,"index":1,"kind":"accept_reply","target_id":1,"application_id":1,"offer_id":1,"version":1,"application_version":1,"delivery":"boss","text":"您好，感谢认可，我确认接受 Offer。","message_id":1,"thread_key":"thread-1"},"target":"offers/1","target_updated_at":1,"checked":true,"edited":false},
    {"summary":"婉拒 · 演示公司 · 后端开发","payload":{"plan_id":1,"index":2,"kind":"decline","target_id":1,"application_id":2,"offer_id":2,"version":1,"application_version":1,"delivery":"boss","text":"您好，感谢您的时间，我的安排有变。","message_id":2,"thread_key":"thread-2"},"target":"offers/2","target_updated_at":1,"checked":true,"edited":false},
    {"summary":"婉拒 · 示例科技 · 基础架构","payload":{"plan_id":1,"index":3,"kind":"decline","target_id":1,"application_id":3,"offer_id":3,"version":1,"application_version":1,"delivery":"copy","text":"您好，感谢您的时间，我的安排有变。","message_id":3},"target":"offers/3","target_updated_at":1,"checked":true,"edited":false},
    {"summary":"取消面试 · 示例科技 · 平台研发 · 一面 11-30 18:00","payload":{"plan_id":1,"index":4,"kind":"cancel_interview","target_id":1,"application_id":5,"interview_id":5,"version":1,"application_version":1,"delivery":"copy","text":"您好，感谢您的时间，我的安排有变。"},"target":"interviews/5","target_updated_at":1,"checked":true,"edited":false},
    {"summary":"停止 · 面经采集","payload":{"plan_id":1,"index":5,"kind":"stop","target_id":1,"stopper":"面经采集","pending":["方向 1 的待办"]},"target_updated_at":0,"checked":true,"edited":false},
    {"summary":"停止 · 自动打招呼","payload":{"plan_id":1,"index":6,"kind":"stop","target_id":1,"stopper":"自动打招呼","pending":["方向 1 的待办"]},"target_updated_at":0,"checked":true,"edited":false}
  ],
  "source": "task",
  "source_id": 1,
  "expires_at": 1796115600000,
  "decided_at": null,
  "created_at": 1796029200000,
  "updated_at": 1796029200000
}
```

### 勾选后的结果

```json
{
  "card_id": 1,
  "items": [
    {"index":0,"status":"done"},
    {"index":1,"status":"confirmed","task_id":3,"action_id":1},
    {"index":3,"status":"copy","text":"您好，感谢您的时间，我的安排有变。"},
    {"index":4,"status":"copy","text":"您好，感谢您的时间，我的安排有变。"},
    {"index":5,"status":"done"}
  ]
}
```

### 本月进度页

```json
{
  "period": "month",
  "start_at": 1796054400000,
  "as_of": 1796788800000,
  "threshold": 70,
  "counts": {
    "applied": 3,
    "replied": 2,
    "reply_rate": 0.6666666666666666,
    "interview": 1,
    "offer": 1
  },
  "funnel": [
    {"key":"collected","label":"采集","count":6},
    {"key":"above_threshold","label":"70 分以上","count":3},
    {"key":"applied","label":"投递","count":3},
    {"key":"replied","label":"已回复","count":2},
    {"key":"interview","label":"面试","count":1},
    {"key":"offer","label":"Offer","count":1}
  ],
  "by_channel": [
    {"key":"boss_greeting","label":"BOSS 打招呼","total":3,"replied":2,"rate":0.6666666666666666},
    {"key":"official","label":"官网网申","total":1,"replied":1,"rate":1},
    {"key":"referral","label":"内推","total":1,"replied":0,"rate":0}
  ],
  "by_target": [
    {"key":"1","label":"后端开发","target_id":1,"total":1,"replied":1,"rate":1},
    {"key":"2","label":"基础架构","target_id":2,"total":2,"replied":1,"rate":0.5}
  ],
  "monthly_cost": {
    "start_at": 1796054400000,
    "end_at": 1798732800000,
    "total_micro_cny": 10500000,
    "limit_micro_cny": 45500000,
    "by_purpose": [{"key":"assistant","label":"助手","cost_micro_cny":1000000,"calls":1,"unknown_price_calls":0},{"key":"mock_interview","label":"模拟面试","cost_micro_cny":4500000,"calls":3,"unknown_price_calls":1},{"key":"resume","label":"改简历","cost_micro_cny":2000000,"calls":1,"unknown_price_calls":0},{"key":"score","label":"打分","cost_micro_cny":3000000,"calls":1,"unknown_price_calls":0}]
  },
  "upcoming": [
    {"id":1,"kind":"interview","title":"示例一面","starts_at":1796875200000,"all_day":false},
    {"id":4,"kind":"assessment","title":"示例测评","starts_at":1796875200000,"all_day":false}
  ]
}
```

### 20 个结案后的回流

```json
{
  "closed": 20,
  "interviewed": {
    "scored": 8,
    "average": 84,
    "bins": [{"min":0,"max":9,"count":0},{"min":10,"max":19,"count":0},{"min":20,"max":29,"count":0},{"min":30,"max":39,"count":0},{"min":40,"max":49,"count":0},{"min":50,"max":59,"count":0},{"min":60,"max":69,"count":0},{"min":70,"max":79,"count":0},{"min":80,"max":89,"count":8},{"min":90,"max":100,"count":0}]
  },
  "no_reply": {
    "scored": 12,
    "average": 70,
    "bins": [{"min":0,"max":9,"count":0},{"min":10,"max":19,"count":0},{"min":20,"max":29,"count":0},{"min":30,"max":39,"count":0},{"min":40,"max":49,"count":0},{"min":50,"max":59,"count":0},{"min":60,"max":69,"count":0},{"min":70,"max":79,"count":12},{"min":80,"max":89,"count":0},{"min":90,"max":100,"count":0}]
  },
  "suggested_threshold": 77
}
```
