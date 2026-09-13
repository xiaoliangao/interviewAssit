# Assit-interview 完成度对账与优化方案（v2）

对账基线：`docs/DESIGN.md`（2026-09-13 版）。代码基线：`410e053`。
方法：`pnpm test` / `pnpm typecheck` / `electron --smoke` 实跑；SQLite 与 `data/facts` 实查；core 20 个模块、桌面端 9 个面板、CLI 34 个子命令逐个读；关键问题读源码核实，其中一处实测复现。

本文分四部分：**一、完成度对账**（按 DESIGN 章节）；**二、架构优化**；**三、开发方案**（完整路线图，不砍设计内的任何功能）；**四、设计优化**（原则层与文档修订）。

---

## 一、完成度对账

### 1.0 总表

| DESIGN 章节 | 完成度 | 一句话 |
|---|---|---|
| §2 八个面板 + 设置 | 🔶 面板 9/9 存在，内容约四成 | 每个面板都接了真 IPC，没有占位页；但对照 §2.2 逐条内容，多数面板缺一半 |
| §2.3 四条连接线 | ❌ 0/4 完整贯通 | 岗位→简历、投递→邮件→日历→备战、面试→错题→题库、面试→账本降级，每条都断在一处 |
| §4 岗位采集 | 🔶 通道 0/A 完整，通道 B 缺详情页与扩展 | 粘贴、Greenhouse/Lever/Ashby/JSON-LD、腾讯/字节、注册表、AccessGuard、BOSS/51job 列表旁听全在；猎聘/智联、详情页、扩展全无 |
| §5 事实库 | ✅ core 完整，UI 缺三块 | 三层结构、账本、项目解析三层求交、简历生成全部在 core；桌面端无主张确认、无项目图谱、无简历版本 |
| §6 可解释打分 | ✅ | 三态、三段式、evidence 子串校验、注入打标全在；技术栈缺「任选」语义（实测误判） |
| §7 投递、填表、追踪 | 🔶 快照 ✅，填表无入口，追踪写入路径为零 | `application_events` 今天没有任何写入方 |
| §8 面试训练 | 🔶 录音、深挖、逐答分析 core 完整；UI 缺出题与转写；反向边不持久 | TechSpar 试用未做；模拟面试未做 |
| §9 题库与复习 | ✅ 核心完整，看板缺三项 | SM-2、错题加权、练习/复习双入口、大纲全在；连续天数/热力图/遗忘曲线无 |
| §10 模型接入 | ✅ 路由与隐私拦截完整 | 脱敏对非代码载荷有严重误删（P0）；两个任务无调用方；成本恒空 |
| §11 数据模型 | ✅ | 全部表、plan.md 补的五张表、CHECK、PRAGMA、8 个迁移全在 |
| §12 技术选型 | 🔶 | `apps/extension`、`apps/mcp` 不存在；PDF 用系统 Chrome 而非 printToPDF |
| §13 风险与合规 | ✅ | 全部硬约束有代码落点；备份无脚本；面经去标识化提示无 |
| §14 路线图自评 91% | 实核 **61/70 ✅ + 2 🔶**，约 87% | 差距集中在 M2 扩展、M3 事件写入、M4 反向边持久化 |

**三种口径的完成度**：按路线图勾选约 87%；按 §2.2 面板内容约 40%；按 §2.3 连接线 0/4。路线图勾的是 core 能力，面板内容和连接线是用户真正能操作的东西。

### 1.1 §2 面板逐项

| 面板 | §2.2 要求 | 有 | 缺 |
|---|---|---|---|
| **今日** | 日程条、今日刷题、新增高分、邮件待确认、超 14 天无回复、周日复盘 | 新增高分；另有首轮闸门、风控锁、未打分、采集源异常、别名待确认（自述「界面还没做」） | 日程条、刷题、邮件待确认、超 14 天、周日复盘 |
| **岗位池** | 主视图列含 coverage；score_trace 展开；筛选：分数、城市/通勤、薪资、外包、大小周、学历、技术栈命中；动作：加入候选 → 生成简历 → 标记已投 / 忽略记原因；采集源健康度 | 列、trace 抽屉、分组（投递方式→公司→岗位）、健康度、粘贴入库、标记已投、忽略（`window.prompt`） | 筛选只有分数/coverage/职能/搜索/隐藏硬门槛；无排序；**无加入候选、无生成简历** |
| **投递管线** | 看板五列；卡片展开冻结快照（JD / PDF 可下载 / 话术 / 表单 / 回执 / 时间线）；漏斗按渠道 / 简历版本 / 岗位类型；邮件事件人工确认位 | 表格、漏斗（分数段 / 渠道 / 职能）、快照抽屉 | 看板；快照只显示 PDF 字节数不能打开；无时间线；漏斗缺简历版本维度；**无事件确认、无手动加事件** |
| **事实库 & 简历** | 档案 / 主张账本 / 项目图谱 / 简历版本四子页 | 档案（可编辑）、求职意向、网申缺口回流、主张（只读） | **主张确认**；项目图谱；简历版本 |
| **面试训练** | 排期（从管线流入 + 备战页）、模拟面试、项目深挖、录音复盘、参考题库 | 面试录音面板（完整）、复盘面板（会话 / 问答 / 自评 / 分析 / 成稿） | 排期与备战页；模拟面试；**按主张出题（probe 仅 CLI）**；转写按钮；录音 ↔ 会话关联 |
| **练习**（§9.4） | 大纲 × 覆盖度、专项练 | 全部 | — |
| **题库 & 复习** | 今日队列、错题本按来源加权、看板（连续天数 / 热力图 / 遗忘曲线 / 积压） | 队列、错题本、主张追问历史、按主题统计 | 面经拆题（仅 CLI）、答案编辑（仅 CLI）、连续天数、热力图、遗忘曲线 |
| **设置** | 只放真配置 | 模型接入点（协议 / base_url 归一化 / 钥匙串 / 真发测试） | 邮箱登录、本地转写引擎状态、浏览器桥状态 |

### 1.2 §2.3 四条连接线

| 连接线 | core | UI | 断点 |
|---|---|---|---|
| 岗位卡 → 生成简历 → 选主张 → 投递卡快照 | ✅ `generateResume` / `recordApplication` | ❌ | 桌面端没有生成简历的入口；投递要人去文件系统选 PDF |
| 投递卡 → 邮件解析邀约 → 日历 → 备战页 | 🔶 IMAP / 分类 / `.ics` 在，**写事件的路径为零** | ❌ | `mail scan --apply` 声明未读；`logApplicationEvent` 无调用方；无备战页 |
| 面试 / 录音 → 错题 → 题库 | ❌ | ❌ | 答砸的问答不会自动进 `questions`，只能手动加 |
| 面试 → 主张降级 → 事实库 | 🔶 `recordAnswer` 写 SQLite | ✅ 复盘面板 | 不写 `claims/*.json`，下一次 `sync` 覆盖回去 |

### 1.3 §4 采集逐项

| 项 | 状态 | 证据 |
|---|---|---|
| 4.0 粘贴入库 | ✅ | `jobs/ingest.ts` `pastedPosting`；CLI + `PasteJob.tsx` |
| 4.1 A1 Greenhouse / Lever / Ashby | ✅ | `collectors/platforms.ts`，27 个契约测试 |
| 4.1 A1 Moka / 北森 / 大易 | ❌ | `collectableEntries` 显式排除；只能靠通用 JSON-LD 兜 |
| 4.1 A2 腾讯 / 字节 | ✅ | `cn-portals.ts`；字节 `browser_ua` 闸门 |
| 4.1 A2 百度 / 网易 / 美团 / 京东 / 小米 → 通道 B | ❌ | 无 matcher |
| 4.1.1 雇主注册表 + doctor + sync | ✅ | 32 家；`registry-sync.ts` 钉 sha、plan/apply 分离 |
| 4.2 BrowserBridge + AgentBrowserCliBridge | ✅ | `bridge/types.ts`、`bridge/agent-browser-cli.ts` |
| 4.2 只旁听零注入、城市码、风控码 + 关键字、AccessGuard | ✅ | `cdp-run.ts`、`guard/access.ts`；但 `trip()` 把任何带码判定都记成 `code_37` |
| 4.2 **详情页阶段** | ❌ | `guard/access.ts:49` 定义 `detail: 100` 预算，内核从未消费；BOSS `jd_text` 为「标题 + 技能 + 年限 + 学历」拼接 |
| 4.2 扩展（角标 / 填表 / 确认） | ❌ | `apps/` 只有 cli、desktop |
| 4.3 51job matcher | ✅ | `matchers.ts`（列表） |
| 4.3 猎聘 / 智联 | ❌ | `CdpNotImplemented` |
| 4.4 AccessGuard 开页前记账、按平台锁、首轮闸门人放行 | ✅ | 21 个测试 |

### 1.4 §5–§6 事实库与打分

| 项 | 状态 | 备注 |
|---|---|---|
| 5.1 三层分表铁律 | ✅ | `profile_*` 永不经过模型 |
| 5.2 档案、证书有效期、`preference_defaults`、`profile_field_requests` | ✅ | |
| 5.3 账本 + `code_evidence` + `artifact_evidence` | ✅ | zod strict |
| 5.4 结构层 / 归因层 / 求交 / 解读层 / 增量游标 | ✅ | `evidence_refs` 指不回文件即丢弃 |
| 5.4 可视化 HTML | ❌ | `repos.arch_html` 列从未写入 |
| 5.5 git 证据采集器 | ✅ | `gh` PR 映射（可选）未做 |
| 5.6 选主张 / 改写 / 渲染 / 对照表 / `resume_bullets` | ✅ | |
| 5.6 ASu 18 套模板 | ❌ | `render.ts` 单一自写模板 |
| 5.6 BOSS 在线简历形态 | ❌ | |
| 5.6 桌面端入口 | ❌ | |
| 5.7 非程序员降级 | ✅ | |
| 6.1 三态、排序不乘 coverage | ✅ | |
| 6.2 薪资 / 技术栈 / 城市 / 学历 / 外包 / 大小周 | ✅ | 技术栈缺任选语义：腾讯 JD「Go、Python、Node.js 等至少一门」被判三项全必需，`core_stack` 13/40 并触发封顶 |
| 6.2 通勤时间 | ❌ | |
| 6.3 三段式 + trace + `rubric_version` hash | ✅ | `profile_version` 只 hash 主张 id 列表，与打分依赖无关 |
| 6.4 三道防注入 | ✅ | ① 更强：JD 根本不进模型 |

### 1.5 §7–§9 投递、面试、题库

| 项 | 状态 | 备注 |
|---|---|---|
| 7.1 四份内容寻址快照、人工确认 CHECK | ✅ | |
| 7.2 三类字段分治、`form_field_map` 学习、绝不提交、`@e` 定位、DataTransfer | ✅ core | `forms/`，23 个测试 |
| 7.2 入口 | ❌ | CLI 与桌面端都没有；叙事字段的改写生成函数也不存在，`applyPlan` 只等待 `approvedNarratives` |
| 7.3 IMAP 只读 + 白名单 + 脱敏 + 钥匙串 | ✅ | |
| 7.3 MCP 工具集、内置 agent | ❌ | |
| 7.3 规则判不了走模型 | ❌ | `classifyBySubject` 返回 null 后无下一步；`email_classify` 全项目无调用 |
| 7.3 事件写入 | ❌ | `--apply` 死；`logApplicationEvent` 零调用点；「`assit event add` 兜底」不存在 |
| 7.4 `.ics` + 复习 claim 列表 + 提前一小时 | ✅ | |
| 8.1 TechSpar 3 天试用 | ❌ | 未开始 |
| 8.2 项目深挖（`git show` → 有 basis 的追问） | ✅ core / ❌ UI | |
| 8.2 反向边 | 🔶 | 见 1.2 |
| 8.3 打字作答 ✅、本地转写 ✅、TTS（设计已移出 MVP） | ✅ | 转写无 UI |
| 8.4 手动录入 + AI 拆题 + 两层解答 | ✅ CLI / ❌ UI | |
| 8.4 面经爬取 | ❌ | |
| 8.5 应用内录制 | ✅ | 同意时间戳主进程盖章、崩溃留半截 |
| 8.6 逐答分析 → 个人面经 | ✅ | `publicOnly` 整轮挡并报数 |
| 9 错题本、SM-2、练习 / 复习双入口、大纲 | ✅ | |
| 9 每日任务「由近期面试岗位技术栈共同决定」 | ❌ | 只按到期 |
| 9 看板：连续天数 / 热力图 / 遗忘曲线 | ❌ | 有按主题与最弱题 |

### 1.6 §10–§13 模型、数据、合规

| 项 | 状态 | 备注 |
|---|---|---|
| 10.1–10.3 三类 provider、按任务路由、`max_visibility` 硬编码、`PrivacyBlocked` | ✅ | 10 个路由测试 |
| 10.2 六个任务 | 🔶 | `jd_extract`、`email_classify` 无调用方；`assit providers` 打印的表有两行是空的 |
| 10.2.1 设置页接入点 | ✅ | |
| 10.3 脱敏 | ❌ **P0** | `complete()` 对非 public 载荷默认 `signatures` 级，自然语言被整段删；实测 336 字 → 16 字 |
| 10.4 用量 | 🔶 | token 记了，`cost_cents` 恒 null，无看板 |
| 10.5 CLI 探测 ✅、结构化输出降级 | 🔶 | 各调用方自己 parse，无统一「解析失败重试」 |
| 11 全部 DDL + 两个 key + CHECK + PRAGMA | ✅ | |
| 11.5 `rubric-review` | ✅ CLI / ❌ UI | |
| 12 `apps/extension`、`apps/mcp` | ❌ | |
| 12 PDF | 🔶 | 系统 Chrome headless；桌面端未用 `printToPDF`，打包的 .app 仍要求装 Chrome |
| 12.1 三类守门 + 脱敏守门 | ✅ | |
| 13.1 平台风险 | ✅ | |
| 13.2 他人信息 | 🔶 | 面经录入无去标识化提示 |
| 13.3 录音 | ✅ | |
| 13.5 凭据 | ✅ | shell 出 `security` / `secret-tool`；**Windows 无后端** |
| 13.7 诚实性七条 | ✅ | 「超 N 天未确认自动转已过期」只有 validate 提示，无自动转换；`claim_events.source` 的 `expiry_job` 枚举已预留 |
| 13.9 许可证 | ✅ | 9 条登记，5 条待办 |
| 13.10 备份 | 🔶 | README 指引，无脚本 |

### 1.7 §14 路线图实核

| 阶段 | 自评 | 实核 | 差在哪 |
|---|---|---|---|
| M0a / M0b / M1 / M1.5 | 全 ✅ | 全 ✅ | — |
| M2 | 10/13 | 14/17 ✅ + 1 🔶 | 扩展骨架、角标 ❌；表单填写 core ✅ 无入口 🔶；另有未列入清单的详情页阶段 ❌ |
| M3 | 3/5 | 2/5 | 「事件待确认位」那一勾不成立：没有写入方 |
| M4 | 7/8 | 6/8 + 1 🔶 | 反向边不持久 |
| M5 | 8/9 | 8/9 | 面经爬取 ❌ |
| ⏸ 自用一周 | 未做 | 未做 | `profile.yaml` 全模板值，`claims/` 1 条示例，`repos.yaml` 空，30 个岗位来自一次腾讯采集 |

### 1.8 已核实的四个 P0

| # | 问题 | 位置 | 后果 |
|---|---|---|---|
| 1 | 非 public 载荷的默认脱敏把自然语言 prompt 整段删掉 | `models/complete.ts:14`、`redact.ts:132` | 配好本地模型后对私有仓库 `propose`，解读层拿不到文件列表，结论全被丢弃，产出为空；含 private 主张的改写与逐答分析同样受影响 |
| 2 | 反向边只写 SQLite | `interview/session.ts:137`、`facts/sync.ts:121-139` | 真实面试答砸 → 降级 → 下一次 `sync` 覆盖回去 |
| 3 | 投递事件没有写入方 | `cli/index.ts:1493` 声明 `--apply` 未读；`logApplicationEvent` 零调用 | 邮箱追踪、日历、漏斗的后半段全部空转 |
| 4 | 技术栈任选语义缺失 | `jobs/parse.ts:332` | 「至少一门」判成全部必需，国内 JD 常见句式，系统性压分并触发封顶 |

---

## 二、架构优化

### 2.1 脱敏责任归调用方（P0）

`RedactionLevel` 增加 `'secrets'`：只跑 `scrubSecrets`（15 条密钥形态规则），对任何 visibility 都跑；`complete()` 默认级别改为 `'secrets'`。`'signatures'` / `'summary'` 只在调用方显式传入时使用 —— `repomap/explain.ts` 已经在 `buildContext` 对代码片段按级别脱敏，这是唯一需要它的地方。

分工写进 `complete()` 头注释：**路由层管「发给谁」，脱敏管「发的内容里有没有密钥形态」**。private 载荷的隐私边界由 `max_visibility` 保证，不由行级删除保证 —— 这才是 §10.3 的原意。

测试：`redact.test` 自然语言在 secrets 级不丢内容但 `AKIA…` 仍被抹；`router.test` private + 自然语言到达 fakeProvider 时 prompt 与原文一致；`repomap.test` private fixture 仓库 + fakeProvider 回引用真实文件的 JSON → `kept.length > 0`（这条今天会失败）。

### 2.2 主张状态写入收口到一处（P0）

新增 `facts/claims-write.ts`：`setClaimField(db, claimId, field, value, event)`。事务内：`UPDATE claims` → `INSERT claim_events` → 读 `claims.source_path` 改写该 JSON 文件对应字段（保持字段顺序，`JSON.stringify(obj, null, 2)`）。**写文件失败则回滚并抛错** —— 文件是真源，写不进真源就不算发生。

`recordAnswer`、撤销降级、主张确认工作台（3.2）、自动过期 job（`source='expiry_job'`）全部走它。从此 core 里只有一处代码改主张的 `verification_status` / `responsibility_level` / `last_verified`。

`sync` 加兜底：TRACKED 字段若 DB 里最近一条事件的 source 是 `*_interview` / `expiry_job` 且晚于文件 mtime，不覆盖，报告里列出「文件落后于面试结果」。

测试：`recordAnswer` → `syncFacts` 后状态不变；撤销后状态与文件一致。

### 2.3 use-case 层：四个壳的共同底座（P1，阶段 A 起点）

现状 CLI（1680 行）与 IPC（584 行）各自编排，已有三处重复（`extraTech` 取值、guard 平台枚举 SQL、ignore 查分 SQL）。恢复扩展与 MCP 之后会变成**四个壳**：CLI、IPC、本地 HTTP（给扩展）、MCP（给 agent）。没有这一层，每个功能要写四遍。

```
packages/core/src/usecases/
├── ingest.ts       pastePosting / collectAll / scoreAll
├── jobs.ts         query / detail(why) / ignore / shortlist
├── claims.ts       listPending / confirm / reject / editWording / undoEvent
├── resume.ts       generateForJob({jobId|jdText, target, draft, rewrite, template}) / bossOnline
├── apply.ts        preflight / record / addEvent / confirmEvent / pipeline / funnel
├── forms.ts        plan / proposeNarrative / fill            ← 叙事改写生成函数在这里补
├── mail.ts         scan / applyProposals / login
├── interview.ts    startSession / probeForClaim / addTurn / answer / analyze / writeup / mockNext
├── drill.ts        split / add / edit / due / board / importUrl
├── facts.ts        读写档案 / rubric 草稿 / expireStale
├── guard.ts        list / bless / unlock                       ← 唯一的 SQL 落点
└── index.ts
```

规则：输入用 zod 校验（schema 放 contract 包）；输出纯数据可 JSON 序列化；不 import Electron、不 print、不读 argv。壳只做「解析参数 → 调 usecase → 格式化」。测试写在这一层；IPC / CLI / HTTP 只做冒烟。

### 2.4 本地 HTTP 层与扩展（恢复，阶段 A）

DESIGN §12 定的：扩展需要的接口由桌面主进程起一个 `127.0.0.1` 的小 HTTP 层。§1.12 评 agent-browser-cli 时肯定了「每次启动轮换 token + 显式拒绝浏览器 Origin」，照做：

- `apps/desktop/src/main/bridge-http.ts`：`http.createServer` 绑 `127.0.0.1`，默认端口 + 冲突时随机；路由一一映射 usecases。
- **配对**：设置页显示 6 位配对码；扩展选项页输入 → `POST /pair` → 返回长期 token 存 `chrome.storage.local`，同时记录扩展 id。此后 `Authorization: Bearer` + Origin 必须是 `chrome-extension://<配对时的 id>`；`http(s)://` Origin 一律 403。
- **白名单**（§13.5）：永不返回 API key、模型原始响应、简历原文；JD 文本可以（它来自页面本身）。
- 端点：`GET /health`、`POST /pair`、`GET /jobs/lookup?platform&platform_job_id`、`POST /ingest`、`GET /jobs/:id/why`、`GET /applications/by-company?company_id`、`POST /forms/plan`、`POST /forms/narrative`、`POST /apply/record`、`GET /resume/versions`。

`apps/extension/`（WXT）：

| 能力 | 做法 | 风险位 |
|---|---|---|
| 一键入库 | 内容脚本读**当前详情页** DOM（title / company / city / salary / JD），`POST /ingest`。这是「读你正在看的页面」，§13.1 判为低风险；零注入请求 | 每站一个 `sites/<platform>.ts` 适配器 + fixture 测试 |
| 角标 | 详情页加载 → `lookup` → 固定位小卡：分数、coverage、caps、hard_gaps、「投过这家：N 天前」或「未入库 → 一键入库」 | 只读 |
| 表单填写 | 点扩展图标 → 快照可填字段 → `POST /forms/plan` → 侧面板三类分治：登记字段预填可改、叙事字段显示建议文案 + **「采用」按钮**、决策字段高亮留空 → 「填入」按 DOM 写值并派发 `input` / `change`，文件用 `DataTransfer` | **扩展源码里不存在 `.submit(` 与点击提交按钮的代码路径**，加一条 grep 测试锁住 |
| 记录投递 | 角标卡上「我已投递 / 已打招呼」→ 选简历版本（列表来自桌面）→ `POST /apply/record`。点这个按钮就是人工确认 | 桌面端取 JD 最新存档 + `rendered_sha256` 对应 PDF 做快照，不再让人选文件 |

框架选 **React**，与桌面端一致。DESIGN §12 写 Vue3 是为了抄 boss-helper 骨架，而它的价值在 BOSS 页面接入层 —— 采集已改走 CDP，那层不再需要。这是对 DESIGN 的一处修订，见 4.3。

agent-browser-cli 继续负责 CDP 被动捕获（采集），本扩展负责显示与填表。两个扩展并存是 DESIGN 已接受的形态；将来如要合一，用 `chrome.debugger` 在本扩展内实现 `BrowserBridge`，上层不动。

### 2.5 MCP 与内置 agent（恢复，阶段 B）

- `apps/mcp/`：`@modelcontextprotocol/sdk` stdio server，工具 = usecases，描述从 zod schema 生成。§7.3 的工具表全部提供：`email.search`、`email.summary`、`applications.list`、`applications.add_event`（写入恒 `confirmed_by_user=0`）、`calendar.propose`；另加 `jobs.query`、`jobs.why`、`claims.list_pending`、`resume.generate`。
- **`email.body` 不通过 stdio MCP 暴露。** stdio 的调用方是外部客户端（Claude Code 等），其模型在云端，DESIGN「只有 `local:*` 能拿全文」在这个位置无法由我们保证。它只在桌面内置 agent 循环里注册，且仅当该循环的 provider 是 `local:*`。
- 桌面内置「处理新邮件」：先做 **JSON 动作循环**（模型回 `{action, args}` 文本，core 解析执行，最多 N 步），能跑在现有 `complete()` 上，包括 `cli:*`。provider 原生 tool-use 之后再接。写入一律待确认，投递管线里显示。

### 2.6 路由表对账（P1）

- `email_classify`：实现。`classifyBySubject` 返回 null → 取脱敏摘要调它，强制 JSON `{type: enum, confidence, evidence}`，`evidence` 必须是摘要子串，不满足标 `unclassified`。路由本机优先，没本地模型时被拦、邮件留「未分类」。
- `jd_extract`：删除。三态解析是纯正则，§6.4 机制①的前提就是 JD 不进模型。留空路由等于界面撒谎。
- `ALL_TASKS` 今天在源码里无消费方；加纪律测试：每个任务名在 core 里至少出现一次 `task: '<name>'`。

### 2.7 CDP 内核补详情页阶段（P1）

`SiteMatcher` 增 `detail?: { urlPattern; parse(json) → {jd_text, apply_channel?} }`。内核在 list 之后，对首轮闸门已放行的平台按 detail 预算逐条**导航**详情页（真实导航，零注入），旁听详情接口。节奏 10–25 秒；单独 `reserve()`；优先补 `coverage < 0.5` 或高分岗位。契约测试：detail fixture → `jd_text` 非空，认不出结构要抛。`trip()` 改记实际 code 与命中关键字。

### 2.8 查询与写入层（P1）

- `jobs/query.ts:142-151` 过滤在 `LIMIT` 之后：`platforms` 改 `EXISTS` 子查询；`job_scores` 加 `hard_gate_failed` 列。
- `groupedJobs` 的 `MAX(apply_channel)` 改按渠道优先级 CASE。
- `apply/index.ts` `pipeline()` N+1 → 窗口函数一次取。
- `drill` `addQuestion` 全表扫描 → `content_norm` 列 + 索引。
- `apply:record` 不再接受渲染层路径：`dialog:pick-file` 返回一次性 token（5 分钟过期），主进程持有映射；扩展路径与「用这份简历记投递」直接带 `rendered_sha256`。
- `shell:reveal` 限 `dataDir` 下路径；评估 `sandbox: true`（preload 只 import electron，应可开）。

### 2.9 版本号、成本、小修（P2）

- `profile_version` = `sha256(rubric.profile 规范化 + 已确认主张的 (id, responsibility_level, tags))` 前 8 位。
- `score_trace` 加 `parser_version`（4.1 改解析后回灌要有痕）。
- provider 返回 `usage`；`models/pricing.ts` 单价表；查不到单价显示 token。
- `models/providers/cli.ts` 长 prompt 走 stdin。
- `drill/index.ts:238` `todayGraded` 改查 `practice_attempts` 今日条数。
- 删 `apps/desktop/package.json` 的 `rebuild` 脚本（README 自己警告会把测试全搞挂）。
- 删 `contract/sources.ts` 的 `cdp.debug_port` 残留。

---

## 三、开发方案

### 3.0 原则

- **DESIGN 里的功能一项不砍**。本方案只决定顺序。
- **顺序按「离投出第一份简历有多远」排**。W0 修洞，阶段 A 把投递路径做完整，B 追踪，C 面试，D 补全。
- **自用检查点不是闸门。** DESIGN 纪律①「每个阶段结束必须自己用一周」保留，作用是重排下一阶段的顺序，不决定功能做不做。
- **不加顶层面板。** 项目图谱、简历版本是事实库的子页；看板是投递管线的视图；备战页从投递卡进入。

### 3.1 W0 · 修洞（2 天）

| 项 | 验收 |
|---|---|
| 2.1 脱敏 | private fixture 仓库 `propose` 产出非空 |
| 2.2 主张写入收口 | `recordAnswer` → `sync` 状态不变 |
| `--apply` 接通（`logApplicationEvent`，`confirmed_by_user=0`） | `mail scan --apply` 后 `application_events` 有行 |
| 4.1 任选语义（见下） | 腾讯那条 JD `core_stack` 不再触发封顶 |

**技术栈任选语义**：`parseTechRequirements(jd) → {all, anyOf[][], nice}`。按句切分；「至少一门 / 任一 / 之一 / 或 / one of / either / any of」句内技术词归一组 anyOf；「优先 / 加分 / 了解…者优先 / plus / nice to have」归 nice；其余 all。`scoreCoreStack` 分母 = `all.length + anyOf.length`，组内命中任一算 1，nice 不进分母只加分（上限 10%）。`attrs.tech_stack` 保留扁平列表兼容，新增 `attrs.tech_requirements`；`reparse` 回灌。

### 3.2 阶段 A · 投递路径闭合（约 7 周）

| # | 内容 | 涉及 | 天 | 验收 |
|---|---|---|---|---|
| A0 | usecases 层，先搬 ingest / jobs / apply / interview / guard | 2.3 | 3 | CLI 与 IPC 里无 SQL、无 `loadRubric()` |
| A1 | **主张确认工作台**：事实库 → 主张子页，按状态分组；展开显示 `source_fact` / `boundary` / `code_evidence` 模块与占比 / 复核清单追问题；动作：确认、改措辞、不采用（走 `setClaimField`）。责任等级只读 | 3.2 | 2 | `propose` 产出的主张能在桌面端变成「已确认」并写回文件 |
| A2 | **生成简历入口**：岗位抽屉「按这份 JD 生成简历」→ 目标职能 / 草稿或最终 / 是否改写 / 模板 → 对照表 + 打开 PDF + **「用这份简历记一次投递」**（带 `rendered_sha256`）。桌面端 PDF 用 `webContents.printToPDF`，CLI 保留系统 Chrome | resume | 2 | 打包的 .app 不装 Chrome 也能出 PDF |
| A3 | **ASu 模板**：先核对 ASu 仓库当前模板目录与数据形状 → vendor 一个子集（3–5 套，MIT，登记）→ `render.ts` 改成 `renderHtml(data, templateId)` + 我方数据 → ASu 形状的映射 → 模板选择器 | resume | 3 | 同一份主张能渲染成至少 3 种版式 |
| A4 | **BOSS 在线简历**：`resume/boss-online.ts` 输出 个人优势 / 工作经历描述 / 项目经历 三类字段 + 关键词建议（JD 技术词 ∩ 未出现在文案中）+ 字数校验；字数上限做成常量，首次以实际页面为准；UI 在简历版本子页第二个 tab，逐字段复制 | resume | 2 | 三个字段各有字数校验与关键词清单 |
| A5 | **CDP 详情页阶段** | 2.7 | 3 | BOSS 岗位 `jd_text` 非空，coverage 中位数 ≥ 0.6 |
| A6 | **猎聘 / 智联 matcher**：用桥在登录态抓 list / detail fixture → matcher → 契约测试 → 首轮闸门 | matchers | 4 | 各采到 1 条并通过首轮放行 |
| A7 | **本地 HTTP 层 + 配对** | 2.4 | 2 | 无 token 403；`http://` Origin 403；扩展 id 不符 403 |
| A8 | **扩展骨架 + 一键入库 + 角标**（BOSS / 51job / 猎聘 / 智联 四个站点适配器） | 2.4 | 4 | 在 BOSS 详情页看到分数卡；点入库后岗位池出现 |
| A9 | **表单填写**：`usecases/forms.proposeNarrative`（选主张 → `resume_rewrite` → 带 `claim_ids` 的文案）+ CLI `assit form plan <url>` + 扩展侧面板 | forms | 5 | 一个真实网申页：登记字段预填、叙事字段采用后才写入、决策字段留空、**无提交**；`form_fills` 有快照 |
| A10 | **记录投递**（扩展按钮）+ **手动加事件**（CLI `assit event add`，桌面时间线「加事件」） | apply | 2 | 三条写事件的路（邮件 / 手动 / 扩展）都有 |
| A11 | **投递管线看板**：五列由最新已确认事件派生；「待投」列来自新表 `jobs_shortlisted`（迁移 `0009`）；拖动 = 加手动事件；卡片展开 = 时间线 + 快照可打开（PDF `shell.openPath`，JD / 话术 / 表单弹层）；漏斗加简历版本维度 | apply | 4 | 一次投递从待投到 Offer 的每一步都在时间线上 |
| A12 | **岗位池**：排序（分数 / 首次发现 / 公司）；筛选补城市 / 薪资 / 外包 / 大小周 / 学历 / 技术栈命中 / 通勤（高德 key 入钥匙串，`attrs.commute_minutes` 三态，可选）；「加入候选」；忽略原因改枚举 + 备注 | jobs | 3 | `rubric-review` 能按原因聚类 |

**检查点**：真投 ≥ 3 份（至少一份 BOSS、一份网申）。痛点记 `docs/dogfood.md`，据此重排 B / C / D。

### 3.3 阶段 B · 追踪与 agent（约 2 周）

| # | 内容 | 天 | 验收 |
|---|---|---|---|
| B1 | `email_classify` 兜底；投递管线事件确认 / 驳回 UI；今日页「待确认事件」卡；设置页邮箱登录（同一钥匙串） | 3 | 一封约面邮件 → 待确认事件 → 确认 → 状态变、`.ics` 生成 |
| B2 | `apps/mcp` | 2 | Claude Code 挂上后能问「这周有哪些约面」 |
| B3 | 桌面内置「处理新邮件」JSON 动作循环 | 3 | agent 提议事件，全部待确认 |
| B4 | **排期与备战页**：`interview_scheduled` 事件 → 今日页日程条（读自己的事件表，不读系统日历）→ 备战页：投递时的 JD、那版简历用到的主张、hard_gaps、待复习题 | 2 | 从今日页一键进备战页 |

### 3.4 阶段 C · 面试与题库（约 3 周）

| # | 内容 | 天 | 验收 |
|---|---|---|---|
| C1 | 复盘面板：按主张「生成追问」（probe）；撤销降级；录音 ↔ 会话关联；转写按钮（无引擎时显示指引） | 3 | 对一条主张追问到 commit 级别，全程在 UI |
| C2 | **模拟面试（文字）**：选题（该 JD 技术栈 + 题库 + 错题 + 主张追问）→ 逐题作答 → 模型给意见、人自评（沿用 `verdict` 由人填）→ 写 `interview_turns(kind=mock)`。`TTSProvider` 接口留桩，不实现 | 3 | 一场模拟从选题到降级可追溯 |
| C3 | **TechSpar 3 天试用**（硬上限）。问题已收窄：项目深挖与逐答分析已自建，只评估「实时 Copilot + 声纹」是否值得接。结论写进 DESIGN §8.1 | 3 | 有结论，不拖 |
| C4 | 题库面板：粘贴拆题（勾选入库）、答案编辑（「我的答法」旁列可引用主张）、录入去标识化提示（正则命中人名 / 手机 / 邮箱即提示）、`assit questions import-url`（单页抓取，`source_ref`=URL，`credibility`=unverified）、每周增量抓取（用户维护的 URL 列表，走 AccessGuard 预算，登录墙即停） | 4 | 从一个面经 URL 到题库有 5 道题 |
| C5 | 错题自动回流：`verdict ∈ {failed, shaky}` 的 turn 一键转 question（`source_type=real_interview`，`claim_id` 带上）；每日任务加「近期面试岗位技术栈」权重 | 2 | 答砸的题第二天出现在到期队列 |

### 3.5 阶段 D · 补全与打磨（约 2.5 周）

| # | 内容 | 天 |
|---|---|---|
| D1 | **项目图谱子页**：`persistScan` 落依赖边（新表 `repo_module_edges`）；模块列表 + `my_share` 计量条 + 依赖关系；导出自包含 HTML 写 `repos.arch_html` | 3 |
| D2 | **简历版本子页**：列表、打开 PDF / HTML、bullets ↔ 主张、两版对比 | 1 |
| D3 | 今日页补齐：今日刷题、超 14 天无回复、待确认主张、周日复盘卡（`rubricReview` 的 UI） | 2 |
| D4 | 题库看板：连续天数、按 tag 正确率热力图、遗忘曲线 | 2 |
| D5 | 主张自动过期 job（`assit facts expire` + sync 时执行，`source='expiry_job'`）；`scripts/backup.sh`（`sqlite3 .backup` + rsync artifacts） | 1 |
| D6 | 2.8 查询层、2.8 IPC 安全、2.9 版本号 / 成本 / 小修 | 2 |
| D7 | 4.3 文档对账、4.4 测试补齐 | 2 |

### 3.6 总量

W0 2 天 + A 39 天 + B 10 天 + C 15 天 + D 13 天 ≈ **79 人日**。这是专注开发的工作量，不是日历。顺序比日期重要：A1 + A2 完成后（W0 后约 7 天）就能在桌面端从确认主张走到投出一份 PDF。

---

## 四、设计优化

### 4.1 真源与派生的边界（写进 DESIGN §11.4）

反向边的洞之所以出现，是因为这张表没写下来：

| 数据 | 真源 | 派生 | 规则 |
|---|---|---|---|
| 档案、主张、repos、rubric | `data/facts/` 文件 | SQLite 对应表 | 任何改主张状态的代码必须写文件（2.2）；`sync` 只从文件到 DB |
| `claim_events`、`application_events`、`practice_attempts`、`platform_access_events`、`model_usage`、`posting_jd_history` | SQLite，只增 | — | 不删不改；撤销 = 新增反向事件 |
| jobs / postings / scores、questions / reviews、sessions / turns、recordings | SQLite | — | 可重建，不进 facts |
| artifacts | 文件（内容寻址） | `artifacts` 表 | 只增 |

### 4.2 「界面上的每一行都对应一条真实代码路径」

`--ui-check` 已扫路径泄漏。同一条纪律再钉四处：

- 路由表任务必须有调用方（2.6 的测试）。
- CLI 声明的 option 必须在 action 里被读取（遍历 `program.commands`，对 option 名 grep 对应 action 源码）。
- 今日页与设置页不出现「还没做 / 暂不支持 / TODO」。
- 扩展源码不出现 `.submit(` 与提交按钮点击。

### 4.3 DESIGN 需要修订的条目

| 条目 | 现状 | 修订 |
|---|---|---|
| §1.6 / §5.6 ASu 18 套模板「省两周」 | 未 vendor | 改为「vendor 子集 + 自写一套」（A3） |
| §7.3 MCP 工具表 `email.body` 「只有 `local:*` 能调」 | 无法在 stdio 层保证 | 改为「不经 stdio 暴露，仅内置 agent 且 provider 为 local 时注册」（2.5） |
| §7.3「`assit event add` 兜底」 | 不存在 | A10 |
| §8.1 TechSpar「先接不先建」 | 深挖与逐答分析已自建 | 试用问题收窄为 Copilot + 声纹（C3） |
| §10.2 `jd_extract` | 无调用方 | 删除 |
| §12 扩展 WXT + Vue3 | — | 改 React，理由见 2.4 |
| §12 PDF「搬进 Electron 后换 printToPDF」 | 未换 | A2 |
| §13.5 凭据「`@napi-rs/keyring`」 | 实际 shell 出 `security` | 文档改口，写明 Windows 无后端 |
| §13.7「超 N 天自动转已过期」 | 只有 validate 提示 | D5 |
| §14 M2「表单自动填写 [x]」 | 无入口 | 改 🔶 直到 A9 |
| §14 M3「事件待确认位 [x]」 | 无写入方 | 改 ❌ 直到 W0 + A10 |
| §14 M4「反向边 [x]」 | 不持久 | 改 🔶 直到 W0 |
| `contract/sources.ts` `cdp.debug_port` | 残留 | 删除 |

### 4.4 测试策略

- usecases 每个用例一个测试，延续依赖注入风格（项目里没有 `vi.mock`，保持）。
- 新增的「先失败再通过」测试：脱敏自然语言、反向边持久化、任选语义、空路由、死选项、扩展无提交。
- HTTP 层：无 token / 错 Origin / 错扩展 id 三个 403；白名单字段不出现 key。
- `--ui-check` 加 3 个写通道（paste → score → ignore）在 fixture 数据目录跑；现有 `gateOk` 要求库里有岗位，空库判失败，改用 fixture。
- CLI 冒烟：`doctor` / `validate --json` / `providers` 验退出码与 JSON 形状。

### 4.5 边界（来自 DESIGN 自身，不是本方案新增）

以下不做，依据都在 DESIGN 里：无人值守批量投递与自动提交（§7.2 / §13.1）；绕过风控（§4.4）；面试中实时喂答案（§8.5）；自动调 rubric（§11.5）；RAG 在题库到几千条之前（§9，排 M6 之后）；独立日历 / 分析 / 对话面板（§2.4）。

---

## 五、一句话

设计判断基本都对，core 按设计落了八成七；缺的是把已有能力接到界面上、把投递路径的后半段（扩展、填表、事件、看板）做完，以及修掉护城河路径上的四个洞。按本方案的顺序，W0 之后一周内就能从桌面端投出第一份简历。
