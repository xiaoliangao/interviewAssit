# 第 9 步 T · 定制简历

## 接线

`tailor.New(tailor.Deps{DB, Queue, Caller, Profile, Jobs, Gate, Renderer, ReadPDF, Registry, Now, Log})` 返回 `*tailor.Service`，实现 `apply.Resumes`。构造时向 `tasks.Queue` 注册联网任务 `tailor.draft`。使用现有的 `*profile.Service`、`*jobs.Service`、`llmcall.Caller`、`*store.Registry` 和 Typst 排版器。资料库的 `ConfirmClaim` 同时核对旧文和记录「你确认的」出处。

- `EnqueueDraft(ctx, DraftParams{JobID: 42, TargetID: 3})` 返回任务 ID。参数 JSON 是 `{"job_id":42,"target_id":3}`。任务完成后用 `DraftResult(ctx, taskID)` 取版本 ID。任务重试沿用已经入库的版本。其他模块在自己的任务中可直接调用 `Tailor(ctx, jobID, targetID)`。
- `Master(ctx, targetID)`、`Get(ctx, versionID)` 返回版本和正文。 `List(ctx, targetID, jobID)` 按创建时间及 ID 倒序，`jobID=0` 显示该方向的全部版本。方向传 0 时使用当前方向。
- `UpdateMaster(ctx, versionID, MasterEdit{ClaimIDs: []int64{9, 5}})` 保存所选要点和顺序。JSON 示例为 `{"claim_ids":[9,5],"template":"classic","pages":1}`。省略 `claim_ids` 保留已有选择，传空数组清空，`all_claims:true` 恢复按经历顺序纳入已确认要点。模板内部依各自固定的教育、实习、项目和获奖栏目排版。母版变化会通知未冻结定制版，由 `SyncMaster(ctx, versionID)` 显式应用。同步保留来源未改的个性化内容，按新版母版顺序排列，并带入新选的原句。
- `Templates()` 返回 `[{ "key":"classic","name":"经典","version":"classic@1","available":true,"missing_fonts":[] }]`。用 `SetFormat(ctx, versionID, "classic", 1)` 更新。停 300 毫秒后后台排版，同一份简历的前一请求取消，排版中继续显示上一份 PDF 和相应坐标。订阅 `store.Change{Table:"resume_versions", ID:versionID}`，收到通知后重取 `Preview`，新 PDF 到齐再替换。注册资料或经历从其他界面修改后，可用 `RefreshPreview(ctx, versionID)` 刷新本地排版。
- `EditLine(ctx, versionID, "E05", text)` 重新检查并保留未处理的标记。清空文字删除该行。 `ReturnOriginal(ctx, versionID, "E05")` 恢复正文原句，摘要和技能行恢复为空。 `ReleaseOnce(ctx, versionID, MarkRef)` 接受 `{"line_id":"E05","gate":"new_number","token":"17 条"}`。 `ConfirmClaim(ctx, versionID, ClaimConfirmation)` 接受 `{"mark":{"line_id":"E05","gate":"new_number","token":"17 条"},"claim_code":"E05","text":"编写 17 条回归测试"}`。
- `Final(ctx, versionID)` 返回供快照保存的 PDF、独立 Typst 源文件、版式版本、引擎版本和实际页数。 `errors.Is(err, apply.ErrNotFinal)` 可用于拦截，`errors.As(err, &finalError)` 可取 `*tailor.FinalError` 的原因和超页行数。 `Freeze(ctx, versionID)` 写入冻结时间。查看已投递的成品使用投递快照里保存的 PDF 和源文件，它们保留当时的资料和版式。 `FirstPage(ctx, versionID, true)` 出双倍分辨率的 PNG，且在缺少任一联系字段的定位时返回错误。

## 版本存储

`resume_versions.content` 示例定制版。顶层 `claim_ids` 用资料库的数值 ID，行内 `claim_codes` 用可展示的要点编号。登记资料（姓名、联系方式、学校等）在排版时由本地登记库填入。

```json
{
  "schema": 1,
  "claim_ids": [5],
  "master_revision": "6a6c430b28d82c519e43d4078d85d8cd8c1b39f33353369ccef1aebf6a2b8f15f",
  "master_order": ["E05"],
  "sections": [
    {
      "experience_id": 8,
      "kind": "project",
      "lines": [
        {
          "id": "E05",
          "text": "编写 17 条回归测试",
          "original": "编写回归测试",
          "claim_codes": ["E05"],
          "op": "reword",
          "status": "marked",
          "findings": [
            {
              "gate": "new_number",
              "start": 3,
              "end": 7,
              "token": "17 条",
              "detail": "数字须逐字出自所引用的要点。",
              "hard": false
            }
          ]
        }
      ]
    }
  ],
  "summary": [],
  "skills": [{"id":"skill-1","text":"回归测试","claim_codes":["E05"],"op":"reword","status":"normal"}]
}
```

- `status` 可为 `normal`、`marked`、`deleted`。删除记录留在版本里，排版时跳过。 `releases` 只在有记录时出现，例如 `[{"gate":"new_number","token":"17 条","scope":"once","item_id":"E05"}]`。
- `master_revision` 和 `master_order` 保存起草时所依据的母版内容摘要和行顺序。母版保存选中的要点及其排列，旧版 `{"claim_ids":[]}` 按全部已确认要点生成。
- 起草和审稿默认走强档和各自的 schema。审稿只允许已知降级措辞和删行。被标记的行只重写一次。重写后若只剩新数字、新技术词或越级用词的软标记，保留该行及其 `findings`。存在硬标记或任何不可放行标记时，删除该行。参与程度来自要点的 `involvement`。交付阶段以经历要点原文为依据，资料表目前无独立的交付阶段字段。

## 预览 JSON

页码从 1 起，左上角是原点，单位是 PDF 点（1 点等于 1/72 英寸）。 `rect` 顺序为左、上、右、下。跨显示行用多个矩形，同一行相邻的字体块合并。按当前展示的 PDF 每页宽高缩放矩形，使用 `changes[].positions` 画浅灰底，用 `marks[].positions` 画朱红下划线。 `finding.start/end` 是字符串的 Unicode 码点偏移，右端不含。删除的行有差异记录，坐标数组为空。示例省略 PDF 的实际 Base64 长度。

```json
{
  "version_id": 12,
  "pdf": "JVBERi0xLjcK",
  "pages": [{"width":595.28,"height":841.89}],
  "lines": [{"id":"E05","positions":[{"page":1,"rect":[74,184,219,196]}]}],
  "changes": [{
    "line_id":"E05","op":"reword","original":"编写回归测试","text":"编写 17 条回归测试",
    "positions":[{"page":1,"rect":[74,184,219,196]}]
  }],
  "marks": [{
    "line_id":"E05",
    "finding":{"gate":"new_number","start":3,"end":7,"token":"17 条","detail":"数字须逐字出自所引用的要点。","hard":false},
    "positions":[{"page":1,"rect":[96,184,120,196]}]
  }],
  "template":"classic",
  "page_target":1,
  "density":0,
  "overflow_lines":0,
  "rendering":false,
  "master_updated":false
}
```

## 验收

| 项目 | 证据 |
| --- | --- |
| APP-01、41 | `TestDraftReviewAndOneRepair` 使用 SQLite 和假模型核对两个 schema、外部 JD、脱敏、真实编号、每行的操作和引用。审稿加词被忽略。一次重写后引用仍无效的行删除，有软标记同时含未经确认联系方式的行也删除。适配的技能与 MIT 原文在 `skills/resume-tailor/`，声明在 `THIRD_PARTY.md`。 |
| APP-03 | 重写后仅有可放行软标记的模型行保持 `marked`，保留 `findings`，可退回原词、确认后补进要点或仅本次放行。假模型回归验证无出处数字的行得到保留，实排验证处理前拦截定稿。字面数字回归验证 `P99`、`SDK2.0` 等标识的数字跳过，独立的无出处指标 `200ms` 仍被标出。 |
| APP-04、33 | `TestProfileReadbackFailures` 从资料库实际排版，缺少邮箱被拦截并指出字段，缺字被拦截并给出原字符和 E03。排版调用沿用 `gates.CheckPDF` 的完整回读、乱码和字体规则。 |
| APP-05 | 数据库长样例依次尝试原样和两档收紧，第 2 档仍 2 页，报告多 33 行。第一步长样例重跑后双栏仍在第 1 档收回一页。 |
| APP-06、34 | `TestProfileRendering` 以实际 PDF 验证正文、摘要、技能和联系字段的预览链接，也验证模型重写后保留的新数字标记具备朱红坐标。手动改稿的朱红坐标和定稿拦截同样通过。定稿无链接。跨行拆块和相邻字体合并重跑 `scripts/resume-check --process` 与 `bun test pagescripts/pdfread.test.ts`。浅灰底和朱红下划线截图由主持人接线后验收。 |
| APP-07 | `TestDraftReviewAndOneRepair` 验证母版变动提示、手动同步和冻结版保持不变，以及退回原词、按行放行和「你确认的」出处。 |
| APP-12 | 同一岗位连续起草两次得到不同版本 ID，列表最新在前。 |
| APP-29～32 | SQLite 资料按四套版式和三档密度实排、逐字段回读和检查嵌入字面。资料中的 Typst 标记、反引号、反斜杠、引号和换行按字面回读。Go 转义模糊测试 61,896 次通过。模拟缺冬青黑体时现代、经典不可用。第一步夹具再次验证进程串行、约 30 秒超时和临时目录清理。 |
| APP-35 | 实排验证快速改两次模板仍先返回上一份 PDF，随后 5 秒内切换至最后选中的模板。界面截图由主持人接线后验收。 |
| APP-36 | 从资料排出的 PDF、Typst 源文件、模板版本、引擎版本写入投递快照。更新母版模板和登记值后，读回已投快照的字节与冻结时相同。 |
| APP-40 | 首页按 Typst 144 PPI 导出。同档的预览和定稿首页尺寸相同，有 65 像素的抗锯齿差异。打码前后逐像素比较，差异全部落在电话或邮箱的定位框内。Tesseract 正反对照通过。 |

```sh
go test ./internal/tailor/... ./internal/resume/...
go vet ./internal/tailor/... ./internal/resume/...
CV_TAILOR_RENDER=1 CV_TAILOR_OCR="$(command -v tesseract)" go test -v ./internal/tailor -run 'TestProfileRendering|TestProfileReadbackFailures' -count=1
go test ./internal/resume -run '^$' -fuzz '^FuzzSourceKeepsContentLiteral$' -fuzztime=4s -parallel=2
scripts/resume-check --process
bun test pagescripts/pdfread.test.ts
```

实排要求仓库的 Typst、Bun、PDF.js 依赖和 macOS 字体。OCR 默认调用 `.res/bin/cv-vision-ocr`，它是 `internal/ocr` 在 App 中调用的同一个 Vision 程序。 `CV_TAILOR_OCR` 可指定打包内的 OCR 路径或本机 `tesseract`。探针先验证未打码图能识别两项金丝雀，再验证打码图无法识别这两项且其他文字可读。Worker 环境中的 Vision 进程返回 `Foundation._GenericObjCError error 0`。改用已安装的 Tesseract 后通过，打码前两项金丝雀均可识别，打码后均不可识别，项目名仍可识别。桌面 App 内的 Vision 正反对照由主持人复跑。
