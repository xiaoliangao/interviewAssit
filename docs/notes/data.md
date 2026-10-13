# 数据分层与「谁是真源」（全文）

CLAUDE.md 里那张表是压缩版，长的那几行（知识库、密钥、个人资料本机字段、模板）全文在这里。
2026-10-13 从 CLAUDE.md 原样搬来：日期、用户原话、踩过的坑一字未删。CLAUDE.md 里只留不变量和指向这里的一行。

## 数据分层与「谁是真源」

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
