# Chapter & Verse · 代码审查

审查日期：2026-09-13。基线：`578881e54ea09d4bcdc1e1adfac492bd490165e2`，包含审查开始时已有的 GitHub 仓库选择／压缩包导入未提交改动。

**修复状态（2026-09-21）：R01–R11 已全部修复，每条带回归测试；R12 为 S1 出口验收时新发现，同日修复。** 复现脚本
`pnpm exec tsx docs/review/reproduce.ts` 现在除 R07 外全部 `observed: false`；
R07 的探针测的是 `touchedByMe`，而那一栏对压缩包按设计恒为 false（没有提交历史
就没有归因），修复的口径是同一脚本里的 `R07-fixed`（`proposableModules > 0`）。
下面的缺陷描述保留原样，作为「当时是什么样」的记录。

结论：领域拆分和测试基础值得保留；当前主要风险在事实约束、版本冻结、状态重放和导入执行边界。不能用“测试全绿”推导完整求职闭环已经可靠。

## 验证范围

| 检查 | 结果 | 能证明什么 |
|---|---|---|
| `pnpm test` | 35 文件、633 测试通过 | 现有测试覆盖的行为 |
| `pnpm typecheck` | 通过，包含 desktop | 当前类型检查通过 |
| `pnpm desktop:build` | 通过 | 主进程、preload、renderer 可构建 |
| Electron `--smoke` | 临时空数据目录通过 | Electron ABI、建库、查询、今日汇总可运行 |
| Electron `--pdf-check` | 通过，`%PDF-`，28,823 字节 | 实际桌面 printToPDF 路径可生成 PDF |
| `pnpm exec tsx docs/review/reproduce.ts` | R01–R08、R11 均复现 | 下述跨模块缺陷，全部使用合成数据与假模型／假 PDF 渲染器 |

未执行真实招聘平台投递、联系 HR、真实邮箱扫描、用户录音、完整安装包验收。没有读取或上传 `data/facts` 的个人资料。参考仓库只读取源码，未安装或运行其程序。

复现脚本见 [review/reproduce.ts](review/reproduce.ts)。输出 `observed: true` 表示缺陷出现，**不是修复后的回归测试通过**。脚本只使用临时目录，结束时恢复环境变量并清理自己创建的合成数据；修复时应把对应场景改为正常测试中的反向断言。

## 需要修复的问题

### R01 · P1 · 最终简历允许模型加入无证据的量化成果

位置：[generate.ts](../packages/core/src/resume/generate.ts#L158)、[guard.ts](../packages/core/src/resume/guard.ts)。改写接收逻辑只查责任词和待补占位符；渲染闸门没有验证输出数字能否关联已确认的事实。提示词写“不新增数字”不能代替验证。

复现：原主张没有 80% 指标，假模型返回“重构订单服务库存扣减链路，延迟降低80%”。最终模式返回 `violations=[]`，传给 PDF 渲染器的 HTML 包含 `80%`。

建议：输出改为带 `claim_id`、事实／指标引用的结构；数字、单位、方向、对象必须对应已确认指标。新规模、时长、技术和责任表述也应进入可见差异审阅；不合格条目回退原文。验收覆盖百分比、中文数字、单位换算、上下限、待补指标及技术版本号，避免简单“出现数字就拒绝”。

### R02 · P1 · JD 更新后分数缓存不失效

位置：[run.ts](../packages/core/src/scoring/run.ts#L56)。缓存只看 `job_id + profile_version + rubric_version`，没有记录／比较 JD、解析器和合并后岗位属性的版本。

复现：用户技术栈为 Go，JD“熟悉 Go”得到 100；同一挂牌改成“熟悉 Java”并重新解析后，普通 score 仍返回 100，`force` 才返回 0。

建议：把完整输入指纹作为评分版本：选定的 posting/JD hash、解析器版本、实际属性与公司信号、评分配置和算法版本；任何参与评分的输入变化均触发新计算。页面显示当前版本是否待重算，不能把旧证据当最新。

### R03 · P1 · 强制重算会改写已经投递的历史分数

位置：[run.ts](../packages/core/src/scoring/run.ts#L46)、[apply/index.ts](../packages/core/src/apply/index.ts#L264)。`ON CONFLICT ... DO UPDATE` 覆盖原 score 行，而 `applications.score_id` 和漏斗仍引用它。

复现：100 分时记一次投递；更改 JD 后 `force` 重算为 0，投递管线同一条历史记录的 `finalScore` 也变成 0。

建议：已生成的评分记录不可变；重算新增 revision，当前分数用指针／查询选取。投递保存评分 revision 或完整 trace 快照。迁移只能冻结“迁移时可见的旧值”，已经丢失的历史分数不能伪造恢复。

### R04 · P1 · 补确认旧事件会倒退当前投递状态

位置：[usecases/apply.ts](../packages/core/src/usecases/apply.ts#L70)、[apply/index.ts](../packages/core/src/apply/index.ts#L413)。确认和手动写入都直接把状态设为本次事件类型，没有按事件发生时间重放。

复现：9 月 10 日已有确认的 `offer`，再确认 9 月 5 日邮件提议的 `interview`，当前状态从 offer 变成 interview。

建议：保存 `occurred_at` 与 `recorded_at`，统一投影函数按发生时间和稳定序号归约已确认事件；消息类型、面试排期与管线状态分开。重新打开流程、撤回、Offer 后拒绝等有明确事件语义，不能用“取最大阶段”修复。所有入口复用投影和事务。

### R05 · P2 · 驳回邮件提议后，同一提议可再次出现

位置：[usecases/apply.ts](../packages/core/src/usecases/apply.ts#L97)、[mail/propose.ts](../packages/core/src/mail/propose.ts#L139)。驳回物理删除事件；去重证据恰好也只存在这行里。注释中的“下次按 message-id 跳过”在这个用例边界不成立。

复现：同一 `messageId` 首次写入 1 条，驳回后再次调用 `applyEventProposals` 又写入 1 条。无需真实邮箱即可复现重放。

建议：提议保存 pending/accepted/rejected 决策和决策时间，保留幂等键；按账号、邮件身份、事件类型等明确键范围，允许用户显式“重新分析”，不因普通重试复活驳回项。

### R06 · P2 · 平台筛选在分页后执行，漏掉符合条件的岗位

位置：[query.ts](../packages/core/src/jobs/query.ts#L140)。平台和硬缺口在 SQL 的 LIMIT/OFFSET 后用 JavaScript 过滤。

复现：第一页最高分来自 51job，下一条来自 BOSS；筛选 BOSS、`limit=1` 返回空，`limit=100` 返回 1 条。用户会误以为没有 BOSS 岗位。

建议：平台用 EXISTS；硬门槛、日期条件在分页前过滤。分页和总数使用同一条件。一起修复 `todaySummary` 先取 top10 后筛“新增”的同类问题，并明确 `hard_gate_failed` 与普通能力缺口的区别。

### R07 · P1 · 新增压缩包导入接不到候选主张生成

位置：[CLI propose](../apps/cli/src/index.ts#L659)、[intersect.ts](../packages/core/src/repomap/intersect.ts#L83)。新增 `source=archive` 只覆盖登记和界面；生成入口仍要求 `touchedByMe`，无 git 的目录不会满足。

复现：一个包含有效 TS 源文件的 archive 目录能生成结构图，但 eligible modules 为 0。CLI 在模型调用前返回“没有可解读的模块”，要求填 authors 也无法解决缺少 git 历史的问题。桌面端另缺 scan/propose 入口。

建议：archive 分支做结构解读，归因明确为 `unavailable`，由人选择参与模块并填写边界；不填 0% 冒充未知，不生成伪 commit。默认待确认，未补边界不可进入最终简历。若压缩包包含 `.git`，也必须按显式来源策略处理。

### R08 · P1 · SQLite 回滚无法撤销已经写入的事实文件

位置：[claims-write.ts](../packages/core/src/facts/claims-write.ts#L228)。在 DB 事务回调中执行 `writeFileSync`，不等于文件与数据库具有同一个事务。直接覆盖文件还存在中途失败造成截断的窗口。

复现：外层事务调用 `setClaimField` 将主张变成待确认，然后抛错。DB 回滚至已确认、事件回滚，但 JSON 已经变成待确认。现有普通写失败测试覆盖不了这一条。

建议：单写者／版本冲突检测、持久操作 journal、同目录临时文件+原子替换、幂等恢复；明确每个崩溃点由哪份已提交记录重建。不能用 mtime 充当可靠提交版本。多字段确认应成为一个业务命令。

### R09 · P1 · 解压总量限制发生得太晚

位置：[archive.ts](../packages/core/src/facts/archive.ts#L125)。先让系统 unzip/tar 解压完，再遍历检查 400 MB 和文件数；20 MB 压缩包限制不能约束解压体积。失败时还会在同一临时目录尝试另一解压器。

源码确认：解压期间没有展开字节数／条目数预算；超限只能事后报错，磁盘和主进程已经被消耗。**此次没有运行压缩炸弹，也没有声称某一系统 unzip 可被路径穿越利用。** 解压后的 realpath 检查同样不能证明写入之前安全。

建议：条目级路径／类型校验在写盘前执行，拒绝绝对路径、父目录、链接及特殊文件；流式累计展开字节与条目、深度／时间预算，超限即取消并清理；隔离目录不同解压尝试不复用。加低额度合成夹具验证中途停止，无需实际制造大文件。

### R10 · P1 · 同步仓库操作仍阻塞 Electron 主进程

位置：[ipc.ts](../apps/desktop/src/main/ipc.ts#L384)、[repos-write.ts](../packages/core/src/facts/repos-write.ts)、[archive.ts](../packages/core/src/facts/archive.ts#L58)。`Promise.resolve(cloneRepo(...))` 在创建 Promise 前已执行同步 clone；读 git 历史、gh 调用、解压也有同步路径。

源码确认：主进程在操作期间不能处理其他 IPC；遇慢仓库可延迟录音分片落盘、停止操作和窗口响应。渲染页能显示“克隆中”不代表主进程没有阻塞。此次未用大型私有仓库或真实录音做压力测试。

建议：把 clone/scan/archive/转写等放入受控 worker／子进程任务，返回 taskId，提供进度、取消、超时、失败分类；SQLite 写入回到受控的短事务。第一阶段先实现异步与取消，持久恢复随任务需要补齐，避免先造通用 agent 调度平台。

### R11 · P1 · 未关联主张的面试回答默认公开

位置：[writeup.ts](../packages/core/src/interview/writeup.ts#L66)、[公开导出](../packages/core/src/interview/writeup.ts#L274)。会话／问答没有自身敏感级，代码用关联主张的 visibility，未关联就设为 public；`analyzeTurn` 也使用这个判定路由模型。八股题或公开主张下的自由回答同样可能包含雇主内部信息。

复现：创建真实面试会话，未关联 claim 的回答写入合成内部标记，`sessionTurns` 返回 public，`buildWriteup({publicOnly:true})` 导出了完整回答。没有调用任何云端服务；泄露到公开导出已复现，云端误路由风险由调用路径确认。

建议：session/turn/附件各有敏感级，新自由文本默认 private，组合载荷取所有来源最高级；摘要、追问、检索片段、模型建议、会话标题继承来源级别。公开导出应生成独立脱敏副本并让用户审阅，缺少 claim 或文本截短不能自动降级。补“公开主张下新增私密回答”和“不挂主张”两类测试。

### R12 · P1 · 被降级的主张从最终稿里无声消失（2026-09-21，S1 出口验收时发现）

位置：[generate.ts](../packages/core/src/resume/generate.ts)、[select.ts](../packages/core/src/resume/select.ts#L116)。最终稿只收「已确认」，而这个过滤发生在**选取阶段** —— `selectClaims` 直接把非已确认的滤掉，于是被降级的那条压根进不了草稿，`assertRenderable` 也就没有东西可拦。三处清单（`violations` / `rewriteSkipped` / `droppedMetrics`）都不会提到它。

复现：两条已确认主张 → 出最终稿得到 2 条 bullet → 把其中一条改成「待确认」→ 重新出最终稿得到 1 条 bullet，而返回值里没有任何一处出现那条 claim 的 id。见 [s1-exit.ts](review/s1-exit.ts) 步骤 ⑥。

为什么是 P1：这正是「未知冒充已知」那一类（§0.2 第四条）。「这条没匹配上这份 JD」和「这条被你自己降级了」是两个状态，静默排除让它们长得一模一样 —— 你会拿到一份少了一段经历的简历，而且不知道少了什么。它只在**第二次**生成时出现，所以单步夹具验不出来，必须跨一次变更才看得见。

修复（2026-09-21）：`GenerateResult` 新增 `excludedClaims: { claimId, sourceFact, status }[]`，记录「匹配了这份 JD、但状态不够进最终稿」的主张；「不采用」不在此列 —— 那是用户已经做过的决定，不是欠一个判断。一条都挑不出来时的报错也分开了：有匹配但都没核实的，提示去核实，而不是笼统的「事实库还太薄」（后者会让人跑去写新主张）。简历面板新增「没进这一版的主张」一块，按规矩上朱。

回归：`tests/guard.test.ts` 的「渲染守门：没进最终稿的主张不许无声消失」五条（含草稿模式不报、「不采用」不报、全降级时报错文案）。已用变异验证会变红：把 `excludedClaims` 强行置空，「降级一条之后…」那条立刻失败。

## 旧计划中已关闭的缺陷

| 旧项 | 当前证据 | 剩余工作 |
|---|---|---|
| 默认脱敏删除自然语言 | `complete.ts` 默认 secrets；`redact.test.ts` | 敏感级传播、缓存键和失败分类继续收口 |
| 面试降级未写事实文件 | `recordAnswer` 调用 `setClaimField`，`claims-write.test.ts` | R08 的跨介质恢复问题 |
| 邮箱 `--apply` 未消费 | CLI 已调用 `applyEventProposals`；`mail-propose.test.ts` | 排期数据、模型兜底、人工歧义选择 |
| 技术栈任选语义缺失 | `tech-anyof.test.ts` | 解析器版本与评分失效，见 R02 |
| 无主张确认工作台 | `Claims.tsx` + usecases/claims | 边界／事实修订与完整审阅流程 |
| 无桌面简历生成 | `JobDrawer.tsx` + usecases/resume + main/pdf | 最终版本闸门、历史快照联动 |
| 无手工事件 | CLI event + 桌面 Apply + usecases/apply | R04/R05；稳定排期与日历关联 |

下一轮执行顺序与完整需求映射统一维护在 [plan.md](plan.md)。本报告中的 P1 是应优先修复的重要缺陷；此次没有证据支持把它们统一称为全局 P0。
