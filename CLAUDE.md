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

图形外壳（SwiftUI，macOS）：`cd apps/macos && swift build`，开发期直接跑 `./.build/debug/ChapterVerse`（sidecar 用仓库里的 tsx 起）；
`./.build/debug/cv-transcribe status | transcribe <音频>` 是本机转写小工具。
**编不过的时候先看工具链，别改代码**：`xcode-select -p` 指向 Xcode.app、`sudo xcodebuild -license accept`、换过工具链 `rm -rf apps/macos/.build`
（为什么：SwiftUI 的宏插件只随 Xcode 分发，全文见 [docs/notes/macos-shell.md](docs/notes/macos-shell.md)）。

`docs/review/` 下的两个验收脚本**不在 `pnpm test` 里**，但 `pnpm typecheck` 收了它们（API 一漂当场红）：

```bash
pnpm exec tsx docs/review/reproduce.ts   # R01–R12：observed: true 表示缺陷仍存在
pnpm exec tsx docs/review/s1-exit.ts     # S1 出口剧本，25 项，要本机 Chrome
```

`s1-exit.ts` 的关键是**先改再读**：改掉 JD 和 claim、重启之后回头看，才分得清「真冻住了」和「每次都去读当前值，恰好还没人改过」。

外壳自检开关不在 `pnpm check` 里，坏了没人知道，**改过界面要手动跑一遍**。每个开关验什么、配哪些环境变量、哪些会写数据目录，全文在 [docs/notes/self-checks.md](docs/notes/self-checks.md)：

| 开关 | 一句话 |
|---|---|
| `--ui-check` | 起真的 sidecar、读回真实数据，顺带扫路径泄漏。**「没有报错」不等于「渲染出了内容」**。`CV_WRITE_CHECK=1` 连写路径一起验 —— 只对复制出来的数据目录，`assit.sqlite-wal` 要跟着复制 |
| `--shot <图> [面板]` | 离屏渲染成 PNG，看对比度和一屏挤不挤；长表单加 `CV_SHOT_SIZE`，**拍不全等于没拍** |
| `--gui-check` | **照双击那条路启动**，问窗口里到底有没有数据（`--ui-check` 自己调 `boot()`，验不到这条） |
| `--web-check` | 内置浏览器：在合成页面上把桥、点击、全览、网申走一遍，打印 `WEB-CHECK OK`；**不碰任何招聘网站** |
| `--voice-check` | 模拟面试对话的状态机 + 本机中文声音，**不开麦**，打印 `VOICE-CHECK OK` |
| `--greet-check` | 招呼语：真模型给几个 BOSS 岗位各写一句看过不过闸门；`CV_GREET_CHAT=1` 在你点开的已有对话里写一句、读回、擦掉，**不发**。**不指 `ASSIT_DATA_DIR`（复制一份）不跑** |
| `--form-check` | 网申助手：真模型填三张合成网申表逐项比；`auto` / `live` 在真实页面上跑。**不指 `ASSIT_DATA_DIR`（复制一份）不跑** |
| `--agent-check` | 采集助手 / 找官网真跑一轮，会往岗位池里收。**不指 `ASSIT_DATA_DIR`（复制一份）不跑** |
| `--collect-check` | 照「采 BOSS」那条路真采一轮（借内置浏览器的登录态），前后打闸门，一个没收就回去看那一页。**不指 `ASSIT_DATA_DIR`（复制一份）不跑** |

## 改这一块之前先读

按功能的施工细节（日期、用户原话、对着真实页面修过的地方、踩过的坑）在 `docs/notes/` 里，CLAUDE.md 只留不变量。动到下面这些之前先读对应那份：

| 要改的 | 先读 |
|---|---|
| `jobs/`、`collectors/`（助手以外）、岗位池面板、采集源、自动采集 | [notes/pool.md](docs/notes/pool.md) |
| `kb/`、`drill/`、知识库面板、练习面板 | [notes/kb-practice.md](docs/notes/kb-practice.md) |
| `models/`（含 `models/providers/`）、`util/secrets.ts`、设置里的模型服务 | [notes/models.md](docs/notes/models.md) |
| `usecases/form.ts`、`usecases/form-agent.ts`、`forms/`、`web/form-scripts.ts` | [notes/forms.md](docs/notes/forms.md) |
| `usecases/auto-apply.ts`、点击意图里的提交 | [notes/auto-apply.md](docs/notes/auto-apply.md) + [notes/boundaries.md](docs/notes/boundaries.md) |
| `usecases/collect-agent.ts`、`find-site.ts`、`agent-kit.ts`、`collectors/web-search.ts`、`portal-page.ts` | [notes/agents.md](docs/notes/agents.md) |
| `WebHost.swift`、`BrowserWindow.swift`、`web/`（页面脚本、桥、点击） | [notes/browser.md](docs/notes/browser.md) |
| `apps/macos/` 的其余部分、打包、图标、原生绑定 | [notes/macos-shell.md](docs/notes/macos-shell.md) |
| `audio/`、`cv-transcribe`、模拟面试的语音对话 | [notes/audio.md](docs/notes/audio.md) |
| 自检开关、`docs/review/` 的脚本 | [notes/self-checks.md](docs/notes/self-checks.md) |
| `facts/claims-*.ts`、`facts/resume-import.ts`、`usecases/claims.ts`、经历要点面板 | [notes/claims.md](docs/notes/claims.md) |
| 数据放哪、谁是真源（全表） | [notes/data.md](docs/notes/data.md) |
| 守门测试各自断言了什么 | [notes/tests.md](docs/notes/tests.md) |
| 边界的来龙去脉 | [notes/boundaries.md](docs/notes/boundaries.md) |

## 仓库结构

pnpm workspace（`packages/*` + `apps/*`），TypeScript 全栈，ESM（`"type": "module"`，`module: NodeNext`，**相对 import 必须带 `.js` 后缀**）。

```
packages/contract/   Zod schema，三端共用的类型（claim / posting / profile / rubric / codemap / registry / sources）
packages/core/       全部领域逻辑，零 UI 依赖。main 直接指向 src/index.ts（TS 源码，不预编译）
  └ src/protocol/    外壳 ⟷ core 的调用契约：通道表、反向能力表、stdio 帧格式
  └ src/web/         内置浏览器：页面里跑的 JS 片段（两个平台共用一份）、HostBrowserBridge、自检
apps/cli/            assit 命令（commander）
apps/sidecar/        领域进程。229 个 handler，唯一打开数据库的进程，不认识任何外壳
apps/macos/          SwiftUI 外壳（唯一的图形外壳）+ cv-transcribe（本机转写的命令行小工具）。.build/ 已 gitignore
vendor/              第三方数据与许可登记（employer-registry、boss-city-codes）
tests/               91 个测试文件，全部在根 tests/ 下，不与源码同目录
docs/                DESIGN / plan / code-review / review / spike / archive
                     notes/ 是从 CLAUDE.md 搬出去的按功能施工细节，见上面那张表
                     plan-v2.md 是墓碑（正文只有一句「已合并到 plan.md」）；resource.md 只是来源索引
data/                gitignore，见下
```

`tsconfig.json` 是 project references（contract → core → cli → sidecar，均 `composite: true`）。tests 另有一份独立 tsconfig，所以根 `typecheck` 要串两段。

## 架构要点

### core 不知道自己跑在哪

不认识任何外壳，不起 HTTP 服务。**CLI 直接 import；图形外壳经 sidecar 进程。** 这样没有外壳也能全功能跑，而换外壳时被替换的只有外壳那一侧。

### 调用契约：一张表，管住每一个外壳

`packages/core/src/protocol/` 是**唯一真源**：

- `index.ts` —— `IpcProtocol`（235 个通道的参数与返回类型；**加通道要改三处**：这张表、底下的 `CHANNELS`、`package.json` 里 `gen:swift` 那串参数，少一处生成物里就没有它）、`HostProtocol`（13 项反向能力：前六条是 PDF / 对话框 / 重启，后七条是内置浏览器的 `host:web-*`）、`SHELL_ONLY`（6 个不进 sidecar 的纯外壳通道）、`ONE_WAY`（不等回执的单向通道）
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

`apps/macos/` 是 2026-09 用户另行决定的方向，**不是 plan 里的任何一个 S 阶段**；2026-09-18 Electron 外壳已整个删除，SwiftUI 成为唯一的图形外壳。
sidecar + 调用契约正是 plan §2.1「一个 core，按能力增加外壳」的落地；但 plan 的剩余工作量几乎都在 core，换外壳一条都不解决。
所以：**别把「Swift 外壳翻完了 N 个面板」当成 plan 的进度。** 全文见 [notes/macos-shell.md](docs/notes/macos-shell.md)。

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
| 知识库 | 你选的那个文件夹（没选过是数据目录里的 `kb/`） | 文件即真源，`kb_*` 表是索引；**App 不往文件夹里写**；你选的文件夹不进备份 |
| 密钥（模型 API key、邮箱密码、GitHub 令牌） | `secrets/secrets.json` | 一个都不进钥匙串；0600、**不进备份**；库和配置里只存引用名 |
| 个人资料里只存本机的几项（证件号码、紧急联系人） | `secrets/secrets.json`（`profile:<字段>`） | **一个字都不落进 `profile.yaml`**；清空一格 = 删掉，所以只能拿读回来的草稿去存 |
| 导入的简历模板 | `config/templates/` 文件 | 配置，跟着备份走；预览缓存在 `cache/`，带真名的预览只落系统临时目录 |

长的那几行全文见 [notes/data.md](docs/notes/data.md)。

**动主张状态之前先看这张表**（§11.4）。文件真源不等于数据库可丢弃：改 claim 状态要走 `setClaimField`，不能只改 DB（会被 `sync` 覆盖），也不能把 `writeFileSync` 塞进 SQLite 事务里当成能一起回滚（R08 就是这个）。跨介质写入走 `db/file-ops.ts` 的 prepared → committed → published 协议，`openDb()` 启动时自动恢复未完成的操作。

### 岗位池（细节见 [notes/pool.md](docs/notes/pool.md)）

- 两栏按挂牌分：挂在 BOSS 上的进 BOSS，挂在别处的进网申；同一个岗位两边都挂着就两栏都有
- 生命周期只有一个前提：**投递和它冻结的一切永远不动**。两条约定由测试守门：
  **新加一张指向 `jobs` / `postings` 的表，先在 `JOB_REFERENCES` 里表态**（`tests/maintain.test.ts` 扫全部外键）；
  **存 artifact 指针的列，名字必须以 `sha256` 结尾**（回收按列名扫全库找引用，不维护清单）
- 采集目标只有一份：招聘类型和城市**存在 rubric 的 profile 里**，不在 `sources.yaml`（打分也看这两项，存两份会对不上）
- `facts/sources.yaml` 是真源，写回走 `parseDocument` 改节点，**不重新 `stringify`**（会把注释一次清空）
- 手动和自动采集共用 sidecar 里一把锁（`exclusive`）；要登录的平台**首轮必须人点一次、看过放行**才自动；风控锁着不碰

### 知识库与练习（细节见 [notes/kb-practice.md](docs/notes/kb-practice.md)）

- **App 不往知识库文件夹里写任何一个字节**（2026-10-07 用户定稿；这一块改过四次方向，别照着旧代码找）。题、每日一组、小结只进 App 自己的库，题源设置只进 `config/practice.yaml`
- 路径一律从 `kbPaths.*`（`kb/layout.ts`）取：`paths.kb` 只是**默认位置**，直接拿它拼会读错文件夹
- 出题先用笔记里本来写好的题（`drill/cards.ts`，改任何一条判据把 `CARD_VER` 加一），不够再请模型出；主题按路径 / 标签 / 标题认（`drill/topics.ts`），不依赖文件夹叫什么
- SM-2 仍然只有 `reviews` 一份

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

### SQLite

better-sqlite3 + WAL。连接初始化必须 `PRAGMA foreign_keys = ON`（SQLite 默认不开，不开则所有 `REFERENCES` 只是注释）—— `openDb()` 已经做了。

迁移是编号 SQL 文件 `packages/core/src/db/migrations/NNNN_*.sql`，不用 ORM 自动迁移。**SQL 文件是真源，但运行时读的是 `migrations.generated.ts`** —— core 会被打包进宿主进程，打包后按相对路径读目录会失效。改完 SQL 跑 `pnpm gen:migrations`；忘了会被 `tests/migrations.test.ts` 直接拦下。

人工确认闸门写成 CHECK 约束（`applications.confirmed_by_user ... CHECK (confirmed_by_user = 1)`），写在注释里的「恒为 1」挡不住任何东西。因为它恒为 1，所以它也**证明不了**真有人批准过 —— 授权证据另存。

### 模型路由：隐私是拦截，不是选项

`packages/core/src/models/`。统一接口是 `complete(task, messages, schema?)`，上层不该知道底下是 CLI 还是 API。
本机推理的探测、openai 参数按服务端改、`ProviderHttpError`、密钥文件的细节见 [notes/models.md](docs/notes/models.md)。硬规则：

- `max_visibility` 硬编码，设置页不提供放开的开关：`api:*` / `cli:*` 只能到 `public`，`local:*` 可到 `nda`。**`cli:*` 不是「本地」** —— 那些 CLI 照样把内容发到各自云端
- 两种失败必须分开：`PrivacyBlocked`（有候选但都扛不住这个敏感级 → 去配本地模型）vs `NoProviderAvailable`（压根没有可用的 → 去配 key）。降级链里不合格的 provider 是**跳过**，不是「降级到弱模型」；全都不满足就硬失败
- **本机 = 字面量回环地址 + 声明的引擎（`local_engine`），两个都要。** 回环地址后面可能是一条把请求转给云端的中转；没声明引擎的回环地址按 `api:` 算，不是 `local:`。记下的是你的声明，不是一份证明
- **云端接入点能到 `private`，但永远到不了 `nda`**（`accepts_private`，按接入点声明，没有全局开关）。`private` 是你自己的东西，`nda` 是你对别人的承诺
- **注册表里只有你配过的东西**，没有内置接入点；环境变量不当配置读（双击打开的 .app 读不到 shell 里的变量）
- 仓库的可见级决定能用哪些模型：GitHub 拉的带真实可见性，本地目录和压缩包默认按 `private` 算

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

### 经历要点从哪来（细节见 [notes/claims.md](docs/notes/claims.md)）

三个来源：代码仓库生成（`repomap:propose`）、手写（`claims:create`）、旧简历导入（`claims:extract-resume` → `claims:import-resume`，2026-10-13）。

- **三条都只建「待确认」**，亲手写的也一样。新建走 `facts/claims-create.ts` 的 `writeNewClaims`（同一套 file-ops 协议，`before_sha` 为 null），不走「写文件再 sync」
- **导入时模型只切分、不改写**：每条必须是原文子串；参与程度由原文用词推（`impliedLevel`），只能沿用或调低；个人贡献写成待填模板，正式版见到就拦；联系方式在发给模型之前删掉
- **确认 = 核实一次**：`setStatus('已确认')` 同一次提交写 `last_verified`。只改状态的话，`loadFactsOrThrow` 校验失败，所有简历都生成不了
- 个人贡献、核对清单在界面里能改（`WRITABLE_CLAIM_FIELDS` 加了 `boundary` / `interview_details`），参与程度仍只走 `setLevel`、原因必填

### 第三方文本是数据，不是指令

抓回来的 JD、爬来的面经、上传的 PDF 里会有针对 AI 的注入。边界声明本身挡不住注入，真正起作用的是：强制 schema 输出、`evidence` 必须是 JD 原文子串、注入词扫描**只打标不改分**。

### macOS 外壳（细节见 [notes/macos-shell.md](docs/notes/macos-shell.md)、[notes/browser.md](docs/notes/browser.md)）

`apps/macos/Sources/ChapterVerse/`，SwiftUI + AppKit，**唯一的图形外壳**。`App.swift` 的 `AppModel` 是唯一的状态持有者（`@MainActor`），面板只读它。
内置浏览器的页面脚本只在 `WKContentWorld.defaultClient` 里跑，脚本全是 core 给的，外壳里一个选择器都不写。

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

七个非直觉的坑，都踩过（全文在 notes）：管道里读出来的块必须按顺序喂进 actor；`NavigationSplitView` 的 detail 列是懒创建的（`--shot` 装的是 `ShotView`）；
`argv[0]` 是相对路径时先 `.absoluteURL`；代码里 new 出来的 `NSWindow` 要关掉 `isReleasedWhenClosed`；WebKit 开页失败只回调一次、什么都不画；
**`main()` 不能是 `async` 的**（async main 让 `app.run()` 之后主队列全死）；手工建窗口的 App 没有菜单栏，⌘V 在整个 App 里都是死的（`installMainMenu()`）。

**打包**：`pnpm package:macos` → `apps/macos/dist/ChapterVerse.app`。带的必须是跑打包脚本的那个 node（原生模块按 ABI 编译）；`.node` 不进 bundle（外壳用 `ASSIT_SQLITE_NATIVE_BINDING` 指过去）；
vendor 两个目录都要带；打包后不再看仓库里的 `data/`，**但 defaults 域是共用的**（拿 debug 版测窗口、全览这类偏好会改到用户那份，测完 `defaults delete`）；首次启动必须自己能走通。
**不要在 `node_modules` 里就地 rebuild 覆盖 better-sqlite3 的 `.node`** —— CLI 和全部测试会当场全挂。

## 测试

vitest，`environment: node`，`testTimeout: 20000`，只收 `tests/**/*.test.ts`。测试不依赖任何外壳，纯 Node 就能跑。

标准夹具写法（见 `tests/helpers.ts` 与任一测试文件）：`mkdtempSync` 造临时目录 → `process.env.ASSIT_DATA_DIR = dir` → `openDb()`；`afterEach` 关库、`delete` 环境变量、`rmSync`。造主张用 `seedClaimFile()` 而不是直接 `INSERT INTO claims` —— 一条没有真源文件的主张在 `setClaimField` 之后存不住，那正是它要挡的。记投递用 `recordApp()`。

`helpers.ts` 里还有 `seedProfileFile()`、`makeClaim()` / `makeProfile()`，以及路由测试用的 `fakeProvider()` / `registryOf()`。

四组守门测试是「声称不算数，断言才算数」的证明，不该省。改到相关模块时它们必须跟着走（每个文件断言了什么的全文见 [notes/tests.md](docs/notes/tests.md)）：

| 文件 | 守什么 |
|---|---|
| `guard` | 待确认 claim 的最终 PDF 抛错；待补指标成占位符；「参与」不出现越级词 |
| `template-preview` | 导入的模板加不了字、藏不了占位符；试排失败不落盘 |
| `router` | `private` 载荷只有云端时抛 `PrivacyBlocked`；没 key 与敏感级不够分得开；空配置没有内置接入点 |
| `local-inference` | 本机推理探测只碰 127.0.0.1、不写配置、不替人挑；没声明引擎到不了 nda |
| `dedup` / `redact` | 两个去重 key；脱敏 |
| `protocol` | 每个通道都有实现、sidecar 不认识外壳、Swift 生成物没漂移、交给页面的脚本不含 fetch / click / submit |
| `sidecar` | 真起进程走真实帧，帧在任意字节处被切开都能拼回来 |
| `shell-style` | sheet / NSHostingView 只经 `paperSheet` / `paperHost`，不出现系统按钮样式 |
| `web-scripts` / `boss-dom` / `web-click` | 页面脚本；BOSS 读页面与风控上锁（没登录不算风控、不占首次采集那 1 页）；点击的红线 |
| `maintain` / `collect-target` / `pool-manage` | 岗位池生命周期与保护名单；采集目标落到各站的参数；删与「别再收」、手动录入 |
| `transcribe-engine` / `mock-talk` | 本机转写引擎顺序、不提云端；对话模式的落库规则 |
| `openai-provider` / `secrets` | 参数按服务端点名改；密钥文件不进备份、没指临时数据目录就抛错 |
| `find-site` / `collect-agent` | 找官网不替人订阅；采集助手给不出网址、BOSS 首轮不碰、只收页面上有的公司名 |
| `form-fill` / `form-agent` / `auto-apply` | 网申三类字段与快照；模型写不进值、紧急联系人不填本人；自动投递那条窄路（BOSS 只点「立即沟通」和聊天页的「发送」、不点第二次；招呼语写进对得上的对话、BOSS 已经发过就不叠着发） |
| `greeting` | 招呼语草稿过闸门：越级用词、没出处的数字（JD 的不算）、编出来的要点、超长都退回模板；材料不收待确认 / nda、提示词里没有联系方式 |
| `kb-folder` / `kb` / `daily` / `kb-practice` | **App 不往知识库文件夹写一个字节**；读取；每日一组；按知识库出题 |
| `claims-create` | 新建、导入的要点一律待确认；越级用词当场拦；导入只收原文、参与程度不往上抬、联系方式不进提示词；确认写核实日期 |
| `discipline` | DESIGN §12.3 四条纪律（读语法树）：路由表里的任务都有调用方；CLI 的 option 都被读到；字符串里没有「还没做 / 暂不支持」；没有提交表单的写法 |

**改闸门时要用变异验它会变红。** 一个不会变红的闸门比没有闸门更糟（这在本仓库真实发生过两次）。

## 边界

全文（每条的来龙去脉、用户原话和日期）见 [notes/boundaries.md](docs/notes/boundaries.md)。

- **投递默认由用户在招聘网站亲手完成，再显式记录。** 生成、预填或程序成功退出都不是送达证明，不做无人值守海投。
  唯一的例外是「自动投递」（2026-10-05 用户要求）：只跑你放进待投队列的岗位、一轮最多 10 个，提交只走 `usecases/auto-apply.ts` 那条窄路，看到成功提示才记投递。
  2026-10-13 同一个口子扩到 BOSS（「完善官网自动网申 + Boss」）：只挂在 BOSS 上的岗位点「立即沟通」，再在聊天页写进**你确认过的那一句招呼语**
  （模型按岗位写草稿、过越级和出处数字的闸门，两种模式都等你看过再发；写之前核对对话是这个岗位的、你还没发过东西；审核后提交由你按「发送」，直接提交替你点），
  不发简历、不点聊天页里别的东西；开页和点击都先记账、首次采集没确认 / 已暂停不开页、一天最多 20 次、撞上验证当场暂停 BOSS
- **自动填表做，自动提交不做（§7.2）。** 登记字段从档案照抄、**不经过模型**；叙事字段**先展示、人确认后再写入**；决策字段不替人做决定（网申助手只填你明写的预设，单列让你核对）。
  改写不能突破 claim 的 `responsibility_level` 且必须记录 `claim_ids`；填表结果进快照
- 采集借用户自己已登录的浏览器会话，串行、限频，遇验证码/风控即停，不绕过
- **内置浏览器零注入（DESIGN §4.2 ⑤）。** 工具不发任何请求，让真实页面自己发；页面里只「读 DOM、滚动」，填表只写值和一个 `data-cv-ref`。不包 `fetch` / `XMLHttpRequest`
- **侧栏不点页面；助手的点击只用来浏览。** 侧栏和外壳里没有点「沟通」「投递」「提交」的代码路径；能不能点在 core 判（`web/click.ts`），
  唯一能发出点击的是 `HostBrowserBridge.click`。验证码、滑块不点
- 默认不存 HR 姓名职位（存加盐的用途限定标识）；手动录入的面经带他人姓名时提示去标识化
- **密钥一个都不进系统钥匙串**：全在 `<数据目录>/secrets/secrets.json`，`util/secrets.ts` 是唯一读写口，不进备份。**测试里没指 `ASSIT_DATA_DIR` 就碰这个文件当场抛错**
- **这个工具不录音**（§8.5），只导入你自己录好的文件，存原件，音频按 `nda`。**唯一的例外是模拟面试**（那一场没有第二个人）：麦克风缓冲一个字节都不写盘，
  识别必须 on-device，本机模型不可用时直接拒绝、不退回服务端识别。别把这条例外扩大到真实面试
- **转写默认本机，云端逐次可选**：云端要对某一个接入点单独声明 + 每次转写再确认一次；**它永远不是本机失败后的自动兜底**
- 借用第三方代码前先核许可，并在 `vendor/THIRD_PARTY_NOTICES.md` 记一笔（来源、commit、许可、用在哪、借了什么）。BossHunter 是 PolyForm Noncommercial，**只读架构不碰代码**

## 写代码时

- **注释只写「为什么」**，尤其是写下某个反直觉决定的理由和踩过的坑。本仓库现有注释基本都是这种密度，保持它
- 界面文案按 [docs/copy.md](docs/copy.md) 写：简洁、克制、准确，不在界面上解释「为什么这么设计」（那是注释和 DESIGN 的事），同一个东西全界面一个名字。**core 里会原样上屏的报错、提示、`why` / `reason` 同样是界面文案**；给模型的提示词和观察、面试官的台词不算。不出现文件系统路径和命令行调用（`--ui-check` 会拦）。Swift 里拿 core 的字做比较的地方（`hasPrefix("经历要点 ")`、`contains("风控")`）改 core 文案时要一起改
- 日期用 `todayLocal()`，不要 `toISOString().slice(0,10)` —— 那是 UTC，在 UTC+8 的凌晨会给出「昨天」
- 不要用「测试全绿」推导某条跨模块链路已经可靠；README 和 plan 里的「已有」与「不能据此声称完成」两栏是分开的
- 不要把旧 M0/M1 阶段标签当当前完成度
- **方向还没定的需求，先定稿再上闸门级实现。** 先给用户看一页设计或截图、问清楚再写。主线（事实 → 简历 → 投递 → 备战 → 复盘）上的东西照闸门标准做；
  探索性的先出最薄的一版，用户真用过一次再补变异测试和加固。理由：知识库 2026-10-04 到 10-07 改了四次方向，每次都是完整实现加变异测试、然后删掉
