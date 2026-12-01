# V 实时语音快嘴和调度

`internal/voice` 使用百炼 Qwen-Omni-Realtime。Go 用一条 WebSocket 转发录音和播放音频，过渡语开始出声后，用 `session.update` 注入已返回的慢脑提纲，等过渡语生成完成才请求下一问。默认开场简短问候后问 `Brief.Opening.Ask`，提纲为空时请对方自我介绍。慢脑超时或失败时依序选问题池里尚未问的题，连续三次失败后继续按池提问，池题用完后礼貌收尾。时长到限或达到单场花费上限时也会收尾，本月额度用尽时直接结束。

## 接线与绑定

`voice.New(voice.Config{DataDir: dataDir}, publishVoice, voice.Deps{Examiner: appCore.Interview.Examiner(), DB: appCore.DB, Budget: appCore.Models, Secrets: appCore.Secrets})`。设置读取复用 `DB.GetSetting`，重连摘要复用 `appCore.Models.Session` 的面试脱敏作用域。也可以直接注入 `Deps.Settings`、`Deps.Redactor`。`voice.Close(service)` 在关闭数据库前等待收尾和用量写入。I 的 `Examiner()` 提供可选的 `VoiceLimit`，用于检查包含慢脑费用的联合上限。

| 绑定方法 | 参数 | 返回或行为 |
| --- | --- | --- |
| `Prepare` | `{applicationId?, maxMinutes?, maxCostMicroCny?, maxFollowUps?}` | `{interviewId, realtimeModel, realtimePriceKnown, voiceMicroCny, modelMicroCny, totalMicroCny, remainingMicroCny, canStart}` |
| `StartPrepared` | `(interviewId, microphone)`，状态为 `ready / unavailable / denied / unknown` | `{sessionId, interviewId, state: "voice" / "text"}`。开语音前重查本月余额 |
| `PushAudio` | `(sessionId, pcmBase64)` | 每帧 100 ms，16 kHz、S16LE、单声道（3,200 字节） |
| `AnswerDone` | `(sessionId)` | 按空格提交缓冲，收到服务端确认后触发过渡语；和 VAD 断句合并为同一轮 |
| `SpeechStarted` | `(sessionId)` | 可选的本地打断信号；服务端 VAD 的 `speech_started` 也会停播放并取消进行中的回复 |
| `MarkPlayback` | `(sessionId, utteranceId, unixMs)` | 报实际播放起点 |
| `MarkPlaybackDoneAt` / `MarkPlaybackDone` | `(sessionId, utteranceId, unixMs)` / `(sessionId, utteranceId)` | 报实际播放完成，收尾会等此确认或兜底时限 |
| `UseText` / `Stop` | `(sessionId)` | 切文字时发 fallback 事件，停止时结束并允许 I 排复盘 |

麦克风不可用或连接再次中断时，宿主调用既有 `Interviews.SwitchToText(interviewId)` 后在同一场继续。收到 fallback 前，V 会取消当前 Examine，提交已定稿的双方转写和语音累计成本。只把 `pendingAnswer.text` 中的未定稿预览交界面编辑。自动重连仅一次，仍用原来的 `sessionId`，不再发 `voice:ready`。若开启了脱敏依赖，重连指令带最多六句已脱敏转写的简短摘录。脱敏依赖不可用时仅续接已脱敏的开场材料、已问题纲和回答计数。

## 事件和生成绑定

所有事件保留 `sessionId`、`interviewId`。在 `cmd/app/lab.go`（或它迁出的事件发布处）新增 `mygo.NewEvent[voice.ExamineEvent]("voice:examine")`，并在 `publishVoice` 中转发。更新前端生成的绑定。

| 事件 | 附带字段和语义 |
| --- | --- |
| `voice:ready` | 初次 `session.updated` 确认后发出 |
| `voice:transcript` | `roundId, itemId, who, text, final, interrupted?`。维持 UI 的 `user / assistant`，持久化用 `you / interviewer`。预览和定稿以 `itemId` 更新 |
| `voice:audio` | `roundId, utteranceId, seq, pcmBase64, sampleRate, filler, final, turn, index`。以服务端 response ID 作为 `utteranceId`，24 kHz PCM，`filler` 恒为 false；空 PCM 的 `final=true` 表示生成完毕 |
| `voice:stop` | `utteranceId, reason`，对该 ID 清掉已排队音频 |
| `voice:timing` | `roundId, utteranceId?, saidDoneMs, transcriptFinalMs?, transitionFirstMs?, questionFirstMs?, transitionFirstPcmDelayMs?, questionFirstPcmDelayMs?, transitionPlaybackMs?, questionPlaybackMs?, reason` |
| `voice:examine` | `state: running / done / timeout / failed`。用于显示「面试官在整理下一问」 |
| `voice:error` | `code, message, fallback, transcript?, pendingAnswer, voiceCostMicroCny` |
| `voice:usage` | `roundId?, attemptId, service, provider, billing, cancelled, reported, inputTokens, outputTokens, inputAudioTokens, outputAudioTokens, costMicroCny, totalVoiceMicroCny`。按 `response.done` 写一行 `speech / voice.realtime / bailian`，取消回复照记 |
| `voice:ended` | `reason, voiceCostMicroCny`。完成 `Examiner.End` 后发布 |

### 字段迁移

- `Prepare` 的 `asrSeconds / ttsCharacters` 去掉。`voiceMicroCny` 是快嘴估算，`modelMicroCny` 是慢脑估算。`realtimePriceKnown=false` 显示「单价未知」，总额仅包含已知部分。
- `Timing` 的 `firstClauseMs / synthesisFirstMs / confirmedMs / fillerFirstMs` 改用 `transitionFirstMs / questionFirstMs` 和对应的首包差值。旧 `playbackMs / playbackFiller / speechPlaybackMs` 改用 `transitionPlaybackMs / questionPlaybackMs`。时间戳是 Unix 毫秒；延迟以 Go 收到 `speech_stopped` 或绑定收到空格为起点。若要把 VAD 静音和设备播放也算进去，请额外记录最后一个发声采样及实际播放起点。
- `UsageEvent` 的 `durationSeconds / characters` 改成输入、输出及其音频 token 数。缺少单价或没有足以区分模态的用量明细时，金额为 `null`，仍保存可用的 token 数。

## 设置与费用

| 设置键 | 默认值 |
| --- | --- |
| `voice.realtime_model` | `qwen3.8-omni-flash-realtime` |
| `voice.realtime_voice` | `Tina` |
| `voice.vad_silence_ms` | 3000，百炼允许 200–6000 |
| `voice.examine_timeout_ms` | 8000 |
| `models.prices` | 与已有对象合并下面的模型价格。保留两个新增音频字段 |

```json
{
  "qwen3.8-omni-flash-realtime": {
    "Currency": "CNY",
    "InputMicroPerMillion": 1500000,
    "OutputMicroPerMillion": 4500000,
    "InputAudioMicroPerMillion": 6000000,
    "OutputAudioMicroPerMillion": 12000000
  }
}
```

估价单位是微元。快嘴按时长、每分钟一轮、每轮两次回复、可见上下文和约 25 音频 token/秒估算。实际金额按百炼回报的文本与音频 token 计算。生产连接从 Go 的 `secrets.json` 读取 `bailian.api_key`、`bailian.workspace_id`。Go 只用授权头发送 key，业务日志也只记简短错误。设置表的报价缺失时保留「单价未知」状态，接线时把上面的价格与现有值合并。 [百炼客户端事件](https://www.alibabacloud.com/help/en/model-studio/client-events) · [百炼服务端事件](https://www.alibabacloud.com/help/en/model-studio/server-events)

## 自检和真服务验收

- 自检进程启动 `fake := fakert.New(logPath)`，进程退出时 `defer fake.Close()`。把 `fake.URL` 传给 `voice.Config.Endpoint`。必须使用本机地址，测试连接不读取百炼密钥。发送约 1 秒 PCM（十帧），假服务生成带 Redis、QPS 的中文转写和静音音频；可以在更少帧之后调用 `AnswerDone` 走手动提交。记录中的 JSONL 每个 `session.update` 都保留脱敏后的 `instructions` 供金丝雀扫描。用 `fake.DropConnections()` 模拟两次断线。
- 本机验收 `go test ./internal/voice/... && go vet ./internal/voice/... ./cmd/voicebench/... && go build -o /tmp/assist-voicebench ./cmd/voicebench/`。
- 假服务测量 `go run ./cmd/voicebench -fake -pcm sample.pcm`。真服务测量 `go run ./cmd/voicebench -secrets /path/to/secrets.json -pcm sample.pcm`。输入是 16 kHz 单声道 S16LE PCM。需要模拟按空格时加 `-answer-done`。每次打印一轮过渡语和下一问的首包毫秒数，可用 `MeasureLatency` 汇总中位数和 P90。
- 主持人用真 key 测 20 段回答，记录出声延迟、中途停顿和手动完成、打断至静音（300 ms）、扬声器回声、占位符是否被念出、问句听感。继续验证百炼在 VAD 与手动 commit 并发时的事件顺序和用量。安装包大小由 App 集成构建对比。此次未加模块依赖。
