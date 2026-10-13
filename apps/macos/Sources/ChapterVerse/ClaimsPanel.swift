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
    @State private var boundaryDrafts: [String: String] = [:]
    /// 核对清单的草稿：要点 id → 那一项的 key → 字
    @State private var detailDrafts: [String: [String: String]] = [:]
    /// 账本里改参与程度：选到哪一档，按要点分开记
    @State private var levelTo: [String: String] = [:]
    @State private var sheet: ClaimSheet?

    enum ClaimSheet: String, Identifiable {
        case create, importResume
        var id: String { rawValue }
    }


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
                PanelHeader(title: "经历要点", summary: summary) {
                    Button("导入简历…") { sheet = .importResume }
                    Button("添加…") { sheet = .create }
                }

                if model.claims.isEmpty {
                    Empty(text: "暂无经历要点。可以逐条添加、从旧简历导入，或在「代码仓库」中扫描生成。")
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
        .paperSheet(item: $sheet) { which in
            switch which {
            case .create: NewClaimSheet(model: model) { sheet = nil }
            case .importResume: ImportResumeSheet(model: model) { sheet = nil }
            }
        }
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
                    if let s = c.section {
                        Text(s).font(D.small).foregroundStyle(D.quiet).lineLimit(1)
                            .help("简历中排在这段经历下")
                    }
                    Text(Self.visLabel[c.visibility] ?? c.visibility)
                        .font(D.small).foregroundStyle(D.quiet)
                        .help(Self.visHint[c.visibility] ?? "")
                    if c.evidence != nil {
                        Text("有代码证据").font(D.small).foregroundStyle(D.faint)
                    }
                    if c.boundary.isEmpty || c.boundaryTodo {
                        StateWord(text: "个人贡献未填写", owed: true)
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
                    // 手写的要点常常不填措辞：简历上用的是经历内容，空框要说出来
                    ClaimEditor(text: Binding(
                        get: { drafts[c.id] ?? c.wording ?? "" },
                        set: { drafts[c.id] = $0 }),
                        placeholder: "未填写时使用经历内容")
                    HStack(spacing: D.inline) {
                        Button("保存措辞") { Task { await model.setWording(c.id, drafts[c.id] ?? "") } }
                            .controlSize(.small)
                            .disabled((drafts[c.id] ?? c.wording ?? "") == (c.wording ?? ""))
                    }
                }
            }

            boundaryField(c)

            if !c.details.isEmpty { detailsField(c) }

            if !c.pendingMetrics.isEmpty {
                Text("待补充的数据：\(c.pendingMetrics.joined(separator: "、"))。请核实后填写，AI 不会自动补全。")
                    .font(D.small).foregroundStyle(D.vermilion)
                    .frame(maxWidth: D.proseWidth, alignment: .leading)
            }
            if let r = c.riskNotes, !r.isEmpty {
                field("风险备注", hint: nil) { Prose(text: r, font: D.small) }
            }

            levelField(c)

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
                                Text(eventText(e)).font(D.small).lineLimit(2)
                                Text(e.note ?? "").font(D.tiny).foregroundStyle(D.faint)
                                Spacer(minLength: D.inline)
                                // 新建那一条没有「改动前」，撤销不了：不要的改成不采用
                                if e.from != nil {
                                    Button("撤销") { Task { await model.undo(e.id) } }
                                        .controlSize(.small)
                                }
                            }
                        }
                    }
                }
            }
        }
        .padding(.top, 4)
    }

    // MARK: 个人贡献、核对清单、参与程度

    /// 从仓库生成、从旧简历导入的要点，这一栏是待填模板，正式版见到它就拦
    @ViewBuilder private func boundaryField(_ c: ClaimRow) -> some View {
        let todo = c.boundary.isEmpty || c.boundaryTodo
        let text = boundaryDrafts[c.id] ?? (c.boundaryTodo ? "" : c.boundary)
        field("个人贡献", hint: "团队做了什么，你自己做了什么") {
            VStack(alignment: .leading, spacing: 6) {
                if todo {
                    Text("未填写。填写后才能用于正式版简历。")
                        .font(D.small).foregroundStyle(D.vermilion)
                }
                ClaimEditor(text: Binding(get: { text }, set: { boundaryDrafts[c.id] = $0 }),
                            placeholder: "例：团队负责订单系统整体；库存扣减和对账是我写的")
                Button("保存") {
                    Task {
                        await model.setBoundary(c.id, text)
                        boundaryDrafts[c.id] = nil
                    }
                }
                .controlSize(.small)
                .disabled(text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                          || text.trimmingCharacters(in: .whitespacesAndNewlines) == c.boundary)
            }
        }
    }

    /// 决策 / 难点 / 验证 / 结果。只有你知道的那四项，面试追问的正是它们
    @ViewBuilder private func detailsField(_ c: ClaimRow) -> some View {
        let saved = Dictionary(uniqueKeysWithValues: c.details.map { ($0.key, $0.value ?? "") })
        let draft = detailDrafts[c.id] ?? saved
        field("核对清单", hint: "面试追问时要讲清的四件事") {
            VStack(alignment: .leading, spacing: 6) {
                ForEach(c.details, id: \.key) { d in
                    HStack(alignment: .firstTextBaseline, spacing: D.inline) {
                        Text(d.label).font(D.small)
                            .foregroundStyle((draft[d.key] ?? "").isEmpty ? D.vermilion : D.quiet)
                            .frame(width: 104, alignment: .leading)
                            .fixedSize(horizontal: false, vertical: true)
                        TextField("未填写", text: Binding(
                            get: { draft[d.key] ?? "" },
                            set: { v in
                                var m = detailDrafts[c.id] ?? saved
                                m[d.key] = v
                                detailDrafts[c.id] = m
                            }), axis: .vertical)
                            .textFieldStyle(.paper).lineLimit(1...4)
                            .frame(maxWidth: D.proseWidth - 112)
                    }
                }
                Button("保存") {
                    let v = { (k: String) -> String? in
                        let t = (draft[k] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                        return t.isEmpty ? nil : t
                    }
                    Task {
                        await model.setDetails(c.id, ClaimDetailsInput(
                            decision: v("decision"), difficulty: v("difficulty"),
                            verification: v("verification"), result: v("result")))
                        detailDrafts[c.id] = nil
                    }
                }
                .controlSize(.small)
                .disabled(draft == saved)
            }
        }
    }

    /// 账本上的参与程度。改要写原因（用下面那个备注框）：一个不要理由的下拉框会让它退化成随手调的标签
    @ViewBuilder private func levelField(_ c: ClaimRow) -> some View {
        let to = levelTo[c.id] ?? c.level
        let why = note.trimmingCharacters(in: .whitespaces)
        field("参与程度", hint: "简历措辞不能超过它。修改需在备注中写明原因") {
            HStack(spacing: D.inline) {
                Picker("", selection: Binding(get: { to }, set: { levelTo[c.id] = $0 })) {
                    ForEach(claimLevels, id: \.self) { Text($0).tag($0) }
                }
                .labelsHidden().frame(width: 150)
                Button("修改") {
                    if let lv = ClaimsSetLevelArg1(rawValue: to) {
                        Task {
                            await model.setLevel(c.id, lv, why)
                            levelTo[c.id] = nil
                        }
                    }
                }
                .controlSize(.small).disabled(to == c.level || why.isEmpty)
            }
        }
    }

    private static let fieldWord = [
        "verification_status": "状态", "responsibility_level": "参与程度", "candidate_wording": "简历措辞",
        "boundary": "个人贡献", "interview_details": "核对清单", "last_verified": "核实日期",
    ]

    /// 修改记录一行：核对清单是一段 JSON，不印原文
    private func eventText(_ e: ClaimEventRow) -> String {
        let name = Self.fieldWord[e.field] ?? e.field
        if e.from == nil { return "添加 · \(e.to ?? "")" }
        if e.field == "interview_details" { return "\(name)已修改" }
        let short = { (s: String?) -> String in
            let v = (s ?? "").isEmpty ? "空" : s!
            return v.count > 24 ? String(v.prefix(24)) + "…" : v
        }
        return "\(name)：\(short(e.from)) → \(short(e.to))"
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
                        let lower = Array(claimLevels.prefix(while: { $0 != c.level }))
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
