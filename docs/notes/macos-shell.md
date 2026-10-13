# macOS 外壳：文件分工、坑、打包

管 `apps/macos/`：各文件管什么、踩过的坑全文、打包、图标、原生绑定。
2026-10-13 从 CLAUDE.md 原样搬来：日期、用户原话、踩过的坑一字未删。CLAUDE.md 里只留不变量和指向这里的一行。

## 编译与工具链

图形外壳（SwiftUI，macOS）：

```bash
cd apps/macos && swift build
./.build/debug/ChapterVerse                 # 开发期直接跑，sidecar 用仓库里的 tsx 起
./.build/debug/cv-transcribe status         # 本机转写小工具：系统语音识别现在能不能用（见「边界」里转写那条）
./.build/debug/cv-transcribe transcribe <音频>   # 一行 JSON：按句切好的段，带起止秒数
```

> **编不过的时候先看工具链，别改代码。** macOS 26+ 的 SDK 把 `@State` / `@Binding`
> 实现成了宏，而宏插件 `libSwiftUIMacros.dylib` **只随 Xcode 分发**（在
> `Platforms/MacOSX.platform/Developer/usr/lib/swift/host/plugins/`），Command Line Tools
> 里没有。报错是「plugin for module 'SwiftUIMacros' not found」，看着像项目的问题，
> 其实**任何一个用了 `@State` 的四行 SwiftUI 文件都编不过**。
>
> 三件事按顺序查：`xcode-select -p` 指向 Xcode.app 而不是 CommandLineTools；
> `sudo xcodebuild -license accept`（没同意的话连 `git` 都会报这一句）；
> 换过工具链要 `rm -rf apps/macos/.build` 再编 —— 旧缓存记着上一套 SDK。

## SwiftUI 外壳不在 plan.md 里

plan §2.1 写的是「保留全 TS、pnpm、Zod、SQLite、**Electron/React**」。`apps/macos/` 是 2026-09 用户另行决定的方向，**不是 plan 里的任何一个 S 阶段**；2026-09-18 Electron 外壳已整个删除，SwiftUI 成为唯一的图形外壳。

它和 plan 的关系要分清：

- **一致的部分**：plan §2.1 说「一个 core，按能力增加外壳；CLI 与 IPC 直接消费 core；HTTP、扩展和 MCP 后续复用相同用例」。sidecar + 调用契约正是这句话的落地 —— 外壳换掉的时候，被换的只有外壳那一侧
- **不一致的部分**：plan 的剩余工作量几乎都在 core（S0 的 11 个缺陷、S1 的版本冻结、S2 的事件归约），**换外壳一条都不解决**

所以：**别把「Swift 外壳翻完了 N 个面板」当成 plan 的进度。** 两者是正交的，S0–S3 的验收项一条都不会因为换了外壳而关闭。

## macOS 外壳

`apps/macos/Sources/ChapterVerse/`，SwiftUI + AppKit，**唯一的图形外壳**（Electron 那份 2026-09-18 删了）。

- `App.swift` —— `AppModel` 是唯一的状态持有者（`@MainActor`），面板只读它；
  还有 `--ui-check` / `--shot` / `--gui-check` 自检入口
- `SidecarClient.swift` —— 起进程、帧收发、反向调用分发。工作目录固定在仓库根
- `Host.swift` —— 十二项反向能力：PDF、选文件、选目录、openPath、确认框、重启，
  加内置浏览器的六项 `host:web-*`（全转给 `WebHost`）

（`WebHost.swift`、`BrowserWindow.swift` 两条在 [browser.md](browser.md)）

- 模拟面试的对话（2026-10-04）拆成四个文件：`Talk.swift`（纯逻辑：状态机、端点判定、字幕拼接、挑声音，
  一行音频都没有，`--voice-check` 跑它）、`Dictation.swift`（麦克风 + 本机听写 + 面试官声音的播放节点，
  同一台引擎）、`InterviewerVoice.swift`（AVSpeechSynthesizer 合成进内存）、`MockVoice.swift`（把三者和
  sidecar 接起来的 ObservableObject，面板只读它）
- `Generated/Protocol.swift` —— `pnpm gen:swift` 产出，**不要手改**
- `Design.swift` —— 视觉系统。整个界面只有墨色和纸色，**唯一的彩色是「朱」，
  而朱只出现在「你还欠一个判断」的地方**。看见红就是还没弄完。
  整体按一张校样排：标题宋体（`D.display`，只用在 ≥16 号）、数字衬线、底色暖纸、
  正文进 780 宽的版心（`panelSurface()`）。主操作用 `.buttonStyle(.ink)`，
  不用 `.borderedProminent` —— 后者是系统强调色（多半是蓝）。
  **其余按钮不写样式，默认就是纸色按钮 `.paper`**（细墨线空心框，和 `.ink` 同尺寸；删除不上朱，字退成灰），
  低频的写成旁注 `.note`，纯图标 `.icon`。按钮样式只能从树根往下传，而 sheet 是另一棵树、根上的进不去 ——
  所以**弹 sheet 一律 `.paperSheet`、装视图树一律 `paperHost`**（`tests/shell-style.test.ts` 拦裸 `.sheet(` /
  `NSHostingView(` 和系统按钮样式）。SwiftUI 的 `Menu` 在这个 App 里不认自定义按钮样式，能摊开就摊成按钮。
  core 的英文枚举（sent / chat / core_stack）过 `Words` 再上屏
- 面板一个文件，重的那几个再拆一个 `*Editing.swift` 放 `AppModel` 的扩展

七个非直觉的坑，都踩过：

- **管道里读出来的块必须按顺序喂进 actor。** 每块各开一个 `Task { await feed() }` 看着没问题，
  但 Task 进 actor 的先后不保证 —— 大回复被切成几块时偶尔乱序，拼出一行坏 JSON 被丢掉，
  丢的若是 reply，那个 `await` 永远不返回：窗口画出来了、点不动，日志里什么都没有。
  真实数据上约 7% 的启动会中。`SidecarClient` 现在走一条 `AsyncStream`，坏帧也会记日志
- **`NavigationSplitView` 的 detail 列是懒创建的**，截图拍不到 —— 所以 `--shot` 装的是
  `ShotView`（同样的内容换成 `HStack`），而且走真实窗口 + `cacheDisplay`，
  不用 `ImageRenderer`（List / ScrollView 底下是 AppKit 控件，它渲不出来，只给一张占位图）
- **`argv[0]` 是相对路径时 URL 会一直带着 base**，往上退五层退的只是 `relativePath`，
  打印出来完全正确，但 `Process` 用它启动子进程会落到工作目录下 ——
  算仓库根必须先 `.absoluteURL`
- **代码里 new 出来的 `NSWindow` 默认 `isReleasedWhenClosed = true`**，而 ARC 这边还攥着一份，
  关窗那一下多释放一次，崩在 `NSApplication.run` 的 autorelease pool 里（SIGSEGV，
  堆栈里看不到任何项目代码）。`openMainWindow` 里显式关掉了，关窗改成退出应用；
  内置浏览器的窗口同样关掉了，关窗只是收起来
- **WebKit 开页失败只回调一次、什么都不画**，页面区就是一片空白 —— 「网址打错」「代理没开」
  「证书被拆」在空白上长得一模一样；而失败后 `url` 清回 nil，照常同步的话标签和地址栏也跟着清空，
  人连「打不开的是哪个」都看不见。更糟的是失败的页没有「当前页」，`reload()` 静静地什么都不做。
  `WebHost.errors` 把原因留下，`LoadFailure` 画出来，刷新改成重开那个网址。
  这台机器上最常见的一种：代理软件只给了本地端口、没开系统代理 —— 内置浏览器和 Safari 一样
  只认系统设置，不认别处配的 `HTTPS_PROXY`
- **`main()` 不能是 `async` 的。** Darwin 上 async main 用 `dispatch_main()` 驱动，`app.run()` 于是嵌在
  主队列的一个 block 里 —— 嵌套的运行循环不能再次排空主队列，`app.run()` 之后 `Task { @MainActor }`、
  `DispatchQueue.main.async`、WebKit 的导航回调**一个都不执行**，只有运行循环自己的事件（点击、重绘、
  Timer）还活着。症状：窗口画着、面板有数据（`boot()` 在 run 之前跑完的）、按钮按下去没反应、
  内置浏览器一片空白连错误页都没有。之前「`app.run()` 一接管主线程，视图上的 `.task` 就再也没被排上」
  那条经验是它的另一张脸，当时的绕法是把 `boot()` 挪到 run 之前 —— 绕过了启动，绕不过之后的每一次点击。
  现在 `main()` 是同步的 `@MainActor`，所有异步工作（含四种自检）都放进 Task 由 `app.run()` 驱动
- **手工建窗口、`app.run()` 起的 App 没有菜单栏，于是 ⌘V 在整个 App 里都是死的。**
  ⌘C / ⌘V / ⌘A / ⌘Z 不是输入框自己认的，是 AppKit 顺着「编辑」菜单的 key equivalent
  转给第一响应者 —— 没这个菜单，按 ⌘V 只会往框里打一个字母 v。右键菜单照样能粘，
  所以它看起来像「这个输入框坏了」而不是「整个 App 没菜单」。`installMainMenu()`
  在 `openMainWindow` 之前装；`--gui-check` 里「编辑菜单」那条查的就是它

## 打包

`pnpm package:macos` → `apps/macos/dist/ChapterVerse.app`（约 111MB，gitignore）。

```
ChapterVerse.app/Contents/
  MacOS/ChapterVerse               swift build -c release
  MacOS/cv-transcribe              同一次 release 编出来的转写小工具，约 300KB；识别模型由系统管，不在包里
  Resources/ChapterVerse.icns      由 apps/macos/AppIcon.png 现生成，见下
  Resources/node                   跑这个脚本的那个 node，106MB
  Resources/sidecar/sidecar.js     esbuild 打成一个文件，2.9MB
  Resources/sidecar/better_sqlite3.node
  Resources/vendor/{employer-registry,boss-city-codes}
```

**图标的源图进 git，`.icns` 不进。** `apps/macos/AppIcon.png`（1024×1024）是真源，
`scripts/make-icon.swift` 把它缩进 824×824 的图标网格、按 squircle 裁，再逐档重画成 `.icns`。
以前图标是 Core Graphics 画出来的，那时产物纯粹是派生物、不入库是对的；换成位图之后
代码重算不出来，不入库就等于构建依赖一个别人拿不到的文件。

换图标就是换那个 PNG。换完先看小尺寸：

```bash
swift scripts/make-icon.swift --png <临时目录>        # 导出 16/32/64/128/256/512 逐档看
swift scripts/make-icon.swift --png <临时目录> <别的源图.png>
```

**满幅的头像图会被 squircle 切掉四角，这是应用图标本来的样子。** 但源图本身要是
主体就已经贴边（当前这张的下巴和左边缘都触边），切完会更明显 —— 只有导出来放大才看得出来。

几条不能改的：

- **带的必须是跑打包脚本的那个 node**（`process.execPath`）。原生模块按 ABI 编译，
  换个 node 版本就可能对不上，而那个错误长得像「NODE_MODULE_VERSION 127 vs 130」，
  不像「你带错了 node」
- **`.node` 不进 bundle，也不能进** —— 它要 dlopen 一个磁盘上的真实文件。
  外壳用 `ASSIT_SQLITE_NATIVE_BINDING` 指过去
- **vendor 两个目录都要带**：`bossCityCode()` 是按 `<注册表目录>/../boss-city-codes`
  找城市码表的，只带 employer-registry 会让它静默退化成空表
- **打包后不再看仓库里的 `data/`**：工作目录钉在家目录，于是 `dataDir()` 落到
  指针文件或 `~/.assit-interview/data`。开发树和 .app 各看各的库，这是故意的。
  **但偏好是共用的**：debug 构建和 .app 都写 `dev.assit.interview` 这个 defaults 域（窗口位置大小、
  侧栏宽度、全览开关、滚动条样式）。拿 debug 版测这些会改到用户自己那份 —— 测完 `defaults delete` 掉
- **首次启动必须自己能走通。** 全新机器上事实库不存在，而 `reload()` 里除
  `app:context` 之外的通道都会当场抛 —— 所以 `boot()` 先只问上下文，
  `rubricVersion == nil` 就停在 `SetupView`，点一下走 `facts:ensure` 生成模板。
  以前这里是直接死在启动，还让人去跑一条打包后根本不存在的命令

外壳怎么知道自己在哪种布局里：`AppModel.launchPlan()` 看 `Resources/sidecar/sidecar.js`
在不在 —— 裸二进制的 `Bundle.main.resourceURL` 指向可执行文件所在目录，那里没有这个文件，
所以同一个判断对两边都成立。

不签名、不公证（「双击能开」就够了）。第一次双击会被 Gatekeeper 拦一次，右键「打开」放行。

## 原生模块的绑定

better-sqlite3 的 `.node` 按 ABI 编译。**仓库里就这一份（Node ABI）**，CLI、测试、sidecar 共用。
`ASSIT_SQLITE_NATIVE_BINDING` 这个口子留着是给将来换宿主用的 —— 选哪份由环境变量决定，
不用改代码。

**不要在 `node_modules` 里就地 rebuild 覆盖它。** 曾经有个打包器默认这么干，
于是 CLI 和全部测试当场全挂。
