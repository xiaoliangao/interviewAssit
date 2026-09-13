# ChatGPT Pro 审稿与采纳记录

日期：2026-09-13。侧边任务：[设计审查建议](https://chatgpt.com/c/6aa6ac46-937c-83ea-a4e5-8d035494c662)。操作界面确认模型为 **6 Pro**。

提供给 Pro 的资料：整合前 DESIGN、plan、plan-v2、resource、README，以及本地实现对账和测试／审查摘要。随后补发合并计划的结构、复现结果、隐私与版本约束，请求集中复核。服务曾报错；后通过任务读取工具恢复了完整审稿正文，已保存为 [chatgpt-pro-response.md](chatgpt-pro-response.md)。原文包含源对话专用引用标记，不能作为仓库内可解析的引用。

**职责边界**：Pro 阅读文档、核对公开参考项目并提出架构建议；它没有取得当前源码工作树，也没有独立运行 633 项测试。本地代码结论来自 [代码审查](../code-review.md) 的源码核验与合成复现。原审稿仍把部分风险写成“待复现”，已被本地 R01–R08／R11 的结果更新；不把这一时序差异当成新的待办。

## 采纳与调整

| Pro 建议 | 最终处理 |
|---|---|
| 保留 monorepo／自有 core，优先可信闭环 | 采纳。S0–S3 为桌面主线，扩展、MCP、TechSpar 不作前置；已有 W0/A1/A2 等不重做 |
| 事实核验和面试准备分开 | 采纳。DESIGN §2.3/8.2；S3.1 引入 readiness，历史责任由人依据证据修订；旧降级只给复核清单，不伪造恢复 |
| 指标检查应关联主体、单位、期间、基线与证据 | 采纳。S0.3 包括中文数值、跨 claim 借指标、确定性公式；PDF/BOSS/表单同闸门；实际 PDF 提取文字和视觉验证 |
| 评分对象必须明确，多 posting 不能混用 | 采纳。§2.3 绑定 posting revision 或有来源集合的合成输入；不可变 score，完整输入 hash；历史缺失显式标记 |
| DB 事务不能跨任意文件原子提交 | 采纳。§2.5 写入 before/after/conflict 恢复、跨进程锁、fsync／目录持久化、operationId 唯一事件、发布前恢复；多文件 generation |
| 备份需保护业务历史和安全状态 | 采纳。S0.1 全业务 DB＋facts＋被引用 artifacts；空目录恢复；安全 epoch 和旧 token 失效、配对重新确认、预算保守恢复，不复活删除录音 |
| 事件阶段、确认状态、排期及送达不同 | 采纳。S0.5/S2；时间归约与更正语义，提议持久决策，用户报告与观察回执分开；确认布尔值不等于操作授权 |
| 无 git 的项目也能贡献事实候选 | 采纳。S1.1 结构证据＋用户边界，unknown/unavailable 与人自述不混同；不制造 commit 或设 touchedByMe=true |
| 解压预算和后台执行应独立修复 | 采纳。S0.2 分项验收，包含写盘前校验、流式预算、路径碰撞、取消和主进程可响应 |
| 配对须鉴别本地服务，不能相信默认端口 | 采纳。S4.3 加服务端身份调查与假服务夹具，Native Messaging 为优先评估入口；短码、长期安装凭据、短会话分开，当前尚未实施 |
| 填入网页已经披露，授权要绑定具体内容和页面 | 采纳。S4.5 绑定 form/plan/value/资料版本及页面 generation；一次 artifact 上传授权；content script 不自行声明同意 |
| 知识包、worker、中文检索要守版本和引用 | 采纳。S2 备战包；E2 限时解析／检索，按允许资料范围过滤、实际上下文引用与实测升级，向量库非默认 |
| 录音时间戳、加盐 HR 标识、音频能力不应过度承诺 | 采纳。DESIGN §8.5/13.2/13.3；时间戳不证明其他参会人同意，加盐标识仍可关联，按目标 OS/Electron 验证 |
| 去掉 unknown 对分数的所有封顶 | 部分采纳。移除额外乘 coverage、展示缺失证据；保留当前显式 rubric 的保守 unknown cap 并显示原因。完全移除会改变已有评分策略，需样本复盘后决定 |
| 以 Pro 的阶段编号／估时替代本地计划 | 不直接采用。保留本地 S0–S5／E1–E3；说明基础工作量与未知站点额外估算，避免把调查当已完成集成 |
| 知履／Zhilu | 中文名采纳；英文选择 **Zhilv** 表示“履”的拼音 ü。技术标识保持兼容，正式迁移另验 |
| 参考库可复制的范围 | 两个 resource 仓库由本地再按固定 SHA 核 LICENSE 和关键源码；其他 Pro 调研仅作补充，实际 vendor 前仍需核具体文件与版本 |

## 集中复核的 6 项补强

恢复后的简短复核已完成，原文见 [chatgpt-pro-followup.md](chatgpt-pro-followup.md)。Pro 明确未看到完整合并文件，只依据补发摘要提出建议；也确认先前生成的长附件不在其当前环境中，故本地保存可取得的两份正文，不虚构附件下载。

| 集中复核建议 | 最终落点 |
|---|---|
| 安装包不能一直等到分发阶段 | 新增 S1.7 最小 macOS 安装产物闭环，从 S5.7 移账；多平台正式分发仍后置 |
| 可恢复协议要有唯一提交点 | §2.5/DESIGN §11.4 最终选择 DB committed operation 作为业务提交决议，再发布 facts；提交前取消、提交后补全、冲突不覆盖、generation 防混读。取代第一轮示意的文件先发布协议 |
| 备份需要一致性水位和安全重置 | 记录 operation 水位／generation、暂停写入、pin 引用；恢复后配对重新确认、定时任务停用、旧备份音频保留政策 |
| hash 必须有完整内容可还原 | S1 出口验证离线引用闭包；S2 分开展示历史材料与当前事实修订／readiness |
| 修复 R11 必须迁移旧数据 | S0.3 旧 schema 合成副本；旧回答无公开审阅证据则 private／待审，派生缓存／索引／应用内公开导出授权沿来源失效 |
| 回流来源和负向场景须钉住 | S3 与总验收要求 real/mock/drill 全链路保留、重复回流不重复改 SM-2；R09/R10 分别验途中预算与响应／取消 |

数据库持久性表述另对照 [SQLite synchronous](https://www.sqlite.org/pragma.html#pragma_synchronous) 核验；进程崩溃验证不冒充断电保证。

## 原始需求覆盖的使用方式

恢复的审稿正文把需求拆成 75 个细项；生成过程曾出现另一份 82 项计数。没有取得可核验的对应完整附件，故不把任一计数当作自动完成度证明。最终计划采用本地 **Q01–Q28 需求组＋旧 A0–D7 迁移表**，保留原需求去向、明确延期／实验与边界决议。审稿原文是参考记录，不成为另一份执行计划。

## 本地再核的主来源

- [boss-job-agent 固定版 harness](https://github.com/xirichuyi/boss-job-agent/blob/66ac745e4146645def429226e9bce636c523b07c/src/storage/harness.ts)、[reconcile](https://github.com/xirichuyi/boss-job-agent/blob/66ac745e4146645def429226e9bce636c523b07c/src/application/reconcile.ts)
- [interview-coder-cn 固定版 LICENSE](https://github.com/YangHeng66/interview-coder-cn/blob/9db27adb6e36d362c3539bb0a913caa84a265490/LICENSE)、[worker](https://github.com/YangHeng66/interview-coder-cn/blob/9db27adb6e36d362c3539bb0a913caa84a265490/src/main/knowledge/worker.ts)、[search](https://github.com/YangHeng66/interview-coder-cn/blob/9db27adb6e36d362c3539bb0a913caa84a265490/src/main/knowledge/search.ts)
- [SQLite Online Backup API](https://www.sqlite.org/backup.html)
- [Chrome Native Messaging](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging)、[消息安全](https://developer.chrome.com/docs/extensions/develop/concepts/messaging)

最终决议均已进入 [plan.md](../plan.md) 和 [DESIGN.md](../DESIGN.md)，本记录不另维护任务状态。
