import AVFoundation
import Speech

/// 模拟面试里的「开口说」（DESIGN §8.5 的例外，见下）。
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
/// - 落到库里的只有**你确认过的那段文字**，和你打字打进去的那段没有区别。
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
/// 和导入录音那条路的分工：**那边转的是一个文件（whisper.cpp，一次一整段），
/// 这边转的是正在说的话（系统听写，逐字回显）。** 两条路都保留，
/// 谁也替不了谁 —— whisper 转不了实时，系统听写留不下原始音频。
@MainActor
final class Dictation {
    /// 逐字回显。每次识别器给出新结果都会调一次
    var onPartial: ((String) -> Void)?
    /// 这一段说完了（静音到点，或者你手动停）。参数是最终文本，可能是空的
    var onFinal: ((String) -> Void)?
    /// 麦克风里出现了人声。**打断（barge-in）就靠这一个回调** ——
    /// 面试官还在念，你开口了，念的那一侧就该停下
    var onVoiceStart: (() -> Void)?
    /// 出岔子了，一句人话
    var onTrouble: ((String) -> Void)?

    private(set) var running = false

    /// 这一段里到底有没有人开过口。念题那条路要靠它判断「念完了但你一直没说话，
    /// 可以把麦克风关了」—— 没人说话的时候不该开着
    var heardVoice: Bool { sawVoice }

    /// 回声消除到底开没开起来。**这件事必须显式知道**：没有它，外放时
    /// 麦克风会把面试官的声音听成你在说话，于是 TTS 每次开口都自己打断自己。
    /// 所以「能不能边念边听」由这个值决定，而不是假定它总能用。
    private(set) var echoCancelled = false

    private let recognizer = SFSpeechRecognizer(locale: Locale(identifier: "zh-CN"))
    private let engine = AVAudioEngine()
    private var request: SFSpeechAudioBufferRecognitionRequest?
    private var task: SFSpeechRecognitionTask?
    private var ticker: Timer?

    private var text = ""
    private var lastVoiceAt = Date()
    private var startedAt = Date()
    private var sawVoice = false
    private var endpointAfter: TimeInterval = 2.0

    /// 一段最长说这么久。不是限制你，是防止忘了停之后麦克风一直开着
    private let hardCap: TimeInterval = 180

    /// 说话判定的响度门槛。RMS 是线性值，0.01 大约对着麦克风正常说话的下沿；
    /// 再低就会把风扇和键盘声算成人声
    private let voiceFloor: Float = 0.01

    // MARK: 可用性

    /// 现在能不能用。返回 nil 表示可以，否则是「为什么不行」——
    /// 这句话会原样显示给人看，所以它得说清下一步做什么
    func unavailableReason() -> String? {
        guard let recognizer else {
            return "这台机器上没有中文听写。文字模式照样能答，问题一样问。"
        }
        guard recognizer.isAvailable else {
            return "中文听写暂时用不了（可能正在下载语言包）。过一会儿再试，或者先用文字模式。"
        }
        guard recognizer.supportsOnDeviceRecognition else {
            return """
                这台机器上的中文听写还不能离线跑，而面试回答只走本机识别 —— \
                你答的是你做过的项目，那是保密级的内容，不会送到别人的服务器上。

                去「系统设置 → 键盘 → 听写」把中文打开并等语言包下完，再回来。\
                在那之前用文字模式，问题一样问。
                """
        }
        return nil
    }

    /// 要权限。第一次会弹两个系统框（语音识别、麦克风），之后记住
    func requestAccess() async -> String? {
        let speech = await withCheckedContinuation { (k: CheckedContinuation<SFSpeechRecognizerAuthorizationStatus, Never>) in
            SFSpeechRecognizer.requestAuthorization { k.resume(returning: $0) }
        }
        guard speech == .authorized else {
            return "没有语音识别权限。去「系统设置 → 隐私与安全性 → 语音识别」把本应用打开。"
        }
        let mic = await AVCaptureDevice.requestAccess(for: .audio)
        guard mic else {
            return "没有麦克风权限。去「系统设置 → 隐私与安全性 → 麦克风」把本应用打开。"
        }
        return nil
    }

    // MARK: 开始 / 停止

    /// 开始听。`endpointAfter` 是静音多久算你说完了
    func start(endpointAfter: TimeInterval = 2.0) {
        guard !running else { return }
        if let why = unavailableReason() { onTrouble?(why); return }
        guard let recognizer else { return }

        self.endpointAfter = endpointAfter
        text = ""
        sawVoice = false
        startedAt = Date()
        lastVoiceAt = Date()

        let req = SFSpeechAudioBufferRecognitionRequest()
        req.shouldReportPartialResults = true
        // 这一行是整条链路的隐私前提。false 会把音频送去 Apple 的服务器，
        // 而音频按 `nda` 处理（§8.5），回答本身最低也是 `private`、挂在保密主张上
        // 就是 `nda` —— 所以上面 unavailableReason() 里
        // supportsOnDeviceRecognition 为假时根本不会走到这儿
        req.requiresOnDeviceRecognition = true
        request = req

        let input = engine.inputNode

        // 回声消除。外放时没有它，TTS 的声音会被当成你在说话 ——
        // 这正是打断功能自己把自己搞坏的那条路。开不起来不是错误，
        // 只是「边念边听」这一半得关掉（戴耳机同样能绕过去）
        do {
            try input.setVoiceProcessingEnabled(true)
            echoCancelled = true
        } catch {
            echoCancelled = false
        }

        // 格式必须在开启语音处理**之后**取 —— 它会换掉输入格式，
        // 拿旧的那份装 tap 会在运行时崩在格式不匹配上
        let format = input.outputFormat(forBus: 0)
        input.removeTap(onBus: 0)
        input.installTap(onBus: 0, bufferSize: 1024, format: format) { [weak self] buffer, _ in
            // 这里是音频线程。缓冲只做两件事：喂识别器、算一个响度。
            // **不写文件，不存数组，不进任何会活过这次通话的地方**
            req.append(buffer)
            let level = Self.rms(buffer)
            Task { @MainActor [weak self] in self?.heard(level) }
        }

        engine.prepare()
        do {
            try engine.start()
        } catch {
            teardown()
            onTrouble?("麦克风打不开：\(error.localizedDescription)")
            return
        }

        task = recognizer.recognitionTask(with: req) { [weak self] result, error in
            Task { @MainActor [weak self] in
                guard let self else { return }
                if let result {
                    let s = result.bestTranscription.formattedString
                    if s != self.text {
                        self.text = s
                        // 有新字就说明刚才在说话。光靠响度会被空调和键盘骗过去，
                        // 光靠文本又会漏掉「还在说但识别器还没吐字」的那一两秒，
                        // 所以两个都往前推时间戳
                        self.lastVoiceAt = Date()
                        self.noteVoice()
                        self.onPartial?(s)
                    }
                }
                if error != nil { self.finish() }
            }
        }

        running = true
        ticker = Timer.scheduledTimer(withTimeInterval: 0.25, repeats: true) { [weak self] _ in
            Task { @MainActor [weak self] in self?.tick() }
        }
    }

    /// 手动停。停下来就当这一段说完了
    func stop() {
        guard running else { return }
        finish()
    }

    // MARK: 内部

    private func heard(_ level: Float) {
        guard running else { return }
        if level >= voiceFloor {
            lastVoiceAt = Date()
            noteVoice()
        }
    }

    /// 第一次听见人声时通知一次。打断只该发生一次，
    /// 不然念到一半的每个缓冲都会再喊一遍停
    private func noteVoice() {
        guard !sawVoice else { return }
        sawVoice = true
        onVoiceStart?()
    }

    private func tick() {
        guard running else { return }
        if Date().timeIntervalSince(startedAt) > hardCap { finish(); return }
        // 一个字都还没说的时候不做端点判断 —— 否则点开就静音两秒，
        // 还没开口就被判定「说完了」
        guard sawVoice, !text.isEmpty else { return }
        if Date().timeIntervalSince(lastVoiceAt) >= endpointAfter { finish() }
    }

    private func finish() {
        let final = text
        teardown()
        onFinal?(final)
    }

    private func teardown() {
        ticker?.invalidate()
        ticker = nil
        if engine.isRunning { engine.stop() }
        engine.inputNode.removeTap(onBus: 0)
        request?.endAudio()
        task?.cancel()
        // 丢掉请求对象，它持有的音频缓冲跟着一起走
        request = nil
        task = nil
        running = false
        text = ""
        sawVoice = false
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
