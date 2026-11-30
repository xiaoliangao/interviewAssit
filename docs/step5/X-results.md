# 第 5 步 X 后台记忆抽取

| 验收项 | 自动证据 |
| --- | --- |
| MEM-05、06 | `TestAdmission` 逐项拒绝缺理由、作用域、证据、非法属性、证据编号不符、原话不匹配、身份占位符及明文邮箱。核对目标编号、公开名称和日期。一次性内容、当前任务和求职目标由抽取提示词筛掉。 |
| MEM-07、09 抽取侧 | `TestProtectedUpdateDelegatesConflict` 验证现有条目使用最小发送说法，模型误选覆盖用户提供的版本时以推断交给记忆库裁决。`TestStaleRecomparesOnce` 验证重新读同一组，按新版本重判一次。冲突卡片和版本写入的验收由记忆库与 App 接线覆盖。 |
| MEM-11 | `TestExtractQuietAndImmediate` 验证新消息延长 10 分钟静默期和压缩提前同一任务。`TestExtractConversationRangeAndRetry` 验证同范围幂等、`memory.extract_mid` 保留租约和游标，队列恢复后同一证据只有一份，完整写入后推进游标。`TestModelFailureUsesQueuePolicy` 验证模型连接中断进入队列退避，缺单价和预算用完进入 `waiting_user`。 |
| MEM-12 | `TestExtractConversationRangeAndRetry` 检查首个模型请求只含用户原话，外部文字和助手回答均未进入。伪造的外部证据也被丢弃。`TestExcluded` 检查预先排除时零调用，调用途中排除时停止剩余调用，均推进游标。技术答疑由 `Transcript.Excluded` 在第 11 步接入。 |
| MEM-13 | `TestRetireOnlyUnsupportedCandidate` 用临时 SQLite 验证退回仅由放下分支支持的候选。仍有当前分支、其他对话当前分支或外部证据的候选保留。 |
| 模型评测 | `TestEval` 用假模型跑完 30 组，验证整组计分、错题明细、90% 门槛和用户提供的条目被直接更新时判定失败。真实模型成绩由 App 接线后验证。 |

```sh
go test ./internal/memory/extract/...
go vet ./internal/memory/extract/...
```

## 两段调用

- 抽取提示词的版本为 `memory-extract-v1`。从 mem0 的 `USER_MEMORY_EXTRACTION_PROMPT` 改写成中文。输入为带编号和日期的用户原话，以及供解析作用域的未归档方向编号和名称。输出限定固定属性，逐条要求理由、作用域和确切原话。代码重新检查准入，使用脱敏的原话作证据。 [extract-v1.txt](../../internal/memory/extract/prompts/extract-v1.txt)
- 比对提示词的版本为 `memory-update-v1`。沿用 mem0 的 `DEFAULT_UPDATE_MEMORY_PROMPT` 与 `get_update_memory_messages` 的新旧比对，按属性和作用域附上全部相交的现有记忆。每条新事实返回 `add`、`update` 或 `unchanged`。后两者提供已有事实编号。新增填 `0`，包括需要交由记忆库裁决的推断冲突。 [update-v1.txt](../../internal/memory/extract/prompts/update-v1.txt)
- 两段调用均使用 `llm.TaskMemoryUpdate`，默认快档，通过 `llmcall.Caller` 送结构化请求，带对话脱敏范围、任务编号和追踪编号。写入使用 `memory.Inferred`，证据时间取自原话，`Origin{Kind: "task", ID: task.ID}` 使冲突卡片可以关联后台任务。日志记录写入动作与编号。

## 调度和接线

用 `extract.New(extract.Deps{DB: db, Queue: queue, Caller: models, Store: memories, Transcript: transcript, Now: now, Fault: fault, Log: log})` 构造，再在启动队列前调用 `Register()` 注册 `memory.extract`。时钟、故障注入和日志可选。助手构造时需要 `memory.Extractor`，抽取侧需要助手的 `Transcript()`。App 可先用嵌入接口的转接对象 `&struct{ memory.Transcript }{}` 构造抽取器，再构造助手并把 `assistant.Transcript()` 填进对象，之后注册和启动队列。

任务参数示例和幂等键见下方。范围闭合，起点是入队时游标加一，终点是当前分支最后一条用户记录的编号。执行时按最新游标取任务范围内仍待处理的原话。

```json
{"conversation_id":7,"start":13,"end":20,"immediate":false}
```

```text
memory.extract:7:13-20
```

一轮结束后传十分钟后的执行时间。压缩前传当前时间，立即执行会跳过静默期并提前同范围中已排队的任务。空范围不入队。分支退回在抽取任务执行时检查。

## 评测接线

内置评测集包含 30 组占位数据。每组有 `id`、`attr`、`target_id`、`facts`、`existing` 和 `want`。标准答案里的每个决定是 `{id, action, fact_id}`。`id` 指新事实，`fact_id` 指既有事实，新增为 `0`。每组独立调用正式比对提示词，全部动作和编号正确才得分。返回的 `accuracy` 为 0 到 1，`misses` 含组名、标准答案、实际结果和可用的错误原因。`passed` 需要准确率至少 0.90 且 `protected_updates` 为 0。 [update-eval.json](../../internal/memory/extract/testdata/update-eval.json)

```go
cases, err := extract.EvalCases()
if err != nil {
    return err
}
report, err := extract.Eval(ctx, models, cases)
if err != nil {
    return err
}
return printEvalReport(report)
```

评测通过模型调用入口记账，采用独立的评测脱敏范围并执行后台预算与单价检查。评测只发比对请求。
