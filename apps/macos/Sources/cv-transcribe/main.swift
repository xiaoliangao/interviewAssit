import AVFoundation
import Foundation
import Speech

// cv-transcribe —— 用 macOS 自带的本机语音识别转写一份录音文件（DESIGN §8.5）。
//
// ## 为什么是一个命令行工具，不是外壳的一条反向能力
//
// 转写是 core 的事：CLI 要能转，图形外壳要能转，而外壳在不在场不该决定
// 「这份录音能不能转」。做成 HostProtocol 的一条反向调用，等于让转写依赖外壳 ——
// 那十二条反向能力是外壳可替换性的分界线，不该为一个本来就能独立跑的东西再画一条。
// 所以它和 whisper-cli 同一个形状：core 起一个子进程，读它 stdout 上的结果。
//
// ## 为什么用系统的，不用自带模型
//
// whisper 要用户自己下 0.5–3GB 的模型。系统的识别模型由 macOS 管理（下载、更新、
// 清理都是系统的事），不占这个应用的空间，也不用另装任何程序。
//
// ## 三条后端，按这个顺序挑
//
// 1. SpeechTranscriber（macOS 26+）—— 为长音频（讲座、会议、对话）做的新模型。
//    中文要先由系统下载一份资源；没下就跳过，**不在转写时偷偷下**，下载只走 `install`
// 2. DictationTranscriber（macOS 26+）—— 系统听写用的那个模型，开过中文听写的机器上通常已经在
// 3. SFSpeechRecognizer + requiresOnDeviceRecognition（macOS 13+）—— 老接口，同样只在本机
//
// **三条都只在本机。** 没有任何一条会退回 Apple 的服务器：前两条本身就没有服务端模式；
// 第三条 requiresOnDeviceRecognition 是硬的，本机不支持时直接报错。
// 录音里有面试官的声音（nda），送出去是你替对方做的决定 —— 云端转写另有一条要逐次确认的路，
// 不归这个工具管，这里也不会去碰它。
//
// ## 输出约定（core 的 transcribe.ts 按这个解析）
//
// stdout 只有一行 JSON：成功是结果，失败是 `{"error":{"code","message"}}`。
// 进度和诊断走 stderr。退出码：0 成功；2 用法；3 系统资源没装；4 没有权限；
// 5 读不了这份音频；6 识别失败；7 这台机器的系统不支持。

let defaultLocale = "zh-CN"

// MARK: 输出

struct Segment: Encodable {
    let start: Double
    let end: Double
    let text: String
}

struct TranscribeOutput: Encodable {
    let backend: String
    let locale: String
    let segments: [Segment]
}

struct BackendStatus: Encodable {
    let id: String
    /// installed：现在就能用；downloadable：系统支持，资源还没下；downloading：系统正在下；
    /// unsupported：这台机器 / 这个语言没有；denied：没给语音识别权限
    let state: String
    let detail: String?
}

struct StatusOutput: Encodable {
    let macos: String
    let locale: String
    let backends: [BackendStatus]
    /// transcribe 不指定后端时会用哪一条。都不可用时是 nil
    let ready: String?
}

struct Failure: Error {
    let code: String
    let exit: Int32
    let message: String

    static func usage(_ m: String) -> Failure { .init(code: "usage", exit: 2, message: m) }
    static func assets(_ m: String) -> Failure { .init(code: "assets", exit: 3, message: m) }
    static func denied(_ m: String) -> Failure { .init(code: "denied", exit: 4, message: m) }
    static func audio(_ m: String) -> Failure { .init(code: "audio", exit: 5, message: m) }
    static func recognition(_ m: String) -> Failure { .init(code: "recognition", exit: 6, message: m) }
    static func unsupported(_ m: String) -> Failure { .init(code: "unsupported", exit: 7, message: m) }
}

func emit<T: Encodable>(_ value: T) {
    let enc = JSONEncoder()
    enc.outputFormatting = [.withoutEscapingSlashes]
    let data = (try? enc.encode(value)) ?? Data("{}".utf8)
    FileHandle.standardOutput.write(data)
    FileHandle.standardOutput.write(Data("\n".utf8))
}

func note(_ s: String) {
    FileHandle.standardError.write(Data("[cv-transcribe] \(s)\n".utf8))
}

func fail(_ f: Failure) -> Never {
    struct Body: Encodable { let code: String; let message: String }
    struct Wrap: Encodable { let error: Body }
    emit(Wrap(error: Body(code: f.code, message: f.message)))
    exit(f.exit)
}

// MARK: 参数

struct Args {
    var command = ""
    var file: String?
    var locale = defaultLocale
    var backend = "auto"
    var hints: [String] = []
}

func parseArgs(_ argv: [String]) throws -> Args {
    var a = Args()
    var it = argv.dropFirst().makeIterator()
    guard let cmd = it.next() else {
        throw Failure.usage("用法：cv-transcribe status|transcribe <文件>|install [--locale zh-CN] [--backend auto|speech|dictation|legacy] [--hint 词]…")
    }
    a.command = cmd
    while let x = it.next() {
        switch x {
        case "--locale": a.locale = it.next() ?? defaultLocale
        case "--backend": a.backend = it.next() ?? "auto"
        case "--hint": if let h = it.next(), !h.isEmpty { a.hints.append(h) }
        default:
            if x.hasPrefix("--") { throw Failure.usage("不认识的参数：\(x)") }
            a.file = x
        }
    }
    return a
}

// MARK: 后端：SpeechTranscriber / DictationTranscriber（macOS 26+）

@available(macOS 26, *)
enum Modern {
    static func speechModule(_ locale: Locale) -> SpeechTranscriber {
        // 不要 volatileResults：这里是整份文件转写，要的只是最终结果。
        // audioTimeRange 给每个词带上时间 —— 按句切段（Sentences）全靠它
        SpeechTranscriber(locale: locale, transcriptionOptions: [], reportingOptions: [],
                          attributeOptions: [.audioTimeRange])
    }

    static func dictationModule(_ locale: Locale) -> DictationTranscriber {
        // 听写模型默认不加标点，转出来是一整串字；面试复盘要按句读，所以要 punctuation
        DictationTranscriber(locale: locale, contentHints: [], transcriptionOptions: [.punctuation],
                             reportingOptions: [], attributeOptions: [.audioTimeRange])
    }

    static func state(_ status: AssetInventory.Status) -> String {
        switch status {
        case .installed: return "installed"
        case .downloading: return "downloading"
        case .supported: return "downloadable"
        default: return "unsupported"
        }
    }

    static func speechStatus(_ id: String) async -> (BackendStatus, Locale?) {
        guard SpeechTranscriber.isAvailable else {
            return (.init(id: "speech", state: "unsupported", detail: "这台机器上没有这个识别模型"), nil)
        }
        guard let loc = await SpeechTranscriber.supportedLocale(equivalentTo: Locale(identifier: id)) else {
            return (.init(id: "speech", state: "unsupported", detail: "不支持这个语言"), nil)
        }
        if await installed(SpeechTranscriber.installedLocales, loc) {
            return (.init(id: "speech", state: "installed", detail: nil), loc)
        }
        let st = await AssetInventory.status(forModules: [speechModule(loc)])
        return (.init(id: "speech", state: state(st), detail: nil), loc)
    }

    static func dictationStatus(_ id: String) async -> (BackendStatus, Locale?) {
        guard let loc = await DictationTranscriber.supportedLocale(equivalentTo: Locale(identifier: id)) else {
            return (.init(id: "dictation", state: "unsupported", detail: "不支持这个语言"), nil)
        }
        // 先看 installedLocales，再看资源状态。开过中文听写的机器上前者有 zh-CN、
        // 后者却报 supported（「可下载」）—— 实测照样能转（macOS 27，2026-10-04）。
        // 只信资源状态的话，这台机器会被说成「没装」，于是去指引一件已经做完的事
        if await installed(DictationTranscriber.installedLocales, loc) {
            return (.init(id: "dictation", state: "installed", detail: nil), loc)
        }
        let st = await AssetInventory.status(forModules: [dictationModule(loc)])
        return (.init(id: "dictation", state: state(st), detail: nil), loc)
    }

    static func installed(_ list: [Locale], _ loc: Locale) -> Bool {
        list.contains { $0.identifier(.bcp47) == loc.identifier(.bcp47) }
    }

    /// 把一份文件整段喂进去，按句子切段。
    ///
    /// 结果流和分析是两件并行的事：先开一个任务去收，再让分析器读文件，
    /// 否则 results 那边没人读，分析器会一直等着
    static func run<M: SpeechModule>(
        _ module: M, file: URL, hints: [String],
        parts: @escaping @Sendable (M.Result) -> (AttributedString, CMTimeRange)
    ) async throws -> [Segment] {
        let audio: AVAudioFile
        do { audio = try AVAudioFile(forReading: file) } catch {
            throw Failure.audio("读不了这份音频：\(error.localizedDescription)")
        }
        let analyzer = SpeechAnalyzer(modules: [module])
        if !hints.isEmpty {
            // 和 whisper 那句初始提示同一个用意：先告诉它哪些技术名词可能出现。
            // 只是偏置，不保证（合成语音的测试里 Redis 照样没认出来）
            let ctx = AnalysisContext()
            ctx.contextualStrings[.general] = hints
            try? await analyzer.setContext(ctx)
        }
        let collector = Task { () throws -> [Segment] in
            let cut = Sentences()
            for try await r in module.results {
                let (text, range) = parts(r)
                for run in text.runs {
                    let s = String(text[run.range].characters)
                    // 每个词都带自己的时间；万一哪个没带，就用整条结果的时间兜着
                    cut.feed(s, run.audioTimeRange ?? range)
                }
            }
            return cut.finish()
        }
        do {
            if let last = try await analyzer.analyzeSequence(from: audio) {
                try await analyzer.finalizeAndFinish(through: last)
            } else {
                await analyzer.cancelAndFinishNow()
            }
        } catch {
            collector.cancel()
            throw Failure.recognition("识别中途失败：\(error.localizedDescription)")
        }
        return try await collector.value
    }
}

/// 把逐词的结果并成句子。
///
/// 系统给的一条「结果」动辄二三十秒、横跨好几问好几答（实测一条结果从面试官的
/// 问题一直连到候选人答完），整条当一段的话，逐答分析拿时间戳定位等于没定位。
/// 所以按两样东西切：句末标点，和词与词之间超过一秒的停顿 —— 换人说话几乎总有这个停顿。
///
/// 标点的时间戳不可信：它常常带着**下一个词**的起点（「保证的」在 23.85 秒说完，
/// 后面那个「？」标在 25.68 秒）。所以标点只跟着当前这句走，不参与算停顿，也不推后段尾
final class Sentences {
    private var out: [Segment] = []
    private var buf = ""
    private var start = 0.0
    private var end = 0.0
    private let gap = 1.0
    /// 一段太长又一直没有句号时，在下一个逗号处断开 —— 不然一口气说两分钟就是一段
    private let soft = 30.0

    private static let stops: Set<Character> = ["。", "？", "！", "?", "!"]
    private static let commas: Set<Character> = ["，", ",", "、", "；", ";"]

    func feed(_ piece: String, _ range: CMTimeRange) {
        let s = piece.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !s.isEmpty else { return }
        let isPunct = s.unicodeScalars.allSatisfy { CharacterSet.punctuationCharacters.contains($0) }
        if isPunct {
            guard !buf.isEmpty else { return }   // 段首的标点（上一段已经收了）丢掉
            buf += s
        } else {
            let a = range.start.seconds.isFinite ? range.start.seconds : end
            let b = CMTimeRangeGetEnd(range).seconds.isFinite ? CMTimeRangeGetEnd(range).seconds : a
            if !buf.isEmpty, a - end >= gap { flush() }
            if buf.isEmpty { start = a }
            // 中文词之间不加空格；英文词（Redis gRPC）之间要
            if let l = buf.last, let f = s.first, l.isASCII, l.isLetter || l.isNumber, f.isASCII, f.isLetter { buf += " " }
            buf += s
            end = max(end, b)
        }
        // 老接口的标点粘在词尾上（「项目吧。」），所以看的是这一块的最后一个字，不是「这一块是不是标点」
        if let c = s.last, Self.stops.contains(c) { flush() }
        else if let c = s.last, Self.commas.contains(c), end - start >= soft { flush() }
    }

    func finish() -> [Segment] {
        flush()
        return out
    }

    private func flush() {
        var t = buf
        while let c = t.last, Self.commas.contains(c) { t.removeLast() }
        if !t.isEmpty { out.append(Segment(start: start, end: max(end, start), text: t)) }
        buf = ""
    }
}

// MARK: 后端：SFSpeechRecognizer（macOS 13+）

enum Legacy {
    static func authorization() -> SFSpeechRecognizerAuthorizationStatus {
        SFSpeechRecognizer.authorizationStatus()
    }

    static func status(_ id: String) -> BackendStatus {
        guard let r = SFSpeechRecognizer(locale: Locale(identifier: id)) else {
            return .init(id: "legacy", state: "unsupported", detail: "不支持这个语言")
        }
        guard r.supportsOnDeviceRecognition else {
            // 只有服务端识别的机器上这条路不存在 —— 不是「可以退回服务端」
            return .init(id: "legacy", state: "unsupported", detail: "这台机器上的中文听写还不能离线跑")
        }
        switch authorization() {
        case .denied, .restricted:
            return .init(id: "legacy", state: "denied", detail: "没有语音识别权限")
        default:
            return .init(id: "legacy", state: "installed", detail: nil)
        }
    }

    static func requestAccess() async -> Bool {
        if authorization() == .authorized { return true }
        let s = await withCheckedContinuation { (k: CheckedContinuation<SFSpeechRecognizerAuthorizationStatus, Never>) in
            SFSpeechRecognizer.requestAuthorization { k.resume(returning: $0) }
        }
        return s == .authorized
    }

    static func run(file: URL, locale id: String, hints: [String]) async throws -> [Segment] {
        guard let r = SFSpeechRecognizer(locale: Locale(identifier: id)) else {
            throw Failure.unsupported("系统的语音识别不支持这个语言")
        }
        guard r.supportsOnDeviceRecognition else {
            throw Failure.assets("这台机器上的中文听写还不能离线跑。去「系统设置 → 键盘 → 听写」把中文打开，等语言包下完再试。")
        }
        guard await requestAccess() else {
            throw Failure.denied("没有语音识别权限。去「系统设置 → 隐私与安全性 → 语音识别」把本应用打开。")
        }
        // 回调默认排在主队列上；命令行工具的主队列由 async main 驱动，这里换一条自己的队列更稳
        let q = OperationQueue()
        q.maxConcurrentOperationCount = 1
        r.queue = q

        let req = SFSpeechURLRecognitionRequest(url: file)
        // 整条链路的隐私前提：false 会把音频送去 Apple 的服务器
        req.requiresOnDeviceRecognition = true
        req.shouldReportPartialResults = false
        req.addsPunctuation = true
        req.taskHint = .dictation
        if !hints.isEmpty { req.contextualStrings = hints }

        return try await withCheckedThrowingContinuation { (k: CheckedContinuation<[Segment], Error>) in
            // 回调都在上面那条串行队列上，这两个变量不会被并发改
            var latest: SFSpeechRecognitionResult?
            var done = false
            _ = r.recognitionTask(with: req) { result, error in
                if done { return }
                if let result {
                    latest = result
                    if result.isFinal {
                        done = true
                        k.resume(returning: phrases(result.bestTranscription.segments))
                        return
                    }
                }
                if let error {
                    done = true
                    // 已经有结果之后的报错（常见的是「没有更多语音」）不算失败，留下已有的
                    if let latest { k.resume(returning: phrases(latest.bestTranscription.segments)) } else {
                        k.resume(throwing: Failure.recognition("识别失败：\(error.localizedDescription)"))
                    }
                }
            }
        }
    }

    /// 老接口的段是逐词的，和新接口一样并成句子
    static func phrases(_ segs: [SFTranscriptionSegment]) -> [Segment] {
        let cut = Sentences()
        for s in segs {
            cut.feed(s.substring, CMTimeRange(start: CMTime(seconds: s.timestamp, preferredTimescale: 1000),
                                              duration: CMTime(seconds: s.duration, preferredTimescale: 1000)))
        }
        return cut.finish()
    }
}

// MARK: 命令

func macOSVersion() -> String {
    let v = ProcessInfo.processInfo.operatingSystemVersion
    return "\(v.majorVersion).\(v.minorVersion)"
}

func status(_ a: Args) async -> StatusOutput {
    var list: [BackendStatus] = []
    if #available(macOS 26, *) {
        list.append(await Modern.speechStatus(a.locale).0)
        list.append(await Modern.dictationStatus(a.locale).0)
    } else {
        list.append(.init(id: "speech", state: "unsupported", detail: "要 macOS 26 或更新"))
        list.append(.init(id: "dictation", state: "unsupported", detail: "要 macOS 26 或更新"))
    }
    list.append(Legacy.status(a.locale))
    return StatusOutput(macos: macOSVersion(), locale: a.locale, backends: list,
                        ready: list.first { $0.state == "installed" }?.id)
}

func transcribe(_ a: Args) async throws -> TranscribeOutput {
    guard let path = a.file else { throw Failure.usage("要给一个音频文件") }
    let url = URL(fileURLWithPath: path)
    guard FileManager.default.isReadableFile(atPath: url.path) else {
        throw Failure.audio("找不到这份音频，或者没有读的权限")
    }
    let st = await status(a)
    let pick: String
    if a.backend == "auto" {
        guard let r = st.ready else {
            throw Failure.assets(installHint(st))
        }
        pick = r
    } else {
        guard let b = st.backends.first(where: { $0.id == a.backend }) else {
            throw Failure.usage("没有这个后端：\(a.backend)")
        }
        guard b.state == "installed" else { throw Failure.assets(installHint(st)) }
        pick = b.id
    }
    note("后端 \(pick) · \(a.locale)")

    var segs: [Segment] = []
    switch pick {
    case "speech":
        guard #available(macOS 26, *) else { throw Failure.unsupported("要 macOS 26 或更新") }
        guard let loc = await Modern.speechStatus(a.locale).1 else { throw Failure.unsupported("不支持这个语言") }
        segs = try await Modern.run(Modern.speechModule(loc), file: url, hints: a.hints) { ($0.text, $0.range) }
    case "dictation":
        guard #available(macOS 26, *) else { throw Failure.unsupported("要 macOS 26 或更新") }
        guard let loc = await Modern.dictationStatus(a.locale).1 else { throw Failure.unsupported("不支持这个语言") }
        segs = try await Modern.run(Modern.dictationModule(loc), file: url, hints: a.hints) { ($0.text, $0.range) }
    default:
        segs = try await Legacy.run(file: url, locale: a.locale, hints: a.hints)
    }
    return TranscribeOutput(backend: pick, locale: a.locale, segments: segs)
}

/// 都不可用时说清楚下一步。**这里没有「改用云端」这一项** —— 那不是本机的替代品
func installHint(_ st: StatusOutput) -> String {
    let speech = st.backends.first { $0.id == "speech" }
    let legacy = st.backends.first { $0.id == "legacy" }
    if speech?.state == "downloading" {
        return "系统正在下载中文转写模型，下完就能转写。"
    }
    if legacy?.state == "denied" {
        return "没有语音识别权限。去「系统设置 → 隐私与安全性 → 语音识别」把本应用打开。"
    }
    if speech?.state == "downloadable" {
        return "系统的中文转写模型还没下载。点「下载系统转写模型」让系统下下来（由系统管理，不占应用空间），"
            + "或者去「系统设置 → 键盘 → 听写」打开中文听写。"
    }
    return "这台机器上的系统语音识别不支持离线中文。去「系统设置 → 键盘 → 听写」打开中文听写并等语言包下完。"
}

/// 让系统把 SpeechTranscriber 的资源下下来。只在用户点了之后才跑 —— 转写本身从不触发下载
func install(_ a: Args) async throws {
    guard #available(macOS 26, *) else { throw Failure.unsupported("要 macOS 26 或更新") }
    let (st, loc) = await Modern.speechStatus(a.locale)
    guard let loc, st.state != "unsupported" else { throw Failure.unsupported("这台机器上的新识别模型不支持这个语言") }
    if st.state == "installed" { emit(["installed": true]); return }
    do {
        // 先替这个语言占一个名额：没占的语言，系统空间紧时可能把模型清掉。占不上不算失败
        _ = try? await AssetInventory.reserve(locale: loc)
        guard let req = try await AssetInventory.assetInstallationRequest(supporting: [Modern.speechModule(loc)]) else {
            emit(["installed": true])
            return
        }
        let watch = req.progress.observe(\.fractionCompleted) { p, _ in
            note(String(format: "下载 %.0f%%", p.fractionCompleted * 100))
        }
        defer { watch.invalidate() }
        try await req.downloadAndInstall()
    } catch let f as Failure {
        throw f
    } catch {
        throw Failure.assets("系统没能下载转写模型：\(error.localizedDescription)")
    }
    emit(["installed": true])
}

// MARK: 入口

do {
    let a = try parseArgs(CommandLine.arguments)
    switch a.command {
    case "status": emit(await status(a))
    case "transcribe": emit(try await transcribe(a))
    case "install": try await install(a)
    default: throw Failure.usage("不认识的命令：\(a.command)")
    }
} catch let f as Failure {
    fail(f)
} catch {
    fail(.recognition(error.localizedDescription))
}
