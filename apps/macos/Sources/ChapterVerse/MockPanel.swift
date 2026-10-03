import SwiftUI

/// 模拟面试：出题 → 逐题作答 → 自评 → 错题回流。
///
/// **每道题都要说清为什么问这一道。** 一套问不出所以然的题和一个随机题库没区别；
/// 而这套题的价值恰恰在于它是从你这份简历、这个岗位、这条主张推出来的。
///
/// **自评只降准备度，不改历史责任。** 答不上来说明你现在讲不清，不说明你没做过。
/// 这是这个系统唯一的反向边，方向只有一个：readiness ↓，账本里的
/// `responsibility_level` 一个字都不动。
struct MockPanel: View {
    @ObservedObject var model: AppModel

    private static let sourceLabel: [String: String] = [
        "stack": "技术栈", "opener": "开场", "claim": "你的主张",
        "gap": "简历缺口", "weak": "你的弱项", "library": "题库", "closer": "收尾",
    ]
    private static let verdicts: [(String, String)] = [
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
                if let s = model.session { running(s) }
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
            Button("开始") { Task { await model.startMock() } }
                .buttonStyle(.ink).disabled(model.busy)
        }
    }

    // MARK: 进行中

    @ViewBuilder private func running(_ s: SessionRow) -> some View {
        let current = model.pendingTurn
        VStack(alignment: .leading, spacing: D.group) {
            if let t = current {
                let thread = model.block(of: t)
                SectionHead(text: "第 \(Int(thread.first?.seq ?? t.seq)) 题")
                // 这一块已经聊过的几轮。缩进摆出来，是因为拆开一条条看的时候
                // 每一句听着都答得挺好 —— 塌的地方在第三轮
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
                    // 这道题问的是哪条主张，以及你当时写的边界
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
                    .disabled(a11yEmpty || model.thinking)
                    Text("说话的话，停两秒他就自己接上了")
                        .font(D.tiny).foregroundStyle(D.faint)
                }
                if let note = model.followUpNote {
                    // 追满了 / 没问出像样的 / 本机模型没起来 —— 都不是故障，
                    // 是「这一块到此为止，该你给个自评了」
                    Prose(text: note, font: D.tiny).foregroundStyle(D.vermilion)
                }

                HStack(spacing: D.inline) {
                    Text("这块聊完了").font(D.small).foregroundStyle(D.quiet)
                    ForEach(Self.verdicts, id: \.0) { v, label in
                        Button(label) {
                            Task { await model.submitAnswer(t.id, verdict: v) }
                        }
                        .controlSize(.small)
                        .disabled(v != "skipped" && a11yEmpty)
                    }
                    Spacer()
                    Button("结束这一场") { Task { await model.endMock(s.id) } }.controlSize(.small)
                }
                // 自评是对**这一整块**的一次判断，不是对每一轮的打分。
                // 方向也只有一个
                Prose(text: "答不上来只会降低这条主张的「准备度」，不会改动账本里的责任等级——你确实做过那件事，只是现在讲不清。",
                      font: D.tiny).foregroundStyle(D.faint)
            } else {
                SectionHead(text: "这一场答完了")
                HStack(spacing: D.inline) {
                    Button("生成复盘") { Task { await model.analyzeSession(s.id) } }
                        .buttonStyle(.ink).disabled(model.busy)
                    Button("结束") { Task { await model.endMock(s.id) } }
                }
                .controlSize(.small)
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

            answered
        }
    }

    private var a11yEmpty: Bool {
        model.mockAnswer.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    // MARK: 念题与开口说
    //
    // 说出来和打出来进的是同一个答案框：听写定稿之后是**追加**，
    // 你还能改。改完再自评 —— 转写有错字，而这段文字是要进账本的。

    @ViewBuilder private func voiceBar(question: String) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: D.inline) {
                Button("念给我听") { Task { await model.speakQuestion(question) } }
                    .controlSize(.small)
                Button(model.dictating ? "说完了" : "开口说") {
                    Task { await model.toggleDictation() }
                }
                .controlSize(.small)
                Button("停") { Task { await model.hush() } }.controlSize(.small)
                if model.dictating {
                    Text("听着…　静两秒算你说完").font(D.tiny).foregroundStyle(D.quiet)
                }
            }
            if model.dictating && !model.dictationPartial.isEmpty {
                // 还没定稿的字。灰的 —— 它还不是你的答案
                Prose(text: model.dictationPartial, font: D.small).foregroundStyle(D.quiet)
            }
            if let note = model.dictationNote {
                Prose(text: note, font: D.tiny).foregroundStyle(D.vermilion)
            } else if model.dictating && !model.canBargeIn {
                // 没有回声消除就不敢边念边听，这件事得说出来，
                // 不然「为什么它不自动停」只能靠猜
                Prose(text: "这台机器上没开起来回声消除，念题时要打断得自己点「停」。戴耳机就不受影响。",
                      font: D.tiny).foregroundStyle(D.faint)
            }
        }
    }

    @ViewBuilder private var answered: some View {
        // 正在聊的那一块已经画在上面了，这里不再重复一遍
        let inFlight = Set((model.pendingTurn.map { model.block(of: $0) } ?? []).map(\.id))
        let done = model.turns.filter { $0.answer != nil && !inFlight.contains($0.id) }
        if !done.isEmpty {
            VStack(alignment: .leading, spacing: 0) {
                SectionHead(text: "已答", count: done.count).padding(.bottom, D.inline)
                ForEach(done, id: \.id) { t in
                    LedgerRow(dense: true, leadWidth: 72) {
                        Text(verdictLabel(t.verdict, answered: t.answer != nil))
                            .font(D.small)
                            .foregroundStyle(t.verdict == .failed || t.verdict == .shaky
                                             ? D.vermilion : D.quiet)
                    } content: {
                        VStack(alignment: .leading, spacing: 2) {
                            Prose(text: t.question, font: D.small)
                            if let f = t.modelFeedback, !f.isEmpty {
                                Prose(text: f, font: D.tiny).foregroundStyle(D.faint)
                            }
                            if t.verdict == .failed || t.verdict == .shaky {
                                Button("转成题库里的题") {
                                    Task { await model.absorbTurn(t.id) }
                                }
                                .controlSize(.small)
                            }
                        }
                    }
                    Divider().overlay(D.rule)
                }
            }
        }
    }

    private func verdictLabel(_ v: TurnRow_verdict?, answered: Bool) -> String {
        // 「答过但没评」是追问串里的常态：自评一块给一次，落在最后那一轮上。
        // 把它显示成「未答」是说了假话 —— 那几轮你明明答了
        guard let v else { return answered ? "答过" : "未答" }
        return Self.verdicts.first { $0.0 == v.rawValue }?.1 ?? v.rawValue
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
