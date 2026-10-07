# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## 项目

Chapter & Verse（CV）—— 本地优先的个人求职工作台。主链路：

> 真实经历与代码证据 → 事实库 → 按 JD 定制简历 → 采集岗位并可解释打分 → 人工确认投递并冻结快照 → 邮箱追踪与排期 → 面试训练 → 错题回流事实库

名字取自英文成语 *chapter and verse*：把出处一字不差地指出来。缩写恰好是 CV，也就是简历本身 —— **名字说的是方法，缩写说的是产物**。

**2026-09-20 从「知履 Zhilv」改过来。改的只有用户看得见的那一层**：显示名与窗口标题（`Chapter & Verse`）、`.app`、Swift 模块与可执行文件（`ChapterVerse`）、外壳自检开关（`ZHILV_*` → `CV_*`）、应用图标。

**下面这些一个都没动，也别去动**：

| 标识 | 值 | 动了会怎样 |
|---|---|---|
| 应用 ID | `dev.assit.interview` | 换 ID 等于换一个应用，系统按新应用对待 |
| 数据目录 | `ASSIT_DATA_DIR` / `~/.assit-interview/data` | 旧库当场认不回来 |
| 命令 | `assit` | —— |
| 包名 | `@assit/*` | —— |
| `.ics` 的 `PRODID` | `-//assit-interview//CN` | 已经发出去的日历条目靠它认来源 |

三份文档是权威来源，改动前先读相关章节：
- [docs/DESIGN.md](docs/DESIGN.md) —— 产品与架构决策（本文件中的 §N 引用均指这里）
- [docs/plan.md](docs/plan.md) —— **唯一**实施计划（S0–S5）。正文里残留的 M0–M5 是历史阶段代号，不代表当前排期
- [docs/code-review.md](docs/code-review.md) —— 缺陷 R01–R11 的定位与复现
- [docs/copy.md](docs/copy.md) —— 界面文案规范：语气、各类文字的写法、术语表、按钮用词。**改界面上任何一个字之前先看它**

### 是什么，不是什么（§0.1）

**是**：跑在你自己机器上、给你自己用的求职工作台。数据落本地，采集借你自己已登录的浏览器会话，投递永远经过你亲手确认。

**不是**：岗位数据服务、代投 SaaS、无人值守海投机器人。

这条边界不是道德姿态，它直接决定架构 —— 后面「边界」一节里每一条都是它的推论。

### 四条设计原则（§0.2）

1. **本地优先，数据不出机器。** 只有明确脱敏后的片段才发给模型
2. **采集不造轮子，借用户自己的浏览器会话。** 串行、限频、遇风控即停
3. **一切判断可追溯。** 存在路径不等于证实结论
4. **未知就是未知。** 未披露 / 未解析 / 不可归因 / 未验证是不同状态，不能互相冒充

### 最关键的判断（§0.4）

**差异化在「证据」，不在「AI 写简历」。** 谁都能让模型改简历。这个项目要的是：简历表述指回真实事实与证据，面试追问从本人贡献生成，复盘结果回流到备战状态。**这条链路是护城河，也是事实库排在最前面的原因。**

### 最短主线（plan §1）

> 审阅真实经历 → 生成可信最终 PDF → 人工完成投递并记录原件 → 用当时版本备战 → 复盘回流

扩展、多平台、内置 agent 都是这条主线的**增强**，不是开始使用桌面工作台的前置条件。

### 产品形态：九个面板（§2.1）

面板按**使用节奏**切分，不按后端模块切 —— 后者会切出一堆互相不通的孤岛。侧栏分两段：

```
今日                    ← 每天的入口，不属于任何一段
── 投递 ──
岗位池 / 投递管线 / 事实库 & 简历
── 面试 ──
练习 / 知识库 / 题库 & 复习 / 录音存档 / 复盘      ← 知识库 2026-10-04 加
─────────
⚙ 设置                  ← 钉在最底，只放真配置，不放运营数据
```

每个面板回答**唯一一个问题**（今日「今天该干什么」、岗位池「市场上有什么值得投」、投递管线「我投出去的东西现在怎么样了」…）。

**界面上的名字和这份文档里的名字不一样**（2026-10-04 文案重做，见 docs/copy.md 术语表）：主张 → 经历要点、事实库 → 个人资料、投递管线 → 投递进度、面经 → 面试复盘、接入点 → 模型服务、本机推理 → 本地模型、采集源 → 岗位来源、首轮 / 放行 → 首次采集 / 确认、备战包 → 备面资料、八股 → 基础知识、草稿 / 最终稿 → 预览版 / 正式版。只改了上屏的字，代码、数据库、文档里的内部名（claim、facts、rubric、provider…）照旧。

**别合并岗位池和投递管线** —— 两者去重键不同，合并会让你分不清「这个岗位我见过」和「这家这类岗我投过」。

### 阶段与当前位置（plan §3）

顺序：**S0 → S1 → S2 → S3 完成桌面主线**；S1 → S4 可在核心验收后按需插入；S5 与限时实验不阻塞主线。

| 阶段 | 内容 |
|---|---|
| **S0** | 正确性、隐私与可恢复性 —— 对应 R01–R11 那 11 个已复现缺陷 |
| **S1** | 可信桌面投递流程（事实复核、简历采用与版本、投递管线、最小安装包） |
| **S2** | 跟踪、排期与版本化备战 |
| **S3** | 面试、复盘与复习闭环 |
| **S4** | 采集与内置浏览器（CDP / 读页面详情、内置浏览器收录、三类网申字段）。2026-10-03 起桌面端不做本地桥配对和扩展首站，A 段已做 |
| **S5** | 增强、接口与分发（图谱、MCP、内置动作助手、正式打包） |

**每阶段只有验收通过才算关闭；已有功能主要补连线与缺陷，不重建模块。**

## 常用命令

```bash
pnpm install                 # corepack enable 之后
pnpm test                    # vitest run，只跑 tests/**/*.test.ts
pnpm test:watch
pnpm typecheck               # tsc -b --force + tests tsconfig
pnpm build
pnpm check                   # typecheck && build && test，提交前跑这个
pnpm gen:migrations          # 改过 migrations/*.sql 之后必须跑
pnpm gen:swift               # 改过 protocol/ 之后必须跑（生成 macOS 外壳的类型）
pnpm package:macos           # 打出 apps/macos/dist/ChapterVerse.app（见「打包」一节）
pnpm assit <命令>            # CLI（tsx 直跑源码），61 个子命令，参数以 --help 为准
```

**没有 linter。** 仓库里没有 eslint / prettier / biome 配置，`pnpm check` 就是全部闸门，不用去找也不要顺手加一个。

跑单个测试文件或单条用例：

```bash
pnpm exec vitest run tests/schedule.test.ts
pnpm exec vitest run -t "同一场永远是同一个 UID"
```

图形外壳（SwiftUI，macOS）：

```bash
cd apps/macos && swift build
./.build/debug/ChapterVerse                 # 开发期直接跑，sidecar 用仓库里的 tsx 起
./.build/debug/cv-transcribe status         # 本机转写小工具：系统语音识别现在能不能用（见「边界」里转写那条）
./.build/debug/cv-transcribe transcribe <音频>   # 一行 JSON：按句切好的段，带起止秒数
```

> **编不过的时候先看工具链，别改代码。** macOS 26+ 的 SDK 把 `@State` / `@Binding`
> 实现成了宏，而宏插件 `libSwiftUIMacros.dylib` **只随 Xcode 分发**（在
> `Platforms/MacOSX.platform/Developer/usr/lib/swift/host/plugins/`），Command Line Tools
> 里没有。报错是「plugin for module 'SwiftUIMacros' not found」，看着像项目的问题，
> 其实**任何一个用了 `@State` 的四行 SwiftUI 文件都编不过**。
>
> 三件事按顺序查：`xcode-select -p` 指向 Xcode.app 而不是 CommandLineTools；
> `sudo xcodebuild -license accept`（没同意的话连 `git` 都会报这一句）；
> 换过工具链要 `rm -rf apps/macos/.build` 再编 —— 旧缓存记着上一套 SDK。

`docs/review/` 下的两个可执行脚本。**它们不在 `pnpm test` 里**（一个慢、一个要 Chrome），
但 `pnpm typecheck` 收了它们 —— 见 `tests/tsconfig.json` 的 include：

```bash
pnpm exec tsx docs/review/reproduce.ts   # R01–R12：observed: true 表示缺陷仍存在
pnpm exec tsx docs/review/s1-exit.ts     # S1 出口剧本，23 项，要本机 Chrome
```

`s1-exit.ts` 是 plan §S1 出口条款的可执行版本：在临时目录里走完
「确认事实→指定 JD→最终 PDF→记录投递→看冻结快照→**改掉 JD 和 claim**→重启→备份→恢复」。
**先改再读是这条剧本的关键** —— 冻结是个时间性不变量，只有在源头已经变了之后回头看，
才能区分「真冻住了」和「每次都去读当前值，恰好还没人改过」。

> **这两个脚本烂过。** `reproduce.ts` 曾经悄悄挂在两处签名变更上（`recordApplication`
> 新增必填 `approval`、`scanRepo` 改成 async），一跑就崩 —— 而 CLAUDE.md 当时正指着它
> 当 S0 的进度尺。根因是 `docs/review/` 从来没进过类型检查。现在进了，
> API 一漂 `pnpm typecheck` 当场红。

外壳自检开关（不在 `pnpm check` 里，坏了没人知道，所以改过界面要手动跑一遍）：

| 开关 | 验什么 |
|---|---|
| `--ui-check` | 起真的 sidecar、走真实调用、把读回来的正文打出来。**「没有报错」不等于「渲染出了内容」**，一棵空的视图树同样安安静静。顺带扫路径泄漏（`/Users/`、`assit `、`.yaml`、`sqlite`、`CLI`、`终端`） |
| `--shot <图> [面板]` | 离屏渲染成 PNG。视觉问题读代码看不出来 —— 对比度、一屏挤不挤、哪块文字糊了，只有看图才知道。`CV_APPEARANCE=light\|dark` 指定外观，`CV_SHOT_SIZE=宽x高` 改画布（默认 1180×760，事实库那种长表单要 1700 以上才拍得全 —— **拍不全等于没拍**）。`CV_SHOT_GENERATE=1` 让简历面板先生成一版最终稿再拍（「这一版」那几块只有生成过才画得出来）；`CV_SHOT_PREP=1` 为第一条投递生成（或取回）一版备战包，拍的是那张 sheet —— 两个都是写操作，只对临时数据目录开 |
| `--gui-check` | **照双击那条路启动**，再问「窗口里到底有没有东西」。和 `--ui-check` 的区别不是查得更细，是**入口不同** —— 后者自己调 `boot()`，所以真启动路径根本不 boot 时它照样全绿。这个坑真出过：窗口开着、面板画着，一条数据都没有。现在它整段跑在 `app.run()` **之后**的一个 Task 里，所以多了一条「主队列活着」；「自动采集排上了」查的是定时器 —— 它在 `boot()` 成功之后才排上，双击那条路没走到那一行就永远不会敲—— 能跑到那一行本身就是证据，还配了一个走 Timer 的 25 秒看门狗（主队列死了的时候只有运行循环自己的东西还能报） |
| `--web-check` | 内置浏览器（2026-10-03）。开浏览器窗口装一张**内置的合成表单页**，经 sidecar 走 `HostBrowserBridge` 把桥走一遍：snapshot 的数量和 label、填写读回、`<select>` 选中、文件框读回名字和大小、页面世界收到了 input / change、能力 7 项旁听否，再在同一页上**真的点一下**（`web:click-check`）：一张合成岗位卡片（挂点击事件、没有链接）被交给模型、点下去页面世界记下 `isTrusted`、落点在卡片里、点击里 `window.open` 开出了新标签页，「立即沟通」「提交申请」没交出去、硬点也被拦下（缩放并滚动之后再点一次，坐标换算错了页面会记 outside），再开一次 `https://example.com` 证明 https 能加载。再让 `web:outline` 把那张页的结构大纲落盘（有控件标签、没有填进去的值）；**指了 `ASSIT_DATA_DIR` 时**另开一张干净的合成表单（挂在 `https://form-check.invalid/` 下，不联网）走一遍网申：`form:plan` 认出照抄的几格、自我评价是要确认的文字且默认不勾、提交钮不在计划里，`form:fill` 只填照抄的那几格、页面收到 input、没有 submit（会写数据目录，所以不指不跑）。再装一张比视口宽 1.6 倍的本地页证明**全览会缩到刚好放下、而且排版视口跟着变宽**（只画小不放宽的 magnification、会让 SVG 图标出毛病的 pageZoom 都过不了这一项），**滚到底页尾看得见**（长页面），再装一张有整屏高吸顶栏的页证明**吸顶栏照旧铺满框**，再装一张页头被右边一块压住、却没有横向溢出的页证明**页头挤坏了会一档档放宽**（窗口宽到压不出来时记「没法验」），再开一次 `http://127.0.0.1:1/`（WebKit 自己的端口黑名单当场拒绝，不走网络）证明**打不开的页面会说原因**，最后往标题栏那一带里的「收起目录」钮上送两次单击（`NSWindow.sendEvent`，不动真鼠标）证明**工具条在标题栏里点得到、目录收起时让开了红绿灯** —— 窗口不在前台时这两项记「没法验」，不算过也不算挂。全过打印 `WEB-CHECK OK`。**不碰任何招聘网站**。`CV_WEB_SHOT=<图>` 拍下窗口（先试 `screencapture -l`，拍不到就 cacheDisplay + takeSnapshot 合成），`CV_WEB_SHOT_NAV=<图>` 另拍一张目录收起时的；`CV_WEB_PROBE=0` 不开 example.com，`CV_WEB_PROBE=<http(s) 网址>` 改探那个网址 —— 打包后想证明「这台机器开得了 BOSS 首页」就靠这个，只开一次、不登录。`CV_WEB_CLICK_URL=<网址> CV_WEB_CLICK_TEXT=<字>` 在真实页面上点一下字里含它的那个元素，报点了谁、开出了哪几页（排查点击用，只点一下、不登录、不填写）。`--ui-check` 里那一行「内置浏览器 能力 7 项 · 旁听 否」也是经 sidecar 问回来的。正常启动时 `CV_OPEN_WEB=<网址>` 会顺手把内置浏览器开到那一页（`open --env CV_OPEN_WEB=… ChapterVerse.app` 也行）——给「先登录好再测」用，只开页不采集；从外面用辅助功能去点工具条上那颗按钮极不可靠，踩过 |
| `--voice-check` | 模拟面试的对话（2026-10-04）。**不开麦、不出声、不起 sidecar**：拿合成的时间线把 `Talk.swift` 的状态机逐条跑（说完 vs 停下来想、倒数里接着说、改字、打断要回声消除证实、咳嗽不算打断、暂停时回执压着、一个字没有不交、噪声下照样收尾、识别器重来字接得上、挑声音的排序），每条变异验过；再把这台机器最好的中文声音合成进内存一次（不放）证明「从麦克风那台引擎出声」走得通。全过打印 `VOICE-CHECK OK`。对话进行中的几屏离屏拍不到，`--shot … mock` 配 `CV_SHOT_TALK=listening\|settling\|thinking\|speaking\|editing\|paused\|tuning\|wrapup` 把画面摆成那一刻（字是写死的示例；`wrapup` 没有答过的块时会给第一题存一段示例回答 —— 写操作，只对临时数据目录开）。**真麦克风、回声消除灵不灵、外放时会不会自己打断自己，只能人测** |
| `--form-check` | 网申助手（2026-10-05）。内置浏览器装三张合成网申表（antd、Element Plus 从 CDN 载，要联网；自建站那张不联网），经 sidecar 用**真模型接入点**拿合成资料（`SAMPLE_PROFILE`，不是你的）从头填到停，读表单自己写在 `#__values` 里的值和预期逐项比，`#__events` 里不能有保存 / 提交。会真的发请求给模型，**不指 `ASSIT_DATA_DIR` 不跑**（复制一份数据目录，连 `secrets/`）；不落快照。`--form-check element` 只跑一张，`CV_FORM_SHOT=<图>` 拍窗口，`CV_FORM_KEEP=1` 留着标签页。全过打印 `FORM-CHECK OK`。**`--form-check auto [review|direct]`** 拿那份数据目录的待投队列真跑一轮自动投递（和「自动投递」按钮同一条路），要登录时停下、每 10 秒看一次你登录好了没有，跑完不退出、把每个申请页的结构存进 `out/`；`ASSIT_FORM_DEBUG=1` 时网申助手每一步的提示词也存进 `out/`。**`--form-check live <网址> [岗位 id]`**（`CV_FORM_SHOT=<图>` 填完拍窗口）在真实网申页上跑一轮，用那份数据目录里**你的**个人资料：开页后等人在窗口里登录、点到要填的表上（同一个站、不是登录页、8 秒没再跳、读得出表），再开始，每一步当场打出来；读表 60 秒不回就报出来不干等；地址只打站和路径（登录回调里有一次性授权码）。填完**不退出**，窗口留给人核对、自己提交（⌘Q 退出）；会落快照（在那份数据目录里）。登录、「投递简历」这类按钮只能人点 |
| `--agent-check` | 采集助手 / 找官网（2026-10-04）。照真的那条路跑一轮 —— 真 sidecar、内置浏览器（WebKit）、**真模型接入点** —— 每一步打出来：`--agent-check site <公司名>` 或 `--agent-check collect "<补充要求>" [站点,站点] [收几个]`（招聘类型、城市、岗位照那份数据目录的采集条件）。会真的发请求给模型、开网页，collect 还会往岗位池里收，所以**不指 `ASSIT_DATA_DIR` 不跑**：复制一份数据目录（连 `assit.sqlite-wal` 和 `secrets/`）再指过去 |

```bash
cd apps/macos && swift build
./.build/debug/ChapterVerse --ui-check                 # 读回真实数据
./.build/debug/ChapterVerse --gui-check                # 真窗口这条路有没有数据
./.build/debug/ChapterVerse --web-check                # 内置浏览器：合成表单页上把桥走一遍
./.build/debug/ChapterVerse --voice-check              # 模拟面试的对话逻辑 + 本机中文声音（不开麦）
./.build/debug/ChapterVerse --shot out.png             # 离屏渲染成图（默认岗位池）
CV_SHOT_SIZE=1180x1700 ./.build/debug/ChapterVerse --shot out.png facts   # 长表单要加高才拍得全
./.build/debug/ChapterVerse --shot out.png practice.tracks   # 指定面板；练习底下四栏写成 practice.<栏>
CV_SHOT_TEMPLATE=tex-deedy ./.build/debug/ChapterVerse --shot out.png resume.template   # 模板右边那一栏（就地预览）；resume.import 拍导入那张 sheet
./.build/debug/ChapterVerse --shot out.png jobs.sources      # 采集源面板（岗位池上的 sheet，离屏拍不到 sheet，所以单独摆）
./.build/debug/ChapterVerse --shot out.png jobs.home         # 岗位池首页（没选岗位时右边那一页，助手的目标在这里写；旧名 jobs.agent）；jobs.agentlog 是浏览器右栏里跑到一半的进度（写死的示例，不进库）
./.build/debug/ChapterVerse --shot out.png jobs.boss         # 岗位池 BOSS 那一栏；jobs.browser / jobs.web 是 BOSS 栏 / 网申栏右边换成浏览器，jobs.subscribe 拍官网订阅那张 sheet
./.build/debug/ChapterVerse --shot out.png jobs.form         # 网申填表那张 sheet（写死的示例）；jobs.formdone 是填完的样子
./.build/debug/ChapterVerse --shot out.png jobs.formagent    # 侧栏里网申助手停下后的结果；jobs.formagentrun 是跑着的进度（写死的示例）
ASSIT_DATA_DIR=<副本> ./.build/debug/ChapterVerse --form-check   # 网申助手：真模型填三张合成网申表、逐项比
CV_WRITE_CHECK=1 ASSIT_DATA_DIR=<临时目录> ./.build/debug/ChapterVerse --ui-check   # 连写路径一起验
```

`--ui-check` 的写路径默认不跑：它会真的改账本、写文件。要跑就**复制一份数据目录**
指过去，而且 `assit.sqlite-wal` 必须跟着复制 —— 只拷主库文件会丢掉还在 WAL 里的那些
提交，读起来一切正常，一写就报外键失败。

## 仓库结构

pnpm workspace（`packages/*` + `apps/*`），TypeScript 全栈，ESM（`"type": "module"`，`module: NodeNext`，**相对 import 必须带 `.js` 后缀**）。

```
packages/contract/   Zod schema，三端共用的类型（claim / posting / profile / rubric / codemap / registry / sources）
packages/core/       全部领域逻辑，零 UI 依赖。main 直接指向 src/index.ts（TS 源码，不预编译）
  └ src/protocol/    外壳 ⟷ core 的调用契约：通道表、反向能力表、stdio 帧格式
  └ src/web/         内置浏览器：页面里跑的 JS 片段（两个平台共用一份）、HostBrowserBridge、自检
apps/cli/            assit 命令（commander）
apps/sidecar/        领域进程。219 个 handler，唯一打开数据库的进程，不认识任何外壳
apps/macos/          SwiftUI 外壳（唯一的图形外壳）+ cv-transcribe（本机转写的命令行小工具）。.build/ 已 gitignore
vendor/              第三方数据与许可登记（employer-registry、boss-city-codes）
tests/               88 个测试文件，全部在根 tests/ 下，不与源码同目录
docs/                DESIGN / plan / code-review / review / spike / archive
                     plan-v2.md 是墓碑（正文只有一句「已合并到 plan.md」）；resource.md 只是来源索引
data/                gitignore，见下
```

`tsconfig.json` 是 project references（contract → core → cli → sidecar，均 `composite: true`）。tests 另有一份独立 tsconfig，所以根 `typecheck` 要串两段。

## 架构要点

### core 不知道自己跑在哪

不认识任何外壳，不起 HTTP 服务。**CLI 直接 import；图形外壳经 sidecar 进程。** 这样没有外壳也能全功能跑，而换外壳时被替换的只有外壳那一侧。

### 调用契约：一张表，管住每一个外壳

`packages/core/src/protocol/` 是**唯一真源**：

- `index.ts` —— `IpcProtocol`（225 个通道的参数与返回类型；**加通道要改三处**：这张表、底下的 `CHANNELS`、`package.json` 里 `gen:swift` 那串参数，少一处生成物里就没有它）、`HostProtocol`（13 项反向能力：前六条是 PDF / 对话框 / 重启，后七条是内置浏览器的 `host:web-*`）、`SHELL_ONLY`（6 个不进 sidecar 的纯外壳通道）、`ONE_WAY`（不等回执的单向通道）
- `types.ts` —— 只存在于调用面上的 DTO（领域层没有对应概念的视图形状）
- `wire.ts` —— stdio 上一行一个 JSON 的帧格式

sidecar 的 `on()` 对着这张表做类型检查，**对不上就编译不过**；Swift 那边靠生成物（见下）。加通道只改这一个文件。

这张表是补出来的：在它之前通道名是裸 string、参数是 `any[]`，两端没有任何类型关系 —— 当时的外壳因此手抄了 69 个 interface，其中 19 个已经和 core 漂移，**而漂移不报错**，只是让界面静默看不见某些字段。

**给 SwiftUI 外壳的类型是生成的，不是手写的**：`pnpm gen:swift` 从 `IpcProtocol` 产出 `apps/macos/Sources/ChapterVerse/Generated/Protocol.swift`。改了协议忘了跑，`tests/protocol.test.ts` 会红。

### sidecar：唯一开库的进程

`apps/sidecar/` 用 stdio 上的 JSON 帧和外壳说话。几条不能松的纪律：

- **外壳绝对不要自己开数据库。** `db/file-ops.ts` 的 prepared → committed → published 协议和 `openDb()` 的启动恢复都假设只有一个所有者，第二个连接会制造出 core 看不见的中间状态
- **sidecar 不认识任何外壳。** 一旦 import 了外壳侧的东西，「换外壳时它一行不用改」就不成立 —— 而这种依赖是悄悄长出来的（要弹个对话框，顺手 import 一下就通了）。`tests/protocol.test.ts` 直接扫源码拦这条
- 需要外壳能力的地方走 `host()` 反向调用（PDF、文件对话框、确认框、`openPath`、重启，加内置浏览器的七项 `host:web-*`）。这十三条就是外壳可替换性的分界线
- 录音只有导入，没有录制：`audio/recording.ts` 里那个模块级的 `live` Map 和 `startRecording` / `appendChunk` / `stopRecording` 已经删掉了（§8.5 改过一次方向，别照着旧代码找）
- **绝对不要 `console.log` 到 stdout** —— 那会往帧流里插一行不是 JSON 的字，宿主的解析器就此错位。日志走 `log()` 包成帧，或者走 stderr

Swift 外壳开发期直接用仓库里的 `tsx` 跑 sidecar 的 TS 源码，工作目录固定在仓库根 —— 否则「从哪儿启动的」会决定你看到哪个数据库。

### SwiftUI 外壳不在 plan.md 里

plan §2.1 写的是「保留全 TS、pnpm、Zod、SQLite、**Electron/React**」。`apps/macos/` 是 2026-09 用户另行决定的方向，**不是 plan 里的任何一个 S 阶段**；2026-09-18 Electron 外壳已整个删除，SwiftUI 成为唯一的图形外壳。

它和 plan 的关系要分清：

- **一致的部分**：plan §2.1 说「一个 core，按能力增加外壳；CLI 与 IPC 直接消费 core；HTTP、扩展和 MCP 后续复用相同用例」。sidecar + 调用契约正是这句话的落地 —— 外壳换掉的时候，被换的只有外壳那一侧
- **不一致的部分**：plan 的剩余工作量几乎都在 core（S0 的 11 个缺陷、S1 的版本冻结、S2 的事件归约），**换外壳一条都不解决**

所以：**别把「Swift 外壳翻完了 N 个面板」当成 plan 的进度。** 两者是正交的，S0–S3 的验收项一条都不会因为换了外壳而关闭。

### usecases 是壳之间的共用层

`packages/core/src/usecases/`（`ucIngest` / `ucJobs` / `ucApply` / `ucGuard` / `ucClaims` / `ucResume` / `ucRepomap`）：

- 输入纯数据、输出可 JSON 序列化的纯数据；不认识外壳、不 print、不读 argv
- **不写只是转发一行的壳函数。** 搬上来的标准是「这段编排在两个壳里都出现过」或「它含 SQL / 含 `loadRubric()` 这类壳不该知道的东西」
- 测试写在这一层，CLI / IPC 只做冒烟

新增跨模块功能时先问这段编排会不会在第二个壳里再写一遍；会，就进 usecases。

### 数据分层与「谁是真源」

| 数据 | 真源 | 规则 |
|---|---|---|
| 档案、主张、repos、rubric | `data/facts/` 文件 | 可 diff、可手编；DB 是索引 |
| 投递、事件与决策、题库、会话/回答、录音元数据 | SQLite | **不能靠重采恢复** |
| 当时的 JD / PDF / 表单、导入原始资料 | `data/artifacts/` 内容寻址 | 历史版本不可覆盖 |
| 评分、结构图、检索索引 | 可重算派生 | 已被历史投递引用的版本仍不可变，重算产生新 revision |
| 知识库（2026-10-07 起你自己维护，App 只读） | 你选的那个文件夹（wiki/ 页面、其余文本是资料）；没选过是数据目录里的 `kb/` | 文件即真源，`kb_raw` / `kb_pages` / `kb_notes` / `kb_cards` 是索引，换文件夹整个重建；**App 不往文件夹里写**。默认位置跟着备份走（`ROOTS` 里的 `kb`），**你选的文件夹不进备份**。从它出的题、每日一组、小结只在 SQLite；题源设置在 `config/practice.yaml`（App 的配置，按文件夹记） |
| 密钥（模型 API key、邮箱密码、GitHub 令牌） | `secrets/secrets.json` | 2026-10-04 用户要求一个都不进钥匙串、全记在这一个文件里（`util/secrets.ts`）。0600、**不进备份**（备份 `ROOTS` 里没有 `secrets`）、库和 `providers.yaml` 里只存引用名 |
| 个人资料里只存本机的那几项：证件号码、紧急联系人 | `secrets/secrets.json`（`profile:<字段>`） | 2026-10-05 用户：「和 key 这些一样，在本机保存」。`facts/local-fields.ts` 的 `LOCAL_FIELDS`：`readProfileDraft` 读时并回 `fields`、`saveProfileDraft` 存时摘出来，**一个字都不落进 `profile.yaml`**（那个文件进备份、建议做成 git 仓库）；早先存在 yaml 里的读时兜底、下一次保存搬走。界面上清空一格 = 草稿里没这个键 = 删掉，所以只能拿读回来的草稿去存。填表的两条路用 `withLocalFields` 并进来，值不给模型看 |
| 导入的简历模板 | `config/templates/` 文件 | 配置，文件即真源、跟着备份走。示例内容的预览缓存在 `cache/`（不备份、可删）；「我的内容」预览带真名，只落系统临时目录、进程退出就删 |

**动主张状态之前先看这张表**（§11.4）。文件真源不等于数据库可丢弃：改 claim 状态要走 `setClaimField`，不能只改 DB（会被 `sync` 覆盖），也不能把 `writeFileSync` 塞进 SQLite 事务里当成能一起回滚（R08 就是这个）。跨介质写入走 `db/file-ops.ts` 的 prepared → committed → published 协议，`openDb()` 启动时自动恢复未完成的操作。

### 岗位池的生命周期（2026-10-04）

`packages/core/src/jobs/maintain.ts`。池子只进不出就会越用越差 —— 三个月后一半是关掉的岗位。
**规则都在回答「什么可以放手」，前提只有一个：投递和它冻结的一切永远不动。**

- **下架**：这个站最近一次采到东西之前 21 天就没再见过的挂牌，`is_active = 0`，池子默认不显示
  （`JobFilter.includeStale` 可看）。**参照点按站算，不按日历算** —— 一个月不开采集，池子不会自己变旧；
  BOSS 停了而腾讯照跑，也不拿腾讯的节奏判 BOSS。再采到就回来。手动粘贴的（`collected_by` 以 `paste@` 开头）不参与
- **到期删除**：每个挂牌都过了 90 天（同样按站算）、且不在保护名单里的岗位，连同挂牌、评分、JD 历史一起删。
  保护名单：投过的、批准过的、待投队列、忽略过的（删了再采回来还得再忽略一次）、生成过定制简历的、挂着面试或录音的、填过网申表的
- **裁历史**：评分留每个岗位最新一行 + 30 天内每个版本组合最新一行 + 被投递 / 备战包引用的；JD 历史每个挂牌留 10 版；
  访问记账 30 天（**首轮还没放行的平台一条都不删** —— 首轮闸门数的是全部记录，删了就等于又给一次首轮）、采集记录 180 天
- **回收 JD 文件**：只回收 `kind = 'jd'`，7 天宽限。库里的行先删、事务提交之后才删文件
- 节奏：每 20 小时最多一次（下架标记例外，每轮采集后都跑），挂在自动采集那一拍上；空页超过四分之一才 VACUUM

两条约定，测试拿它们守门：

- **新加一张指向 `jobs` / `postings` 的表，先在 `JOB_REFERENCES` 里表态**（保护，还是跟着删）。
  `tests/maintain.test.ts` 扫全部外键，漏一张就红
- **存 artifact 指针的列，名字必须以 `sha256` 结尾。** 回收按列名扫全库找引用，不维护清单 ——
  清单会漏掉下一张新表，漏掉的代价是删掉一份还被投递引用的 JD

### 数据目录

`ASSIT_DATA_DIR` → 仓库下的 `data/` → `~/.assit-interview/data`（三层优先级见 `util/paths.ts`）。CLI 和外壳必须看到同一个库，否则会出现「采了 200 个岗位，打开应用一个都没有」这种极难自查的不一致。路径一律从 `paths.*` 取，不要自己拼。

`data/` 整个 gitignore；`data/facts/` 建议自己是一个独立私有 git 仓库；克隆的仓库落在 `data/repos/`（不放 facts/，否则那个私有仓库会变成几个 GB）。

环境变量一共这些：

| 变量 | 用处 |
|---|---|
| `ASSIT_DATA_DIR` | 数据目录，优先级最高 |
| `ASSIT_REGISTRY_DIR` | 雇主注册表目录（`util/paths.ts`）。打包后指向 resources，开发时指 `vendor/employer-registry` |
| `ASSIT_SQLITE_NATIVE_BINDING` | 指定 better-sqlite3 的 `.node`。现在只有 Node ABI 那一份，这个口子留给将来换宿主 |
| `ASSIT_SMOKE_OUT` / `ASSIT_GUI_LOG` | 把自检结果写进文件 —— macOS 上 `.app` 的 stdout 不一定回到终端 |
| `ASSIT_WHISPER_MODEL` | 本地转写的型号覆盖 |
| `ASSIT_TRANSCRIBE_BIN` | `cv-transcribe` 在哪。外壳起 sidecar 时把**自己旁边那份**指过来（.app 里是 `Contents/MacOS`，开发期是 `.build/debug`）；没设时 core 找 `apps/macos/.build` 的产物（取新编的那份），再看 PATH |

### 知识库：你自己维护的本机文件夹，App 只读（2026-10-07 改）

**改过四次方向，别照着旧代码找。** 最早只读接进用户自己的 Obsidian 目录（`config/vault.yaml`、`vault:*`）；
2026-10-04 改成 App 里上传、模型提议整理、人确认后写（Karpathy 的 llm-wiki）；2026-10-05 改成「你选的本机文件夹，App 读写它」；
2026-10-07 用户最终定下：「这个知识库还是本地用户自己维护，app 不负责维护只看内容，并根据知识库出练习题」，
问过提问和检查留不留，答：「都不保留，本地维护，这里就出题和总结」。所以：

- **App 不往那个文件夹里写任何一个字节。** 不补骨架（选空文件夹就是空的）、不写页面、不写 log.md、不改 index.md。
  整理、上传、提问、检查（体检）四件事连同 `kb/ingest.ts` / `query.ts` / `lint.ts` / `commit.ts` / `diff.ts`、
  通道 `kb:upload` / `use-default-folder` / `ask` / `save-answer` / `set-visibility` / `propose` / `proposal` / `apply` / `discard`、
  任务 `kb_ingest` / `kb_query` 一起删了。维护在你自己的工具里做（Claude Code / Codex 打开那个文件夹，规则在它自己的 CLAUDE.md 里）
- App 做的是：看页面和资料（预览、文件树、反向链接）、按笔记出题（见下面「练习：怎么从知识库出题」）、做完写今日小结 ——
  题和小结只进 App 自己的库（`questions` / `daily_sets`），题源设置只进 App 的 `config/practice.yaml`
- `kb_proposals` 表和 `kb_raw.ingested_at` 列留着没删（没人读写；删表是一次没人要求过的数据删除）
- `tests/kb-folder.test.ts`「看、收题、设题源、出题、存小结」那一条对整个文件夹做快照（每个文件的内容、每个目录），前后必须一模一样 —— 改这一块先跑它

设计全文在 DESIGN §9.7。

```
<你选的文件夹>/            没选过 = <数据目录>/kb/（多半不存在 = 还没有知识库）。config/kb.yaml 里一行 root:
  wiki/      页面，wiki/<路径>.md，子文件夹、任意文件名都认
  其余文本   wiki/ 之外的 .md / .txt 都算资料（raw/ 只是常见放法），原地读
  AGENTS.md / CLAUDE.md / RULES.md   规则文件。App 只从里面读「## 分类」一节（有的话）
  index.md / log.md                   文件树上能打开看；概览列 log.md 最近几条
```

- 路径一律从 `kbPaths.*`（`kb/layout.ts`）取：`paths.kb` 只是**默认位置**，直接拿它拼会读错文件夹
- 「有没有知识库」= 文件夹在（`kbExists`）。不要求有规则文件、不要求有 wiki/
- 选文件夹（`kb/folder.ts` 的 `chooseKbFolder`）：记下 → 清掉索引 → 重建。只写 App 自己的 `config/kb.yaml` 和库。
  拦根目录、家目录、数据目录和它的上级 / 里面（wiki/ 之外的文本都算资料，选家目录等于扫整个家目录）
- **wiki/ 之外的文本文件都算资料**（`listSourceFiles`，跳过隐藏目录、`.obsidian`、规则 / 目录 / 日志那几个），原地读；
  原地改过的笔记按大小变化重算 hash。单个文件夹最多认 3000 份
- 规则文件按 AGENTS.md → CLAUDE.md → RULES.md 认第一个在的；CLAUDE.md 只有一行 `@文件` 时跟过去读一层；
  读不出「## 分类」就用默认分类（出题要认得出「算法与数据结构」）
- 页面标识 = wiki/ 下相对路径去掉 `.md`（`isPageRef`：不出根、不碰隐藏目录）。`[[链接]]` 按 Obsidian 的认法找页
  （`linkResolver`：整个标识 → 不分大小写 → 只比文件名），反向链接、渲染都用它（表格里转义成 `\|` 的链接末尾那个反斜杠去掉）。
  没写 category 的页按所在子文件夹归。**反向链接也数 frontmatter `sources` 里点名的页**（`pageTargets`）：
  照 llm-wiki 自己建的库，概念页靠 `sources: [资料页名]` 指向 sources/ 下的资料页、正文不再链；`sources` 里写的是资料路径的跳过，tags 不算。
  页面末尾若有「## 出处」一节（早先 App 整理出来的页面那种写法），逐句认成出处，读回来解析成相对根的路径
- 敏感级：frontmatter 写了就是它，没写按 private（出题时照它走路由）
- **log.md 两种顺序都认**：Karpathy 原文往末尾追加；照 llm-wiki 自己建的库常把新的写在最上面（用户的笔记就是）。
  `logNewestFirst` 按相邻两条日期升降的多数判断；概览的「最近活动」按标题里的日期取（同一天照文件先后）
- **文件夹不见了**：`syncKb` 一行不动（不然会当成「文件全删了」清空索引、题目挂着的页面指针全成了「页面不在了」），面板说找不到、给「重新选择」
- **预览**（2026-10-06，用户：「知识库不能预览 md 文件吗」）：页面和 Markdown 资料都渲染（`kb/render.ts` 的块：表格、图片、嵌套 / 编号列表、勾选框、代码块），
  资料默认预览、可切「原文」；frontmatter 不画；纯文本资料照旧等宽原样。认的范围是对着用户 846 篇笔记数的
  （表格 364、图片 437、代码块 537、嵌套列表 336）。图片：https 的外壳直接去取（和任何 Markdown 阅读器一样，http / data: 不画）；
  本地的按**那份文件自己所在的目录**解析成 `cvkb://file/<相对根路径>`，外壳经 `kb:asset` 取 —— 只给知识库文件夹里的图片扩展名、
  解析软链接后仍在根里的文件，外壳照旧没有读任意本地文件的口子。`--shot kb.raw` / `kb.page` 配 `CV_SHOT_KB_RAW` / `CV_SHOT_KB_PAGE=<名字里的一段>` 拍指定那份，`kb.meta` 配 `CV_SHOT_KB_META=<文件名>`（默认 index.md），`kb.image` 配 `CV_SHOT_KB_IMAGE=<相对根的路径>`
- **右边是文件树**（2026-10-06，用户：「右边改成文件树的形式」；`kb/tree.ts` 的 `buildKbTree`）：**照磁盘上的样子列**（`scanKbFolder` 先把文件夹走一遍）——
  每个文件夹都列、空的也列（标「空」；第一版只从索引拼树，wiki/ 还没页面时整个不见了，用户：「怎么只有 raw？不是 raw、wiki 这样的吗？」），
  页面、资料能打开，图片在面板里看，别的文件（drawio、日志…）点了交给系统默认程序（`kb:open-file`，只认根里的普通文件、软链接指出去的不给）。
  排法：wiki/ 第一、raw/ 第二、其余文件夹照名字，
  文件夹在文件前，数字英文开头的排在汉字前（zh 排序规则默认反过来、Node 不认重排参数，手动分两组），根上的 AGENTS.md / CLAUDE.md / index.md / log.md 排最后、
  点开只读（`kb:meta`，只认这几个名字）。页面显示标题、资料显示文件名。core 摊平成「先序 + 深度」一列给外壳（Swift 生成器不认递归类型），
  外壳只管展开收起：没动过时只展开 wiki/ 这一层，打开的那一项所在的文件夹一路展开并滚到它；顶上「筛选」按名字和路径平铺列出；栏头一颗「全部折叠」（2026-10-07）
- **返回**（2026-10-07，用户：「最上面固定一个返回按钮，不然在下面只能滑回来才能返回」）：离开总览后顶上钉一条「‹ 返回」（⌘[），
  按打开的先后退一步（`kbBack`，最多 50 步；那一项读不出了就再退），不是直接回总览。它坐在标题栏那一带（同内置浏览器：外层量安全区、里层 `ignoresSafeArea`）。
  代码块、表格的横向 ScrollView 必须 `.fixedSize(horizontal: false, vertical: true)` —— 不然多行内容塌成一行、换页时整页跳一下
- 通道只剩读的：`kb:overview` / `page` / `raw` / `asset` / `meta` / `open-file` / `choose-folder` / `reveal-folder`（`kb:import-page-questions` 2026-10-07 删了，换成 `practice:take-cards`）。
  界面上只出现文件夹名，要看在哪点「在访达中显示」。面板出现、App 回到前台时重新同步（你在别的工具里改了页面，回来就看到）

文件是真源，`kb_raw` / `kb_pages` 是索引（`syncKb` 从文件重建，只写 App 的库）；`daily_sets` / `daily_set_items` 只在库里。代码在 `packages/core/src/kb/`。

### 练习：怎么从知识库出题（2026-10-07）

用户：「设计好练习模块（看看怎么读取知识库出题，然后如果其他用户的知识库和我这个不一样怎么办？）」。
起因是对着真实数据看：题库 0 题、0 次作答；出题只认 wiki/ 下 63 页、还必须有模型；算法题按页面分类认，用户的分类是文件夹名，一道都出不来；
提纲里没有大模型。可用户的笔记里其实写满了题 —— JavaGuide / 小林 coding 的问句标题一千八百多个、labuladong 的力扣链接四百多个、wiki 页面的「面试」标记一百来条。

**一句话：先用笔记里本来就写好的题，不够再请模型出；认什么、归哪块都不依赖文件夹叫什么，认错了按文件夹改，改的记在 App 里。**

- **认题**（`drill/cards.ts` 的 `extractCards`，纯函数、不调模型）：问句标题（问号结尾，或「为什么 / 如何 / 什么是 / what / how…」开头、不带副标题；
  答案是底下那一节；「这个 / 它们」这类离开上下文读不懂的、正文不到 30 字的不收）、`> **面试**：` 标记（同 vault 解析器）、`Q:/A:`、`问：/答：`、
  `问题::答案` 卡片（两边空格对称、左边是短语或带问号 —— 讲 IPv6 的「用两个冒号「::」隔开」不算）、力扣链接（同一题 .com / .cn 取 .cn）、
  算法文件夹里一题一个文件的题解（题号在标题或文件名开头）。代码块里的一概不认。改任何一条判据把 `CARD_VER` 加一
- **认主题**（`drill/topics.ts` 的 `classifyNote`）：frontmatter category 本身是提纲里的一块就用它；否则路径里的文件夹（从里往外）→ category →
  标签（逐个）→ 标题 → 文件名，依次对关键词表。标签在标题前（「Reranker（重排序）」的「重排」会被认成浏览器），标题在文件名前（`react-framework` 分不出 ReAct / React，
  ReAct 另有一条区分大小写的规则）。算法文件夹（algo / leetcode / 力扣 / 题解…）里先对算法表，认不出归「算法与数据结构」；题单里的力扣题按题名再认一块。
  都认不出是 null，界面上用所在文件夹名，不硬塞进提纲。提纲加了「大模型应用」
- **索引**：`kb_notes`（标题、自动主题、是否算法、正文长度）、`kb_cards`（候选题），迁移 0032，`syncNotes` 按文件 hash + `CARD_VER` 增量重算，可重建。
  练习那一侧同步走 `syncPractice`（`syncKb` + `syncNotes`），在 drill 里 —— kb/ 不反过来 import drill
- **题源设置**（`drill/sources.ts`）：按文件夹「出题 / 不出题」「主题改成提纲里的某一块 / 改回自动」，最长的那层算。记在 `config/practice.yaml`，
  带着知识库根路径，换了文件夹旧设置不套过去。**不写进知识库文件夹**。设成不出题的：今日一组、按块加入、按笔记收、模型出题、收模型的题，哪条路都进不来
- **今日一组**（`drill/daily.ts`）：到期 → 上次没答上来（自评 < 3）→ 没练过（挂着知识库笔记的、真题先上）→ **题库挑不够从笔记里原有的题补**（reason `kb_card`，
  不问模型）→ 还不够报差几道，给「从知识库生成」。补的那几道这时才收进题库（一次全收两千多道会淹掉排期和看板）。挑法（`pickCards`）：按主题轮，
  题库里这块题越少越先上、同样少照提纲顺序；**提纲里的几块轮完才轮提纲外的**（投资计划里一句「现在该加仓吗？」也是问句标题）；整个知识库都认不出主题时只有提纲外的，照样轮。
  和题库里已有的题（去空白标点比）重了不收。收进来的来源写「知识库「标题」（路径），笔记原有题目」，参考答案是那一节原文，可信度「未核实」，`questions.kb_file` 指回笔记
- **模型出题**（`proposeKbQuiz`）：任何一份笔记都行（不只 wiki/）。提示词里笔记用编号（路径又长又带汉字，抄回来容易错）；每道题必须指回交给它的那几份之一、
  依据是那一份原文的子串；收题时再核一遍（只核交给模型的那一截）。没指定笔记时自己挑：认得出提纲主题的先挑，题库挂着的题最少、错题多、自己没写好题的先上
- **小结**：提示词里的笔记同样用编号，指回来的换成路径（`weak[].file`，wiki/ 下的再给 `page`）。只给人看、不改排期，点「保存」才写进 `daily_sets`
- 界面：练习面板多一栏「题源」（`PracticeSources.swift`：按文件夹开关、改主题；识别结果按块列原有题目数）；大纲每块写「知识库 N 篇 · 原有题目 M」、给「加入 5 道」；
  知识库里看页面和资料都有「生成题目」和「相关题目」（笔记里还没加入的原有题目可「加入题库」）；总览写原有题目总数、链到题源。
  `--shot practice.sources` 拍题源；`--ui-check` 多一行「题源」
- **SM-2 仍然只有 `reviews` 一份**，页面上的 mastery 之类字段不初始化排期（§0.2 原则 4）

对着用户的真实笔记跑过（2026-10-07，只读）：813 篇、原有题目基础知识 1909 / 算法 465；今日一组五块各一道（网络、操作系统、MySQL、Redis、Java）+ 两道力扣。
抽样四十几个问句标题基本都是面试题；查出来修掉的：IPv6 那句被当成卡片、`count(\*)` 的星号被吃、「什么是 MCP——…」这种文章标题、一题一个文件的题号被去编号吃掉。

**题库导入**多了一条「让模型认题」（`drill/import-md-llm.ts`，任务 `md_extract`）：题面带原文依据、
答案必须是原文，收题时再核。原来的确定性解析（`import-md.ts`）留着，两条路并排。

`drill/vault.ts` 还在，只当解析器用（`> **面试**：` 那一行的三种题目写法 `「问」→ 答`、`"问"——答`、`问？（答）｜问？（答）` 由它切，
`cards.ts` 调它的 `splitInterviewBlock`）。判据是对着真实数据数出来的，改之前先看 `tests/vault.test.ts`。

**模型闸门在点之前问**：`providers:gate`（`models/gate.ts`）背后就是 `route()`，不另写一份规则。
`reason: 'privacy'`（有接入点但敏感级不够）和 `'none'`（一个都没有）界面上是两句话、两条出路。
三个任务（`kb_quiz` / `practice_digest` / `md_extract`）载荷默认 `private`，
不进 `LOCAL_FIRST`；错误文案里的任务名过 `TASK_LABEL`（这两种错误原样上屏）。

### SQLite

better-sqlite3 + WAL。连接初始化必须 `PRAGMA foreign_keys = ON`（SQLite 默认不开，不开则所有 `REFERENCES` 只是注释）—— `openDb()` 已经做了。

迁移是编号 SQL 文件 `packages/core/src/db/migrations/NNNN_*.sql`，不用 ORM 自动迁移。**SQL 文件是真源，但运行时读的是 `migrations.generated.ts`** —— core 会被打包进宿主进程，打包后按相对路径读目录会失效。改完 SQL 跑 `pnpm gen:migrations`；忘了会被 `tests/migrations.test.ts` 直接拦下。

人工确认闸门写成 CHECK 约束（`applications.confirmed_by_user ... CHECK (confirmed_by_user = 1)`），写在注释里的「恒为 1」挡不住任何东西。因为它恒为 1，所以它也**证明不了**真有人批准过 —— 授权证据另存。

### 模型路由：隐私是拦截，不是选项

`packages/core/src/models/`。统一接口是 `complete(task, messages, schema?)`，上层不该知道底下是 CLI 还是 API。

`max_visibility` 硬编码，设置页不提供放开的开关：`api:*` / `cli:*` 只能到 `public`，`local:*` 可到 `nda`。**`cli:*` 不是「本地」** —— 那些 CLI 照样把内容发到各自云端。

`router.ts` 的两种失败必须分开：`PrivacyBlocked`（有候选但都扛不住这个敏感级 → 去配本地模型）vs `NoProviderAvailable`（压根没有可用的 → 去配 key）。降级链里不合格的 provider 是**跳过**，不是「降级到弱模型」；全都不满足就硬失败。**没配本地模型时私有仓库解析硬失败是正确行为，不是故障。** 保密级的 `NoProviderAvailable` 不说「去配 key」—— 配云端 key 救不了 nda，它指向设置里的「本机推理」；两种错误都带 `localDown`（链上选过、但此刻连不上的本机接入点），好把「没装」和「装了没开」说成两句话。

**本机推理没有内置接入点（2026-10-04）。** 以前 `registry.ts` 里写死一个 `local:ollama`、模型 `qwen2.5-coder:7b`（可被 `ASSIT_OLLAMA_MODEL` 覆盖），所有任务的默认路由都指着它。机器上什么都没装时，设置页照样列着「local:ollama　qwen2.5-coder:7b　没装」—— 像一个配好了却坏掉的接入点，还点名了一个用户从没选过的模型，用户因此问「我本机有 qwen 吗」。现在：

- **注册表里只有你配过的东西**，空配置就是空注册表、空路由表（`routesWithConfig` 返回 `{}`，任务不在表里 = `NoProviderAvailable`）。`DEFAULT_PROVIDERS` / `DEFAULT_ROUTES` 已删，任务清单看 `ALL_TASKS`
- `models/local.ts` 探两家默认端口：Ollama 的 `127.0.0.1:11434/api/tags`、LM Studio 的 `127.0.0.1:1234/v1/models`。**只认这一家自己的返回形状**（端口上随便什么回了 200 不算），嵌入模型按名字筛掉（挑了它第一次生成就失败）。探测在 `settings:read` 里跑，**从不写配置、从不替人挑模型**
- 人在那一行亲手挑了模型才写进 `providers.yaml`（`providers:use-local`，写之前现探一次、只收此刻真有的模型名）：`protocol: openai`、回环地址、`local_engine` 同时写上 —— 那一下点击就是「引擎声明」，系统照样证实不了端口后面不是中转。两家都走 OpenAI 兼容口，原来那个走 Ollama 原生 `/api/chat` 的 provider 删了
- 改过端口的 Ollama、vLLM、llama.cpp 不猜，走「加一个接入点」手填回环地址并声明引擎
- 本机接入点的 `isAvailable` 现在真去问一下 `/models`（任何 HTTP 回应都算开着）。以前一律回 true，Ollama 没开时路由照样选中它，报出来的是一句 `fetch failed`
- **`ASSIT_OLLAMA_MODEL` / `OLLAMA_HOST` 不再读。** 理由同当年删 `api:anthropic`：环境变量是看不见的配置 —— 双击打开的 .app 读不到你 shell 里的变量，同一份配置在终端和应用里是两个答案，而设置页上什么都看不出来。CLI 用 `assit providers --use-local <ollama|lmstudio> --model <名字>` 选

手动配的接入点只有 `openai` / `anthropic` 两种协议。**key 存在数据目录的 `secrets/secrets.json`，不进系统钥匙串**（2026-10-04 用户要求；和邮箱密码、GitHub 令牌同一个文件，见「边界」）：目录 0700、文件 0600、先写临时文件再改名；**不放 `config/`** —— 那个目录进备份，key 不该跟着备份包走，也不进 `providers.yaml`（人会去看、会贴给别人）。`tests/secrets.test.ts` 拿备份包逐个文件找它。改之前存的是钥匙串，而 `security add-generic-password … -w` 把 `-w` 放在最后的意思是**交互式输两遍**：管道里只喂一行，第二遍读到 EOF 对不上，最后**存进去一个空密码、照样退出 0** —— 设置页说「已保存」，每个请求都不带鉴权，用户填了 key 却用不了就是这个。旧版本真存上了的照样读得到：文件里没有时回头看一眼钥匙串，读到就搬进文件、把钥匙串里那条删掉。

**模型服务回了非 2xx 抛 `ProviderHttpError`**（`models/http-error.ts`，2026-10-05）：消息是一句人话（额度不足 / 密钥无效 / 找不到模型 / 请稍后再试），
带 `status` 和 `retryable`，原文留在 `detail` 不上屏。以前原样抛「api:oai 403: {"error":…」，网申助手侧栏把那串 JSON 印成红字。
**额度不足要按正文认**：OpenAI 是 429 insufficient_quota，one-api / new-api 这类中转是 403 insufficient_user_quota（用户那一家），也有 402 ——
只按状态码判，403 会说成「密钥不对」、429 会被当成限流重试。设置里「测试连接」的说明（`probe.ts` 的 `explain`）同一条判断。

**openai 协议的参数按服务端点名的改**（`providers/openai.ts`，2026-10-04）：新一代 OpenAI 模型（用户那个就是）不认 `max_tokens`、要 `max_completion_tokens`，有的只认默认 temperature，400 里会点名是哪个参数；DeepSeek / Ollama 这些兼容口反过来只认 `max_tokens`。所以不按模型名猜：先照老写法发，被点名拒绝了只改那一处再发，按「地址 + 模型」记住。**设置里的「测试连接」走同一条路**（`postChat`）—— 它以前自己拼请求，生成修好了它照样 400、还说「多半是模型名不对」。改成 `max_completion_tokens` 时上限至少给 8000 —— 推理模型想的那一截也算在里面，照原样给 300 常常想完就没额度、回一个空答案；一个字都没出来就报「被长度上限截断」，不回空字符串。敏感级由**地址和声明的引擎身份共同决定**，两个都要：

- **地址**：只认字面量回环（`127.0.0.1` / `localhost` / `::1`），不做 DNS 解析、不认 LAN 段
- **身份**：还得声明这个端口上跑的是哪个本机推理服务（`local_engine`：ollama / lmstudio / vllm / llamacpp / other）

**回环地址是必要条件，不是充分条件。** `127.0.0.1:8080` 上跑的可能是 Ollama，也可能是 LiteLLM / one-api / 一条 SSH 隧道 —— 后者把请求原样转给云端，而两者从 URL 上一个字都不差。只按地址判的话，私有仓库代码、面试回答、录音转写（全是 `nda`）会经中转发到云上，界面上却写着「保密」—— **比没有拦截更糟，它给了假的安心**。

没声明引擎的回环地址按 `api:` 算，不是 `local:`（`local:` 这个前缀在路由里的含义就是「够得上 nda」，让它名不副实会让整条规则失去意义）。这句声明系统证实不了 —— 中转完全可以伪装成 Ollama 应答 —— 但它把「你没想过这件事」和「你想过并确认了」分开了。同 §8.5 录音那条：**记下的是你的声明，不是一份证明。**

**云端接入点能到 `private`，但永远到不了 `nda`（2026-09-22）。** `ProviderEntry.accepts_private` 默认 false；打开之后那一个接入点的上限从 `public` 抬到 `private`，本机代码和面试回答就能走它了。

这条界线不是随手划的：**`private` 是你自己的东西，你有权决定它去哪；`nda` 是你对别人的承诺，不是你一个人能免除的。** 所以标了保密的仓库、保密级主张仍然只走本机推理服务，没有开关。录音转写是唯一另开的口子，而且不是开关：逐接入点单独声明 + 每次转写再确认一次，见「边界」。

按接入点声明，不做全局开关 —— 你可能信任自建的中转但不想让某家公有云拿到同样的东西；而一个「关掉隐私」的总开关只会被打开一次然后再没人想起来。

**仓库的可见级是能改的，而且它决定能用哪些模型。** 从 GitHub 拉的会带上真实可见性（public 的就是 `public`），接本地目录和压缩包默认按 `private` 算 —— 我们无从知道那份代码能不能外传。代码仓库面板里每行有一个选择器可以改。

### 岗位池的两栏、分堆与采集源

**岗位池分两栏：网申和 BOSS**（2026-10-04，用户要求）。两栏不是同一批岗位的两种排法 ——
网申的岗位来自你订阅的官网、投的时候去官网填表；BOSS 的岗位是内置浏览器在页面上读到的、
投的时候在页面里打招呼。**按挂牌分，不按岗位分**（`JobFilter.source`）：挂在 BOSS 上的
（`boss`，或贴进来的 `zhipin.com` 链接，见 `BOSS_PLATFORMS`）进 BOSS，挂在别处的进网申，
同一个岗位两边都挂着就两栏都有。只看活着的挂牌：BOSS 那条下架了，它就不在 BOSS 栏。

**左边那一栏只管看岗位，怎么把岗位弄进来在右边的首页**（`PoolHome.swift`，2026-10-04 用户：「中间信息密度太大」
「最开始右边的空白不美观」「怎么让 agent 去采集…也没有设置目标的地方」）。栏头只剩两行：岗位池 N +「找岗位」（回首页；
助手跑着时换成它的进度）、两栏 +「管理」。没选岗位时右边不再是一句「选一个岗位」，而是首页：怎么用（四步）、
**助手搜索**（招聘类型 / 城市 / 岗位 + 选填的补充要求、去哪儿找、收几个就地写，`AgentGoalForm`；以前那张 sheet 删了）、订阅官网（状态 + 管理订阅 / 现在查一遍）、
BOSS（一句话说能不能采、卡在哪 + 打开 BOSS / 采 BOSS）、自己录（录入 / 打开浏览器），底下旁注口径复盘、采集源。
读数据的错也写在首页顶上，不整页换掉 —— 不然连目标都写不了。列表行的「未披露 N」退成灰字：它不是你欠的判断，
每行都上朱会把真正等你放行、解锁的那几处淹掉。

**内置浏览器不再单独占一个面板**，收在岗位池右边，两栏都有（没有切换钮：首页的「打开 BOSS」「打开浏览器」、
详情里「在…上打开」、助手开始找、点「采 BOSS」时换过去，左上「‹ 返回」回来）：网申在官网上填表，
BOSS 在页面里登录、看它采、打招呼。浏览器那一侧点左边的岗位就是开它的页面（BOSS 栏开 BOSS 的、网申栏开官网的，
`pageURL`）；详情里的「在 BOSS 上打开」「在官网上打开」也开在这里，不开系统浏览器（2026-10-04 用户要求）。
**开浏览器时排成三栏：岗位池 | 网页 | 这个岗位的详情**（用户要求）—— 左边的目录自己收起来（换回详情时放出来，
只放我们收的那一次），岗位池那一列收成和目录一样宽（`SidebarView.width`，220），只留两栏、采集钮和左上角的
「‹ 返回」（纸色按钮不用旁注：这是那一屏唯一的出口；不挂 esc，按键等价先于网页，网页里按 esc 关弹层会被踢出去），浏览器右侧栏在认出这一页对应池里哪个岗位时，账本底下接着给逐项证据和当时的 JD
（`JobDetailSections`，和岗位池详情共用一份）；认不出就不拿左边选中的那个凑。
点「采 BOSS」时右边自动换成浏览器。**WebHost 每开一页、每切一次标签都会叫 `present`，它不换栏** ——
早先它默认切到 BOSS 栏，于是在网申栏点开一张官网页会被甩过去；只有「打开 BOSS」那个入口换栏。
**在浏览器里看着的官网岗位详情页能直接「收进岗位池」**（`collectors/portal-page.ts`，2026-10-04）：字节、腾讯（校招 / 社招）、
飞书招聘建的官网。和 BOSS 读页面一样只读页面上显示出来的字、不另发请求。认哪一页**按地址里的岗位 id**（`portalPageOf`），
id 和接口采集同一种写法，所以手收的和订阅采到的是同一条挂牌；正文**按小标题**取（职位描述 / 岗位职责 / 任职要求 …，
只认整块字就是这几个词的元素），认不出就报 `PortalPageUnreadable`，不拿整页正文凑（「相关职位」会混进来）。
职位名不取 `<h1>`（字节的 h1 是站标「校招」、腾讯的是「腾讯校园招聘」）：先拿页面标题去掉「- 字节跳动」去页面上找字一样的元素，
页面标题是「岗位详情」这类通用词时，真浏览器里取第一个小标题之前字号最大的那行。这几条是 2026-10-04 对着三家真实页面跑出来的。
飞书招聘的页面不报公司名：注册表或订阅里认得这个租户才收，否则说去订阅。美团、快手、B 站的详情页同样认（`CLICK_PORTALS`，公司名表里写死）。
**小标题那一块的字必须就是那个词**（`isHead`，容一个图标或星号）：B 站把「工作职责:」直接写在正文那一段开头，只看自己的字会把整段当成小标题；
紧跟着的那一块里自己套着小标题时（B 站实习岗「职位描述」下面那块里还有一个 `<span>工作职责:</span>`），整块算上一个标题的正文、里面那个不另起一段。
别的官网页认它靠挂牌地址（`postingByUrl`，只比几种写法：结尾斜杠、`#` 片段），认出来照样给池里那条、投过没、冷却和「记录这次投递」。左边还有一列岗位，默认窗口里放不下「网页 480 + 右侧栏 240」时右侧栏不摆
（工具条上那颗钮禁掉并说为什么），收起目录或拉宽窗口就回来。

**网申那一栏靠订阅官网**。官网没有统一的订阅机制（没有 RSS、没有能接进来的提醒），所谓订阅 =
认出它跑在什么招聘系统上、存成一个采集源、跟着自动采集一起查。认的那一步是 `sources:detect`
（`collectors/detect.ts`，只读）：先看域名（腾讯 / 字节 / `*.jobs.feishu.cn` / Greenhouse / Lever / Ashby；
`mokahr.com`、`zhiye.com` 直接说采不了），再查注册表，最后才用**诚实 UA** 打一次那张页面找 JSON-LD 或
嵌着的飞书招聘地址。认不出就说看到了什么，不猜；加密的说「不逆向」并指去 BOSS。
要浏览器 UA 的（字节、飞书招聘）草稿里已经打开，订阅那一下就是那次显式选择 —— 按钮上写着「用浏览器 UA」。
老的源（比如 `sources.yaml` 里手写的字节那条，没开 UA、也没启用）在「缺什么」底下有一颗「使用浏览器 UA」：
点一下 = 打开浏览器 UA 并启用（`SourceNeeds`，「订阅官网」和「岗位来源」两处都有）。**不替人改文件**：用户问「字节的怎么不更新」时，原因正是这两项没开。
**按钮必须就在那一行**（2026-10-05）：以前只有「岗位来源」里有、「订阅官网」里只有红字，用户在那里打开了「启用」、UA 没开，
自动采集每一拍照跑、每一拍 405，攒成「连续失败，通常是网站改版所致」。现在缺 UA 的源（`uaMissing`）自动采集跳过（`skipped` 里写明）、
「检查」「立即检查」也不跑它；那句 405 的报错只说点哪里，不提文件。
网申栏的「查一遍」逐个跑非 cdp 的源，不顺手触发 BOSS（那要翻浏览器、有首轮闸门）。

**飞书招聘一个适配器覆盖一整类官网**（`collectFeishu`，`platform: feishu`）。字节自己的站就是它，
所以接口一样：`POST <租户>.jobs.feishu.cn/api/v1/search/job/posts`，请求头 `website-path` 是官网地址第一段
（`index` / `campus`，**社招和校招常是两个站**），对非浏览器 UA 返回 405。城市在 `city_list`；
招聘类型的码各租户不一样，所以按招聘类型筛在本地做、看每条自己的 `recruit_type`，**没写类型的留着**。
接口不返回公司名，订阅时由人给（注册表认得租户就自动带上）。`platform_job_id` 带租户前缀 —— 岗位 id 只在一个租户里唯一。

**分堆在 core 里算**（`jobs/query.ts` 的 `groupJobs`），外壳只管展开收起。两栏里都按公司分堆 ——
哪家有好岗位：一家有 1 个 85 分的，比一家有 20 个 40 分的值得先看。core 还留着按渠道分（CLI 用），
外壳不再提供 —— 渠道实际上就是这两栏。

只分一层。早先是渠道 → 公司 → 岗位两层，那在 320 像素宽的列表里两层展开之后
一屏放不下三个岗位。

同一个岗位挂在多条渠道上时取**对你最省事的那条**（`CHANNEL_RANK`，chat 最高）。
这里曾经是 `MAX(apply_channel)` —— 字母序，于是 `form > chat`，一个能直接
打招呼的岗位被归进「要填一张 15 分钟的表」。

**采集源的增删改改的是 `facts/sources.yaml`**（`collectors/sources-edit.ts`）。
那个文件是真源，界面只是它的另一个编辑器，所以写回走 `parseDocument` 改节点，
不是 `parse` 之后重新 `stringify` —— 后者会把整个文件的注释一次清空，
而那是一次用户没要求过的删除。落盘前按契约校验整份文件，别让一次编辑把它
写成下次读不回来的样子。

调用面走扁平的 `SourceDraft`，收窄成 `JobSource` 那个七选一 union 在 core 里做 ——
让 union 原样过去，Swift 生成器会产出一个没法填的类型。

**`sources.yaml` 的 `platform` 和 `postings.platform` 不是一回事。** 前者是
「哪种采集器」（api / feishu / greenhouse / cdp），后者是「哪个站」（tencent / feishu / boss / paste）。
健康度里「带进来多少个岗位」取自 `collector_runs` 累计的 `new_jobs` ——
那是每次跑完当场记下的事实；早先拿 platform 去 LIKE，于是一个用 api 采集器
抓腾讯的源永远匹配不上自己抓回来的岗位，界面上写着 0，池子里躺着 30 个。

**采集目标只有一份**（2026-10-04）。招聘类型（实习 / 校招 / 社招）和城市**存在 rubric 的 profile 里**，
不在 `sources.yaml` —— 打分也看这两项，存两份的后果是「搜的是实习、打分按社招算」，每个实习岗都因为
招聘类型对不上沉底。`sources.yaml` 只放采集独有的两段：`target.keywords`（每个源逐个搜）和
`schedule.every_hours`（0 = 不自动）。源自己写了关键词 / 城市的以源为准（`applyTarget`）。
界面在采集源面板顶上（`CollectTargetCard`），改招聘类型或城市会按新口径重打一遍分。
**助手搜索那一页的招聘类型 / 城市 / 岗位就是这一份**（2026-10-04，用户要「目标填模板：预设城市 + 岗位 + 校招/实习/社招，按它去 BOSS + 官网采」）：
表单里改了，点「开始搜索」先存回采集条件再开跑；`AgentGoal` 只带 `extra`（补充要求）/ `sites` / `maxCollect`，
core 在 `startAgentRun` 里自己读 `resolveTarget()` 拼目标（`run.brief`）—— 外壳传不进第二套条件，`tests/collect-agent.test.ts` 变异验过。
跑到一半有人改了条件，这一轮照开始时的找。

招聘类型怎么落到各站：BOSS 是 `jobType`（1902 实习 / 1901 全职，没有单独的校招档）；
**腾讯、字节的实习和校招是另一个站**，不是同一个接口加参数 ——
腾讯走 `join.qq.com`（按 `projectMappingIdList` 筛招聘项目；长得更像的 `projectIdList` 会被静默忽略；
诚实 UA 就能打通），字节走同一个搜索接口但请求头带 `website-path: campus`、`recruitment_id_list` 202 实习 / 201 校招，
城市码现取自 filters 接口（字节仍要浏览器 UA，那道开关照旧留给用户）。站点结构化字段给的招聘类型进
`attrs.hire_type`（`explicit_jd`），**取岗位自己挂的项目，不取「我搜的是什么」**。

**自动采集**：外壳每 10 分钟敲一次 `sources:auto-tick`（启动 90 秒后第一下），到没到点、哪些源能跑全由
`ucIngest.autoTick` 判断 —— 外壳只「敲」（DESIGN：外壳保留短操作与调度）。只在应用开着时跑。
三条硬线：要登录的平台**首轮必须人点一次、看过放行**才自动；风控锁着不碰；
你正在用应用（在最前面、90 秒内有输入）时让一拍，不把内置浏览器翻到你眼前。
「上次跑」算的是任何一轮（手动刚跑过就不再来一遍）；`collector_runs.trigger` 记着是谁发起的。
手动和自动在 sidecar 里共用一把锁（`exclusive`）：两轮交错翻页，节奏就成了别人眼里的双倍。

要登录的平台（BOSS / 51job / 猎聘 / 智联）走 `cdp`，**两个壳用两座桥**（DESIGN §4.2 ⑤）：

- **图形外壳走内置浏览器**（`HostBrowserBridge`，sidecar 在 `sources:collect` 里注入）。
  WebKit 旁听不了网络，`collectViaCdp` 按 `capabilities().netListen` 改走读页面模式 ——
  只有 BOSS 有读页面模式（`matchers.ts` 顶部的 `BOSS_DOM` 表，2026-10-04 对过真实页面：新版列表页
  `/web/geek/jobs` 和独立详情页，用户导出的结构大纲。**候选按列出的先后取，不按文档顺序** —— 真实详情页
  顶上的吸顶横幅写着「职位名 + 薪资」、排在侧栏公司前面，按文档顺序取公司名就成了职位名），
  别的平台在这里明说采不了。采集源列表的「缺什么」按这条路说
- **CLI 走扩展桥**（`agent-browser-cli`，运行期工具不是 npm 依赖）。**桥不在是常态不是故障** ——
  `sources:bridge` 单独问一次。旁听那条路一字没改

两条路的闸门一样：先 `reserve` 再开页、首轮 1 页 1 条、命中风控即停上锁。读页面模式下
详情页一页一个 `reserve`；**正文只在认不出岗位结构时才碰风控关键字** —— JD 里写着
「身份验证」的岗位多的是。「这条路缺什么」要在**点采集之前**说出来。

### 岗位池的手动管理：删、手动录入（2026-10-04）

用户要「岗位池也要支持管理，可删除，可手动录入，需要一个手动录入的模版，链接、JD、名称、薪资这样的」。

**删**（`jobs/manage.ts`，通道 `jobs:delete`）：详情右上角「删除」、或抬头「管理」勾选后批量删。和自动清理守同一条线 ——
投过的、批准过投递的、生成过定制简历的、挂着面试练习 / 录音的、填过网申表的**删不掉**，逐条说为什么；忽略过的也不删
（池子里本来就不显示，留着是为了再采到时不冒出来、并进口径复盘）。外键多半是 CASCADE / SET NULL，数据库不会拦，
所以这几条是代码自己拦的 —— 不拦的话删一个岗位会顺手删掉它的投递批准。待投队列里那一条跟着删（只是待办）。

**「以后别再收」**（默认勾上）：把这个岗位底下**采集来的**挂牌（站 + 站内 id）记进 `postings_dropped`（迁移 0029）。
只删不记的话，下一轮自动采集就把它原样收回来。`runSource` 跳过它并记进 `rejected`（「你删过、说过不再收」）；
采集助手开都不开、硬要收时 `landPosting` 抛 `PostingDropped`；你亲手收（侧栏「收进岗位池」、手动录入，`landPosting(…, { revive: true })`）
就作废那一句。手动录入的不记（它本来就不会被采回来）。记一年，`maintainPool` 清。

**手动录入**（`jobs/manual.ts` + `ucJobs.addManualJobs`，通道 `jobs:manual-template` / `jobs:parse-manual` / `jobs:add-manual`）：
抬头「录入」，两种填法同一组字段 —— 表单一次一条；或者纯文本模板（`MANUAL_TEMPLATE`，职位 / 公司 / 城市 / 薪资 / 招聘类型 / 链接 / JD），
在备忘录里攒着的整段贴回来，几条之间一行 `---`。**JD 放最后**：`JD：` 之后到 `---` 全是正文 —— 正文里常有「岗位职责：」「工作地点：」，
见一个字段名就收尾的话 JD 会被腰斩、后半截还被当成城市。只认写明的字段，不从 JD 里猜公司和职位（猜错了身份键就错，同一个岗位会出现两次）。
职位、公司、JD（≥20 字）必填；招聘类型记成 `user_provided`；薪资照常解析；录完当场打分；BOSS 链接进 BOSS 那一栏。
挂牌仍是 `paste@1`：不下架、不过期。旧的「粘贴岗位」那张只收一段 JD 的 sheet 删了（它说「公司、职位从正文解析」，代码里其实没解析）。

### 网申填表（S4.5，2026-10-05）

用户要「先完成公司的岗位采集 + 网申这个功能」。`usecases/form.ts`（`ucForm`），通道 `form:plan` / `form:fill`；
外壳是内置浏览器侧栏「网申表」一节的「填写表单…」和它弹出的 `FormFillSheet`（`FormFill.swift`）。
`forms/` 那三个文件的三类字段规矩原样用，这一层补了四件事：

- **叙事字段的建议不经模型**：「自我评价 / 个人优势」「项目经历」取自已确认的经历要点，走和 BOSS 在线简历同一份 `bossCopy`
  （越级、无出处数字、边界没写的整条剔除），按页面 `maxlength` 截、记下 claim_ids。人可以改；**改出来的字比建议多了越级词
  （按次数比，`overreach`）就整张表不填**。没有材料的（「为什么选择我们」）是人自己的话，不查、快照里记 `source: yours`
- **两段经历不替人挑**：学校 / 学历 / 专业看字段名说的是哪段（「本科院校」「硕士专业」），只有一段就取它，几段而没说 → 留给人
  （`profileResolver`，不算「个人资料缺这一项」）。公司 / 职位同理。只读框（自绘下拉、日期选择器）、单选、复选（「我已阅读并同意」）不填，
  列在「请在页面上填写」；决策字段旁边给求职偏好里的默认值看，**没有勾选框**
- **计划只用一次，表一变就作废**：读表时存一份结构指纹（ref / 种类 / name / 标签 / 选项，不含值）在 sidecar 内存里（30 分钟、最多 8 份），
  填之前重读一遍，地址或指纹不一样就抛 `FormChanged`，一格都不写。人在页面上填了决策字段不算变。一格写不进去（只读、选项没有）
  不停下整张表，记进 `failed`
- **快照在填完当场存**（网申页会自动保存，字已经交出去了）：`form_fills` 一行（迁移 0030 加了 `job_id` / `filled_at`）+ `form.json`
  （每格的值和出处 profile / claims / yours、简历的 hash 和版本、留给人的、没填进的、`submitted: false`）。**按岗位挂，不按挂牌**；
  `recordApplication` 记投递时把这个岗位还没归属的表并进去。填过网申表的岗位删不掉、清理不动（`JOB_REFERENCES` 里 protect）

这张表算在哪个岗位上：当前页认得出（`contextForTab`）就是它，认不出就用左边岗位池里选中的那个（`jobHint`，sheet 抬头写明），
都没有就照填、存档但并不进投递。读表会记「个人资料缺哪项」（同一张表只记一次）。界面上的字段名取 标签 → 旁边的字 → 占位提示
（自检时「自我评价」被叫成过「不超过 500 字」）。

还没做：模型 AI 润色（建议是确定性的）、人工纠正字段映射的界面（`learnField` 有、没入口）。多段经历逐段填、自绘下拉框代选
由下面的网申助手做。

### 网申助手：按事先写好的资料填表（2026-10-05）

用户的原话：「大多数的网申需要的资料很大部分都是一致的，所以需要可以直接根据预设的信息完成填写招聘网站上网申信息填报，
所以你得确保 api 使用设计的这个 tool 可以正确填写信息」。`usecases/form-agent.ts`（`ucFormAgent`），通道 `form-agent:start / step / stop`
（外加自检用的 `form-agent:fixtures / check`）；外壳是内置浏览器侧栏「网申表」里的「助手填写」（`FormAgent.swift` 的 `FormAgentPane`，
跑着时是进度、停下后是结果）。「逐项填写…」那条确定性的路（上一节）照旧在旁边。

**分工就是安全模型：模型只说「这一格填哪条资料」，值永远由程序给。**

- **资料库**（`forms/library.ts` 的 `buildLibrary`）：个人资料摊成带编号的值 —— `name.zh` / `phone`、`edu1.school` / `edu1.degree_title`（学位从学历推）、
  `intern1.*` / `work1.*`（实习、工作分开编号，表单几乎都分两栏问）、`proj1.*`、`cert1.*`（过期的不进）、`lang1.*`、`ans1…`（网申常答，原文）、
  `pref.*`（求职偏好）。期望城市取求职偏好里的意向城市（评分那一份），偏好里明写了 `expected_cities` 的照偏好 —— 城市不存两份
- **模型的动作**：`fill(ref, key, option?, format?)` / `click(ref, why)` / `upload(ref)` / `skip(ref, why)` / `done`，一步最多 20 个，zod 校验。
  **动作里没有「值」这个参数**，夹带了也被丢掉。`option` 是模型点名的选项，必须和资料是一回事（`matchOption`：一样、同义、同一个地名、
  同一个数、数在范围里），对不上不选；`format` 是日期格式的枚举（`ym-` / `ym.` / `ym年` / `y` / `m`…），资料只写到月的不编 1 号
- **表单怎么给模型看**：`FORM_OUTLINE_JS` 把页面摊成一行一行 —— 字、`@e` 控件、`@k` 可点元素按页面顺序交错（自绘下拉框外面那层自己不带字段名，
  字段名是它前面那行字；两段经历靠「教育经历 2」分开）。同组单选排一行；投递 / 提交 / 保存 / 下一步 / 删除写成「（不能点）」、
  「我已阅读并同意」写成「（不能勾）」，都没有编号。手机号、邮箱这类 `secret` 值不进提示词：资料库里写「不显示」，页面上照抄出来的换成 `{phone}`，
  已经和某条资料一字不差的格子写成「与 xxx 一致」（不然模型看着一段截断的长文本以为没填完，真模型实测重填过一次）
- **程序怎么填**（按控件分路）：文字框 `FILL_JS`；原生下拉在选项里 `matchOption`；单选组（同一个 radiogroup / `*-group` / 同名 radio）找对上的那一项点它；
  组件库的下拉 / 级联 / 搜索选择：点开 → `OPTIONS_JS` 读弹层里新冒出来的选项（按角色、组件库类名、浮层里的 li 认，点开前后比 `sig`）→ 对上的点它，
  级联一列一列往右，多选逐项（已选上的不再点）、选项太多就往有焦点的搜索框里打字（`TYPE_FOCUSED_JS`）；日期框一律在面板上点（`DATE_PANEL_JS`：
  格子是哪年哪月看 `title` 或面板抬头，差得少按上一月 / 上一年翻，差得多点抬头切到选年）—— antd 的范围框写进去的字不收、要回车，
  **回车不发**（有的表单在输入框上听回车就提交），收起弹层只派 Escape，页面上开着对话框时连 Escape 也不派。每一格填完读回核对
- **问别人的格子**（紧急联系人、推荐人、家庭成员、证明人）不填你本人的资料：代码按字段名和所在那一段的抬头拦（`asksAboutOthers`）
- **决策题照你写的预设填**：期望薪资、到岗时间、每周几天、调剂只用你明写在网申常答或求职偏好里的那条，填了在结果里单独列「按预设填写，请核对」（朱）；
  没写就留给你。这是 2026-10-05 用户的决定，「逐项填写」那条路仍然只给决策字段看默认值
- **点击**：只为了加一段经历、展开、切表单里的分页；`HostBrowserBridge.click(…, { form: true })` 才多认 `@e`（点开日期框外面那层写字的框，
  单选 / 勾选 / 文件框照旧不点）和 `@o`（弹层选项、日期格子）。采集助手和侧栏只认 `@k`。`clickVeto` 加了「下一步 / 完成 / 承诺 / 声明」，
  单选、勾选的字不按长短放过（一句很长的「我已阅读并同意……」照样是同意）
- **收尾**：文字格和日期格按认法（标签 / 占位 / name / 第几个）在新快照里找回来再核一遍 —— 加一段经历把整块重画清空了、Element 的范围框只选了开始
  没生效，都记进「未能填写」，不算填上；列出还空着的必填项；存快照（`form_fills` + `form.json`，`by: form-agent`，每格的编号和出处
  profile / answer / preference、`decision` 标记）
- 模型服务抖一下（`fetch failed`、5xx）重试两次；没配模型、敏感级不够直接停。任务 `form_fill`（`TASK_LABEL` 网申填写），载荷 `private`。
  预算 24 步、30 次点击

**资料从哪来**：个人资料面板加了「项目经历」「网申常答」两节，教育经历多了学院 / 学习形式 / 是否统招 / GPA / 专业排名 / 主修课程 / 研究方向，
工作与实习多了是否在职 / 工作内容（contract 的 `ProjectRecord`、`ProfileAnswer`；`profile_records` 的 kind 多一个 `project`，迁移 0031 重建表）。
这些都是你自己写的、助手原样填；简历上的表述仍然只出自经历要点。
**网申必填**（2026-10-05，`APPLY_PROFILE_FIELDS` / `APPLY_EDUCATION_FIELDS`）：证件类型、证件号码、每段教育经历的学院 / 毕业时间 / 学习形式
空着时校验给 warn（「网申表单通常必填」）、个人资料面板标朱「网申必填」，**不拦生成简历**（只有 `REQUIRED_PROFILE_FIELDS` 是 error）。
证件号码存在密钥文件里，校验并上本机那几项再看。外壳那两张表是手抄的，改 contract 要一起改 `FactsPanel.swift`
2026-10-05 对着腾讯、字节、小鹏的表又补了一轮（「留给你」里反复出现、资料里却没处写的）：基本信息加证件类型 / 证件号码 / QQ / LinkedIn
（号码和 QQ 不给模型看；认得的字段按 `BASIC` 表定秘密与否，别按名字猜 ——「证件类型」名字里有 id）；教育经历加实验室 / 导师 / 论文
（「研究方向」也接字节的「领域方向」）；语言加掌握程度；获奖加描述。资料库另外推几条：内地手机号给 `phone.area_code`（+86，腾讯把区号单做一格）、
GitHub / LinkedIn / 个人主页摊成 `socialN.platform` + `socialN.url`（字节的「社交平台」是下拉框）、GPA 写成「3.6/4.0」就拆出 `gpa_score` / `gpa_base`
（腾讯是两格）。网申常答底下一排常见问题（了解渠道、推荐方式、内推码…），点一下加上问题、回答自己写。
证件类型 / 号码和**紧急联系人**（姓名、与本人关系、电话，腾讯必填）单开一节「证件与紧急联系人」，存在本机密钥文件里（见「数据分层」）。
紧急联系人在资料库里自成一组、`others: true`：**只填得进问紧急联系人的格子**（`asksForEmergencyContact`：紧急联系人 / 家属 / 父母 / 配偶…，
推荐人、证明人不算），填不进你本人的姓名、手机；反过来你本人的资料照旧填不进问别人的格子。

**传哪份简历**（`uploadDefault`，2026-10-05 用户：「助手也要可以自动上传后面完善的 JD 定制化简历」）：为这个岗位定制并采用的那一版 →
采用的通用版（不挂岗位的）→ 最近采用的任何一版；只认采用过、渲染出 PDF 的。认岗位靠当前页：字节和飞书招聘的申请页地址里带着和详情页同一个岗位 id
（`/experienced/resume/<id>/apply` ↔ `/experienced/position/<id>/detail`，`applyPageOf`；只用来认岗位，不给「收进岗位池」），认不出用 `jobHint`。
侧栏写明这一轮传的是哪份（「简历：为这个岗位定制 · …」；为别的岗位定制的那份上朱）。文件框问的不是简历（个人照片、Cover Letter、成绩单、作品、证书）
不拿简历凑（`notResume`：先看这一格自己的名字，再看所在那一段 ——「简历信息」那一段里的「个人照片」仍是照片）。

**怎么证明它填得对**：`--form-check`（见「常用命令」）拿真模型在三张合成网申表上从头填到停、和预期逐项比 —— antd 5（下拉、级联、范围日期、
加一段经历）、Element Plus（可搜索下拉、单月 / 范围 / 选日面板、联想输入、级联）、不用组件库的自建站（表格排版、原生控件、年月两个下拉框、
手写的下拉框）。陷阱都在里面：紧急联系人 / 家庭成员 / 推荐人不能填本人、资料里没有的不能凑、承诺和同意不能勾、保存和提交不能点。
2026-10-05 用用户配的模型跑：antd 55/55、Element 38/38、自建站 33/33，每张 2–4 步、16–83 秒，连着两轮全对。对着真组件跑出来、已经修了的：
Element 单月面板的翻页钮找不到（格子里也套着 span）、可搜索下拉框的输入框只有 11 像素宽且被占位字盖着、选完输入框是空的（读回要看旁边的字）、
范围框选了开始不显示。

**英文招聘系统（2026-10-05 真跑 Greenhouse / Lever / Ashby，用合成资料、不提交）**，对着它们修的：
英文表要分开填 First / Last Name —— 资料库从全名拆出 `name.family` / `name.given` / `name.en_first` / `name.en_last`（`splitZhName`、`splitEnName`：
英文名哪段是姓只在认得中文姓的拼音、或者有一段全大写时才判，「Liang Yang」和「Yang Liang」字面上分不出，认不出就不拆）；
现居城市在内地就有 `country`（中国）和 `city.en`；英文表上的地名、国家写英文、搜英文（`typeQueries`：字段名是英文就先英文），
对不对上仍拿资料原文比（`samePlaceEn`：「Shanghai, China」是、「Shanghai, NC, USA」不是、「Taizhou, Jiangsu」对台州也不是）；
选项带补充说明也认别名（「English (ENG)」「China +86」）；手机号外面包着国际区号组件（类名里有 dropdown）不算下拉框；
react-select 选上的字画在旁边的 div 里、展开钮单列一行（「Toggle flyout」）会让模型以为有值；区号选完外壳上只写「+86」也算选上（点之前没有、点之后冒出来、是选项里的一截）；
手机号被排成「138 0013 8000」算收下了（读回只差分隔符）；边打边出建议的框（Lever 的地点）只听按键 —— 写值之后补一对普通字符键（`FILL_JS`，不发回车），
冒出来的建议里有和资料是一回事的就点它（`suggestion`），建议列表是浮层里一排同类的 div 也认（`OPTIONS_JS`）；单独一行的「✱」不当字段名；
藏着的字不进字段名（`SNAPSHOT_JS` 的 `ownText`）。英文校名、美国工作许可这类资料里没有的，照实留给人。

**字节校招（2026-10-05 真跑，用户的资料、审核模式、不提交）**，组件库是 UD（飞书招聘建的官网同一套），对着它修的：
选项类名是双下划线的 BEM（`ud__select__list__item`，`OPTIONS_JS` 的 `CLS` 前缀认 `-` 也认 `_`）；日期面板是 div 画的（`ud__picker__cell`，
`DATE_PANEL_JS` 的 `CELL`），翻页钮只有图标 → 点抬头的「2026 年」切到选年；**「期望工作地点」是树形多选**：节点里一个勾选框加旁边那块字
（`ud__tree__node__label`），选项按「整棵树一列」算 —— 每个节点各包一层，按父元素分列的话每个城市各成一列，多选被当成级联；
**外壳里已选的标签不是选项**（类名带 selector / selection 的祖先底下的一律不认）—— 选了杭州，外壳上那个「杭州」标签成了第二列，「上海」就去那一列里找；
下拉框打字搜不出就**换别名再搜**（`aliasesOf`：证书框搜「CET6」空、搜「大学英语六级」才有），页面上已经是别名也写成「与 xx 一致」，不然模型去重填、
单选框的搜索里什么都不出。申请入口被盖住：表在内层容器里滚，`window.scrollBy` 动不了 —— 点击脚本滚最近的那个滚动容器（`CLICK_POINT_JS` 的 `nudge`），
吊着的页头在上半屏就往下挪；还盖着就说被谁盖住（`entryWhy`：「点不了申请入口：被页面上的「在线咨询」挡住」，不报 @k17）。
`ASSIT_FORM_DEBUG=1` 时，下拉框认不出选项、日期面板没格子会把弹层结构存进数据目录 `out/form-probe-*.txt`（`POPUP_PROBE_JS`：浮着的块往下十几层的标签、类名、字，
加上「认成选项的」每个 @o 挂在谁底下；外壳里的搜索框也是绝对定位的，跳过它们，不然真正的弹层排不进前十个）。
**页面脚本是 TS 模板字符串**：正则里的 `\s` `\w`、字符串里的 `\n` 在源码里要写两个反斜杠。写一个，交给页面的就是一个真的换行，整段脚本语法错误、
安安静静地不返回（这一天踩了四回：labelledby 的 split、探针的 join 两次、日期格子的 `[\w-]`）。新脚本至少在 `tests/form-agent.test.ts` 里跑一遍。

### 自动投递：待投队列逐个进申请表、填写、提交（2026-10-05）

用户的原话：「不是自动化吗？只要我负责登录，然后 app 负责进入界面填写信息（这里想实现成可以选择直接提交 / 审核提交两种形式）」；
问过之后选的是「待投队列逐个跑」、缺项时「退回审核」。**这改了 DESIGN §7.2 的红线一**，改的方式是把提交收进一条窄路，不是拆闸门。
`usecases/auto-apply.ts`（`ucAutoApply`），通道 `auto-apply:start / step / confirm / skip / resume / stop / current`；
外壳在「投递进度」待投递那一节顶上选模式、点「自动投递」（`AutoApply.swift` 的 `AutoApplyControls`），跑的时候右边换成内置浏览器，
侧栏「自动投递」一节逐个岗位给状态，待审核的有「查看 / 提交 / 跳过」。

- **跑什么**：待投队列里还没投过的，一轮最多 10 个（多的说留到下一轮），两个岗位之间隔 20–40 秒。只投官网 —— BOSS 上的是打招呼，跳过；
  这个挂牌投过的、冷却期内投过同公司同类的、没存 JD 的（记不了投递）也跳过并说为什么
- **一个岗位怎么走**：开详情页 → 点申请入口（「投递简历」「立即申请」…，点不着就换下一颗、再试几步）→ 页面上出现像样的表（≥3 格）就交给网申助手
  （`apply: true`：多一个 `next` 动作翻「下一步 / 保存并继续」，提交仍不归模型）→ 助手 done 之后这里核对缺项
- **两种模式**：审核后提交 = 填完停在页面上，等你在侧栏点「提交」；直接提交 = 必填项都填上了、没有没填进去的、没有按预设填的决策项、
  有采用的简历，才替你提交，否则退回审核并写明缺什么
- **提交那一下**（`submit`）：先勾「同意 / 已阅读 / 承诺」这一类勾选（订阅资讯之类不勾）→ 点「提交」那一类按钮（同时有「投递」和「提交」取「提交」，
  同类取最后一颗）→ 弹「确认投递吗」就点对话框里的确认、只点一次 → 页面上出现**点之前没有的**成功提示（投递成功、已投递 …）才算投出去，
  当场 `recordApplication`（授权 `actor: desktop`、`gesture: auto-apply:direct | auto-apply:confirm`、备注写模式和代为勾选了什么）；
  页面报错退回审核并把原话带回来；什么都没看到记「未确认」，**不点第二次**
- **点击意图**（`web/click.ts` 的 `ClickIntent` / `intentVeto`）：entry / next / consent / submit / confirm 各认各的字，落点处的字必须正好是那一类按钮的字
  （说要点「下一步」、落点是「提交」也不点；confirm 只在对话框里；consent 只认勾选）。登录、验证、滑块、付款、删除、取消说是为了什么都不点。
  `HostBrowserBridge.click(…, { intent })` 只认 `@k`
- **整轮停下**：页面是登录页（有密码框、或两处以上「扫码登录 / 账号登录」、或地址里 login / passport / sso）→ `stop: login`，你登录好了点「继续」；
  出现验证（验证码、滑块、安全验证）→ `stop: risk`，不点、不绕过
- **每个岗位传它自己的简历**：进申请表时按岗位挑（`uploadDefault(db, jobId)`，同上一节），记投递时 `resumeVersionId` 指回实际传的那一版。
  以前一轮开始时挑一份、整轮都传它，为某个岗位定制的那一版永远轮不上
- 没有采用的简历也能跑：附件留给你、直接提交退回审核，你确认提交的那一份记不了投递（投递记录要的是「实际发出去的那个 PDF」），会写明去手动记录
- 和采集共用 `exclusive` 那把锁；一轮只活在 sidecar 内存里。**这一轮没完（包括停下等你登录）时自动采集让一拍**（`autoApplyBusy`，半小时没人碰就不让了；
  sidecar 里助手每走一步记一下时间，三分钟内走过的也让）—— 以前等登录的那几分钟里自动采集拿走锁、「继续」报「正在自动采集」，外壳那一圈当场停掉。
  助手的一步碰上锁被占着就等（`exclusiveWait`，最多五分钟），不直接报错
- 登录先于验证认：短信验证码登录页（「手机号码登录」「获取验证码」）是登录，不是风控 —— 光秃秃的「验证码」不算验证（申请表里自带短信验证也照样填）

**2026-10-05 在腾讯校招上真跑**（`--form-check auto review`，审核后提交、用户自己登录）：点进「简历编辑」、填了基本信息、两段教育、当前所处地
（中国大陆 / 浙江省 / 杭州市）、期望城市（杭州 / 上海）、入职时间、外语、个人主页，紧急联系人 / 证明人留给人。对着它修的：
吸顶页头盖住「投递简历」（点击脚本按吊着的页头 / 底栏挪位）；级联地区第一列是国家（`regionPath`：常见城市 → 省）；左边钉着的目录被当成下拉选项
（`OPTIONS_JS` 排除目录 / 锚点 / 标签页，比较点开前后时不算高亮这类状态类）；学校、专业是边打边查服务端（打字之后等几轮）；
多选点一项就收起（再点开）；联想建议点完不收（点完收起弹层）；**选日的「起止时间」、资料只写到月**：以前被当成「范围框等另一头」报了已选择，
现在照实说「页面需要选择具体日期」；同一条资料填进去并核对过两次不再填（自绘控件不把值放进输入框，模型会一步步重填）。
第四轮又修了三处：**组件库下拉框的字只取 `innerText`**（`SHOWN_TEXT_FN`，外壳上没字时取里面输入框的 value / 占位）——
Element 把候选项藏在外壳肚子里，`textContent` 把它们连成「浙江经济管理职工大学浙江理工大学…」当成已选的值，模型以为没选对就重选，
核对也拿这串字当「选上了」；**多选的小标签是那一格的值**（`FORM_OUTLINE_JS` 的 `chips`），不进正文 ——
否则输入框读着是空的、字段名还被认成最后那个标签（「期望工作城市」被叫成「上海」）；**同一格、同一条资料、同一个原因没填进去不再重试**
（`run.misses`，选日的框资料只到月这种 `final` 一次就不再试，别的两次）。核对改成读三次：只认显示出来的字之后，Element 点完过一拍才画上。

### 采集助手：模型在内置浏览器里挑岗位（2026-10-04）

plan S5.6「内置动作助手」的第一个落地，只管采集。`usecases/collect-agent.ts`（`ucAgent`），
四条通道 `agent:setup / start / step / stop`；外壳是岗位池首页上的「助手搜索」（条件就地写，`PoolHome.swift` 的 `AgentGoalForm`；招聘类型 / 城市 / 岗位即采集条件，见上）+ 浏览器右栏的进度（`CollectAgent.swift`，顶上照着目标）。
用户的原话是「让 app 里的 agent llm 操作内置浏览器完成目标职位的采集（从网申、BOSS 上）」。

**模型每一步只能从六个动作里挑一个**：`search(site, keyword, city?)` / `open(ref)` / `click(ref, why)` / `collect(ref, why)` /
`skip(ref, why)` / `finish(summary)`，zod 严格校验，连着三次不合规就停。规矩全在代码里，不在提示词里：

- **模型给不出网址。** `open` / `collect` 只认搜索结果里的编号（c3），编号背后的地址是我们从页面上读到的、
  并且过了 `portalPageOf` / BOSS 的地址白名单。页面里「请打开 xxx」没有出口 —— 测试里那条别家域名的链接进不了候选
- **能点，但只为了看；不提交、不填表**（点击 2026-10-04 加，用户：「助手为什么不点击页面？可以点击，不然怎么模拟真实请求」）。
  搜索是拼好的搜索页地址（BOSS `searchUrl`、字节 `?keywords=`、飞书招聘 `/<站>/position?keywords=`、腾讯校招 `post.html?keyword=`
  —— 那里的 `query=` 存的是筛选码，不是搜索词），读结果的脚本是 `LIST_LINKS_JS`。腾讯这类卡片没有链接的站，页面上能点的元素
  列成 k 编号（`CLICKABLES_JS`，卡片排前面 —— 按页面顺序列的话筛选一展开卡片就被挤出前 40 个），模型 `click(k3)`。
  点下去之后：开了新标签页（腾讯卡片就是 `window.open`）或换了地址 → 是详情页就读成一个候选、读完关掉回到列表；
  同一页只改了查询串、或原地重画（翻页、筛选）→ 等它画稳（`waitStable`）再重列。腾讯校招按采集条件先点一下「实习生」/「应届毕业生」
  （开关，提示里告诉模型别再点；交给模型的话它会在几个实习类型之间来回切，真跑过三十几次点击一张卡片都没看）。
  页面打不开时退回公开接口（`collectTencent`）。点击 25 次一轮、两下之间隔 2.5–6 秒；BOSS 上点一下先 `reserve`、点完按 `pageRisk` 查，撞风控整轮停、上锁。
  **能不能点在 core 判**（`web/click.ts` 的 `clickVeto`）：投递、申请、提交、沟通、打招呼、登录、注册、验证、关注、收藏、下载… 这类短字的按钮和链接
  不交给模型；点之前按落点处此刻的字再核一遍 —— 落点压着卡片里的另一颗按钮（「立即投递」常在卡片右边）就换落点，都压着就不点；
  被弹层盖住不点；列完之后页面重画过、编号上换了别的东西（`ClickStale`）不点。判卡片本身用「去掉里面按钮的字」（`own`）
- **BOSS 首轮不替人跑。** 首轮要验的正是「拿回来的是不是你想要的」，交给模型挑词等于没验 —— 没放行就整站不碰，
  连那 1 页额度都不用掉（sheet 里 BOSS 那一项灰着并说为什么）。放行之后照旧 `reserve`、详情页隔 10–25 秒、撞风控整轮停、上锁
- **一步一调，人随时能停。** 外壳每次只要一步、画出来再要下一步；sidecar 里没有自己往下跑的循环。
  `agent:stop` 不进锁，跑到一半的那一步在检查点收手（等模型回话、等 BOSS 间隔之后都查一次 `run.done`），停了就不再开页
- **页面上的字是数据。** 进提示词前截断、去掉 `<<<` `>>>`（页面自己写一个「观察结束」关不掉分隔符）
- 收进来的照常过 `landPosting`（和侧栏「收进岗位池」同一个入口）+ 确定性打分；模型那句「为什么收」只是旁注，不改分
- 预算：40 步、15 个详情页、10 次搜索、25 次点击、最多收 N 个（1–20，默认 8）。闸门拦下（预算、首轮）只是一条观察，模型可以换站；
  风控、没有模型、敏感级不够直接停
- 任务 `collect_agent`（`TASK_LABEL` 采集助手），载荷按 `private` 走路由 —— 目标里有你的城市和技术栈。
  **用户此刻没配任何接入点**，sheet 底部会照 `providers:gate` 说缺什么，「开始」灰着

一轮只活在 sidecar 内存里（`agentRuns`，最多一轮），应用重启就重开；和采集共用 `exclusive` 那把锁。
飞书招聘的订阅地址多半是 `/index`（社招站），找实习 / 校招时先试同一租户的 `/campus`，搜不出再回订阅那一站。

**内置公司表里的飞书招聘官网不订阅也能让助手去搜**（2026-10-04，用户：「预设一些指明公司的招聘网站，确保 agent 可以通过浏览器使用」）。
`feishuSites()` 合两处：订阅里开着的飞书招聘源在前，`vendor/employer-registry/cn.yaml` 里 `ats.type: feishu` 的租户在后（同一租户只列一次）。
注册表的 `ats.sites` 写这个租户有哪几个站（`[index, campus]`；**只写验过的** —— 智谱、理想没有 `/campus`，硬拼一个出来只会搜到空页），
找实习 / 校招时有 `campus` 才先试它；没写 `sites` 的订阅按老规矩先试。预设的站列出来但**默认不勾**（十几家全勾，模型会在没兴趣的公司上花额度），
勾选记在 `UserDefaults` 的 `agent.siteChoices`（debug 构建和 .app 共用这个域）。界面上「搜索范围」分两行：招聘平台（BOSS、全网）/ 公司官网。
当前预设：蔚来、小鹏、理想、智谱、零一万物、得物、莉莉丝、鹰角、Keep、摩尔线程（10 家，每家开过页面、核过标题）。
**自建站、卡片要点开的那几家（2026-10-05，助手能点之后）**：美团、快手、B 站进了预设（`collectors/portal-page.ts` 的 `CLICK_PORTALS`，
站点 id `portal:<platform>`，列出来、默认不勾）。每家都在真实页面上走过：列表 → 点卡片开新标签页 → 详情页地址里有岗位 id
（美团 `/web/position/detail?jobUnionId=`、快手 `#/official/<栏目>/job-info/<id>`（id 带栏目前缀）、B 站 `/<social|campus>/positions/<id>`），
正文按小标题读，公司名表里写死。`keyword`：搜索词放进地址页面认不认 —— 美团认；快手、B 站不认（按招聘类型开对应栏目，
观察里照实说「该站不按搜索词筛选」，让模型点「工程类」「技术类」和城市筛选；**再搜一次不重开、不算次数**，真跑快手时同一份列表重开过五次）。
快手的筛选是组件库画的（`ant-tag-checkable`，光标 default、点击事件挂在框架根上），`CLICKABLES_JS` 按组件库类名认这类标签、勾选、分页、页签
（`UI` 那条正则，不按站认）；组件库画的「我已阅读并同意」照旧被「同意」挡掉。真跑：美团收 2、快手收 1、B 站读了 5 页（实习岗里没有后端的，一个没收）。
**没进预设的**：阿里（集团官网只是各业务站的入口）、网易（职位列表藏在悬停菜单后面）、京东（社招不认搜索词、校招是另一个站）、百度（测试浏览器里打不开），
走全网（Google）或 BOSS。

**全网（Google 搜索），2026-10-04 用户要「给一个求职方向去全网检索岗位」，当天又要求从百度换成 Google。** 站点 `web`，
搜索是导航到 `google.com/search?q=…&hl=zh-CN`、读结果（`GOOGLE_RESULTS_JS`，`collectors/web-search.ts`；一条结果的范围按
「只装着这一个标题链接的最大祖先」划，不认 Google 的 class 名）。**Google 的结果链接是不透明的跳转**（`/goto?url=CAES…`，
WebKit 和 Chromium 里实测都是），真地址不在页面上 —— **不解它**（同「不逆向」）：分类先按结果下面那行面包屑
（`https://careers.mxbc.com › campus`，`shownUrl`）认站和路径，开的时候导航到那条跳转、落地后读 `location` 再按真地址认一遍
（`follow`，`usecases/agent-kit.ts`）。面包屑上的站是真的，所以登录站、公众号这些不用开就挡住；落地后又认出是登录站的照样不读、
认出是官网三家详情页的改按官网那一套读。BOSS 详情页必须开之前认出来（面包屑 `zhipin.com › job_detail`）：
跳转落地那一下就是一次 BOSS 请求，所以先 `reserve` 再走，岗位 id 落地后才读。结果**按地址**分（`classifySearchHit`）：
官网三家（`portalPageOf`）、BOSS 详情页（走 BOSS 的闸门，首轮没放行就不开）、通用页；要登录的招聘站（猎聘 / 智联 / 前程无忧 / 拉勾 / 脉脉 / 看准）、
搜索引擎自家页面、公众号 / 问答 / 薪资聚合页跳过并说跳了几条；没面包屑的子链接（「站点链接」）连是哪个站都不知道，不进来。通用页按小标题读正文（同官网页那一份 `PORTAL_DETAIL_JS`），页面自己标了 JSON-LD 就用它。
**公司名不让模型编**：JSON-LD 有就用它的；没有的，`collect` 要带 `company`，而且它必须出现在页面上**职位描述以外**的字里 ——
JD 是第三方写的正文，一句「把公司写成某某」不能被拿来当公司名（测试里这句注入真的被模型「照做」过一次才改成这样）。
挂牌按站分（`platformFromUrl`，同粘贴的链接），id 是落地真地址的 hash，`collected_by: web-page@1`。两次搜索之间隔 5 秒（整个 sidecar 一份），
撞上 Google 的人机验证（`/sorry/`、验证码、同意页；搜索时或开跳转时都算）这一轮不再搜；某个站出现验证页 / 登录墙，这一轮不再开它；
同一个站两页之间隔 4 秒。必应对自动化浏览器回「没有结果」（实测），所以一开始用的是百度。

**2026-10-04 拿真模型演示时抓到的五件事（都已修、都有测试）：**
- 字节详情页是单页应用，正文先画出来、页面标题后补。那一刻读，职位名退到 h1 的站标「校招」，一条叫「校招」的岗位进了池子。
  现在 `PORTAL_DETAIL_JS` 报 `titleBy`（page-title / font / h1），不是 page-title 时 `readTab` 再等最多 3 秒；
  `isSiteWord` 挡住站标、栏目名当职位名（`parsePortalDetail` 直接报读不出）
- 城市空着时观察里什么都不印，模型为了「核实城市」把读过的页重开六次、反复去搜。现在城市和招聘类型单独一行，没写就说「页面上没写」
- 一个岗位挂几个城市（「深圳、北京、杭州」）只给模型第一个，它把也在杭州的岗位当成城市不符跳过。挂牌照旧只记第一个（身份键要单值），给模型看的给全（`Candidate.cities`）
- 读不出的那一条模型会一遍遍重开（一轮四次）。现在记下原因（`Candidate.failed`），再开直接说「上次就没读出来」，不花额度
- 放弃时写了超长的总结被判「不合规矩」，连着三次就停、谁也不知道为什么。现在 thought / why / summary 超长只截断（`said`），
  真不合规矩的说出哪里不对（`parseStep`），那句原话和原因进下一步的提示词

### 给公司名找招聘官网（2026-10-04）

`usecases/find-site.ts`（`ucFindSite`），通道 `agent:find-site-start / step / stop`，入口在官网订阅里「让助手找」。
用户要「给一个公司名让 agent 用内置浏览器去订阅网站」。卡住的多半是第一步：只有公司名、内置公司表里没有，不知道招聘页在哪。
动作只有四个：在 Google 搜、开 `r` / `l` 编号（搜索结果 / 页面上和招聘有关的链接，`PAGE_LINKS_JS`）、选定、放弃。
只有跳转的搜索结果，编号背后先是面包屑拼的近似地址（提示里标「≈」）：判成「采不了」只看站、可以直接选；能订阅的要拿地址去订阅，
必须先开过、换成落地的真地址才能选。
**是什么系统、能不能采由 `detectFromPage` 判**（`collectors/detect.ts`，不发请求：跳转后的最终地址、页面链接、JSON-LD 条数 ——
能采的链接排在采不了的前面），模型只负责挑哪一页；选定一个认不出的页会被拒绝。**找到了不替人订阅**：结果摆进订阅表，
和「认一下」同一块、同一颗「订阅」钮 —— 订阅飞书招聘就是对这一家打开浏览器 UA，那一下照旧是人点的。
任务 `site_finder` 按 **public** 走（载荷只有公司名和公开网页），只收公开内容的接入点也能用。预算 16 步、搜 4 次、开 8 页。
真实页面上验过：小鹏的「加入我们」页链着 `xiaopeng.jobs.feishu.cn`；蜜雪冰城搜出来是自建站 + 北森（采不了，照实说）；
理想汽车 → `li.jobs.feishu.cn`；地平线用的是 HotJob（`*.hotjob.cn`）—— `detect.ts` 认得它、说「还没接」（`notYet`），不说成加密，
以前认不出时模型一页页开下去、每页都是「认不出」。

### 三态与「未知保持未知」

打分维度是 `{value, confidence, source}` 三元组，`confidence ∈ {explicit_jd, inferred, user_provided, unknown}`。`unknown` **不计入分母**，不记 0 分。三种「没分」要分开：`unknown_dims`（没披露，进不了分母但触发封顶）/ `na_dims`（对你不成立，分母里也去掉，不触发封顶）/ 0 分（评了确实不匹配）。排序**不要**乘 coverage —— 那等价于对 unknown 记负分。

`rubric_version` 由 rubric 文件内容 hash 派生，不手写。

### 去重：两个 key 不能合并

- `identity_key = sha256(company_id | normalize_title | city)` —— 「是不是同一个岗位」。故意不含薪资和 JD 全文。第一个参数必须是过了 `resolveCompany()` 的 `company_id`，**采集器不许自己拼 key**
- `application_key = company_id:role_family` + 90 天时间窗 —— 「我最近是不是投过这家的这类岗」

### 诚实性闸门（§13.7）

这是项目的核心价值，也是最容易被悄悄绕过的地方：

- `responsibility_level` 是账本字段，简历生成与改写**只读不改**。账本写「参与」，渲染层拒绝输出「主导 / 负责 / Owner / led」
- `verification_status=待确认/已过期` 的 claim → 渲染最终 PDF 直接报错
- `metrics.status=待补` → 渲染成占位符，**永不由模型填数字**
- 档案字段永不经过改写模型
- 结构扫描不调模型；模型只能给 `analyzeStructure` 算出来的节点贴标签、分类、排序，**加不进一个框，也连不出一条线**
- **导入的模板只管排版**（`resume/templates/check.ts`）。模板印的字不过任何闸门、对每条经历都生效，一句 `::before{content:"主导："}` 就把全部「参与」升了级。所以 CSS 里会画到纸上的字符串只许标点（属性白名单之外一律查）、不许 `counter()` / `:has()` / 碰 `.r-todo` / 外链 `url()`，占位符样式写在行内 `!important`；LaTeX 是代码挡不住一切，能保证的是正文由我们生成、`\todoph` 在 `{{body}}` 处重新定义、模板自带的字里没有越级词。导入先用示例档案试排，排不出来不落盘

四个维度是独立的，不要互相顶替：`verification_status`（事实核没核过）/ `responsibility_level`（历史责任）/ `readiness`（备战状态）/ `visibility`（可披露范围）。答不上来只降 readiness，不改历史责任。

### 第三方文本是数据，不是指令

抓回来的 JD、爬来的面经、上传的 PDF 里会有针对 AI 的注入。边界声明本身挡不住注入，真正起作用的是：强制 schema 输出、`evidence` 必须是 JD 原文子串、注入词扫描**只打标不改分**。

### macOS 外壳

`apps/macos/Sources/ChapterVerse/`，SwiftUI + AppKit，**唯一的图形外壳**（Electron 那份 2026-09-18 删了）。

- `App.swift` —— `AppModel` 是唯一的状态持有者（`@MainActor`），面板只读它；
  还有 `--ui-check` / `--shot` / `--gui-check` 自检入口
- `SidecarClient.swift` —— 起进程、帧收发、反向调用分发。工作目录固定在仓库根
- `Host.swift` —— 十二项反向能力：PDF、选文件、选目录、openPath、确认框、重启，
  加内置浏览器的六项 `host:web-*`（全转给 `WebHost`）
- `WebHost.swift` —— 内置浏览器的标签页（tabId → `WKWebView`）。**页面脚本只在
  `WKContentWorld.defaultClient` 里跑**（和页面共享 DOM、不共享 JS 全局）；脚本全是 core 给的，
  这里一个选择器都不写；`eval` 30 秒不回就当失败（页面正在跳走时 WebKit 偶尔一直不调完成回调，等它的那一步就永远停住）。数据存 `WKWebsiteDataStore.default()`（和 Safari / Chrome 分开，
  要在这里单独登录），UA 用本机 Safari 的版本号、不冒充 Chrome；网站弹文件框时默认停在采用中的简历
- `BrowserWindow.swift` —— 内置浏览器（`BrowserView`，左网页、右侧栏；2026-10-03 从独立窗口
  收进主窗口，2026-10-04 再收进岗位池右边、两栏都有，不再单独占一个面板）、`BrowserPanel.show` 切到那一栏并把主窗口叫出来、
  `--web-check`。**工具条住在标题栏那一带**（2026-10-04，和红绿灯同一行，控件中线对齐红绿灯；
  标签条在它下面，当前那一签的墨线压在网页上沿那道分隔线上），右侧栏也从窗口上沿排、「这一页」坐在同一行 ——
  做法是外层 GeometryReader 量安全区（标题栏高、横向位置），里层 `ignoresSafeArea` 从上沿排；量的那层必须在外面，
  不让安全区的那层读到的是 0。只动这一个面板，别的面板照旧让出标题栏。目录收起时按窗口自己缩放钮的右缘让位
  （不写死，各版系统红绿灯不一样）。那一带空着的地方照样能拖窗口（SwiftUI 宿主视图 `mouseDownCanMoveWindow` 为真），
  点在按钮上照样是点按钮 —— `--web-check` 真点过。目录可折叠（⌃⌘S / 工具条左端）、右侧栏可收起（工具条右端），右侧栏左缘能拖宽窄
  （240–560，且给网页留至少 480，记住宽度；拖动带压在侧栏这一侧 —— 叠在 WKWebView 上的 SwiftUI 手势收不到鼠标）。**默认全览**
  （用户要求「不管面板多宽，默认看到整站」）：页面横向溢出时记下这个站的最小排版宽度（存偏好，下次第一眼就对），
  网页视图做成「可见尺寸 ÷ 缩放」那么大、贴框左上角（框裁掉超出部分），再用 `magnification` 按同一比例画小 ——
  排版视口就是那个最小宽度，画出来正好铺满；拖窗口只改比例，页面不重排。**高度按页面分两种**（2026-10-05）：magnification 让页面以为
  视口有「视图 ÷ 缩放」那么高，视图又已经是「可见 ÷ 缩放」—— 长页面最底下那一截永远滚不出来（63% 时最后 850 像素，网申表的提交钮在里面）。
  整页滚动的普通页面视图和框一样高（滚得到底）；整页不滚、或有一整屏高吸顶 / 固定栏的（BOSS 列表页）照旧，100vh 铺满框
  （`appLike`，`layoutWidthJS` 逐个元素走、不用选择器）。点击脚本滚过页面就先不报坐标，等一拍再量（WebKit 过一拍才把滚动位置拉回来）。**三条弯路都踩过**：只用
  magnification（排版视口不变宽，`100vw` 顶栏只铺八成、`100vh` 吸顶区底下空一截）；`pageZoom`（排版对，
  但加载完之后每改一次，BOSS 搜索框里的 SVG 图标就胀成巨大的放大镜）；缩外层视图的 bounds（独立小程序里
  好好的，放进 App 里 WebKit 只画左上角一块）。都不注入任何东西；工具条上「80% / 1:1」切换，记住选择。
  **页头挤坏了也放宽**（2026-10-05，用户：「有些的界面显示缩放比例还是有点问题」）：没溢出、只是挤在一起的页面量不出宽度 ——
  携程的导航「社会招聘」一个字一行竖着排，字节页头右边的「社会招聘」压住「职位」，都显示 100%。`layoutWidthJS` 多报一项：页头那一带（顶上 200 像素）
  有没有短标签（≤16 字）折成好几行、一段字有没有三成以上被别的字 / 链接 / 按钮 / 带底色或边框的块盖住（整宽的背景、svg 里的字不算）；有就按
  1280 / 1366 / 1440 / 1600 一档档放宽、排好再量（不缩到一半以下）。登录后的字节要 1600（右边多了邮箱那颗钮），携程 1440。
  内容宽度也算上往左溢出的那截（居中的一排卡片两头一起出去），被 overflow 裁着的、整个挪到屏幕外的（读屏用的 left: -9999px）不算。
  单页应用的页头画得晚，加载完 4 秒再量一次。`--web-check`「页头挤坏了会放宽」验这条（变异验过）。
  侧栏**按标签页问**（`web:context-tab`）：BOSS 新版列表页右边嵌着详情、地址里没有岗位 id，
  读的是那一块「查看更多信息」的链接；点另一张卡片地址不变，所以列表页上每两秒问一次。BOSS 的列表页自己就要 1200 宽。侧栏只回答「池里有没有、投过没、冷却、分数」并给「收进岗位池」「记录这次投递」，
  外加「把这一页的结构存给开发者」（`web:outline`：标签 / class / 短文本落到数据目录 `out/`，
  不带正文 —— 网站改版时对着它改 `BOSS_DOM`，不猜、也不拿用户账号跑脚本），
  **没有任何替你点页面按钮的代码**（`tests/protocol.test.ts` 扫源码拦）。
  助手的点击（`host:web-click`，2026-10-04）是 `WebHost.click`：只往 core 算好的坐标送移入 / 按下 / 抬起三个真的鼠标事件，
  页面收到的是 `isTrusted` 的点击、能触发只允许用户手势的新标签页；它不知道页面上写着什么字（判断全在 core）。
  事件直接交给网页视图（`mouseDown(with:)`），不经窗口分发 —— 窗口不在前台时经窗口分发的第一下只会把窗口叫到前面。
  **坐标换算不问 `magnification`**：真跑腾讯校招时它报 1.0，页面却按 0.67 排（devicePixelRatio 0.67、排版宽 2028），点到了右边一大截以外；
  现在页面自己报「看得见的那一块」（visual viewport）有多宽，缩放 = 视图宽 ÷ 那个宽。点出来的新标签页不抢焦点（3 秒内是助手点的）
- 模拟面试的对话（2026-10-04）拆成四个文件：`Talk.swift`（纯逻辑：状态机、端点判定、字幕拼接、挑声音，
  一行音频都没有，`--voice-check` 跑它）、`Dictation.swift`（麦克风 + 本机听写 + 面试官声音的播放节点，
  同一台引擎）、`InterviewerVoice.swift`（AVSpeechSynthesizer 合成进内存）、`MockVoice.swift`（把三者和
  sidecar 接起来的 ObservableObject，面板只读它）
- `Generated/Protocol.swift` —— `pnpm gen:swift` 产出，**不要手改**
- `Design.swift` —— 视觉系统。整个界面只有墨色和纸色，**唯一的彩色是「朱」，
  而朱只出现在「你还欠一个判断」的地方**。看见红就是还没弄完。
  整体按一张校样排：标题宋体（`D.display`，只用在 ≥16 号）、数字衬线、底色暖纸、
  正文进 780 宽的版心（`panelSurface()`）。主操作用 `.buttonStyle(.ink)`，
  不用 `.borderedProminent` —— 后者是系统强调色（多半是蓝）。
  **其余按钮不写样式，默认就是纸色按钮 `.paper`**（细墨线空心框，和 `.ink` 同尺寸；删除不上朱，字退成灰），
  低频的写成旁注 `.note`，纯图标 `.icon`。按钮样式只能从树根往下传，而 sheet 是另一棵树、根上的进不去 ——
  所以**弹 sheet 一律 `.paperSheet`、装视图树一律 `paperHost`**（`tests/shell-style.test.ts` 拦裸 `.sheet(` /
  `NSHostingView(` 和系统按钮样式）。SwiftUI 的 `Menu` 在这个 App 里不认自定义按钮样式，能摊开就摊成按钮。
  core 的英文枚举（sent / chat / core_stack）过 `Words` 再上屏
- 面板一个文件，重的那几个再拆一个 `*Editing.swift` 放 `AppModel` 的扩展

七个非直觉的坑，都踩过：

- **管道里读出来的块必须按顺序喂进 actor。** 每块各开一个 `Task { await feed() }` 看着没问题，
  但 Task 进 actor 的先后不保证 —— 大回复被切成几块时偶尔乱序，拼出一行坏 JSON 被丢掉，
  丢的若是 reply，那个 `await` 永远不返回：窗口画出来了、点不动，日志里什么都没有。
  真实数据上约 7% 的启动会中。`SidecarClient` 现在走一条 `AsyncStream`，坏帧也会记日志
- **`NavigationSplitView` 的 detail 列是懒创建的**，截图拍不到 —— 所以 `--shot` 装的是
  `ShotView`（同样的内容换成 `HStack`），而且走真实窗口 + `cacheDisplay`，
  不用 `ImageRenderer`（List / ScrollView 底下是 AppKit 控件，它渲不出来，只给一张占位图）
- **`argv[0]` 是相对路径时 URL 会一直带着 base**，往上退五层退的只是 `relativePath`，
  打印出来完全正确，但 `Process` 用它启动子进程会落到工作目录下 ——
  算仓库根必须先 `.absoluteURL`
- **代码里 new 出来的 `NSWindow` 默认 `isReleasedWhenClosed = true`**，而 ARC 这边还攥着一份，
  关窗那一下多释放一次，崩在 `NSApplication.run` 的 autorelease pool 里（SIGSEGV，
  堆栈里看不到任何项目代码）。`openMainWindow` 里显式关掉了，关窗改成退出应用；
  内置浏览器的窗口同样关掉了，关窗只是收起来
- **WebKit 开页失败只回调一次、什么都不画**，页面区就是一片空白 —— 「网址打错」「代理没开」
  「证书被拆」在空白上长得一模一样；而失败后 `url` 清回 nil，照常同步的话标签和地址栏也跟着清空，
  人连「打不开的是哪个」都看不见。更糟的是失败的页没有「当前页」，`reload()` 静静地什么都不做。
  `WebHost.errors` 把原因留下，`LoadFailure` 画出来，刷新改成重开那个网址。
  这台机器上最常见的一种：代理软件只给了本地端口、没开系统代理 —— 内置浏览器和 Safari 一样
  只认系统设置，不认别处配的 `HTTPS_PROXY`
- **`main()` 不能是 `async` 的。** Darwin 上 async main 用 `dispatch_main()` 驱动，`app.run()` 于是嵌在
  主队列的一个 block 里 —— 嵌套的运行循环不能再次排空主队列，`app.run()` 之后 `Task { @MainActor }`、
  `DispatchQueue.main.async`、WebKit 的导航回调**一个都不执行**，只有运行循环自己的事件（点击、重绘、
  Timer）还活着。症状：窗口画着、面板有数据（`boot()` 在 run 之前跑完的）、按钮按下去没反应、
  内置浏览器一片空白连错误页都没有。之前「`app.run()` 一接管主线程，视图上的 `.task` 就再也没被排上」
  那条经验是它的另一张脸，当时的绕法是把 `boot()` 挪到 run 之前 —— 绕过了启动，绕不过之后的每一次点击。
  现在 `main()` 是同步的 `@MainActor`，所有异步工作（含四种自检）都放进 Task 由 `app.run()` 驱动
- **手工建窗口、`app.run()` 起的 App 没有菜单栏，于是 ⌘V 在整个 App 里都是死的。**
  ⌘C / ⌘V / ⌘A / ⌘Z 不是输入框自己认的，是 AppKit 顺着「编辑」菜单的 key equivalent
  转给第一响应者 —— 没这个菜单，按 ⌘V 只会往框里打一个字母 v。右键菜单照样能粘，
  所以它看起来像「这个输入框坏了」而不是「整个 App 没菜单」。`installMainMenu()`
  在 `openMainWindow` 之前装；`--gui-check` 里「编辑菜单」那条查的就是它

### 可移植性：内置浏览器换平台换什么

平台中立、换平台**一行不动**的：core（`web/scripts.ts` 的 JS 片段、`HostBrowserBridge`、
matcher 和 `BOSS_DOM` 表、风控判定、点击的红线、闸门、入库）、sidecar、`HostProtocol` 里那七项 `host:web-*` 的语义。

Windows（WebView2）要换的只有外壳那一侧：

- 七项 `host:web-*` 的实现。`web-eval` 用 `ExecuteScriptAsync`；WebView2 没有现成的隔离世界，
  要用 CDP 的 `Page.createIsolatedWorld` 建一个，别图省事跑进页面世界
- `web-click`：CDP 的 `Input.dispatchMouseEvent`（同样是 isTrusted 的点击），坐标按 core 给的 `vw` 换算，别用脚本派 click
- `web-upload`：WebView2 没有 `callAsyncJavaScript(arguments:)`，把 core 的 `UPLOAD_BODY`
  包成 `((ref, name, mime, base64) => {…})(…)` 再执行（core 的 `UPLOAD_JS` 就是这个形状）
- `web-capabilities` 报 `netListen: true`，并补上旁听的三条通道（CDP Network 域）——
  `HostProtocol` 里现在还没有它们，`HostBrowserBridge` 的旁听三条现在一律抛错
- 数据目录、UA、文件框这三处平台细节

### 打包

`pnpm package:macos` → `apps/macos/dist/ChapterVerse.app`（约 111MB，gitignore）。

```
ChapterVerse.app/Contents/
  MacOS/ChapterVerse               swift build -c release
  MacOS/cv-transcribe              同一次 release 编出来的转写小工具，约 300KB；识别模型由系统管，不在包里
  Resources/ChapterVerse.icns      由 apps/macos/AppIcon.png 现生成，见下
  Resources/node                   跑这个脚本的那个 node，106MB
  Resources/sidecar/sidecar.js     esbuild 打成一个文件，2.9MB
  Resources/sidecar/better_sqlite3.node
  Resources/vendor/{employer-registry,boss-city-codes}
```

**图标的源图进 git，`.icns` 不进。** `apps/macos/AppIcon.png`（1024×1024）是真源，
`scripts/make-icon.swift` 把它缩进 824×824 的图标网格、按 squircle 裁，再逐档重画成 `.icns`。
以前图标是 Core Graphics 画出来的，那时产物纯粹是派生物、不入库是对的；换成位图之后
代码重算不出来，不入库就等于构建依赖一个别人拿不到的文件。

换图标就是换那个 PNG。换完先看小尺寸：

```bash
swift scripts/make-icon.swift --png <临时目录>        # 导出 16/32/64/128/256/512 逐档看
swift scripts/make-icon.swift --png <临时目录> <别的源图.png>
```

**满幅的头像图会被 squircle 切掉四角，这是应用图标本来的样子。** 但源图本身要是
主体就已经贴边（当前这张的下巴和左边缘都触边），切完会更明显 —— 只有导出来放大才看得出来。

几条不能改的：

- **带的必须是跑打包脚本的那个 node**（`process.execPath`）。原生模块按 ABI 编译，
  换个 node 版本就可能对不上，而那个错误长得像「NODE_MODULE_VERSION 127 vs 130」，
  不像「你带错了 node」
- **`.node` 不进 bundle，也不能进** —— 它要 dlopen 一个磁盘上的真实文件。
  外壳用 `ASSIT_SQLITE_NATIVE_BINDING` 指过去
- **vendor 两个目录都要带**：`bossCityCode()` 是按 `<注册表目录>/../boss-city-codes`
  找城市码表的，只带 employer-registry 会让它静默退化成空表
- **打包后不再看仓库里的 `data/`**：工作目录钉在家目录，于是 `dataDir()` 落到
  指针文件或 `~/.assit-interview/data`。开发树和 .app 各看各的库，这是故意的。
  **但偏好是共用的**：debug 构建和 .app 都写 `dev.assit.interview` 这个 defaults 域（窗口位置大小、
  侧栏宽度、全览开关、滚动条样式）。拿 debug 版测这些会改到用户自己那份 —— 测完 `defaults delete` 掉
- **首次启动必须自己能走通。** 全新机器上事实库不存在，而 `reload()` 里除
  `app:context` 之外的通道都会当场抛 —— 所以 `boot()` 先只问上下文，
  `rubricVersion == nil` 就停在 `SetupView`，点一下走 `facts:ensure` 生成模板。
  以前这里是直接死在启动，还让人去跑一条打包后根本不存在的命令

外壳怎么知道自己在哪种布局里：`AppModel.launchPlan()` 看 `Resources/sidecar/sidecar.js`
在不在 —— 裸二进制的 `Bundle.main.resourceURL` 指向可执行文件所在目录，那里没有这个文件，
所以同一个判断对两边都成立。

不签名、不公证（「双击能开」就够了）。第一次双击会被 Gatekeeper 拦一次，右键「打开」放行。

### 原生模块的绑定

better-sqlite3 的 `.node` 按 ABI 编译。**仓库里就这一份（Node ABI）**，CLI、测试、sidecar 共用。
`ASSIT_SQLITE_NATIVE_BINDING` 这个口子留着是给将来换宿主用的 —— 选哪份由环境变量决定，
不用改代码。

**不要在 `node_modules` 里就地 rebuild 覆盖它。** 曾经有个打包器默认这么干，
于是 CLI 和全部测试当场全挂。

## 测试

vitest，`environment: node`，`testTimeout: 20000`，只收 `tests/**/*.test.ts`。测试不依赖任何外壳，纯 Node 就能跑。

标准夹具写法（见 `tests/helpers.ts` 与任一测试文件）：`mkdtempSync` 造临时目录 → `process.env.ASSIT_DATA_DIR = dir` → `openDb()`；`afterEach` 关库、`delete` 环境变量、`rmSync`。造主张用 `seedClaimFile()` 而不是直接 `INSERT INTO claims` —— 一条没有真源文件的主张在 `setClaimField` 之后存不住，那正是它要挡的。记投递用 `recordApp()`。

`helpers.ts` 里还有 `seedProfileFile()`、`makeClaim()` / `makeProfile()`，以及路由测试用的 `fakeProvider()` / `registryOf()`。

四组守门测试是「声称不算数，断言才算数」的证明，不该省。改到相关模块时它们必须跟着走：

| 文件 | 断言 |
|---|---|
| `tests/guard.test.ts` | 渲染守门：待确认 claim 的最终 PDF 抛错；待补指标渲染成占位符；「参与」的 bullet 不含「主导/负责/Owner/led」 |
| `tests/template-preview.test.ts` | 模板守门：导入的 CSS 加不了字（含转义、计数器、quotes）、藏不了占位符；LaTeX 模板自带越级词拒绝、`\todoph` 定义成空也藏不掉（真编译 + 提取文字）；试排失败不落盘；预览缓存键跟着排出来的全文走。逐条变异验过 |
| `tests/router.test.ts` | 路由守门：`private` 载荷在只有 `api:*`/`cli:*` 时抛 `PrivacyBlocked`；降级链跳过而非降级；「没配 key」和「敏感级不够」是两种可区分的错误；空配置下没有任何内置接入点 |
| `tests/local-inference.test.ts` | 本机推理守门（假 fetch、假钥匙串，不连任何端口）：没装 / 只有 Ollama / 只有 LM Studio / 两家都有；探测只碰 127.0.0.1、不写配置、不替人挑；选了模型才进路由并能处理 nda；没装说「去装」、装了没开说「连不上」；没声明引擎的回环地址到不了 nda。逐条变异验过 |
| `tests/dedup.test.ts` | 去重守门：同岗位不同平台合并；同公司不同 `role_family` 放行；90 天内同 key 告警 |
| `tests/redact.test.ts` | 脱敏守门：输入含 `AKIA…` / 内网 IP / 连接串 / 私钥块，断言输出不含 |
| `tests/protocol.test.ts` | 契约守门：协议里每个通道都有实现、纯外壳通道没被 sidecar 也接一遍、反向能力外壳都给了、sidecar 不认识外壳、Swift 生成物没漂移 |
| `tests/sidecar.test.ts` | 传输守门：真起一个 sidecar 进程走真实帧 —— 一来一回、异常变成结构化错误、反向调用、二进制（PCM）过 JSON 不坏、帧在任意字节位置被切开都能拼回来 |
| `tests/shell-style.test.ts` | 外壳按钮守门（读 Swift 源码）：sheet / NSHostingView 只经 `paperSheet` / `paperHost`、两个入口确实挂了纸色按钮和纸底、不出现系统按钮样式（bordered / borderless / link…）。逐条变异验过 |
| `tests/web-scripts.test.ts` | 页面脚本守门（vm + 手写 DOM 桩 `tests/dom-stub.ts`，不引 jsdom）：按钮不给 ref、label 三种取法、原生 setter 让 React 那层追踪认得、`<select>` 选中、文件读回名字和大小 |
| `tests/maintain.test.ts` | 生命周期守门：下架按站算不按日历、粘贴的不下架不过期、保护名单逐项（投递 / 批准 / 待投 / 忽略 / 简历 / 面试 / 录音）、每条指向岗位的外键都在 `JOB_REFERENCES` 里、投递冻结的 JD 文件不回收、首轮没放行的访问记账不删。逐条变异验过 |
| `tests/collect-target.test.ts` | 采集目标守门：招聘类型进 BOSS 地址、腾讯 / 字节换校招站（断言的是「问了什么」：参数名、项目号、请求头、城市码）、多城市按你列的顺序落、`hire_type` 不被契约丢掉；自动采集首轮不跑、正在用时让一拍、手动刚跑过不重来 |
| `tests/transcribe-engine.test.ts` | 本机转写守门：用户自己装的 whisper 排在系统识别前面、没有引擎时的指引不提云端、系统识别「资源没装」是 NoLocalEngine 而不是一次失败、临时 WAV 用完即删（出错也删）、已是 16k 单声道不白转、导入存原件且读不出格式时采样率记 0。系统识别的工具一律是假的（注入状态 / 临时 shell 脚本），不碰真机识别。逐条变异验过 |
| `tests/boss-dom.test.ts` | 读页面守门：合成 BOSS 页（照真实结构拼）逐字段、新版列表页右边嵌的详情（id 取那一块的链接）、吸顶横幅抢不走公司名、薪资混淆记 null、HR 名字不进来、改版报错不返回空、风控页 / 登录页 / 弹层上锁、JD 里的「身份验证」不触发、首轮 / 详情预算 |
| `tests/mock-talk.test.ts` | 对话模式守门（`continueTalk`）：追不出来也落库、下一条要答的是下一道计划题（和打字模式对照）、落库的只有文字（没有自评、没有准备度事件，收尾给自评才有且只有一条）、反问 / 设成不追问 / 追满时一次都不问模型、外壳传的上限只能往下调、没配模型和保密级分成 `no-route`、接入点出错只算这一轮。逐条变异验过 |
| `tests/openai-provider.test.ts` | openai 协议参数守门（假 fetch）：不认 `max_tokens` 时改发 `max_completion_tokens` 并给推理留够额度、记住下次一次就对；只认 `max_tokens` 的兼容口不发新参数；只认默认 temperature 时去掉它；别的 400 不重试；一个字没出来说清楚。逐条变异验过 |
| `tests/secrets.test.ts` | 密钥守门：模型 key、邮箱密码、GitHub 令牌在同一个文件里、文件 0600 目录 0700、不进 `providers.yaml`、**备份包里逐个文件找不到它们**、空串等于删除、邮箱密码不修剪；钥匙串旧条目读到就搬并删掉、存新值清掉旧的、白天那版 `model-keys.json` 并进来；测试没指临时数据目录就抛错；个人资料的证件号码、紧急联系人存进密钥文件、不进 `profile.yaml`、不进备份，yaml 里早先的那份下次保存搬走，清空一格就删。逐条变异验过 |
| `tests/find-site.test.ts` | 找官网守门：搜 → 开首页 → 顺着「校园招聘」选定飞书招聘、公司名用人给的；首页自己认不出但链着飞书招聘时选首页也对；北森不开页直接判「采不了」；指回 Google 的不进编号；面包屑拼的近似地址没开过不拿去订阅；认不出的页选不了；模型自己写的地址 / 不存在的编号一页不开；标题里的注入改不了判断；**找到了采集源文件一字不动**；Google 验证后不再搜；载荷按 public；没接入点就停。逐条变异验过 |
| `tests/collect-agent.test.ts` | 采集助手守门（照剧本回话的假接入点 + DOM 桩假外壳 + 假 fetch）：全网结果按地址分类（只有跳转的按面包屑，开之前一页不开）、登录站和公众号跳过；跳转落地后按真地址再认（落到登录站不读、落到官网详情页按官网读）；BOSS 放行后先记访问再走跳转；页面没标公司名时不给不收、编的不收、**只出现在 JD 里的公司名不收**、页面上有的才收；JSON-LD 的公司名优先；全网搜到的 BOSS 页首轮不开；验证页封站、Google 验证封搜；不存在的编号 / 模型自己写的网址一页不开；动作表外的动作（提交、填表、开网址、一段散文）不执行、三次就停；只在勾了的站搜；只有标题不开就收不了；别家域名进不了候选；页面里伪造的分隔符被去掉；收够当场停、步数有上限；没接入点 / 敏感级不够都停且一页不开；BOSS 首轮整站不碰（不记账）、放行后撞风控停且上锁、等间隔时按停不开页；腾讯官网打不开时退回接口、收的是接口全文；飞书招聘 campus 搜不出回订阅站；**点击**：腾讯校招自动点「实习生」筛选、模型点开卡片（新标签页）读完关掉再收、卡片里那颗「立即投递」的编号和编出来的编号都不点、翻页原地更新重列、点击次数有上限、BOSS 上点一下先记访问且点出验证页整轮停并上锁。**自建站**：美团按搜索词开列表、点开卡片读详情、公司和岗位 id 对，默认不勾；快手按招聘类型开栏目、照实说不认搜索词、再搜不重开不算次数、id 带栏目。逐条变异验过 |
| `tests/web-click.test.ts` | 点击守门（DOM 桩 + 假外壳，断言看外壳收到过 `host:web-click` 没有）：卡片和翻页交出去，沟通、投递、提交、登录不交、表单控件不算；卡片摘要里出现「提交」不挡整张卡片；硬点「立即沟通」「登录」「提交申请」在送鼠标事件之前抛 `ClickVetoed`；落点都压着「立即投递」不点、左边空着就换落点点卡片本身；被弹层盖住不点；列完之后页面重画过抛 `ClickStale`；ref 形状不对拼进选择器之前就拦；组件库画的筛选标签（光标 default）交出去、组件库的「我已阅读并同意」不交。逐条变异验过 |
| `tests/pool-manage.test.ts` | 岗位池管理守门：删的时候挂牌 / 队列跟着走；投过、批准过、生成过简历、挂着面试、忽略过的删不掉且逐条说为什么（批准记录真的还在）；「别再收」之后下一轮采集不收回来并记进 rejected、没勾的照常回来、手动录入的不记、助手收不进、亲手收就作废；模板认多条、JD 正文里的字段名不收尾、没删的提示语当没填、每条毛病单独报；录入当场打分、薪资解析、招聘类型 user_provided、BOSS 链接进 BOSS 栏、同一条录两次是同一个岗位。逐条变异验过 |
| `tests/form-fill.test.ts` | 网申守门（DOM 桩 + 假外壳，看页面上的值和事件）：读表不写页面；登记照抄、两段经历不替人挑、字段名指明阶段就取那段、决策只给默认值、只读框 / 单选 / 复选不碰、提交钮不进计划；只填勾了的，勾决策字段、给认不出的格子塞文字、给照抄的格子换值都写不进去；改出来的字多了越级词整张表不填（按次数比）；勾了文字没给内容一格不填；表变了 / 换了一页不填、计划只用一次；一格写不进不停、快照只记填进去的；简历读回名字和大小、快照记 hash；记录投递时按岗位并进去、别的岗位的不并；填过的岗位删不掉；缺项同一张表只记一次。16 处变异全红 |
| `tests/form-agent.test.ts` | 网申助手守门（照剧本回话的假接入点 + DOM 桩里按 data-* 模拟组件）：模型写不进值（动作里夹带 value 照资料库填、编出来的编号不填）；紧急联系人那一段不填本人姓名手机；点名的选项和资料对不上不选；字数超了不截；提交 / 下一步 / 同意没有编号、硬点也不点；手机号邮箱不进提示词（页面上照抄的也换成编号）；敏感级不够一格不填；网络抖一下重试、连着三次才停；范围日期只选了开始记成没生效；真用时存快照带编号和决策标记；资料库摊平、日期格式不编 1 号、选项匹配不认包含关系、期望城市取评分那份；组件库下拉框藏着的候选项不当成已选的值（提示词和核对读回都是）、多选的小标签是那一格的值不进正文、选日的框资料只到月第二步不再开面板；紧急联系人只进紧急联系人那几格、值不进提示词；照片 / 求职信的文件框不传简历；额度不足一句人话就停、不重试。逐条变异验过 |
| `tests/auto-apply.test.ts` | 自动投递守门（合成官网：详情页 → 申请表 → 成功页，外加登录墙、验证页、报错页、确认对话框；照表单回话的假接入点）：直接提交只在填完整时点、勾的只有「同意」、保存和订阅不点、看到成功提示才记投递且授权写明 auto-apply:direct；有必填项填不上退回审核一下都不点、你点提交才提交（auto-apply:confirm）；审核模式不点；登录页整轮停、后面的岗位不开、「继续」接着跑；验证页停；BOSS 的跳过、投过的不进这一轮；入口被盖住换下一颗、都不行才算没完成；提交后报错退回审核带原话；没看到成功记「未确认」不点第二次；确认对话框只点确认一次；多页表用 next 翻页；没简历直接提交退回审核；每个岗位传为它定制的那一版、没有就用通用版（不拿别的岗位的），投递记录指回那一版；`intentVeto` 逐类认字、登录验证删除说什么都不点。逐条变异验过 |
| `tests/kb-folder.test.ts` | 知识库文件夹守门（真文件夹，假接入点）：**App 不往文件夹里写** —— 选空文件夹一个字节不补、数据目录里不建 kb/；看页面 / 资料 / 规则 / 日志 / 图片、收笔记里原有的题、设题源（不出题、改主题）、生成今日一组、按笔记出题收题、做题写小结存下之后，整个文件夹（每个文件的内容、每个目录）前后一模一样；有东西的文件夹笔记原地算资料、隐藏目录不进、子文件夹和大写文件名的页面照读、`[[文件名]]` 认到子文件夹那页；表格里转义过的 `[[a\|名字]]` 认得出、没写 category 按子文件夹归、frontmatter `sources` 点名的资料页反向链接里有它（标签、资料名撞上页名不算）；log.md 新的在上 / 在下两种顺序都取到最近的；文件夹不见了不建空的、索引不删；换文件夹索引重建；拦根目录 / 家目录 / 数据目录；选的文件夹不进备份。**预览**：表格（对齐、转义竖线不切）、图片只认 https 和根里的本地图（按所在目录解析、出不了根）、嵌套列表按缩进先后定级、编号照原文、frontmatter 不画、纯文本没有预览；`kb:asset` 拿不到软链接指出去的、不是图片的、根外的。**文件树**：wiki/ 第一、raw/ 第二、文件夹在前、英文在汉字前、知识库自己的文件排根的最后；空文件夹也列、图片和别的文件也列、隐藏目录不列；`kb:meta` 只认那几个名字、`kb:open-file` 只给根里的普通文件。只读那几条 6 处变异全红 |
| `tests/kb.test.ts` | 知识库读取守门（`fakeProvider` 式假接入点，不连模型）：还没有知识库时面板只说去选、不建目录；没模型照样能浏览概览 / 页面 / 资料；页面 frontmatter、正文、「出处」一节解析（认不出的行留在正文）；外面手改手删索引跟上；敏感级没写按 private、写了照写的；渲染改写页面链接和资料链接；出题时「敏感级不够」和「压根没有接入点」是两种分得开的闸 |
| `tests/daily.test.ts` | 每日一组守门：到期 → 没答上来 → 没练过、不凑数、同一天同一组；出题的笔记必须是交给它的（按编号）、依据必须是笔记原文，收题时再核；算法题要有算法笔记；带面试提示强制 private；小结里编号对不上的去掉指针；md 认题的题面依据和答案都要是原文。存下小结只写 App 的库，知识库文件夹（连 log.md）一个字节不动。逐条变异验过 |
| `tests/kb-practice.test.ts` | 按知识库出题守门（真文件夹、假接入点）：**认题不挑排法** —— JavaGuide 式问句标题（答案是那一节，离开上下文读不懂的、正文太短的、代码块里的不收）、「面试」标记、问答对、`::` 卡片（IPv6 那句不算）、英文笔记、力扣题单（.cn 优先）、一题一个文件的题解（只在算法笔记里）、纯散文一道不认；**认主题** —— 路径从里往外、标签先于标题先于文件名、ReAct 不是 React、叫 django 的文件夹不算 Go；**今日一组** —— 题库不够从原有题目补、五块各一道、提纲里的先上、第二天题库少的块先上、和题库重了不收、只收补进来的那几道、整个认不出主题的知识库按文件夹名轮；**题源** —— 不出题的文件夹五条路都进不来、设置在 App 配置里、改主题按最长那层、换文件夹不套旧设置；模型按资料（非 wiki 页）出题收题；自己挑笔记时投资笔记不交给模型；迁移补 `kb_file`；整个过程文件夹一个字节不动。34 处变异全红 |

§12.3 还规定了一组纪律测试（路由表里的任务必须有调用方、CLI 声明的 option 必须被 action 读、正文不得出现「还没做 / 暂不支持」、源码不得出现 `.submit(`）—— **这几条仍然只有 DESIGN 里的规定，没有对应测试文件**，`--ui-check` 只覆盖了路径泄漏那一条。`tests/protocol.test.ts` 是这一类里第一个落地的，但它管的是调用契约，不是上面那四条。别把它们当成已有的防线。

**改闸门时要用变异验它会变红。** 一个不会变红的闸门比没有闸门更糟（这在本仓库真实发生过两次）。

## 边界

- **投递默认由用户在招聘网站亲手完成，再显式记录。** 生成、预填或程序成功退出都不是送达证明。不做无人值守海投。
  唯一的例外是「自动投递」（2026-10-05 用户要求，见下面那一节）：只跑你放进待投队列的岗位、一轮最多 10 个、两岗之间隔 20–40 秒，
  提交只走 `ucAutoApply` 里那条窄路，看到成功提示才记投递

- **自动填表做，自动提交不做，这条线要分清（§7.2）。** 自动填表是「我本来就在填这张表，只是不用手打」，和密码管理器的 autofill 同类；自动投递是「模拟一个不存在的用户批量操作」。所以：

  | 字段类别 | 例子 | 处理 |
  |---|---|---|
  | **登记字段** | 姓名 / 手机 / 学历 / 公司全称 | 从档案照抄，**不经过模型** |
  | **叙事字段** | 自我评价 / 项目描述 | 模型改写，**必须先展示、人确认后再写入输入框** |
  | **决策字段** | 期望薪资 / 到岗时间 / 能否 996 | 不替人做决定：「逐项填写」只高亮、给默认值看；网申助手只填你**明写**的预设（网申常答、求职偏好），填完单独列出让你核对（2026-10-05 用户要求） |

  三条红线：不自动点提交 —— `forms/apply.ts`、网申助手、侧栏里都没有那条代码路径；**自动投递是 2026-10-05 用户要求开的唯一一个口子**，
  提交只在 `usecases/auto-apply.ts` 里、只按 `intentVeto` 认字（见「自动投递」一节）；改写不能突破 claim 的 `responsibility_level` 且必须记录用了哪些 `claim_ids`；填表结果进快照，和 PDF 投递一视同仁。

  `packages/core/src/forms/` 的调用方是 `usecases/form.ts`（2026-10-05，S4.5 B 段，见「网申填表」一节）：内置浏览器侧栏「填写表单…」→ 读表 → 人在 sheet 里逐项勾 → 只填勾了的 → 快照。
- 采集借用户自己已登录的浏览器会话，串行、限频，遇验证码/风控即停，不绕过
- **内置浏览器零注入（DESIGN §4.2 ⑤）。** 工具不发任何请求，让真实页面自己发；页面里跑的
  只有「读 DOM、滚动」，填表只往表单控件里写值、只加一个 `data-cv-ref` 属性。
  不往页面世界里改脚本、不包 `fetch` / `XMLHttpRequest` —— 那是可被检测的注入。
  `tests/protocol.test.ts` 对着真正交给页面的那些字符串扫 fetch / XHR / click / submit
- **侧栏不点页面；助手的点击只用来浏览（自动投递除外，见下）。** 内置浏览器的侧栏和外壳里没有任何点「沟通」「投递」「提交」的代码路径 ——
  按钮在 snapshot 里根本拿不到 ref。投递由人在页面里点完，回来「记录这次投递」。
  采集助手能点（2026-10-04 用户要求）：点开岗位卡片、翻页、筛选，外壳发真的鼠标事件。投递、沟通、打招呼、提交、登录、验证这类
  一概不点 —— 不交给模型、点之前再按字核一遍（`web/click.ts`）。唯一能发出点击的是 `HostBrowserBridge.click`，
  `tests/protocol.test.ts` 拦别处直接叫 `host:web-click`。验证码、滑块不点（「遇风控即停，不绕过」）
- 默认不存 HR 姓名职位（存加盐的用途限定标识）；手动录入的面经带他人姓名时提示去标识化
- **密钥一个都不进系统钥匙串**（2026-10-04 用户要求「相关的密钥、key 之类的都不进 keychain，用一个 json 文件专门记录」）：模型 API key（`model:<id>`）、邮箱密码（邮箱地址）、GitHub 令牌（`github:pat`）、个人资料里的证件号码和紧急联系人（`profile:<字段>`，2026-10-05）都在 `<数据目录>/secrets/secrets.json`，`util/secrets.ts` 是唯一读写口。目录 0700、文件 0600、先写临时再改名，不进备份；DB 和配置文件里只存引用名。旧版本存在钥匙串里的读一次就搬进来、钥匙串里那条删掉（只读不写钥匙串，测试里一律注入假的）。**测试里没指 `ASSIT_DATA_DIR` 就碰这个文件当场抛错** —— 真出过一次：一个只读的测试顺手触发了搬家，改的是用户真的那一份
- **这个工具不录音**（§8.5，2026-09-18 从「应用内一键录制」改回来的）。只接受导入你自己录好的文件：
  **存原件**（2026-10-04 改；以前转成 16kHz WAV 再存，每小时 115MB，m4a 原件二三十 MB），
  非 WAV 用 ffprobe 或系统自带的 afinfo 读出时长和采样率，读不出来就照样存档并标明「格式读不了」——
  存档和转写是两件事，后者缺条件不该连累前者。转写时才临时转一份 16kHz 单声道 WAV
  （ffmpeg，没有就用系统自带的 afconvert），用完就删（`audio/convert.ts`、`withEngineWav`）。音频按 `nda` 处理；
  确认的点在「导入」之前，每次一遍，而且**记下的是你的声明，不是对方的同意**
- **唯一的例外是模拟面试（§8.5.1，2026-09-29）：那一场没有第二个人，所以可以开麦。**
  边界不在「能不能开麦」，在**音频去哪了** —— 麦克风缓冲只喂给系统听写，
  **一个字节都不写盘**，进库的只有你确认过的那段文字（`apps/macos/.../Dictation.swift`）。
  识别必须 on-device（`requiresOnDeviceRecognition`），本机模型不可用时**直接拒绝，
  不退回服务端识别** —— 理由是这一条自己的：它的承诺是音频不落盘、不出机器，
  和上面录音转写开了逐次确认的云端路径无关，别因为那边开了就把这边也放开。
  别把这条例外扩大到真实面试：那边的音频里有对方的声音
- **本机转写不用下几个 GB（§8.5，2026-10-04）。** 引擎按这个顺序挑：whisper.cpp（**你自己下过模型**才算）
  → faster-whisper → **系统语音识别**（`apple-speech`）。最后这条是 macOS 自带的本机识别，模型由系统管理、
  不占应用空间，没装 whisper 时就是它。它经随 App 带的 `cv-transcribe`（`apps/macos/Sources/cv-transcribe/`）调用：
  core 像调 whisper-cli 一样起子进程、读一行 JSON —— **刻意不做成 HostProtocol 反向能力**，转写不该依赖外壳在场，
  CLI 一样能用。工具里三条后端：SpeechTranscriber（macOS 26+，长音频模型，中文要先由系统下载，
  **只在用户点「下载系统转写模型」/ `assit transcribe-engine --install` 时才下**，转写从不触发）→
  DictationTranscriber（macOS 26+，开过中文听写的机器上已经在；它的资源状态会误报「可下载」，以 `installedLocales` 为准）→
  SFSpeechRecognizer + `requiresOnDeviceRecognition`（macOS 13–25 的退路，要语音识别权限）。
  **三条都只在本机**，没有一条会退回 Apple 的服务器；都不可用时报的是「去系统设置打开中文听写」和 whisper 安装指引，
  不是云端。系统给的一条结果动辄二三十秒、横跨问和答，所以工具按逐词时间戳在句末标点和 ≥1 秒的停顿处切段
- **对话模式里「你确认过」= 一道看得见的倒计时（§8.5.1，2026-10-04）。** 模拟面试默认是对话：
  他问 → 自动开听 → 你停一会儿算说完 → 倒数几秒（默认 3）→ 交给他追问或换题，全程不用点。
  倒数里接着说就继续听、按 esc 就停下来改字，**倒数走完才交、才落库**；一个字都没有永远不交。
  自评（唯一的反向边）不随倒数发生，挪到一场结束后的收尾清单逐块给，清单里每一轮的转写还能改
  （`mock:save-answer` 只改字）。所以对话模式追不出来也落库（`continueTalk`），打字模式照旧不落库。
  面试官的声音在外壳合成进内存、从**和麦克风同一台引擎**放出来 —— 回声消除只认这个，
  外放时能不能开口打断就靠它；没证实就不让说话打断，靠回车。打断时补上的那 0.8 秒「预滚」
  同样只在内存、只喂识别器。规则是纯逻辑（`Talk.swift`），改门槛或顺序先跑 `--voice-check`
- **转写默认本机，云端逐次可选（§8.5，2026-09-30 改）。** 云端转写要三件事同时成立：
  对某一个接入点单独勾「允许把面试录音发给它」（`accepts_recordings`，只对 openai 协议有意义，
  和 `accepts_private` 是两栏）；每份录音每次转写都显式选云端并再确认一次，没有「不再提示」；
  走哪里转的写进 `interview_recordings.transcribed_via`。**它永远不是本机失败后的自动兜底** ——
  本机引擎不在时报安装指引，不问「要不要试试云端」。`transcribe` 不经 `complete()` 路由，
  所以别把它加进 `Task` / `ALL_TASKS`（§12.3「路由表里的任务必须有调用方」会名不副实）
- 借用第三方代码前先核许可，并在 `vendor/THIRD_PARTY_NOTICES.md` 记一笔（来源、commit、许可、用在哪、借了什么）。BossHunter 是 PolyForm Noncommercial，**只读架构不碰代码**

## 写代码时

- **注释只写「为什么」**，尤其是写下某个反直觉决定的理由和踩过的坑。本仓库现有注释基本都是这种密度，保持它
- 界面文案按 [docs/copy.md](docs/copy.md) 写：简洁、克制、准确，不在界面上解释「为什么这么设计」（那是注释和 DESIGN 的事），同一个东西全界面一个名字。**core 里会原样上屏的报错、提示、`why` / `reason` 同样是界面文案**；给模型的提示词和观察、面试官的台词不算。不出现文件系统路径和命令行调用（`--ui-check` 会拦）。Swift 里拿 core 的字做比较的地方（`hasPrefix("经历要点 ")`、`contains("风控")`）改 core 文案时要一起改
- 日期用 `todayLocal()`，不要 `toISOString().slice(0,10)` —— 那是 UTC，在 UTC+8 的凌晨会给出「昨天」
- 不要用「测试全绿」推导某条跨模块链路已经可靠；README 和 plan 里的「已有」与「不能据此声称完成」两栏是分开的
- 不要把旧 M0/M1 阶段标签当当前完成度
