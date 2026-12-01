# 第 8 步 S · 浏览器采集

官网、BOSS、过期检查和牛客正文都在内置浏览器的隔离环境读取。页面脚本只读取 DOM，列表加载只滚动。验证和异常使用已有的暂停与卡片机制。页面文案作为外部内容交给无工具的快档模型，模型提取的公司、标题与非空城市必须能在本机逐字核对。

## 验收记录

主持人在 macOS 真窗口运行 `bash scripts/step8-probe.sh collect`，退出码 0，全部探针通过。

| 验收项 | 已核对的结果 |
| --- | --- |
| JOB-01 | 飞书招聘、Moka、北森的列表与详情通过夹具验证。检查了公司、标题、编号、城市、招聘类型、JD 和截止时间，飞书列表滚动后二条都读到。Go 表驱动测试检查网址和 DOM 分类、JSON-LD、固定字段、届次、缺编号回退及模型结果的逐字核对。 |
| JOB-02 | BOSS 夹具从首屏滚到第二屏，读到两条。完整详情升级为 `full`，登录后才可见的详情保留 `summary`。Go 测试覆盖可用、未登录、受限、空结果、异常五态。 |
| JOB-03 | 真窗口核对默认 10 页、修改后的上限、过期检查共用额度，以及平台受限返回 `*browser.BlockedError`。Go 测试用本地时区时间验证午夜清零及当日限额。 |
| JOB-06 | 真窗口核对关闭文案、HTTP 404、已过截止日期、正常和连接失败。表驱动测试覆盖闭站文案、非状态正文、时区、无效日期和服务器错误。 |
| JOB-08 | 一次混合采集中，BOSS 受限后官网继续，入库标注 `collect` 和 `task:81`，批次结果能回读。任务注册为联网任务并报告进度。定时规则由岗位库注册。 |
| JOB-09 | `PostingReader` 真窗口验证详情页直接返回一条，以及列表页的详情读取上限。 |
| JOB-12 | 真窗口读出牛客夹具正文，排除页尾，篇间等待在 2～6 秒之间。第二个地址出现验证码后第三个地址未打开，小红书链接被直接拒绝。 |
| JOB-20 | 网址规则用 Go 测试。真窗口在当前页通过 JSON-LD 的 `JobPosting` 识别详情，也验证普通官网和带可见注入文字的页可以抽取岗位，且没有发生点击或提交。地址栏按钮由宿主接线。 |
| BRW-16 | BOSS 改版夹具返回 `*browser.StructureError`。大纲只含标签、层级和数量，该列表的数据未交给岗位库。 |

本机检查通过 `go test ./internal/... ./pagescripts/... ./cmd/probe`、`go vet ./internal/browser/...`、`bun test pagescripts`。Bun 17 项通过，包含 ATS 夹具、隐藏文本、Readability 副本读取和 BOSS 同一页面重复执行。真窗口日志在工单目录的 `webkit-probe.log`。已登录的真实 BOSS 页面仍需主持人用 `page.Tools.CaptureFixture` 核对，包括校园筛选的 `experience=102`。官网清单地址来自归档记录，当前可达性和各网站实际版式由现场验收确认。

## 接线

`collect.New(collect.Deps{DB, Store, Targets, Queue, Caller, Sessions})` 返回 `*collect.Service`，同时注册 `jobs.collect`，任务选项为 `Network: true`。已有浏览器宿主时，可注入 `Open` 复用其会话。默认用 `Sessions.OpenHidden`，并由 `Queue` 提供闸门和 `ReportPlatformIssue`。生产环境 `TestMode` 为 `false`。夹具可注入 `Now`、`Pause` 和本机 `BOSSSearchURL`。如需单独收集 BOSS 异常停下的结构化日志，传 `Log *slog.Logger`，日志只记录停止原因。

| 接口 | 调用与数据 |
| --- | --- |
| `jobs.collect` | 参数例 `{"target_id":3,"platforms":["boss","official"],"manual":true}`。`target_id:0` 使用当前方向，空 `platforms` 使用全部来源，`official` 包括 ATS。 |
| `Result(ctx, taskID)` | 按任务编号读取本次执行的持久化结果。例 `{"task_id":81,"platforms":[{"platform":"boss","read":0,"added":0,"stopped":"blocked","at":"BOSS 第 1 页"},{"platform":"feishu","read":2,"added":2,"stopped":"done","at":"官网 1/1"}]}`。未登录时 `stopped` 为 `login_required`，提示用户在 BOSS 会话登录。其他状态有 `daily_limit`、`structure`、`paused`、`empty`、`no_queries`、`no_job_page`、`offline`、`timeout` 和 `error`。 |
| `Queries(ctx)`、`SetQueries(ctx, []boss.Query)` | 例 `[{"keyword":"平台开发","city":"杭州","job_type":"campus"}]`。保存 `null` 恢复按方向生成，保存 `[]` 关闭自动 BOSS 查询。城市匹配城市码，无法映射的城市不会扩大到全国。 |
| `DailyPages(ctx)`、`SetDailyPages(ctx, pages)` | 页数是 JSON 整数，例如 `10`。`0` 停止后台 BOSS 读取。打开搜索页、滚动读下一屏、打开详情和过期检查都占同一天的额度。 |
| `Sites(ctx)`、`AddSite(ctx, site)`、`RemoveSite(ctx, url)`、`ImportSitesCSV(ctx, data)` | 站点例 `{"name":"示例科技","url":"https://careers.example.org/jobs","source":"custom"}`。列表的来源也可为 `starred` 或 `builtin`。CSV 可带 `name,url` 或 `名称,网址` 表头，全部校验后一起写入。结果例 `{"imported":2}`。 |
| `collect.LooksLikeJob(url)`、`CurrentPageLooksLikeJob(ctx, p)` | 网址入口适合地址栏立即判断。如果网址没有详情特征，在当前页完成加载后调用第二个方法，从 DOM 检查 `JobPosting`。两者都返回布尔判断。 |
| `ReadPosting(ctx, p)`、`ReadList(ctx, p)` | 使用调用者持有的当前页。单条例 `{"platform":"feishu","external_id":"example:123","url":"https://example.jobs.feishu.cn/campus/position/123/detail","company":"示例科技","title":"后端开发工程师","city":"北京","fields":{"graduation":[2027],"cities":["北京"]},"detail":"full"}`。列表项例 `{"title":"后端开发工程师","url":"https://example.jobs.feishu.cn/campus/position/123/detail"}`。点「收进岗位库」后由宿主填 `source=browser`、`source_ref=<页面链接>`，再调用 `Store.Upsert`。 |
| `ReadPostings(ctx, url, limit)` | 实现 `jobs.PostingReader`。从公开会话读取详情或列表，列表最多打开 `limit` 个详情。识别不到招聘页返回 `jobs.ErrNotJobPage`，联网搜索调用方填写来源字段。 |
| `Check(ctx, jobs.JobRef)` | 实现 `jobs.Checker`。输入例 `{"id":17,"platform":"feishu","external_id":"example:123","url":"https://example.jobs.feishu.cn/campus/position/123/detail"}`。结果为 `ok`、`closed`、`deadline` 或 `unreachable`。日期按中国标准时间处理，只有日期时到当日 23:59:59.999 截止。 |
| `ReadArticles(ctx, urls)` | 实现 `jobs.ArticleReader`。结果例 `[{"url":"https://www.nowcoder.com/discuss/123","title":"后端面经","text":"正文"}]`。同批最多 5 篇，平台验证会返回此前读到的文章和 `*browser.BlockedError`。 |

飞书子域名、Moka 租户和北森子域名的岗位编号带租户前缀。结构化字段交给 J 存入 `jobs.page_fields`，下游评分可结合 JD 补充。BOSS 条目落库用去除会话查询参数的详情地址。采集任务直接调用 `Store.Upsert`，新增数取其返回值。

## 站点经验和数据来源

`site_playbooks.list_rule` 的值是 JSON，例如 `{"selector":".position-list a[href]","paging":"scroll"}`。已知 ATS 共用各自的键 `feishu`、`moka`、`beisen`，其他官网用可注册域名。每次先试已有规则，失效才重新找。普通官网有多个候选规则时，可用快档模型在已验证的选择器里择一，输入只含选择器和链接数量。重新识别时只更新列表规则及时间，入口和表单字段经验由同一行保留。

- 内置官网摘自 Git 归档 `archive/v1-2026-11-28` 的 `vendor/employer-registry/cn.yaml`。字节、小鹏、莉莉丝使用归档中飞书校招站点的职位列表路径，腾讯和哔哩哔哩采用归档采集代码的校招入口。
- BOSS 选择器参考该归档的 `packages/core/src/collectors/matchers.ts` 和 `tests/web-fakes.ts`。城市码表沿用归档中 MIT 许可的 374 城市数据，附原版权声明。[boss-zhipin-scraper](https://github.com/eatmoreduck/boss-zhipin-scraper)
- Readability 沿用仓库已有 npm 依赖，通过 `bun pagescripts/build-readability.ts` 更新隔离环境的嵌入脚本。提取在文档副本上运行，源码附版权和许可声明。[Mozilla Readability](https://github.com/mozilla/readability)
