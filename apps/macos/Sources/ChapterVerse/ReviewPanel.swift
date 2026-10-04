import SwiftUI

/// 面经：逐题复盘 + 录音存档。
///
/// 这一屏是整个系统唯一真正的闭环所在：
/// **简历上一条主张 → 被追问 → 答不上来 → 标成准备不足 → 下次先练它、简历上标出来；真实面试没讲清的进复核清单，账本改不改由你定。**
///
/// 两条边界不是措辞问题：
///
/// - **判定由你填，不是模型判的。** 让模型判会同时产生两种错误：把你答得好的
///   判砸（一条讲得清的主张被标成准备不足），和把你糊弄过去的判过（那条主张带着「讲得清」留在简历上）。
///   后者更贵
/// - **模型不替你编经历。** 它给的是讲法建议，不是你说过的话 —— 靠版式隔离，
///   不靠提示词自觉：原话永远在前，建议永远单独一块
struct ReviewPanel: View {
    @ObservedObject var model: AppModel
    @State private var tab: Tab
    @State private var creating = false
    @State private var newKind = "real"
    @State private var newLabel = ""
    @State private var question = ""
    @State private var claimId = ""
    @State private var drafts: [String: String] = [:]

    /// 截图模式要能直接进录音那一栏 —— 两栏长得完全不一样
    init(model: AppModel, tab: Tab = .turns) {
        self.model = model
        _tab = State(initialValue: tab)
    }

    enum Tab: String, Hashable { case turns, recordings }

    private static let verdicts: [(String, String, String)] = [
        ("solid", "答得好", "追问也能答好"),
        ("shaky", "一般", "标记为待加强"),
        ("failed", "未答出", "标记为待加强；真实面试中的会进入经历要点的核对清单"),
        ("skipped", "跳过", "未问到或未作答"),
    ]
    private static let kinds = ["real": "真实面试", "mock": "模拟面试", "drill": "自测"]

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: D.between) {
                PanelHeader(title: "面试复盘", summary: summary) {
                    HStack(spacing: D.inline) {
                        Button("逐题复盘") { tab = .turns }
                            .controlSize(.small).disabled(tab == .turns)
                        Button("录音") {
                            tab = .recordings
                            Task { await model.loadRecordings() }
                        }
                        .controlSize(.small).disabled(tab == .recordings)
                        if tab == .turns {
                            Button("新建记录…") { creating = true }.controlSize(.small)
                        }
                    }
                }
                switch tab {
                case .turns:
                    if model.reviewId == nil { sessionList } else { openSession }
                case .recordings:
                    // 从录音提出来的面经存好之后，直接切到逐题复盘并选中那一场
                    RecordingsView(model: model) { id in
                        tab = .turns
                        Task { await model.openReview(id) }
                    }
                }
            }
            .panelSurface()
        }
        .background(D.paper)
        .paperSheet(isPresented: $creating) { newSessionSheet }
    }

    private var summary: String {
        if tab == .recordings {
            return "导入已有的面试录音。默认在本机转写，云端转写需逐次确认"
        }
        if let id = model.reviewId, let s = model.sessions.first(where: { $0.id == id }) {
            return "\(Self.kinds[s.kind.rawValue] ?? s.kind.rawValue)　\(s.startedAt.prefix(16).replacingOccurrences(of: "T", with: " "))"
        }
        return "\(model.sessions.count) 场面试"
    }

    // MARK: 场次列表

    @ViewBuilder private var sessionList: some View {
        if model.sessions.isEmpty {
            Empty(text: "暂无面试记录。面试结束后尽快新建记录，录入记得的题目。")
        } else {
            VStack(alignment: .leading, spacing: 0) {
                ForEach(model.sessions, id: \.id) { s in
                    LedgerRow(dense: true, leadWidth: 96) {
                        VStack(alignment: .leading, spacing: 1) {
                            Text(String(s.startedAt.prefix(10)))
                                .font(D.small).monospacedDigit().foregroundStyle(D.quiet)
                            Text(Self.kinds[s.kind.rawValue] ?? s.kind.rawValue)
                                .font(D.tiny)
                                // 真实面试和模拟不是一个后果，别长一样
                                .foregroundStyle(s.kind == .real ? D.vermilion : D.faint)
                        }
                    } content: {
                        HStack(alignment: .firstTextBaseline, spacing: D.inline) {
                            Text(s.label).font(D.small)
                            Text("\(Int(s.answered))/\(Int(s.turns)) 题")
                                .font(D.tiny).monospacedDigit().foregroundStyle(D.faint)
                            if s.failed > 0 {
                                StateWord(text: "未答出 \(Int(s.failed))", owed: true)
                            }
                            // 训练只改准备度，账本不动 —— 所以这里是墨字，不是「欠你判断」的朱
                            if s.readinessChanges > 0 {
                                Text("掌握程度变化 \(Int(s.readinessChanges)) 条").font(D.tiny).foregroundStyle(D.quiet)
                            }
                            Spacer(minLength: D.inline)
                            Button("打开") { Task { await model.openReview(s.id) } }
                                .controlSize(.small)
                        }
                    }
                    Divider().overlay(D.rule)
                }
            }
        }
    }

    // MARK: 打开的一场

    @ViewBuilder private var openSession: some View {
        VStack(alignment: .leading, spacing: D.between) {
            HStack(spacing: D.inline) {
                Button("返回") { model.closeReview() }.controlSize(.small)
                Spacer()
                Button(model.busy ? "正在分析…" : "AI 分析") { Task { await model.analyzeReview() } }
                    .controlSize(.small).disabled(model.busy)
                    .help("关联私有内容的题目仅使用允许私有内容的模型服务")
                Button("导出面经") { Task { await model.makeWriteup(publicOnly: false) } }
                    .controlSize(.small).disabled(model.busy)
                Button("导出公开版") { Task { await model.makeWriteup(publicOnly: true) } }
                    .controlSize(.small).disabled(model.busy)
                    .help("仅包含标记为公开的题目")
            }

            if !model.lastEffects.isEmpty { effects }
            if let w = model.writeup { writeupBox(w) }

            addTurnBox
            turnList

            // 这一段是这个面板存在的理由，放在最后当作收尾
            Prose(text: "自评由你填写，AI 不参与判定。",
                  font: D.tiny).foregroundStyle(D.faint)
        }
    }

    @ViewBuilder private var effects: some View {
        VStack(alignment: .leading, spacing: 2) {
            SectionHead(text: "掌握程度变化", count: model.lastEffects.count)
            ForEach(model.lastEffects.indices, id: \.self) { i in
                let e = model.lastEffects[i]
                Prose(text: "掌握程度：\(e.from) → \(e.to) · \(e.reason)", font: D.small)
                    .foregroundStyle(e.to == "solid" ? D.quiet : D.vermilion)
            }
            Text("经历要点未修改。真实面试中未答出的要点会进入核对清单。")
                .font(D.tiny).foregroundStyle(D.faint)
        }
    }

    @ViewBuilder private func writeupBox(_ w: SavedWriteup) -> some View {
        VStack(alignment: .leading, spacing: D.inline) {
            HStack(alignment: .firstTextBaseline, spacing: D.inline) {
                SectionHead(text: "已导出")
                Text("\(Int(w.included)) 轮"
                     + (w.excluded > 0 ? "，排除 \(Int(w.excluded)) 轮" : ""))
                    .font(D.small).foregroundStyle(D.quiet)
                Spacer()
                Button("在访达中显示") { model.openFile(w.file) }.controlSize(.small)
            }
            if w.maxVisibility != .public {
                // 人是真的会把面经发出去，而一份完整面经里混着雇主的架构细节
                Prose(text: "包含「\(w.maxVisibility.rawValue)」内容，请勿直接分享。如需分享，请将题目标记为公开后导出公开版。",
                      font: D.small).foregroundStyle(D.vermilion)
            }
            Prose(text: String(w.markdown.prefix(2000)), font: D.tiny).foregroundStyle(D.quiet)
        }
    }

    @ViewBuilder private var addTurnBox: some View {
        VStack(alignment: .leading, spacing: D.inline) {
            HStack(alignment: .firstTextBaseline) {
                SectionHead(text: "题目", count: model.turns.count)
                Spacer()
                if !model.turns.isEmpty {
                    Button("全部加入题库") { Task { await model.absorbSession() } }
                        .controlSize(.small).disabled(model.busy)
                }
            }
            // 面完一场记下来的题，以前就停在这一场里 —— 进不了复习队列，下次还是忘
            Text("真实面试题加入题库后为「已核实」，复习优先级更高。")
                .font(D.tiny).foregroundStyle(D.faint)

            HStack(spacing: D.inline) {
                TextField("面试题目", text: $question)
                    .textFieldStyle(.paper)
                Picker("", selection: $claimId) {
                    Text("不关联经历要点").tag("")
                    ForEach(model.drillClaims, id: \.claimId) { c in
                        Text(String(c.fact.prefix(30))).tag(c.claimId)
                    }
                }
                .labelsHidden().frame(width: 220)
                Button("添加") {
                    let q = question
                    let c = claimId
                    question = ""
                    Task { await model.addTurn(question: q, claimId: c.isEmpty ? nil : c) }
                }
                .disabled(question.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            }
            Text("关联经历要点后，作答结果会更新其掌握程度。回答默认为私密，可逐题标记为公开。")
                .font(D.tiny).foregroundStyle(D.faint)
        }
    }

    @ViewBuilder private var turnList: some View {
        if model.turns.isEmpty {
            Empty(text: "暂无题目。")
        } else {
            VStack(alignment: .leading, spacing: D.group) {
                ForEach(model.turns, id: \.id) { t in
                    turnRow(t)
                    Divider().overlay(D.rule)
                }
            }
        }
    }

    @ViewBuilder private func turnRow(_ t: TurnRow) -> some View {
        let isAbsorbed = model.absorbed.first { $0.turnId == t.id }?.questionId != nil
        VStack(alignment: .leading, spacing: D.inline) {
            HStack(alignment: .firstTextBaseline, spacing: D.inline) {
                Text("\(Int(t.seq)).").font(D.small).foregroundStyle(D.faint)
                Prose(text: t.question, font: D.bodyEmph)
                Spacer(minLength: D.inline)
                if let v = t.verdict {
                    StateWord(text: Self.verdicts.first { $0.0 == v.rawValue }?.1 ?? v.rawValue,
                              owed: v == .failed || v == .shaky)
                }
                if t.visibility != .public {
                    StateWord(text: t.visibility.rawValue, owed: true)
                }
            }
            if let fact = t.claimFact {
                Prose(text: "关联经历要点：\(fact)", font: D.tiny).foregroundStyle(D.faint)
            }

            TextEditor(text: Binding(
                get: { drafts[t.id] ?? t.answer ?? "" },
                set: { drafts[t.id] = $0 }))
                .font(D.body).frame(maxWidth: D.proseWidth, minHeight: 56)
                .overlay(RoundedRectangle(cornerRadius: 4).stroke(D.rule))

            HStack(spacing: D.inline) {
                ForEach(Self.verdicts, id: \.0) { v, label, hint in
                    Button(label) {
                        let a = drafts[t.id] ?? t.answer ?? ""
                        Task { await model.answerReviewTurn(t.id, answer: a, verdict: v) }
                    }
                    .controlSize(.small).help(hint)
                }
                Spacer()
                // 公开导出的唯一入口 —— 点这一下就是你在说「这段话里没有雇主内部信息」
                if t.publicReviewedAt != nil {
                    Button("已公开 ✓") { Task { await model.markPublic(t.id, false) } }
                        .controlSize(.small)
                } else {
                    Button("标记为公开") { Task { await model.markPublic(t.id, true) } }
                        .controlSize(.small)
                        .help("关联私有经历要点的题目不能公开")
                }
                if isAbsorbed {
                    StateWord(text: "已加入题库")
                } else {
                    Button("加入题库") { Task { await model.absorbReviewTurn(t.id) } }
                        .controlSize(.small)
                }
            }

            if let f = t.modelFeedback, !f.isEmpty {
                // 版式隔离：原话在前，建议单独一块，两周后回头看还分得清哪句是你说过的
                VStack(alignment: .leading, spacing: 2) {
                    Text("AI 建议").font(D.tiny).foregroundStyle(D.quiet)
                    Prose(text: Self.feedbackText(f), font: D.tiny).foregroundStyle(D.faint)
                }
            }
        }
    }

    /// `model_feedback` 存的是 JSON；旧数据可能是一段纯文本，不该因此渲染失败
    static func feedbackText(_ raw: String) -> String {
        guard let data = raw.data(using: .utf8),
              let o = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
        else { return raw }
        var parts: [String] = []
        if let missed = o["missed"] as? [String], !missed.isEmpty {
            parts.append("遗漏要点：\n" + missed.map { "· \($0)" }.joined(separator: "\n"))
        }
        if let better = o["better"] as? String, !better.isEmpty {
            parts.append("改进建议：\(better)")
        }
        if let f = o["followups"] as? [String], !f.isEmpty {
            parts.append("可能的追问：\n" + f.map { "· \($0)" }.joined(separator: "\n"))
        }
        return parts.isEmpty ? raw : parts.joined(separator: "\n\n")
    }

    // MARK: 记一场

    @ViewBuilder private var newSessionSheet: some View {
        VStack(alignment: .leading, spacing: D.group) {
            Text("新建面试记录").font(D.sectionTitle)
            Picker("类型", selection: $newKind) {
                Text("真实面试").tag("real")
                Text("模拟面试").tag("mock")
                Text("自测").tag("drill")
            }
            .pickerStyle(.segmented).frame(width: 300)
            TextField("名称（例：某某科技 · 后端一面）", text: $newLabel)
                .textFieldStyle(.paper)
            // 类型不是标签，它改变后果
            Prose(text: "真实面试中未答出的经历要点会进入核对清单；模拟面试只影响掌握程度。",
                  font: D.small).foregroundStyle(D.quiet)
            HStack {
                Spacer()
                Button("取消") { creating = false }
                Button("创建") {
                    let k = newKind
                    let l = newLabel
                    newLabel = ""
                    creating = false
                    Task { await model.startReview(kind: k, label: l) }
                }
                .buttonStyle(.ink)
                .disabled(newLabel.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            }
        }
        .padding(16)
        .frame(width: 560)
    }
}

/// 录音存档：导入与转写。
///
/// **这个工具不录音。** 录音交给你自己的录音笔或手机，这里只做之后的那一半：
/// 存档、转写、复盘。没有实时转写也没有实时提示 ——
/// 面试当下不该有一个正在解析你对话的东西在跑。
///
/// 转写默认本机。云端（2026-09-30 起）要你对某个接入点单独声明过，
/// 而且**每一份、每一次**都在这里再确认一遍，没有「不再提示」——
/// 录音里有面试官的声音，发出去是你替对方做的决定
struct RecordingsView: View {
    @ObservedObject var model: AppModel
    /// 从录音提出来的面经存好了，去看它
    var showSession: (String) -> Void = { _ in }
    @State private var extracting: RecordingRow?
    @State private var label = ""
    @State private var jobId = ""
    @State private var consent = false
    @State private var asking: CloudAsk?

    /// 要确认的那一次：哪份录音、发给哪个接入点
    struct CloudAsk: Identifiable {
        let id = UUID()
        let recording: RecordingRow
        let provider: ProviderView
    }

    var body: some View {
        VStack(alignment: .leading, spacing: D.between) {
            importBox
            list
            if let t = model.transcript { transcriptBox(t) }
        }
        .task {
            await model.loadRecordings()
            // 云端菜单要知道哪些接入点声明过可以处理录音
            if model.settings == nil { await model.loadSettings() }
        }
        .paperSheet(item: $extracting) { r in
            TranscriptSheet(model: model, recording: r, onSaved: showSession)
        }
        .alert(asking.map { "使用「\(name($0.provider))」转写？" } ?? "",
               isPresented: Binding(get: { asking != nil }, set: { if !$0 { asking = nil } }),
               presenting: asking) { a in
            Button("上传并转写") { Task { await model.transcribe(a.recording.id, cloud: a.provider) } }
            Button("取消", role: .cancel) {}
        } message: { a in
            Text("模型服务：\(name(a.provider))（\(a.provider.audioModel ?? "")）\n"
                 + "录音包含面试官的声音，将完整上传。")
        }
    }

    private func name(_ p: ProviderView) -> String { p.label.isEmpty ? p.id : p.label }

    /// 声明过「允许把面试录音发给它」、并且填了转写模型的接入点
    private var cloudTargets: [ProviderView] {
        (model.settings?.providers ?? []).filter {
            $0.acceptsRecordings == true && !($0.audioModel ?? "").isEmpty
        }
    }

    /// 本机引擎装没装、占多少地方，导入之前就说出来 —— 以前只有点了转写、失败了才知道。
    /// 系统识别的模型由系统管理，那一行就说「不占应用空间」：用户问的正是这个
    @ViewBuilder private var engineLine: some View {
        if let e = model.recEngine {
            VStack(alignment: .leading, spacing: 4) {
                if let l = e.label {
                    Text("本机转写：\(l)" + (e.space.map { " · \($0)" } ?? ""))
                        .font(D.tiny).foregroundStyle(D.quiet)
                    if !e.hint.isEmpty {
                        Prose(text: e.hint, font: D.tiny).foregroundStyle(D.faint)
                    }
                } else {
                    Prose(text: e.hint, font: D.tiny).foregroundStyle(D.vermilion)
                }
                if e.canInstallSystemModel {
                    // 下载是一次明确的动作：转写本身从不触发它
                    Button(model.installingModel ? "正在下载…" : "下载系统转写模型") {
                        Task { await model.installTranscribeModel() }
                    }
                    .controlSize(.small).disabled(model.installingModel)
                    .help("由系统下载和管理，不会上传录音")
                }
            }
        }
    }

    @ViewBuilder private var importBox: some View {
        VStack(alignment: .leading, spacing: D.inline) {
            SectionHead(text: "导入录音")
            HStack(spacing: D.inline) {
                TextField("名称（留空使用文件名）", text: $label)
                    .textFieldStyle(.paper).frame(maxWidth: 280)
                Picker("", selection: $jobId) {
                    Text("不关联岗位").tag("")
                    ForEach(model.jobs.prefix(60), id: \.jobId) { j in
                        Text("\(j.company) · \(j.title)").tag(j.jobId)
                    }
                }
                .labelsHidden().frame(width: 240)
            }

            // 每次都要点，刻意没有「记住我的选择」—— 每一场的对方都不一样
            Toggle(isOn: $consent) {
                Text("我已告知对方并获得录音同意。").font(D.small)
            }
            // 这一条必须说清楚：工具记下的是你的声明，不是对方的同意
            Prose(text: "部分地区要求录音须经双方同意。此处仅记录你的声明和时间。",
                  font: D.tiny).foregroundStyle(D.faint)

            HStack(spacing: D.inline) {
                Button(model.busy ? "正在导入…" : "选择文件…") {
                    let l = label
                    let j = jobId
                    label = ""
                    consent = false
                    Task { await model.importRecording(label: l, jobId: j.isEmpty ? nil : j) }
                }
                .buttonStyle(.ink).disabled(!consent || model.busy)
                Text("支持 m4a、mp3、WAV，不会修改原文件。")
                    .font(D.tiny).foregroundStyle(D.faint)
            }
            engineLine
        }
    }

    @ViewBuilder private var list: some View {
        if model.recordings.isEmpty {
            Empty(text: "暂无录音。")
        } else {
            VStack(alignment: .leading, spacing: 0) {
                SectionHead(text: "历史", count: model.recordings.count).padding(.bottom, D.inline)
                ForEach(model.recordings, id: \.id) { r in
                    LedgerRow(dense: true, leadWidth: 116) {
                        VStack(alignment: .leading, spacing: 1) {
                            Text(r.startedAt.prefix(10)).font(D.small).monospacedDigit()
                                .foregroundStyle(D.quiet)
                            Text(status(r)).font(D.tiny)
                                .foregroundStyle(owed(r) ? D.vermilion : D.faint)
                        }
                    } content: {
                        VStack(alignment: .leading, spacing: 2) {
                            HStack(alignment: .firstTextBaseline, spacing: D.inline) {
                                Text(r.label).font(D.small)
                                Text(r.durationSec > 0 ? dur(r.durationSec) : "时长未知")
                                    .font(D.tiny).monospacedDigit().foregroundStyle(D.faint)
                                Text(bytes(r.bytes)).font(D.tiny).monospacedDigit()
                                    .foregroundStyle(D.faint)
                                Spacer(minLength: D.inline)
                                buttons(r)
                            }
                            if let n = r.note, !n.isEmpty {
                                Prose(text: n, font: D.tiny).foregroundStyle(D.faint)
                            }
                        }
                    }
                    Divider().overlay(D.rule)
                }
                Text("音频默认 30 天后删除，录音记录和转写文本会保留。")
                    .font(D.tiny).foregroundStyle(D.faint).padding(.top, 4)
            }
        }
    }

    @ViewBuilder private func buttons(_ r: RecordingRow) -> some View {
        if r.fileExists && !r.needsConversion {
            Button(r.hasTranscript ? "重新转写" : "本机转写") {
                Task { await model.transcribe(r.id) }
            }
            .controlSize(.small).disabled(model.busy)
            Menu("云端转写…") {
                if cloudTargets.isEmpty {
                    Button("请先在设置中允许模型服务处理录音") {}.disabled(true)
                } else {
                    ForEach(cloudTargets, id: \.id) { p in
                        // 选中只是打开确认框，真正发出去要在确认框里再点一次
                        Button(name(p)) { asking = CloudAsk(recording: r, provider: p) }
                    }
                }
            }
            .controlSize(.small).fixedSize().disabled(model.busy)
        }
        if r.hasTranscript {
            Button("查看文本") { Task { await model.showTranscript(r.id) } }.controlSize(.small)
            Button("提取问答") { extracting = r }.controlSize(.small)
        }
        if r.fileExists {
            Button(r.keep ? "取消保留" : "永久保留") {
                Task { await model.setKeep(r.id, !r.keep) }
            }
            .controlSize(.small)
            Button("删除音频") { Task { await model.deleteAudio(r.id) } }.controlSize(.small)
        }
    }

    /// 四种状态不能互相冒充：已转写 / 可转写 / 格式读不了 / 音频已删
    private func status(_ r: RecordingRow) -> String {
        if !r.fileExists { return r.hasTranscript ? "音频已删除 · \(transcribed(r.transcribedVia))" : "音频已删除" }
        if r.hasTranscript { return transcribed(r.transcribedVia) }
        if r.needsConversion { return "格式无法识别" }
        if r.keep { return "永久保留" }
        return r.purgeAfter.map { "\($0.prefix(10)) 删除" } ?? "已存档"
    }

    private func owed(_ r: RecordingRow) -> Bool { r.fileExists && r.needsConversion }

    /// 「这段文字经过谁的手」要看得见。老记录没有这一栏，就只写「已转写」，不猜
    private func transcribed(_ via: String?) -> String {
        guard let via else { return "已转写" }
        guard via.hasPrefix("cloud:") else { return "已转写 · 本机" }
        let id = String(via.dropFirst("cloud:".count))
        let p = model.settings?.providers.first { $0.id == id }
        return "已转写 · 云端 \(p.map(name) ?? id)"
    }

    private func transcribedBy(_ via: String) -> String {
        if via.hasPrefix("cloud:") { return "云端转写" }
        return via == "apple-speech" ? "系统语音识别（本机）" : "本地模型转写"
    }

    private func dur(_ sec: Double) -> String {
        let s = Int(sec)
        return String(format: "%02d:%02d", s / 60, s % 60)
    }

    private func bytes(_ n: Double) -> String {
        n > 1_048_576 ? String(format: "%.1f MB", n / 1_048_576) : "\(Int(n / 1024)) KB"
    }

    @ViewBuilder private func transcriptBox(_ t: SavedTranscript) -> some View {
        VStack(alignment: .leading, spacing: D.inline) {
            HStack {
                SectionHead(text: "转写文本", count: t.segments.count)
                Spacer()
                Button("关闭") { model.transcript = nil }.controlSize(.small)
            }
            // 会有错字 —— 说清楚它是线索不是记录，以及是在哪转的
            Text("\(t.via.map(transcribedBy) ?? "自动转写")，可能存在错字，仅供复盘参考。")
                .font(D.tiny).foregroundStyle(D.faint)
            Prose(text: t.text, font: D.small).textSelection(.enabled)
        }
    }
}

extension RecordingRow: Identifiable {}
