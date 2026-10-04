import AVFoundation
import Speech

/// 模拟面试里的麦克风（DESIGN §8.5 的例外，见下）。
///
/// ## 为什么这里可以开麦，而这个工具仍然「不录音」
///
/// §8.5 那条决定挡的是**录真实面试**：那段音频里有对方的声音，那是别人的
/// 个人信息，存档变成一件需要对方同意的事，而同意这件事系统证实不了。
///
/// 模拟面试没有第二个参与者 —— 你一个人对着机器说。所以这里的边界不是
/// 「能不能开麦」，是**音频去哪了**：
///
/// - 麦克风缓冲只喂给识别器，**一个字节都不写盘**。没有 artifact、没有临时
///   文件、没有 `data/` 下的任何东西。停止的那一刻请求对象被丢掉，缓冲跟着走。
/// - 唯一在内存里多待一会儿的是「预滚」：面试官说话那几秒，最近的零点八秒
///   滚动留着，你开口打断他时补在识别的最前面（不然第一个字总被吃掉）。
///   它同样只喂给识别器，下一段一开始就清空，关麦时整个丢掉。
/// - 落到库里的只有文字。对话模式下是「过了那道看得见的倒计时」的文字，
///   一场结束后还能逐条改（§8.5.1）—— 和你打字打进去的没有区别。
///
/// 所以「导入的录音有存档、有保留期、有删除」那一整套在这里不适用 ——
/// 没有东西需要保留，也没有东西需要删。
///
/// ## 为什么是 on-device，而且不可用时是硬失败
///
/// 面试回答是 `nda`（§10.3）：你在答的是你做过的项目，里面有公司的东西。
/// `SFSpeechRecognizer` 默认会把音频送到 Apple 的服务器，所以这里
/// `requiresOnDeviceRecognition = true` 是必须的，而且**在本机模型不可用时
/// 直接拒绝开始，不退回服务端识别**。
///
/// 理由是这一条自己的（DESIGN §8.5.1），不是借导入录音那边的：这里唯一的承诺是
/// 「音频不落盘、不出机器」，服务端识别等于当场把它作废 —— 而且听写是逐字进行的，
/// 连「这一次要不要发出去」都来不及问。导入录音那边 2026-09-30 开了逐次确认的
/// 云端转写，这边没有跟着开，别因为那边开了就顺手把这边也放开。
///
/// ## 为什么面试官的声音也从这里出去
///
/// 回声消除（`setVoiceProcessingEnabled`）只认**和麦克风同一台引擎**放出来的声音：
/// 它拿自己放的东西当参考信号，从麦克风里减掉。另一个进程里的 `say`、
/// 或者 AVSpeechSynthesizer 自己直接出声，对它来说都是「房间里有人在说话」——
/// 外放时边念边听，每念一句就把自己当成你在插话。所以这台引擎上挂了一个播放节点，
/// 面试官的声音合成到内存里，再从这里放（InterviewerVoice.swift）。
///
/// 和导入录音那条路的分工：**那边转的是一个文件（whisper.cpp，一次一整段），
/// 这边转的是正在说的话（系统听写，逐字回显）。** 两条路都保留，
/// 谁也替不了谁 —— whisper 转不了实时，系统听写留不下原始音频。
@MainActor
final class Dictation {
    /// 一帧的响度。端点判定和打断都靠它
    var onLevel: ((Float) -> Void)?
    /// 这一段识别出来的全部文字（识别器重来、任务收工都已经接好）
    var onText: ((String) -> Void)?
    /// 出岔子了，一句人话
    var onTrouble: ((String) -> Void)?
    /// 音频设备换了（插拔耳机、换了输入）。引擎已经停了，要重开
    var onRouteChange: (() -> Void)?

    private(set) var isOpen = false
    private(set) var listening = false
    /// 回声消除到底开没开起来。**这件事必须显式知道**：没有它，外放时
    /// 麦克风会把面试官的声音听成你在说话。所以「能不能开口打断」由这个值决定，
    /// 而不是假定它总能用
    private(set) var echoCancelled = false

    /// 面试官说话的那几秒要不要攒预滚
    var collectPreroll: Bool {
        get { feed.collect }
        set { feed.collect = newValue }
    }

    /// 面试官的声音进引擎时统一成这个格式，合成出来是什么格式都先转一遍
    nonisolated static let playFormat = AVAudioFormat(standardFormatWithSampleRate: 48_000, channels: 1)!

    private let recognizer = SFSpeechRecognizer(locale: Locale(identifier: "zh-CN"))
    private var engine: AVAudioEngine?
    private var player: AVAudioPlayerNode?
    private let feed = Feed()
    private var task: SFSpeechRecognitionTask?
    private var joiner = TranscriptJoiner()
    private var segment = 0
    private var restarts: [Date] = []
    private var routeObserver: NSObjectProtocol?

    // MARK: 可用性

    /// 现在能不能用。返回 nil 表示可以，否则是「为什么不行」——
    /// 这句话会原样显示给人看，所以它得说清下一步做什么
    func unavailableReason() -> String? {
        guard let recognizer else {
            return "这台机器上没有中文听写。可以改用打字，问题一样问。"
        }
        guard recognizer.isAvailable else {
            return "中文听写暂时用不了（可能正在下载语言包）。过一会儿再试，或者先改用打字。"
        }
        guard recognizer.supportsOnDeviceRecognition else {
            return """
                这台机器上的中文听写还不能离线跑，而面试回答只走本机识别 —— \
                你答的是你做过的项目，那是保密级的内容，不会送到别人的服务器上。

                去「系统设置 → 键盘 → 听写」把中文打开并等语言包下完，再回来。\
                在那之前可以改用打字，问题一样问。
                """
        }
        return nil
    }

    /// 只读状态，不弹任何权限框。自检和开场前的那一行说明用
    var authorization: String {
        switch SFSpeechRecognizer.authorizationStatus() {
        case .authorized: break
        case .notDetermined: return "第一次开始时会问你要语音识别和麦克风权限"
        default: return "语音识别权限没给"
        }
        switch AVCaptureDevice.authorizationStatus(for: .audio) {
        case .authorized: return "权限已给"
        case .notDetermined: return "第一次开始时会问你要麦克风权限"
        default: return "麦克风权限没给"
        }
    }

    /// 要权限。第一次会弹两个系统框（语音识别、麦克风），之后记住
    func requestAccess() async -> String? {
        let speech = await withCheckedContinuation { (k: CheckedContinuation<SFSpeechRecognizerAuthorizationStatus, Never>) in
            SFSpeechRecognizer.requestAuthorization { k.resume(returning: $0) }
        }
        guard speech == .authorized else {
            return "没有语音识别权限。去「系统设置 → 隐私与安全性 → 语音识别」把本应用打开，或者先改用打字。"
        }
        let mic = await AVCaptureDevice.requestAccess(for: .audio)
        guard mic else {
            return "没有麦克风权限。去「系统设置 → 隐私与安全性 → 麦克风」把本应用打开，或者先改用打字。"
        }
        return nil
    }

    // MARK: 开麦 / 关麦

    /// 开麦（引擎起来、开始出响度，但还没在识别）。返回 nil 表示开起来了
    func open() -> String? {
        if isOpen { return nil }
        if let why = unavailableReason() { return why }
        // 先试带回声消除的；起不来就退成不带的 —— 那样照样能对话，只是不能开口打断
        if build(voiceProcessing: true) != nil {
            teardownEngine()
            if let why = build(voiceProcessing: false) {
                teardownEngine()
                return "麦克风打不开：\(why)"
            }
        }
        isOpen = true
        let opened = Date()
        routeObserver = NotificationCenter.default.addObserver(
            forName: .AVAudioEngineConfigurationChange, object: engine, queue: .main
        ) { [weak self] _ in
            // 开语音处理那一下有的机器会自己报一次「配置变了」。刚开就重开，
            // 重开又报一次 —— 一个开关麦的死循环。头一秒半的不理
            guard Date().timeIntervalSince(opened) > 1.5 else { return }
            Task { @MainActor [weak self] in self?.onRouteChange?() }
        }
        return nil
    }

    /// 关麦。识别、预滚、引擎一起丢掉
    func close() {
        endSegment()
        feed.clear()
        teardownEngine()
        isOpen = false
    }

    private func build(voiceProcessing: Bool) -> String? {
        let e = AVAudioEngine()
        let input = e.inputNode
        echoCancelled = false
        if voiceProcessing {
            do {
                try input.setVoiceProcessingEnabled(true)
                echoCancelled = true
            } catch {
                return error.localizedDescription
            }
            // 开了语音处理，系统默认会把别的应用的声音压得很低。这里只要回声消除，不要这个副作用
            if #available(macOS 14.0, *) {
                input.voiceProcessingOtherAudioDuckingConfiguration =
                    .init(enableAdvancedDucking: true, duckingLevel: .min)
            }
        }
        let p = AVAudioPlayerNode()
        e.attach(p)
        e.connect(p, to: e.mainMixerNode, format: Self.playFormat)

        // 格式必须在开启语音处理**之后**取 —— 它会换掉输入格式，
        // 拿旧的那份装 tap 会在运行时崩在格式不匹配上
        let format = input.outputFormat(forBus: 0)
        guard format.sampleRate > 0, format.channelCount > 0 else { return "没有可用的麦克风" }
        let feed = self.feed
        input.installTap(onBus: 0, bufferSize: 1024, format: format) { [weak self] buffer, _ in
            // 这里是音频线程。缓冲只做两件事：喂识别器（或进预滚）、算一个响度。
            // **不写文件，不进任何会活过这次通话的地方**
            guard let mono = Self.mono(buffer) else { return }
            feed.push(mono)
            let level = Self.rms(mono)
            Task { @MainActor [weak self] in self?.onLevel?(level) }
        }
        e.prepare()
        do {
            try e.start()
        } catch {
            input.removeTap(onBus: 0)
            return error.localizedDescription
        }
        p.play()
        engine = e
        player = p
        return nil
    }

    private func teardownEngine() {
        if let o = routeObserver { NotificationCenter.default.removeObserver(o) }
        routeObserver = nil
        player?.stop()
        if let e = engine {
            if e.isRunning { e.stop() }
            e.inputNode.removeTap(onBus: 0)
        }
        engine = nil
        player = nil
        echoCancelled = false
    }

    // MARK: 一段识别

    /// 开始听。`preroll` 把面试官说话时攒下的最后半秒补在前面
    func beginSegment(preroll: Bool) {
        guard isOpen else { return }
        endTask()
        joiner.reset()
        restarts = []
        listening = true
        startTask(preroll: preroll)
    }

    /// 停止听。这一段的文字已经经 onText 交出去了，这里只负责把东西丢干净
    func endSegment() {
        listening = false
        endTask()
        joiner.reset()
    }

    private func endTask() {
        segment += 1
        feed.detach()?.endAudio()
        task?.cancel()
        task = nil
    }

    private func startTask(preroll: Bool) {
        guard let recognizer else { return }
        let req = SFSpeechAudioBufferRecognitionRequest()
        req.shouldReportPartialResults = true
        // 这一行是整条链路的隐私前提。false 会把音频送去 Apple 的服务器，
        // 而音频按 `nda` 处理（§8.5）—— 所以 unavailableReason() 里
        // supportsOnDeviceRecognition 为假时根本不会走到这儿
        req.requiresOnDeviceRecognition = true
        // 带标点：端点判定要看话尾是句号还是逗号（逗号 = 话没说完）
        req.addsPunctuation = true
        segment += 1
        let seg = segment
        feed.attach(req, preroll: preroll)
        task = recognizer.recognitionTask(with: req) { [weak self] result, error in
            let text = result?.bestTranscription.formattedString
            let final = result?.isFinal ?? false
            let failed = error != nil
            Task { @MainActor [weak self] in self?.recognized(seg, text, final: final, failed: failed) }
        }
    }

    private func recognized(_ seg: Int, _ text: String?, final: Bool, failed: Bool) {
        guard seg == segment, listening else { return }
        if let text, !text.isEmpty {
            joiner.update(text)
            onText?(joiner.text)
        }
        guard final || failed else { return }
        // 识别任务自己收工了（静了太久、到了时长上限）。人还在答 —— 接着开一段，字接上。
        // 接连断就别硬撑：多半是语言包出了问题，再开也是空转
        joiner.seal()
        let now = Date()
        restarts = restarts.filter { now.timeIntervalSince($0) < 5 } + [now]
        if restarts.count > 4 {
            endSegment()
            onTrouble?("听写接连断了几次，先停一下。点「继续」再试，或者改用打字。")
            return
        }
        feed.detach()?.endAudio()
        task = nil
        startTask(preroll: false)
    }

    // MARK: 面试官的声音

    /// 引擎在跑、能放。不能的时候面试官自己直接出声（那样就不能开口打断）
    var canPlay: Bool { isOpen && (engine?.isRunning ?? false) && player != nil }

    /// 放一块。`done` 在这块真放完（或者被停掉）时调，在音频线程上
    func schedule(_ buffer: AVAudioPCMBuffer, done: @escaping @Sendable () -> Void) -> Bool {
        guard canPlay, let player else { return false }
        player.scheduleBuffer(buffer, completionCallbackType: .dataPlayedBack) { _ in done() }
        if !player.isPlaying { player.play() }
        return true
    }

    func stopPlayback() {
        player?.stop()
    }

    // MARK: 音频线程上的小工具

    /// 只取第一声道，复制一份。语音处理打开后有的机器会报好几个声道，
    /// 识别器要的是单声道；复制是因为 tap 给的缓冲过了回调就可能被复用
    private nonisolated static func mono(_ b: AVAudioPCMBuffer) -> AVAudioPCMBuffer? {
        guard let src = b.floatChannelData, b.frameLength > 0,
              let fmt = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: b.format.sampleRate,
                                      channels: 1, interleaved: false),
              let out = AVAudioPCMBuffer(pcmFormat: fmt, frameCapacity: b.frameLength),
              let dst = out.floatChannelData else { return nil }
        let n = Int(b.frameLength)
        if b.format.isInterleaved && b.format.channelCount > 1 {
            let stride = Int(b.format.channelCount)
            for i in 0..<n { dst[0][i] = src[0][i * stride] }
        } else {
            dst[0].update(from: src[0], count: n)
        }
        out.frameLength = b.frameLength
        return out
    }

    /// 一帧的均方根响度。只用来判断「有没有人在说话」，不是音量表
    private nonisolated static func rms(_ buffer: AVAudioPCMBuffer) -> Float {
        guard let data = buffer.floatChannelData else { return 0 }
        let n = Int(buffer.frameLength)
        guard n > 0 else { return 0 }
        var sum: Float = 0
        let ch = data[0]
        for i in 0..<n { sum += ch[i] * ch[i] }
        return (sum / Float(n)).squareRoot()
    }
}

/// 音频线程和主线程之间的那一小块：当前的识别请求，和预滚。
///
/// tap 回调不在主线程上，所以这里一把锁；它不是实时渲染线程，锁一下没关系
private final class Feed: @unchecked Sendable {
    private let lock = NSLock()
    private var request: SFSpeechAudioBufferRecognitionRequest?
    private var ring: [AVAudioPCMBuffer] = []
    private var ringFrames: AVAudioFrameCount = 0
    private var collecting = false
    /// 预滚留多长。够补上「打断」判定那零点几秒，再长就会把面试官的尾音也补进去
    private let keep: Double = 0.8

    var collect: Bool {
        get { lock.lock(); defer { lock.unlock() }; return collecting }
        set {
            lock.lock(); defer { lock.unlock() }
            collecting = newValue
            if !newValue { ring = []; ringFrames = 0 }
        }
    }

    func push(_ b: AVAudioPCMBuffer) {
        lock.lock(); defer { lock.unlock() }
        if let r = request { r.append(b); return }
        guard collecting else { return }
        ring.append(b)
        ringFrames += b.frameLength
        let cap = AVAudioFrameCount(b.format.sampleRate * keep)
        while ringFrames > cap, let f = ring.first {
            ringFrames -= f.frameLength
            ring.removeFirst()
        }
    }

    func attach(_ r: SFSpeechAudioBufferRecognitionRequest, preroll: Bool) {
        lock.lock(); defer { lock.unlock() }
        if preroll { ring.forEach { r.append($0) } }
        ring = []
        ringFrames = 0
        request = r
    }

    func detach() -> SFSpeechAudioBufferRecognitionRequest? {
        lock.lock(); defer { lock.unlock() }
        let r = request
        request = nil
        return r
    }

    func clear() {
        lock.lock(); defer { lock.unlock() }
        request = nil
        ring = []
        ringFrames = 0
        collecting = false
    }
}
