# 知履 Zhilv

**让真实经历，走向下一程。**

本地优先的个人求职工作台：整理真实经历与代码证据，按 JD 制作简历，筛选和记录投递，再把面试复盘连接到下一次准备。

> 经历与证据 → 主张复核 → 定制简历 → 人工投递与冻结快照 → 跟踪与备战 → 面试复盘与复习

[设计文档](docs/DESIGN.md) · [最终实施计划](docs/plan.md) · [代码审查](docs/code-review.md) · [参考来源](docs/resource.md)

产品名推荐“知履”；当前命令仍为 `assit`，包名仍为 `@assit/*`，数据位置保持兼容。

## 当前状态

2026-09-13 已有 CLI 与 Electron/React 桌面端，支持事实库、仓库分析、岗位池、评分、单模板 PDF、投递记录、邮件事件、录音／复盘、题库与复习。GitHub 选择／压缩包导入是当前工作区中的新增功能。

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

## 桌面端

```bash
pnpm desktop:native
pnpm desktop
pnpm desktop:build
```

Node 与 Electron 的 better-sqlite3 绑定分开保存；`desktop:native` 准备 `apps/desktop/native/` 下的 Electron 绑定，不覆盖 Node 测试使用的绑定。ABI 由当前运行时决定，不在文档写死版本号。

桌面已有岗位生成 PDF、主张确认、投递事件、录音、复盘和复习入口。最终版本关联、更多筛选、排期／备战等剩余工作以最终计划为准。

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
pnpm test
pnpm typecheck
pnpm desktop:build
pnpm exec tsx docs/review/reproduce.ts
```

审查基线：633 测试通过，类型检查和桌面构建通过，实际 Electron 空库与 PDF 烟测通过。最后一条是缺陷复现脚本，`observed: true` 表示问题仍存在；它使用临时合成数据，不调用真实模型或招聘服务。

```text
packages/contract/   Zod 契约
packages/core/       facts、repomap、jobs、collectors、scoring、resume、apply、mail、
                     audio、interview、drill、models、db、usecases
apps/cli/            CLI
apps/desktop/        Electron 主进程、preload、React 面板
vendor/              实际采用的数据与许可登记
scripts/             运行与构建辅助
tests/              功能与守门测试
docs/               设计、唯一计划、审查、历史归档
```

## 备份

**facts 不是唯一不可重建的数据。** 还要保留 SQLite 中的投递、题目、会话、回答和复习记录，以及 artifacts 中的历史 PDF/JD、配置与必要附件。仅把 `data/facts` 放进私有 git 不能完成全量备份。

一致性备份、恢复校验和跨文件／DB 恢复协议列为最终计划 S0.1。在该功能完成前，备份时退出所有使用同一数据目录的 CLI／桌面进程，再完整复制数据目录；恢复到独立目录核验。模型／邮箱凭据存放在系统凭据后端，数据备份不等于凭据备份。
