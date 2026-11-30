# 第 1 步 A · MyGo 后端验收记录

实测环境为 macOS 27.2 arm64、Go 1.27.4、MyGo v0.10.0。从仓库根目录执行下表命令。先用 `bash scripts/build-step1-macos.sh` 构建签名 App，手动验收命令使用其中的 `build/darwin-arm64/CV.app/Contents/MacOS/CV`。

| 编号 | 结论 | 实测依据和待验事项 | 重跑 |
| --- | --- | --- | --- |
| MYGO-01 | 要人在场 | 两个独立 App 进程先写后读，三个具名会话依次得到 `profile=boss/jobs/normal`。BOSS 与一家官网需要用真实账号登录，关闭后用同一条命令重开，确认仍登录。 | 本机 `bash scripts/step1-browser.sh`，真站见下方手动命令 |
| MYGO-02 | 过 | 同一主机设置同名 Cookie，每个会话只读到自己的值，重启亦然。 | `bash scripts/step1-browser.sh` |
| MYGO-03 | 过 | Swift 使用具名 `WKContentWorld`。Go 收到 `{"marker":17,"sharedDOM":"MyGo 表单夹具"}`，页面自己的执行环境读取变量得到 `undefined`。 | `bash scripts/step1-browser.sh` |
| MYGO-04 | 要人在场 | 本机页面的 `change` 事件收到 `sample.pdf`、414 字节和 `%PDF-`，脚本只设置 `input.files` 即取得结果。网申系统是否开始解析由 Claude 在测试表单确认。 | 本机 `bash scripts/step1-browser.sh`，真站用下方 `upload` |
| MYGO-05 | 要人在场 | 本机输入「杭」，异步出现「杭州西站」「杭州」，精确选中「杭州」并读回。飞书招聘、Moka、北森分别待测。 | 本机 `bash scripts/step1-browser.sh`，真站用下方 `select` |
| MYGO-07 | 要人在场 | 本机 MyGo 建立原生弹窗，弹窗可见 `window.opener`，弹窗 HTTP 响应写入的 `popup=shared` 主页面可读。扫码与第三方认证回跳后是否保持真实登录待测。 | 本机 `bash scripts/step1-browser.sh`，真站用下方站点命令 |
| MYGO-08 | 过 | `127.0.0.1` 父页的 `iframe.contentDocument` 为 `null`，Swift 直接在明确指定的 `localhost` 子框架运行隔离脚本，读回「姓名」，写入后由页面事件回读「测试姓名」。 | `bash scripts/step1-browser.sh` |
| MYGO-09 | 过 | 一个原生窗口摆放三个 `Window.NewWebView`，各自读到各自会话的 Cookie。调用窗口的 `Close` 后，三个 WebView 和窗口均报告已销毁。 | `bash scripts/step1-browser.sh` |
| MYGO-10 | 要人在场 | 提供 BOSS 具名会话入口。由 Claude 和用户记录附件简历上限及「发简历」是否只列已上传的附件，并回填「BOSS 后续」。 | `build/darwin-arm64/CV.app/Contents/MacOS/CV --step1-site boss` |
| MYGO-11 | 过 | 实际驱动为 SQLite 3.54.1，FTS5 写入 `secure-delete=1` 后插入并删除夹具词，索引格式 5，`MATCH` 命中 0。 | `go run ./cmd/probe -mode sqlite` |
| MYGO-12 | 过 | Chrome 中，原生绑定在无 runtime 时拒绝调用。测试桥注入后，生成的 `Greeter.greet` 通过同源 HTTP 调用了真实 Go 方法并显示 `Hello, 测试! This message comes from Go.`。 | `bash scripts/step1-test-core.sh` |
| MYGO-13 | 过 | `codesign --verify --strict --deep` 通过，Vision 助手为 `Signature=adhoc`。签名 App 内 Go 调用助手，识别 Typst 生成的两行「求职进度截图测试」「软件开发工程师」。 | `bash scripts/step1-ocr.sh` |
| MYGO-15 | 要人在场 | 需在 BOSS 账号查看 HR 回复前的发图能力，由用户决定是否对约定的测试会话试发。若平台限制发图，按规范等 HR 回复后发。 | `build/darwin-arm64/CV.app/Contents/MacOS/CV --step1-site boss` |
| MYGO-16 | 过 | 下方列出三个运行场景的实测值。安装含 Typst 和 Vision 助手，主窗口使用当前 Web 前端，后台页加载内置 HTML。 | `bash scripts/step1-memory.sh` |
| 隐藏页面 | 过 | 自定义协议加载内置文件，窗口不可见，返回 `{"result":"内置页面"}`。前一任务占用时第二个等待超时，前一窗口销毁后可再次执行。 | `bash scripts/step1-browser.sh` |

## MYGO-16 实测

| 指标 | 实测（十进制 MB） | 目标 |
| --- | ---: | --- |
| DMG | 19.97 | ≤ 50 MB |
| 安装后 App 文件大小 | 57.43 | ≤ 150 MB |
| 托盘常驻 | 56.36 | ≤ 150 MB |
| 主窗口打开 | 73.37 | ≤ 400 MB |
| 主窗口和后台任务 | 89.40 | 活跃网页内容进程由 1 增至 2 |

内存为单次运行的物理占用采样。脚本按进程打印 App 和 WebKit 的内容、GPU、网络进程。托盘采样时无活跃网页内容进程，WebKit 的 GPU、网络辅助进程仍占约 20 MB。此前一次构建的后台采样为 149.05 MB，当时 WebKit GPU 进程为 68.29 MB，活跃网页内容进程仍为 2。PDF 资源、实际前端和后台任务接入后的最终体积与内存需复测。

## 真站手动验收

下列网址和选择器为参数示例，填写实际测试站点和字段。真实登录由用户在 App 里操作。表单验证分别使用约定的测试页面和合成 PDF。到目标表单后在终端按回车执行一次，命令会核对当前页面与指定地址的来源。

```sh
build/darwin-arm64/CV.app/Contents/MacOS/CV --step1-site boss
build/darwin-arm64/CV.app/Contents/MacOS/CV --step1-site jobs 'https://example.com/jobs'
build/darwin-arm64/CV.app/Contents/MacOS/CV --step1-site jobs 'https://example.com/apply' upload '#resume' cmd/probe/sample.pdf
build/darwin-arm64/CV.app/Contents/MacOS/CV --step1-site jobs 'https://example.com/apply' select '#city' '[role=option]' '杭' '杭州'
```

如真实站点验收失败，按验收规范记录退路。登录态失败时评估外接 Chrome／Edge，真实登录弹窗失败时回到设计另定方案，PDF 上传失败时改用户拖入，搜索选项失败时由用户填，跨源读写失败时走复制模式。

## 对接

- B 单的 pdf.js 可调用 `browser.NewHiddenPages("cv-pdf", assets)` 注册内置资源，然后从后台 goroutine 调用 `Eval(ctx, "viewer.html", script)` 接收 `json.RawMessage`。需要多次脚本调用时用 `WithPage(ctx, name, func(*mygo.Window) error)`。App 托盘模式须保留 `App.OnWindowAllClosed` 侦听。隐藏页验收只覆盖通用宿主。
- `browser.AttachWorld(win, frameOrigin)` 在顶层 WebView 窗口加载地址前执行。设空来源仅用顶层脚本，设明确来源时可在该来源最近登记的一个子文档执行。导航后会检查子文档身份。MyGo 版本升级时重跑原生模块和夹具，Swift 层依赖顶层 `WKWebView` 是 MyGo 窗口 contentView 的直接子视图。
- MYGO-12 的测试启动方式是 `bash scripts/step1-test-core.sh --serve`。页面调用名为 `Greeter.Greet`，接收一个字符串且返回字符串，使用 `POST /__cv_test/bind`。该原型只覆盖一个绑定，未提供事件订阅或全量应用 RPC。
