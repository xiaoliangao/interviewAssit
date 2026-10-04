import SwiftUI

/// 备战包（plan S2.3）：左边是投递当时，右边是现在。
///
/// **两栏抬头写死，不许混。** 左栏只从冻结物读 —— 当时那份 JD、那版简历上的主张
/// （连同边界和复核清单）、投递时的评分、选定的题；右栏现算 —— 你现在哪条讲不清、
/// 生成之后事实改过什么、错题现状、JD 后来改没改。把两边混成一张表，
/// 历史值就会冒充当前状态（「那条主张不是已经转待确认了吗？」—— 在左栏它就是已确认，
/// 因为投的时候它是）。
///
/// 过时不禁止使用：你可能就是想按当时那份准备，面试官手里拿的就是当时那份简历。
struct PrepSheet: View {
    @ObservedObject var model: AppModel
    let view: PrepPackView
    @Environment(\.dismiss) private var dismiss
    @State private var note = ""
    @State private var showJd = false

    private static let detailLabels: [(String, String)] = [
        ("decision", "决策理由"), ("difficulty", "难点"),
        ("verification", "验证方式"), ("result", "结果"),
    ]
    private static let reasonTitle: [(FrozenQuestion_reason, String)] = [
        (.weak, "真实面试中答错的"), (.claim, "与经历要点相关的"), (.stack, "与技术栈相关的"),
    ]

    private var f: FrozenPrepPackView { view.frozen }
    private var isLatest: Bool { Int(view.revision) == Int(view.revisions) }

    var body: some View {
        VStack(alignment: .leading, spacing: D.group) {
            header
            Divider().overlay(D.rule)
            ScrollView {
                HStack(alignment: .top, spacing: D.between) {
                    then.frame(maxWidth: .infinity, alignment: .topLeading)
                    Divider().overlay(D.rule)
                    now.frame(maxWidth: .infinity, alignment: .topLeading)
                }
            }
            Divider().overlay(D.rule)
            footer
        }
        .padding(D.page)
        .frame(width: 980, height: 720, alignment: .topLeading)
        .background(D.paper)
        .onAppear { note = view.note ?? "" }
    }

    // MARK: 抬头

    @ViewBuilder private var header: some View {
        HStack(alignment: .firstTextBaseline, spacing: D.inline) {
            Text("备面资料").font(D.display(20))
            Text("\(f.application.company) · \(f.application.title)").font(D.small)
            if let s = view.schedule {
                Text("为 \(s.round) · \(String(s.startAt.prefix(16)).replacingOccurrences(of: "T", with: " "))")
                    .font(D.small).foregroundStyle(D.quiet)
            }
            Spacer()
            if model.prepVersions.count > 1 {
                Picker("", selection: Binding(
                    get: { view.id },
                    set: { id in Task { await model.openPrep(id) } })) {
                    ForEach(model.prepVersions, id: \.id) { r in
                        Text("第 \(Int(r.revision)) 版" + (r.stale ? " · 资料有更新" : "")).tag(r.id)
                    }
                }
                .labelsHidden().frame(width: 170)
            }
            Text("第 \(Int(view.revision)) 版 / 共 \(Int(view.revisions)) 版 · 生成于 \(String(view.createdAt.prefix(10)))")
                .font(D.tiny).foregroundStyle(D.faint)
        }
    }

    // MARK: 投递当时

    @ViewBuilder private var then: some View {
        VStack(alignment: .leading, spacing: D.group) {
            Text("投递时").font(D.sectionTitle)
            Text("\(Words.channel(f.application.channel)) · 投于 \(String(f.application.sentAt.prefix(10)))")
                .font(D.small).foregroundStyle(D.quiet)

            VStack(alignment: .leading, spacing: 4) {
                HStack(spacing: D.inline) {
                    Text("JD").font(D.small)
                    if !f.jd.stack.isEmpty {
                        Text("要求：\(f.jd.stack.joined(separator: "、"))").font(D.tiny).foregroundStyle(D.quiet)
                    }
                    if f.jdText != nil {
                        Button(showJd ? "收起" : "展开") { showJd.toggle() }.controlSize(.small)
                    }
                }
                if showJd, let t = f.jdText { Prose(text: t, font: D.tiny).textSelection(.enabled) }
                if f.jdText == nil {
                    Text("无法读取投递时的职位描述").font(D.tiny).foregroundStyle(D.vermilion)
                }
            }

            VStack(alignment: .leading, spacing: D.inline) {
                Text("投递简历中的经历要点").font(D.small)
                if f.claims.isEmpty {
                    Text("无。该版简历未关联经历要点。").font(D.small).foregroundStyle(D.quiet)
                }
                ForEach(f.claims, id: \.id) { c in claimBlock(c) }
            }

            VStack(alignment: .leading, spacing: 3) {
                Text("投递时的评分").font(D.small)
                if let s = f.score {
                    Text("\(Int(s.finalScore)) 分").font(D.small).monospacedDigit()
                    if !s.hardGaps.isEmpty {
                        Text("明显不符：\(s.hardGaps.joined(separator: "、"))").font(D.small).foregroundStyle(D.vermilion)
                    }
                    if !s.unknownDims.isEmpty {
                        Text("未注明：\(s.unknownDims.map(Words.dim).joined(separator: "、"))").font(D.tiny).foregroundStyle(D.faint)
                    }
                } else {
                    // 不拿后来的分数补：那不是当时的
                    Text("投递时未评分").font(D.small).foregroundStyle(D.vermilion)
                }
            }

            VStack(alignment: .leading, spacing: D.inline) {
                Text("题目 \(f.questions.count) 道").font(D.small)
                ForEach(Self.reasonTitle, id: \.0) { reason, title in
                    let qs = f.questions.filter { $0.reason == reason }
                    if !qs.isEmpty {
                        Text(title).font(D.tiny).foregroundStyle(D.quiet)
                        ForEach(qs, id: \.questionId) { q in
                            VStack(alignment: .leading, spacing: 1) {
                                Prose(text: q.content, font: D.small)
                                Text(q.because).font(D.tiny).foregroundStyle(D.faint)
                            }
                        }
                    }
                }
            }

            if !f.missing.isEmpty {
                VStack(alignment: .leading, spacing: 2) {
                    Text("投递时缺少的").font(D.small)
                    ForEach(f.missing, id: \.self) { m in Prose(text: m, font: D.tiny).foregroundStyle(D.quiet) }
                }
            }
        }
    }

    @ViewBuilder private func claimBlock(_ c: FrozenClaim) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            Prose(text: c.wording ?? c.sourceFact, font: D.small)
            Text("\(c.level) · \(c.status)").font(D.tiny).foregroundStyle(D.quiet)
            ForEach(f.resume.bullets.filter { $0.claimId == c.id }, id: \.text) { b in
                Text("简历原文：\(b.text)").font(D.tiny).foregroundStyle(D.faint)
            }
            if !c.boundary.isEmpty {
                Text("边界：\(c.boundary)").font(D.tiny).foregroundStyle(D.ink)
            }
            ForEach(Self.detailLabels, id: \.0) { key, label in
                HStack(alignment: .firstTextBaseline, spacing: D.inline) {
                    Text(label).font(D.tiny).foregroundStyle(D.quiet).frame(width: 76, alignment: .leading)
                    if let v = c.details[key], !v.isEmpty {
                        Prose(text: v, font: D.tiny)
                    } else {
                        Text("未填写").font(D.tiny).foregroundStyle(D.faint)
                    }
                }
            }
        }
        .padding(.leading, 8)
        .overlay(alignment: .leading) { Rectangle().fill(D.rule).frame(width: 2) }
    }

    // MARK: 现在

    @ViewBuilder private var now: some View {
        let cur = view.current
        VStack(alignment: .leading, spacing: D.group) {
            Text("当前").font(D.sectionTitle)

            VStack(alignment: .leading, spacing: 4) {
                Text("经历要点掌握程度").font(D.small)
                if cur.readiness.isEmpty {
                    Text("无经历要点。").font(D.small).foregroundStyle(D.quiet)
                }
                ForEach(cur.readiness, id: \.claimId) { r in
                    HStack(alignment: .firstTextBaseline, spacing: D.inline) {
                        Text(f.claims.first { $0.id == r.claimId }.map { String(($0.wording ?? $0.sourceFact).prefix(18)) } ?? r.claimId)
                            .font(D.tiny).lineLimit(1)
                        Spacer(minLength: D.inline)
                        switch r.state {
                        case .failed, .shaky: StateWord(text: "待加强", owed: true)
                        case .solid: Text("已掌握 · \(String((r.lastTestedAt ?? "").prefix(10)))").font(D.tiny).foregroundStyle(D.ink)
                        case .untested: Text("未练习").font(D.tiny).foregroundStyle(D.faint)
                        }
                        if r.needsReview { StateWord(text: "待核对", owed: true) }
                    }
                }
            }

            VStack(alignment: .leading, spacing: 4) {
                Text("生成后的修改").font(D.small)
                if cur.corrections.isEmpty {
                    Text("无。").font(D.small).foregroundStyle(D.quiet)
                } else {
                    ForEach(cur.corrections.indices, id: \.self) { i in
                        let c = cur.corrections[i]
                        Text("\(c.claimId) 的 \(Self.fieldLabel[c.field] ?? c.field)：\(c.from ?? "空") → \(c.to ?? "空")")
                            .font(D.tiny).foregroundStyle(D.vermilion)
                    }
                }
                let others = cur.staleReasons.filter { !$0.hasPrefix("经历要点 ") }
                ForEach(others, id: \.self) { r in Text(r).font(D.tiny).foregroundStyle(D.vermilion) }
                if !cur.staleReasons.isEmpty {
                    Prose(text: "当前资料基于投递时的内容，可按需生成新版。",
                          font: D.tiny).foregroundStyle(D.quiet)
                    Button("生成新版") { Task { await model.createPrep(view.applicationId, scheduleId: view.scheduleId) } }
                        .controlSize(.small).disabled(model.busy)
                }
            }

            VStack(alignment: .leading, spacing: 2) {
                Text("错题").font(D.small)
                let inPack = Set(f.questions.map(\.questionId))
                let mine = cur.weakNow.filter { inPack.contains($0.questionId) }.count
                Text(cur.weakNow.isEmpty
                     ? "暂无错题。"
                     : "错题 \(cur.weakNow.count) 道，其中 \(mine) 道在本资料中")
                    .font(D.small).foregroundStyle(cur.weakNow.isEmpty ? D.quiet : D.ink)
            }

            VStack(alignment: .leading, spacing: 2) {
                Text("JD").font(D.small)
                Text(cur.jdChanged ? "职位描述在投递后有更新，本资料仍基于投递时的版本。" : "投递后职位描述无更新。")
                    .font(D.small).foregroundStyle(cur.jdChanged ? D.ink : D.quiet)
            }
        }
    }

    private static let fieldLabel = [
        "responsibility_level": "参与程度", "verification_status": "核实状态",
        "candidate_wording": "简历措辞", "last_verified": "核验日期",
    ]

    // MARK: 底部

    @ViewBuilder private var footer: some View {
        HStack(spacing: D.inline) {
            // 备注不是冻结物，可改；旧版只读 —— 看旧版是为了看当时怎么想的
            TextField(isLatest ? "备注" : "旧版本只读", text: $note)
                .textFieldStyle(.paper).frame(maxWidth: 360).disabled(!isLatest)
            Button("保存备注") { Task { await model.savePrepNote(view.id, note) } }
                .controlSize(.small).disabled(!isLatest || note == (view.note ?? ""))
            Spacer()
            Button("开始模拟面试") { Task { await model.mockFromPrep(view.id) } }
                .buttonStyle(.ink)
            Button("关闭") { model.prepPack = nil; dismiss() }
        }
    }
}
