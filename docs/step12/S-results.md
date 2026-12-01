# 第 12 步 S · 扫描与解压

- `Skip` 按路径段和文件名跳过 `.env*`、证书和私钥、依赖目录、构建产物、锁文件和版本库内部文件。超过 1 MiB、有 NUL 或含非法 UTF-8 的文件也跳过。采样在文件中途切断 UTF-8 字符时保留文本判定。
- `Redact` 首次调用时编译内嵌规则，之后并发复用。按关键词预筛，再检查正则、路径、捕获组、熵和全局及规则级放行条件。用 `[密钥:规则名]` 替换每处命中，同一段重叠命中只替换一次。查出的值在文件其他位置的原样副本也会替换。`Hit` 记录规则编号和命中在原文中的行号。
- `Unzip` 仅解压到新目录。绝对路径、`..` 路径段、符号链接和其他特殊文件会导致整包失败。以实际写入量计字节，默认 200 MiB，最多 20,000 个普通文件。文件权限为 `0444`，目录为 `0755`。失败清理目标目录，成功时返回文件数、写入字节数，以及存在时的唯一顶层目录。

## 应用体积

在 macOS arm64 上使用 Go 1.27.4 从同一份源码快照运行 `go build -ldflags='-s -w' ./cmd/app`。通过临时 `-modfile` 和 `-overlay` 让应用实际链接待比较的代码。下表是生成的应用可执行文件大小。

| 方案 | 字节数 | 比基线增加 |
| --- | ---: | ---: |
| 应用基线 | 67,976,146 | 0 |
| 直接引用 gitleaks `detect` | 73,287,890 | 5,311,744 |
| 内嵌规则并链接 `codescan` 三个函数 | 68,377,330 | 401,184 |

直接引用增加超过工单的 2 MB 上限，因此内嵌 gitleaks v8.30.1 的默认规则文件。内嵌方案新增的唯一 Go 模块是用于读取 TOML 的 `github.com/pelletier/go-toml/v2` v2.4.3（MIT），扫描使用 Go 标准库 `regexp`，没有新增 cgo 包或 Wasm 运行时。

- 规则文件原样存于 `internal/codescan/gitleaks.toml`，SHA-256 为 `e163e53b9e7e8a8511e77271e2b323ed057759542a6d988258afe3a1fa329caf`。上游 MIT 许可证存于 `internal/codescan/gitleaks.LICENSE`。[gitleaks v8.30.1 默认规则](https://github.com/gitleaks/gitleaks/blob/v8.30.1/config/gitleaks.toml) · [gitleaks 许可证](https://github.com/gitleaks/gitleaks/blob/v8.30.1/LICENSE) · [go-toml 许可证](https://github.com/pelletier/go-toml/blob/v2.4.3/LICENSE)
- 上游 221 条内容规则均编译通过。`pkcs12-file` 只按路径识别 `.p12`、`.pfx`，由 `Skip` 整文件处理。短私钥块也使用 `private-key` 占位符。

## 验收

- `go test ./internal/codescan/... && go vet ./internal/codescan/...` 通过。
- `GODEBUG=zipinsecurepath=0 go test -race -count=1 -cover ./internal/codescan/...` 通过，语句覆盖率为 91.0%。
- 表驱动用例覆盖常见跳过项、UTF-8 切尾、GitHub 和 AWS 令牌、JWT、私钥块、密码和 API key、同行多处密钥、放行条件及普通代码。解压用例覆盖合法 ZIP、权限和计数、路径穿越、绝对路径、特殊文件、重复路径、高压缩比条目和总量及文件数上限。
