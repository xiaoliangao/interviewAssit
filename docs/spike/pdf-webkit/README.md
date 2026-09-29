# WebKit 出 PDF 的可行性验证

结论先说：**`WKWebView.printOperation` 不能用；能用的是 `createPDF` 按页截 + 自己算断点 + PDFKit 合并。**

验证时间 2026-09-17，macOS 15.7.8 / Swift 6.1.2 / Electron 33.4.11。
落地实现见 [`apps/macos/Sources/ChapterVerse/WebPdf.swift`](../../../apps/macos/Sources/ChapterVerse/WebPdf.swift)，
这里保留的是当时用来对照的独立工具和复现步骤。

## 三条路的实测

| 方案 | 渲染 | 分页 | 结论 |
|---|---|---|---|
| `WKWebView.printOperation` | ❌ 全空白 | ❌ 不收敛 | 不可用 |
| `WKWebView.createPDF` | ✅ | ❌ 单页 581×1671pt | 不可直接用 |
| `createPDF` 逐页截 + 自建断点 + PDFKit 合并 | ✅ | ✅ | **采用** |

`printOperation` 的失败是彻底的，不是参数没调对。试过的组合：设 / 不设 `op.view.frame`、
窗口可见与否、`run()` / `runModal()`、视图按单页高或按内容全高 —— 每一次都是 12 页空白，
产物字节数恒为 4475。第一次跑还写出了一个 **2.85GB** 的 PDF：分页不收敛，无限写空白页。

> 教训：`NSPrintOperation.run()` 会自己转 runloop，挂在主队列上的定时器不保证被调度到。
> 看门狗必须跑在独立线程上，否则超时根本不触发。

## 两个非做不可的修正

**① CSS px ≠ PostScript point。** 前者 1/96 英寸，后者 1/72，比值 1.333。
`WKPDFConfiguration` 按 1 CSS px = 1 pt 截取，所以直接拿 595pt 当视图宽度等于只给了 A4 的 75%，
排出来的东西大三分之一（Electron 第 1 页装 4 家公司，未修正的 Swift 只装 2 家半）。
正确做法：按 793.7×1122.5 CSS px 布局，截完用 CoreGraphics 缩 0.75 贴到 595.28×841.89pt 的页上。

**② `break-inside:avoid` / `break-after:avoid` 必须自己执行。** `createPDF` 完全不认它们，
按固定高度切会把一行字从中间横向切开（上半截字形留在上一页）。
解法是用 JS 量出不可切割块的 y 区间，切点落在块内就上提到块顶。

两个具体的坑：

- 只量 `.r-entry` 不够。章节级的散列 bullet（「项目经历」）不在任何 `.r-entry` 里，正好被切穿，
  要连 `.r-bullet` 一起量。
- `break-after:avoid` 的标题要绑定「后面第一块内容」，而那块可能是 `.r-entry`，
  也可能是散列的第一个 `li`。只找 `.r-entry` 会让标题孤零零留在页尾。

## 最终对照

5 个内置 HTML 模板，页数和第 1 页结束行与 Electron 逐项一致：

| 模板 | Electron | Swift |
|---|---|---|
| classic / minimal / sidebar / timeline | 2 页 | 2 页 |
| compact | 1 页 | 1 页 |

含 CSS grid 的 `sidebar` 排版正常；`【待补】` 占位符的高亮穿过排版活了下来
（它是「这份还不能发出去」的唯一信号，被吃掉就等于闸门失效）。

## 代价

1. **必须开 JavaScript。** WKWebView 没有不靠 JS 拿内容高度和元素位置的公开 API，
   而 Electron 侧那个排版窗口是 `javascript: false` 的。这是这条路唯一的实质性退让。
2. **分页器和模板耦合。** 它读 `.r-entry` / `.r-bullet` / `.r-section-title` 这些类名。
   模板改结构或用户导入自定义模板时分页可能失准。
3. **比 Chromium 保守。** 每个 `li` 整条不拆，Chromium 允许在多行 li 的行间断开。
   对一两页的简历无所谓，极端情况下可能多出一页。

## 复现

> **Electron 基线那一步现在跑不了了** —— `apps/desktop/` 在 2026-09-18 整个删掉了
> （见 DESIGN §14 的决策记录）。下面的第 ② 步和 `electron-baseline.js` 留着是
> 当时的对照记录：页数和第 1 页结束行的结论就是那样测出来的。要重跑基线，
> 得先自己起一个临时的 Electron 工程。


```bash
# ① 造 5 份真实的多页简历 HTML
pnpm exec tsx docs/spike/pdf-webkit/gen-fixtures.ts /tmp/pdfspike

# ② Electron 基线（一个文件一个进程 —— 连续开关 BrowserWindow 会 SIGTRAP）
cd apps/desktop
for f in classic minimal sidebar timeline compact; do
  pnpm exec electron ../../docs/spike/pdf-webkit/electron-baseline.js \
    /tmp/pdfspike/$f.html /tmp/pdfspike/electron-$f.pdf
done

# ③ Swift 侧
swiftc -O -o /tmp/WebPdf docs/spike/pdf-webkit/WebPdf.swift
SMART=1 MEASURE=1 SHOW_WINDOW=1 /tmp/WebPdf slice /tmp/pdfspike/classic.html /tmp/pdfspike/swift-classic.pdf

# ④ 对照：页数、分页点、目视
pdfinfo /tmp/pdfspike/electron-classic.pdf | grep Pages
pdfinfo /tmp/pdfspike/swift-classic.pdf    | grep Pages
pdftotext -enc UTF-8 -f 1 -l 1 /tmp/pdfspike/swift-classic.pdf - | tail -3
pdftoppm -png -r 80 -f 1 -l 1 /tmp/pdfspike/swift-classic.pdf /tmp/pdfspike/png
```

`WebPdf.swift` 的模式开关（环境变量）：

| 开关 | 作用 |
|---|---|
| `print` / `create` / `slice` | 三条路，分别对应上表三行 |
| `MEASURE=1` | 开 JS 量内容高度（`slice` 必需） |
| `SMART=1` | 按不可切割块算断点，而不是等分 |
| `SHOW_WINDOW=1` | 把窗口挪到屏幕外并上屏 |
| `KEEP_FRAME=1` | 给 `op.view` 设 frame（只对 `print` 有意义） |
| `WATCHDOG=<秒>` | 硬超时，默认 45 秒 |
