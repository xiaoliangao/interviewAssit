# Chapter & Verse

本地优先的个人求职工作台：整理真实经历与代码证据，按 JD 制作简历，筛选和记录投递，再把面试复盘连接到下一次准备。

> 经历与证据 → 主张复核 → 定制简历 → 人工投递与冻结快照 → 跟踪与备战 → 面试复盘与复习

[设计文档](docs/DESIGN.md) · [最终实施计划](docs/plan.md) · [代码审查](docs/code-review.md) · [参考来源](docs/resource.md)

产品名 **Chapter & Verse（CV）**，取自英文成语 *chapter and verse*「把出处一字不差地指出来」；缩写恰好是 CV，也就是简历本身 —— 名字说的是方法，缩写说的是产物。

**标语待定 —— 原来那句「让真实经历，走向下一程」随「知履」一起去掉了**（它和「履」的双关，换了名就不成立）。暂时不设，别顺手补一句占位。

2026-09-20 从「知履 Zhilv」改名。只改用户可见层（显示名、窗口标题、`.app`、Swift 模块与可执行文件 `ChapterVerse`、自检开关 `CV_*`、应用图标）；**命令 `assit`、包名 `@assit/*`、应用 ID `dev.assit.interview`、数据目录 `ASSIT_DATA_DIR` 一律未改** —— 这四项是兼容面，动了旧安装就认不回自己的数据。

## 当前状态

已有 CLI 与 SwiftUI（macOS）图形外壳，支持事实库、仓库分析、岗位池、评分、多模板 PDF、投递记录、邮件事件、排期、练习与复习、模拟面试、录音导入与本地转写、逐题复盘。

2026-09-18 起 Electron/React 那份外壳已整个删除：领域逻辑跑在独立的 sidecar 进程里，外壳只负责画界面和六项反向能力。换外壳时被替换的只有外壳那一侧。

跨模块流程仍在完善。审查确认了无依据数字可进入简历、评分失效与历史覆盖、事件乱序、事实恢复、自由回答敏感级、压缩包执行边界等问题；细节和隔离复现见 [代码审查](docs/code-review.md)。浏览器扩展、配对 HTTP、MCP、完整备战／文字模拟入口尚未实现。不要把旧 M0/M1 阶段标签当当前完成度。

## 快速开始

需要 Node.js、pnpm；实际版本约束见 [package.json](package.json)。

```bash
corepack enable
pnpm install
pnpm assit init
```

编辑 `data/facts/profile.yaml` 和 `data/facts/claims/*.json`：档案保存登记事实，claim 保存经历、责任、边界、指标和证据。模型可以建议措辞，采用前需要核对原始事实。

```bash
pnpm assit validate
pnpm assit sync
pnpm assit resume --jd jd.md --target backend
```

输出在 `data/out/`，包括 HTML、PDF（依赖可用渲染器）和 bullet ↔ 证据对照表。`--draft` 生成草稿，`--rewrite` 使用配置的模型。遇到渲染失败应检查实际产物，HTML 不等于可投递 PDF。

## 图形外壳（macOS）

```bash
cd apps/macos && swift build
./.build/debug/ChapterVerse                    # 开发期直接跑
./.build/debug/ChapterVerse --ui-check         # 不开窗口，走真实调用并把读回的正文打出来
./.build/debug/ChapterVerse --shot out.png     # 离屏渲染成图
```

开发期它用仓库里的 `tsx` 起 sidecar。打包成 `.app`：

```bash
pnpm package:macos          # → apps/macos/dist/ChapterVerse.app，约 111MB
```

`.app` 里自带一个 node、一份 esbuild 打好的 sidecar 和 better-sqlite3 的原生绑定，
不依赖仓库和 node_modules。打包后数据目录不再看仓库里的 `data/`，默认落在
`~/.assit-interview/data`（要指到别处就写 `~/.assit-interview/config.json` 的 `dataDir`）。
不签名，第一次双击会被 Gatekeeper 拦一次，右键「打开」放行。

> **当前这台机器编不了 Swift**：macOS 27 的 SDK 把 `@State` 实现成了宏，
> 而宏插件只随 Xcode 分发，Command Line Tools 里没有。装完整 Xcode 并
> `sudo xcode-select -s /Applications/Xcode.app` 之后 `swift build` 和打包才能跑。
> 和仓库代码无关 —— 任何用了 `@State` 的 SwiftUI 文件都编不过。

better-sqlite3 的原生绑定按宿主 ABI 编译，仓库里保留 Node 那一份，不要就地 rebuild 覆盖它。

外壳里已有：今日、岗位池、投递管线、事实库、主张账本、简历、代码仓库、练习（八股／算法／学习路线／今天该复习）、模拟面试、面经（逐题复盘／录音存档）、设置。

## 常用命令

以下在仓库内使用 `pnpm assit <命令>`；参数以 `--help` 为准。

| 命令 | 用途 |
|---|---|
| `init` / `validate` / `sync` | 初始化、校验、同步事实库 |
| `authors <path>` / `scan` | 查看 git 身份、确定性结构扫描与归因 |
| `propose --repo <name>` | 根据本人参与模块生成待确认候选；archive 支持仍有审查记录中的缺口 |
| `resume --jd <file>` | 从已复核事实生成针对岗位的简历 |
| `ingest --clipboard` | 手动粘贴岗位入库 |
| `collect` / `sources` | 公开来源采集及健康度 |
| `score` / `why <jobId>` | 规则评分、查看证据；历史覆盖问题待修复 |
| `ignore <jobId> --reason <原因>` / `rubric-review` | 记录忽略原因、复盘选择偏差 |
| `reparse` | 用当前解析规则重新处理岗位 |
| `providers` / `doctor` | 查看模型路由与环境诊断 |

仓库分析先填正确作者身份。结构扫描不调用模型；模型解读的出处存在不等于断言正确，候选仍需人核对责任和边界。没有 git 历史的包不能把未知归因当作 0% 或伪造提交。

## 数据与模型

默认数据目录是 `data/`（已 gitignore），可通过 `ASSIT_DATA_DIR` 指定。CLI 模型也可能调用云端；只有符合载荷敏感级的 provider 才可使用。私有代码、回答、转写及其摘要应保持来源敏感级；本次审查发现的传播缺口见 R11。

投递由用户在招聘网站完成，再显式记录；生成、预填或程序成功退出都不是平台送达证明。系统的目标是可追溯的辅助工作流。

## 开发与验证

```bash
pnpm check                              # typecheck + build + test，提交前跑这个
pnpm exec tsx docs/review/reproduce.ts
```

当前基线：55 个测试文件／982 测试通过，类型检查与构建通过，外壳 `--ui-check` 能起真实 sidecar 读回数据。最后一条是缺陷复现脚本，`observed: true` 表示问题仍存在；它使用临时合成数据，不调用真实模型或招聘服务。

```text
packages/contract/   Zod 契约
packages/core/       facts、repomap、jobs、collectors、scoring、resume、apply、mail、
                     audio、interview、drill、models、db、usecases
apps/cli/            CLI
apps/sidecar/        领域进程，唯一打开数据库的那个
apps/macos/          SwiftUI 外壳
vendor/              实际采用的数据与许可登记
scripts/             运行与构建辅助
tests/              功能与守门测试
docs/               设计、唯一计划、审查、历史归档
```

## 备份

**facts 不是唯一不可重建的数据。** 还要保留 SQLite 中的投递、题目、会话、回答和复习记录，以及 artifacts 中的历史 PDF/JD、配置与必要附件。仅把 `data/facts` 放进私有 git 不能完成全量备份。

一致性备份、恢复校验和跨文件／DB 恢复协议列为最终计划 S0.1。在该功能完成前，备份时退出所有使用同一数据目录的 CLI／桌面进程，再完整复制数据目录；恢复到独立目录核验。模型／邮箱凭据存放在系统凭据后端，数据备份不等于凭据备份。
