# 第 1 步 B · 简历排版验收

| 条目 | 结论与证据 | 重跑 |
| --- | --- | --- |
| MYGO-06 | 通过本机模拟。清除 Homebrew PATH 并用 macOS 沙箱禁网后，四套普通样例各排一页，所有字段回读通过，PDF 字体全部嵌入。随附 Typst 0.15.1 的动态库仅来自系统。App 安装包内的资源接线由集成验收核对。 | `scripts/resume-check --offline` |
| MYGO-14 | Bun 中 PDF.js 能读取页数、文字、字体和 `cv://` 坐标。链接矩形使用左上角为原点的页面坐标，单位为 PDF 点。MyGo 隐藏页的加载与显示待 App 联调。 | `bun pagescripts/pdfread-cli.ts <PDF>` |
| MYGO-17 | 四张首面对照图已按反馈更新并复核，左为 LaTeX 原版，右为 Typst，使用同一份样例。复核了现代的空心圆和中西文样式、双栏灰度、时序横线、经典联系方式及获奖字重，以及三套的栏目间距。经典、现代、时序的日期与条目标题首行基线对齐，现代和时序保留上下两行日期。等待用户确认。 | `scripts/resume-check --compare` |
| APP-04 | 通过。闸门检查必需字段、全部字段、嵌入字体及允许的字面、乱码、缺字和目标页数。长字段占用匹配字符，项目里的同名文字无法替代缺失的技能字段。 | `go test ./internal/gates/...` |
| APP-05 | 通过。普通样例四套按原样出一页。以一页为目标的 long2，双栏第 1 档出一页，现代、经典、时序第 2 档仍出两页，分别报告多 3、6、6 行并拦截定稿。同一基线上的标题和日期计为一行。目标页数未用满时保留原密度。 | `scripts/resume-check` |
| APP-29 | 通过。四套普通样例的原样和两档收紧均回读通过，只嵌入允许的宋体、冬青黑体、Times New Roman 或 Menlo 字面。 | `scripts/resume-check` |
| APP-30 | 通过。四套实际排版均按字面回读特殊字符、反引号、`#read("/etc/passwd")`、`#import` 和换行。行尾统一为 LF，制表符转空格，其余控制字符移除。模板从内嵌字节解析 JSON，原始内容始终作为字符串进入排版。 | `go test ./internal/resume/...`、`scripts/resume-check` |
| APP-31 | 通过后端检查。假 Typst 核对字体与根目录参数，串行等待生效，60 秒休眠于 30.004 秒中止，非零退出传给调用方，两次不同临时目录均清理。App 收到错误后保留上一份预览的行为待联调。 | `scripts/resume-check --offline --process` |
| APP-32 | 通过。模拟冬青黑体缺失，现代和经典标为不可用，双栏和时序仍可用。选中已不可用的版式会得到更换提示。 | `scripts/resume-check` |
| APP-33 | 通过。四套实排均拦截指定字体缺失的 🫠，并返回原字符和要点 ID；Go 夹具覆盖 Typst 退出成功但吞字的情况。 | `scripts/resume-check`、`go test ./internal/gates/...` |
| APP-34 | 通过。预览有要点和数字链接，跨行样例得到两个矩形，相邻同链接字体块的合并由 Bun 测试覆盖。定稿无 `cv://` 链接，普通与 long2 的预览、定稿逐页像素一致。 | `scripts/resume-check --compare`、`bun test pagescripts/pdfread.test.ts` |
| APP-36 | 本步接口通过。结果带 PDF、自包含 `.typ`、版式版本和 Typst 版本，后续快照存储与旧快照哈希回归由第 2 步接入。 | `scripts/resume-check` |

## 运行记录

- 返工 1 的 `scripts/resume-check --offline --process` 完整通过，Typst 单次进程耗时 90 至 219 毫秒，峰值常驻内存最高 155.5 MiB。基线对齐复测时，当前环境拒绝启动 `sandbox-exec`，`scripts/resume-check --process` 通过。
- `scripts/resume-check --compare` 通过全部像素检查，生成 [双栏](resume-compare/twocol.png)、[现代](resume-compare/modern.png)、[经典](resume-compare/classic.png)、[时序](resume-compare/timeline.png)。`--compare` 使用本机 `pdftoppm` 和 Python Pillow。
- `go test ./internal/resume/... ./internal/gates/...`、`go vet ./internal/resume/... ./internal/gates/...`、`node_modules/.bin/tsc --noEmit` 和 PDF.js 链接合并测试均通过。

## App 接线

- App 启动时以打包资源里的 Typst 绝对路径和 `resume.MacFontPaths()` 调用 `resume.NewRenderer`。版式菜单读取 `Renderer.Templates()` 的 `Available` 和 `MissingFonts`，默认 key 为 `classic`。调用方根据简历类型确定 `Options.TargetPages`，校招和实习默认一页，社招默认两页。
- 将 `pagescripts/pdfread.ts` 的 `readPDF(bytes: Uint8Array)` 打进隐藏页，在页面内配置同源的 `pdfjs-dist/legacy/build/pdf.worker.mjs` 为 `GlobalWorkerOptions.workerSrc`。建议固定隐藏页入口 `window.readResumePDF(base64)`，解码 PDF 并返回 `PDFReadback` JSON，由 `HiddenPages.Eval` 调用。Go 反序列化到 `resume.PDFReadback`，作为 `Renderer.Render` 的 `ReadPDF` 回调。
- `PDFReadback.pages[i].links` 包含 `uri` 和 `rect: [left, top, right, bottom]`。页面渲染后按每页的 `width`、`height` 计算缩放比例，再定位覆盖层。定稿时用 `Preview: false` 重新排版，并以 `gates.CheckPDF(document, result, targetPages)` 的 `Allowed` 决定是否放行。页数超限时用 `result.OverflowLines` 显示提示。
