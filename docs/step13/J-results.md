# 第 13 步 J · Jev 与网申提交

## 接线

- 用 `jev.New(jev.Config{Secrets: secretsFile, DB: c.DB, Budget: c.Models, Redactor: c.Models, Log: c.Log.Log})` 创建客户端。把它和 `c.Memory` 分别接到 `applier.Deps.Jev`、`applier.Deps.Memory`。现有 `*outward.Service` 继续传入 `Deps.Outward`。在浏览器释放回调里撤掉保护并移除页映射，避免同步回调同一份网申的 `ClosePage`。
- `(*applier.Service).JevConfigured(ctx) bool` 可绑定为 `ApplierJevConfigured() bool`。连接设置将 API key 保存到 0600 密钥文件的 `jev.api_key`。绑定只返回是否存在可读的非空 key。
- 复用现有 `Panel(ctx, applicationID)`、`MarkSubmitted`、`ConfirmSubmission`、`apply.attention` 和 `apply.submission` 卡。继续使用现有 settings 变更通知刷新网申进度。任务队列自动触发 `Recover(ctx)`，恢复时通过对外账本处理回执，全程不重放点击。
- `Progress.decisions` 提供 `jev_steps`、`model_steps` 和至多 40 条 `recent`。每条的 `kind` 是 `step`、`field` 或 `page_state`，另有 `selected`、`source`（`jev` 或 `llm`）和可用时的 `probability`。固定页面准备和站点经验回放使用原有本机逻辑。
- `Progress.submit_gate` 提供 `allowed`、`reasons`、`probability`、`threshold`、`problems`。人工接手时 `status=ready`、`reason=submit_gate`，同一进度进入 `apply.attention` 卡。正在核对回执时为 `submission_inflight`。结果未知时为 `submission_pending`，对应 `apply.submission`（`source=automatic_unknown`，附闸门数据），可用原有动作确认。识别成功并冻结后为 `complete`，投递记录为 `applied`。
- 设置 `automation.apply` 接受 0、1、3，默认 1。`jev.model` 默认 `jev-1.14.0`。`applier.jev_threshold` 默认 0.67，`applier.submit_threshold` 默认 0.93，取值范围 `(0, 1]`。配置 `fx.rates.USD` 才能按月度额度使用 Jev，例如假服务用 `{"USD":7.2}`。用量以 `kind=llm, provider=typesafe` 计入现有用量和网申链路花费。
- 在 `internal/llm/routing.go` 新增标准档任务 `applier.precheck`。预检查输入包括字段核对状态、站点经验和 `Memory.Snapshot`、`Render` 的输出，先在本机去除登记库值，再经通用 Caller 脱敏。提交判断的 Jev 请求只有字段状态和检查结论。

## 自检

- Go 验收运行 `go test ./internal/jev/... ./internal/applier/... ./internal/applications/...`、`go vet ./internal/jev/... ./internal/applier/...`；Python 验收运行 `python3 -I -m py_compile scripts/fake_model/jev.py scripts/fake-model.py`。网页夹具使用现有 Bun 和 happy-dom，执行嵌入的真实页面工具脚本。
- 启动 `python3 -I scripts/fake-model.py <port> <requests.jsonl>`，让本机自检的 Jev `BaseURL` 指向 `http://127.0.0.1:<port>`，写入任意本地测试 key。Jev 与假大模型共用端口和请求文件。用 `FAKE_JEV_LOW=submit` 启动服务只降低提交概率，用 `FAKE_JEV_LOW=all` 同时降低步骤概率。无测试 key 时仍可检查大模型回退。
- 夹具从 `testsite.New().URL` 打开 `/J-form.html` 或 `/J-injection.html`。正常表单提交跳转 `/success.html`；注入夹具另外有一个未核对的必填格。可扫描请求文件确认三项金丝雀均未发出。
- 浏览器改动在 `internal/browser/page/apply.go` 和 `pagescripts/page/apply-submission.js`。可信手动提交时在本机比较控件，只把修改标志和临时编号跨文档保存，站点经验只保存字段标签和来源键。直接跨源跳转后，同源浏览器存储的标志可能无法取回。既有 pagetools 的脚本输出仍为布尔值。
- 自动提交用既有成功页证据规则中的路径和标题同时确认。只出现其中一项时转待确认。真实 ATS 页面、真 TypeSafe key、设置截图和 App 接线由主持人验证。

## 验收结果

- 本地夹具验证级别 3 高把握提交并冻结，低把握停在提交前。Jev 出错与月度额度耗尽时回退。级别 1 未触发自动提交。带注入文字且有未核对必填项时拒绝提交。点击后故障恢复为待确认且只点击一次。
- 夹具扫描 Jev 和大模型请求，三个金丝雀值均未出现。验证了 Jev 账本金额、Python 假服务共用请求文件及低把握模式。
- 浏览器页工具 Go 测试和 19 项 Bun 测试通过，覆盖简历文件读回及可信手动提交只留改动编号。未加依赖。
