# 第 9 步 M · 投递与助手

## 接线

- 构造 `applications.New(applications.Deps{DB, Queue, Proposals, Caller, Jobs, Profile, Postings, Fetch, Intake, ReadPDF, Resumes, Now, Log})`。`ReadPDF` 传已有的 PDF 回读函数，为 App 生成的简历提供脱敏副本。拖入 PDF 由 `Intake.ImportFile` 抽取文字并调用附件库归档，`Intake.Get` 读取本机原文。M 复用通用脱敏，在本机对每一行做归一后的文本匹配。只有唯一匹配会自动标已对齐。
- 构造器注册 `applications.tailor`、`applications.company_rules` 和 `applications.reminders`。启动时调用 `EnsureSchedules(ctx)`，每天本地时间 09:00 检查停滞投递和即将到期的内推码。提醒使用注入时钟。
- 遍历 `CardHandlers()` 把卡片注册给同一 `proposals.Service`。接收 `store.Change` 时可按 `applications`、`app_events`、`snapshots`、`companies`、`settings`、`tasks` 和 `proposals` 刷新相关视图。
- `agent.Deps.Applications` 传 M 服务。`agent.Deps.EnqueueGreetingDraft` 适配 B 的 `RequestGreetDraft(ctx, params, key)`，构造单条 `outreach.GreetItem`，传 `application_id`、`job_id`、`target_id`，返回任务 ID。助手调用只生成招呼语草稿。
- A 可用 `BeforeApplyFor(ctx, jobID, targetID)` 按该投递的方向查限投提醒。`BeforeApply(ctx, jobID)` 用当前方向。`NextApplyWindow(ctx)` 返回零时间表示当前可开任务。非零值表示可以再次检查额度的最早时间。A 在实际记账动作前调用，额度查询本身只读。

## 投递绑定

`List(ctx, ListFilter{TargetID, Status, Limit, Offset})` 返回按更新时间倒序排列的投递摘要。非零的 `target_id` 和非空的 `status` 用于筛选，默认每页 50 条。以下时间均为 Unix 毫秒。

```json
[
  {
    "id": 8, "job_id": 31, "target_id": 2, "resume_version_id": 17,
    "channel": "official", "status": "applied", "applied_at": 1796061900000,
    "created_at": 1796061900000, "updated_at": 1796062000000,
    "title": "后端开发", "company": "示例公司", "platform": "manual",
    "url": "https://example.invalid/role"
  }
]
```

`Detail(ctx, applicationID)` 返回同一组摘要字段，加 `events`、四种 `versions` 和可选 `pdf_import_id`。页面手动更正用 `UpdateStatus(ctx, id, status, quote, appliedAt)`，`appliedAt=0` 表示沿用已有日期或取当前时间。邮件、聊天和助手走状态图，只有 BOSS 渠道能进入 `greeted`。

```json
{
  "id": 8, "job_id": 31, "target_id": 2, "resume_version_id": 17,
  "channel": "official", "status": "interviewing", "applied_at": 1796061900000,
  "created_at": 1796061900000, "updated_at": 1796062000000,
  "title": "后端开发", "company": "示例公司", "platform": "manual",
  "events": [{
    "id": 24, "from_status": "assessment", "to_status": "interviewing",
    "basis": "assistant", "message_id": null, "quote": "笔试过了，明天下午一面",
    "confirmed_at": 1796062000000
  }],
  "versions": [
    {"kind": "jd", "selected_id": 40, "items": []},
    {"kind": "resume", "selected_id": 43, "items": []},
    {"kind": "form", "selected_id": null, "items": []},
    {"kind": "greeting", "selected_id": null, "items": []}
  ]
}
```

上例省略了两个快照列表中的具体条目。`Versions(ctx, applicationID, kind)` 返回最新版在前的同形数据。`SelectSnapshot(ctx, applicationID, kind, snapshotID)` 设置备面选用的版本，传 `0` 恢复跟随最新版，各类型可以单独选。选择存在 `apply.snapshot.<kind>.<application_id>`。本机预览可通过 `SnapshotBytes(ctx, applicationID, snapshotID, part)` 读 `body`、`typst_source` 或 `redacted_text`。备面端提供给模型时取 `redacted_text`。招呼语 `body` 是 `{"text":"您好","image_png":"…"}`，有图片时使用 Base64 编码。

```json
{
  "kind": "resume",
  "selected_id": 43,
  "items": [
    {
      "id": 43, "application_id": 8, "kind": "resume", "origin": "generated",
      "version": 2, "sha256": "572a123e67863fa5d85304a8a04e69f64eb6c653af9a90d49416a8c17c5fac0e",
      "has_redacted_text": true, "has_typst_source": true,
      "template_version": "twocol@1", "engine_version": "typst-0.15.1", "created_at": 1796062200000
    }
  ]
}
```

## 添加与简历选择

`Add(ctx, AddInput)` 接受链接或 JD。页面能提供的公司、岗位名和城市可以一起传。补录草稿传 `draft`，标已投传 `applied` 和可选的 `applied_at`。省略方向时用当前方向。链接先走公开网页读取，需要浏览器会话时走 `Postings`，两条路径都拿不到唯一完整岗位就请用户贴 JD。用 `request_key` 保留同一个用户操作的重试编号。手动另建的同名岗位分配新岗位身份。

```json
{"url":"https://example.invalid/role","target_id":2,"status":"draft","channel":"official","resume":{"mode":"tailor"}}
```

```json
{"jd":"维护 API","company":"示例公司","title":"后端开发","target_id":2,"status":"applied","applied_at":1796061900000,"duplicate":"update","job_id":31,"resume":{"mode":"existing","version_id":17}}
```

```json
{"jd":"维护 API","company":"示例公司","title":"后端开发","target_id":2,"status":"applied","duplicate":"new","resume":{"mode":"pdf","pdf_import_id":12,"confirmed":true}}
```

| `kind` | 页面处理 |
| --- | --- |
| `need_jd` | 显示「请贴 JD」，保留链接。 |
| `need_details` | 保留已贴的 JD，请用户补公司或岗位名称。 |
| `duplicates` | 展示候选，点「更新已有」时重试并传 `duplicate:"update"` 与所选 `job_id`。点「新建」时重试传 `duplicate:"new"`。 |
| `review_pdf` | 展示 `pdf.lines` 并让用户核对 `needs_review` 的行。用 `pdf_import_id` 和 `confirmed:true` 重试。 |
| `added` | 返回 `application`，可直接跳详情。 |
| `tailor_queued` | 返回 `application` 和 `task_id`。`TailorResult(ctx, taskID)` 返回定制版本编号。用回读通过的定稿冻结 JD 和简历，再登记已投。需要审稿时任务等待用户，可从详情打开版本，完成审稿后继续原任务。 |

PDF 初次用 `resume:{"mode":"pdf","pdf_path":"本机文件路径"}`，也可先用 `ReviewPDF(ctx, path)` 预览与归档。拖入 PDF 的原文件存在附件库和已投快照，进度卡片只保存面试安排和备面意向。手动确认无法对齐的行后可以保存原 PDF 作为史料。

```json
{"kind":"need_jd"}
{"kind":"need_details"}
{"kind":"duplicates","candidates":[{"job_id":31,"application_id":8,"title":"后端开发","company":"示例公司","city":"北京","platform":"official","url":"https://example.invalid/role"}]}
{"kind":"review_pdf","pdf":{"import_id":12,"attachment_id":9,"needs_review":true,"lines":[{"number":4,"text":"开发 API","claim_codes":["E05"],"needs_review":false},{"number":5,"text":"一条待确认的经历","claim_codes":[],"needs_review":true}]}}
{"kind":"added","application":{"id":8,"job_id":31,"target_id":2,"resume_version_id":17,"channel":"manual","status":"applied","applied_at":1796061900000,"created_at":1796061900000,"updated_at":1796061900000}}
{"kind":"tailor_queued","application":{"id":8,"job_id":31,"target_id":2,"resume_version_id":null,"channel":"manual","status":"draft","applied_at":null,"created_at":1796061900000,"updated_at":1796061900000},"task_id":67}
```

## 卡片和助手

- `application.progress` 条目例 `{"application_id":8,"from_status":"assessment","status":"interviewing","quote":"笔试过了，明天下午一面","interview":{"at":1796148000000,"round":"一面","place":"视频"},"brief":true}`。会随卡片保存面试安排和简报选择，确认后按 `assistant` 追加原话。超出状态图的卡片设 `requires_manual:true`，跳转投递详情更正。
- `application.apply_start` 条目例 `{"application_id":8,"start_url":"https://example.invalid/role"}`。批准后在同一事务排 `apply.run`。
- `application.stale` 条目例 `{"application_id":8}`。14 天从最近一次进度事件起算。旧数据没有事件时取投递日期。卡片已处理或已过期也算提醒过。
- `application.company_rules` 条目带 `company_id`、`source_url`、`rules` 和后端核对用的 `token`，支持同意或拒绝原文提取项。
- `application.referral_expiring` 条目例 `{"company_id":5,"expires_at":1796148000000}`。有效期进入 7 天内即提醒，同一家同一个到期时间只提醒一次。
- 工具名为 `applications.add`、`applications.progress`、`resume.tailor`、`apply.start` 和 `outreach.greet`。可选定制简历传 `tailor:true`，进度卡片直接取本轮对话原话和用户粘贴的原文。模型回填只含结构化状态和编号，如 `{"proposal_id":25,"status":"pending"}` 或 `{"task_id":67}`。

## 自动化、额度和预设

`AutomationSettings(ctx)` 把三个级别和四个只读项返回设置页。`SetAutomation(ctx, apply.Automation)` 一次保存三个级别，存入 `automation.apply`、`automation.greet` 和 `automation.send_resume`。网申拒绝 2 或 3，发简历仍由用户触发。

```json
{"apply":1,"greet":1,"send_resume":1,"never_automatic":["image_captcha_or_slider","sms_code","online_assessment","sms_verified_registration"]}
```

`Quota(ctx, kind)` 和 `SetQuota(ctx, kind, limit)` 支持 `apply`、`greet`，存入 `quota.apply` 和 `quota.greet`。默认 10 和 40，可设 0。按本地日历日统计 `outward_actions`，已预约、已点击、已确认和结果不明均占用额度。以当地午夜为起点，每两小时最多开始两份网申，`ApplyWindow(ctx)` 返回 `{"quota":{"kind":"apply","limit":10,"used":2,"remaining":8},"available":false,"next_at":1796068800000}`。可用时 `next_at` 为 `null`。

`Presets(ctx, targetID, companyID)` 和 `FillValues(targetID, companyID) page.ValueSource` 给 A 本机取值。只列方向已明确写过的预设键及未过期的内推码键。薪资区间单位沿用方向的 k/月，调剂布尔值转成「是」或「否」。

```json
{"decision.salary":"20–30 k/月","decision.accept_adjust":"否","referral:5":"REFERRAL-EXAMPLE"}
```

## 校招规则和内推码

`QueueCompanyRules(ctx, RuleInput{CompanyID, SourceURL, Text})` 返回任务 ID。公告链接必填，直接提供 `text` 可跳过读取网页。模型用快档的岗位解析路由和 `OutputSchema` 提取有限的规则类型，每条证据必须是公告原文的连续片段。用户同意后写入 `companies.rules`，界面用 `CompanyRules(ctx, companyID)` 读。

```json
{"source_url":"https://example.invalid/campus","confirmed_at":1796061900000,"rules":[{"kind":"lock_others","evidence":"投递一个岗位后其他岗位不可申请"},{"kind":"max_choices","max":1,"evidence":"每位同学限选一个志愿"}]}
```

`SetReferral(ctx, companyID, *Referral)` 写 `companies.referral`，传 `nil` 清除。`GetReferral(ctx, companyID)` 用于本机设置页。`ReferralKey(ctx, companyID)` 返回键，如 `referral:5`，无有效码时是空字符串。

```json
{"code":"REFERRAL-EXAMPLE","source":"示例校招公告","expires_at":1796148000000}
```

## 验收分工

| 验收项 | 已覆盖的证据 |
| --- | --- |
| 状态迁移、助手进度、网申任务确认 | `TestTransitionMatrix` 遍历允许和拒绝的状态对。 `TestProgressAndApplyConfirmation` 用临时 SQLite 验证确认前后任务、状态和原话。 |
| APP-08、12 | `TestSnapshotVersions` 检查内容哈希、只读文件、生成简历排版信息、招呼语图及默认和指定版本。 |
| APP-09、10、13 | `TestManualPostingFallbackAndDuplicates` 检查公开读取到会话读取再到请贴 JD 的分支，以及同名更新与新建。`TestAppliedTailorWaitsForFinalBeforeFreezing` 验证定稿闸门和重试复用版本。简历三种方式的真实界面操作和截图由宿主验收。 |
| APP-11 | `TestPDFReviewAndManualSnapshot` 走真实附件库和 SQLite，模拟 PDF 读回，验证逐行对齐、待确认行和三个身份金丝雀字段。 |
| APP-14、27 | `TestDailyRemindersWithClock` 验证两种提醒的时间边界和持久去重，`TestPolicyAndDecisionPresets` 验证过期键消失。 |
| APP-17、21、23、24、25 的额度部分 | `TestPolicyAndDecisionPresets` 验证缺省项、显式否值、三个级别、每日额度、两小时时段和动作记账状态。 |
| APP-19、20 | `TestConfirmVerifiedCompanyRules` 用假模型验证逐条核对和确认后才入库，并检查收藏、更高分及已投岗位筛选。 |
| 助手工具目录 | `TestTreeExternalAndToolCatalog` 检查工具、对话专用进度卡片和调度方式。 |

真实登录网站、真实排版和截图对照留给宿主验收。第 10、11 步接线时可从已确认的进度卡片读取面试安排和备面简报意向。
