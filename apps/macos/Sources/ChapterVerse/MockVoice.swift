import AppKit
import SwiftUI

/// 模拟面试的两种答法。对话是默认；打字是退路 —— 麦克风权限没给、
/// 本机听写用不了、或者你就在图书馆里
enum TalkMode: String {
    case talk, type
}

/// 系统设置里那几个和这件事有关的地方。按钮直接打开，文案里不写路径
enum SettingsPane {
    case microphone, speech, dictation, voices

    var url: URL? {
        switch self {
        case .microphone: return URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone")
        case .speech: return URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_SpeechRecognition")
        case .dictation: return URL(string: "x-apple.systempreferences:com.apple.preference.keyboard?Dictation")
        case .voices: return URL(string: "x-apple.systempreferences:com.apple.preference.universalaccess?SpeakableItems")
        }
    }

    func open() { if let url { NSWorkspace.shared.open(url) } }
}

/// 把对话的状态机（Talk.swift）接到麦克风、面试官的嗓子和 sidecar 上。
///
/// 状态机只说「该做什么」，这里去做；做完的结果（说完了、听见了、交上去了）
/// 再变成事件喂回去。界面只读这里 @Published 的东西。
@MainActor
final class MockVoice: ObservableObject {
    @Published var mode: TalkMode {
        didSet {
            guard mode != oldValue else { return }
            store.set(mode.rawValue, forKey: Keys.mode)
            // 说到一半换成打字：这段话挪进答案框，别跟着对话一起丢掉
            let pending = machine.text.trimmingCharacters(in: .whitespacesAndNewlines)
            if oldValue == .talk, !pending.isEmpty, let model,
               model.mockAnswer.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                model.mockAnswer = pending
            }
            reset()
        }
    }
    @Published var settings: TalkSettings {
        didSet {
            guard settings != oldValue else { return }
            saveSettings()
            machine.settings = settings
            refreshBargeIn()
        }
    }

    @Published private(set) var phase: TalkPhase = .idle
    @Published private(set) var line: TalkLine?
    /// 你这一轮说的（逐字回显，已经接好）
    @Published private(set) var heard = ""
    /// 倒计时还剩几秒
    @Published private(set) var countdownLeft: Double?
    /// 停下来改字时框里的字
    @Published var draft = ""
    /// 用不了 / 出岔子。一句人话，上朱
    @Published var note: String?
    /// note 对应系统设置里的哪一处。有就给一个「打开系统设置」
    @Published var notePane: SettingsPane?
    /// 灰字提示：这一场追问不可用、一直没听见你说话
    @Published var hint: String?
    /// 开口打断真的开着（回声消除证实了，或者你戴着耳机）
    @Published private(set) var bargeIn = false
    @Published private(set) var thinkingSince: Date?
    @Published private(set) var voices: [VoiceOption] = []
    /// 打字模式里的「开口说」
    @Published private(set) var dictating = false
    /// 「声音与节奏」展开着没有。放在这里而不是视图的 @State：`--shot` 要能把它摆开
    @Published var tuningOpen = false

    weak var model: AppModel?
    let mic = Dictation()
    let mouth = InterviewerVoice()

    private var machine: TalkMachine
    private var ticker: Timer?
    private var sayGen = 0
    private var listenGen = 0
    /// 这一场追问走不通的原因（没配模型 / 敏感级够不着）。有了就不再每块去问一遍
    private var followUpsOff: String?
    private var unrouted = false
    private var lastReroute = Date.distantPast
    private var dictGate = VoiceGate()
    private var dictEnder: Endpointer?
    private var dictText = ""
    private let store = UserDefaults.standard

    private enum Keys {
        static let mode = "mock.talk.mode"
        static let endPause = "mock.talk.endPause"
        static let countdown = "mock.talk.countdown"
        static let followUps = "mock.talk.followUps"
        static let bargeIn = "mock.talk.bargeIn"
        static let headphones = "mock.talk.headphones"
        static let rate = "mock.talk.rate"
        static let voice = "mock.talk.voice"
    }

    init(model: AppModel?) {
        self.model = model
        let d = UserDefaults.standard
        var s = TalkSettings()
        if d.object(forKey: Keys.endPause) != nil {
            s.endPause = min(max(d.double(forKey: Keys.endPause), TalkSettings.endPauseRange.lowerBound),
                             TalkSettings.endPauseRange.upperBound)
        }
        if d.object(forKey: Keys.countdown) != nil {
            s.countdown = min(max(d.double(forKey: Keys.countdown), TalkSettings.countdownRange.lowerBound),
                              TalkSettings.countdownRange.upperBound)
        }
        if d.object(forKey: Keys.followUps) != nil { s.followUps = min(max(d.integer(forKey: Keys.followUps), 0), 3) }
        if d.object(forKey: Keys.bargeIn) != nil { s.bargeIn = d.bool(forKey: Keys.bargeIn) }
        s.headphones = d.bool(forKey: Keys.headphones)
        if d.object(forKey: Keys.rate) != nil {
            s.rate = min(max(d.double(forKey: Keys.rate), TalkSettings.rateRange.lowerBound), TalkSettings.rateRange.upperBound)
        }
        s.voiceId = d.string(forKey: Keys.voice)
        settings = s
        mode = TalkMode(rawValue: d.string(forKey: Keys.mode) ?? "") ?? .talk
        machine = TalkMachine(settings: s)

        mic.onLevel = { [weak self] rms in self?.level(rms) }
        mic.onText = { [weak self] s in self?.text(s) }
        mic.onTrouble = { [weak self] why in self?.trouble(why) }
        mic.onRouteChange = { [weak self] in self?.reroute() }
        mouth.onUnrouted = { [weak self] in self?.unroutedNow() }
    }

    private func saveSettings() {
        store.set(settings.endPause, forKey: Keys.endPause)
        store.set(settings.countdown, forKey: Keys.countdown)
        store.set(settings.followUps, forKey: Keys.followUps)
        store.set(settings.bargeIn, forKey: Keys.bargeIn)
        store.set(settings.headphones, forKey: Keys.headphones)
        store.set(settings.rate, forKey: Keys.rate)
        store.set(settings.voiceId, forKey: Keys.voice)
    }

    // MARK: 给界面看的

    var active: Bool { ![.idle, .finished].contains(phase) }

    /// 这一场在用的那个声音
    var voice: VoiceOption? { VoiceOption.pick(voices, preferred: settings.voiceId) }

    func refreshVoices() {
        voices = InterviewerVoice.installed(refresh: true)
    }

    // MARK: 对话

    func start() async {
        guard let model, model.session != nil, let t = model.pendingTurn, !active else { return }
        note = nil
        notePane = nil
        hint = nil
        if voices.isEmpty { refreshVoices() }
        // 先问「这台机器能不能离线听中文」，再要权限 —— 前者不弹框，答案是「不能」时
        // 就不该先弹两个权限框再告诉人这件事做不成
        if let why = mic.unavailableReason() { note = why; notePane = .dictation; return }
        if let why = await mic.requestAccess() {
            note = why
            notePane = why.contains("麦克风") ? .microphone : .speech
            return
        }
        if let why = mic.open() { note = why; return }
        machine = TalkMachine(settings: settings)
        unrouted = false
        followUpsOff = nil
        refreshBargeIn()
        model.mockWrapUp = false
        startTicker()
        apply(machine.handle(.start(line(for: t, lead: false), Date())))
    }

    func interrupt() { apply(machine.handle(.interrupt(Date()))) }
    func commitNow() { apply(machine.handle(.commitNow)) }

    func edit() {
        apply(machine.handle(.edit))
        if phase == .editing { draft = machine.base }
    }

    func editDone() { apply(machine.handle(.editDone(draft))) }
    func keepTalking() { apply(machine.handle(.keepTalking(draft, Date()))) }
    func pause() { apply(machine.handle(.pause)) }

    func resume() {
        // 先把麦克风开起来。开不起来就还停着，原因写在 note 里 —— 不让状态机以为自己在听
        if let why = mic.open() { note = why; return }
        note = nil
        notePane = nil
        refreshBargeIn()
        apply(machine.handle(.resume(Date())))
    }

    func skip() { apply(machine.handle(.skip(phase == .editing ? draft : nil))) }

    func end() {
        if phase == .idle {
            model?.mockWrapUp = true
            return
        }
        apply(machine.handle(.end))
    }

    /// 换一场、关掉这一场、换答法：全停，回到没开始
    func reset() {
        sayGen += 1
        listenGen += 1
        mouth.stop()
        mic.close()
        stopTicker()
        machine = TalkMachine(settings: settings)
        dictating = false
        dictEnder = nil
        dictText = ""
        note = nil
        notePane = nil
        hint = nil
        draft = ""
        publish()
    }

    /// 离开这个面板时。对话不该在你看不见的地方接着听
    func pauseIfActive() {
        if dictating { stopDictation() }
        if [.speaking, .listening, .settling, .thinking, .editing].contains(machine.phase) {
            apply(machine.handle(.pause))
        }
    }

    // MARK: 打字模式里的念和听

    func speakOnce(_ text: String) {
        if voices.isEmpty { refreshVoices() }
        mouth.say(text, settings: settings, through: nil) { _ in }
    }

    /// 全停：念的停，听的也停。「停」只停一半会让人以为麦克风已经关了
    func hush() {
        mouth.stop()
        if dictating { stopDictation() }
    }

    func toggleDictation() async {
        if dictating { stopDictation(); return }
        note = nil
        notePane = nil
        if let why = mic.unavailableReason() { note = why; notePane = .dictation; return }
        if let why = await mic.requestAccess() {
            note = why
            notePane = why.contains("麦克风") ? .microphone : .speech
            return
        }
        if let why = mic.open() { note = why; return }
        dictGate = VoiceGate()
        dictText = ""
        heard = ""
        dictEnder = Endpointer(settings, start: Date())
        dictating = true
        mic.beginSegment(preroll: false)
        startTicker()
    }

    /// 收尾。说的话**追加**进答案框，不覆盖 —— 你可能先打了一段再补一句；
    /// 也不自动交：打字模式里交不交、什么时候交，归你
    func stopDictation() {
        let t = dictText.trimmingCharacters(in: .whitespacesAndNewlines)
        dictating = false
        dictEnder = nil
        dictText = ""
        heard = ""
        mic.close()
        stopTicker()
        guard !t.isEmpty, let model else { return }
        if model.mockAnswer.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            model.mockAnswer = t
        } else {
            model.mockAnswer += "\n" + t
        }
    }

    // MARK: 硬件回来的事

    private func level(_ rms: Float) {
        let now = Date()
        if dictating {
            if dictGate.feed(rms) { dictEnder?.voice(at: now) }
            return
        }
        apply(machine.handle(.level(rms, now)))
    }

    private func text(_ s: String) {
        if dictating {
            dictText = s
            heard = s
            dictEnder?.text(s, at: Date())
            return
        }
        apply(machine.handle(.heard(s, Date())))
    }

    private func trouble(_ why: String) {
        note = why
        if dictating { stopDictation(); return }
        apply(machine.handle(.pause))
    }

    /// 插拔耳机、换了输入：引擎已经停了。等于自动暂停再继续 —— 说到一半的那句从头再说
    private func reroute() {
        guard Date().timeIntervalSince(lastReroute) > 3 else { return }
        lastReroute = Date()
        if dictating { stopDictation(); return }
        guard [.speaking, .listening, .settling, .thinking, .editing].contains(machine.phase) else { return }
        apply(machine.handle(.pause))
        resume()
    }

    private func unroutedNow() {
        unrouted = true
        mic.collectPreroll = false
        refreshBargeIn()
        if !settings.headphones {
            hint = "这台机器上面试官的声音只能直接放，回声消除够不着它 —— 他说话时要打断，点「打断」或按回车。戴耳机的话在设置里勾上，就能开口打断。"
        }
    }

    private func refreshBargeIn() {
        machine.echoSafe = settings.headphones || (mic.echoCancelled && !unrouted)
        bargeIn = machine.bargeInActive
    }

    // MARK: 状态机要做的事

    private func apply(_ fx: [TalkEffect]) {
        for e in fx {
            switch e {
            case .say(let text):
                say(text)
            case .stopSaying:
                sayGen += 1
                mouth.stop()
            case let .listen(preroll, after):
                listenGen += 1
                let g = listenGen
                if after <= 0 {
                    mic.beginSegment(preroll: preroll)
                } else {
                    Task { @MainActor [weak self] in
                        try? await Task.sleep(nanoseconds: UInt64(after * 1_000_000_000))
                        guard let self, self.listenGen == g, self.machine.phase == .listening else { return }
                        self.mic.beginSegment(preroll: preroll)
                    }
                }
            case .stopListening:
                listenGen += 1
                mic.endSegment()
            case .openMic:
                // resume() 已经先开过了；走到这里还没开，说明是别的路进来的
                if !mic.isOpen, let why = mic.open() { note = why }
                refreshBargeIn()
            case .closeMic:
                listenGen += 1
                mic.close()
            case .armBargeIn(let on):
                mic.collectPreroll = on && machine.bargeInActive
            case let .commit(id, text):
                Task { await self.commit(id, text) }
            case let .skip(id, text):
                Task { await self.skipTurn(id, text) }
            case .nudge:
                hint = "一直没听见你说话。麦克风是不是离得太远，或者被别的应用占着？"
            case .wrapUp:
                wrapUp()
            }
        }
        publish()
    }

    private func say(_ text: String) {
        sayGen += 1
        let g = sayGen
        mouth.say(text, settings: settings, through: mic.isOpen ? mic : nil) { [weak self] _ in
            guard let self, self.sayGen == g else { return }
            self.apply(self.machine.handle(.spoke(Date())))
        }
    }

    /// 交给面试官。追得出来就追，追不出来按计划问下一题；最后一题之后说一句收尾
    private func commit(_ id: String, _ text: String) async {
        guard let model, let sid = model.session?.id else { return }
        do {
            let limit = followUpsOff == nil ? settings.followUps : 0
            let step = try await model.client.mockReply(.init(turnId: id, answer: text, limit: Double(limit)))
            switch step.stopKind {
            case .no_route?:
                followUpsOff = step.stopReason
                hint = "这一场只问计划里的题，不追问：" + (step.stopReason ?? "")
            case .failed?:
                hint = step.stopReason
            default:
                break
            }
            model.turns = try await model.client.ivTurns(sid)
            let next: TalkLine
            if let f = step.followUp {
                next = TalkLine(turnId: f.turnId, spoken: f.question, shown: f.question,
                                basis: f.basis, isFollowUp: true)
            } else if let t = model.pendingTurn {
                next = line(for: t, lead: true)
            } else {
                next = closingLine
            }
            apply(machine.handle(.next(next, Date())))
        } catch {
            failed(error.localizedDescription)
        }
    }

    /// 跳过这题。说了一半的照样存下（收尾时你决定怎么评）；一个字没说就记成「跳过」
    private func skipTurn(_ id: String, _ text: String) async {
        guard let model, let sid = model.session?.id else { return }
        do {
            if text.isEmpty {
                _ = try await model.client.ivAnswer(.init(turnId: id, answer: "", verdict: "skipped"))
            } else {
                _ = try await model.client.mockSaveAnswer(.init(turnId: id, answer: text))
            }
            model.turns = try await model.client.ivTurns(sid)
            let next = model.pendingTurn.map { line(for: $0, lead: true) } ?? closingLine
            apply(machine.handle(.next(next, Date())))
        } catch {
            failed(error.localizedDescription)
        }
    }

    private func failed(_ why: String) {
        note = "这句没交出去：\(why)。改一下再交，或者直接再交一次。"
        apply(machine.handle(.failed))
        draft = machine.base
    }

    private func wrapUp() {
        stopTicker()
        mic.close()
        guard let model else { return }
        model.mockWrapUp = true
        Task {
            await model.loadSessions()
            if let sid = model.session?.id, let t = try? await model.client.ivTurns(sid) { model.turns = t }
        }
    }

    private func line(for t: TurnRow, lead: Bool) -> TalkLine {
        TalkLine(turnId: t.id,
                 spoken: (lead ? TalkScript.lead(for: Int(t.seq)) : "") + t.question,
                 shown: t.question, basis: t.questionBasis, isFollowUp: t.parentTurnId != nil)
    }

    private var closingLine: TalkLine { TalkLine(turnId: nil, spoken: TalkScript.closing, shown: TalkScript.closing) }

    // MARK: 节拍

    private func startTicker() {
        ticker?.invalidate()
        let t = Timer(timeInterval: 0.1, repeats: true) { [weak self] _ in
            Task { @MainActor [weak self] in self?.tick() }
        }
        RunLoop.main.add(t, forMode: .common)
        ticker = t
    }

    private func stopTicker() {
        ticker?.invalidate()
        ticker = nil
    }

    private func tick() {
        mouth.tick()
        let now = Date()
        if dictating {
            let d = dictEnder?.decide(now: now)
            if d == .done || d == .noisy { stopDictation() }
            return
        }
        apply(machine.handle(.tick(now)))
    }

    private func publish() {
        if phase != machine.phase { phase = machine.phase }
        if line != machine.line { line = machine.line }
        let t = machine.text
        if heard != t { heard = t }
        let left = machine.countdownLeft(now: Date())
        if countdownLeft != left { countdownLeft = left }
        if phase == .thinking {
            if thinkingSince == nil { thinkingSince = Date() }
        } else if thinkingSince != nil {
            thinkingSince = nil
        }
    }

    // MARK: 自检拍图用

    /// `--shot` 拍不到真对话（不开麦），所以直接把画面摆成某一刻的样子。
    /// 字是写死的示例，不进库、不碰麦克风
    func stage(_ p: String) {
        guard let t = model?.pendingTurn else { return }
        mode = .talk
        if voices.isEmpty { refreshVoices() }
        let l = line(for: t, lead: false)
        let sample = "（示例）我现在大三，做过两个后端项目。一个是校园二手交易平台，我负责订单和库存这一块，"
            + "当时遇到过超卖的问题，后来用 Redis 加 Lua 脚本做了预扣减"
        bargeIn = true
        switch p {
        case "speaking": phase = .speaking; line = l
        case "listening": phase = .listening; line = l; heard = sample
        case "settling": phase = .settling; line = l; heard = sample + "。"; countdownLeft = 1.8
        case "thinking": phase = .thinking; line = l; heard = sample + "。"; thinkingSince = Date().addingTimeInterval(-4)
        case "editing": phase = .editing; line = l; draft = sample + "。"
        case "paused": phase = .paused; line = l; heard = sample
        case "tuning": tuningOpen = true
        default: break
        }
    }
}
