# 第 11 步 V · 实时语音模拟面试

`internal/voice` 通过 `followup.Interviewer` 准备、开场、逐句追问和结束。宿主接线后，可在同一场面试里由语音切换到文字。V 将音频交给转写适配器，将回答原文交给 I 脱敏，将 I 返回的句子交给合成适配器。页面本地显示转写，诊断日志只记录错误类别和面试编号。

## 宿主接线

`voice.New(voice.Config{DataDir: dataDir}, publishVoice, voice.Deps{Interviewer: interviewService, DB: db, Budget: budget, Secrets: secretFile, Now: now, Log: logger})`。预算适配器实现 `RemainingMicroCNY(ctx)`，用 llmcall 配置的月上限减去同月的 `DB.MonthlyUsage`，以微元返回。退出时先 `voice.Close`，等本场用量和收尾落盘，再关 DB。默认读用户数据目录内权限为 0600 的 `secrets.json`，使用 `bailian.api_key`、`bailian.workspace_id`。替换服务时注入 `Deps.ASR` 或 `Deps.TTS`，对应设置 `Config.ASRPrice` 或 `Config.TTSPrice`。

| MyGo 绑定 | 第 11 步约定 |
| --- | --- |
| `Prepare(options)` | 调 I 的准备和估价。可传 `applicationId`、`maxMinutes`、`maxCostMicroCny`、`maxFollowUps` 以及原型的 `voice`、`asrSilenceMs`、`thinkingPauseMs`、`fillerAfterMs`。返回 `interviewId`、`asrSeconds`、`ttsCharacters`、`voiceMicroCny`、`modelMicroCny`、`totalMicroCny`、`remainingMicroCny`、`canStart`。 |
| `StartPrepared(interviewId, microphone)` | 用户确认报价后调用，开场时再查余额。麦克风授权且可录音传 `ready`，缺设备传 `unavailable`，拒绝授权传 `denied`，尚未探测传 `unknown`。返回 `state: "voice"` 和 `sessionId`，或 `state: "text"` 和同一个 `interviewId`。后者直接走下述 I 文字接线。旧的 `Start(options)` 可传 `interviewId` 和 `microphone` 走同一门槛，只返回语音会话 ID。 |
| `PushAudio(sessionId, pcmBase64)` | 等 `voice:ready` 再送帧。每帧 100 ms、3200 字节，16 kHz 单声道有符号小端 PCM，标准 Base64。页面采集启用 `echoCancellation`。 |
| `AnswerDone(sessionId)` | 空格确认当前回答。还有临时稿时，最多等待 650 ms 收最后一次定稿，同时启动垫话计时。超时后用当时已有文字进正式轮，迟到定稿继续更新对应的页面段落。 |
| `SpeechStarted(sessionId)` | 页面即时语音检测可在用户重新开口时调用，减少等待云端 ASR 起句信号的时间。收到任一开口信号即停播及取消本轮，页面应避免重复提交同一次本地起音。 |
| `MarkPlayback(sessionId, utteranceId, unixMs)` | 按句报告首个样本的出声时间。已排程的片段若在首样本时间前取消，V 跳过其 `Played`。 |
| `MarkPlaybackDoneAt(sessionId, utteranceId, unixMs)` | 收到本句末帧且已播完后报告结束时间。旧的 `MarkPlaybackDone(sessionId, utteranceId)` 以收到回执的时间代替。 |
| `UseText(sessionId)` | 用户主动切文字，等待取消用量与已播句子记账后发 `voice:error`，`code: "manual"` 和 `fallback: true`。 |
| `Stop(sessionId)` | 结束本场，允许重复调用。页面等待 `voice:ended` 再进入复盘。 |

文字接线使用 `interviewService.SwitchToText(ctx, interviewID)`，然后调同一场的 I `Turn`。页面保留已收到的转写块，把 `pendingAnswer.text` 填进编辑框供用户确认后继续。每次文字 `Turn` 的 `Answer.VoiceCostMicroCNY` 可沿用移交事件给出的累计费用。开场前无麦克风时从零开始。

| 事件 | 第 11 步约定 |
| --- | --- |
| `voice:ready` | 含 `sessionId`、`interviewId`。转写和垫话准备好才首次发送，随后 V 调空回答开场。重连恢复时复用会话 ID 重发，页面按会话幂等开启采集。 |
| `voice:transcript` | 按 `itemId` 更新。`who: "user"` 时段落可由临时稿更新为定稿，`who: "assistant"` 时每个 I 句子单独发出。最终本机转写由 I 按 `Played` 收录助理句子。 |
| `voice:audio` | `roundId` 内可有多句。每个 `utteranceId` 独立，从 `seq: 0` 起，`final: true` 代表该句末帧。普通句携带 I 的 `turn`、`index`，垫话用独立 ID 及 `filler: true`。页面按事件顺序排到同一播放队列。 |
| `voice:stop` | 立即停对应 `utteranceId` 并清空其待播数据。重连重发合成时，旧 ID 停播后给重播句一个新 ID。 |
| `voice:timing` | 按 `roundId` 收最新快照，值为 Unix 毫秒，0 代表尚未取得。里程碑有 `saidDoneMs`、`confirmedMs`、`transcriptFinalMs`、`firstClauseMs`、`synthesisFirstMs`、`fillerFirstMs`、`playbackMs`、`speechPlaybackMs`。`playbackFiller` 标明首音是否垫话。`reason` 按 `opening`、`button`、`silence` 区分。 |
| `voice:error` | `fallback: true` 时含 `code`、原面试 `interviewId`、`pendingAnswer`、`voiceCostMicroCny`；便利字段 `transcript` 等于待提交的回答文字。页面走同 ID 文字接线。`code: "end"` 表示结束写入失败，宿主可同 ID 重试 I 的 `End`。 |
| `voice:usage` | 包含 `provider`、`service`（模型名）、`attemptId`、`durationSeconds` 或 `characters`、`costMicroCny`、`totalVoiceMicroCny`、`reported`、`cancelled`。文本用量由 I 经 llmcall 入账。 |
| `voice:ended` | 新事件。含结束原因和 `voiceCostMicroCny`，表示 I 已存转写并排复盘。 |

第一次 ASR 停顿提交 `Partial: true` 给 I。用户续说立即作废并取消，正式确认时用整段回答重新调用 `Turn`。ASR 和 TTS 对传输中断各重连一次。断线前已经收到的文本仍在页面，V 会把当前尚未提交的整段草稿交给文字模式。进下一轮或收尾前，V 提交实际开始播放的句子及区间。

## 报价和入账

预计总额 = I 的文本预计额 + 预计录音秒数 × 330 微元 + 预计计费字符数 × 100 微元。预计录音秒数按会话全长，默认 45 分钟。每分钟默认估 200 个计费字符，另预留 6 个垫话字符。30 分钟的语音预计为 ¥1.1946。使用华北 2（北京）按量价，开场报价按标价，实际免费额度和供应商账单可另核对。每个汉字按两个计费字符，其余字符按一个。[百炼模型定价](https://help.aliyun.com/zh/model-studio/model-pricing)

语音写进已有 `usage`，`kind=speech`，任务分别为 `voice.asr`、`voice.tts`、`voice.filler`。ASR 对同一连接的累计秒数取增量，断开时对供应商未覆盖的已发送音频估算尾差。`units` 为整数秒的累计进位增量，费用按实际秒数算到微元。TTS 优先采用供应商确认的计费字符，取消或断线缺回执时估已经提交的字符。各次调用使用同一套月度流水，包含重试和取消产生的用量。每次正式轮或预跑把当时的累计值随 `Answer.VoiceCostMicroCNY` 给 I，会话最终累计值由 `voice:ended` 或移交事件回报。[Fun-ASR 事件](https://help.aliyun.com/zh/model-studio/fun-asr-server-events)、[CosyVoice 客户端事件](https://help.aliyun.com/zh/model-studio/cosyvoice-client-events)

## 验收与真服务测量

- 自动验收用延迟可控的假 ASR、假 TTS、假 I 跑 20 轮。模拟出声中位数 0.770 秒，P90 0.770 秒。正式追问中位数 0.770 秒，P90 2.370 秒。另验证门槛两侧、600 ms 垫话、2.999 秒续说及预跑作废、播放回执、断线重连、换适配器、SQLite 月度流水、无麦克风和日志金丝雀。
- 百炼 ASR/TTS 首包和术语可独立用下列命令测。voicebench 使用固定追问和同一套 V，报告首个 PCM 包、正式 PCM 包、抢话次数和术语命中率。建议先加 `--limit 1` 检查配置，完整测量保留 20 段。结果中的 `firstPcmPass` 按首包计算。

```sh
samples="$(mktemp -d)"
cp docs/step1/voice-samples/answers.md "$samples/"
go run ./cmd/voicebench generate --samples "$samples"
go run ./cmd/voicebench --samples "$samples" --end button > /tmp/voice-button.json
go run ./cmd/voicebench --samples "$samples" --end silence > /tmp/voice-silence.json
```

- 桌面接线后运行 `bun run dev`。选真实 I 与百炼，逐段答 20 条录音稿，分别以空格确认及自动断句收集 `voice:timing` 的最后快照。每组统计 `playbackMs - saidDoneMs` 的中位数和最近秩 P90，并单独统计 `speechPlaybackMs - saidDoneMs`；排除开场，报告缺失出声回执的轮次。门槛中位数 ≤ 1500 ms、P90 ≤ 2500 ms。自动断句的三秒思考保护也计入从最后发音开始的总时延，按键组可测确认后的目标。同步记录从 `confirmedMs` 起的延迟，区分等待断句和服务链路耗时。
- 用外放和耳机各做一轮打断。面试官播第一句时开口，用同一录音或回环测从麦克风起音到扬声器停止 ≤ 300 ms。核对 `voice:stop`、取消入账、只保留曾播出的面试官句子。外放不讲话时听回声、看 ASR 有无把面试官识成自己开口。再用中英混读样例检查 Redis、Kafka、QPS，比较外放和耳机回声。
- 拒绝麦克风验证同 ID 文字开场。运行中分别断开 ASR 和 TTS，恢复一次或二次失败后切文字，核对页面旧转写、待答稿与文字续问。用验收金丝雀检查 I 的模型请求记录。真实出声、回声、百炼账单和桌面请求记录待主持人联调。
