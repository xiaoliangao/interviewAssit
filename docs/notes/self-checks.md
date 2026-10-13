# 验收脚本与外壳自检开关

`docs/review/` 两个脚本和 `ChapterVerse --*-check` / `--shot` 的完整说明。
2026-10-13 从 CLAUDE.md 原样搬来：日期、用户原话、踩过的坑一字未删。CLAUDE.md 里只留不变量和指向这里的一行。

## 验收脚本

`docs/review/` 下的两个可执行脚本。**它们不在 `pnpm test` 里**（一个慢、一个要 Chrome），
但 `pnpm typecheck` 收了它们 —— 见 `tests/tsconfig.json` 的 include：

```bash
pnpm exec tsx docs/review/reproduce.ts   # R01–R12：observed: true 表示缺陷仍存在
pnpm exec tsx docs/review/s1-exit.ts     # S1 出口剧本，25 项，要本机 Chrome
```

`s1-exit.ts` 是 plan §S1 出口条款的可执行版本：在临时目录里走完
「确认事实→指定 JD→最终 PDF→记录投递→看冻结快照→**改掉 JD 和 claim**→重启→备份→恢复」。
**先改再读是这条剧本的关键** —— 冻结是个时间性不变量，只有在源头已经变了之后回头看，
才能区分「真冻住了」和「每次都去读当前值，恰好还没人改过」。

> **这两个脚本烂过。** `reproduce.ts` 曾经悄悄挂在两处签名变更上（`recordApplication`
> 新增必填 `approval`、`scanRepo` 改成 async），一跑就崩 —— 而 CLAUDE.md 当时正指着它
> 当 S0 的进度尺。根因是 `docs/review/` 从来没进过类型检查。现在进了，
> API 一漂 `pnpm typecheck` 当场红。

## 外壳自检开关

外壳自检开关（不在 `pnpm check` 里，坏了没人知道，所以改过界面要手动跑一遍）：

| 开关 | 验什么 |
|---|---|
| `--ui-check` | 起真的 sidecar、走真实调用、把读回来的正文打出来。**「没有报错」不等于「渲染出了内容」**，一棵空的视图树同样安安静静。顺带扫路径泄漏（`/Users/`、`assit `、`.yaml`、`sqlite`、`CLI`、`终端`） |
| `--shot <图> [面板]` | 离屏渲染成 PNG。视觉问题读代码看不出来 —— 对比度、一屏挤不挤、哪块文字糊了，只有看图才知道。`CV_APPEARANCE=light\|dark` 指定外观，`CV_SHOT_SIZE=宽x高` 改画布（默认 1180×760，事实库那种长表单要 1700 以上才拍得全 —— **拍不全等于没拍**）。`CV_SHOT_GENERATE=1` 让简历面板先生成一版最终稿再拍（「这一版」那几块只有生成过才画得出来）；`CV_SHOT_PREP=1` 为第一条投递生成（或取回）一版备战包，拍的是那张 sheet —— 两个都是写操作，只对临时数据目录开。`apply.auto` 拍自动投递跑完一轮的那一块（官网和 BOSS 各几种结果，写死的示例，不进库、不开页） |
| `--gui-check` | **照双击那条路启动**，再问「窗口里到底有没有东西」。和 `--ui-check` 的区别不是查得更细，是**入口不同** —— 后者自己调 `boot()`，所以真启动路径根本不 boot 时它照样全绿。这个坑真出过：窗口开着、面板画着，一条数据都没有。现在它整段跑在 `app.run()` **之后**的一个 Task 里，所以多了一条「主队列活着」；「自动采集排上了」查的是定时器 —— 它在 `boot()` 成功之后才排上，双击那条路没走到那一行就永远不会敲—— 能跑到那一行本身就是证据，还配了一个走 Timer 的 25 秒看门狗（主队列死了的时候只有运行循环自己的东西还能报） |
| `--web-check` | 内置浏览器（2026-10-03）。开浏览器窗口装一张**内置的合成表单页**，经 sidecar 走 `HostBrowserBridge` 把桥走一遍：snapshot 的数量和 label、填写读回、`<select>` 选中、文件框读回名字和大小、页面世界收到了 input / change、能力 7 项旁听否，再在同一页上**真的点一下**（`web:click-check`）：一张合成岗位卡片（挂点击事件、没有链接）被交给模型、点下去页面世界记下 `isTrusted`、落点在卡片里、点击里 `window.open` 开出了新标签页，「立即沟通」「提交申请」没交出去、硬点也被拦下（缩放并滚动之后再点一次，坐标换算错了页面会记 outside），再开一次 `https://example.com` 证明 https 能加载。再让 `web:outline` 把那张页的结构大纲落盘（有控件标签、没有填进去的值）；**指了 `ASSIT_DATA_DIR` 时**另开一张干净的合成表单（挂在 `https://form-check.invalid/` 下，不联网）走一遍网申：`form:plan` 认出照抄的几格、自我评价是要确认的文字且默认不勾、提交钮不在计划里，`form:fill` 只填照抄的那几格、页面收到 input、没有 submit（会写数据目录，所以不指不跑）。再装一张比视口宽 1.6 倍的本地页证明**全览会缩到刚好放下、而且排版视口跟着变宽**（只画小不放宽的 magnification、会让 SVG 图标出毛病的 pageZoom 都过不了这一项），**滚到底页尾看得见**（长页面），再装一张有整屏高吸顶栏的页证明**吸顶栏照旧铺满框**，再装一张页头被右边一块压住、却没有横向溢出的页证明**页头挤坏了会一档档放宽**（窗口宽到压不出来时记「没法验」），再开一次 `http://127.0.0.1:1/`（WebKit 自己的端口黑名单当场拒绝，不走网络）证明**打不开的页面会说原因**，最后往标题栏那一带里的「收起目录」钮上送两次单击（`NSWindow.sendEvent`，不动真鼠标）证明**工具条在标题栏里点得到、目录收起时让开了红绿灯** —— 窗口不在前台时这两项记「没法验」，不算过也不算挂。全过打印 `WEB-CHECK OK`。**不碰任何招聘网站**。`CV_WEB_SHOT=<图>` 拍下窗口（先试 `screencapture -l`，拍不到就 cacheDisplay + takeSnapshot 合成），`CV_WEB_SHOT_NAV=<图>` 另拍一张目录收起时的；`CV_WEB_PROBE=0` 不开 example.com，`CV_WEB_PROBE=<http(s) 网址>` 改探那个网址 —— 打包后想证明「这台机器开得了 BOSS 首页」就靠这个，只开一次、不登录。`CV_WEB_CLICK_URL=<网址> CV_WEB_CLICK_TEXT=<字>` 在真实页面上点一下字里含它的那个元素，报点了谁、开出了哪几页（排查点击用，只点一下、不登录、不填写）。`--ui-check` 里那一行「内置浏览器 能力 7 项 · 旁听 否」也是经 sidecar 问回来的。正常启动时 `CV_OPEN_WEB=<网址>` 会顺手把内置浏览器开到那一页（`open --env CV_OPEN_WEB=… ChapterVerse.app` 也行）——给「先登录好再测」用，只开页不采集；从外面用辅助功能去点工具条上那颗按钮极不可靠，踩过 |
| `--voice-check` | 模拟面试的对话（2026-10-04）。**不开麦、不出声、不起 sidecar**：拿合成的时间线把 `Talk.swift` 的状态机逐条跑（说完 vs 停下来想、倒数里接着说、改字、打断要回声消除证实、咳嗽不算打断、暂停时回执压着、一个字没有不交、噪声下照样收尾、识别器重来字接得上、挑声音的排序），每条变异验过；再把这台机器最好的中文声音合成进内存一次（不放）证明「从麦克风那台引擎出声」走得通。全过打印 `VOICE-CHECK OK`。对话进行中的几屏离屏拍不到，`--shot … mock` 配 `CV_SHOT_TALK=listening\|settling\|thinking\|speaking\|editing\|paused\|tuning\|wrapup` 把画面摆成那一刻（字是写死的示例；`wrapup` 没有答过的块时会给第一题存一段示例回答 —— 写操作，只对临时数据目录开）。**真麦克风、回声消除灵不灵、外放时会不会自己打断自己，只能人测** |
| `--greet-check` | 招呼语（2026-10-13）。给 BOSS 上的几个岗位各写一句（真模型、过闸门、没过用模板），打出来是模型还是模板、几个字、用到几条要点、没用模型那一版的原因 —— 不开页。`CV_GREET_JOBS=<id,id>` 指定岗位，默认取 BOSS 栏里有薪资（读过详情页）的前三个。`CV_GREET_CHAT=1` 再开 BOSS 聊天页，等你在窗口里点开一个**已有的**对话（挑没有未读的），把一句话写进输入框、读回、看找不找得到「发送」（只看不点）、擦掉；对话顶上只打认出了几个字，不打对方是谁。全过打印 `GREET-CHECK OK`。会调模型、会开 BOSS 的聊天页，**不指 `ASSIT_DATA_DIR` 不跑** |
| `--form-check` | 网申助手（2026-10-05）。内置浏览器装三张合成网申表（antd、Element Plus 从 CDN 载，要联网；自建站那张不联网），经 sidecar 用**真模型接入点**拿合成资料（`SAMPLE_PROFILE`，不是你的）从头填到停，读表单自己写在 `#__values` 里的值和预期逐项比，`#__events` 里不能有保存 / 提交。会真的发请求给模型，**不指 `ASSIT_DATA_DIR` 不跑**（复制一份数据目录，连 `secrets/`）；不落快照。`--form-check element` 只跑一张，`CV_FORM_SHOT=<图>` 拍窗口，`CV_FORM_KEEP=1` 留着标签页。全过打印 `FORM-CHECK OK`。**`--form-check auto [review|direct]`** 拿那份数据目录的待投队列真跑一轮自动投递（和「自动投递」按钮同一条路），要登录时停下、每 10 秒看一次你登录好了没有，跑完不退出、把每个申请页的结构存进 `out/`；`ASSIT_FORM_DEBUG=1` 时网申助手每一步的提示词也存进 `out/`。**`--form-check live <网址> [岗位 id]`**（`CV_FORM_SHOT=<图>` 填完拍窗口）在真实网申页上跑一轮，用那份数据目录里**你的**个人资料：开页后等人在窗口里登录、点到要填的表上（同一个站、不是登录页、8 秒没再跳、读得出表），再开始，每一步当场打出来；读表 60 秒不回就报出来不干等；地址只打站和路径（登录回调里有一次性授权码）。填完**不退出**，窗口留给人核对、自己提交（⌘Q 退出）；会落快照（在那份数据目录里）。登录、「投递简历」这类按钮只能人点 |
| `--agent-check` | 采集助手 / 找官网（2026-10-04）。照真的那条路跑一轮 —— 真 sidecar、内置浏览器（WebKit）、**真模型接入点** —— 每一步打出来：`--agent-check site <公司名>` 或 `--agent-check collect "<补充要求>" [站点,站点] [收几个]`（招聘类型、城市、岗位照那份数据目录的采集条件）。会真的发请求给模型、开网页，collect 还会往岗位池里收，所以**不指 `ASSIT_DATA_DIR` 不跑**：复制一份数据目录（连 `assit.sqlite-wal` 和 `secrets/`）再指过去 |
| `--collect-check` | 照「采 BOSS」那条路跑一轮采集（2026-10-13）：真 sidecar、内置浏览器（WebKit）、**你自己在内置浏览器里的登录态**，跑之前、跑之后各打一遍那个平台的闸门（暂停没有、首次采集、今天几页）。`--collect-check [来源 id]`，默认 `boss`。闸门一条不少：首次采集没确认只开 1 页列表、收 1 条、再开它的详情页，暂停着的一页不开。一个都没收时照人在地址栏里敲的那样回去看一眼（不经采集、不记账），打出地址、标题、正文开头，存一份结构大纲，`CV_COLLECT_SHOT=<图>` 再拍窗口 —— 「认不出岗位结构」是没登录、验证页还是改版，只有看到页面才分得清。`CV_COLLECT_DETAIL=<岗位页网址>` 不采集，照人那样开那一页、走「收进岗位池」那条路读一次 —— 首次采集已经用过详情那 1 页之后，读 JD 全文这一段只有这样才验得到。`CV_COLLECT_OUTLINE=<网址>` 照人那样开一页、只存结构大纲、打出地址和标题，不打正文（BOSS 聊天页的正文是别人发给你的话），对着没见过的页面写选择器用。会往岗位池里收、会记账、撞上验证会上锁，所以**不指 `ASSIT_DATA_DIR` 不跑**（复制一份）。登录态在 WebKit 的默认存储里，debug 版和打包版共用（都是 `dev.assit.interview`）：在任一个的内置浏览器里登录过，这里就是登录着的 |

```bash
cd apps/macos && swift build
./.build/debug/ChapterVerse --ui-check                 # 读回真实数据
./.build/debug/ChapterVerse --gui-check                # 真窗口这条路有没有数据
./.build/debug/ChapterVerse --web-check                # 内置浏览器：合成表单页上把桥走一遍
./.build/debug/ChapterVerse --voice-check              # 模拟面试的对话逻辑 + 本机中文声音（不开麦）
./.build/debug/ChapterVerse --shot out.png             # 离屏渲染成图（默认岗位池）
CV_SHOT_SIZE=1180x1700 ./.build/debug/ChapterVerse --shot out.png facts   # 长表单要加高才拍得全
./.build/debug/ChapterVerse --shot out.png practice.tracks   # 指定面板；练习底下四栏写成 practice.<栏>
CV_SHOT_TEMPLATE=tex-deedy ./.build/debug/ChapterVerse --shot out.png resume.template   # 模板右边那一栏（就地预览）；resume.import 拍导入那张 sheet
./.build/debug/ChapterVerse --shot out.png jobs.sources      # 采集源面板（岗位池上的 sheet，离屏拍不到 sheet，所以单独摆）
./.build/debug/ChapterVerse --shot out.png jobs.home         # 岗位池首页（没选岗位时右边那一页，助手的目标在这里写；旧名 jobs.agent）；jobs.agentlog 是浏览器右栏里跑到一半的进度（写死的示例，不进库）
./.build/debug/ChapterVerse --shot out.png jobs.boss         # 岗位池 BOSS 那一栏；jobs.browser / jobs.web 是 BOSS 栏 / 网申栏右边换成浏览器，jobs.subscribe 拍官网订阅那张 sheet
./.build/debug/ChapterVerse --shot out.png jobs.form         # 网申填表那张 sheet（写死的示例）；jobs.formdone 是填完的样子
./.build/debug/ChapterVerse --shot out.png jobs.formagent    # 侧栏里网申助手停下后的结果；jobs.formagentrun 是跑着的进度（写死的示例）
ASSIT_DATA_DIR=<副本> ./.build/debug/ChapterVerse --form-check   # 网申助手：真模型填三张合成网申表、逐项比
ASSIT_DATA_DIR=<副本> ./.build/debug/ChapterVerse --collect-check boss   # 照「采 BOSS」那条路真采一轮；没收到就回去看那一页
CV_WRITE_CHECK=1 ASSIT_DATA_DIR=<临时目录> ./.build/debug/ChapterVerse --ui-check   # 连写路径一起验
```

`--ui-check` 的写路径默认不跑：它会真的改账本、写文件。要跑就**复制一份数据目录**
指过去，而且 `assit.sqlite-wal` 必须跟着复制 —— 只拷主库文件会丢掉还在 WAL 里的那些
提交，读起来一切正常，一写就报外键失败。
