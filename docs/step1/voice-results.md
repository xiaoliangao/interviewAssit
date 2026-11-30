# 第 1 步 C · 百炼语音原型验收

本机通过版本范围内的 Go 测试与静态检查。macOS `say` 已在临时目录生成 20 段有效的 16 kHz 单声道 16 位 WAV，其中 15 段有有效的 1–3 秒停顿插入点。服务延迟、术语识别、听感和网页出声时间待联调。

| 验收项 | 本机证据与联调动作 |
| --- | --- |
| MYGO-18 | 按 11-30 更新范围测百炼分段拼。运行下面的两次首包测量，随后用网页 `voice:timing` 的 `playbackMs` 核对 20 段的中位数 ≤ 1.5 秒及 P90 ≤ 2.5 秒。 |
| MYGO-19 | 随本单范围更新撤项。 |
| INT-20 | 已提供可绑定的 `*voice.Service`。网页联调时用真实麦克风答题、试听追问，并在关闭麦克风权限后切文字继续。 |
| INT-21 | 已记录答完、转写定稿、脱敏耗时、模型首字、首个分句、合成首包、垫话与网页出声。本机状态测试验证答完前缓冲。运行首包测量，并用延迟模型在网页测确认 600 ms 时触发的垫话。 |
| INT-22 | 本机测试通过续说取消、重新预生成和按键复用。运行自动断句和主动答完测量，查看 `prematureRounds`。 |
| INT-23 | 本机验证用户开口发出当前句的停播事件并取消模型，也验证合成取消指令的编码。真实麦克风叠加外放测 300 ms 停播目标和供应商取消账单。 |
| INT-24 | 已接入 `Redactor`，原型为直通。音频上传给转写服务，文本 API 收到转写文字。第 2 步接入脱敏，再扫描请求记录中的金丝雀资料。 |
| INT-25 | 转写和合成各有适配接口，默认实现由百炼提供；`voice:usage` 回报转写时长、合成字符数和模型 token。预计费用、月度上限和另一家语音适配器由后续产品链路验收。 |
| INT-26 | 客户端遇到传输断开会重连一次；耗尽时发出 `fallback:true` 和当前转写。合成重连如有已播音频会停止旧句，用新 ID 重发。联调时分别断开转写及合成连接，核对恢复和两次连接失败后的文字续问。 |
| INT-27 | 随本单范围更新撤项。 |

## 运行

从仓库根目录运行，密钥文件默认在 MyGo 的用户数据目录下。例如 macOS 的 `~/Library/Application Support/CV/secrets.json`。文件权限为 `0600`。

```json
{"bailian":{"api_key":"","workspace_id":""},"chat":{"base_url":"","api_key":"","model":""}}
```

`chat.base_url` 填服务商的 OpenAI 兼容 API 根地址，客户端会补全 `/chat/completions`。配置的现场模型应选快档，`--deep-model` 可指定同一接口的慢档复盘模型。

```sh
go run ./cmd/voicebench generate
go run ./cmd/voicebench --secrets "$HOME/Library/Application Support/CV/secrets.json" --end silence > /tmp/voice-silence.json
go run ./cmd/voicebench --secrets "$HOME/Library/Application Support/CV/secrets.json" --end button > /tmp/voice-button.json
```

`generate` 使用本机已安装的 `Tingting`，可用 `--say-voice` 指定其他普通话声音。对于已有录音，使用同名 `.wav` 或原始小端 `.pcm`。有停顿的样本配同名 `.pause`，填插入静音前的样本数。可用 `--samples` 指定包含 `answers.md` 的其他目录。

同一接口的几款模型用 `--models '模型一,模型二,模型三'`。跨接口可用多次 `--candidate '标签=/配置路径/secrets.json'`，每份配置提供自己的接口、模型名和百炼凭据。可用 `--limit 1` 先跑一段。频繁中断时可用 `--asr-ms`、`--thinking-ms`、`--filler-ms` 重测，默认依次为 420、3000、600 ms。

每行时间相对于录音中最后一个达到振幅阈值的样本。预生成可能让模型首字和合成首包发生在答完之前。CLI 报送给页面的首包，网页的真实设备出声用 `MarkPlayback` 另量。自动断句模式的等待窗口在转写句末后开始，因此当前 3 秒配置用于验证思考停顿，预期超过 1.5 秒中位数目标。主动答完模式用于单独量预生成和按键带来的延迟收益。统计含每个时间点的有效样本数，术语按每段的标准词清单计数。

## MyGo 绑定

通过 `mygo.App.Path(mygo.PathUserData)` 取得目录并传给 `voice.New(voice.Config{DataDir: dir}, emit)`，再注册返回的 `*voice.Service`。退出时调用 `voice.Close(service)`。网页以开启 `echoCancellation` 的 `getUserMedia` 录音，并在网页播放。事件回调可把具体 payload 交给相应的 MyGo `NewEvent[T]`。

| 调用 | 约定 |
| --- | --- |
| `Start(opts)` | 返回 `sessionID`。可传 `model`、`deepModel`、`voice`、`question`、`terms`、`opening` 和三个毫秒阈值。等待当前会话的 `voice:ready` 后送音频。 |
| `PushAudio(sessionID, pcmBase64)` | 每 100 ms 一帧，3200 字节的 16 kHz 单声道有符号小端 PCM，标准 Base64。 |
| `AnswerDone(sessionID)` | 用户按空格时立即确认当前答复。 |
| `MarkPlayback(sessionID, utteranceID, unixMs)` | 首个样本进入实际播放时回传 Unix 毫秒，垫话和正式音频共享本句 ID。 |
| `MarkPlaybackDone(sessionID, utteranceID)` | 收到该句末帧且已播完后回传，避免下一次开口还被算作打断旧句。 |
| `Stop(sessionID)` | 结束会话，可重复调用。 |

| 事件 | 约定 |
| --- | --- |
| `voice:ready` | `sessionId`。转写重连也会发送，页面按会话幂等开启录音。 |
| `voice:transcript` | `sessionId`、`roundId`、`itemId`、`who`（`user` 或 `assistant`）、`text`、`final`。按 `itemId` 更新整段文字；定稿可在主动答完后补到原段。 |
| `voice:audio` | `sessionId`、`roundId`、`utteranceId`、从 0 起的 `seq`、`pcmBase64`、`sampleRate`、`filler`、`final`。末帧没有音频数据，普通音频为小端单声道 16 位 PCM。 |
| `voice:stop` | `sessionId`、`utteranceId`、`reason`。收到后立刻停播并清空该 ID 的待播数据。 |
| `voice:timing` | 按 `roundId` 覆盖最新快照。里程碑为 Unix 毫秒，`redactionUs` 为微秒，值为 0 表示时间点尚未取得。 |
| `voice:error` | `sessionId`、`message`、`fallback`、可选 `transcript`。切文字时保留页面中已收到的各段转写，并用 `transcript` 补当前未完成的答复。 |
| `voice:usage` | `service`、`roundId`、`attemptId`、`reported`、`cancelled` 及 token、字符数或秒数。遇到流中止且供应商缺用量时，估算值标为 `reported:false`。 |
