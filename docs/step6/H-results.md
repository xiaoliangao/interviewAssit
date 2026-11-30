# 第 6 步 H · 浏览器宿主

## 验收记录

| 项目 | 结果与证据 |
| --- | --- |
| BRW-01 | 过。三个真实站点视图各自读到同名 Cookie 的独立值，清除 `jobs` 后另外两个仍保留。 |
| BRW-02 | 过。`TestCheckOS` 覆盖 10.15、13.6、14、14.0.0、当前版本格式和无效版本；图形探针也通过本机版本检查。 |
| BRW-03 / MYGO-03、08 | 过。站点主环境读不到隔离变量；跨源 iframe 可以列出和读写，导航后旧编号失效；异步渲染后连续安静才返回。 |
| BRW-06 / MYGO-07 | 脚本侧过。派发的点击、键盘和滚动事件未让出，脚本弹窗被拦下。真实点击触发 60 秒让出与弹窗同会话待用户在场。 |
| BRW-09、11 | 登记库打码、附件元数据及隔离环境 PDF 上传读回过。真实 PDF 拖放待用户在场，模型请求记录由整体验收核对。 |
| BRW-10 | 过。单测拨到 60 秒覆盖原值清除、后复制保留、同值重复制和读取失败。原生剪贴板用缩短计时实测原值清除、后复制保留。 |
| BRW-13 | 过。默认 DuckDuckGo，可切换必应、百度，重载 SQLite 后保留选择。站点合并排序见 `TestSiteGrouping`。 |
| BRW-14 | 过。第二隐藏页等到可取消，与内置隐藏页共用名额；浏览器窗关闭后三个站点视图均销毁。主窗口托盘生命周期由整体验收核对。 |

派发者在图形终端运行自动探针，九项全部通过（exit 0），见工单目录 `host-probe-2.log`。定向 `go test`、`go vet`、`go test -race` 和 `mygo native check` 通过。worker 内的同一签名探针在 AppKit 初始化时收到 SIGABRT，图形工具未获准打开 `CV-Probe`。Seedmux 工单验收因此按环境阻塞记录，批次主持人已确认范围提示来自并行工单。

在图形终端从仓库根目录运行。

```sh
go test ./internal/browser/... ./internal/clipboard ./native/...
go vet ./internal/browser/... ./internal/clipboard ./native/...
(cd native/webkitworld && mygo native check)
bash scripts/step6-probe.sh host
CV_STEP6_HOST_INPUT=1 bash scripts/step6-probe.sh host
```

手动模式按终端提示点击「真实操作测试」，打开并关闭「登录夹具」，然后把右侧「拖动夹具简历 PDF」拖到站点简历文件框。探针要求文件框收到可信变更并读回 PDF 文件大小和签名。

## Go 接线

1. 创建并保留一组 `browser.NewSessions()`。启动时调用 `browser.OSVersion()`，把结果交给 `browser.CheckOS(version)` 并提示其错误。当前发行配置的最低系统版本为 14，旧系统如需进入 App 内提示，需要主持人调整发行配置。
2. 用 `host.New(host.Deps{Sessions: sessions, Yielder: queue, DB: db, Registry: db.Registry(sealer), TestMode: false, Log: logf})` 创建一个宿主。队列实现 `browser.Yielder`，接收当前网址的 `browser.PlatformOf` 键和 `browser.YieldFor`。
3. 在 `App.Run` 前执行 `mygo.BindAs("Browser", h.Bindings())`。声明 `mygo.NewEvent[host.State]("browser:state")` 并用 `h.OnState(func(s host.State) { _ = browserState.Broadcast(s) })` 转发。页面挂载时先订阅，再读取 `Browser.state()` 和 `Browser.sites()`。宿主可在 `App.WhenReady` 之后调用。
4. `h.Show()` 聚焦唯一窗口，界面加载 `/?vibrancy#/browser`。每个站点使用无绑定权限的独立视图。站点区域用 `ResizeObserver` 和 `getBoundingClientRect()` 回传 CSS 像素。布局还受滚动影响时，在滚动后也回传。
5. 后台从 goroutine 调用 `h.OpenHidden(ctx, kind, url)`，成功后立即 `defer release()`。网申复用 `jobs`，加载失败或调用 `release()` 后释放全 App 只有一个的后台名额。调试保存夹具用 `h.ActivePage()`，没有选中站点时返回 `nil`。

## 前端绑定

| 功能 | 生成的 MyGo 方法 |
| --- | --- |
| 窗口及站点 | `show()`、`sites()`、`open(siteId)`、`openURL(session, address)`、`removeSite(id)`、`setSlot(rect)` |
| 地址栏 | `navigate(input)`、`back()`、`forward()`、`reload()`、`stop()`、`state()` |
| 设置 | `searchEngine()`、`setSearchEngine(engine)`、`clearSession(kind)` |
| 复制模式 | `copyFields()`、`copy(key)`、`copyFiles()`、`setFileDragSlots(slots)`、`uploadToActive(attachmentId)` |

JSON 形状如下。会话取 `boss`、`jobs` 或 `normal`。搜索引擎取 `duckduckgo`、`bing` 或 `baidu`。站点顺序为固定 BOSS、最近使用的最多 20 个网申平台、固定常规浏览。文字搜索在常规浏览中打开。

```json
{
  "site": {"id":"jobs:example.com","session":"jobs","platform":"example.com","title":"jobs.example.com","url":"https://jobs.example.com/","fixed":false},
  "state": {"site_id":"jobs:example.com","url":"https://jobs.example.com/","title":"招聘","loading":false,"can_back":true,"can_forward":false},
  "copyField": {"key":"profile.phone","label":"手机","group":"个人资料","display":"138 **** 0000"},
  "copyFile": {"id":1,"title":"简历","size":414},
  "rect": {"x":24,"y":72,"width":800,"height":600},
  "fileDragSlot": {"id":1,"rect":{"x":850,"y":130,"width":160,"height":32}}
}
```

前端可给附件行画一个专用拖拽手柄，避免覆盖同一行的点击按钮。`setFileDragSlots([])` 在面板隐藏时撤下所有手柄。Go 按附件编号从 `attachments` 读取 `kind='resume'` 的 PDF，文件须位于附件目录；拖拽使用 MyGo 的 `DragData` 和 `transfer.FileData`。前端收到附件编号、标题及大小。若站点的文件框无法接住拖拽，可提供用户触发的 `uploadToActive(id)`，由隔离环境查找唯一明确可用的文件框并读回文件名和大小。「我已提交」由填表面板与投递状态接线。

## 原生模块

Swift 在具名 `WKContentWorld` 中在文档开始时登记所有文档，用编号保存子框架的 `WKFrameInfo`。执行前核对文档令牌，列框架前剔除旧句柄。每个文档内的 `MutationObserver` 供 `WaitIdle` 读取顶层文档的安静时间。真实事件在隔离环境经过 `isTrusted` 核对，给 Yielder 的回报节流 200 毫秒。弹窗还核对近期真实按键或指针事件，并让 MyGo 继承发起视图的会话。

MyGo 升级后先运行 `mygo native check`，再重跑第 1 步的 `bash scripts/step1-browser.sh` 和上述自动、手动宿主探针。重点看 MyGo 新建子视图前后的视图树差集、WebKit 用户事件顺序、弹窗数据存储、拖拽原生文件 URL 和关窗释放。
