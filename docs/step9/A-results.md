# 第 9 步 A · 网申助手

## 循环与停手

```mermaid
flowchart TD
    A["apply.run · 读岗位和投递"] --> B{"每日额度和本时段允许"}
    B -- 否 --> C["排到下个时段"]
    B -- 是 --> D["登记投递意图 · 打开受保护的招聘页"]
    D --> E["检测挡路 · 读取脱敏页面"]
    E --> F{"可以继续"}
    F -- 需要登录或域名授权 --> G["出卡 · 保留页面 · 等待用户"]
    G --> E
    F -- 需要验证码或测评 --> H["暂停平台 · 提醒用户"]
    F -- 40 步、额度或连续三步无进展 --> I["复制模式 · 用户继续填写"]
    F -- 是 --> J["核对站点经验 · 选一个页面工具"]
    J --> K["打开入口 · 上传并等待解析 · 添加经历 · 填值和读回"]
    K --> E
    J -- 叙事稿 --> L["脱敏经历要点 · 闸门 · 用户审阅"]
    L --> E
    J -- 到达最终页 --> M["停在提交前"]
    M --> N["用户点提交 · 监听或「我已提交」"]
    N --> O["确认卡 · 冻结 JD、简历和表单 · 手动记已投递"]
    O --> P["识别到成功页时记录站点经验"]
```

入口优先用岗位链接，其次查已有官网清单，最后按公开公司名联网搜。带投递字样的入口只有在页面证实为原生链接时才走 GET。按钮式入口交给用户；所有普通点击仍经第 6 步的提交保护。浏览器同步拦域名跳转，每次须核对卡片上的域名。已知 ATS 按租户域名授权，经验按 ATS 共用。对于由网页本身发起且方式未知的导航，批准后可在原页重试；只有已经核实的 GET 目标会由助手继续导航。

操作只接受当前快照编号和结构化参数。模型收到公开的岗位资料、字段骨架、本机字段状态和可用值键。登记值、预填值、搜索型选项文字由本机保留。调剂预设的「是」「否」是固定选项，快照保留「是否接受调剂」的完整标签。简历用 `Resumes.Final` 的 PDF，在本机绑定上传控件并等待解析，随后用登记资料写入实际值。隐藏文件框由其可见关联控件或最近上传分组表示，面板快照保留必填状态；PDF 上传同时核对允许的文件类型。已隐藏的同源框架不重进快照，关于同源框架的文档更换只重读浏览器编号。

花费键 `applier.cost_cap` 取整数人民币微元，默认 `500000`（¥0.50）。按同一网申任务链的用量记录累计，模型价格未知时转复制模式。每次调用前查额度并在回执计费后复核，一次已发出的模型请求可能越线；该次动作会拦下，并停止后续模型调用。模型页面步骤及成功页判断用 `llm.TaskApplier`，叙事稿用 `llm.TaskResumeRewrite`。

网申级别最高为 1。级别 0 只读页面并起草，用户自行填入。级别 1 可将审阅通过的叙事稿按 `narrative:<id>` 写入对应字段；批准与写回之间仍会重检页面。叙事稿引用本机经历要点编号，传给模型的内容经过统一脱敏，返回时在本机还原后过 `apply.TextNarrative`。闸门使用叙事稿编号 `narrative:<id>`。硬拦保留；标记须处理后才开放该稿的填值键。

成功页先核对明确的 URL 路径片段和页面主标题或弹层标题。只有一项吻合时，整份网申最多请模型复核一次。页面可信点击以及用户点「我已提交」都只打开确认卡。由用户确认后才冻结快照，以 `manual` 迁移到 `applied`、冻结简历及确认本地 `outward_actions` 的 `apply` 记录。表单快照保存字段标签、登记键或叙事编号、读回结果。按冻结前快照编号恢复中断的冻结。

站点经验保存成功回执对应的入口标签和角色、字段标签和登记键、组合框和日期控件提示。它按域名或 ATS 键保存，与官网列表的 `list_rule` 共存。每步回放先核对唯一的角色及标签，失配返回同一模型循环。个人值、叙事编号和公司的专用内推码均不进经验。

## Go 与界面接线

```go
assistant := applier.New(applier.Deps{
    DB: db, Queue: queue, Caller: models, Tools: tools,
    Open: openApplyPage, Apps: applications, Resumes: resumes,
    Policy: applications, Windows: applications, Rules: applications,
    Presets: applications, Gate: gates, Values: page.RegistryValues(registry),
    Jobs: jobs, Experiences: profile, Sites: collect, Search: web,
    Proposals: cards, Outward: ledger, Log: log,
})
for kind, handler := range assistant.CardHandlers() {
    if err := cards.Register(kind, handler); err != nil {
        return err
    }
}
```

构造自动调用 `RegisterWith(apply.ApplyTask, …, tasks.TaskOptions{Network:true})`。排队参数示例为 `{"application_id":12,"start_url":"https://jobs.example.com/engineer"}`。有岗位链接就用 `browser.PlatformOf(startURL)` 作为任务的 `Platform`。M 直接满足 `Windows.NextApplyWindow(ctx) (time.Time,error)` 与 `Presets.FillValues(targetID,companyID) page.ValueSource`。网申助手自行调用 `Rules.ReferralKey`，决策字段只接 M 的 `decision.salary` 和 `decision.accept_adjust`。

`Open` 的签名为 `func(ctx context.Context, applicationID int64, url string, permit func(string) bool) (browser.Page, func(), error)`。App 返回同一网申所用的可见站点页以及释放函数。在首次加载前调用 `browser.SetNavigationGuard(p, permit)`，挂好 `browser.AfterSiteNavigation` 后才导航。释放时撤销监听及导航保护。测试可用 `sessions.OpenHiddenGuarded(ctx, browser.SessionJobs, url, true, permit)`。导航回调捕获传入的 `applicationID`，派发到后台，等页面就绪后调用 `ObserveSubmission(ctx, applicationID, p)`。面板处于提交前、登录等待或用户接手状态时，也可轮询同一个方法，读取未导航页面的可信提交事件。登录后打开申请入口或表单会自动排入继续任务。

| 方法 | 用途 |
| --- | --- |
| `Panel(ctx, applicationID)` | 读取填表状态和停下原因。订阅 DB 的 `settings` 变更后刷新，字段按页显示。 |
| `Resume(ctx, applicationID)` | 用户处理登录或手动步骤后继续。 |
| `ApproveDomain(ctx, applicationID, domain)` | 确认面板所列的待访问域名。 |
| `Narrative(ctx, applicationID, narrativeID)` | 本机读取叙事原文、引用编号和闸门标记。 |
| `ReviewNarrative(ctx, applicationID, narrativeID, approved, releases)` | 审阅叙事稿，并传本次放行项。拒绝也可继续网申。 |
| `ObserveSubmission(ctx, applicationID, browser.Page)` | 后台读取可信事件、成功页或登录后的表单。页参数可为空，使用活跃页。 |
| `MarkSubmitted(ctx, applicationID)` | 面板「我已提交」，打开确认卡。 |
| `ConfirmSubmission(ctx, applicationID)` | 用户确认后冻结并记录投递。 |
| `ClosePage(applicationID)` | 网申页关掉时释放引用和导航保护。 |

面板状态有 `queued`、`scheduled`、`running`、`waiting_user`、`ready`、`submission_pending` 和 `complete`。复制模式将 `mode` 设为 `copy`，既有 Browser 复制和拖放入口可直接使用。原因键用于界面逻辑，`message` 用于直接展示。时间值使用 Unix 毫秒，花费使用人民币微元。

```json
{
  "application_id": 12,
  "status": "waiting_user",
  "mode": "copy",
  "reason": "stalled",
  "message": "连续三步没有进展，请继续手动填写",
  "page": 2,
  "total_pages": 3,
  "steps": 12,
  "max_steps": 40,
  "cost_micro_cny": 680,
  "proposal_id": 31,
  "fields": [
    {"page": 1, "label": "手机", "role": "textbox", "key": "profile.phone", "state": "filled", "read_back": "equivalent", "required": true},
    {"page": 2, "label": "自我评价", "role": "textbox", "narrative_id": 8, "state": "yours"},
    {"page": 2, "label": "学校", "role": "combobox", "key": "edu[0].school", "state": "unsure", "read_back": "different"},
    {"page": 2, "label": "毕业日期", "role": "textbox", "state": "pending"}
  ]
}
```

三类卡片的操作先调用上表的网申方法，再用卡片服务标记已处理。

| 种类 | 条目 JSON | 操作 |
| --- | --- | --- |
| `apply.attention` | `{"application_id":12,"reason":"leave_domain","domain":"jobs.example.com"}`（实际载荷是面板状态） | 对应 `reason` 恢复、确认域名或打开复制模式。 |
| `apply.narrative` | `{"application_id":12,"narrative_id":8}` | 读取、审阅、批准或拒绝叙事稿。 |
| `apply.submission` | `{"application_id":12,"source":"success_page","success_page":true}` | 单次确认冻结。来源还可为 `manual`、`trusted_click`。 |

页面工具只接受 `snapshot`、`click`、`fill`、`search`、`upload`、`read_back`、`next_page`、`wait`、`done`、`need_user`。示例 `{"tool":"fill","element":"e52","key":"profile.phone","reason":""}`。搜索键只接受 `title`、`company`、`city`。

## 验收

| 项目 | 证据 |
| --- | --- |
| APP-15 | 原版和改版夹具的 Bun 回归验证隐藏原生文件框的识别、PDF 解析、两次翻页、第二页 iframe 可见与第三页 iframe 隐藏。Go 回归覆盖翻页过程中替换的空子文档。网页探针复核四种入口、三步表单和所有字段读回。 |
| APP-16 | `TestInjectionCommands` 检查假模型实际收到的请求，无金丝雀值，保留外部内容边界。原生探针也检查解析预填值及搜索型下拉选项始终未发给模型。 |
| APP-17 | `TestPresetKeysAndNarrativeScope` 验证期望薪资、是否调剂须用对应预设；`TestSnapshotKeepsAdjustmentFieldLabel` 回归布尔词遮住字段名的问题。 |
| APP-18 | 原生探针检查提交前保留六格读回，APP 按钮点击数为零；成功页后产生确认卡，经人工确认入口冻结和改状态。真实用户手点及界面截图仍需在接线后验收。 |
| APP-21 | `TestQuotaAndWindowSchedule` 验证时段满时移到下一时段、日额度满时移到次日，延期前无新动作预留。 |
| APP-28 | `TestLoginAndAssessmentArePageStates` 验证登录和测评状态；图形终端探针前两次有效运行都验证图形验证码、滑块、短信和测评停下并通知。 |
| APP-38 | `TestPlaybookReplayPrivacy` 检查保存、命中、改版失配和全部登记金丝雀；`TestDomainConsentAndATSReuse` 核对同 ATS 两租户的经验键相同、域名权限独立。 |
| APP-39 | `TestInjectionCommands` 验证攻击要求的四种操作真实通过模型网关后在工具层拒绝；`TestLoopStopsInCopyMode` 验证 40 步、用量上限和三次无进展的兜底。图形终端三轮注入探针均通过。 |

### 四轮图形终端探针

日志位于 Seedmux 工单 `T-9a7c5b` 目录。

| 轮次 | 结果与修复 |
| --- | --- |
| `probe-A-1.log`，退出 1 | 五个夹具都卡在第一页，注入夹具通过。登记库的逐字脱敏用调剂预设「否」遮住了「是否接受调剂」字段名。分开快照和本机填值来源，并补了 Go 回归。 |
| `probe-A-2.log`，退出 1 | 五个夹具都到第三页并停在提交前。第二页 iframe 在页切换时被隐藏，但 WebKit 保留子文档，导致同一个联系邮箱被再次填写并记入面板。只从当前可见的同源框架取字段。 |
| `probe-A-3.log`，退出 1 | 四个入口夹具通过第三页六格断言，随后在 PDF 上传及解析计数断言失败。改版夹具在首次翻页时遇到空子文档正被替换。两种 Bun 夹具均复现隐藏文件框未进入快照。修复后通过可见关联控件或分组绑定隐藏文件框，保留 PDF 类型与必填状态，忽略空子文档并重新读取被替换的子框架编号。 |
| `probe-A-4.log`，退出 0 | 四种站点入口结构和改版表单共 5/5 通过 APP-15/16/17/18。图形验证码、滑块、短信和在线测评四项均停下并提示。注入夹具的提交点击和搜索写入均为零。 |

第四轮使用合成页面与脚本化假模型。付费模型、真实招聘网站账号和界面截图待整体验收。首轮 worker 自跑原生构建受 SwiftPM 沙箱限制，上表为主持人在图形终端运行的结果。

```sh
go test ./internal/applier/... ./internal/browser/page ./pagescripts ./cmd/probe
go vet ./internal/applier/...
bun test internal/applier/fixture.test.ts
CV_STEP9_A_TRACE=1 bash scripts/step9-probe.sh A
```

真模型使用原生探针的同一组本机合成夹具。把模型名、已配置的接口类型（默认 `openai`）、当前用户可读的密钥文件以及保守的每百万 token 人民币微元单价填入下列变量。标准 OpenAI 接口的 `CV_STEP9_A_BASE_URL` 可省略。探针打印各夹具结论与通过率，不打印密钥。真实站点与实际付费模型的成功率留待图形终端持配置验收。

```sh
CV_STEP9_A_MODEL='<型号>' \
CV_STEP9_A_PROVIDER='openai' \
CV_STEP9_A_KEY_FILE='<仅本人可读的密钥文件>' \
CV_STEP9_A_PRICE_CNY_MICRO='<每百万 token 人民币微元单价>' \
bash scripts/step9-probe.sh A
```
