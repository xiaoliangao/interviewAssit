import AVFoundation
import Foundation

/// `--voice-check`：对话模式的逻辑拿合成的时间线跑一遍，再看这台机器的中文声音能不能合成进内存。
///
/// **不开麦克风、不出声、不碰 sidecar。** 真麦克风和真声音测不了第二遍，所以能拆成纯逻辑的都拆了
/// （Talk.swift），在这里一条条喂事件、对效果。剩下要人测的（回声消除到底灵不灵、
/// 外放时会不会自己打断自己）写在 docs/notes/self-checks.md 那张自检表里。
///
/// 每一条都是「声称不算数，断言才算数」：改了 Talk.swift 里的门槛或顺序，这里应该当场红。
@MainActor
func runVoiceCheck() async -> Int32 {
    var out: [String] = []
    // 计数放在引用里：嵌套函数改捕获的局部变量时，编译器的流分析会以为它恒为 0（报「will never be executed」）
    final class Count { var bad = 0 }
    let count = Count()
    func check(_ name: String, _ ok: Bool, _ detail: String = "") {
        out.append("\(ok ? "✓" : "✗") \(name)" + (detail.isEmpty ? "" : "　\(detail)"))
        if !ok { count.bad += 1 }
    }

    // 一条时间线：从 0 秒开始，每一步往前推
    final class Clock {
        var t = Date(timeIntervalSince1970: 1_000_000)
        func at(_ dt: Double) -> Date { t.addingTimeInterval(dt) }
        func go(_ dt: Double) { t = t.addingTimeInterval(dt) }
    }

    let q1 = TalkLine(turnId: "t1", spoken: "先做个自我介绍吧。", shown: "先做个自我介绍吧。")
    let q2 = TalkLine(turnId: "t2", spoken: "好。说说你做的那个项目。", shown: "说说你做的那个项目。")

    /// 说一段话：每 20 毫秒一帧响度，字一点点长出来；每 100 毫秒敲一下节拍
    /// `from` 是这一段识别里已经有的字（同一段接着说时，字是接着长的，不是从头长）
    func talk(_ m: inout TalkMachine, _ c: Clock, _ text: String, seconds: Double, level: Float = 0.12,
              from: String = "") -> [TalkEffect] {
        var fx: [TalkEffect] = []
        let frames = Int(seconds / 0.02)
        for i in 0..<frames {
            c.go(0.02)
            fx += m.handle(.level(level, c.t))
            if i % 5 == 4 {
                let n = max(1, from.count + (text.count - from.count) * (i + 1) / frames)
                fx += m.handle(.heard(String(text.prefix(n)), c.t))
                fx += m.handle(.tick(c.t))
            }
        }
        fx += m.handle(.heard(text, c.t))
        return fx
    }

    /// 静一段：底噪响度，照样敲节拍
    func hush(_ m: inout TalkMachine, _ c: Clock, seconds: Double, level: Float = 0.003) -> [TalkEffect] {
        var fx: [TalkEffect] = []
        let frames = Int(seconds / 0.02)
        for i in 0..<frames {
            c.go(0.02)
            fx += m.handle(.level(level, c.t))
            if i % 5 == 4 { fx += m.handle(.tick(c.t)) }
        }
        return fx
    }

    func commits(_ fx: [TalkEffect]) -> [String] {
        fx.compactMap { if case let .commit(_, text) = $0 { return text } else { return nil } }
    }

    func fresh(echoSafe: Bool = false, _ tweak: (inout TalkSettings) -> Void = { _ in }) -> (TalkMachine, Clock) {
        var s = TalkSettings()
        tweak(&s)
        var m = TalkMachine(settings: s)
        m.echoSafe = echoSafe
        let c = Clock()
        _ = m.handle(.start(q1, c.t))
        return (m, c)
    }

    // ── 一来一回 ─────────────────────────────────────────
    do {
        var (m, c) = fresh()
        check("开场就开口问", m.phase == .speaking)
        let fx = m.handle(.spoke(c.t))
        check("说完了才开始听，而且留一点尾巴给房间里的余音",
              m.phase == .listening && fx.contains(.listen(preroll: false, after: TalkMachine.tail)))
        _ = talk(&m, c, "我叫小李，现在大三，做过两个后端项目。", seconds: 3)
        _ = hush(&m, c, seconds: 1.0)
        check("说完停一秒还在听（门槛 1.8 秒）", m.phase == .listening)
        _ = hush(&m, c, seconds: 1.2)
        check("停够了进倒计时", m.phase == .settling, "还剩 \(String(format: "%.1f", m.countdownLeft(now: c.t) ?? -1)) 秒")
        let done = hush(&m, c, seconds: 3.2)
        check("倒计时走完才交，交的是刚才那段话",
              commits(done) == ["我叫小李，现在大三，做过两个后端项目。"] && m.phase == .thinking)
        let next = m.handle(.next(q2, c.t))
        check("回执到了他接着开口", m.phase == .speaking && next.contains(.say(q2.spoken)))
    }

    // ── 停下来想 vs 说完了 ───────────────────────────────
    do {
        var (m, c) = fresh()
        _ = m.handle(.spoke(c.t))
        _ = talk(&m, c, "我想想", seconds: 0.6)
        _ = hush(&m, c, seconds: 3.0)
        check("刚开口就卡住：三秒还在听（是在想）", m.phase == .listening)
        _ = hush(&m, c, seconds: 2.0)
        check("卡太久也算说完（不让对话永远停在那儿）", m.phase == .settling)

        var (m2, c2) = fresh()
        _ = m2.handle(.spoke(c2.t))
        _ = talk(&m2, c2, "我主要负责订单这一块，然后，", seconds: 2.5)
        _ = hush(&m2, c2, seconds: 2.4)
        check("话尾是「然后，」：停两秒多还在听", m2.phase == .listening)
        _ = hush(&m2, c2, seconds: 1.0)
        check("再等一会儿才算说完", m2.phase == .settling)
    }

    // ── 一个字没有永远不交 ────────────────────────────────
    do {
        var (m, c) = fresh()
        _ = m.handle(.spoke(c.t))
        var fx = hush(&m, c, seconds: 30)
        fx += m.handle(.commitNow)
        check("半分钟没出声：不进倒计时、不交，只提醒一次",
              m.phase == .listening && commits(fx).isEmpty && fx.filter { $0 == .nudge }.count == 1)
    }

    // ── 倒计时里接着说 ──────────────────────────────────
    do {
        var (m, c) = fresh()
        _ = m.handle(.spoke(c.t))
        _ = talk(&m, c, "第一段话说完了。", seconds: 2.5)
        _ = hush(&m, c, seconds: 2.0)
        check("（先进倒计时）", m.phase == .settling)
        _ = talk(&m, c, "第一段话说完了。还有一点补充", seconds: 1.0, from: "第一段话说完了。")
        check("倒计时里接着说 → 回去接着听", m.phase == .listening)
        _ = hush(&m, c, seconds: 2.2)
        let fx = hush(&m, c, seconds: 3.2)
        check("交出去的是两段连起来的", commits(fx) == ["第一段话说完了。还有一点补充"])

        var (m2, c2) = fresh()
        _ = m2.handle(.spoke(c2.t))
        _ = talk(&m2, c2, "就这些。", seconds: 2.0)
        _ = hush(&m2, c2, seconds: 2.0)
        // 识别器在倒计时里补了个标点、改了一个字 —— 那不是你又开口了
        _ = m2.handle(.heard("就这些吧。", c2.t))
        _ = hush(&m2, c2, seconds: 0.2, level: 0.02)
        check("倒计时里识别器改字、一下轻响：不算接着说", m2.phase == .settling)
    }

    // ── 改一下 ──────────────────────────────────────────
    do {
        var (m, c) = fresh()
        _ = m.handle(.spoke(c.t))
        _ = talk(&m, c, "我用的是瑞迪斯做缓存。", seconds: 2.5)
        _ = hush(&m, c, seconds: 2.0)
        var fx = m.handle(.edit)
        check("倒计时里点「改一下」：停听、不交", m.phase == .editing && fx.contains(.stopListening) && commits(fx).isEmpty)
        fx = hush(&m, c, seconds: 6)
        check("改字的时候不会自己交出去", m.phase == .editing && commits(fx).isEmpty)
        fx = m.handle(.editDone("我用的是 Redis 做缓存。"))
        check("交出去的是改过的字", commits(fx) == ["我用的是 Redis 做缓存。"])

        var (m2, c2) = fresh()
        _ = m2.handle(.spoke(c2.t))
        _ = talk(&m2, c2, "前半句。", seconds: 2.0)
        _ = m2.handle(.edit)
        _ = m2.handle(.keepTalking("前半句改过。", c2.t))
        _ = talk(&m2, c2, "后半句", seconds: 1.5)
        _ = hush(&m2, c2, seconds: 2.2)
        let fx2 = hush(&m2, c2, seconds: 3.2)
        check("改完接着说：改过的字在前，新说的接在后面", commits(fx2) == ["前半句改过。后半句"])
    }

    // ── 打断 ────────────────────────────────────────────
    do {
        var (m, c) = fresh(echoSafe: false)
        let fx = talk(&m, c, "", seconds: 1.0, level: 0.2)
        check("回声消除没证实：他说话时再响也不算打断", m.phase == .speaking && !fx.contains(.stopSaying))

        var (m2, c2) = fresh(echoSafe: true)
        let start = m2.handle(.start(q1, c2.t))
        check("回声消除证实了：他说话时攒预滚", start.contains(.armBargeIn(true)))
        let blip = talk(&m2, c2, "", seconds: 0.12, level: 0.2)
        check("一声咳嗽（0.12 秒）不打断", m2.phase == .speaking && !blip.contains(.stopSaying))
        _ = hush(&m2, c2, seconds: 0.4)
        let fx2 = talk(&m2, c2, "", seconds: 0.4, level: 0.2)
        check("连续开口 0.25 秒以上：他停下，开听，预滚补上开头",
              m2.phase == .listening && fx2.contains(.stopSaying) && fx2.contains(.listen(preroll: true, after: 0)))

        var (m3, c3) = fresh(echoSafe: true)
        let fx3 = talk(&m3, c3, "", seconds: 0.5, level: 0.02)
        check("回声消除剩下的那点残响（轻）不算打断", m3.phase == .speaking && !fx3.contains(.stopSaying))

        var (m4, c4) = fresh(echoSafe: true) { $0.bargeIn = false }
        let fx4 = talk(&m4, c4, "", seconds: 0.6, level: 0.2)
        check("你关了「开口打断」就不打断", m4.phase == .speaking && !fx4.contains(.stopSaying))

        var (m5, c5) = fresh()
        let fx5 = m5.handle(.interrupt(c5.t))
        check("点「打断」/ 回车总是管用", m5.phase == .listening && fx5.contains(.stopSaying))
    }

    // ── 他说话时听到的不进答案 ─────────────────────────────
    do {
        var (m, c) = fresh()
        _ = m.handle(.heard("先做个自我介绍吧", c.t))
        check("面试官说话时识别出来的字不算你的", m.text.isEmpty)
        // 他说着话你点了「跳过这题」：存下的不能是他自己的话
        let fx = m.handle(.skip(nil))
        check("……这时跳过，存下的是空的（记成「跳过」），不是他的话", fx.contains(.skip(turnId: "t1", text: "")))
    }

    // ── 暂停 / 继续 ──────────────────────────────────────
    do {
        var (m, c) = fresh()
        var fx = m.handle(.pause)
        check("他说到一半暂停：停嘴、关麦", m.phase == .paused && fx.contains(.stopSaying) && fx.contains(.closeMic))
        fx = m.handle(.resume(c.t))
        check("继续：从头再说这一句", m.phase == .speaking && fx.contains(.say(q1.spoken)))

        _ = m.handle(.spoke(c.t))
        _ = talk(&m, c, "说了一半", seconds: 1.5)
        fx = m.handle(.pause)
        check("你说到一半暂停：关麦，字留着", m.phase == .paused && fx.contains(.closeMic) && m.text == "说了一半")
        fx = m.handle(.resume(c.t))
        _ = talk(&m, c, "接着说完", seconds: 1.5)
        _ = hush(&m, c, seconds: 2.2)
        fx = hush(&m, c, seconds: 3.2)
        check("继续之后接着听，交的是前后两段", commits(fx) == ["说了一半，接着说完"])

        // 想的时候暂停：回执到了先压着，继续了才开口
        _ = m.handle(.pause)
        var held = m.handle(.next(q2, c.t))
        check("在想的时候暂停：回执到了不开口", m.phase == .paused && !held.contains(.say(q2.spoken)))
        held = m.handle(.resume(c.t))
        check("继续了才说下一句", m.phase == .speaking && held.contains(.say(q2.spoken)))
    }

    // ── 跳过、结束、收尾那句 ───────────────────────────────
    do {
        var (m, c) = fresh()
        _ = m.handle(.spoke(c.t))
        _ = talk(&m, c, "这题我不太会", seconds: 1.0)
        var fx = m.handle(.skip(nil))
        check("跳过这题：带着说了一半的字", fx.contains(.skip(turnId: "t1", text: "这题我不太会")) && m.phase == .thinking)

        fx = m.handle(.next(TalkLine(turnId: nil, spoken: TalkScript.closing, shown: TalkScript.closing), c.t))
        check("最后一题之后说一句收尾", fx.contains(.say(TalkScript.closing)))
        fx = m.handle(.spoke(c.t))
        check("收尾说完：关麦、进收尾清单", m.phase == .finished && fx.contains(.closeMic) && fx.contains(.wrapUp))

        var (m2, _) = fresh()
        fx = m2.handle(.end)
        check("随时结束：停嘴、停听、关麦、进收尾清单",
              m2.phase == .finished && fx.contains(.stopSaying) && fx.contains(.closeMic) && fx.contains(.wrapUp))

        var (m3, c3) = fresh()
        _ = m3.handle(.spoke(c3.t))
        _ = talk(&m3, c3, "交不出去的一段", seconds: 2.0)
        _ = m3.handle(.commitNow)
        _ = m3.handle(.failed)
        check("没交出去：摆回来让你改，字还在", m3.phase == .editing && m3.base == "交不出去的一段")
    }

    // ── 噪声 ────────────────────────────────────────────
    do {
        var (m, c) = fresh()
        _ = m.handle(.spoke(c.t))
        _ = hush(&m, c, seconds: 2.0, level: 0.03)   // 空调开着
        _ = talk(&m, c, "开着空调也得听得出我说完了。", seconds: 2.5, level: 0.2)
        _ = hush(&m, c, seconds: 2.4, level: 0.03)
        check("底噪一直在（门槛跟着底噪走）：照样认得出说完", m.phase == .settling)

        var (m2, c2) = fresh()
        _ = m2.handle(.spoke(c2.t))
        _ = talk(&m2, c2, "旁边一直有人说话。", seconds: 2.0, level: 0.2)
        _ = talk(&m2, c2, "旁边一直有人说话。", seconds: 7.0, level: 0.2, from: "旁边一直有人说话。")   // 响度一直在，字不长了
        check("响度一直在但字不长了：几秒后照样进倒计时，而且那个声音打断不了倒计时", m2.phase == .settling)
        let fx2 = talk(&m2, c2, "旁边一直有人说话。", seconds: 3.2, level: 0.2, from: "旁边一直有人说话。")
        check("……倒计时照样走完", commits(fx2) == ["旁边一直有人说话。"])
    }

    // ── 识别器重来 ──────────────────────────────────────
    do {
        var j = TranscriptJoiner()
        j.update("今天天汽")
        j.update("今天天气很好")
        check("改字不是重来", j.text == "今天天气很好")
        j.update("我们去")
        j.update("我们去公园")
        check("停顿后从空开始：前面那段接上", j.text == "今天天气很好，我们去公园", j.text)
        j.seal()
        j.update("吧。")
        check("任务收工后新开一段：接上", j.text == "今天天气很好，我们去公园，吧。", j.text)
    }

    // ── 挑声音 ──────────────────────────────────────────
    do {
        let ranked = VoiceOption.rank([
            VoiceOption(id: "com.apple.eloquence.zh-CN.Eddy", name: "Eddy", language: "zh-CN", quality: 1),
            VoiceOption(id: "com.apple.voice.super-compact.zh-CN.Tingting", name: "Tingting", language: "zh-CN", quality: 1),
            VoiceOption(id: "com.apple.voice.compact.zh-CN.Tingting", name: "Tingting", language: "zh-CN", quality: 1),
            VoiceOption(id: "com.apple.voice.premium.zh-CN.Lili", name: "Lili", language: "zh-CN", quality: 3),
            VoiceOption(id: "com.apple.voice.premium.zh-TW.Meijia", name: "Meijia", language: "zh-TW", quality: 3),
            VoiceOption(id: "com.apple.voice.enhanced.zh-HK.Sinji", name: "Sinji", language: "zh-HK", quality: 2),
            VoiceOption(id: "com.apple.voice.enhanced.zh-CN.Yu-shu", name: "Yu-shu", language: "zh-CN", quality: 2),
            VoiceOption(id: "com.apple.voice.premium.en-US.Zoe", name: "Zoe", language: "en-US", quality: 3),
        ])
        check("普通话在前、好的在前、同档里婷婷在 Eloquence 前、同名只留好的那份、粤语和英文不进",
              ranked.map(\.name) == ["Lili", "Yu-shu", "Tingting", "Eddy", "Meijia"]
                && ranked.first { $0.name == "Tingting" }?.id.contains(".compact.") == true,
              ranked.map(\.name).joined(separator: " > "))
        check("你挑过的还在就用它", VoiceOption.pick(ranked, preferred: "com.apple.eloquence.zh-CN.Eddy")?.name == "Eddy")
        check("挑过的不在了就用最好的", VoiceOption.pick(ranked, preferred: "gone")?.name == "Lili")
    }

    // ── 这台机器 ────────────────────────────────────────
    let voices = InterviewerVoice.installed(refresh: true)
    if let best = voices.first {
        out.append("· 中文声音 \(voices.count) 个：" + voices.prefix(4).map(\.label).joined(separator: " > ") + " …")
        out.append("· 最好的是 \(best.name)（\(best.qualityWord)）"
            + (best.quality < 2 ? "　只有标准音质 —— 系统里能免费下载更自然的" : ""))
        // 合成进内存（不出声），再转成引擎上那个播放节点的格式。走得通，外放时才能开口打断
        let rendered = await renderSilently("你好，我们先从自我介绍开始。", voiceId: best.id)
        check("合成进内存走得通（不出声）", rendered.frames > 0,
              rendered.frames > 0 ? "\(rendered.buffers) 块 · \(String(format: "%.1f", rendered.seconds)) 秒 · 原始格式 \(rendered.format)" : rendered.format)
    } else {
        out.append("· 这台机器上没有中文声音：面试官的话只出现在屏幕上")
    }
    let d = Dictation()
    out.append("· 本机中文听写：" + (d.unavailableReason().map { "用不了 —— " + $0.prefix(40) } ?? "可用") + " · \(d.authorization)")

    print((count.bad == 0 ? "VOICE-CHECK OK" : "VOICE-CHECK FAIL \(count.bad) 项") + "\n" + out.map { "  " + $0 }.joined(separator: "\n"))
    return count.bad == 0 ? 0 : 1
}

/// 合成一句到内存里，数一数吐了多少。不放、不写盘
@MainActor
private func renderSilently(_ text: String, voiceId: String) async -> (buffers: Int, frames: Int, seconds: Double, format: String) {
    let synth = AVSpeechSynthesizer()
    let u = AVSpeechUtterance(string: text)
    u.voice = AVSpeechSynthesisVoice(identifier: voiceId)
    final class Tally: @unchecked Sendable {
        var buffers = 0, frames = 0, rate = 0.0, format = "", converted = 0, ended = false
    }
    let tally = Tally()
    return await withCheckedContinuation { k in
        var resumed = false
        func finish() {
            guard !resumed else { return }
            resumed = true
            k.resume(returning: (tally.buffers, tally.converted,
                                 tally.rate > 0 ? Double(tally.frames) / tally.rate : 0, tally.format))
        }
        let conv = AVAudioConverterBox(to: Dictation.playFormat)
        synth.write(u) { buf in
            guard let pcm = buf as? AVAudioPCMBuffer else { return }
            if pcm.frameLength == 0 {
                Task { @MainActor in finish() }
                return
            }
            tally.buffers += 1
            tally.frames += Int(pcm.frameLength)
            tally.rate = pcm.format.sampleRate
            tally.format = "\(Int(pcm.format.sampleRate)) Hz · \(pcm.format.commonFormat == .pcmFormatInt16 ? "16 位整数" : "浮点")"
            tally.converted += conv.frames(pcm)
        }
        // 有的声音不吐结束标记 —— 等五秒就收
        Task { @MainActor in
            try? await Task.sleep(nanoseconds: 5_000_000_000)
            if tally.buffers == 0 { tally.format = "五秒内一块都没吐出来" }
            finish()
            _ = synth
        }
    }
}

/// 自检里转格式用。和 InterviewerVoice 里的是同一个做法，只数帧
private final class AVAudioConverterBox: @unchecked Sendable {
    private let target: AVAudioFormat
    private var conv: AVAudioConverter?
    init(to target: AVAudioFormat) { self.target = target }
    func frames(_ src: AVAudioPCMBuffer) -> Int {
        if conv == nil { conv = AVAudioConverter(from: src.format, to: target) }
        guard let conv,
              let out = AVAudioPCMBuffer(pcmFormat: target, frameCapacity:
                AVAudioFrameCount(Double(src.frameLength) * target.sampleRate / src.format.sampleRate) + 64)
        else { return 0 }
        var fed = false
        var err: NSError?
        _ = conv.convert(to: out, error: &err) { _, st in
            if fed { st.pointee = .noDataNow; return nil }
            fed = true
            st.pointee = .haveData
            return src
        }
        return Int(out.frameLength)
    }
}
