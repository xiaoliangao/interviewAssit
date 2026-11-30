# 第 6 步 P · 通用页面工具

## 验收记录

从仓库根目录运行 `go test ./internal/browser/... ./pagescripts/...`、`go vet ./internal/browser/... ./pagescripts/...`、`bun test pagescripts`、`bun x --no-install tsc --noEmit`。WKWebView 探针在 macOS 图形终端运行 `bash scripts/step6-probe.sh pagetools`，每项打印验收编号、结论和依据。

| 编号 | 验收与证据 |
| --- | --- |
| BRW-03 | 普通表单验证快照中的「已填」「必填」「禁用」、页面主环境看不到元素编号、登记键填值与读回、岗位搜索字段限制。特殊控件验证异步下拉框唯一匹配、日期格式等价、普通下拉框和隐藏上传框收到 PDF 类型、头部和完整长度。跨源页验证父页拿不到子文档、两份编号互异、隔离子框架能填值读回。注入页的引用边界完整，点击数为 0。 |
| BRW-04 | `TestScriptsHaveSchemasAndStayInDOM` 遍历固定脚本和公共脚本片段，逐个检查 schema 与禁用 API。`TestInvalidScriptResult` 注入不合格返回值，断言能识别 `ErrScriptResult`，且错误文本没有原始值。 |
| BRW-05 | `TestSubmissionRules` 覆盖中英文、全半角、空白、隐藏字符、标签冲突、图标、`input[type=submit]` 和 `a[role=button]`。WKWebView 按钮页共核对 17 种提交按钮，危险点击为 0，「下一步」「保存」各点击 1 次。三步页呈现 1/3、2/3、3/3，末步拦截提交。Bun 测试在复核前改动按钮标题，确认点击为 0。 |
| BRW-16 | 改坏的岗位页仍符合链接角色条件。列表条件缺失时返回 `*browser.StructureError`，大纲包含链接数量，测试页的文字、属性、链接和自定义元素名均未出现。 |
| OUT-03 | 缺失编号和重复使用已点击的编号均返回 `ErrNotClicked`，无任务编号的意图返回 `outward.ErrNotRunnable`，已登记动作的页面点击数最终为 1。 |
| OUT-10 | 导航到四种挡路页、显式检测和点击后弹出短信弹层均走页侧检测。Bun 测试区分登录页、验证弹层、隐藏弹层，以及带「当前登录人」和「获取验证码」的普通表单。 |
| 夹具保存 | 普通表单的真实探针核对登记资料和通过模式识别的邮箱、表单值、脚本移除，以及保留样式与同源 `srcdoc`。报告按替换类别累计。 |

`go test`、`go vet`、Bun 与 TypeScript 已通过。首轮图形终端探针发现普通表单的短信误报，收紧整页验证的主标题规则并加入回归用例后，图形终端第二轮十项通过，退出码为 0。证据在工单目录的 `P-wkwebview-2.log`。最终提交判定另有 Go 用例，覆盖最后一步仍显示「下一步」时拦住唯一主按钮。

Worker 自动验收可构建和签名探针，启动时在 MyGo 初始化 `NSApplication` 阶段收到 `SIGABRT`。自动范围核查按整个工作区计入 H、O 和主持人并行改动，主持人按批次核对。

## 接线

```go
tools := page.New(page.Deps{
    Gate:   queue,
    Values: page.RegistryValues(db.Registry(sealer)),
    Files:  page.AttachmentFiles(db, dataDir),
    Now:    time.Now, // 可选
    Log:    logger,  // 可选的 *slog.Logger
})
```

依赖接口是 `ValueSource.Values(context.Context) (map[string]string, error)` 和 `FileSource.File(context.Context, int64) (name string, pdf []byte, err error)`。附件以 `attachments.id` 读取，绝对路径在传入的数据目录内才有效，相对路径以该目录解析，符号链接也受目录限制。各动作以 `browser.Page` 为参数。除快照外，公开入口先调用一次 `Gate.Wait(ctx, p.Platform())`。接到 `*browser.BlockedError` 或 `*browser.StructureError` 后由 O 的队列处理暂停和卡片。

```go
Navigate(ctx context.Context, p browser.Page, url string) error
Snapshot(ctx context.Context, p browser.Page) (Snapshot, error)
Click(ctx context.Context, p browser.Page, ref ElemRef) error
Fill(ctx context.Context, p browser.Page, ref ElemRef, v ValueRef) error
Search(ctx context.Context, p browser.Page, ref ElemRef, q JobField) error
Upload(ctx context.Context, p browser.Page, ref ElemRef, f FileRef) error
ReadBack(ctx context.Context, p browser.Page, ref ElemRef, v ValueRef) (Match, error)
Submit(ctx context.Context, p browser.Page, ref ElemRef, a outward.Action) error
Detect(ctx context.Context, p browser.Page) error
CheckStructure(ctx context.Context, p browser.Page, s Structure) error
CaptureFixture(ctx context.Context, p browser.Page) ([]byte, FixtureReport, error)
```

- `ElemRef` 是快照返回的字符串，例如 `e12`。刷新后使用新编号。每个文档保留最新编号映射，顶层和子框架使用不同编号段。
- `ValueRef{Key: "profile.phone"}` 和 `ValueRef{Key: "edu[0].school"}` 只接受本机已登记的键。键不存在返回 `ErrValueMissing`。
- 调用方从当前岗位读取名称、公司或城市，构造 `JobField{Kind: page.JobTitle, Value: job.Title}`。支持的类型为 `title`、`company`、`city`。工具核对类型及目标搜索控件，字段来源由调用方绑定到当前岗位。
- `FileRef{ID: 123}` 引用本机 PDF 附件。
- `ReadBack` 只返回 `exact`（一致）、`equivalent`（格式不同但等价）、`different`（不一致）或 `empty`（空）。普通下拉框可以按标签或控件值唯一匹配，异步下拉框在页面内局部输入、等选项、选唯一精确匹配。
- `Submit` 接入 `outward.Ledger.Run` 的 `Act` 回调，要求 `State == outward.Intended` 且 `TaskID != 0`。仅当存在明确的未点击结果时返回 `ErrNotClicked`。页面引擎或返回值校验失败由记账层按结果不明处理。

### 快照格式

JSON 的 `roots` 依次为 `document` 和各个 `frame`。每个文档的节点通过 `children` 表达层级，虚拟文档节点不含网址和来源，节点显示名最多 160 字符。非控件省略 `filled`，字段的 `filled: false` 表示未填。下拉框的 `options` 表示选项数，包含 0 的情况。示例中的编号仅供说明。

```json
{"roots":[{"role":"document","step":{"current":2,"total":3},"children":[{"ref":"e12","role":"textbox","name":"电话","required":true,"filled":true},{"ref":"e13","role":"combobox","name":"学历","filled":false,"options":3}]},{"role":"frame","children":[{"ref":"e260","role":"heading","name":"补充资料"}]}]}
```

`Snapshot.Text()` 缩进显示层级，名称用 JSON 引号转义外部文案。模型侧把整段快照作为外部数据。

```text
<external-page-data>
- document [步骤 2/3]
  - textbox "电话" [ref=e12] [必填] [已填]
  - combobox "学历" [ref=e13] [未填] [选项 3]
- frame
  - heading "补充资料" [ref=e260]
</external-page-data>
```

### 提交判定

| 特征 | 处理 |
| --- | --- |
| 按钮文字、可访问名称、`aria-label`、`title`、按钮型 `input` 的 `value` 中有提交词 | 拦截。「提交」「投递」「申请」「发送」「确认」「完成」「打招呼」「发简历」等，以及 `Submit`、`Apply`、`Send`、`Confirm`、`Finish` 等。归一化全半角、空白、标点和零宽字符，识别英文词边界和常见连写。 |
| `type=submit` 或表单中缺少「下一步」的末尾按钮 | 只允许所有有效文字特征均符合安全词表。安全词包括「下一步」「上一步」「保存」「保存草稿」「添加」「上传」「搜索」「登录」，以及对应的 `Next`、`Save`、`Add`、`Search` 等。 |
| 表单最后的图标按钮、明确最后一步的唯一主按钮、过长标签、危险链接、图片提交和重置控件 | 普通点击拦截。 |
| 脚本回读发现目标、可操作性、按钮特征、表单、步骤分组或目的地有变化 | 跳过点击并返回 `ErrNotClicked`。 |

### 挡路检测

| `Kind` | 信号 |
| --- | --- |
| `slider` | 「拖动滑块」「滑块验证」等可见短语，或极验、腾讯、阿里云等滑块 DOM 及框架来源。 |
| `captcha` | 可见图形验证码文字、验证码图片或画布、reCAPTCHA、hCaptcha 等组件，以及安全验证页的验证码控件。 |
| `sms` | 可见弹层里的明确短信验证信号，或登录／验证弹层与整页验证中出现「获取验证码」等控件。整页判断使用主标题，普通申请页的同名按钮不触发。 |
| `quota` | 可见的「还剩 N 次」「今日沟通人数已达上限」和同类中英文提示。 |

`Navigate` 加载完成后检查。点击、填值、搜索和上传会在操作前后检查。返回的 `Detail` 是匹配到的短语或组件的固定描述。脚本只识别障碍，后续由用户在页面处理。

### 结构条件和夹具

```go
err := tools.CheckStructure(ctx, p, page.Structure{
    {Name: "岗位列表", Selector: ".job-list li", Min: 2},
    {Name: "申请入口", Role: "button", Min: 1},
})
htmlBytes, report, err := tools.CaptureFixture(ctx, p)
```

每条件使用一个 CSS 选择器或 ARIA 角色，数量合计顶层和已登记的子框架。大纲只包含标签和角色白名单、缩进和个数，最多 2048 字节。调用方保存 `htmlBytes` 和 `FixtureReport`，报告含 `form_values` 及各类 `replacements` 次数，例如 `REGISTRY`、`EMAIL`。捕获保留结构和内联样式、内联同源框架，去掉表单数据、脚本、事件属性和外部资源地址，跨源框架保留空的框架节点。

`testsite.New()` 启动两个本机端口，`Site.URL` 指向页面索引，`Site.FrameURL` 是跨源框架的来源。用完调用 `Close()`。索引列出普通表单、特殊控件、三步表单、框架、按钮、注入、挡路、改坏的列表和成功页。
