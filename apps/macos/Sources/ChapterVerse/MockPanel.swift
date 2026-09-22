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
    @State private var answer = ""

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
                        Button("出一套题") { Task { await model.planMock() } }
                            .controlSize(.small).disabled(model.busy)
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
    }

    private var summary: String {
        if let s = model.session {
            return "进行中　第 \(model.turns.filter { $0.answer != nil }.count + 1) / \(model.turns.count) 题"
        }
        if let d = model.detail { return "目标：\(d.company)　\(d.title)" }
        return "没有选中岗位，会出一套通用的"
    }

    // MARK: 预览

    @ViewBuilder private func preview(_ p: MockPlan) -> some View {
        VStack(alignment: .leading, spacing: D.group) {
            SectionHead(text: "这套题", count: p.questions.count)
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
                .buttonStyle(.borderedProminent).disabled(model.busy)
        }
    }

    // MARK: 进行中

    @ViewBuilder private func running(_ s: SessionRow) -> some View {
        let current = model.turns.first { $0.answer == nil }
        VStack(alignment: .leading, spacing: D.group) {
            if let t = current {
                SectionHead(text: "第 \(Int(t.seq)) 题")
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

                HStack(spacing: D.inline) {
                    Button("念给我听") { Task { await model.speak(t.question) } }.controlSize(.small)
                    Button("停") { Task { await model.stopSpeaking() } }.controlSize(.small)
                }

                TextEditor(text: $answer)
                    .font(D.body).frame(maxWidth: D.proseWidth, minHeight: 120)
                    .overlay(RoundedRectangle(cornerRadius: 4).stroke(D.rule))

                HStack(spacing: D.inline) {
                    Text("自评").font(D.small).foregroundStyle(D.quiet)
                    ForEach(Self.verdicts, id: \.0) { v, label in
                        Button(label) {
                            let a = answer
                            answer = ""
                            Task { await model.answerTurn(t.id, answer: a, verdict: v) }
                        }
                        .controlSize(.small)
                        .disabled(v != "skipped" && a11yEmpty)
                    }
                    Spacer()
                    Button("结束这一场") { Task { await model.endMock(s.id) } }.controlSize(.small)
                }
                // 自评的方向只有一个
                Prose(text: "答不上来只会降低这条主张的「准备度」，不会改动账本里的责任等级——你确实做过那件事，只是现在讲不清。",
                      font: D.tiny).foregroundStyle(D.faint)
            } else {
                SectionHead(text: "这一场答完了")
                Button("生成复盘") { Task { await model.analyzeSession(s.id) } }
                    .buttonStyle(.borderedProminent).disabled(model.busy)
                Button("结束") { Task { await model.endMock(s.id) } }.controlSize(.small)
            }

            if !model.lastEffects.isEmpty {
                VStack(alignment: .leading, spacing: 2) {
                    Text("刚才那一答改了什么").font(D.small).foregroundStyle(D.quiet)
                    ForEach(model.lastEffects.indices, id: \.self) { i in
                        let e = model.lastEffects[i]
                        Prose(text: "\(e.claimId)　\(e.field.rawValue)：\(e.from) → \(e.to)　\(e.reason)",
                              font: D.tiny).foregroundStyle(D.faint)
                    }
                }
            }

            answered
        }
    }

    private var a11yEmpty: Bool { answer.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }

    @ViewBuilder private var answered: some View {
        let done = model.turns.filter { $0.answer != nil }
        if !done.isEmpty {
            VStack(alignment: .leading, spacing: 0) {
                SectionHead(text: "已答", count: done.count).padding(.bottom, D.inline)
                ForEach(done, id: \.id) { t in
                    LedgerRow(dense: true, leadWidth: 72) {
                        Text(verdictLabel(t.verdict))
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

    private func verdictLabel(_ v: TurnRow_verdict?) -> String {
        guard let v else { return "未答" }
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
