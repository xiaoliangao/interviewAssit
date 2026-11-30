# 百炼实时语音 WebSocket 协议摘要（2026-11-30 读官方文档整理）

来源（help.aliyun.com，2026-11-30 读取）：

- fun-asr-realtime：`/zh/model-studio/fun-asr-realtime`、`/zh/model-studio/fun-asr-realtime-websocket-api`、`/zh/model-studio/fun-asr-client-events`、`/zh/model-studio/fun-asr-server-events`
- CosyVoice：`/zh/model-studio/cosyvoice-websocket-api`（只读到约八成）、`/zh/model-studio/cosyvoice-client-events`、`/zh/model-studio/cosyvoice-server-events`、`/zh/model-studio/cosyvoice-voice-list`

文档没写清的地方标了「未写明」，实现时按实测为准。

## 共用

- 地址（北京）：`wss://{WorkspaceId}.cn-beijing.maas.aliyuncs.com/api-ws/v1/inference`，`{WorkspaceId}` 换成业务空间 ID。旧的 `dashscope.aliyuncs.com` 域名文档说要迁走。
- 请求头：`Authorization: Bearer <API key>`（必填；示例代码用小写 `bearer`）；`user-agent`、`X-DashScope-WorkSpace`、`X-DashScope-DataInspection` 可选，后者文档说没必要别设。
- 握手时鉴权，key 不对直接 401 / 403。
- 所有指令和事件都是文本帧，结构为 `{"header": {...}, "payload": {...}}`；音频是二进制帧。
- 同一个任务里 `run-task`、后续指令用同一个 `task_id`（UUID）；`header.streaming` 固定 `"duplex"`。

## fun-asr-realtime（流式转写）

流程：连接 → `run-task` → 等 `task-started` → 发音频二进制帧 → `finish-task` → 一直读 `result-generated` 到 `task-finished` → 关闭。`task-failed` 后连接不能再用。

`run-task`：

```json
{"header":{"action":"run-task","task_id":"<uuid>","streaming":"duplex"},
 "payload":{"task_group":"audio","task":"asr","function":"recognition","model":"fun-asr-realtime",
   "parameters":{"format":"pcm","sample_rate":16000},"input":{}}}
```

| 参数 | 必填 | 说明 |
| --- | --- | --- |
| `format` | 是 | `pcm`、`wav`、`mp3`、`opus`、`speex`、`aac`、`amr`（opus、speex 要 Ogg 封装） |
| `sample_rate` | 是 | 整数 Hz，示例 16000 |
| `vocabulary_id` | 否 | 热词表 ID（另有接口创建） |
| `language_hints` | 否 | 数组，只看第一个；不填自动识别；`zh`、`en` 等 |
| `max_sentence_silence` | 否 | 断句静音阈值 ms，200–6000，默认 1300 |
| `multi_threshold_mode_enabled` | 否 | 默认 false，防止超长句被切断 |
| `heartbeat` | 否 | 默认 false；true 时发静音也保持连接 |
| `speech_noise_threshold` | 否 | -1.0 到 1.0，调断句灵敏度 |
| `special_word_filter` | 否 | JSON **字符串**，屏蔽或删除指定词 |

`payload.input.context`（只有 fun-asr-realtime 支持）：最多 5 轮 `{"role":"user","content":[{"type":"input_text","text":"…"}]}` / `{"role":"assistant","content":[{"type":"text","text":"…"}]}`，每轮合计 400 字以内。可以把面试问题和术语放进去，帮助识别 Redis、Kafka 这类词。

音频：单声道；只在 `task-started` 之后发；示例每 100 ms 发 3200 字节（16 kHz、16 位、单声道正好 100 ms）。

`finish-task`：

```json
{"header":{"action":"finish-task","task_id":"<同一个>","streaming":"duplex"},"payload":{"input":{}}}
```

服务端事件：

- `task-started`：`header.event = "task-started"`
- `result-generated`：`payload.output.sentence` 有 `begin_time`、`end_time`（ms）、`text`、`sentence_id`（从 1 递增）、`sentence_end`、`words[]`（每个有 `begin_time`、`end_time`、`text`、`punctuation`）。`sentence_end == true` 是定稿的一句；`false` 是中间结果（文档只示例了句子开始时 `text` 为空、`sentence_begin: true` 的情况）。`heartbeat: true`、`sentence_id: 0` 的是心跳，忽略。定稿句带 `payload.usage.duration`（秒，计费时长）。时间戳零点未写明，估计是流开始。
- `task-finished`：`payload: {"output":{},"usage":null}`
- `task-failed`：`header.error_code`、`header.error_message`，例如 `CLIENT_ERROR` / `request timeout after 23 seconds.`

限制和价格：RPM 1200；0.00033 元 / 秒。并发、最长连接时间、空闲超时、完整错误码表未写明。

## cosyvoice-v3-flash（流式合成）

流程：连接 → `run-task` → 等 `task-started` → 若干 `continue-task`（文本分段）→ `finish-task`（不能省）→ 读到 `task-finished` 为止。同一连接可以再开新任务（新 `task_id`）。

`run-task`：

```json
{"header":{"action":"run-task","task_id":"<uuid>","streaming":"duplex"},
 "payload":{"task_group":"audio","task":"tts","function":"SpeechSynthesizer","model":"cosyvoice-v3-flash",
   "parameters":{"text_type":"PlainText","voice":"longanyang","format":"pcm","sample_rate":24000},"input":{}}}
```

| 参数 | 默认 | 说明 |
| --- | --- | --- |
| `text_type` | 必填 | 固定 `PlainText` |
| `voice` | 必填 | 见下面的声音 |
| `format` | `mp3` | `pcm`、`wav`、`mp3`、`opus` |
| `sample_rate` | 22050 | 8000、16000、22050、24000、44100、48000 |
| `volume` | 50 | 0–100 |
| `rate` | 1.0 | 0.5–2.0 |
| `pitch` | 1.0 | 0.5–2.0 |
| `enable_ssml` | false | true 时只能发一次 `continue-task` |
| `word_timestamp_enabled` | false | 流式下可用 |
| `seed` | 0 | 0–65535 |
| `language_hints` | — | 只看第一个，如 `zh` |
| `instruction` | — | 方言、情绪、角色 |
| `enable_markdown_filter` | false | 先把 Markdown 转成可读文字 |

`continue-task`：

```json
{"header":{"action":"continue-task","task_id":"<同一个>","streaming":"duplex"},"payload":{"input":{"text":"<一段文字>"}}}
```

每条最多 2 万字，累计 20 万字；服务端自己断句，整句马上合成，半句攒着等 `finish-task`。**两次发送间隔不能超过 23 秒**，否则超时。

`finish-task`：正常结束 `{"payload":{"input":{}}}`；**取消**（打断用）`{"payload":{"input":{"directive":"cancel"}}}`，服务端立刻回 `task-finished`，不再发音频，同一连接可以开新任务。

服务端事件：

- `task-started`：之后才能发 `continue-task`
- `result-generated`，`payload.output.type` 三种：`sentence-begin`（带 `original_text`、`normalized_text`）；`sentence-synthesis`（**每个后面紧跟一个二进制音频帧**）；`sentence-end`（带 `usage.characters`，是累计值，不要相加）
- `task-finished`：音频结束的信号，`usage.characters` 为本任务字数
- `task-failed`：`header.error_code`、`error_message`，如 `InvalidParameter`

声音（普通话为主，均支持英文）：`longanyang`（文档示例默认）、`longanhuan_v3`、`longfei_v3`、`longxiaochun_v3`、`longxiaoxia_v3`、`longanwen_v3`、`longanli_v3`、`longanlang_v3`、`longhua_v3`、`longcheng_v3`、`longze_v3`、`longzhe_v3`、`longyan_v3`、`longxing_v3`、`longtian_v3`、`longwan_v3`、`longhao_v3`、`longanzhi_v3`、`longanya_v3`、`longshuo_v3`、`longshu_v3`、`longyuan_v3`、`longyue_v3`、`longxiu_v3`、`longnan_v3` 等；另有粤语、东北话、陕西话、闽南话和外语声音，见声音列表页。

价格、并发、最长连接时间、RPM、完整错误码表：读到的几页里未写明。设计文档估的是一场 30 分钟约 1 元（含转写）。
