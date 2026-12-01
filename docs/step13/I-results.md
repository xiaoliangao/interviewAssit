# 方案调整 I · 实时语音主考官

## 接线

| 方法 | 参数与结果 |
| --- | --- |
| `interview.Service.Examiner()` | 返回 `followup.Examiner`，供快嘴调度使用。 |
| `Prepare(ctx, opts)` | 用 `MockOptions{Mode: "voice", …}` 创建模拟场次，返回 `interviewID`。 |
| `EstimateMicroCNY(ctx, interviewID)` | 返回主考官部分的预计费用，单位为人民币微元。 |
| `Brief(ctx, interviewID)` | 返回开场用的 `role`、`resume`、`pool`、`opening`、`max_minutes`。 |
| `Heard(ctx, interviewID, line, cumulativeVoiceCost)` | 写入 `who`、`text`、`start_ms`、`end_ms`、`interrupted`，并更新累计快嘴费用。传空文本时只同步费用。 |
| `Examine(ctx, interviewID)` | 对最新定稿回答调用主考官，返回 `turn`、`gaps`、`ask`、`finish`、`reason`。同场只允许一次在途调用。 |
| 可选 `VoiceLimit(ctx, interviewID)` | 可在只用问题池时查询合计费用和时长，返回 `time_limit`、`cost_limit` 或空字符串。 |
| `End(ctx, interviewID, reason)` | 保存完整转写并排复盘。 |
| `interview.Service.SwitchToText(ctx, interviewID)` | 继续使用同一场转写、覆盖和已保存的提纲，后续问题走文字面试官。 |

沿用 `interviews` 数据变更通知和现有复盘任务。语音回答的证据评估并入主考官，文字回答沿用逐答评证。接到新回答、切换或收尾时，调度取消已过时的主考官调用。取消后仍合并已记的费用，覆盖和提纲以成功提交的结果为准。

## 开场与提纲样例

`resume` 是从带编号的简历要点提取的 JSON 字符串。公司、学校等材料中的敏感值以及口述身份、联系方式走已有的面试脱敏范围，复用 `ScopeInterview + interviewID` 里的对照表。快嘴收到的文字保留占位符，身份登记及联系方式字段留在本机。

```json
{
  "role": "示例公司 · 后端开发 · 模拟面试",
  "resume": "[{\"claim_code\":\"E05\",\"experience_id\":1,\"experience\":\"库存服务\",\"text\":\"在⟦ORG_1⟧做过 Redis 压测\"}]",
  "pool": ["如何验证 Redis 的回放结果？"],
  "opening": {"turn": 0, "ask": "如何验证 Redis 的回放结果？"},
  "max_minutes": 45
}
```

```json
{
  "turn": 1,
  "gaps": ["给出了 QPS，但没有说明压测环境和统计口径。"],
  "ask": "核对在⟦ORG_1⟧测量 QPS 的条件、统计口径和对照组。"
}
```

收尾返回 `finish: true`，原因是 `finished`、`time_limit` 或 `cost_limit`。开场先挑未问经历和关联池题，有开场转写时登记对应题目。后续主考官的决定写进当前场次，覆盖和复盘共用同一份记录。超时回退时，能从实际口述匹配的池题会连回题库，口语改写无法匹配时仍保留这道问句。

## 转写和计价

- 本地转写沿用每场一个权限为 `0600` 的 JSON，按收到的顺序保存原文、说话人及起止时间，并保留 `interrupted`。固定的过渡语也会保存，复盘组题时略过。完整转写用于复盘。
- 慢脑尽量保留最近四段回答及前一问的全文。最近转写最多 5,600 个 JSON 字节，单段过长时截短，较早回答选取近期的短摘录，汇总最多 1,200 个 JSON 字节。简历要点、问题池和覆盖各预算 4,600、2,200 和 2,400 个 JSON 字节。连同提示词、结构约束和报文余量，每轮按 20,000 个输入 token 保守估算，输出参数为 512 token。
- 语音估价按每两分钟一答、轮数向上取整且最少一轮，用上述输入和输出上限乘主考官模型费率。使用现有 `models.routing`、`models.prices`、`fx.rates` 和脱敏名称设置 `models.redact_names`。任务键 `examiner` 默认强档。总开场估价由调度端加上快嘴部分，真实开销由现有用量账本记录。

## 自检

开场调用通过现有 App 日志记录。自检接线把 `interview.Deps.RecordVoiceBrief(ctx, brief)` 接到与假模型相同的 `requests.jsonl`。回调收到经过脱敏的开场数据。假模型识别 `examiner-v1`，依次追问 QPS 测量口径、改问另一段经历、自然收尾。主持人接线后可用 `scripts/demo-check.sh` 在至少两段经历的样例中验证完整流程。真实百炼的问答、打断和延迟由主持人验收。
