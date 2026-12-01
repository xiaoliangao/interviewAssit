<p align="center"><img src="resources/icon.png" width="128" alt="App 图标：墨色底上的一朵白云"></p>

<h1 align="center">求职助手</h1>

<p align="center">一个人用的求职桌面应用：岗位、简历、网申、进度、面试放在同一处，数据留在本机。</p>

助手形象叫**朵朵**：一朵八瓣的白云，两只黑眼睛。名字取「一朵云」「一朵花」的「朵」。它浮在窗口一角，点一下或按 `⌘J` 打开助手浮窗。

## 功能

| 模块 | 能做什么 |
| --- | --- |
| 岗位 | 从招聘官网、校招公告和 BOSS 直聘采集岗位，按目标匹配和简历匹配两项打分，同名岗位合并 |
| 简历 | 导入 PDF 建立经历库，按岗位定制简历（Typst，四套模板），每条改动都能对回原始经历 |
| 投递 | 网申助手在可见的浏览器窗口里找入口、填表，默认停在提交前由你点提交；可开「有把握时提交」（由 Jev 判断）；BOSS 打招呼；每日限投 |
| 进度 | 用 IMAP 收取邮件，Jev 先分拣出与求职有关的，主模型识别面试邀请、测评链接、拒信和 Offer 并写摘要，自动更新投递状态和日程；助手能读这些摘要 |
| 面试 | 面经与题库；模拟面试支持文字和实时语音（百炼 Qwen-Omni-Realtime 负责听说，主模型在后台当主考官） |
| 助手 | 对话、工具调用、确认卡片、联网搜索（附出处）、长期记忆 |
| 资料 | 个人资料与登记库，从 GitHub 导入项目经历 |
| 设置 | 模型与用量看板、自动化级别、隐私、数据与备份、通知、外观 |

## 隐私与安全

- 数据存在本机的 SQLite 数据库里；API Key、邮箱授权码、GitHub 令牌只存在权限为 0600 的本机密钥文件里，不进数据库和日志。
- 发给模型的内容先经过脱敏层：姓名、电话、邮箱等身份信息换成占位符。浏览记录、cookie、登录状态和表单里填的真实值一律不发给模型。
- 网申脚本只读页面、写入字段、点击已有元素，不发网络请求；遇到验证码、滑块和短信验证一律停下。
- 对外的每个动作（提交、发消息）先记账，回执对不上不会重发。

## 模型与服务

| 用途 | 服务 |
| --- | --- |
| 对话与各项任务 | 任意 OpenAI 兼容或 Anthropic 接口的服务商；选一个主模型（从服务商的模型列表里挑），可配备用，个别任务可另指定 |
| 网申里的小决定和提交闸门、邮件分拣 | Jev（TypeSafe），可走官方或 OpenRouter |
| 联网搜索 | 主用 AnySearch；备用 DeepSeek 搜索接口，或通过 OpenRouter |
| 实时语音模拟面试 | 百炼 Qwen-Omni-Realtime（北京地域） |

所有密钥都在 App 的设置里填写。服务商可以在「设置 · 模型」里测试连接、查看模型列表。App 不计费、不设上限，费用由各服务商按自己的账户结算；「设置 · 用量」按模型和任务显示本月的调用次数和 token。

## 技术栈

- 桌面外壳：Go + [MyGo](https://github.com/egoist/mygo)（macOS 用 WKWebView，Windows 用 WebView2）
- 界面：React 19、TanStack Query、Tailwind CSS v4、shadcn/ui
- 存储：SQLite（sqlc 生成查询代码）
- 简历排版：Typst

## 目录

```
cmd/app/        App 入口、前端绑定、端到端自检
internal/       各模块（agent、applier、jobs、resume、voice、llm、store……）
web/src/        前端页面与组件
scripts/        构建、自检、图标生成脚本
docs/spec/      设计文档与验收规范
DESIGN.md       界面规范（颜色、组件、动效）
```

## 开发

需要 Go 1.27 和 Bun。

```bash
bun install
bun run dev                     # 开发模式
bun run generate                # 改了 Go 绑定后重新生成 web/src/mygo.ts
bun run build                   # 构建 macOS 版
bash scripts/build-windows.sh   # 构建 Windows 便携版
```

检查：

```bash
go vet ./... && go test ./...
bun run typecheck
bun run check:design                     # 前端只用 DESIGN.md 里的颜色
bash scripts/demo-check.sh <输出目录>    # 端到端自检：用假模型和本机测试站点，不碰真实网站和服务
```

App 图标、菜单栏图标和朵朵的轮廓由 `scripts/make-mascot.py` 生成。

## 文档

- [设计文档](docs/spec/design.md)
- [验收规范](docs/spec/acceptance.md)
- [界面规范](DESIGN.md)
- [第三方组件与许可](THIRD_PARTY.md)
