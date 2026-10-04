import Foundation

// 模拟面试的「对话」那一栏：他问 → 你答 → 停一会儿算说完 → 倒数几秒 → 交给他 → 他追问或换题。
//
// 这个文件只有逻辑，没有一行音频：麦克风在 Dictation.swift，面试官的嗓子在
// InterviewerVoice.swift，把两头接起来的是 MockVoice.swift。拆成这样是因为
// 「什么时候算说完」「什么时候能打断」「倒计时里接着说怎么办」这些判断，
// 真麦克风测不了第二遍 —— 写成纯逻辑之后 `--voice-check` 能拿合成的时间线一遍遍跑。

// MARK: - 设置

struct TalkSettings: Equatable {
    /// 说过一段之后，静多久算说完
    var endPause: Double = 1.8
    /// 说完到交给面试官之间那道倒计时。**这就是「确认」**：倒计时里接着说就继续听，
    /// 点一下就停下来改，走完了才交 —— 见 DESIGN §8.5.1
    var countdown: Double = 3
    /// 每块最多追几轮。0 = 只问计划里的题
    var followUps: Int = 3
    /// 允许开口打断他。真正生效还要回声消除被证实（或者你说了自己戴着耳机）
    var bargeIn: Bool = true
    /// 戴着耳机：面试官的声音进不了麦克风，没有回声消除也能开口打断
    var headphones: Bool = false
    /// AVSpeechUtterance.rate，0–1。面试官比默认慢一点更像真人
    var rate: Double = 0.48
    var voiceId: String?

    static let endPauseRange: ClosedRange<Double> = 1.0...4.0
    static let countdownRange: ClosedRange<Double> = 1.5...6.0
    static let rateRange: ClosedRange<Double> = 0.36...0.6

    /// 还没说几句时允许停下来想多久。刚开口就卡住的那几秒是在想，不是说完了
    var thinkPause: Double { max(endPause * 2.5, 4.5) }
}

// MARK: - 一句话

/// 面试官要说的一句。
struct TalkLine: Equatable {
    /// 这句话问的是哪一轮。收尾那句（「今天就到这儿」）没有
    var turnId: String?
    /// 念出来的。换题时前面带一句「好，下一个问题」
    var spoken: String
    /// 画在屏幕上的。过渡语不上屏 —— 它是语气，不是题
    var shown: String
    var basis: String?
    var isFollowUp = false
    var isClosing: Bool { turnId == nil }
}

enum TalkScript {
    /// 换题时的过渡。按题号轮着用 —— 每次都一模一样会让人一听就知道是机器
    static let moves = ["好。", "嗯，好的。", "行，我们换个问题。", "好，下一个问题。"]
    static func lead(for seq: Int) -> String { moves[abs(seq) % moves.count] }
    static let closing = "好，今天就到这儿。谢谢你。"
}

// MARK: - 有没有人在说话

/// 响度门。
///
/// 门槛跟着底噪走：VPIO 自带自动增益，安静的房间里底噪也会被抬起来，
/// 固定门槛下「一直有人在说话」，于是永远等不到说完。
struct VoiceGate {
    /// 绝对下限。再低就是风扇和键盘
    var floor: Float = 0.01
    private(set) var noise: Float = 0.004
    /// 人声要高出底噪几倍
    var ratio: Float = 2.5
    /// 打断要更响：回声消除剩下的那点残响不能算你在说话
    var loudFloor: Float = 0.03
    var loudRatio: Float = 4

    /// 喂一帧，返回这一帧算不算人声
    mutating func feed(_ rms: Float) -> Bool {
        let voiced = rms > max(floor, noise * ratio)
        // 往下跟得快、往上跟得慢；说话时几乎不跟 —— 不然说久了，门槛会被自己的声音抬上去
        let k: Float = rms < noise ? 0.2 : (voiced ? 0.0005 : 0.02)
        noise += (rms - noise) * k
        return voiced
    }

    func isLoud(_ rms: Float) -> Bool { rms > max(loudFloor, noise * loudRatio) }
}

// MARK: - 什么时候算说完

/// 端点判定：区分「停下来想」和「说完了」。
///
/// 三条规矩：
/// - **一个字都没有就永远不算说完。** 不交空话；没声音久了只提醒一次
/// - 说得还少（不到 8 个字、或者有声时间不到 1.2 秒）时，停顿门槛放宽到 `thinkPause` ——
///   「这个……」之后的沉默是在想
/// - 话尾是「然后」「就是」或者一个逗号，门槛再乘 1.7 —— 话没说完
struct Endpointer {
    /// `noisy` = 响度门一直说有声音，是靠「字不长了」判的说完。这时候倒计时里
    /// 再响也不能算你接着说 —— 那个声音本来就一直在（电视、旁边有人聊天），
    /// 按它退回去听，倒计时会被它来回打断，永远交不出去
    enum Decision: Equatable { case keep, done, noisy, nudge }

    let endPause: Double
    let thinkPause: Double
    var minChars = 8
    var minVoiced = 1.2
    /// 一段最长这么久。不是限制你，是防止忘了停之后麦克风一直开着
    var hardCap: Double = 360
    var nudgeAfter: Double = 25
    /// 文字停了这么久，就算响度门还说有声音也收尾 —— 持续的噪声（空调、音乐）被当成人声时的兜底
    var stuckGrace: Double = 4
    let start: Date

    private(set) var chars: Int
    private(set) var voiced: Double = 0
    private var tail: String
    private var lastVoice: Date?
    private var lastText: Date?
    private var prevVoice: Date?
    private var nudged = false

    /// `seed` 是这一轮之前已经定下来的字（编辑过、或者暂停前说的）。它算「已经说了」，
    /// 不算「刚刚还在说」
    init(_ s: TalkSettings, start: Date, seed: String = "") {
        endPause = s.endPause
        thinkPause = s.thinkPause
        self.start = start
        chars = seed.count
        tail = String(seed.suffix(6))
    }

    mutating func voice(at t: Date) {
        // 帧与帧之间的间隔累加成有声时长；隔太久的不算（那中间是静音）
        if let p = prevVoice {
            let gap = t.timeIntervalSince(p)
            if gap > 0 && gap < 0.2 { voiced += gap }
        }
        prevVoice = t
        lastVoice = t
    }

    mutating func text(_ full: String, at t: Date) {
        chars = full.count
        tail = String(full.suffix(6))
        lastText = t
    }

    mutating func decide(now: Date) -> Decision {
        let elapsed = now.timeIntervalSince(start)
        if chars == 0 {
            if lastVoice == nil, elapsed >= nudgeAfter, !nudged { nudged = true; return .nudge }
            return .keep
        }
        if elapsed >= hardCap { return .done }
        var need = (chars >= minChars || voiced >= minVoiced) ? endPause : thinkPause
        if Self.midThought(tail) { need *= 1.7 }
        let activity = max(lastVoice ?? start, lastText ?? start)
        if now.timeIntervalSince(activity) >= need { return .done }
        if now.timeIntervalSince(lastText ?? start) >= need + stuckGrace { return .noisy }
        return .keep
    }

    static let connectives = [
        "然后", "就是", "那个", "所以", "因为", "但是", "而且", "比如", "首先", "其次",
        "还有", "或者", "如果", "的话", "嗯", "呃", "额",
    ]

    /// 话尾像是没说完
    static func midThought(_ s: String) -> Bool {
        let t = s.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let last = t.last else { return false }
        if "。？！?!.".contains(last) { return false }
        if "，、：；,;:…—".contains(last) { return true }
        return connectives.contains { t.hasSuffix($0) }
    }
}

// MARK: - 识别器重来时把字接上

/// 系统听写的两个脾气：停顿久了，新结果会**从空开始**（只含停顿之后的话）；
/// 一个识别任务也会自己收工。两种情况下都不能把前面那段丢掉。
struct TranscriptJoiner {
    private(set) var parts: [String] = []
    private(set) var current = ""

    var text: String { Self.join(parts + [current]) }

    mutating func update(_ s: String) {
        if Self.isRestart(from: current, to: s) { parts.append(current) }
        current = s
    }

    /// 这个识别任务收工了。这一段收进来，下一段从空开始
    mutating func seal() {
        if !current.isEmpty { parts.append(current) }
        current = ""
    }

    mutating func reset() {
        parts = []
        current = ""
    }

    /// 新结果比旧的短了一半以上、而且开头对不上 —— 是重来，不是改字。
    /// 改字（「今天天汽」→「今天天气很好」）开头总是对得上的
    static func isRestart(from old: String, to new: String) -> Bool {
        guard old.count >= 4, !new.isEmpty, new.count * 2 <= old.count else { return false }
        return zip(old, new).prefix { $0 == $1 }.count < 2
    }

    static func join(_ xs: [String]) -> String {
        xs.filter { !$0.isEmpty }.reduce("") { acc, s in
            guard let l = acc.last else { return s }
            return acc + ("。？！，、；：,.?!;:".contains(l) ? "" : "，") + s
        }
    }
}

// MARK: - 对话本身

enum TalkPhase: Equatable {
    /// 还没开始
    case idle
    /// 面试官在说
    case speaking
    /// 在听你说
    case listening
    /// 你停下来了，倒计时里
    case settling
    /// 你停下来改字
    case editing
    /// 交出去了，等他想下一句
    case thinking
    case paused
    case finished
}

enum TalkEvent {
    case start(TalkLine, Date)
    /// 面试官这句说完了（自己说完的，不是被打断的）
    case spoke(Date)
    /// 点了「打断」
    case interrupt(Date)
    /// 麦克风一帧的响度
    case level(Float, Date)
    /// 这一段识别出来的全部文字（已经接好了）
    case heard(String, Date)
    case tick(Date)
    /// 不等倒计时，现在就交
    case commitNow
    case edit
    /// 改完了交
    case editDone(String)
    /// 改完了接着说
    case keepTalking(String, Date)
    case pause
    case resume(Date)
    /// 跳过这题。编辑中时带着框里的字
    case skip(String?)
    case end
    /// 交出去之后，下一句是什么。nil = 没有了
    case next(TalkLine?, Date)
    /// 没交出去（sidecar 出错）
    case failed
}

enum TalkEffect: Equatable {
    case say(String)
    case stopSaying
    /// 开一段识别。`preroll` = 把面试官说话那几秒攒下的最后半秒补在前面（打断时用）
    case listen(preroll: Bool, after: Double)
    case stopListening
    case openMic
    case closeMic
    /// 面试官说话时要不要攒预滚。只有允许开口打断时才攒
    case armBargeIn(Bool)
    case commit(turnId: String, text: String)
    case skip(turnId: String, text: String)
    case nudge
    case wrapUp
}

/// 对话的状态机。输入事件、输出要做的事，自己不碰任何硬件。
struct TalkMachine {
    var settings: TalkSettings
    /// 面试官的声音进不了麦克风：回声消除开起来了且声音走同一台引擎，或者你戴着耳机。
    /// **没证实就不让说话打断** —— 否则外放时他每说一句就把自己当成你在插话
    var echoSafe = false

    private(set) var phase: TalkPhase = .idle
    private(set) var line: TalkLine?
    /// 这一轮里已经定下来的字（编辑过、或者暂停前说的）
    private(set) var base = ""
    /// 正在说的这一段
    private(set) var live = ""
    private(set) var settleUntil: Date?

    private var settleLen = 0
    /// 这次倒计时是靠「字不长了」进来的（见 Endpointer.Decision.noisy）。只认多出来的字
    private var settleByText = false
    private var resumeTo: TalkPhase?
    /// 想的时候暂停了，回执先压在这儿。外层 nil = 还没到；内层 nil = 到了，说「没有下一句了」
    private var parked: TalkLine??
    private var gate = VoiceGate()
    private var ender: Endpointer
    private var listenFrom = Date.distantPast
    private var runStart: Date?
    private var lastOn: Date?

    /// 打断要连续响多久。一声咳嗽、一下键盘不算
    static let bargeHold = 0.25
    /// 倒计时里接着说要连续响多久才算「我还没说完」
    static let resumeHold = 0.3
    /// 面试官说完到开听之间留一点尾巴，房间里的余音不进第一句
    static let tail = 0.15

    init(settings: TalkSettings) {
        self.settings = settings
        ender = Endpointer(settings, start: .distantPast)
    }

    var text: String { TranscriptJoiner.join([base, live]) }
    var bargeInActive: Bool { echoSafe && settings.bargeIn }

    /// 倒计时还剩几秒。不在倒计时里是 nil
    func countdownLeft(now: Date) -> Double? {
        guard phase == .settling, let u = settleUntil else { return nil }
        return max(0, u.timeIntervalSince(now))
    }

    mutating func handle(_ e: TalkEvent) -> [TalkEffect] {
        switch e {
        case let .start(l, t):
            line = l
            base = ""
            live = ""
            resumeTo = nil
            parked = nil
            return speak(l, t)

        case let .spoke(t):
            guard phase == .speaking, let l = line else { return [] }
            if l.isClosing { return finish() }
            return listen(t, preroll: false, after: Self.tail)

        case let .interrupt(t):
            guard phase == .speaking, let l = line else { return [] }
            if l.isClosing { return [.stopSaying] + finish() }
            return [.stopSaying] + listen(t, preroll: false, after: 0)

        case let .level(rms, t):
            let voiced = gate.feed(rms)
            switch phase {
            case .speaking:
                guard bargeInActive, line?.isClosing == false else { return [] }
                if sustained(gate.isLoud(rms), at: t, for: Self.bargeHold) {
                    // 打断那一下本身就是在说话：预滚补上开头，端点也从「已经开口」算起
                    var fx: [TalkEffect] = [.stopSaying]
                    fx += listen(t, preroll: true, after: 0)
                    ender.voice(at: t)
                    return fx
                }
            case .listening:
                if voiced, t >= listenFrom { ender.voice(at: t) }
            case .settling:
                if voiced { ender.voice(at: t) }
                if !settleByText, sustained(voiced, at: t, for: Self.resumeHold) { unsettle() }
            default:
                break
            }
            return []

        case let .heard(s, t):
            switch phase {
            case .listening:
                if s != live {
                    live = s
                    ender.text(text, at: t)
                }
            case .settling:
                // 倒计时里识别器还会改字、补标点 —— 那不是你又开口了。多出两个字以上才算
                let grew = s.count >= settleLen + 2
                live = s
                if grew {
                    ender.text(text, at: t)
                    unsettle()
                }
            default:
                // 面试官说话时、你在改字时、在想的时候：听到的都不进答案
                break
            }
            return []

        case let .tick(t):
            switch phase {
            case .listening:
                let d = ender.decide(now: t)
                switch d {
                case .done, .noisy:
                    phase = .settling
                    settleUntil = t.addingTimeInterval(settings.countdown)
                    settleLen = live.count
                    settleByText = d == .noisy
                    runStart = nil
                case .nudge:
                    return [.nudge]
                case .keep:
                    break
                }
            case .settling:
                if let u = settleUntil, t >= u { return commit() }
            default:
                break
            }
            return []

        case .commitNow:
            guard phase == .listening || phase == .settling else { return [] }
            return commit()

        case .edit:
            guard phase == .listening || phase == .settling else { return [] }
            base = text
            live = ""
            settleUntil = nil
            phase = .editing
            return [.stopListening]

        case let .editDone(s):
            guard phase == .editing else { return [] }
            base = s.trimmingCharacters(in: .whitespacesAndNewlines)
            live = ""
            return commit()

        case let .keepTalking(s, t):
            guard phase == .editing else { return [] }
            base = s.trimmingCharacters(in: .whitespacesAndNewlines)
            live = ""
            return listen(t, preroll: false, after: 0)

        case .pause:
            switch phase {
            case .speaking:
                resumeTo = .speaking
                phase = .paused
                return [.stopSaying, .armBargeIn(false), .closeMic]
            case .listening, .settling:
                base = text
                live = ""
                settleUntil = nil
                resumeTo = .listening
                phase = .paused
                return [.stopListening, .closeMic]
            case .thinking, .editing:
                resumeTo = phase
                phase = .paused
                return [.closeMic]
            default:
                return []
            }

        case let .resume(t):
            guard phase == .paused, let to = resumeTo else { return [] }
            resumeTo = nil
            var fx: [TalkEffect] = [.openMic]
            switch to {
            case .speaking:
                // 从头再说一遍这句。被暂停截断的半句话，接着念反而听不懂
                if let l = line { fx += speak(l, t) }
            case .listening:
                fx += listen(t, preroll: false, after: 0)
            case .thinking:
                phase = .thinking
                if let p = parked {
                    parked = nil
                    fx += handle(.next(p, t))
                }
            default:
                phase = to
            }
            return fx

        case let .skip(draft):
            guard let id = line?.turnId,
                  [.speaking, .listening, .settling, .editing].contains(phase) else { return [] }
            let words = (phase == .editing ? (draft ?? base) : text)
                .trimmingCharacters(in: .whitespacesAndNewlines)
            phase = .thinking
            settleUntil = nil
            return [.stopSaying, .armBargeIn(false), .stopListening, .skip(turnId: id, text: words)]

        case .end:
            guard phase != .idle, phase != .finished else { return [] }
            return [.stopSaying, .stopListening] + finish()

        case let .next(l, t):
            if phase == .paused, resumeTo == .thinking {
                parked = .some(l)
                return []
            }
            guard phase == .thinking else { return [] }
            guard let l else { return finish() }
            line = l
            base = ""
            live = ""
            return speak(l, t)

        case .failed:
            // 这句话没交出去。摆回来让你改了再交 —— 字还在 base 里
            guard phase == .thinking else { return [] }
            phase = .editing
            return []
        }
    }

    // MARK: 内部

    private mutating func speak(_ l: TalkLine, _ t: Date) -> [TalkEffect] {
        phase = .speaking
        settleUntil = nil
        runStart = nil
        return [.armBargeIn(bargeInActive && !l.isClosing), .say(l.spoken)]
    }

    private mutating func listen(_ t: Date, preroll: Bool, after: Double) -> [TalkEffect] {
        phase = .listening
        settleUntil = nil
        runStart = nil
        live = ""
        listenFrom = t.addingTimeInterval(after)
        ender = Endpointer(settings, start: listenFrom, seed: base)
        return [.armBargeIn(false), .listen(preroll: preroll, after: after)]
    }

    private mutating func unsettle() {
        phase = .listening
        settleUntil = nil
        runStart = nil
    }

    /// 从不交一段空话
    private mutating func commit() -> [TalkEffect] {
        let words = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let id = line?.turnId, !words.isEmpty else { return [] }
        base = words
        live = ""
        settleUntil = nil
        phase = .thinking
        return [.stopListening, .commit(turnId: id, text: words)]
    }

    private mutating func finish() -> [TalkEffect] {
        phase = .finished
        settleUntil = nil
        resumeTo = nil
        return [.armBargeIn(false), .closeMic, .wrapUp]
    }

    /// 连续响了 `hold` 秒没有。两个字之间短于 0.15 秒的气口不算断
    private mutating func sustained(_ on: Bool, at t: Date, for hold: Double) -> Bool {
        if on {
            if runStart == nil { runStart = t }
            lastOn = t
            return t.timeIntervalSince(runStart ?? t) >= hold
        }
        if let l = lastOn, t.timeIntervalSince(l) > 0.15 { runStart = nil }
        return false
    }
}

// MARK: - 挑声音

/// 一个装在这台机器上的中文声音。从 AVSpeechSynthesisVoice 抄出来的纯数据 ——
/// 排序规则单独拿出来才测得了
struct VoiceOption: Equatable, Identifiable {
    let id: String
    let name: String
    let language: String
    /// 1 标准 / 2 增强 / 3 高品质（AVSpeechSynthesisVoiceQuality 的原值）
    let quality: Int

    var qualityWord: String { quality >= 3 ? "高品质" : quality == 2 ? "增强" : "标准" }

    /// 下拉里那一行。台湾普通话标出来 —— 同名的声音两边都有一个
    var label: String { name + "（" + (language == "zh-TW" ? "台湾 · " : "") + qualityWord + "）" }

    /// 普通话优先：面试官念的是简体题面，大陆的读法。粤语（zh-HK）不进 ——
    /// 它念得出这些字，但那不是普通话面试
    static func languageRank(_ l: String) -> Int? {
        switch l {
        case "zh-CN": return 0
        case "zh-TW": return 1
        default: return nil
        }
    }

    /// 同一档音质里还分好坏：Eloquence 那一族（Eddy、Flo、Grandma……）是老式合成，
    /// 一听就是机器；super-compact 是压得最狠的那份。系统给它们的 quality 和婷婷一样是「标准」，
    /// 只按 quality 排的话，字母序会把 Eddy 排到婷婷前面（踩过）
    static func familyRank(_ id: String) -> Int {
        if id.contains(".eloquence.") { return 2 }
        if id.contains(".super-compact.") { return 1 }
        return 0
    }

    static func rank(_ xs: [VoiceOption]) -> [VoiceOption] {
        let sorted = xs.filter { languageRank($0.language) != nil }.sorted {
            let a = languageRank($0.language)!, b = languageRank($1.language)!
            if a != b { return a < b }
            if $0.quality != $1.quality { return $0.quality > $1.quality }
            let fa = familyRank($0.id), fb = familyRank($1.id)
            if fa != fb { return fa < fb }
            return $0.name < $1.name
        }
        // 同一个声音装了两份（compact 和 super-compact）时下拉里只留好的那份
        var seen = Set<String>()
        return sorted.filter { seen.insert($0.language + "/" + $0.name).inserted }
    }

    /// 你挑过的那个还在就用它，否则用排第一的
    static func pick(_ ranked: [VoiceOption], preferred: String?) -> VoiceOption? {
        if let p = preferred, let v = ranked.first(where: { $0.id == p }) { return v }
        return ranked.first
    }
}
