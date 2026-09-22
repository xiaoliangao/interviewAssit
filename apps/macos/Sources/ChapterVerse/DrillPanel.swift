import SwiftUI

/// 今天该复习。
///
/// 回答的唯一问题是「今天刷哪些」，所以到期清单排最前，看板和错题本在下面 ——
/// 它们是用来解释「为什么是这些」的，不是主角。
///
/// **真实面试答错的题排最前，重复得也更密。** 那是有人真的拿它筛过你，
/// 和网上抄来的题不该是同一个权重。
struct DrillView: View {
    @ObservedObject var model: AppModel
    @State private var revealed = false
    @State private var adding = false

    private static let credibility: [String: (String, Bool)] = [
        "verified": ("真题", false), "secondhand": ("二手", false), "unverified": ("未核实", false),
    ]

    var body: some View {
        VStack(alignment: .leading, spacing: D.between) {
            HStack(alignment: .firstTextBaseline) {
                Text("真实面试答错的题排最前，重复得也更密。")
                    .font(D.small).foregroundStyle(D.quiet)
                Spacer()
                Button("加一道题") { adding = true }.controlSize(.small)
            }
            card
            weakest
            claimHistory
            byTopic
        }
        .sheet(isPresented: $adding) {
            // 题库里的题可以不属于任何提纲分类，所以这里的主题是填的不是选的
            AddQuestionSheet(model: model, topic: "") { adding = false }
        }
    }

    private var current: DueQuestion? {
        guard let list = model.due, model.dueIdx < list.count else { return nil }
        return list[model.dueIdx]
    }

    // MARK: 当前这道

    @ViewBuilder private var card: some View {
        if let q = current {
            VStack(alignment: .leading, spacing: D.group) {
                HStack(alignment: .firstTextBaseline, spacing: D.group) {
                    Text(Self.credibility[q.credibility.rawValue]?.0 ?? q.credibility.rawValue)
                        .font(D.small).foregroundStyle(D.quiet)
                    if let t = q.topic, !t.isEmpty {
                        Text(t).font(D.small).foregroundStyle(D.quiet)
                    }
                    if q.origin == "real_interview" {
                        StateWord(text: "真实面试", owed: true)
                    }
                    Spacer(minLength: D.inline)
                    Text("\(model.dueIdx + 1) / \(model.due?.count ?? 0)　复习过 \(Int(q.repetitions)) 次")
                        .font(D.tiny).monospacedDigit().foregroundStyle(D.faint)
                }

                Prose(text: q.content, font: D.sectionTitle)
                Text("来源：\(q.sourceRef)").font(D.tiny).foregroundStyle(D.faint)

                if !revealed {
                    Button("看答案") { revealed = true }.buttonStyle(.borderedProminent)
                } else {
                    VStack(alignment: .leading, spacing: D.group) {
                        VStack(alignment: .leading, spacing: 4) {
                            SectionHead(text: "标准答案")
                            Prose(text: q.answerStandard ?? "（还没写）", font: D.small)
                                .foregroundStyle(q.answerStandard == nil ? D.faint : D.ink)
                        }
                        VStack(alignment: .leading, spacing: 4) {
                            SectionHead(text: "我的答法")
                            Prose(text: q.answerMine
                                  ?? "（还没写。接上自己的主张，面试时讲的才是你做过的事）",
                                  font: D.small)
                                .foregroundStyle(q.answerMine == nil ? D.faint : D.ink)
                        }
                    }
                    .padding(D.group)
                    .frame(maxWidth: D.proseWidth, alignment: .leading)
                    .background(D.sunken)
                    .clipShape(RoundedRectangle(cornerRadius: 6))

                    HStack(spacing: D.inline) {
                        ForEach(Self.grades, id: \.0) { g, label, hint in
                            Button(label) {
                                revealed = false
                                Task { await model.gradeDue(g) }
                            }
                            .controlSize(.small).help(hint)
                        }
                    }
                    Text("自评由你填。低于「勉强想起来」算没答上来，重复次数归零、明天还来。")
                        .font(D.tiny).foregroundStyle(D.faint)
                }
            }
        } else if model.drillBoard?.total == 0 {
            Empty(text: "题库是空的。点右上角「加一道题」，或者去「八股 / 算法」那两栏按提纲录。")
        } else {
            VStack(alignment: .leading, spacing: 4) {
                Empty(text: "今天的题都过完了。")
                if let l = model.lastDrill {
                    Text(l).font(D.tiny).foregroundStyle(D.faint)
                }
            }
        }
    }

    private static let grades: [(Double, String, String)] = [
        (5, "答得很顺", "下次会隔很久再见到"),
        (4, "答上来了", ""),
        (3, "勉强想起来", ""),
        (2, "没答上来", "明天还来"),
        (0, "完全不会", "明天还来，且难度画像会下调"),
    ]

    // MARK: 错题本

    @ViewBuilder private var weakest: some View {
        if let b = model.drillBoard, !b.weakest.isEmpty {
            VStack(alignment: .leading, spacing: 0) {
                SectionHead(text: "错题本", count: b.weakest.count)
                Text("真实面试答错的排最前。").font(D.small).foregroundStyle(D.quiet)
                    .padding(.bottom, D.inline)
                ForEach(b.weakest.prefix(12), id: \.id) { w in
                    LedgerRow(dense: true, leadWidth: 64) {
                        Text(w.origin == "real_interview" ? "真题" : "刷题")
                            .font(D.small)
                            .foregroundStyle(w.origin == "real_interview" ? D.vermilion : D.quiet)
                    } content: {
                        HStack(alignment: .firstTextBaseline, spacing: D.inline) {
                            Prose(text: w.content, font: D.small)
                            Spacer(minLength: D.inline)
                            Text(w.lastGrade.map { String(Int($0)) } ?? "—")
                                .font(D.small).monospacedDigit().foregroundStyle(D.faint)
                        }
                    }
                    Divider().overlay(D.rule)
                }
            }
        }
    }

    // MARK: 主张被追问的历史

    @ViewBuilder private var claimHistory: some View {
        if !model.drillClaims.isEmpty {
            VStack(alignment: .leading, spacing: 0) {
                SectionHead(text: "主张被追问的历史", count: model.drillClaims.count)
                // 「问过 0 次」不是好消息，它意味着这条从没被验证过
                Text("简历上哪几条你其实讲不清楚。问过 0 次的同样要注意：没被验证过。")
                    .font(D.small).foregroundStyle(D.quiet).padding(.bottom, D.inline)
                ForEach(model.drillClaims.prefix(15), id: \.claimId) { c in
                    LedgerRow(dense: true, leadWidth: 96) {
                        HStack(spacing: 6) {
                            Text("问 \(Int(c.asked))").font(D.small).monospacedDigit()
                                .foregroundStyle(c.asked == 0 ? D.faint : D.quiet)
                            if c.failed > 0 {
                                Text("砸 \(Int(c.failed))").font(D.small).monospacedDigit()
                                    .foregroundStyle(D.vermilion)
                            }
                        }
                    } content: {
                        HStack(alignment: .firstTextBaseline, spacing: D.inline) {
                            Prose(text: c.fact, font: D.small)
                            Spacer(minLength: D.inline)
                            StateWord(text: c.status.rawValue, owed: c.status == .待确认)
                            Text(c.level.rawValue).font(D.tiny).foregroundStyle(D.faint)
                        }
                    }
                    Divider().overlay(D.rule)
                }
            }
        }
    }

    // MARK: 按主题

    @ViewBuilder private var byTopic: some View {
        if let b = model.drillBoard, !b.byTopic.isEmpty {
            VStack(alignment: .leading, spacing: 0) {
                SectionHead(text: "按主题", count: b.byTopic.count).padding(.bottom, D.inline)
                ForEach(b.byTopic, id: \.topic) { t in
                    LedgerRow(dense: true, leadWidth: 160) {
                        Text(t.topic).font(D.small)
                    } content: {
                        HStack(spacing: D.group) {
                            Text("\(Int(t.total)) 题").font(D.small).monospacedDigit()
                                .foregroundStyle(D.quiet)
                            if t.due > 0 {
                                Text("到期 \(Int(t.due))").font(D.small).monospacedDigit()
                                    .foregroundStyle(D.vermilion)
                            }
                        }
                    }
                    Divider().overlay(D.rule)
                }
            }
        }
    }
}
