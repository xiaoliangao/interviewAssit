# 第 7 步 I · 建档后端

## 验收证据

| 编号 | 覆盖 | 测试 |
| --- | --- | --- |
| SET-01 | 按 PDF 页面和坐标恢复文本，读取 DOCX 段落与表格。原文按 UTF-16 下标定位。超过一半的输出与原文不符时整份失败 | `TestExtractPDFLines`、`TestExtractDOCX`、`TestMatchOriginal`、`TestImportFileAndRejectRewrites` |
| SET-02 | 预览返回本机原文及对应区间，登记候选返回打码后的展示值。取消勾选的经历和要点不入库，参与程度可以改，复用同种类、单位和标题的经历。登记冲突保留原值，写库出错全体回滚 | `TestMatchOriginal`、`TestPasteFlow`、`TestConfirmRollsBackIfRegistryWriteFails` |
| SET-03 | 贴文和访谈先落待确认草稿。访谈工具只采纳本轮最近一条用户消息中的原话，拒绝引用历史消息或提交手机号和邮箱 | `TestPasteFlow`、`TestProfileDraftChecksCurrentTurn` |

`TestPasteFlow` 检查假模型实际收到的请求。姓名、手机号、邮箱和示例网址分别替换为占位符。模型改写的一条被丢弃，`dropped=1`。取消勾选后写入两条已确认要点和两条 `paste` 出处，手机和邮箱由本机识别后写入登记库。单独的 PDF 流程测试用注入的读取器和保存函数，检查归档参数。丢弃后原文删除，附件记录仍在。

定向测试、`go vet ./internal/intake/...`、`go test ./internal/...` 的复跑，以及 `go test ./cmd/app -run '^$'` 均通过。全量首跑中 `TestLeaseSurvivesSIGKILL` 失败一次，单测隔离和全量复跑均通过。

SET-02 的悬停高亮与截图对照，以及真实 PDF 隐藏页面读取，由 App 接线和界面验收覆盖。

## 接线

- 构造用 `intake.New(intake.Deps{DB: db, Registry: registry, Queue: queue, Caller: caller, ReadPDF: readPDF, SaveAttachment: saveAttachment, Now: now, Log: log})`。时钟与日志可省略。原文件通过 `SaveAttachment(ctx, path, kind, title)` 归档并返回附件编号。该临时文件路径在回调返回前有效，文件名与原文件一致。PDF 的附件种类是 `resume`，DOCX、TXT 和 Markdown 的附件种类是 `other`。由 App 接 R 的附件服务归档和去重。
- 构造时注册网络任务 `intake.split`，参数是 `{"import_id":12}`。复用快档的 `llm.TaskParseChat` 路由，带结构化输出和本机逐字核对，工具列表为空。切分提示词版本是 `intake-split-v1`，内嵌自 `internal/intake/prompt/split-v1.md`。
- `agent.New` 已提供仅供模型调用的 `profile.draft`。通过 `guide.read` 读取 `intake` 做法说明，来源是 `internal/agent/guides/intake-v1.md`。当前对话有待确认草稿时追加到同一份。确认或丢弃后，新的事实可开一份待确认草稿。
- 订阅 `imports` 变更刷新草稿状态和详情，订阅 `tasks` 读取切分进度。确认会通知 `experiences`、`claims`、`claim_sources` 和 `registry_fields` 中发生变更的表。全部数据库写入在同一事务里提交。

## 方法和 JSON

### 导入旧简历和贴文字

`ImportFile(ctx, path) (Import, error)`。支持 PDF、DOCX、TXT、Markdown，文件上限 20 MB，原文上限 20 万字。简历导入例子如下。

```json
{"id":12,"kind":"resume","title":"示例.pdf","status":"reading","error":"","attachment_id":5,"dropped":0,"name_unmasked":false,"created_at":1796047500000,"updated_at":1796047500000}
```

`Paste(ctx, text) (Import, error)`。贴文标题使用本机时钟。候选姓名规则未命中时，仍做其余模式族脱敏并切分，`name_unmasked: true` 用于界面提示。姓名规则基于开头独立一行的短姓名或显式姓名标签，可能漏掉自由格式姓名，也可能把没有标签的开头短标题当成姓名。

```json
{"id":13,"kind":"paste","title":"贴的文字 · 11-30 14:05","status":"reading","error":"","dropped":0,"name_unmasked":true,"created_at":1796047500000,"updated_at":1796047500000}
```

### 草稿列表和详情

`Imports(ctx) ([]Import, error)`。只列 `reading`、`draft`、`failed`，按创建时间及编号降序。一个访谈列表项如下。

```json
[{"id":14,"kind":"chat","title":"访谈 · 11-30 14:05","status":"draft","error":"","conversation_id":8,"dropped":0,"name_unmasked":false,"created_at":1796047500000,"updated_at":1796047500000}]
```

`Get(ctx, id) (ImportView, error)`。在摘要上加 `text` 和 `draft`。`span` 为 UTF-16 左闭右开区间，可直接用于 `text.slice(start, end)`。经历的 `spans` 依次覆盖标题和有值的单位、时间。访谈的 `text` 由经核对的引文拼成，每条的 `quote` 是对应的原话。登记候选的值通过 `display` 提供，身份字段按复制面板规则打码。

```json
{
  "id":13,"kind":"paste","title":"贴的文字 · 11-30 14:05","status":"draft","error":"",
  "dropped":1,"name_unmasked":true,"created_at":1796047500000,"updated_at":1796047501000,
  "text":"工具开发与测试\n• 降低延迟40%\n199 0000 0001",
  "draft":{
    "experiences":[{"ref":"x1","kind":"project","title":"工具开发与测试","spans":[{"start":0,"end":7}],
      "claims":[{"ref":"c1","label":"延迟","text":"降低延迟40%","span":{"start":10,"end":17},"involvement":"lead","has_metric":true,"skip":false}],"skip":false}],
    "registry":[{"ref":"r1","key":"profile.phone","display":"199 **** 0001","span":{"start":18,"end":31},"skip":false}]
  }
}
```

### 修改、确认和丢弃

`Update(ctx, id, edits []Edit) error`。只修改待确认草稿。省略字段时保留原值。`involvement` 仅用于要点，可以设为空字符串以清除。

```json
[{"ref":"c1","involvement":"aware"},{"ref":"r1","skip":true}]
```

`Confirm(ctx, id) (Confirmed, error)`。以下是写入一条经历、一条要点和一条出处的例子。`reused` 是复用的经历数，`registry` 是新增登记字段数，`conflicts` 是因为值不同而保留已有值的字段数。教育序号从已有最大序号之后接续。同一草稿重复确认返回首次的结果。

```json
{"experiences":1,"reused":0,"claims":1,"sources":1,"registry":0,"conflicts":0}
```

`Discard(ctx, id) error`。例如传 `13`，将待处理草稿置为 `discarded`，清掉草稿内容并删除原文文件。成功时无业务返回值。导入、贴文、访谈确认后的出处用相应的 `resume`、`paste`、`chat` 种类和 `import:<id>` 引用，其中访谈草稿携带 `conversation_id`。

### 访谈工具

已有经历用 `experience_id`。以下是新经历示例，模型收到「已加入待确认，共 1 条」。

```json
{"items":[{"kind":"project","title":"工具开发与测试","label":"延迟","text":"降低延迟40%","quote":"我负责降低延迟40%","involvement":"lead"}]}
```
