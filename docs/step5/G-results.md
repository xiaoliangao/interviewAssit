# 第 5 步 G · 助手记忆接线

## App 接线

- 在构造助手前，用 `agent.Transcript(db)` 取得 `memory.Transcript`，传给抽取器的 `Deps.Transcript`。它独立于助手实例，便于先构造抽取器。读取和分支判断遵循会话当前叶节点。段落附注、仅附外部内容的提示和助手消息均从用户原话中排除。
- `agent.Deps.Memory memory.Store` 启用记忆工具、快照、上下文编辑与回答的版本编号。没有 Store 时沿用助手 v1 提示词和原有工具。
- `agent.Deps.Extractor memory.Extractor` 启用轮次结束及压缩前的调度。等待、完成和停止都记录延后调度的时间，队列在落库后调用抽取器。调度失败时保留标记，下一次队列检查重试。
- `agent.Deps.CurrentTarget func(context.Context) (int64, error)` 返回当前 `targets.id`。未传或返回 0 时，新快照及检索使用全局范围。切换方向后，检索随即使用当前方向，冻结快照随新建对话或整理更新。
- 界面绑定 `assistant.SetMemoryOptOut(ctx, conversationID, excluded)`，参数为会话数字编号和布尔值，返回含 `memory_opt_out` 的 `Conversation`。值改变时发布 `agent:status`。对话仍保留，后台抽取任务按 `TranscriptPage.Excluded` 跳过。
- 助手使用 `internal/agent/prompt/assistant-v2.md`，需要时用 `guide.read({"name":"memory"})` 读取 `internal/agent/guides/memory-v1.md`。到岗、时长、每周天数和薪资沿 `propose.change` 的 `change.target` 确认流程。

## 工具

| 名称 | 参数 | 使用方式 |
| --- | --- | --- |
| `memory.search` | `{query?, attr?, limit?}` | 只读，可并行和重跑。当前方向及全局，固定用途为 `assistant`。返回版本编号 `id`、`fact_id`、属性、发送说法、来源、状态和证据条数。 |
| `memory.read` | `{id}` | 只读，可并行和重跑。传记忆版本编号，读取同事实当前版本的 `send_form`、`source`、`status`、`evidence_count` 和 `quotes`。 |
| `memory.commit` | `{action, quote, attr?, content?, send_form?, condition?, valid_from?, valid_to?, scope?, fact_id?}` | `action` 为 `remember / update / forget`。新增需要属性和内容。更正及忘掉传事实编号。新记录默认全局，`scope` 可取 `global / direction`。时间支持 YYYY-MM-DD 或 RFC3339。只在助手轮次中调用，串行执行。 |

本机 CLI 可通过 `cv memory search [JSON]`、`cv memory read '{"id":21}'` 调用只读工具。写入核对本轮最近用户原话，在空白等价匹配后保存实际脱敏片段。更正遇到 `ErrStale` 时用同一事实的版本编号重读并重试一次。身份、联系方式等受保护的占位符不能写入记忆。

## 界面记录

下面是 `agent:item` 及 `Show` 返回的记录片段。

```json
{"kind":"assistant","details":{"request_id":"example","memories_used":[11,21]}}
{"kind":"tool","details":{"call_id":"example","memory_version_ids":[21]}}
{"kind":"memory_update","details":{"status":"updated","memory_version_ids":[22]}}
{"kind":"memory_snapshot","content":{"version_ids":[11,21]}}
```

`memories_used` 是这次快照实际渲染的版本和当轮检索或详情结果的去重并集。未引用记忆的回答用空数组，流式分句单独发布。版本编号供界面按记忆详情接口展开。删除后的上下文编辑追加到当前分支，原工具记录可供本地对话回看。

## 验收证据

| 验收项 | 自动测试与核查 |
| --- | --- |
| MEM-01、02 | `TestMemoryCommitQuote` 用假模型检验当前原话、Unicode 空白、外部内容、助手回答、旧消息、附注、身份资料及未知属性。`TestMemoryCommitUsesInterruptAndAppend` 核对插话和追加的证据编号。 |
| MEM-11、12、13 的助手侧 | `TestMemoryExtractionAndCompactionSnapshot` 核对等待后 10 分钟、调度失败再试、排除会话仍交给抽取器判断，以及压缩前立即调度。`TestMemoryTranscriptCurrentBranch` 检验分支、排除标记、游标及脱敏原话。 |
| MEM-14 | `TestMemoryTargetChange` 的假模型脚本通过做法说明走 `change.target`，Store 收到零次写入。真实模型的选工具行为由联调验收。 |
| MEM-18、21 的助手侧 | `TestMemoryCommitUpdateForgetAndRestate` 核对重读重试、忘掉后的新证据时间、更新记录和不变的冻结快照。`TestMemoryExtractionAndCompactionSnapshot` 核对压缩后追加新快照。 |
| MEM-19、20、22 | `TestMemorySnapshotAndContextEdits` 核对快照仅存编号、渲染进独立的 `AboutYou` 字段、删除后剩余字节相同，以及按调用编号替换检索和详情结果。`TestTranscriptDoesNotCopyMemoryToolResults` 检查压缩材料里省去工具里的记忆原文。Anthropic 缓存位置沿用适配层的 `TestProviderRequestsAndStreaming`。 |
| MEM-27 的助手侧 | `TestMemorySnapshotAndContextEdits` 核对最终回答的 `memories_used` 去重，未渲染和已删的版本不计入。界面展开由 App 接线验收。 |

```sh
go test ./internal/agent/... ./internal/ipc/... ./cmd/cli/...
go vet ./internal/agent/... ./internal/ipc/... ./cmd/cli/...
go test ./internal/llm -run TestProviderRequestsAndStreaming
```

上述测试和 `go vet` 已通过。Seedmux 共享工作区核查为 `accept=ok, scope=violated`，列出的范围外路径来自 M、X 和 App 并行批次。G 的改动限于 `internal/agent/`、`internal/store/queries/agent.sql`、sqlc 生成文件和本结果文档。
