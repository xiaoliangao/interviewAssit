import SwiftUI

/// 主张账本：简历里每一条 bullet 的准入闸门。
///
/// **责任等级训练不改，改要在这里写理由。** 「参与 / 负责模块 / 主导方案或交付」是
/// 简历上最容易膨胀、也最容易在面试里被戳破的一栏。真实面试没讲清只会记成准备不足、
/// 进复核清单（2026-09-30 起）—— 讲不清不等于没做过；要不要改由你看过证据之后定，
/// 而且只能在复核清单里、带着一句理由改。一个不要理由的下拉框会让它退化成随手调的标签。
///
/// 视觉上四个维度**不做成四个同色标签** —— 那会让它们看起来同级可互换，
/// 而文档恰恰强调它们正交、不能互相冒充。只有「还欠你一个判断」的那个词上朱。
struct ClaimsPanel: View {
    @ObservedObject var model: AppModel
    var expandFirst = false
    @State private var expanded: String?
    @State private var drafts: [String: String] = [:]
    @State private var note = ""
    /// 复核清单里「降到哪一档」，按主张分开记
    @State private var levelPick: [String: String] = [:]
    /// 训练自动改过的记录，每条自己的理由
    @State private var autoNotes: [Double: String] = [:]

    /// 从低到高。「降」只列比现在低的几档
    private static let levels = ["参与", "负责模块", "主导方案或交付", "项目负责人"]

    /// 界面上说人话，不印枚举值。含义写进 help，鼠标停一下就能看到
    private static let visLabel = ["public": "公开", "private": "私有", "nda": "保密"]
    private static let visHint: [String: String] = [
        "public": "可发送给云端模型",
        "private": "仅发送给允许私有内容的模型服务",
        "nda": "受保密协议约束：仅使用本地模型，简历中使用脱敏描述",
    ]

    private var pending: [ClaimRow] { model.claims.filter { $0.status == "待确认" } }
    private var rest: [ClaimRow] { model.claims.filter { $0.status != "待确认" } }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: D.between) {
                PanelHeader(title: "经历要点", summary: summary)

                if model.claims.isEmpty {
                    Empty(text: "暂无经历要点。添加代码仓库并扫描后，可在这里确认候选要点。")
                } else {
                    if !pending.isEmpty { group("待确认", pending) }
                    if !rest.isEmpty { group("其他", rest) }
                }

                // 2026-09-30 之前留下的自动修改，一条都没有时整块不摆
                if !model.autoEdits.isEmpty { autoEditsBlock }
            }
            .panelSurface()
        }
        .background(D.paper)
    }

    private var summary: String {
        guard let s = model.claimStats else { return "正在读取…" }
        var parts = ["\(Int(s.total)) 条", "可用 \(Int(s.usable))"]
        if Int(s.noDetails) > 0 { parts.append("核对清单未完成 \(Int(s.noDetails))") }
        return parts.joined(separator: "　")
    }

    @ViewBuilder private func group(_ title: String, _ rows: [ClaimRow]) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            SectionHead(text: title, count: rows.count)
                .padding(.bottom, D.inline)
            ForEach(rows, id: \.id) { c in
                row(c)
                Divider().overlay(D.rule)
            }
        }
    }

    @ViewBuilder private func row(_ c: ClaimRow) -> some View {
        let isOpen = expanded == c.id || (expandFirst && c.id == model.claims.first?.id)
        LedgerRow {
            // 左栏固定放「事实核没核过」。位置本身就是编码，人只要学一次
            StateWord(text: c.status, owed: c.status == "待确认" || c.status == "已过期")
        } content: {
            VStack(alignment: .leading, spacing: D.inline) {
                let toggle = {
                    expanded = isOpen ? nil : c.id
                    note = ""
                }
                HStack(alignment: .top, spacing: D.inline) {
                    Prose(text: c.sourceFact)
                    Spacer(minLength: D.inline)
                    Disclosure(open: isOpen, action: toggle)
                }
                // 整行标题都能点开，不只是那个角
                .contentShape(Rectangle())
                .onTapGesture(perform: toggle)

                HStack(spacing: D.group) {
                    // 历史责任。灰字不是弱化，是「这里改不了」
                    Text(c.level).font(D.small).foregroundStyle(D.quiet)
                        .help("参与程度")
                    Text(Self.visLabel[c.visibility] ?? c.visibility)
                        .font(D.small).foregroundStyle(D.quiet)
                        .help(Self.visHint[c.visibility] ?? "")
                    if c.evidence != nil {
                        Text("有代码证据").font(D.small).foregroundStyle(D.faint)
                    }
                    let blank = c.details.filter { ($0.value ?? "").isEmpty }.count
                    if blank > 0 {
                        StateWord(text: "核对清单缺 \(blank) 项", owed: true)
                    }
                    if !c.pendingMetrics.isEmpty {
                        // 「待补」是「这份还不能发出去」的信号
                        StateWord(text: "\(c.pendingMetrics.count) 项数据待补", owed: true)
                    }
                    readinessWord(c.readiness)
                    // 真实面试没讲清、人还没看过 —— 这是这一栏唯一欠你判断的状态
                    if c.readiness.needsReview {
                        StateWord(text: "待核对", owed: true)
                    }
                }

                if isOpen { detail(c) }
            }
        }
    }

    @ViewBuilder private func detail(_ c: ClaimRow) -> some View {
        VStack(alignment: .leading, spacing: D.group) {
            field("简历措辞", hint: "只能修改措辞，不能改变参与程度") {
                VStack(alignment: .leading, spacing: 6) {
                    TextEditor(text: Binding(
                        get: { drafts[c.id] ?? c.wording ?? "" },
                        set: { drafts[c.id] = $0 }))
                        .font(D.body).frame(maxWidth: D.proseWidth, minHeight: 56)
                        .overlay(RoundedRectangle(cornerRadius: 4).stroke(D.rule))
                    HStack(spacing: D.inline) {
                        Button("保存措辞") { Task { await model.setWording(c.id, drafts[c.id] ?? "") } }
                            .controlSize(.small)
                            .disabled((drafts[c.id] ?? c.wording ?? "") == (c.wording ?? ""))
                    }
                }
            }

            field("个人贡献", hint: "团队成果中属于你的部分") {
                if c.boundary.isEmpty {
                    Text("未填写。面试中常会追问你具体负责的部分。")
                        .font(D.small).foregroundStyle(D.vermilion)
                } else {
                    Prose(text: c.boundary, font: D.small)
                }
            }

            if !c.details.isEmpty {
                field("核对清单", hint: nil) {
                    VStack(alignment: .leading, spacing: 3) {
                        ForEach(c.details, id: \.key) { d in
                            HStack(alignment: .firstTextBaseline, spacing: D.inline) {
                                Text(d.label).font(D.small).foregroundStyle(D.quiet)
                                    .frame(width: 104, alignment: .leading)
                                    .fixedSize(horizontal: false, vertical: true)
                                if let v = d.value, !v.isEmpty {
                                    Prose(text: v, font: D.small)
                                } else {
                                    Text("未填写").font(D.small).foregroundStyle(D.vermilion)
                                }
                            }
                        }
                    }
                }
            }

            if !c.pendingMetrics.isEmpty {
                Text("待补充的数据：\(c.pendingMetrics.joined(separator: "、"))。请核实后填写，AI 不会自动补全。")
                    .font(D.small).foregroundStyle(D.vermilion)
                    .frame(maxWidth: D.proseWidth, alignment: .leading)
            }
            if let r = c.riskNotes, !r.isEmpty {
                field("风险备注", hint: nil) { Prose(text: r, font: D.small) }
            }

            HStack(spacing: D.inline) {
                TextField("备注", text: $note)
                    .textFieldStyle(.paper).frame(maxWidth: 320)
                if c.status != "已确认" {
                    Button("确认") { Task { await model.setStatus(c.id, "已确认", note) } }
                        .buttonStyle(.ink).controlSize(.small)
                }
                if c.status != "不采用" {
                    Button("不采用") { Task { await model.setStatus(c.id, "不采用", note) } }
                        .controlSize(.small)
                }
                if c.status != "待确认" {
                    Button("改为待确认") { Task { await model.setStatus(c.id, "待确认", note) } }
                        .controlSize(.small)
                }
            }

            readinessBlock(c)

            if !c.events.isEmpty {
                field("修改记录", hint: nil) {
                    VStack(alignment: .leading, spacing: 3) {
                        ForEach(c.events.prefix(6), id: \.id) { e in
                            HStack(alignment: .firstTextBaseline, spacing: D.inline) {
                                Text(String(e.occurredAt.prefix(16)).replacingOccurrences(of: "T", with: " "))
                                    .font(D.tiny).monospacedDigit().foregroundStyle(D.faint)
                                Text("\(e.from ?? "空") → \(e.to ?? "")").font(D.small)
                                Text(e.note ?? "").font(D.tiny).foregroundStyle(D.faint)
                                Spacer(minLength: D.inline)
                                Button("撤销") { Task { await model.undo(e.id) } }
                                    .controlSize(.small)
                            }
                        }
                    }
                }
            }
        }
        .padding(.top, 4)
    }

    // MARK: 训练自动改过的记录

    /// 2026-09-30 之前，真实面试答砸会直接降责任等级、转待确认。那些改动留在账本里，
    /// 这里逐条摆出来等你看：撤销（追加一条补偿事件改回去）或维持，都要写一句为什么。
    /// **没有「全部撤销」** —— 当年那次降级可能是对的，没有证据不能批量反推
    @ViewBuilder private var autoEditsBlock: some View {
        VStack(alignment: .leading, spacing: D.inline) {
            SectionHead(text: "历史自动修改", count: model.autoEdits.count)
            ForEach(model.autoEdits, id: \.eventId) { e in
                LedgerRow(dense: true, leadWidth: 84) {
                    Text(String(e.occurredAt.prefix(10))).font(D.tiny).monospacedDigit().foregroundStyle(D.faint)
                } content: {
                    VStack(alignment: .leading, spacing: 4) {
                        Prose(text: e.sourceFact, font: D.small)
                        Text("\(e.field == .responsibility_level ? "参与程度" : "核实状态")：\(e.from ?? "空") → \(e.to ?? "空")"
                             + " · \(e.source == "real_interview" ? "真实面试" : "模拟面试")")
                            .font(D.small).foregroundStyle(D.quiet)
                        if let r = e.review {
                            Text("\(r.decision == .reverted ? "已撤销" : "已保留") · \(String(r.reviewedAt.prefix(10)))"
                                 + (r.note.map { "　\($0)" } ?? ""))
                                .font(D.tiny).foregroundStyle(D.faint)
                        } else {
                            let why = (autoNotes[e.eventId] ?? "").trimmingCharacters(in: .whitespaces)
                            HStack(spacing: D.inline) {
                                StateWord(text: "待核对", owed: true)
                                TextField("原因（必填）", text: Binding(
                                    get: { autoNotes[e.eventId] ?? "" },
                                    set: { autoNotes[e.eventId] = $0 }))
                                    .textFieldStyle(.paper).frame(maxWidth: 260)
                                Button("撤销") { Task { await model.reviewAutoEdit(e.eventId, .reverted, why) } }
                                    .controlSize(.small).disabled(why.isEmpty)
                                Button("保留") { Task { await model.reviewAutoEdit(e.eventId, .kept, why) } }
                                    .controlSize(.small).disabled(why.isEmpty)
                            }
                        }
                    }
                }
                Divider().overlay(D.rule)
            }
        }
    }

    // MARK: 备战状态

    /// 行上的准备度。没被问过不显示 —— 没问过不欠任何判断
    @ViewBuilder private func readinessWord(_ r: ClaimReadiness) -> some View {
        switch r.state {
        case .failed, .shaky:
            StateWord(text: "待加强", owed: true)
                .help("上次练习时未能讲清楚")
        case .solid:
            Text("已掌握 · \(String((r.lastTestedAt ?? "").prefix(10)))")
                .font(D.small).foregroundStyle(D.ink)
        case .untested:
            EmptyView()
        }
    }

    /// 备战状态：真实 / 模拟各答成什么样、最近一次是哪场，以及复核那几个按钮。
    ///
    /// 按钮都复用上面那个「为什么」输入框，空着就点不了：
    /// 三个月后看账本，唯一能说清「当时为什么这么定」的就是那一句
    @ViewBuilder private func readinessBlock(_ c: ClaimRow) -> some View {
        let r = c.readiness
        let why = note.trimmingCharacters(in: .whitespaces)
        field("掌握程度", hint: "面试被追问时能否讲清楚") {
            VStack(alignment: .leading, spacing: 4) {
                if r.state == .untested {
                    Text("尚未练习。").font(D.small).foregroundStyle(D.quiet)
                } else {
                    Text("真实面试 · 掌握 \(Int(r.real.solid)) · 一般 \(Int(r.real.shaky)) · 未掌握 \(Int(r.real.failed))")
                        .font(D.small).monospacedDigit()
                    Text("模拟面试 · 掌握 \(Int(r.mock.solid)) · 一般 \(Int(r.mock.shaky)) · 未掌握 \(Int(r.mock.failed))")
                        .font(D.small).monospacedDigit().foregroundStyle(D.quiet)
                    if let at = r.lastTestedAt {
                        Text("最近一次：\(r.lastSessionLabel.map { "\($0) · " } ?? "")\(String(at.prefix(10)))")
                            .font(D.tiny).foregroundStyle(D.faint)
                    }
                }
                if r.needsReview {
                    Prose(text: "真实面试中未能讲清楚。请选择处理方式，并在上方备注中说明原因。",
                          font: D.small)
                        .foregroundStyle(D.vermilion)
                    HStack(spacing: D.inline) {
                        Button("内容无误") {
                            Task { await model.reviseReadiness(c.id, .failed, why) }
                        }
                        .controlSize(.small).disabled(why.isEmpty)
                        let lower = Array(Self.levels.prefix(while: { $0 != c.level }))
                        if !lower.isEmpty {
                            Picker("", selection: Binding(
                                get: { levelPick[c.id] ?? lower.last! },
                                set: { levelPick[c.id] = $0 })) {
                                ForEach(lower, id: \.self) { Text($0).tag($0) }
                            }
                            .labelsHidden().frame(width: 130)
                            Button("降低参与程度") {
                                let to = levelPick[c.id] ?? lower.last!
                                if let lv = ClaimsSetLevelArg1(rawValue: to) {
                                    Task { await model.resolveReviewByLevel(c.id, lv, why) }
                                }
                            }
                            .controlSize(.small).disabled(why.isEmpty)
                        }
                        if c.status != "待确认" {
                            Button("改为待确认") { Task { await model.resolveReviewByStatus(c.id, why) } }
                                .controlSize(.small).disabled(why.isEmpty)
                        }
                    }
                }
                if r.state == .failed || r.state == .shaky {
                    Button("标记为已掌握") {
                        Task { await model.reviseReadiness(c.id, .solid, why) }
                    }
                    .controlSize(.small).disabled(why.isEmpty)
                }
            }
        }
    }

    @ViewBuilder private func field<C: View>(
        _ label: String, hint: String?, @ViewBuilder _ content: () -> C
    ) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                Text(label).font(D.small).foregroundStyle(D.ink)
                if let hint { Text(hint).font(D.tiny).foregroundStyle(D.faint) }
            }
            content()
        }
    }
}
