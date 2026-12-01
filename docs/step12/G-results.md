# 第 12 步 G · GitHub 仓库与出处

## Go 接口和绑定

`github.New(github.Deps{DB, Queue, Caller, Proposals, Profile, Secrets, Layout, APIBase, HTTP, Now, Log, TestMode})` 返回 `*github.Service`。有队列时构造函数会注册 `github.extract`。应用启动时遍历 `CardHandlers()` 并向卡片服务注册 `github.unbacked`。生产环境让 `APIBase` 留空，默认使用 GitHub 公共 REST 地址。自检把 `TestMode` 设为 `true` 并传入夹具的本机 URL。

| 方法（省略首参 `context.Context`） | 返回字段和操作 |
| --- | --- |
| `Connect(token string)` | `connected`、`login`、`token_mask`。校验成功才保存。绑定层避免把参数记入日志。 |
| `Status()` | 同上。遮罩由服务端生成。 |
| `Disconnect()` | 返回错误或成功。清除本机凭据、GitHub 副本和 GitHub 列表。经历出处和上传项目仍可访问。重新读取连接状态。 |
| `RefreshRepos()`、`Repos()` | `github`、`uploads` 两组 `Repo[]`。首次选中值为 `false`。限频时已取得的分页会落库，报错后可重新读 `Repos` 显示已取得的部分。 |
| `Upload(zipPath string)` | 新的 `Repo`。绑定由本机文件选择器取得路径。上传后需勾选，可直接估价和提取。 |
| `Select(id int64, on bool, confirmed bool)` | `selected`、`confirmed`、可选 `warning: {message, reasons[]}`。用户接受提醒后传 `on=true, confirmed=true`。 |
| `Sync(id int64)` | 更新后的 `Repo`。先勾选 GitHub 仓库。上传项目可直接读本机副本。 |
| `Estimate(id int64)` | `maximum_micro_cny`（`null` 表示价格未知）、`remaining_micro_cny`、`price_known`、可选 `message`。金额单位为人民币百万分之一，用户在界面确认后调 `Extract`。 |
| `Extract(id int64)` | 持久任务编号 `int64`。同一缓存版本在排队或运行时重复调用返回已有编号。 |
| `Draft(id int64)` | 草稿或 `null`。草稿有效时读取 `points` 勾选要保存的项。 |
| `Accept(id int64, indexes []int)`、`Skip(id int64)` | `{table: "github_repos", id}`。索引从 0 开始。接受会在同一事务写入被选要点和出处并结束草稿，跳过只清草稿。 |
| `AcceptUnbacked(id int64, updatedAt int64)` | 卡片对象或错误。此处 `id` 是卡片编号。需要传入最新的 `updated_at`，且要点必须已有可作证的出处。 |

`Repo` 包含 `id`、`name`、`full_name`、`language`、`url`、`stars`、`commit_count`、`year`、`organization`、`private`、`selected`、`confirmed`、`synced_at`、`has_draft`、可选 `upload_bytes` 和 `warning`。GitHub 年份取创建年，上传年份取上传年，上传语言按可读源文件字节数估算。GitHub 仓库列表接口不含提交数，`commit_count` 同步前为 `null`，之后最多计 1000 条。上传项目的 `synced_at` 为 `null`。时间戳为 Unix 毫秒。

草稿包含 `repo_id`、`task_id`、`experience_id`（0 表示没有匹配的经历）、`points[]`（`text`、`sources[]`）、`matched[]`、`unbacked[]`、`read` 和 `contribution`。核对记录包含 `claim_id`、`code`、`text`，以及匹配时的 `sources[]` 或未匹配时的 `missing_numbers[]`。出处包含 `kind`（`readme`、`commit`、`file`）、`ref`、`name`、`excerpt`，可选 `path`、`section`、`commit`、`line_start`、`line_end`。GitHub 出处指向同步时的提交版本。上传出处为 `upload:<导入目录>/<相对路径>#<位置>` 的应用内引用。

`read` 包含 `files`（第二阶段读取的候选文件数）、`commits`（发送的说明条数）、`secrets`（本次替换的匹配数）、`skipped`（按扫描原因计数，另有 `tree_budget`、`payload_budget`）。`contribution` 包含 `own`、`total`、`ratio`（0 到 1，无提交时为 `null`）、`period`、`capped`。

和当前界面草稿接线时，可将两个仓库组拼成列表并加 `kind`。现有草稿里的 `commits`、`size`、`token_hint` 分别取 `commit_count ?? 0`、`upload_bytes ?? 0`、`token_mask`。若选择响应的绑定需要字符串，可映射 `warning.message` 与 `warning.reasons`。

## 事件、存储和待处理

- `data:changed` 由 `store.DB.Write` 提交后发出。涉及 `github_repos`、`tasks`、`experiences`、`claims`、`claim_sources`、`proposals`。连接状态在令牌动作成功后刷新。断开会发布 `github_repos` 的全表刷新（`id=0`）。
- 持久任务 `github.extract` 的参数为 `{repo_id, version}`。阶段进度走 `tasks.SetProgress`。提取前发现未确认的公司名时，任务进入 `waiting_user`，仓库取消勾选并保存界面可读的 `warning`。确认后可再次提取。
- 卡片 `github.unbacked` 的单条 `payload` 为 `{claim_id, claim_code, text, missing_numbers, repo_id, repo_name}`，目标为 `claims/<claim_id>`。用 `claim_id` 跳到「补充出处」，「忽略」调用卡片的 `Reject`。需要同意时走 `AcceptUnbacked`，缺少出处会返回「这条要点还没有出处」，卡片维持待处理。同一要点和仓库在卡片已处理后也不会重复开卡。
- 复用 `github_repos.meta` 和 `synced_at`，无需新增迁移。查询在 `internal/store/queries/github.sql`，生成文件为 `internal/store/sqlitegen/github.sql.go`。项目写入 `experiences`，要点保存为 `claims.status=pending`，出处放入 `claim_sources`。核对成功直接为现有要点添出处。当前资料列表查询只读已确认要点，界面要展示入库后的待确认项时需要接入待确认视图。
- GitHub 每次同步在 `Cache/github/<owner>__<repo>/` 发布一个新缓存版本。提取全程读取本机副本。上传用 `Imports/github-*/project/`。`github.token` 与仅在本机使用的 `github.account` 写入权限为 0600 的 `secrets.json`。

## 设置和发送边界

- `github.max_files` 是 JSON 整数，默认 200，取值为 1 至 20000。`github.commit_emails` 是 JSON 字符串数组，附加给本地作者核对。作者邮箱和令牌不进入模型消息。
- 拣选阶段 JSON 正文最多 32 KiB，输出最多 3000 token。取证阶段正文最多 80 KiB，输出最多 6500 token。两阶段共享最多 6 KiB 的 README 脱敏文本及最多 100 条近期提交，提交区最多 9 KiB。现有要点区最多 12 KiB。超过预算的条目不参与本次核对。GitHub 下载的 ZIP 最多 100 MiB，解压沿用 codescan 限额。
- 两次调用都走 `llmcall.Caller`，任务为 `llm.TaskGitHubEvidence`，后台执行，使用任务范围脱敏。公司名检查在首次发送前完成。注释检查识别常见行注释和块注释。资料的数字只有在真实引用正文中全部出现才记出处。
- 估价读取 `models.routing`、`models.prices`、`fx.rates` 与 `budget.monthly_cny`，使用发送上限和输出上限估两阶段总费用，并计入网关重试和备用模型。实际金额以用量记账为准。

## 自检和体积

```sh
go test ./internal/github -run TestFixtureRepositoryFlow -count=1 -v
go test ./internal/github/... ./internal/profile/... ./internal/store/...
go vet ./internal/github/...
python3 -I -m py_compile scripts/fake_model/github.py
```

App 自检启动 `server := fakegh.New()`，注入 `APIBase: server.URL, TestMode: true`，并在收尾调用 `server.Close()`。沿用 `scripts/fake-model.py`，它会加载 `scripts/fake_model/github.py`。登记名填「金丝雀甲」，邮箱填 `canary@example.invalid`，经历使用 `demoResume` 里的「校园二手交易平台」。用占位令牌 `github_pat_fake_step12_fixture` 连接，刷新、勾选 `username/campus-market`、同步、确认估价并提取。草稿应有「README · 功能」及「提交 a3f9c1e」「cache/item.go」出处，日活 2000 应有一张待处理卡片，本人提交 12/13，时间 2024.03–2024.06。请求记录中应见密钥占位符和 README 姓名占位符。检查仓库令牌、提交邮箱和跳过的文件内容均未出现。

新增 `github.com/google/go-github/v84 v84.0.0` 与传递依赖 `github.com/google/go-querystring v1.2.0`，均为 BSD-3-Clause。Darwin arm64 上同一工作区用 `go build -ldflags='-s -w' ./cmd/app` 测得 67,943,122 字节，临时 Go overlay 引用全部生产 GitHub 接口后为 69,503,570 字节，增 1,560,448 字节。测量含 GitHub 后端及其扫描依赖，夹具未链接。宿主绑定及发布打包由主持人完成。 [go-github 许可证](https://github.com/google/go-github/blob/v84.0.0/LICENSE) · [go-querystring 许可证](https://github.com/google/go-querystring/blob/v1.2.0/LICENSE)

主持人用真实细粒度令牌验证公共及私有仓库的可见范围、组织审批与只读权限、真实 zipball 重定向和断开连接。界面对照包括连接提示、确认公司代码、估价确认、显示出处和待处理卡片（GH-09、COST-10 及 GH-07 的界面项）。 [GitHub REST 建议权限](https://docs.github.com/en/rest/authentication/permissions-required-for-fine-grained-personal-access-tokens) · [GitHub 压缩包接口](https://docs.github.com/en/rest/repos/contents)
