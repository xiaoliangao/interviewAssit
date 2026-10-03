# 工单：内置浏览器（A 段）—— 底座、BOSS 收录与自动采集

> 做完后：在 `docs/plan.md` 的 S4 下写执行记录，然后**删掉本文件**。回执写到工单末尾指定的路径。

## 0 先读

按顺序读完再动手：`CLAUDE.md` 全文；`docs/DESIGN.md` §4.2、§4.4、§7.1、§7.2、§13.1；
`docs/plan.md` S4 一节；`packages/core/src/collectors/bridge/types.ts`（`BrowserBridge` 接口）；
`packages/core/src/collectors/cdp-run.ts`、`matchers.ts`；`packages/core/src/forms/`；
`apps/macos/Sources/ChapterVerse/Host.swift`、`WebPdf.swift`、`SidecarClient.swift`；
`tests/protocol.test.ts`、`tests/cdp.test.ts`。

## 1 背景与方向

plan S4 原来的路是「Chrome 扩展 + 本地桥配对」。2026-10-03 改成**浏览器嵌在 App 里**：
macOS 用系统 WebKit（`WKWebView`，App 生成 PDF 已经在用它，包体积不涨），
将来 Windows 用 WebView2。core 仍然是大脑；外壳只多出几项很薄、平台中立的网页能力。
Chrome 扩展桥（`AgentBrowserCliBridge`）**保留不删**，它只是 `BrowserBridge` 的另一个实现。

这一段（A）做底座和 BOSS 的两件事：**收录你眼前这一页**、**让真实页面自己翻列表的自动采集**。
网申填表、答案库是 B 段，另开工单。

三条不变的底线（DESIGN §4.2 ①、§7.2、§13.1）：
- **零注入**：工具不发任何请求。让真实页面自己发；工具只导航、滚动、读渲染结果（或在支持的平台旁听响应）。
  不往页面世界里改脚本、不包 `fetch`/`XMLHttpRequest`，那是可被检测的注入。
- **不绕过风控**：命中风控码或关键字即停、上锁、不重试；解锁由人点。
- **投递由人完成**：App 里没有点「沟通」「提交」的代码路径。

## 2 范围（只改这些路径；范围外要改先在回执里问，不要自作主张）

- `packages/core/src/protocol/index.ts`（`HostProtocol`、`HOST_CHANNELS`；需要的话 `IpcProtocol`、`CHANNELS`）、`packages/core/src/protocol/types.ts`
- `packages/core/src/web/**`（新建）
- `packages/core/src/collectors/**`（`cdp-run.ts`、`matchers.ts`、`cdp.ts`、`run.ts`、`bridge/**`）
- `packages/core/src/usecases/**`
- `apps/sidecar/src/handlers.ts`
- `apps/macos/Sources/ChapterVerse/**`（`Generated/Protocol.swift` 只能由 `pnpm gen:swift` 生成）
- `package.json`（只为 `gen:swift` 参数）
- `tests/**`
- `docs/DESIGN.md`、`docs/plan.md`、`CLAUDE.md`、`docs/handoff/**`

**不许动**：`packages/contract/**`、`data/**`、`vendor/**`、`docs/archive/**`、已有迁移文件（本段不需要新迁移）。

## 3 设计决定（照做，不要重新发明）

### 3.1 外壳的网页能力：六条，平台中立

加进 `HostProtocol` / `HOST_CHANNELS`（名字可微调，语义不变）：

| 通道 | 语义 |
|---|---|
| `host:web-open` | `(url, {background?}) → {tabId, url, title}`。内置浏览器开一个标签页，等首屏加载完 |
| `host:web-close` | `(tabId) → void` |
| `host:web-tabs` | `() → BridgeTab[]` |
| `host:web-eval` | `(tabId, js) → JSON`。在**隔离世界**（`WKContentWorld.defaultClient`）执行，返回可 JSON 化的值。不进页面世界 |
| `host:web-upload` | `(tabId, ref, {name, mime, base64}) → void`。把字节递给页面的文件输入框（见 3.3） |
| `host:web-capabilities` | `() → {netListen: boolean, engine: string}`。macOS 报 `netListen: false` |

旁听网络（`startCapture` / `capturedResponses` / `stopCapture`）**本段不在 macOS 上实现**：
`HostBrowserBridge` 在 `netListen` 为 false 时对这三条抛一个说清楚的错误。
接口留着，Windows 的 WebView2 走 CDP 实现。

### 3.2 `HostBrowserBridge`（core）

`packages/core/src/web/host-bridge.ts`：`class HostBrowserBridge implements BrowserBridge`，构造时注入
`host: (channel, args) => Promise<JSONValue>`（和 sidecar 里 `host('host:pdf', …)` 同一个函数）。
`snapshot` / `fill` / `exec` 全部是 `host:web-eval` 跑 core 里的 JS 片段；`uploadFile` 读本地文件成 base64 走 `host:web-upload`。

### 3.3 JS 片段放在 core，两个平台共用一份

`packages/core/src/web/scripts.ts` 导出字符串（或生成函数）：
- `SNAPSHOT_JS(limit)`：抽可交互元素成 `ElementRef[]`（字段见 `bridge/types.ts`：`ref`=`@eN`、tag/type/name/id/label/placeholder/nearby/required/value/options）。
  `label` 取 `<label for>` / 包裹 label / `aria-label`；`nearby` 取前一个兄弟或父节点里的短文本。元素上记一个 `data-cv-ref` 以便 fill 找回去（只加属性，不改脚本）。
- `FILL_JS(ref, value)`：`input`/`textarea` 用原生 setter（`Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set`）再派 `input` + `change`，React/Vue 受控组件才认；`<select>` 按 option 文本或 value 选中再派 `change`。
- `UPLOAD_JS(ref, name, mime, base64)`：`new File([bytes])` → `DataTransfer` → `el.files = dt.files` → 派 `input`/`change`；**返回 `el.files[0].name/size` 读回**，上传成功的断言是读回值，不是「调用没抛」。
- `READ_TEXT_JS`：页面正文（`document.body.innerText`）与 `location.href`、`document.title`。
- `SCROLL_JS`：滚到底。

写一个 `tests/web-scripts.test.ts`：用 Node `vm` + 一个几十行的手写 DOM 桩（不要引 jsdom）跑 SNAPSHOT/FILL/UPLOAD 片段，断言 ref 生成、label 取法、`<select>` 选中、文件读回。变异验过再交。

### 3.4 BOSS 的「读页面」模式

`SiteMatcher`（`collectors/cdp.ts`）加可选的 DOM 模式：
- `listReady(js)`/`parseListDom(text)`：列表页滚动后读卡片 → `Posting[]`（`platform: 'boss'`、`apply_channel: 'chat'`、
  `url: https://www.zhipin.com/job_detail/<encryptJobId>.html`、`jd_text` 是卡片摘要）。
- `parseDetailDom(text)`：详情页 → 一条 `Posting`，`jd_text` 是 **JD 全文**，另带经验、学历、城市。
- 风控判定扩成也看页面：URL 跳到登录/验证/安全校验页，或正文含 `riskFromMessage` 那组关键字（「环境存在异常」「访问频繁」「安全校验」「滑块」「验证」）→ `trip()` 并抛 `RiskTripped`。
- **薪资被字体混淆时记 `null`，不猜。** 判据：读到的薪资文本不含阿拉伯数字。

`collectViaCdp` 按 `bridge` 能力选路：支持旁听 → 现有逻辑一字不动；不支持 → DOM 模式：`reserve` → 开搜索页 →
按 `pace_ms` 滚 `scrolls` 屏 → `parseListDom` → 风控判定 → 入库。详情页按预算（`perStage.detail`）逐个打开读全文，
开一个 `reserve` 一次。首轮闸门（1 页 1 条、不滚动）照旧。

**你拿不到真实 BOSS 页面**（要登录，而且不许用自动化去碰真实账号）。所以：选择器集中放在 matcher 顶部一张表里，
注释写明「结构未经真实页面核对（2026-10-03），试验后回填」；夹具 HTML 是**合成的**、结构尽量贴近你所知的 BOSS PC 站，
**不得含任何真实 HR 姓名**；认不出结构必须抛 `UnrecognizedResponse`（或同类）说清缺哪个字段，不许静默返回空数组。
契约测试：合成列表页/详情页 → Posting 字段逐项断言；薪资混淆 → null；风控关键字页 → 上锁；结构认不出 → 报错。

### 3.5 收录当前页 + 侧栏

sidecar 新通道（名字可调）：
- `web:context(url)`：这个 URL 是不是 BOSS 岗位页；若是：池里有没有（按 `platform_job_id`）、投过没、90 天冷却、当前分。
- `web:ingest-current(tabId)`：用 bridge 读当前详情页 → `parseDetailDom` → `ingestPosting`（带 `extraTech`）→ 打这一条的分 → 返回 jobId 与分数。
- `sources:collect` 对 `platform: 'cdp'` 的源要能拿到 `HostBrowserBridge`：在 `usecases/ingest.collect` / `collectors/run.ts` 开一个 `bridge` 注入口，sidecar 传 host 桥；CLI 继续用 CLI 桥。

Swift：
- `BrowserWindow.swift`：一个独立 `NSWindow`（记住大小位置，`isReleasedWhenClosed = false`，见 CLAUDE.md 那条坑），左边 `WKWebView`（可多标签，最简单的标签条即可），右边 SwiftUI 侧栏。
  `WebHost`（`@MainActor`）管 tabId → WKWebView；`host:web-*` 六个 case 加进 `Host.swift`。
- 数据存储用 `WKWebsiteDataStore.default()`（App 自己的容器，天然与 Safari/Chrome 隔开）。UA 用本机 Safari 本尊的
  （`applicationNameForUserAgent = "Version/<Safari 版本> Safari/605.1.15"`，版本从 `/Applications/Safari.app` 的 Info.plist 读，读不到就不设）。**不冒充 Chrome。**
- `WKUIDelegate.runOpenPanel`：网站弹文件框时，由 App 弹 `NSOpenPanel`，默认定位到「采用中的简历」PDF（路径从 `resume:versions`/当前采用版本取，取不到就只是普通文件框）。
- 侧栏：当前 URL；是 BOSS 岗位页时显示 `web:context` 的结果（已在池里 / 已投过 / 90 天内投过同类岗 / 分数，朱只用在「欠判断」上）和「收进岗位池」；收录后显示「记录这次投递」，走现有 `startRecord(jobId)`。
  **侧栏里不出现任何自动点页面按钮的功能。** 设计语言照 `Design.swift`（宋体标题、墨色主按钮、`Words` 翻译枚举）。
- 入口：岗位池工具条「内置浏览器」（打开 BOSS 首页或当前详情的 `url`）；岗位池「采一遍」对 cdp 源走内置浏览器。

### 3.6 自检

- `--ui-check` 加一行：`内置浏览器  能力 6 项 · 旁听 否`（从 `host:web-capabilities` 读）。
- 新增 `--web-check`：开内置浏览器加载一张**内置的合成表单页**（`loadHTMLString`，含文本框、带 label 的输入、`<select>`、`<input type=file>`、一个 textarea），
  经 sidecar 走 `HostBrowserBridge`：snapshot 数量与 label、fill 后读回、`<select>` 选中、upload 一个临时 PDF 后读回文件名和大小、`web-capabilities` 返回。
  全部通过打印 `WEB-CHECK OK`。**不访问任何招聘网站。** 可以再对 `https://example.com` 做一次 open + READ_TEXT 证明 https 能加载。
- 这两个开关写进 CLAUDE.md 的自检表。

### 3.7 文档

- DESIGN §4.2 加第 ⑤ 条（2026-10-03）：桌面端改内置浏览器；为什么（不装高权限扩展、不配对、JD 拿全文、角标画在侧栏不注入）；WebKit 没有旁听通道所以 macOS 读渲染结果，Windows 走 WebView2 CDP；旁听做成能力探测。
- plan S4：执行记录。S4.3 本地桥与配对、S4.4 扩展首站在桌面端撤销，由内置浏览器承接；S4.1 加 DOM 模式；S4.5/S4.6 留给 B 段。
- CLAUDE.md：macOS 外壳一节加 `BrowserWindow.swift` 与六项能力；「可移植性」小段（哪些是平台中立的、Windows 要换哪些）；边界一节加零注入与「侧栏不点页面」。

## 4 验收（我按这些核）

1. `pnpm check` 全绿；`tests/protocol.test.ts` 证明六条 host 通道 Swift 都实现了。
2. `cd apps/macos && swift build` 通过；`./.build/debug/ChapterVerse --ui-check` 对真实数据只读通过、路径泄漏「无」、有内置浏览器那一行；`--gui-check` 通过；`--web-check` 打印 `WEB-CHECK OK`。
3. `tests/web-scripts.test.ts` 与 BOSS DOM 契约测试存在且变异验过（回执里列每个变异和它弄红的断言）。
4. `collectViaCdp` 在支持旁听的桥上**行为一字不变**：`tests/cdp.test.ts` 原有用例不改照过。
5. 读代码核：core 的 JS 片段里没有改页面世界脚本、没有 `fetch`/`XMLHttpRequest`/`navigator.sendBeacon`；Swift 里 `web-eval` 只在 `.defaultClient` 世界；侧栏没有任何「点页面按钮」的代码。
6. 截图：`--shot` 拍不到独立窗口就用 `screencapture -l <窗口号>` 拍内置浏览器窗口（加载合成表单页 + 侧栏），放进回执目录。
7. 三份文档改了，工单文件删了。

## 5 不许做

- 不用真实 BOSS 账号、不对 `zhipin.com` 做任何自动化访问（自检只允许加载首页一次且不登录，更稳的是完全不碰）。
- 不碰 `git stash` / `checkout --` / `reset` / `clean` / `rebase`，不切分支，不 push。
- `data/` 是真实数据目录：只读。写路径一律 `ASSIT_DATA_DIR=<临时副本>`（复制时带上 `assit.sqlite-wal`）。
- 不 `console.log` 到 sidecar 的 stdout；不改 `Generated/Protocol.swift` 手写。
- 不给范围外的旧问题顺手修改；发现了写进回执。

## 6 提交与回执

- 按逻辑步分提交（建议：① 协议 + 桥 + JS 片段 + 测试；② Swift 浏览器窗口 + host case + 自检；③ BOSS DOM 模式 + 侧栏 + 入口；④ 文档），
  `git add -A`，中文信息，首行说做了什么、正文说为什么和踩的坑，结尾按你环境里给出的署名行。
- 回执写到 `/private/tmp/claude-501/-Users-yyyy-yyy-repo-projects-Assit-interview/6a139a48-be7a-4f6b-b00c-f2d1810a73a6/scratchpad/subagent-A/reply.md`：
  第一行一句结论；提交哈希与标题；`pnpm check` 数量；`--ui-check`/`--gui-check`/`--web-check` 结论行；截图路径；
  ⚡ 变异列表；工单与代码对不上、按代码做了的地方；没做的；要人定的。截图和日志放同目录。
