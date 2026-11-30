# 求职 App 仓库规则（每张工单都附带）

## 分工

- 后端归 Codex：Go 代码（`cmd/`、`internal/`）、放进网页里跑的脚本（`pagescripts/`）、Typst 模板、打包和测量脚本。
- 前端界面（`web/`）和前后端对接归 Claude。需要前端配合的，写清接口约定（绑定方法名、参数、事件名），放进回执，不要改 `web/`。
- 不要改：`.artideck/`、`docs/spec/`（设计文档和验收规范的导出，只读）、`docs/reference/`。
- 设计以 `docs/spec/design.md` 为准，验收以 `docs/spec/acceptance.md` 为准。要改设计里写定的接口、表结构或做法时，先在回执里提出来，不要自己改设计。

## 测试和夹具的分量（用户定）

- 不做过度的夹具和测试。只给容易出错、出错代价大的纯逻辑写小的表驱动测试：转义、脱敏和占位符还原、闸门、回读、迁移、状态机和租约。
- 不搭模拟框架，不做快照测试，不给胶水代码、简单读写、配置加载写测试。
- 夹具页面用到哪页存哪页，不预先把各家网站存一遍。
- 要真实网站、真实账号、听感和看感的项，由 Claude 验收时跑。你要做的是把这些项做成能一条命令或一个按钮跑起来，并把怎么跑写进回执。

## 环境

- Go 1.27.4，MyGo v0.10.0。MyGo 文档在 `$(go env GOMODCACHE)/github.com/egoist/mygo@v0.10.0/docs`，`.agents/skills/` 下有 MyGo 自带的技能说明。
- 本项目的 `.codex/config.toml` 已放开（11-30 起新开的窗格生效）：不弹批准、可以联网、可以写 `~/.seedmux/team/`；沙箱照留，只能写本仓库和临时目录。需要新依赖可以自己 `go get` / `bun add`，在回执里列出加了什么。下载的文件当作不可信：放进新的空目录，不在里面直接运行解释器或构建工具。
- 几位 worker 同时在一个工作区写代码：**不要跑 `go mod tidy`**（别人的包还没写完时会把依赖删掉）。第 2、3 步要用的依赖已经由 Claude 加进 `go.mod`：`modernc.org/sqlite`、`github.com/pressly/goose/v3`、`golang.org/x/time`、`github.com/openai/openai-go/v3`、`github.com/anthropics/anthropic-sdk-go`、`github.com/santhosh-tekuri/jsonschema/v6`。sqlc 装在 `$(go env GOPATH)/bin/sqlc`，生成的代码进仓库，构建时不需要它。还缺别的就 `go get 模块@版本`，在回执里列出。
- 只改工单「范围」里列的目录。别人的目录编译不过时不要去修，回执里说明。
- Typst 官方构建在 `third_party/typst/0.15.1-darwin-arm64/typst`（已核对 GitHub 发布的 sha256，不进 git）。
- 真实调用要花钱或要用户的 key 的（百炼、模型接口），只做到「一条命令能跑」，由 Claude 来跑。

## Git 和安全

- 不 commit、不 push、不 stash、不 reset、不 clean、不切分支、不 rebase。改动留在工作区，由 Claude 审阅。
- 代码、测试、日志、样例里不放任何真实个人信息。样例用：姓名、138 0000 0000、name@example.com、github.com/username；隐私测试用验收规范里的金丝雀值。
- 密钥只放权限 0600 的文件，不进钥匙串、不进日志。App 不存任何网站密码。
- 不在代码里写死本机绝对路径（`third_party` 用相对项目根的路径找）。

## 写法

- 注释用中文，简短，写「为什么」，不写「做了什么」。用户在学 Go，代码要直白：少抽象、少泛型技巧，错误就地处理。
- 用户可见的文字用规范书面语。
- 回执要短：首行一句结论；列改了哪些文件、怎么跑、哪些项过了（带证据）、哪些没过或没法在你这边验证。
