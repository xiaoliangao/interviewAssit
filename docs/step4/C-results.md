# 第 4 步 C · 对话压缩和 token 估算

| 验收项 | 自动检查与证据 |
| --- | --- |
| AGT-18 | `TestChooseCut` 覆盖优先从用户消息保留原文、单轮超预算时从助手回答切开、超预算的尾部工具批次整批保留。`TestCompactSplitsLongTurnAndKeepsWholeToolBatch` 用两次假模型响应核对切开前半轮的独立摘要，以及它和旧摘要、较早原文的合并。两个工具结果之间插入了 App 通知。 |
| AGT-19 | `TestCompactTranscriptAndRepeat` 连续压缩两次，第二次请求含第一次摘要和新移入的记录。岗位、投递、卡片编号按类别去重、排序和累积。工具参数里的目标引用、工具结果和卡片事件都提供编号。`TestRecordIDsFromTruncatedList` 检查工具结果在入库时已截断的列表仍能贡献完整行的编号。 |
| AGT-20 | `TestCompactTranscriptAndRepeat` 检查总结请求的任务、对话范围、账单归属和输出 schema，以及纯文本标签、默认 2000 字截断、外部解析字段和脱敏输出。`TestTruncateToolResult` 覆盖 Unicode 字符和占位符边界。`TestCompactRejectsInvalidMaskedSummary` 拒绝缺字段、字段类型错误、模型附加编号和尾随 JSON 值。 |
| AGT-21 | `TestEstimate` 表驱动检查中日韩字符和其他 Unicode 字符的计数、余数进位、已有实际用量、计量边界已移出历史，以及整数上限。 |

```sh
go test ./internal/agent/compact/... && go vet ./internal/agent/compact/...
```

测试使用合成数据和假 `Caller`。如执行环境禁止写默认 Go 缓存目录，可用 `GOCACHE` 指定可写的临时目录。

## 助手循环与 App 接线

- `compact.New(caller, compact.Options{})` 返回 `compact.Compactor`。`Options.KeepTokens` 默认 `20000`，`Options.ToolResultLimit` 默认 `2000` 个 Unicode 字符，`Options.PromptVersion` 默认 `v1`。自定义版本对应 `internal/agent/compact/prompts/<版本>.txt`，随 App 嵌入，调用时同一版本写入 `PromptVersion`。
- `Compact` 接收当前分支从旧到新的脱敏记录。传入助手循环已经应用上下文编辑的记录，以及上次摘要 `previous`。标准消息使用 `llm.Message` 的 JSON。`external.Content` 保存解析字段，外部原文留在数据库的 `details` 列。关注重点可作为 `focus` 传入。
- 有可压缩的前缀时，按 `FirstKeptID` 保留该条及之后的原文。工具批次跨过候选切点时会寻找安全边界，必要时让保留原文超过目标。无可压缩内容时返回零值 `Summary`，跳过写入压缩记录。`TokensBefore` 是压缩前原文 JSON 加旧摘要正文的估算。`Estimate` 有服务商用量时，按分支中大于 `Reported.UpToItemID` 的编号估新增记录。
- 模型经 `llm.TaskAgentCompact` 走快档。模型输出 JSON 要有八个字符串字段 `goal`、`requirements`、`completed`、`in_progress`、`blocked`、`decisions`、`next_steps`、`continuation`，缺少对应信息时可填空字符串。结构校验后转成设计中的 Markdown 小节。
- 保存为 `kind=compaction` 的 JSON 如下。`summary` 包含脱敏 Markdown 和程序追加的 `<records>`。`records` 的值是唯一、升序的本地编号，`resume_versions` 用于简历草稿。压缩从工具调用参数、可用的脱敏结果正文和 App 事件中收集编号。需要保留助手循环在入库截断处已省略的编号时，工具的短结果须带上这些编号。

```json
{
  "summary": "## 目标\n整理岗位和投递\n\n## 你提的要求\n\n## 进展\n\n### 已完成\n\n### 进行中\n\n### 卡住\n\n## 已定的事\n\n## 下一步\n\n## 接着做需要的信息\n\n<records>\n涉及的投递：#57\n读过的岗位：#812、#815\n涉及的卡片：#233\n</records>",
  "first_kept_id": 124,
  "tokens_before": 41200,
  "records": {"jobs": [812, 815], "applications": [57], "proposals": [233]}
}
```
