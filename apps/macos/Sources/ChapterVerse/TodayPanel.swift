import SwiftUI

/// 今日 = 动作清单，不是图表页。
///
/// 每一条都必须点进去有明确的下一步。**放了折线图的今日页，第三天就没人开了。**
///
/// 排序是有讲究的：日程排最上面 —— 「今天几点面」是唯一一件错过就补不回来的事，
/// 其余几条都是「今天不做明天做也行」。
struct TodayPanel: View {
    @ObservedObject var model: AppModel
    @Binding var panel: Panel
    @State private var blessNote: [String: String] = [:]

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: D.between) {
                PanelHeader(title: "今日", summary: Self.todayWord())
                if let t = model.today {
                    schedules
                    // 待办一条一条排下来，中间一道发丝线。页边的数就是这一条欠了几件
                    VStack(alignment: .leading, spacing: 0) {
                        ForEach(Array(items(t).enumerated()), id: \.offset) { i, item in
                            if i > 0 { Divider().overlay(D.rule).padding(.leading, 72) }
                            item.padding(.vertical, D.group + 4)
                        }
                    }
                    if nothingToDo(t) {
                        Empty(text: "没有待办事项。"
                              + (t.newToday == 0 ? "今天暂无新岗位，可前往岗位池添加。" : ""))
                    }
                } else {
                    Empty(text: "正在读取…")
                }
            }
            .panelSurface()
        }
        .background(D.paper)
    }

    /// 按先后排好的待办。排序见文件头：日程已经单独放在最上面，
    /// 下面是「今天不做明天做也行」的那些，新岗位垫底 —— 它是结果，不是欠的
    private func items(_ t: TodaySummary) -> [AnyView] {
        var out: [AnyView] = []
        if unconfirmed > 0 { out.append(AnyView(pendingEvents)) }
        if !stale.isEmpty { out.append(AnyView(staleApplications)) }
        if let d = model.drillBoard, d.dueNow > 0 { out.append(AnyView(dueDrill(d))) }
        for g in model.guards where g.firstRunPending && g.firstRunAttempts > 0 {
            out.append(AnyView(firstRunGuard(g)))
        }
        for g in model.guards where g.locked { out.append(AnyView(lockedGuard(g))) }
        if t.unscored > 0 { out.append(AnyView(unscored(t))) }
        if !t.brokenSources.isEmpty { out.append(AnyView(brokenSources(t))) }
        if t.pendingAliases > 0 { out.append(AnyView(pendingAliases(t))) }
        out.append(AnyView(newJobs(t)))
        return out
    }

    private func nothingToDo(_ t: TodaySummary) -> Bool {
        t.newToday == 0 && t.unscored == 0 && t.brokenSources.isEmpty && t.pendingAliases == 0
            && model.upcoming.isEmpty && unconfirmed == 0 && (model.drillBoard?.dueNow ?? 0) == 0
            && model.guards.allSatisfy { !$0.locked && !($0.firstRunPending && $0.firstRunAttempts > 0) }
    }

    private var unconfirmed: Int {
        model.pipeline.reduce(0) { $0 + Int($1.unconfirmedEvents) }
    }

    private var stale: [PipelineRow] {
        model.pipeline.filter { $0.daysSince >= 14 && $0.status == "sent" }
    }

    // MARK: 接下来要面的

    @ViewBuilder private var schedules: some View {
        if !model.upcoming.isEmpty {
            VStack(alignment: .leading, spacing: 0) {
                SectionHead(text: "即将面试", count: model.upcoming.count)
                    .padding(.bottom, D.inline)
                ForEach(model.upcoming, id: \.id) { s in
                    HStack(alignment: .firstTextBaseline, spacing: D.group + 4) {
                        // 24 小时内的上朱：这是唯一一件错过就补不回来的事
                        VStack(alignment: .trailing, spacing: 2) {
                            Text(Self.dayWord(s.startAt)).font(D.display(17))
                                .foregroundStyle(s.hoursAway >= 0 && s.hoursAway < 24 ? D.vermilion : D.ink)
                            Text(Self.hhmm(s.startAt))
                                .font(D.small).monospacedDigit().foregroundStyle(D.quiet)
                        }
                        .frame(width: 56, alignment: .trailing)
                        VStack(alignment: .leading, spacing: 3) {
                            Text("\(s.company) · \(s.title)").font(D.bodyEmph)
                            Text([s.round, s.location ?? "", Self.away(s.hoursAway)]
                                .filter { !$0.isEmpty }.joined(separator: " · "))
                                .font(D.small).foregroundStyle(D.quiet)
                            HStack(spacing: D.inline) {
                                // 有包就「备战」，没有就生成 —— 生成是人点的这一下，不会自动发生
                                if let pid = s.latestPrepPackId {
                                    Button("打开备面资料") { Task { await model.openPrep(pid) } }
                                        .buttonStyle(.ink)
                                } else {
                                    Button("生成备面资料") {
                                        Task { await model.createPrep(s.applicationId, scheduleId: s.id) }
                                    }
                                    .buttonStyle(.ink).disabled(model.busy)
                                }
                                Button("查看投递") { panel = .apply }
                            }
                            .controlSize(.small).padding(.top, 5)
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                    }
                    .padding(.vertical, D.group)
                    Divider().overlay(D.rule).padding(.leading, 72)
                }
                // 排期是本地真源，日历文件只是导出物
                Text("面试时间仅保存在本机，不读取系统日历。")
                    .font(D.tiny).foregroundStyle(D.faint).padding(.top, 6).padding(.leading, 72)
            }
        }
    }

    // MARK: 等你点头的事件

    private var pendingEvents: some View {
        AgendaItem(figure: "\(unconfirmed)", owed: true, title: "条进展待确认") {
            // 确认之前它们不改状态、不进漏斗 —— 一封「很遗憾」可能是另一个岗位的
            Prose(text: "从邮件中识别的进展，确认后才会更新投递状态。",
                  font: D.small).foregroundStyle(D.quiet)
            Button("前往确认") { panel = .apply }
                .buttonStyle(.ink).controlSize(.small).padding(.top, 2)
        }
    }

    private var staleApplications: some View {
        AgendaItem(figure: "\(stale.count)", owed: true, title: "份投递超过两周无进展") {
            // 「没回复」和「我没记」长得一模一样
            Prose(text: "请检查是否有未记录的进展，再决定是否跟进。",
                  font: D.small).foregroundStyle(D.quiet)
            VStack(alignment: .leading, spacing: 0) {
                ForEach(stale.prefix(5), id: \.id) { r in
                    HStack(alignment: .firstTextBaseline, spacing: D.inline) {
                        Text("\(Int(r.daysSince)) 天")
                            .font(D.small).monospacedDigit().foregroundStyle(D.vermilion)
                            .frame(width: 44, alignment: .leading)
                        Text("\(r.company) · \(r.title)").font(D.small)
                        Text(Words.channel(r.channel)).font(D.tiny).foregroundStyle(D.faint)
                        Spacer(minLength: D.inline)
                        Button("查看") { panel = .apply }.controlSize(.small)
                    }
                    .padding(.vertical, 5)
                }
            }
        }
    }

    private func dueDrill(_ d: DrillBoard) -> some View {
        AgendaItem(figure: "\(Int(d.dueNow))", owed: true, title: "道题待复习") {
            Prose(text: "按复习计划今天到期的题目，真实面试中答错的优先。",
                  font: D.small).foregroundStyle(D.quiet)
            Button("开始复习") { panel = .practice }
                .buttonStyle(.ink).controlSize(.small).padding(.top, 2)
        }
    }

    // MARK: 新增高分岗位

    private func newJobs(_ t: TodaySummary) -> some View {
        AgendaItem(figure: "\(Int(t.newHighScore))", title: "个新增高分岗位") {
            Text("24 小时内新增且不低于 \(Int(t.highScoreThreshold)) 分 · 今日共新增 \(Int(t.newToday)) 个")
                .font(D.small).monospacedDigit().foregroundStyle(D.quiet)
            HStack(spacing: D.inline) {
                Button(model.busy ? "正在采集…" : "采集") { Task { await model.collect() } }
                    .disabled(model.busy)
                Button(model.busy ? "正在评分…" : "评分") { Task { await model.scoreJobs() } }
                    .disabled(model.busy)
            }
            .controlSize(.small).padding(.top, 2)
            if !t.topNew.isEmpty {
                VStack(alignment: .leading, spacing: 0) {
                    ForEach(t.topNew, id: \.jobId) { j in
                        HStack(alignment: .firstTextBaseline, spacing: D.group) {
                            Text(j.finalScore.map { String(Int($0)) } ?? "—")
                                .font(D.figureSmall).frame(width: 32, alignment: .leading)
                            VStack(alignment: .leading, spacing: 1) {
                                Text("\(j.company) · \(j.title)").font(D.small)
                                Text([j.city ?? "", j.salaryRaw ?? "薪资未注明"]
                                    .filter { !$0.isEmpty }.joined(separator: " · "))
                                    .font(D.tiny).foregroundStyle(D.faint)
                            }
                            Spacer(minLength: D.inline)
                            // 覆盖率低说明这份 JD 披露得少，分数别当真
                            if let c = j.coverage, c < 0.5 {
                                StateWord(text: "置信度 \(Int(c * 100))%", owed: true)
                            }
                            Button("查看") { panel = .jobs }.controlSize(.small)
                        }
                        .padding(.vertical, 6)
                    }
                }
                .padding(.top, 4)
            }
        }
    }

    // MARK: 首轮闸门

    private func firstRunGuard(_ g: GuardRow) -> some View {
        AgendaItem(symbol: "eye", owed: true, title: "\(g.platform) 首次采集待确认") {
            // 系统已经替你把第一次压到 1 条了，接下来只有你能判断那一条对不对。
            // 放在今日而不是设置里：一个躺在设置页里的待办等于没有待办
            Prose(text: "首次采集只收录 1 个岗位。请在岗位池中检查城市、岗位类型和职位描述是否符合预期，确认后才会正常采集。",
                  font: D.small).foregroundStyle(D.quiet)
            TextField("备注（选填）",
                      text: Binding(
                        get: { blessNote[g.platform] ?? "" },
                        set: { blessNote[g.platform] = $0 }))
                .textFieldStyle(.paper).frame(maxWidth: 460)
            HStack(spacing: D.inline) {
                Button("确认") {
                    Task { await model.bless(g.platform, blessNote[g.platform] ?? "") }
                }
                .buttonStyle(.ink).disabled(model.busy)
                Button("查看岗位") { panel = .jobs }
            }
            .controlSize(.small)
        }
    }

    private func lockedGuard(_ g: GuardRow) -> some View {
        AgendaItem(symbol: "lock", owed: true, title: "\(g.platform) 遇到验证，已暂停采集") {
            Prose(text: g.lockReason ?? g.lockKind ?? "未知原因", font: D.small)
                .foregroundStyle(D.vermilion)
            // 对方刚告诉你它注意到你了，这时候重试是最糟的选择
            Prose(text: "采集不会自动恢复。建议间隔一段时间后再手动恢复。",
                  font: D.small).foregroundStyle(D.quiet)
            Button("恢复采集") { Task { await model.unlockGuard(g.platform) } }
                .controlSize(.small).disabled(model.busy)
        }
    }

    // MARK: 其余提醒

    private func unscored(_ t: TodaySummary) -> some View {
        AgendaItem(figure: "\(Int(t.unscored))", owed: true, title: "个岗位待评分") {
            // 改了规则之后旧分数不可比
            Prose(text: "新采集的岗位或评分规则变更后，需要重新评分。",
                  font: D.small).foregroundStyle(D.quiet)
            Button(model.busy ? "正在评分…" : "立即评分") { Task { await model.scoreJobs() } }
                .buttonStyle(.ink).controlSize(.small).disabled(model.busy)
        }
    }

    private func brokenSources(_ t: TodaySummary) -> some View {
        AgendaItem(figure: "\(t.brokenSources.count)", owed: true, title: "个岗位来源连续失败") {
            Prose(text: "连续失败通常是网站改版所致，请检查对应页面。",
                  font: D.small).foregroundStyle(D.quiet)
            ForEach(t.brokenSources, id: \.sourceId) { s in
                VStack(alignment: .leading, spacing: 1) {
                    HStack(spacing: D.inline) {
                        Text(model.sources.first { $0.id == s.sourceId }.map(sourceName) ?? s.sourceId).font(D.small)
                        StateWord(text: "连续失败 \(Int(s.consecutiveFailures))", owed: true)
                    }
                    if let e = s.lastError, !e.isEmpty {
                        Prose(text: String(e.prefix(160)), font: D.tiny)
                            .foregroundStyle(D.faint)
                    }
                }
            }
        }
    }

    private func pendingAliases(_ t: TodaySummary) -> some View {
        AgendaItem(figure: "\(Int(t.pendingAliases))", owed: true, title: "个公司别名待确认") {
            // 指纹会猜错，而猜错的后果是两家公司被合成一家、岗位去重跟着错
            Prose(text: "这些公司名已自动归并到已有公司，可能存在误判。",
                  font: D.small).foregroundStyle(D.quiet)
        }
    }

    /// 「9 月 30 日 · 星期三」。今日页该先告诉你今天是哪天
    static func todayWord() -> String {
        let f = DateFormatter()
        f.locale = Locale(identifier: "zh_CN")
        f.dateFormat = "M 月 d 日 · EEEE"
        return f.string(from: Date())
    }

    // MARK: 日期

    /// 今天 / 明天 / 后天 / 几月几日。一个「10-08 14:00」要你自己算今天是几号
    static func dayWord(_ iso: String) -> String {
        guard let d = parse(iso) else { return String(iso.prefix(10)) }
        let cal = Calendar.current
        let days = cal.dateComponents([.day], from: cal.startOfDay(for: Date()),
                                      to: cal.startOfDay(for: d)).day ?? 0
        switch days {
        case 0: return "今天"
        case 1: return "明天"
        case 2: return "后天"
        default:
            let c = cal.dateComponents([.month, .day], from: d)
            return "\(c.month ?? 0) 月 \(c.day ?? 0) 日"
        }
    }

    static func hhmm(_ iso: String) -> String {
        guard let d = parse(iso) else { return "" }
        let c = Calendar.current.dateComponents([.hour, .minute], from: d)
        return String(format: "%02d:%02d", c.hour ?? 0, c.minute ?? 0)
    }

    static func away(_ hours: Double) -> String {
        if hours < 0 { return "进行中" }
        if hours < 24 { return "\(Int(hours.rounded())) 小时后" }
        return "\(Int((hours / 24).rounded())) 天后"
    }

    private static func parse(_ iso: String) -> Date? {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let d = f.date(from: iso) { return d }
        f.formatOptions = [.withInternetDateTime]
        if let d = f.date(from: iso) { return d }
        // 本地时间写法（没有时区后缀）—— 排期存的是本机时间，不是 UTC
        let g = DateFormatter()
        g.dateFormat = "yyyy-MM-dd'T'HH:mm:ss"
        g.locale = Locale(identifier: "en_US_POSIX")
        return g.date(from: iso) ?? {
            g.dateFormat = "yyyy-MM-dd HH:mm:ss"
            return g.date(from: iso)
        }()
    }
}
