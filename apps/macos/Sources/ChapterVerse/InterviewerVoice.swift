import AVFoundation

/// 面试官的嗓子（DESIGN §8.3 / §8.5.1）。
///
/// ## 为什么从 sidecar 的 `say` 挪到这里（2026-10-04）
///
/// 两个原因，第二个是硬的：
///
/// 1. **挑得出好声音。** `AVSpeechSynthesisVoice.quality` 直接告诉你哪个是增强版、
///    哪个是高品质版；`say -v '?'` 只给名字。默认那个婷婷是压缩过的标准音，
///    念长句发闷 —— 系统里能免费下载更自然的，挑不出来就等于没有
/// 2. **回声消除要参考信号。** 它只能从麦克风里减掉「同一台音频引擎放出来的声音」。
///    所以这里不直接出声，而是合成进内存（`write`），交给 Dictation 那台引擎去放。
///    外放时能开口打断他，靠的就是这一步
///
/// 合成在本机做，和 `say` 一样不出机器 —— 题面里带着你简历上的内容，
/// 发给云端 TTS 等于把账本里那条主张发出去（§10.3）。
///
/// 合成进内存这条路走不通（有的声音不吐缓冲）时退回直接出声，并告诉上层
/// 「这一句不能开口打断」—— 未证实就是未证实，不假装有这个能力。
@MainActor
final class InterviewerVoice: NSObject, AVSpeechSynthesizerDelegate {
    /// 合成进内存这条路走不通，退回了直接出声。上层据此关掉「开口打断」
    var onUnrouted: (() -> Void)?

    private let synth = AVSpeechSynthesizer()
    private var gen = 0
    private var done: ((Bool) -> Void)?
    private enum Mode { case idle, routed, direct }
    private var mode = Mode.idle
    private weak var sink: Dictation?
    private var text = ""
    private var settings = TalkSettings()
    private var pending = 0
    private var synthEnded = false
    private var gotAny = false
    private var startedAt = Date()
    private var lastBufferAt = Date()
    private var directUtterance: AVSpeechUtterance?

    override init() {
        super.init()
        synth.delegate = self
    }

    // MARK: 声音

    private static var cache: [VoiceOption]?

    /// 装在这台机器上的中文声音，好的在前。`refresh` 重新问系统 ——
    /// 你刚在系统设置里下了一个新声音，回来点一下就该看得见
    static func installed(refresh: Bool = false) -> [VoiceOption] {
        if !refresh, let c = cache { return c }
        let all = VoiceOption.rank(AVSpeechSynthesisVoice.speechVoices().map { v in
            VoiceOption(id: v.identifier, name: v.name, language: v.language, quality: v.quality.rawValue)
        })
        cache = all
        return all
    }

    private func voice(for id: String?) -> AVSpeechSynthesisVoice? {
        guard let v = VoiceOption.pick(Self.installed(), preferred: id) else { return nil }
        return AVSpeechSynthesisVoice(identifier: v.id)
    }

    private func utterance(_ text: String, _ s: TalkSettings) -> AVSpeechUtterance? {
        // 没有中文声音就不念：拿英文声音念中文是一串听不懂的音节，比不念更糟。
        // 题照样画在屏幕上，对话照样往下走
        guard let v = voice(for: s.voiceId) else { return nil }
        let u = AVSpeechUtterance(string: text)
        u.voice = v
        u.rate = Float(min(max(s.rate, TalkSettings.rateRange.lowerBound), TalkSettings.rateRange.upperBound))
        // 系统辅助功能里的语速是给读屏用的，面试官的语速归这里的设置管
        u.prefersAssistiveTechnologySettings = false
        return u
    }

    // MARK: 说 / 停

    /// 说一句。`through` 给了就走那台引擎（能开口打断），否则直接出声。
    /// `done(true)` = 自己说完的；被 `stop()` 掉的不回调
    func say(_ text: String, settings: TalkSettings, through sink: Dictation?, done: @escaping (Bool) -> Void) {
        stop()
        let g = gen
        self.done = done
        self.text = text
        self.settings = settings
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, let u = utterance(trimmed, settings) else {
            // 异步回：调用方往往正在处理一串副作用，同步回调会在半路插进下一轮
            Task { @MainActor [weak self] in self?.finish(g) }
            return
        }
        if let sink, sink.canPlay { routed(u, sink, g) } else { direct(u, g) }
    }

    /// 试听。不走引擎，不碰麦克风
    func preview(_ settings: TalkSettings) {
        say("你好，我是今天的面试官。我们先从自我介绍开始吧。", settings: settings, through: nil) { _ in }
    }

    func stop() {
        gen += 1
        mode = .idle
        done = nil
        pending = 0
        directUtterance = nil
        if synth.isSpeaking { synth.stopSpeaking(at: .immediate) }
        sink?.stopPlayback()
        sink = nil
    }

    var speaking: Bool { mode != .idle }

    /// 看门狗，外面每 0.1 秒敲一下。合成进内存这条路偶尔一声不吭：
    /// 一直不吐缓冲就退回直接出声；吐完了却没说「结束」就当它结束了
    func tick() {
        guard mode == .routed else { return }
        let now = Date()
        if !gotAny, now.timeIntervalSince(startedAt) > 2.5 {
            fallBack()
        } else if gotAny, !synthEnded, pending == 0, now.timeIntervalSince(lastBufferAt) > 1.5 {
            synthEnded = true
            finish(gen)
        }
    }

    // MARK: 内部

    private func routed(_ u: AVSpeechUtterance, _ sink: Dictation, _ g: Int) {
        mode = .routed
        self.sink = sink
        pending = 0
        synthEnded = false
        gotAny = false
        startedAt = Date()
        lastBufferAt = Date()
        let conv = Converter(to: Dictation.playFormat)
        synth.write(u) { [weak self] buf in
            // 合成线程。只转格式，不碰主线程上的状态
            guard let pcm = buf as? AVAudioPCMBuffer else { return }
            if pcm.frameLength == 0 {
                Task { @MainActor [weak self] in self?.ended(g) }
                return
            }
            guard let out = conv.convert(pcm) else { return }
            Task { @MainActor [weak self] in self?.enqueue(out, g) }
        }
    }

    private func enqueue(_ b: AVAudioPCMBuffer, _ g: Int) {
        guard g == gen, mode == .routed, let sink else { return }
        gotAny = true
        lastBufferAt = Date()
        pending += 1
        let ok = sink.schedule(b) { [weak self] in
            Task { @MainActor [weak self] in self?.played(g) }
        }
        if !ok { fallBack() }
    }

    private func played(_ g: Int) {
        guard g == gen, mode == .routed else { return }
        pending -= 1
        if synthEnded && pending <= 0 { finish(g) }
    }

    private func ended(_ g: Int) {
        guard g == gen, mode == .routed else { return }
        synthEnded = true
        if !gotAny { fallBack(); return }
        if pending <= 0 { finish(g) }
    }

    private func fallBack() {
        let g = gen
        if synth.isSpeaking { synth.stopSpeaking(at: .immediate) }
        sink?.stopPlayback()
        sink = nil
        onUnrouted?()
        guard let u = utterance(text, settings) else { finish(g); return }
        direct(u, g)
    }

    private func direct(_ u: AVSpeechUtterance, _ g: Int) {
        mode = .direct
        directUtterance = u
        synth.speak(u)
    }

    private func finish(_ g: Int) {
        guard g == gen else { return }
        mode = .idle
        directUtterance = nil
        let d = done
        done = nil
        d?(true)
    }

    nonisolated func speechSynthesizer(_ s: AVSpeechSynthesizer, didFinish u: AVSpeechUtterance) {
        let id = ObjectIdentifier(u)
        Task { @MainActor [weak self] in
            guard let self, self.mode == .direct,
                  let mine = self.directUtterance, ObjectIdentifier(mine) == id else { return }
            self.finish(self.gen)
        }
    }
}

/// 合成出来的格式（常见是 22050 Hz 的 16 位整数）转成引擎上那个播放节点的格式。
/// 一句话一个，流式转：后一块接着前一块的状态，块与块之间不会咔哒一声
private final class Converter: @unchecked Sendable {
    private let target: AVAudioFormat
    private var conv: AVAudioConverter?

    init(to target: AVAudioFormat) { self.target = target }

    func convert(_ src: AVAudioPCMBuffer) -> AVAudioPCMBuffer? {
        if conv == nil || conv?.inputFormat != src.format {
            conv = AVAudioConverter(from: src.format, to: target)
        }
        guard let conv else { return nil }
        let ratio = target.sampleRate / src.format.sampleRate
        let cap = AVAudioFrameCount(Double(src.frameLength) * ratio) + 64
        guard let out = AVAudioPCMBuffer(pcmFormat: target, frameCapacity: cap) else { return nil }
        var fed = false
        var err: NSError?
        let status = conv.convert(to: out, error: &err) { _, st in
            if fed {
                st.pointee = .noDataNow
                return nil
            }
            fed = true
            st.pointee = .haveData
            return src
        }
        guard status != .error, out.frameLength > 0 else { return nil }
        return out
    }
}
