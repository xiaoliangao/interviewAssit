import SwiftUI

/// 模拟面试：出题 → 逐题作答 → 自评 → 错题回流。
///
/// **每道题都要说清为什么问这一道。** 一套问不出所以然的题和一个随机题库没区别；
/// 而这套题的价值恰恰在于它是从你这份简历、这个岗位、这条主张推出来的。
///
/// **自评只降准备度，不改历史责任。** 答不上来说明你现在讲不清，不说明你没做过。
/// 这是这个系统唯一的反向边，方向只有一个：readiness ↓，账本里的
/// `responsibility_level` 一个字都不动。
///
/// 两种答法（2026-10-04）：**对话**是默认 —— 他开口问、你直接说、停一会儿算说完、
/// 倒数几秒交给他、他接着追问，全程不用点；自评留到一场结束后逐块给。
/// **打字**是退路，一来一回都是你点，自评当场给。
struct MockPanel: View {
    @ObservedObject var model: AppModel

    static let sourceLabel: [String: String] = [
        "stack": "技术栈", "opener": "开场", "claim": "你的主张",
        "gap": "简历缺口", "weak": "你的弱项", "library": "题库", "closer": "收尾",
    ]
    static let verdicts: [(String, String)] = [
        ("solid", "答得稳"), ("shaky", "有点虚"), ("failed", "没答上来"), ("skipped", "跳过"),
    ]

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: D.between) {
                PanelHeader(title: "模拟面试", summary: summary) {
                    if model.session == nil {
                        HStack(spacing: D.inline) {
                            // 这个岗位投过、而且备过包：可以按投递当时那份材料出题
                            if let p = model.jobPrep {
                                Button("按备战包出题") {
                                    model.mockPrepPackId = p.id
                                    Task { await model.planMock() }
                                }
                                .controlSize(.small).disabled(model.busy)
                            }
                            Button("出一套题") {
                                model.mockPrepPackId = nil
                                Task { await model.planMock() }
                            }
                            .controlSize(.small).disabled(model.busy)
                        }
                    }
                }
                if let s = model.session { MockRunning(model: model, voice: model.voice, session: s) }
                else if let p = model.mockPlan { preview(p) }
                else { Empty(text: "按当前选中的岗位和采用中的简历出一套题。每道题会说明为什么问它。") }
                sessions
            }
            .panelSurface()
        }
        .background(D.paper)
        .task(id: model.detail?.jobId) { await model.loadJobPrep() }
    }

    private var summary: String {
        if model.session != nil {
            // 分母只数计划里的题。被多追问两轮不该让这一场看起来变长了 ——
            // 追问是同一道题的一部分，不是新的一道
            let planned = model.turns.filter { $0.parentTurnId == nil }
            let at = model.pendingTurn.map { p in
                planned.firstIndex { $0.id == (p.parentTurnId ?? p.id) }.map { $0 + 1 } ?? planned.count
            } ?? planned.count
            return "进行中　第 \(at) / \(planned.count) 题"
        }
        if let d = model.detail { return "目标：\(d.company)　\(d.title)" }
        return "没有选中岗位，会出一套通用的"
    }

    // MARK: 预览

    @ViewBuilder private func preview(_ p: MockPlan) -> some View {
        VStack(alignment: .leading, spacing: D.group) {
            SectionHead(text: "这套题", count: p.questions.count)
            // 按哪份材料出的要说清：当时的备战包，还是现在的岗位与简历
            Text(p.basedOn == .prep_pack
                 ? "按 \(p.company ?? "") · \(p.title ?? "") 的备战包（第 \(Int(p.prepRevision ?? 0)) 版）出的：主张和 JD 要求都是当时那份"
                 : "按当前岗位与采用中的简历出的")
                .font(D.small).foregroundStyle(D.quiet)
            if !p.shortfall.isEmpty {
                // 缺口是「想问但你事实库里没料」，说出来比凑数好
                Prose(text: "这几块没出出来：\(p.shortfall.joined(separator: "、"))。多半是事实库还太薄。",
                      font: D.small).foregroundStyle(D.vermilion)
            }
            ForEach(p.questions.indices, id: \.self) { i in
                LedgerRow(leadWidth: 72) {
                    Text(Self.sourceLabel[p.questions[i].source.rawValue] ?? p.questions[i].source.rawValue)
                        .font(D.small).foregroundStyle(D.quiet)
                } content: {
                    VStack(alignment: .leading, spacing: 3) {
                        Prose(text: p.questions[i].content, font: D.small)
                        // 为什么问这一道
                        Prose(text: p.questions[i].why, font: D.tiny).foregroundStyle(D.faint)
                    }
                }
                Divider().overlay(D.rule)
            }
            HStack(spacing: D.group) {
                Button("开始") { Task { await model.startMock() } }
                    .buttonStyle(.ink).disabled(model.busy)
                ModePicker(voice: model.voice)
                Spacer()
            }
        }
    }

    // MARK: 历史

    @ViewBuilder private var sessions: some View {
        if !model.sessions.isEmpty {
            VStack(alignment: .leading, spacing: 0) {
                SectionHead(text: "过往", count: model.sessions.count).padding(.bottom, D.inline)
                ForEach(model.sessions.prefix(10), id: \.id) { s in
                    LedgerRow(dense: true, leadWidth: 88) {
                        Text(String(s.startedAt.prefix(10)))
                            .font(D.small).monospacedDigit().foregroundStyle(D.quiet)
                    } content: {
                        HStack(alignment: .firstTextBaseline, spacing: D.inline) {
                            Text(s.label).font(D.small)
                            Text("\(Int(s.answered))/\(Int(s.turns)) 题")
                                .font(D.tiny).monospacedDigit().foregroundStyle(D.faint)
                            if Int(s.failed) > 0 {
                                StateWord(text: "没答上 \(Int(s.failed))", owed: true)
                            }
                            Spacer(minLength: D.inline)
                            Button("打开") { Task { await model.openSession(s) } }.controlSize(.small)
                        }
                    }
                    Divider().overlay(D.rule)
                }
            }
        }
    }
}

// MARK: - 对话 / 打字

struct ModePicker: View {
    @ObservedObject var voice: MockVoice

    var body: some View {
        Picker("", selection: $voice.mode) {
            Text("对话").tag(TalkMode.talk)
            Text("打字").tag(TalkMode.type)
        }
        .pickerStyle(.segmented).labelsHidden().fixedSize()
        .help(voice.mode == .talk ? "他开口问，你直接说，全程不用点" : "一来一回都是你点")
    }
}

/// 一场进行中的样子。按答法分两套，收尾是同一张清单
struct MockRunning: View {
    @ObservedObject var model: AppModel
    @ObservedObject var voice: MockVoice
    let session: SessionRow

    var body: some View {
        VStack(alignment: .leading, spacing: D.group) {
            // 收尾那句「今天就到这儿」念的时候已经没有待答的题了 —— 但对话还没完，
            // 这时候切到收尾清单会把那句话掐断（离开对话视图 = 暂停）
            if voice.active || (model.pendingTurn != nil && !model.mockWrapUp) {
                HStack(spacing: D.group) {
                    // 说着话不让换答法；暂停了可以 —— 说了一半的那段会挪进答案框
                    ModePicker(voice: voice).disabled(voice.active && voice.phase != .paused)
                    Spacer()
                    Button {
                        voice.tuningOpen.toggle()
                    } label: {
                        HStack(spacing: 2) {
                            Text("声音与节奏")
                            Image(systemName: "chevron.right").rotationEffect(.degrees(voice.tuningOpen ? 90 : 0))
                        }
                    }
                    .buttonStyle(.note)
                }
                if voice.tuningOpen { TalkTuning(voice: voice).card() }
                if voice.mode == .talk {
                    TalkView(model: model, voice: voice, turn: model.pendingTurn)
                } else if let t = model.pendingTurn {
                    TypeView(model: model, voice: voice, turn: t, session: session)
                }
            } else {
                MockWrapUp(model: model, voice: voice, session: session)
            }

            if !model.lastEffects.isEmpty {
                VStack(alignment: .leading, spacing: 2) {
                    Text("刚才那一答改了什么").font(D.small).foregroundStyle(D.quiet)
                    ForEach(model.lastEffects.indices, id: \.self) { i in
                        let e = model.lastEffects[i]
                        Prose(text: "\(e.claimId)　准备度：\(e.from) → \(e.to)　\(e.reason)",
                              font: D.tiny).foregroundStyle(D.faint)
                    }
                }
            }
        }
    }
}

// MARK: - 对话

/// 他问、你答、停一会儿、倒数、交给他、他接着问。
///
/// 画面上永远同时摆着两样东西：他说的那句，和你正在说的字幕。
/// 倒数那几秒就是「确认」—— 接着说就继续听，按 esc 停下来改，走完了才交（DESIGN §8.5.1）
struct TalkView: View {
    @ObservedObject var model: AppModel
    @ObservedObject var voice: MockVoice
    let turn: TurnRow?

    var body: some View {
        VStack(alignment: .leading, spacing: D.group + 4) {
            if let t = turn {
                let thread = model.block(of: t)
                SectionHead(text: "第 \(Int(thread.first?.seq ?? t.seq)) 题")
                // 这一块已经聊过的几轮。缩进摆出来，是因为拆开一条条看的时候
                // 每一句听着都答得挺好 —— 塌的地方在第三轮
                ForEach(thread.filter { $0.id != t.id }, id: \.id) { past in
                    VStack(alignment: .leading, spacing: 2) {
                        Prose(text: past.question, font: D.small)
                        if let a = past.answer { Prose(text: a, font: D.small).foregroundStyle(D.quiet) }
                    }
                    .padding(.leading, past.parentTurnId == nil ? 0 : D.group)
                }
            }
            if voice.phase == .idle { ready } else { live }
            notes
        }
        .onDisappear { voice.pauseIfActive() }
    }

    // MARK: 开始之前

    @ViewBuilder private var ready: some View {
        if let t = turn {
            VStack(alignment: .leading, spacing: 6) {
                Text(t.parentTurnId == nil ? "他会先问" : "接着上次那句追问").font(D.tiny).foregroundStyle(D.faint)
                Text(t.question).font(D.question)
                    .frame(maxWidth: D.proseWidth, alignment: .leading).fixedSize(horizontal: false, vertical: true)
                if let b = t.questionBasis, !b.isEmpty { Prose(text: b, font: D.tiny).foregroundStyle(D.faint) }
            }
        }
        VStack(alignment: .leading, spacing: 4) {
            Prose(text: "他问完你就开口说。停一会儿算你说完，屏幕上会倒数 \(Int(voice.settings.countdown.rounded())) 秒 —— "
                  + "这几秒里接着说就继续听，按 esc 停下来改字；倒数走完，这段话才交给他。", font: D.small)
            Prose(text: "麦克风的声音只喂给本机听写，一个字节都不写盘；进库的只有文字。每块的自评留到这一场结束后一起给。",
                  font: D.tiny).foregroundStyle(D.faint)
        }
        VStack(alignment: .leading, spacing: 2) {
            if voice.mic.unavailableReason() == nil {
                Text("听写　本机中文听写可用 · \(voice.mic.authorization)").font(D.tiny).foregroundStyle(D.quiet)
            }
            if let v = voice.voice {
                Text("声音　\(v.name)（\(v.qualityWord)）" + (v.quality < 2 ? " · 系统里能免费下载更自然的，见「声音与节奏」" : ""))
                    .font(D.tiny).foregroundStyle(D.quiet)
            } else {
                Text("声音　这台机器上没有中文声音，他的话只出现在屏幕上").font(D.tiny).foregroundStyle(D.quiet)
            }
        }
        HStack(spacing: D.group) {
            Button("开始对话") { Task { await voice.start() } }
                .buttonStyle(.ink)
                .keyboardShortcut(.return, modifiers: [])
                .disabled(turn == nil)
            Button("这一场先到这儿") { voice.end() }.buttonStyle(.note)
        }
        .onAppear { if voice.voices.isEmpty { voice.refreshVoices() } }
    }

    // MARK: 进行中

    @ViewBuilder private var live: some View {
        if let l = voice.line {
            VStack(alignment: .leading, spacing: 6) {
                HStack(spacing: 6) {
                    Text("面试官").font(D.tiny).foregroundStyle(D.faint)
                    if voice.phase == .speaking { Text("在说").font(D.tiny).foregroundStyle(D.quiet) }
                    if voice.phase == .thinking { thinkingWord }
                    // 追问上朱：它是这一轮里唯一「你还欠一个回答」的东西
                    if l.isFollowUp { Text("追问").font(D.tiny).foregroundStyle(D.vermilion) }
                }
                Text(l.shown).font(D.question)
                    .frame(maxWidth: D.proseWidth, alignment: .leading).fixedSize(horizontal: false, vertical: true)
                if let b = l.basis, !b.isEmpty { Prose(text: b, font: D.tiny).foregroundStyle(D.faint) }
                if let t = turn, t.id == l.turnId, let fact = t.claimFact {
                    // 这道题问的是哪条主张，以及你当时写的边界
                    Prose(text: "问的是：\(fact)", font: D.tiny).foregroundStyle(D.faint)
                    if let b = t.claimBoundary, !b.isEmpty {
                        Prose(text: "你写的边界：\(b)", font: D.tiny).foregroundStyle(D.faint)
                    }
                }
            }
        }

        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 6) {
                Text("你").font(D.tiny).foregroundStyle(D.faint)
                Text(youWord).font(D.tiny).foregroundStyle(D.quiet)
            }
            if voice.phase == .editing {
                TextEditor(text: $voice.draft)
                    .font(D.body).frame(maxWidth: D.proseWidth, minHeight: 110)
                    .overlay(RoundedRectangle(cornerRadius: 4).stroke(D.rule))
            } else if !voice.heard.isEmpty {
                // 还在说的字是灰的 —— 它还不是你的答案；停住了、交出去了才变成墨色
                Prose(text: voice.heard)
                    .foregroundStyle(voice.phase == .listening ? D.quiet : D.ink)
                    .textSelection(.enabled)
            } else if voice.phase == .listening {
                Text("在听……").font(D.small).foregroundStyle(D.faint)
            }
            if voice.phase == .settling, let left = voice.countdownLeft {
                CountdownLine(left: left, total: voice.settings.countdown)
                Text("\(Int(left.rounded(.up))) 秒后交给他 · 接着说就继续听")
                    .font(D.tiny).foregroundStyle(D.quiet)
            }
        }

        controls
    }

    private var youWord: String {
        switch voice.phase {
        case .speaking: return voice.bargeIn ? "开口就能打断他" : "等他说完，或者按回车打断"
        case .listening: return "在听 · 停一会儿算说完"
        case .settling: return "停住了"
        case .thinking: return "交给他了"
        case .editing: return "改好了交给他，或者接着说"
        case .paused: return "已暂停 · 麦克风关着"
        default: return ""
        }
    }

    @ViewBuilder private var thinkingWord: some View {
        TimelineView(.periodic(from: .now, by: 1)) { ctx in
            let s = voice.thinkingSince.map { Int(ctx.date.timeIntervalSince($0)) } ?? 0
            // 本机模型冷启动要十几秒（开场已经预热过一次，但闲久了会再睡回去）——
            // 等得久了要说出来，不然像是卡住了
            Text(s >= 6 ? "在想…（\(s) 秒，本机模型醒过来要一会儿）" : "在想…")
                .font(D.tiny).foregroundStyle(D.quiet)
        }
    }

    @ViewBuilder private var controls: some View {
        HStack(spacing: D.inline) {
            switch voice.phase {
            case .speaking:
                Button("打断") { voice.interrupt() }
                    .buttonStyle(.ink).keyboardShortcut(.return, modifiers: [])
            case .listening, .settling:
                Button("说完了") { voice.commitNow() }
                    .buttonStyle(.ink).keyboardShortcut(.return, modifiers: [])
                    .disabled(voice.heard.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                Button("改一下") { voice.edit() }
                    .controlSize(.small).keyboardShortcut(.escape, modifiers: [])
            case .editing:
                Button("交给他") { voice.editDone() }
                    .buttonStyle(.ink).keyboardShortcut(.return, modifiers: .command)
                    .disabled(voice.draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                Button("接着说") { voice.keepTalking() }.controlSize(.small)
            default:
                EmptyView()
            }
            if voice.phase == .paused {
                Button("继续") { voice.resume() }
                    .buttonStyle(.ink).keyboardShortcut(".", modifiers: .command)
            } else if voice.active {
                Button("暂停") { voice.pause() }
                    .controlSize(.small).keyboardShortcut(".", modifiers: .command)
            }
            if [.speaking, .listening, .settling, .editing].contains(voice.phase), voice.line?.isClosing == false {
                Button("跳过这题") { voice.skip() }.controlSize(.small)
            }
            Spacer()
            if voice.active {
                Button("结束本场") { voice.end() }.controlSize(.small)
            }
        }
        // 墨色按钮也压成小号：一排里主操作靠颜色区分，不靠比别人高一截
        .controlSize(.small)
    }

    @ViewBuilder private var notes: some View {
        if let n = voice.note {
            VStack(alignment: .leading, spacing: 4) {
                Prose(text: n, font: D.small).foregroundStyle(D.vermilion)
                HStack(spacing: D.group) {
                    if let p = voice.notePane {
                        Button("打开系统设置") { p.open() }.buttonStyle(.note)
                    }
                    if !voice.active { Button("改用打字") { voice.mode = .type }.buttonStyle(.note) }
                }
            }
        }
        if let h = voice.hint { Prose(text: h, font: D.tiny).foregroundStyle(D.faint) }
        if voice.phase == .speaking, !voice.bargeIn, voice.settings.bargeIn, !voice.settings.headphones {
            // 没有回声消除就不敢边说边听，这件事得说出来，不然「为什么开口了他不停」只能靠猜
            Prose(text: "这台机器上回声消除没开起来，他说话时开口打断不了 —— 按回车打断。戴耳机的话，在「声音与节奏」里勾上。",
                  font: D.tiny).foregroundStyle(D.faint)
        }
    }
}

/// 倒计时那一条细线。墨色不是朱：它会自己走完，不欠你什么
struct CountdownLine: View {
    let left: Double
    let total: Double

    var body: some View {
        GeometryReader { g in
            ZStack(alignment: .leading) {
                Rectangle().fill(D.rule)
                Rectangle().fill(D.ink.opacity(0.6))
                    .frame(width: g.size.width * CGFloat(max(0, min(1, left / max(total, 0.1)))))
            }
        }
        .frame(maxWidth: D.proseWidth).frame(height: 2)
        .animation(.linear(duration: 0.1), value: left)
    }
}

/// 声音与节奏。全是离散的几档 —— 一根滑杆调不出「1.8 秒还是 2 秒」的区别，几档够了
struct TalkTuning: View {
    @ObservedObject var voice: MockVoice

    var body: some View {
        VStack(alignment: .leading, spacing: D.group) {
            row("他的声音") {
                VStack(alignment: .leading, spacing: 4) {
                    HStack(spacing: D.inline) {
                        Picker("", selection: Binding(
                            get: { voice.voice?.id ?? "" },
                            set: { voice.settings.voiceId = $0.isEmpty ? nil : $0 })) {
                            ForEach(voice.voices) { v in Text(v.label).tag(v.id) }
                        }
                        .labelsHidden().fixedSize()
                        // 对话进行中不让试听：同一副嗓子，试听会把他正说着的那句掐掉，而对话还在等那句说完
                        Button("试听") { voice.mouth.preview(voice.settings) }.controlSize(.small)
                            .disabled(voice.active)
                        Button("重新找一遍") { voice.refreshVoices() }.buttonStyle(.note)
                    }
                    if (voice.voices.first?.quality ?? 1) < 2 {
                        // 系统里能免费下载更自然的中文声音，但默认只装了压缩过的标准版
                        Prose(text: "这台机器上只有标准音质的中文声音，念长句会发闷。系统里能免费下载更自然的："
                              + "在「辅助功能 → 朗读内容 → 系统声音 → 管理声音」里，找「中文（中国大陆）」下标着「高品质」或「增强」的。"
                              + "下完回来点「重新找一遍」。", font: D.tiny).foregroundStyle(D.faint)
                        Button("打开系统设置") { SettingsPane.voices.open() }.buttonStyle(.note)
                    }
                }
            }
            row("语速") {
                Picker("", selection: $voice.settings.rate) {
                    Text("慢").tag(0.42)
                    Text("中").tag(0.48)
                    Text("快").tag(0.54)
                }
                .pickerStyle(.segmented).labelsHidden().fixedSize()
            }
            row("停多久算说完") {
                VStack(alignment: .leading, spacing: 2) {
                    Picker("", selection: $voice.settings.endPause) {
                        Text("1.2 秒").tag(1.2)
                        Text("1.8 秒").tag(1.8)
                        Text("2.5 秒").tag(2.5)
                        Text("3.5 秒").tag(3.5)
                    }
                    .pickerStyle(.segmented).labelsHidden().fixedSize()
                    Text("说得还少、或者话尾是「然后」「就是」、一个逗号时，会再多等一会儿 —— 那是在想，不是说完了")
                        .font(D.tiny).foregroundStyle(D.faint)
                }
            }
            row("倒数") {
                Picker("", selection: $voice.settings.countdown) {
                    Text("2 秒").tag(2.0)
                    Text("3 秒").tag(3.0)
                    Text("4 秒").tag(4.0)
                    Text("5 秒").tag(5.0)
                }
                .pickerStyle(.segmented).labelsHidden().fixedSize()
            }
            row("每块追问") {
                Picker("", selection: $voice.settings.followUps) {
                    Text("不追问").tag(0)
                    Text("1 轮").tag(1)
                    Text("2 轮").tag(2)
                    Text("3 轮").tag(3)
                }
                .pickerStyle(.segmented).labelsHidden().fixedSize()
            }
            row("打断") {
                VStack(alignment: .leading, spacing: 2) {
                    Toggle(isOn: $voice.settings.bargeIn) { Text("他说话时，开口就能打断").font(D.small) }
                    Toggle(isOn: $voice.settings.headphones) { Text("我戴着耳机").font(D.small) }
                    Text("外放时要靠回声消除，不然他会把自己的声音当成你在插话。没开起来时，按回车照样能打断。")
                        .font(D.tiny).foregroundStyle(D.faint)
                }
            }
        }
        .onAppear { if voice.voices.isEmpty { voice.refreshVoices() } }
    }

    @ViewBuilder private func row<C: View>(_ label: String, @ViewBuilder _ c: () -> C) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: D.group) {
            Text(label).font(D.small).foregroundStyle(D.quiet).frame(width: 88, alignment: .leading)
            c()
            Spacer(minLength: 0)
        }
    }
}

// MARK: - 打字

/// 一来一回都是你点。说出来和打出来进的是同一个答案框：听写收尾之后是**追加**，
/// 你还能改。改完再自评 —— 转写有错字，而这段文字是要进账本的
struct TypeView: View {
    @ObservedObject var model: AppModel
    @ObservedObject var voice: MockVoice
    let turn: TurnRow
    let session: SessionRow

    var body: some View {
        let t = turn
        let thread = model.block(of: t)
        VStack(alignment: .leading, spacing: D.group) {
            SectionHead(text: "第 \(Int(thread.first?.seq ?? t.seq)) 题")
            ForEach(thread.filter { $0.id != t.id }, id: \.id) { past in
                VStack(alignment: .leading, spacing: 2) {
                    Prose(text: past.question, font: D.small)
                    if let a = past.answer {
                        Prose(text: a, font: D.small).foregroundStyle(D.quiet)
                    }
                }
                .padding(.leading, past.parentTurnId == nil ? 0 : D.group)
            }
            if t.parentTurnId != nil {
                // 追问上朱：它是这一轮里唯一「你还欠一个回答」的东西
                Text("追问").font(D.tiny).foregroundStyle(D.vermilion)
            }
            Prose(text: t.question)
            if let basis = t.questionBasis, !basis.isEmpty {
                Prose(text: basis, font: D.tiny).foregroundStyle(D.faint)
            }
            if let fact = t.claimFact {
                VStack(alignment: .leading, spacing: 2) {
                    Prose(text: "问的是：\(fact)", font: D.tiny).foregroundStyle(D.faint)
                    if let b = t.claimBoundary, !b.isEmpty {
                        Prose(text: "你写的边界：\(b)", font: D.tiny).foregroundStyle(D.faint)
                    }
                }
            }

            voiceBar(question: t.question)

            TextEditor(text: $model.mockAnswer)
                .font(D.body).frame(maxWidth: D.proseWidth, minHeight: 120)
                .overlay(RoundedRectangle(cornerRadius: 4).stroke(D.rule))

            HStack(spacing: D.inline) {
                Button(model.thinking ? "他在想…" : "说完了，让他接着问") {
                    Task { await model.askFollowUp(t.id) }
                }
                .controlSize(.small)
                .disabled(empty || model.thinking)
            }
            if let note = model.followUpNote {
                // 追满了 / 没问出像样的 / 本机模型没起来 —— 都不是故障，
                // 是「这一块到此为止，该你给个自评了」
                Prose(text: note, font: D.tiny).foregroundStyle(D.vermilion)
            }

            HStack(spacing: D.inline) {
                Text("这块聊完了").font(D.small).foregroundStyle(D.quiet)
                ForEach(MockPanel.verdicts, id: \.0) { v, label in
                    Button(label) {
                        Task { await model.submitAnswer(t.id, verdict: v) }
                    }
                    .controlSize(.small)
                    .disabled(v != "skipped" && empty)
                }
                Spacer()
                Button("结束这一场") { Task { await model.endMock(session.id) } }.controlSize(.small)
            }
            // 自评是对**这一整块**的一次判断，不是对每一轮的打分。方向也只有一个
            Prose(text: "答不上来只会降低这条主张的「准备度」，不会改动账本里的责任等级——你确实做过那件事，只是现在讲不清。",
                  font: D.tiny).foregroundStyle(D.faint)

            answered
        }
    }

    private var empty: Bool {
        model.mockAnswer.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    @ViewBuilder private func voiceBar(question: String) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: D.inline) {
                Button("念给我听") { voice.speakOnce(question) }.controlSize(.small)
                Button(voice.dictating ? "说完了" : "开口说") {
                    Task { await voice.toggleDictation() }
                }
                .controlSize(.small)
                Button("停") { voice.hush() }.controlSize(.small)
                if voice.dictating {
                    Text("听着…　停一会儿算你说完，字会追加到下面").font(D.tiny).foregroundStyle(D.quiet)
                }
            }
            if voice.dictating && !voice.heard.isEmpty {
                // 还没收尾的字。灰的 —— 它还不是你的答案
                Prose(text: voice.heard, font: D.small).foregroundStyle(D.quiet)
            }
            if let note = voice.note {
                Prose(text: note, font: D.tiny).foregroundStyle(D.vermilion)
                if let p = voice.notePane { Button("打开系统设置") { p.open() }.buttonStyle(.note) }
            }
        }
    }

    @ViewBuilder private var answered: some View {
        // 正在聊的那一块已经画在上面了，这里不再重复一遍
        let inFlight = Set(model.block(of: turn).map(\.id))
        let done = model.turns.filter { $0.answer != nil && !inFlight.contains($0.id) }
        if !done.isEmpty {
            VStack(alignment: .leading, spacing: 0) {
                SectionHead(text: "已答", count: done.count).padding(.bottom, D.inline)
                ForEach(done, id: \.id) { t in
                    LedgerRow(dense: true, leadWidth: 72) {
                        Text(MockWrapUp.verdictLabel(t.verdict, answered: t.answer != nil))
                            .font(D.small)
                            .foregroundStyle(t.verdict == .failed || t.verdict == .shaky ? D.vermilion : D.quiet)
                    } content: {
                        VStack(alignment: .leading, spacing: 2) {
                            Prose(text: t.question, font: D.small)
                            if let f = t.modelFeedback, !f.isEmpty {
                                Prose(text: f, font: D.tiny).foregroundStyle(D.faint)
                            }
                            if t.verdict == .failed || t.verdict == .shaky {
                                Button("转成题库里的题") { Task { await model.absorbTurn(t.id) } }
                                    .controlSize(.small)
                            }
                        }
                    }
                    Divider().overlay(D.rule)
                }
            }
        }
    }
}

// MARK: - 收尾

/// 逐块过一遍。
///
/// 对话模式下自评留到了这里：边说边走的时候停下来给自己打分，那就不是对话了。
/// 每一块给一次判断，转写有错字先改 —— 反向边在你点下自评的那一下走，只走一次
struct MockWrapUp: View {
    @ObservedObject var model: AppModel
    @ObservedObject var voice: MockVoice
    let session: SessionRow

    var body: some View {
        let blocks = model.mockBlocks.filter { b in b.contains { $0.answer != nil } }
        let owed = blocks.filter { model.owesVerdict($0) }
        let left = model.turns.filter { $0.parentTurnId == nil && $0.answer == nil }.count
        VStack(alignment: .leading, spacing: D.group) {
            SectionHead(text: !owed.isEmpty ? "逐块过一遍" : left > 0 ? "这一场先到这儿" : "这一场答完了",
                        count: owed.isEmpty ? nil : owed.count)
            if !owed.isEmpty {
                Prose(text: "刚才是边说边走的，自评留到了这里：每一块给一次判断。转写有错字的先改 —— 这段文字会进账本。"
                      + "答不上来只会降这条主张的准备度，账本里的责任等级不动。", font: D.small).foregroundStyle(D.quiet)
            }
            if left > 0 {
                HStack(spacing: D.group) {
                    Text("还有 \(left) 道没问到").font(D.small).foregroundStyle(D.quiet)
                    Button("接着练") { model.mockWrapUp = false }.buttonStyle(.note)
                }
            }
            if let h = voice.hint { Prose(text: h, font: D.tiny).foregroundStyle(D.faint) }
            VStack(alignment: .leading, spacing: 0) {
                ForEach(blocks.indices, id: \.self) { i in
                    BlockReview(model: model, block: blocks[i])
                    Divider().overlay(D.rule)
                }
            }
            HStack(spacing: D.inline) {
                Button("生成复盘") { Task { await model.analyzeSession(session.id) } }
                    .buttonStyle(.ink).disabled(model.busy)
                Button("结束") { Task { await model.endMock(session.id) } }
            }
            .controlSize(.small)
        }
    }

    static func verdictLabel(_ v: TurnRow_verdict?, answered: Bool) -> String {
        // 「答过但没评」是追问串里的常态：自评一块给一次，落在最后那一轮上。
        // 把它显示成「未答」是说了假话 —— 那几轮你明明答了
        guard let v else { return answered ? "答过" : "未答" }
        return MockPanel.verdicts.first { $0.0 == v.rawValue }?.1 ?? v.rawValue
    }
}

/// 收尾清单里的一块：每一轮的问和答（答可以改），加这一块的自评
struct BlockReview: View {
    @ObservedObject var model: AppModel
    let block: [TurnRow]

    var body: some View {
        let owed = model.owesVerdict(block)
        let v = model.blockVerdict(block)
        LedgerRow(leadWidth: 72) {
            StateWord(text: owed ? "还没自评" : MockWrapUp.verdictLabel(v, answered: true),
                      owed: owed || v == .failed || v == .shaky)
        } content: {
            VStack(alignment: .leading, spacing: 8) {
                ForEach(block, id: \.id) { t in
                    TurnEdit(model: model, turn: t)
                        .padding(.leading, t.parentTurnId == nil ? 0 : D.group)
                }
                if owed {
                    HStack(spacing: D.inline) {
                        ForEach(MockPanel.verdicts, id: \.0) { code, label in
                            Button(label) { Task { await model.judgeBlock(block, verdict: code) } }
                                .controlSize(.small)
                        }
                    }
                } else if v == .failed || v == .shaky,
                          let last = block.last(where: { !($0.answer ?? "").isEmpty }) {
                    Button("转成题库里的题") { Task { await model.absorbTurn(last.id) } }.controlSize(.small)
                }
                if let f = block.compactMap(\.modelFeedback).last, !f.isEmpty {
                    Prose(text: f, font: D.tiny).foregroundStyle(D.faint)
                }
            }
        }
    }
}

/// 一轮的问和答。答可以改 —— 只改字，不碰自评
struct TurnEdit: View {
    @ObservedObject var model: AppModel
    let turn: TurnRow
    @State private var editing = false
    @State private var text = ""

    var body: some View {
        VStack(alignment: .leading, spacing: 3) {
            Prose(text: turn.question, font: D.small)
            if editing {
                TextEditor(text: $text)
                    .font(D.small).frame(maxWidth: D.proseWidth, minHeight: 64)
                    .overlay(RoundedRectangle(cornerRadius: 4).stroke(D.rule))
                HStack(spacing: D.inline) {
                    Button("存") {
                        Task {
                            await model.saveAnswerText(turn.id, text)
                            editing = false
                        }
                    }
                    .controlSize(.small)
                    .disabled(text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                    Button("算了") { editing = false }.buttonStyle(.note)
                }
            } else if let a = turn.answer, !a.isEmpty {
                HStack(alignment: .firstTextBaseline, spacing: D.inline) {
                    Prose(text: a, font: D.small).foregroundStyle(D.quiet).textSelection(.enabled)
                    Button("改") {
                        text = a
                        editing = true
                    }
                    .buttonStyle(.note)
                }
            } else {
                Text(turn.answer == nil ? "没问到" : "跳过了").font(D.tiny).foregroundStyle(D.faint)
            }
        }
    }
}
