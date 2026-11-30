# 第 2 步数据层验收

| 编号 | 结果与证据 |
| --- | --- |
| DATA-01 | `TestMigration` 从空文件应用内置迁移，核对 WAL、外键、忙等待、读池只读和所有外键列的索引。迁移包含草案的 41 张普通表。`TestMigrationExistingDatabase` 覆盖旧库迁移前备份、拒绝打开较新版本和失败回滚。 |
| DATA-02 | `PrepareLayout` 接收 MyGo 用户数据目录。 `TestImportAndBackup` 在临时根目录检查两次导入路径、目录 0500 和文件 0400。 |
| DATA-03 | `TestExportClaimsUsesDatabase` 检查 Markdown 中的要点和出处，导出前后库中内容一致。导出查询只用读池。 |
| DATA-04、05 | `TestSnapshotsDeduplicateAndVersion` 核对 SHA-256 文件名、0400 权限、重复字节共用文件、同一投递按种类递增版本并保留历史。 |
| DATA-06 | `TestRegistryAndPlaceholdersKeepSecretsOutOfSQLite` 重开文件库后解密登记字段，并扫描 `app.db`、WAL 和 SHM 中的证件、紧急联系人、第三方占位符原值及主密钥。 `TestSealer` 覆盖空值、UTF-8、二进制、篡改和错误密钥。 `TestMigrationOfSecretsFile` 核对 0600、主密钥稳定和原有字段保留。 |
| DATA-08 | `TestRecordExternal` 核对 `conversation_items.kind=external`，解析对象写入 `content`，原文写入 `details.raw`。 |
| DATA-09 | `TestCommandLineUsesAppSocket` 通过真实的 0600 Unix socket 验证两条 CLI 命令和未运行时的提示。 `TestSubscribeAfterWrite` 证明订阅者能读到已提交的数据，失败事务不发事件。App 广播和 UI 刷新由主持人接线验收。 |
| DATA-10 | `TestMaskAndRotate` 拨钟验证每日 JSON Lines、当日及前 13 日保留、注入打码和 `trace_id`。 |
| DATA-11 | Apple M4、darwin/arm64 和真实临时 SQLite。每种 250 次，跑三轮。1 万条岗位全部命中同一词，按岗位编号倒序取前 30 条。查询计划走 FTS 虚拟表和岗位主键，无临时排序。搜索 p95 为 3.666、1.289、0.734 ms（建议 ≤100 ms）。单写事务更新一条 JD 并同步 FTS，p95 为 5.578、1.764、2.611 ms（建议 ≤20 ms）。 |
| DATA-12 | `TestTaskLeaseRecovery` 拨钟复现租约过期、续约和失效租约写入被拒绝。 `TestLeaseSurvivesSIGKILL` 在 `task.leased` 杀死子进程后重开同一文件，恢复过期任务。 |
| DATA-13 | `TestTaskRetry` 验证网络错误、5xx 及 401 的状态机，并核对每个退避点执行前的状态。 `TestPlatformLeaseIsSerial` 验证同一平台串行和不同平台可并行。 |
| DATA-14 | `TestScheduleEnqueuesOnce` 验证到点入队、同一发生时刻只入队一次及跨日执行。 `TestDailyBackupStartsWithQueue` 覆盖首次启动、常驻 24 小时与新的一天重启。 |

日备份用 `VACUUM INTO`，同时复制 `snapshots/`、`transcripts/` 和 `attachments/`，在临时目录完成后才改名发布。 `TestImportAndBackup` 检查只保留最近 14 份，密钥、导入、日志、缓存和 socket 均不入备份，备份库的 `integrity_check` 返回 `ok`。迁移前备份另保留 10 份。

## 复跑

```sh
go test ./internal/store/... ./internal/secrets/... ./internal/tasks/... ./internal/applog/... ./internal/ipc/... ./cmd/cli/...
go vet ./internal/store/... ./internal/secrets/... ./internal/tasks/... ./internal/applog/... ./internal/ipc/... ./cmd/cli/...
go test ./internal/store -run '^$' -bench '^BenchmarkDataLayer$' -benchtime=250x -count=3
go build -o /tmp/cv ./cmd/cli
/tmp/cv status
/tmp/cv jobs list --json
```

在当前沙箱中可将 `GOCACHE` 指向临时目录。打包的 CLI 默认用平台配置目录下的 `CV/`。开发原型若由 MyGo 以可执行文件名确定应用名，可通过 `CV_DATA_DIR` 指定 App 实际使用的数据目录。

## App 接线

- 用 `mygo.App.Path(mygo.PathUserData)` 的返回值调用 `store.Open(ctx, dataDir)`，退出时先停队列与 IPC，再 `db.Close()`。 `db.Layout` 提供各目录，`db.Layout.SaveImport(ctx, files)` 接收 `fs.FS`。 `db.SaveSnapshot` 返回的文件路径相对 `db.Layout.Root`。
- `secrets.Open(dataDir)` 确保密钥存在。 `File.Read()` 读取 JSON 字段，`File.Update(edit)` 原子更新。 `File.MasterKey()` 取 32 字节，传给 `secrets.NewSealer(key)`，构造后清除调用方的密钥切片。 `db.Registry(sealer)` 提供登记写入和 `redact.Registry`，`db` 本身实现 `redact.Store`。换机不能解开字段时，`Registry.Values` 返回字段名和「请重新填写」。
- `tasks.New(db, tasks.Options{Now: now, Fault: fault})` 创建队列，`q.Register(kind, handler)` 注册处理函数，`q.RegisterBackup(ctx)` 登记内置备份，再在后台调用 `q.Run(ctx)`。 `q.Enqueue(ctx, spec)` 返回持久任务，`q.AddDaily(ctx, "daily 08:00", kind, params)` 添加定时规则，参数可含 `platform`。 `q.SetPlatformInterval` 配置同平台任务启动间隔，默认一秒。接入第三方 HTTP 客户端时可用 `tasks.HTTPError(status)` 把状态码传给队列。
- `ipc.Start(ctx, db.Layout.Root, func(ctx context.Context) (any, error) { return db.ListJobs(ctx) })` 启动服务，关停时调用 `server.Close()`。协议使用换行分隔的 JSON-RPC 2.0，请求方法为 `status` 和 `jobs.list`。CLI 在 socket 不存在或连接拒绝时显示「App 没有运行」。
- `unsubscribe := db.Subscribe(func(change store.Change) {...})` 注册变更通知。转发 `data:changed`，载荷为 `{"table":"jobs","id":123}`。表键是文本时 `id=0` 表示整表失效。跨表写入走 `db.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {...})`，由事务返回所改表与编号。订阅回调可能来自后台 goroutine，接线需按 MyGo 事件接口要求切换线程。
- `applog.New(db.Layout.Logs, mask, now)` 接收脱敏函数，`logger.Log(ctx, traceID, level, message)` 写入日志。用 R 的 `redact.NewLogMasker` 接登记库。诊断消息只传动作和错误分类，凭据值和响应原文留在调用方。启动和跨日首次写入时清理过期日志。
- `db.GetSetting`、`db.PutSetting` 读写 JSON 设置。 `db.InsertUsage` 接收 `sqlitegen.InsertUsageParams`，`db.MonthlyUsage` 按入参时区计算自然月的 CNY 百万分之一总额。 `db.ExportClaims(ctx, writer)` 写 Markdown，`db.RecordExternal(ctx, conversationID, parentID, parsed, raw)` 分开存解析对象和原文。读取对话历史时只向模型取 `content`。

## 草案差异与待接线事项

- SQL 草案的字段、约束和索引通过空库迁移。goose 的 Up 及触发器语句边界为迁移执行器格式。搜索 SQL 用 FTS5 的等价表值形式供 sqlc 解析，1–2 字走转义后的 LIKE。
- 日备份采用设计正文规定的 14 份。建议把位置约定写回设计，`backup_dir` 取 JSON 路径字符串，默认 `<数据目录>/backups/`。迁移备份使用 `backups/migrations/`。
- 重试实现首次失败后按 30 秒、2 分钟、10 分钟再执行三次，三次重试都失败进入 `waiting_user`。建议在设计和验收中用「三次重试」明确计数。
- 新写的登记值全部加密。读取仍支持 `encrypted=0` 的旧记录。
- `cmd/app`、前端刷新和菜单栏自动启动由后续接线覆盖。当前验证为 Go 文件库、队列、RPC 和 CLI 集成测试，未在 MyGo 窗口中验证。
