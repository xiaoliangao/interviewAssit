# 第 8 步 J · 岗位库

## 验收

从仓库根目录运行 `go test ./internal/jobs/...`、`go vet ./internal/jobs/...` 和 `go test ./internal/...`。测试使用临时 SQLite 和固定时区时钟。过期检查注入假的 `Checker`。

| 验收 | 证据 |
| --- | --- |
| JOB-01 身份 | `TestNormalizeURL` 覆盖主机小写、去片段、跟踪参数、排序、尾斜杠和转义路径。`TestUpsertIdentityAndRankTransaction` 验证同一规范链接只入一条、相同平台岗位编号跨平台可并存、摘要保留完整详情、每批只排一个打分任务、失败整批回滚。 |
| JOB-01 页面字段 | `TestPageFieldsKeepParsedJDOnUnchangedCollection` 验证 `Posting.Fields` 写入 `page_fields`，同页复采两次保留 `jd_fields` 和已有打分任务数，JSON 键顺序与空白不影响比较。标题变化重排打分并保留已解析字段，JD 或页面字段变化会清空解析缓存。 |
| JOB-04 | `TestFoldSearchAndStarsPreserveScores` 验证同公司、同城市且规范标题相同的岗位在列表折叠，库内仍为三条。组头使用当前方向的最新分数，同毫秒取 ID 较大者。覆盖短词 LIKE、三字及以上 trigram 和跨方向筛选。 |
| JOB-05 | `TestNormalizeCompany` 覆盖品牌、全半角、地区、法律后缀及独立公司。`TestRecentApplicationWithCompanyAliases` 验证自定义别名对已有岗位和随后入库生效、180 天窗口可配置、不同岗位方向分开、已打招呼和未投即结束均排除。 |
| JOB-06 | `TestDailyCheckAndArchive` 拨时钟验证到期不打开页面、已关闭变为过期、打不开单独记状态、成功清除不可达，以及同日重跑、次日检查、投递前同步检查。页面解析和真实页面夹具由 S 验收。 |
| JOB-07 | `TestDailyCheckAndArchive` 覆盖 30 天边界、已投和收藏豁免、打开详情时调用 `Touch` 防止归档。`TestFoldSearchAndStarsPreserveScores` 覆盖手动不考虑、恢复和分数保留。 |
| JOB-08 | `TestSchedulesAndCollectNow` 验证 08:00 与 09:00 默认规则、手动参数、改时间后保留启停状态和规则 ID、重复启动及同日调度去重。 |
| JOB-19 | `TestImportCSV` 验证 UTF-8 BOM、GBK、乱序列、缺列及短行、截止、来源文件名与导入时间、重复导入。`TestManualWithoutLink` 验证无链接的手动岗位各有独立编号。 |
| JOB-23 | `TestDailyCheckAndArchive` 验证收藏岗位每日检查且免自动归档、`StarredOpen` 排除已投。`TestFoldSearchAndStarsPreserveScores` 验证加星筛选和分数不变。 `TestWatchCardMergesReasonsAndAcknowledges` 验证公司收藏、新岗位和临近截止同日合并、重跑去重、知悉、同日新增重用原卡和次日分卡。截图对照由主持人验收。 |

## App 接线

```go
service := jobs.New(jobs.Deps{
    DB: db, Queue: queue, Proposals: cards, Checker: checker,
    Now: time.Now, Log: log,
})
if err := service.Register(); err != nil {
    return err
}
if err := service.EnsureSchedules(ctx); err != nil {
    return err
}
```

`Checker` 由 S 提供。若采集服务也需要 `jobs.Store`，可用持有服务指针的转发器注入 `Checker`，创建两个实例后再启动队列。应用启动时注册一次。 `Log` 接已有的 `*applog.Logger`，可留空。所有数据库写入通过现有 `data:changed` 事件通知界面，常用订阅表为 `jobs`、`companies`、`job_scores`、`applications`、`settings`、`schedules`、`tasks`、`proposals`。

| 方法 | 参数和结果 |
| --- | --- |
| `Upsert` | `[]jobs.Posting → jobs.UpsertResult`。采集、联网和浏览收录使用 `jobs.Store`。原始 URL 留给界面和检查器，缺平台编号时以规范 URL 作身份。 |
| `List` | `jobs.Filter → []jobs.Group`。空状态读 `open`，可选 `archived`、`expired`。先筛选岗位再折叠，`jobs` 含组头。 |
| `Get` | `id → jobs.JobView`。使用当前求职目标，`related` 含各状态的同组其他岗位。界面打开岗位详情或保存备注时调用 `Touch`。 |
| `Touch` | `id → error`。记用户最后操作时间。 |
| `Dismiss` / `Restore` | `id → error`。分别设为 `archived` / `open` 并记操作时间。 |
| `StarJob` / `UnstarJob` | `id → error`。收藏或取消收藏，同时记操作时间。 |
| `Companies` | `() → []jobs.Company`。显示当前已存的公司和自定义别名。 |
| `SetCompanyAliases` | `id, []string → error`。整组替换自定义别名。添加已有公司名为别名时，移动该名下的岗位并保留岗位 ID。原公司记录及其规则、收藏等资料保留。解除别名后影响后续入库。 |
| `StarCompany` / `UnstarCompany` | `id → error`。收藏或取消收藏。 |
| `RecentApplication` | `companyID, category → *jobs.Applied`。无符合条件时返回 JSON `null`。 |
| `CheckBeforeApply` | `id → jobs.CheckState`。同步检查并写入状态，平台阻断错误随结果返回。投递前按状态和错误决定后续操作。 |
| `StarredOpen` | `companyID → []jobs.Job`。读取仍开放、已收藏且实际未投递的岗位，供第 9 步限投查询。此方法返回岗位基础信息，分数字段为空。 |
| `ImportCSV` | `path → jobs.ImportResult`。未提供身份或链接时按文件名、公司、标题、城市及同名行次序生成编号。跳过计数包括缺公司或职位的行及已存在且内容相同的行。 |
| `AddManual` | `jobs.Posting → id`。自动写入手动来源，无链接时生成独立编号。 |
| `CollectNow` | `() → taskID`。每次调用排一条手动采集任务。 |
| `CollectSchedule` / `SetCollectTime` | `() → jobs.Schedule` / `"08:00" → error`。修改现有规则会保留启停状态。 |

`TargetID=0` 时 `List` 使用资料页当前求职目标。组内和组间均按已知分的平均值降序排列，未知和已排除岗位随后排列，分数相同按岗位 ID 降序。岗位分类可由 `Posting.Category` 指定，否则用标题关键词分类。岗位的 `detail` 表示 `full` 或 `summary`，解析结果和分数详情分别读 `jd_fields` 和 `score_detail`。

### JSON 示例

毫秒时间和分数的未知值使用 `null`。列表条目 `Job` 与详情的基础字段一致，下面的详情示例展开该结构。前端可用 `starred_at != null` 得到布尔收藏状态，用 `Group.jobs` 去掉 `head.id` 得到折叠的其余条目。

```json
{
  "filter": {"status":"open","starred":true,"query":"后端","category":"后端开发","target_id":3},
  "posting": {"platform":"feishu","external_id":"job-123","url":"https://example.com/jobs/123","company":"示例科技有限公司","title":"后端工程师","city":"北京","job_type":"campus","jd":"开发服务端","fields":{"degree":"本科"},"detail":"full","category":"后端开发","source":"collect","source_ref":"89","deadline":1796662800000},
  "upsert_result": {"added":[12],"updated":[8],"unchanged":[9]},
  "group": {"dedupe_key":"[\"示例\",\"后端工程师\",\"北京\"]","head":{"id":12,"title":"后端工程师","resume_score":82},"jobs":[{"id":12,"title":"后端工程师","resume_score":82},{"id":13,"title":"后端工程师","resume_score":73}]},
  "job_view": {
    "id":12,"platform":"feishu","external_id":"job-123","url":"https://example.com/jobs/123",
    "company_id":5,"company":"示例","company_starred":true,"title":"后端工程师","city":"北京","job_type":"campus","category":"后端开发",
    "source":"collect","source_ref":"89","detail":"full","status":"open","deadline":1796662800000,
    "starred_at":1796058000000,"check_state":"ok","checked_at":1796058000000,"fetched_at":1796058000000,"created_at":1796058000000,"touched_at":1796058000000,"updated_at":1796058000000,
    "target_id":3,"resume_score":82,"target_score":null,"resume_swing":9,"target_swing":20,"excluded":false,
    "jd":"开发服务端","jd_fields":{"degree":"本科"},"score_detail":{"resume":[{"key":"skills","score":82}],"target":[{"key":"salary","score":null}],"resume_swing":9,"target_swing":20,"summary":false,"weights":{}},
    "recent_application":{"title":"后端开发","applied_at":1793466000000,"status":"interviewing"},
    "related":[]
  },
  "company": {"id":5,"name":"示例","ats":"feishu","careers_url":"https://example.com/jobs","aliases":["示例研究院"],"starred_at":1796058000000},
  "collect_schedule": {"id":2,"time":"08:00","rule":"daily 08:00","enabled":true},
  "import_result": {"added":12,"updated":2,"skipped":3},
  "check_before_apply_result": "unreachable",
  "collect_now_task_id": 89,
  "add_manual_job_id": 12
}
```

### 任务、卡片和设置

| 键或种类 | 接线与行为 |
| --- | --- |
| `rank.score` | 一次入库整批最多排一个任务，参数 `{"job_ids":[12,8]}`。R 用 `Network: true` 注册。只有来源和抓取时间变化时沿用现有分数。详情级别、公司、类型或方向变化也重排打分，入库统计仍按标题、JD、页面字段、城市和截止判断更新。 |
| `jobs.collect` | 由 S 注册。每天本地时间 08:00，参数 `{}`。手动参数为 `{"manual":true}`。 |
| `jobs.check` | J 通过 `Register()` 注册，每天本地时间 09:00，参数 `{}`。本地截止和归档可离线执行。状态取 `ok`、`deadline`、`closed`、`unreachable`。页面验证阻断交任务队列处理。 |
| `jobs.watch` | 卡片每家公司每天一张。单条 payload 为 `{"company_id":5,"job_ids":[12,19],"reason":"new"}` 或 `{"company_id":5,"job_ids":[23],"reason":"deadline"}`。同日两个原因是同一张卡的两个条目，操作按钮显示「知道了」并走已有卡片确认。知悉后同日出现新消息会重开原卡。 |
| `jobs.recent_days` | JSON 正整数，默认 `180`。按本地时区向前计算窗口。 |

暂无专属工具绑定。CSV、手动录入及收藏均复用岗位库写入。已有关闭岗位恢复开放时由界面调 `Restore`，自动检查按约定只记录 `ok`；新入库岗位和三天内的截止走收藏公司卡片。
