# 录音、转写与模拟面试对话

管 `audio/`、`cv-transcribe`、`Talk.swift` / `Dictation.swift` / `MockVoice.swift` 那一组。
2026-10-13 从 CLAUDE.md 原样搬来：日期、用户原话、踩过的坑一字未删。CLAUDE.md 里只留不变量和指向这里的一行。

## 外壳里的四个文件

- 模拟面试的对话（2026-10-04）拆成四个文件：`Talk.swift`（纯逻辑：状态机、端点判定、字幕拼接、挑声音，
  一行音频都没有，`--voice-check` 跑它）、`Dictation.swift`（麦克风 + 本机听写 + 面试官声音的播放节点，
  同一台引擎）、`InterviewerVoice.swift`（AVSpeechSynthesizer 合成进内存）、`MockVoice.swift`（把三者和
  sidecar 接起来的 ObservableObject，面板只读它）

## 边界（摘自 CLAUDE.md「边界」）

- **这个工具不录音**（§8.5，2026-09-18 从「应用内一键录制」改回来的）。只接受导入你自己录好的文件：
  **存原件**（2026-10-04 改；以前转成 16kHz WAV 再存，每小时 115MB，m4a 原件二三十 MB），
  非 WAV 用 ffprobe 或系统自带的 afinfo 读出时长和采样率，读不出来就照样存档并标明「格式读不了」——
  存档和转写是两件事，后者缺条件不该连累前者。转写时才临时转一份 16kHz 单声道 WAV
  （ffmpeg，没有就用系统自带的 afconvert），用完就删（`audio/convert.ts`、`withEngineWav`）。音频按 `nda` 处理；
  确认的点在「导入」之前，每次一遍，而且**记下的是你的声明，不是对方的同意**
- **唯一的例外是模拟面试（§8.5.1，2026-09-29）：那一场没有第二个人，所以可以开麦。**
  边界不在「能不能开麦」，在**音频去哪了** —— 麦克风缓冲只喂给系统听写，
  **一个字节都不写盘**，进库的只有你确认过的那段文字（`apps/macos/.../Dictation.swift`）。
  识别必须 on-device（`requiresOnDeviceRecognition`），本机模型不可用时**直接拒绝，
  不退回服务端识别** —— 理由是这一条自己的：它的承诺是音频不落盘、不出机器，
  和上面录音转写开了逐次确认的云端路径无关，别因为那边开了就把这边也放开。
  别把这条例外扩大到真实面试：那边的音频里有对方的声音
- **本机转写不用下几个 GB（§8.5，2026-10-04）。** 引擎按这个顺序挑：whisper.cpp（**你自己下过模型**才算）
  → faster-whisper → **系统语音识别**（`apple-speech`）。最后这条是 macOS 自带的本机识别，模型由系统管理、
  不占应用空间，没装 whisper 时就是它。它经随 App 带的 `cv-transcribe`（`apps/macos/Sources/cv-transcribe/`）调用：
  core 像调 whisper-cli 一样起子进程、读一行 JSON —— **刻意不做成 HostProtocol 反向能力**，转写不该依赖外壳在场，
  CLI 一样能用。工具里三条后端：SpeechTranscriber（macOS 26+，长音频模型，中文要先由系统下载，
  **只在用户点「下载系统转写模型」/ `assit transcribe-engine --install` 时才下**，转写从不触发）→
  DictationTranscriber（macOS 26+，开过中文听写的机器上已经在；它的资源状态会误报「可下载」，以 `installedLocales` 为准）→
  SFSpeechRecognizer + `requiresOnDeviceRecognition`（macOS 13–25 的退路，要语音识别权限）。
  **三条都只在本机**，没有一条会退回 Apple 的服务器；都不可用时报的是「去系统设置打开中文听写」和 whisper 安装指引，
  不是云端。系统给的一条结果动辄二三十秒、横跨问和答，所以工具按逐词时间戳在句末标点和 ≥1 秒的停顿处切段
- **对话模式里「你确认过」= 一道看得见的倒计时（§8.5.1，2026-10-04）。** 模拟面试默认是对话：
  他问 → 自动开听 → 你停一会儿算说完 → 倒数几秒（默认 3）→ 交给他追问或换题，全程不用点。
  倒数里接着说就继续听、按 esc 就停下来改字，**倒数走完才交、才落库**；一个字都没有永远不交。
  自评（唯一的反向边）不随倒数发生，挪到一场结束后的收尾清单逐块给，清单里每一轮的转写还能改
  （`mock:save-answer` 只改字）。所以对话模式追不出来也落库（`continueTalk`），打字模式照旧不落库。
  面试官的声音在外壳合成进内存、从**和麦克风同一台引擎**放出来 —— 回声消除只认这个，
  外放时能不能开口打断就靠它；没证实就不让说话打断，靠回车。打断时补上的那 0.8 秒「预滚」
  同样只在内存、只喂识别器。规则是纯逻辑（`Talk.swift`），改门槛或顺序先跑 `--voice-check`
- **转写默认本机，云端逐次可选（§8.5，2026-09-30 改）。** 云端转写要三件事同时成立：
  对某一个接入点单独勾「允许把面试录音发给它」（`accepts_recordings`，只对 openai 协议有意义，
  和 `accepts_private` 是两栏）；每份录音每次转写都显式选云端并再确认一次，没有「不再提示」；
  走哪里转的写进 `interview_recordings.transcribed_via`。**它永远不是本机失败后的自动兜底** ——
  本机引擎不在时报安装指引，不问「要不要试试云端」。`transcribe` 不经 `complete()` 路由，
  所以别把它加进 `Task` / `ALL_TASKS`（§12.3「路由表里的任务必须有调用方」会名不副实）
