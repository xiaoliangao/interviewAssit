# 第 15 步 Windows 后端

Windows x64 后端已在 macOS 交叉构建。下面的 WIN-01～10 用于 Windows 真机统一验收。

## 实现与构建

- 简历调用点使用 `resume.PlatformFontPaths()` 和 `resume.ResourceTypst(resources)`。`resume.BundledTypst(root)` 用于仓库内的 Typst。Windows 从 `%WINDIR%\Fonts` 取宋体、黑体、微软雅黑、Times New Roman 和 Consolas。每套版式只将所需文件交给 Typst，关闭系统和内置字体扫描，缺失路径见 `Template.MissingFonts`。回读仅补充 Windows 字体的 PostScript 名白名单。
- `main.go` 在创建网页前调用 `checkWebView2()`。缺少运行时或版本太低时，应用先显示系统对话框，点「是」打开微软官方下载页。SDK 1.0.1185 所需的运行时构建号是其版本第三段的 1185。[微软 WebView2 版本配对](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/versioning)
- MyGo 的 `PathUserData` 使用 `os.UserConfigDir()` 加上应用名。Windows 数据默认位于 `%APPDATA%\CV`，套接字位于 `%APPDATA%\CV\.ipc\app.sock`，其上级目录只允许当前用户访问。CLI 从同目录或当前用户的默认安装位置查找 `CV.exe`，无需改动现有命令或 JSON。路径上限为 107 个 UTF-8 字节，超限时给 App 和 CLI 设置同一个较短的 `CV_DATA_DIR`。[微软 AF_UNIX 说明](https://devblogs.microsoft.com/commandline/af_unix-comes-to-windows/)
- Windows 的 `secrets.json` 只显式授权当前用户且关闭继承。旧文件读前修正，更新通过保护好的临时文件替换。日备份只复制数据库、快照、转写和附件，迁移备份只复制数据库。
- 截图经系统自带的 Windows PowerShell 5.1 调用 `Windows.Media.Ocr`，直接从标准输入读图。微软将该 API 列为仅在具有包身份的桌面应用中正式支持，NSIS 和便携构建的 PowerShell 路径需在 Windows 真机确认。系统 OCR 不可用时可粘贴文字。[微软 OCR API 支持范围](https://learn.microsoft.com/en-us/windows/uwp/porting/desktop-to-uwp-supported-api)
- `--memory-check` 使用 `GetProcessMemoryInfo` 记录主窗口和托盘状态下 App 与 WebView2 进程的工作集之和。各进程的共享驻留页可能重复计入。
- Go 依赖继续使用 `golang.org/x/sys v0.50.0`，由间接改为直接依赖，`go.sum` 无新增。CLI 只依赖本机通道和轻量工具协议，工具名及 JSON 格式沿用原协议。包内含 Typst 0.15.1 Windows x64 及许可证和公告。[Typst 官方发布及 SHA-256](https://github.com/typst/typst/releases/expanded_assets/v0.15.1)

在仓库根目录运行 `bash scripts/build-windows.sh`。需要 Go、Bun、MyGo v0.10.0、`curl` 和 `unzip`。macOS 可安装 `makensis` 生成安装包。Windows 上从 Git Bash 运行，MyGo 可自行准备 NSIS。仅构建便携 ZIP 时加 `--portable-only`。脚本在临时副本生成前端绑定，产物放在 `build/windows-amd64/`。[MyGo Windows 打包说明](https://github.com/egoist/mygo/blob/v0.10.0/docs/distribution.md#windows)

macOS arm64 用 MyGo v0.10.0 和 NSIS 3.13 交叉构建。便携 ZIP 已检查完整性，安装程序与主程序均未签名。

| 产物 | 大小 | 轻量目标 |
| --- | ---: | --- |
| `cv-setup-0.1.0-amd64.exe` | 33,875,100 字节（33.88 MB） | 50 MB 以内，通过 |
| `cv-windows-amd64-portable.zip` | 47,917,763 字节（47.92 MB） | 便携包实测 |
| 应用及资源的解包总量 | 136,362,599 字节（136.36 MB） | 150 MB 以内，通过 |

命令行程序为 3,555,840 字节，首次构建为 41,181,184 字节。Windows 内存、安装结果和运行体验待真机记录。

## Windows 验收

PowerShell 中从实际安装或完整解压的目录运行产物。源码命令从同版本源码的仓库根目录运行。

1. **WIN-01 安装和首次运行。** 运行 `cv-setup-0.1.0-amd64.exe`，完成安装，从开始菜单打开 CV。确认文件来源可信后，如遇 SmartScreen，点「更多信息 → 仍要运行」。便携 ZIP 内的 `README-Windows.txt` 也有说明。另把 ZIP 解压到新目录，打开 `CV.exe`，确认主窗口正常显示。
2. **WIN-02 WebView2。** 用未装运行时的 Windows 10 测试机打开 `CV.exe`。应显示系统对话框，点「是」应打开微软下载页。安装 Evergreen 并重新启动后应能打开主窗口。低版本可在旧运行时测试机重试，或在 PowerShell 设置 `$env:WEBVIEW2_BROWSER_EXECUTABLE_FOLDER` 指向已有的旧 Fixed Version 目录，再运行 `CV.exe`。第三段小于 1185 应提示更新。测试后清除该环境变量。[微软 Evergreen 下载页](https://developer.microsoft.com/microsoft-edge/webview2/#download)
3. **WIN-03 三个持久会话。** 在内置浏览器分别登录 BOSS 和一家官网，从托盘退出并重开应用，确认登录未丢失。再在源码根目录运行同源夹具。每次应输出三条 `MYGO-01/02`，每个会话只读到自己的 `boss`、`jobs` 或 `normal` 标记。

   ```powershell
   $probe = Join-Path $env:TEMP "cv-session-probe.exe"
   $run = "win15-$PID"
   go build -o $probe ./cmd/probe
   & $probe -mode seed -run $run
   & $probe -mode restart -run $run
   ```

4. **WIN-04 简历排版。** 在源码根目录运行 `bun install --frozen-lockfile`。将下面的 `$cv` 改为实际安装或解压路径。四套模板的普通样例应分别在原样及两档收紧通过回读，程序也会核对字体嵌入及缺字体提示。长样例若无法压成目标页数，应由页数闸门拦下。若缺中文字体，在 Windows 的「语言和区域」或「可选功能」中安装简体中文补充字体后重试。

   ```powershell
   $cv = (Resolve-Path .\build\windows-amd64).Path
   $pdf = Join-Path $env:TEMP "cv-win15-pdf-$PID"
   go run ./internal/resume/cmd/resumecheck -bun (Get-Command bun).Source -typst (Join-Path $cv "bin\typst.exe") -output $pdf
   ```

5. **WIN-05 截图识别。** 装好简体中文 OCR 组件后，在记事本输入「求职进度截图测试」和「软件开发工程师」。用截图工具将图片复制到剪贴板，打开小墨并粘贴到输入框，确认两行中文均可识别。在未启用中文识别组件的测试机重试，应提示「系统没有中文识别组件，请改用粘贴文字」。粘贴相同的纯文字应仍可输入。
6. **WIN-06 密钥权限和备份。** 启动过 CV 并等日备份生成后运行下面的命令。ACL 应关闭继承，只有当前用户一条显式允许规则。最近的 `cv-daily-*` 应有 `app.db`，搜索 `secrets.json` 应无输出。源码的 DACL 测试会故意放宽测试文件的权限，验证读取时能恢复。

   ```powershell
   $data = Join-Path $env:APPDATA "CV"
   $acl = Get-Acl (Join-Path $data "secrets.json")
   $acl.AreAccessRulesProtected
   $acl.Access | Format-Table IdentityReference, FileSystemRights, AccessControlType, IsInherited
   whoami
   Get-ChildItem (Join-Path $data "backups") -Recurse -Filter secrets.json
   go test ./internal/secrets -run TestWindowsPrivateDACL
   go test ./internal/tasks -run TestDailyBackupStartsWithQueue
   ```

7. **WIN-07 数据目录和本机通道。** 从托盘退出 CV，在应用目录运行 `.\cv-cli.exe status`，应拉起 CV 并返回 `{"running":true}`。再运行 `.\cv-cli.exe jobs list --json` 验证岗位列表，检查 `Get-ChildItem -Force (Join-Path $env:APPDATA "CV")` 显示数据库和 `.ipc`。正常退出后 `.ipc\app.sock` 应消失。要复验残留清理，在无其他 CV 实例的测试机用一次性的短 `CV_DATA_DIR` 启动后，在任务管理器结束该测试进程，再运行 `.\cv-cli.exe status`，应能重启并重新连接。源码自动检查用 `go test ./internal/ipc ./cmd/cli`。
8. **WIN-08 托盘、通知和面试护盾。** 关主窗口。从托盘查看队列、暂停全部后台任务，再恢复。触发一条测试提醒，确认收到 Windows 系统通知。在日程为当前时间段启用面试护盾，再触发另一条测试提醒，确认护盾生效且系统通知静音。退出护盾后复验通知。
9. **WIN-09 录音。** 配好测试用百炼连接，在 Windows「隐私和安全性 → 麦克风」中允许桌面应用访问。在「面试 → 模拟」开始语音练习，确认可听合成提问、可录音且回答能进入转写。结束后在测试机关闭桌面应用的麦克风访问，再开始练习，确认界面提示权限问题。
10. **WIN-10 内存和大小。** 从应用目录运行下面的命令，窗口会自动打开、关闭、退出。查看日志的 `main` 和 `tray`，目标分别为 400 MB 和 150 MB 以内，可同时用任务管理器对照。安装包文件应不超过 50 MB，安装目录中的文件总和应不超过 150 MB。

    ```powershell
    $run = Join-Path $env:TEMP "cv-mem-$PID"
    Start-Process -FilePath .\CV.exe -ArgumentList @("--memory-check", ('"{0}"' -f $run)) -Wait
    Get-Content (Join-Path $run "memory-windows.txt")
    (Get-ChildItem -Recurse -File -Force | Measure-Object Length -Sum).Sum
    ```

macOS 已跑通基础 Go 验收、Windows 交叉 `go vet`、四套 macOS 模板金样例及 Windows Typst ZIP 和 EXE 校验。Windows 原生执行的各项结果待统一验收。
