# 第 10 步 E · 邮箱与 BOSS 收信

## 宿主接线

创建 `inbound.New(inbound.Deps{DB: db, Secrets: secretFile, Queue: queue, Signals: progress, Boss: bossClient, TestMode: checkMode})`。在 App 生命周期中用同一个上下文启动 `Service.Run(ctx)` 和 `queue.Run(ctx)`。有可收取的账号或会话时，定时器启动后尝试排任务。邮箱账号存在时每 15 分钟检查一次；BOSS 有投递或第 9 步留下的会话时每 5 分钟检查一次。BOSS 要求登录后，将下次可重试时间记为 6 小时后，重启也沿用该时间。两类任务分别用 `imap` 和 `boss` 平台键，受 `Queue.SetPausedAll` 管控。BOSS 每次最多读取 6 个会话，优先有未读的会话，其次是最新消息编号变化的会话，再检查待补的已读回执。

| 建议绑定名 | 后端方法 | 参数及结果 |
| --- | --- | --- |
| `ListMailAccounts` | `ListAccounts(ctx)` | 无参数，返回账号数组。 |
| `AddMailAccount` | `AddAccount(ctx, AccountInput)` | 返回已添加的账号。登录并只读打开收件箱后保存。错误可直接显示。 |
| `DeleteMailAccount` | `DeleteAccount(ctx, id)` | 传账号 ID，删除连接和授权码，保留已入库的历史消息。 |
| `CollectMailNow` | `CollectNow(ctx, id)` | 传账号 ID，返回 `tasks.id`。监听 `tasks` 和 `mail_accounts` 的现有变更通知，再刷新列表。 |

预设账号输入

```json
{"provider":"qq","address":"name@example.com","auth_code":"授权码占位"}
```

学校邮箱输入

```json
{"provider":"custom","address":"name@example.com","host":"imap.example.com","port":993,"auth_code":"授权码占位"}
```

账号查询示例

```json
[{"id":1,"address":"name@example.com","imap_host":"imap.example.com:993","synced_at":null,"last_error":""}]
```

`synced_at` 是成功收取的 Unix 毫秒时间，尚未收取时为 `null`。最近错误来自 `inbound.mail.error:<账号 ID>`。成功收取后清空，界面可直接显示错误文字。界面提交授权码时应使用密码框，绑定层勿记录参数。

## 收取与识别

- `secrets.json` 中的键为 `inbound.imap.<小写完整地址的 SHA-256 十六进制>`，沿用密钥文件的 0600 权限。IMAP 使用 TLS，读取用 EXAMINE 和 BODY.PEEK。首次按服务器入箱时间取最近 30 天。已发邮件文件夹只用于核对回复的 Message-ID，正文不入库。
- `mail_accounts.cursors` 按文件夹记录 UIDVALIDITY 和上一批处理到的 UID，邮件入库与游标推进在同一事务提交。UIDVALIDITY 改变时，从上次成功收取的日期重查。邮件的 `source_key` 用 `email:<账号哈希>:INBOX:<Message-ID 哈希>`，Message-ID 缺失时用原文哈希。迁移注释举的 UID 形式在重建后会变化，稳定键由当前代码负责，列和索引沿用原迁移。
- 本地规则结合公司招聘官网的可注册域名、下表域名、招聘用语与已发邮件的引用关系。相同后缀须有域名边界。招聘周报、岗位订阅等主题会从关键词规则里剔除。遇到编码可识别的 HTML 邮件时提取可读文字及 HTTP(S) 链接。单条读取最多 4 MiB，解码正文最多 512 KiB。
- BOSS 用聊天页的消息编号去重。对第 9 步留下的消息会补齐 `source_key` 和规则标记，沿用原行。岗位键唯一对应一个 BOSS 投递时关联该投递，多个候选交给进度识别。已读标记写在原来的发出记录上。入站记录提交后调用 `Signals.Ingest`，后续收取会再次提交 `signal_at` 为空的记录。P 侧负责同一识别任务的恢复，以及保存解析时保留 `parsed.boss_key` 和 `parsed.kind`。
- Offer 收尾可以通过 `boss.Send` 使用 `ChatText + outward.Chat`，沿用平台节流、待执行账本状态和发送前聊天回读。收信包只注册读取任务。

### 网申系统发件域名

| 系统 | 域名及其子域名 |
| --- | --- |
| Moka | `mokahr.com` |
| 北森 | `beisen.com`、`italent.cn` |
| 飞书招聘 | `jobs.feishu.cn`、`hire.feishu.cn`、`jobs.larkoffice.com`、`ats.larksuite.com` |
| 牛客 | `nowcoder.com` |
| Workday | `myworkdayjobs.com`、`myworkday.com` |
| Greenhouse | `greenhouse.io`、`greenhouse-mail.io` |
| Lever | `lever.co`、`lever-mail.com` |
| SmartRecruiters | `smartrecruiters.com` |

## 真实账号验收

下列服务步骤核对于 2026-11-30。拿到授权码后，在「设置 → 连接 → 邮箱」添加账号，点「立即收取」。首次确认近期招聘邮件入库且收件箱未读状态保持；再收到一封招聘邮件后点一次，确认只增加新记录。最后删除连接，确认列表移除且原有的进度来源可打开。

- **QQ**：网页版设置中找到客户端协议服务，开启 IMAP，按提示完成安全验证并获取授权码。用 `qq` 预设（`imap.qq.com:993`）。[QQ 邮箱网页版](https://mail.qq.com/) · [获取授权码步骤](https://consumer.huawei.com/cn/support/content/zh-cn16108643/)
- **163**：网页版「设置 → POP3/SMTP/IMAP」开启 IMAP 并新增客户端授权码。用 `163` 预设（`imap.163.com:993`）。客户端在 LOGIN 后、EXAMINE 前发送 IMAP ID。真实账户需核对收取时没有出现 Unsafe Login。[网易授权码说明](https://help.mail.126.com/faqDetail.do?code=d7a5dc8471cd0c0e8b4b8f4f8e49998b374173cfe9171305fa1ce630d7f67ac286624f309a1a7089) · [网易 IMAP ID 说明](https://help.mail.126.com/faqDetail.do?code=d7a5dc8471cd0c0e8b4b8f4f8e49998b374173cfe9171305fa1ce630d7f67ac2eda07326646e6eb0)
- **Gmail**：Google 账号先启用两步验证，再生成应用专用密码。个人 Gmail 的 IMAP 已默认开启。用 `gmail` 预设（`imap.gmail.com:993`）。学校或企业 Google 账号可能由管理员限制应用专用密码。[Google 应用专用密码](https://support.google.com/accounts/answer/185833?hl=zh-Hans) · [Gmail IMAP 说明](https://support.google.com/mail/answer/7126229)
- **学校邮箱**：选 `custom`，按学校说明填写支持 TLS 的 IMAP 主机、端口及授权码。已发文件夹优先用服务器的 `\Sent` 标记识别，并兼容常见中英文名称。
- **BOSS**：保留至少一条 BOSS 投递或第 9 步会话，在 App 的 BOSS 会话登录后等下一轮。若已触发未登录退避，等退避期结束。核对未读会话、原发出消息的已读状态及卡片原文。打开面试护盾时观察任务暂停，关闭后再观察恢复。账号与平台实际页面仍待宿主验收。

自检模式只有提供本地 `Dial`、回环 `BossURL` 和夹具 `Boss` 时才分别启用对应收取。BOSS 页面夹具为 `/collect/B-inbound.html`。

## 自动验收

```sh
go test ./internal/inbound/... ./internal/browser/...
go vet ./internal/inbound/...
bun test pagescripts
```

本地 IMAP 测试覆盖首次时间窗口、增量、UIDVALIDITY 更换后的去重、GBK、识别失败重试、已发引用匹配、误收过滤、邮件标记、授权码隔离及删除。BOSS 夹具覆盖五类入站消息、旧发出记录的已读补记、暂停与恢复、首次轮询门槛、跨服务实例的 6 小时登录退避。关闭测试覆盖原生 UI 未就绪时的 OpenChat、页面静稳等待及平台节流，取消后一秒内退出。未使用真实账号或真实 BOSS 页面。
