import SwiftUI

/// 主张账本：简历里每一条 bullet 的准入闸门。
///
/// **责任等级在这里只读。** 「参与 / 负责模块 / 主导方案或交付」是简历上最容易膨胀、
/// 也最容易在面试里被戳破的一栏。它只能由真实面试的结果改，或者在复盘页撤销那次降级。
/// 在这里放一个下拉框，等于把这个系统唯一的反向边降级成一个随手调的标签。
///
/// 视觉上四个维度**不做成四个同色标签** —— 那会让它们看起来同级可互换，
/// 而文档恰恰强调它们正交、不能互相冒充。只有「还欠你一个判断」的那个词上朱。
struct ClaimsPanel: View {
    @ObservedObject var model: AppModel
    var expandFirst = false
    @State private var expanded: String?
    @State private var drafts: [String: String] = [:]
    @State private var note = ""

    /// 界面上说人话，不印枚举值。含义写进 help，鼠标停一下就能看到
    private static let visLabel = ["public": "可公开", "private": "私有", "nda": "保密"]
    private static let visHint: [String: String] = [
        "public": "可以发给云端模型",
        "private": "只走本地模型",
        "nda": "有保密协议，只走本地模型，简历里也只能用脱敏描述",
    ]

    private var pending: [ClaimRow] { model.claims.filter { $0.status == "待确认" } }
    private var rest: [ClaimRow] { model.claims.filter { $0.status != "待确认" } }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: D.between) {
                PanelHeader(title: "主张账本", summary: summary)

                if model.claims.isEmpty {
                    Empty(text: "还没有主张。到「代码仓库」接一个仓库，扫出候选之后回这里复核。")
                } else {
                    if !pending.isEmpty { group("待确认", pending) }
                    if !rest.isEmpty { group("其余", rest) }
                }

                Prose(text: "简历里每条 bullet 都从这里来。责任等级在这里只读——只有真实面试的结果能改它。",
                      font: D.small)
                    .foregroundStyle(D.quiet)
            }
            .panelSurface()
        }
        .background(D.paper)
    }

    private var summary: String {
        guard let s = model.claimStats else { return "读取中" }
        var parts = ["\(Int(s.total)) 条", "可用 \(Int(s.usable))"]
        if Int(s.noDetails) > 0 { parts.append("缺复核清单 \(Int(s.noDetails))") }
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
                HStack(alignment: .top, spacing: D.inline) {
                    Prose(text: c.sourceFact)
                    Spacer(minLength: D.inline)
                    Button(isOpen ? "收起" : "展开") {
                        expanded = isOpen ? nil : c.id
                        note = ""
                    }
                    .controlSize(.small)
                }

                HStack(spacing: D.group) {
                    // 历史责任。灰字不是弱化，是「这里改不了」
                    Text(c.level).font(D.small).foregroundStyle(D.quiet)
                        .help("只能由真实面试的结果改：答砸了自动降级，在「复盘」里可撤销")
                    Text(Self.visLabel[c.visibility] ?? c.visibility)
                        .font(D.small).foregroundStyle(D.quiet)
                        .help(Self.visHint[c.visibility] ?? "")
                    if c.evidence != nil {
                        Text("有代码证据").font(D.small).foregroundStyle(D.faint)
                    }
                    let blank = c.details.filter { ($0.value ?? "").isEmpty }.count
                    if blank > 0 {
                        StateWord(text: "复核清单缺 \(blank)", owed: true)
                    }
                    if !c.pendingMetrics.isEmpty {
                        // 「待补」是「这份还不能发出去」的信号
                        StateWord(text: "指标待补 \(c.pendingMetrics.count)", owed: true)
                    }
                    readinessWord(c.readiness)
                    // 真实面试没讲清、人还没看过 —— 这是这一栏唯一欠你判断的状态
                    if c.readiness.needsReview {
                        StateWord(text: "待复核", owed: true)
                    }
                }

                if isOpen { detail(c) }
            }
        }
    }

    @ViewBuilder private func detail(_ c: ClaimRow) -> some View {
        VStack(alignment: .leading, spacing: D.group) {
            field("简历里这条怎么写", hint: "只能动措辞，动不了责任等级") {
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
                        Text("同时写回事实库。那份文件才是真源，库里存的只是索引。")
                            .font(D.tiny).foregroundStyle(D.faint)
                    }
                }
            }

            field("边界", hint: "团队成果里，哪部分是你的") {
                if c.boundary.isEmpty {
                    Text("空着。面试官问「这块具体哪部分是你做的」时，你要现编。")
                        .font(D.small).foregroundStyle(D.vermilion)
                } else {
                    Prose(text: c.boundary, font: D.small)
                }
            }

            if !c.details.isEmpty {
                field("复核清单", hint: nil) {
                    VStack(alignment: .leading, spacing: 3) {
                        ForEach(c.details, id: \.key) { d in
                            HStack(alignment: .firstTextBaseline, spacing: D.inline) {
                                Text(d.label).font(D.small).foregroundStyle(D.quiet)
                                    .frame(width: 104, alignment: .leading)
                                    .fixedSize(horizontal: false, vertical: true)
                                if let v = d.value, !v.isEmpty {
                                    Prose(text: v, font: D.small)
                                } else {
                                    Text("还没写").font(D.small).foregroundStyle(D.vermilion)
                                }
                            }
                        }
                    }
                }
            }

            if !c.pendingMetrics.isEmpty {
                Text("指标里还标着「待补」：\(c.pendingMetrics.joined(separator: "、"))。这些数字进简历前要核实，模型不会替你填。")
                    .font(D.small).foregroundStyle(D.vermilion)
                    .frame(maxWidth: D.proseWidth, alignment: .leading)
            }
            if let r = c.riskNotes, !r.isEmpty {
                field("风险备注", hint: nil) { Prose(text: r, font: D.small) }
            }

            HStack(spacing: D.inline) {
                TextField("为什么（记进账本）", text: $note)
                    .textFieldStyle(.roundedBorder).frame(maxWidth: 320)
                if c.status != "已确认" {
                    Button("确认") { Task { await model.setStatus(c.id, "已确认", note) } }
                        .buttonStyle(.borderedProminent).controlSize(.small)
                }
                if c.status != "不采用" {
                    Button("不采用") { Task { await model.setStatus(c.id, "不采用", note) } }
                        .controlSize(.small)
                }
                if c.status != "待确认" {
                    Button("退回待确认") { Task { await model.setStatus(c.id, "待确认", note) } }
                        .controlSize(.small)
                }
            }

            readinessBlock(c)

            if !c.events.isEmpty {
                field("改过的地方", hint: "撤销 = 新增一条反向事件，账本只增不改") {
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

    // MARK: 备战状态

    /// 行上的准备度。没被问过不显示 —— 没问过不欠任何判断
    @ViewBuilder private func readinessWord(_ r: ClaimReadiness) -> some View {
        switch r.state {
        case .failed, .shaky:
            StateWord(text: "准备不足", owed: true)
                .help("上次被问到时没讲清。账本没动 —— 讲不清不等于没做过")
        case .solid:
            Text("讲得清 · \(String((r.lastTestedAt ?? "").prefix(10)))")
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
        field("备战状态", hint: "被追问时现在讲不讲得清。训练只改这一栏，账本由你改") {
            VStack(alignment: .leading, spacing: 4) {
                if r.state == .untested {
                    Text("还没被问过。").font(D.small).foregroundStyle(D.quiet)
                } else {
                    Text("真实面试　讲得清 \(Int(r.real.solid)) · 不踏实 \(Int(r.real.shaky)) · 没讲清 \(Int(r.real.failed))")
                        .font(D.small).monospacedDigit()
                    Text("模拟　　　讲得清 \(Int(r.mock.solid)) · 不踏实 \(Int(r.mock.shaky)) · 没讲清 \(Int(r.mock.failed))")
                        .font(D.small).monospacedDigit().foregroundStyle(D.quiet)
                    if let at = r.lastTestedAt {
                        Text("最近一次：\(r.lastSessionLabel.map { "\($0) · " } ?? "")\(String(at.prefix(10)))")
                            .font(D.tiny).foregroundStyle(D.faint)
                    }
                }
                if r.needsReview {
                    Prose(text: "真实面试里没讲清。账本要不要改由你看过之后定 —— 讲不清不等于没做过。每个选择都要在上面写一句为什么。",
                          font: D.small)
                        .foregroundStyle(D.vermilion)
                    HStack(spacing: D.inline) {
                        Button("事实没错，只是没讲好") {
                            Task { await model.reviseReadiness(c.id, .failed, why) }
                        }
                        .controlSize(.small).disabled(why.isEmpty)
                        if c.status != "待确认" {
                            Button("转待确认") { Task { await model.setStatus(c.id, "待确认", why) } }
                                .controlSize(.small).disabled(why.isEmpty)
                        }
                    }
                }
                if r.state == .failed || r.state == .shaky {
                    Button("我复习过了，讲得清了") {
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
