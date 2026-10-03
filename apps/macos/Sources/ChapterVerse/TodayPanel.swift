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
                PanelHeader(title: "今日", summary: "\(Self.todayWord()) · 只列需要你动手的事。")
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
                        Empty(text: "没有待办。"
                              + (t.newToday == 0 ? "今天还没有新岗位 —— 去岗位池采集，或者粘一份 JD 进来。" : ""))
                    }
                } else {
                    Empty(text: "读取中…")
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
                SectionHead(text: "接下来要面的", count: model.upcoming.count)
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
                                    Button("打开备战包") { Task { await model.openPrep(pid) } }
                                        .buttonStyle(.ink)
                                } else {
                                    Button("生成备战包") {
                                        Task { await model.createPrep(s.applicationId, scheduleId: s.id) }
                                    }
                                    .buttonStyle(.ink).disabled(model.busy)
                                }
                                Button("看这次投递") { panel = .apply }
                            }
                            .controlSize(.small).padding(.top, 5)
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                    }
                    .padding(.vertical, D.group)
                    Divider().overlay(D.rule).padding(.leading, 72)
                }
                // 排期是本地真源，日历文件只是导出物
                Text("时间存在本机，不读你的系统日历。")
                    .font(D.tiny).foregroundStyle(D.faint).padding(.top, 6).padding(.leading, 72)
            }
        }
    }

    // MARK: 等你点头的事件

    private var pendingEvents: some View {
        AgendaItem(figure: "\(unconfirmed)", owed: true, title: "条事件等你确认") {
            // 确认之前它们不改状态、不进漏斗 —— 一封「很遗憾」可能是另一个岗位的
            Prose(text: "邮件解析出来的。确认之前它们不改投递状态、也不进漏斗 —— 一封「很遗憾」可能说的是另一个岗位，所以这一步必须有人点。",
                  font: D.small).foregroundStyle(D.quiet)
            Button("去投递管线确认") { panel = .apply }
                .buttonStyle(.ink).controlSize(.small).padding(.top, 2)
        }
    }

    private var staleApplications: some View {
        AgendaItem(figure: "\(stale.count)", owed: true, title: "份投出去超过两周没动静") {
            // 「没回复」和「我没记」长得一模一样
            Prose(text: "先去看一眼是不是漏记了事件，确实没动静再决定要不要跟进 —— 这个工具不会替你联系 HR。",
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
                        Button("去看") { panel = .apply }.controlSize(.small)
                    }
                    .padding(.vertical, 5)
                }
            }
        }
    }

    private func dueDrill(_ d: DrillBoard) -> some View {
        AgendaItem(figure: "\(Int(d.dueNow))", owed: true, title: "道题今天该复习") {
            Prose(text: "按间隔重复排到今天的。真实面试里答错过的排最前 —— 那是有人真的拿它筛过你。",
                  font: D.small).foregroundStyle(D.quiet)
            Button("去练") { panel = .practice }
                .buttonStyle(.ink).controlSize(.small).padding(.top, 2)
        }
    }

    // MARK: 新增高分岗位

    private func newJobs(_ t: TodaySummary) -> some View {
        AgendaItem(figure: "\(Int(t.newHighScore))", title: "个新增高分岗位") {
            Text("24 小时内新增、且不低于 \(Int(t.highScoreThreshold)) 分 · 今天一共新增 \(Int(t.newToday)) 个")
                .font(D.small).monospacedDigit().foregroundStyle(D.quiet)
            HStack(spacing: D.inline) {
                Button(model.busy ? "采集中…" : "采集") { Task { await model.collect() } }
                    .disabled(model.busy)
                Button(model.busy ? "打分中…" : "打分") { Task { await model.scoreJobs() } }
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
                                Text([j.city ?? "", j.salaryRaw ?? "薪资未披露"]
                                    .filter { !$0.isEmpty }.joined(separator: " · "))
                                    .font(D.tiny).foregroundStyle(D.faint)
                            }
                            Spacer(minLength: D.inline)
                            // 覆盖率低说明这份 JD 披露得少，分数别当真
                            if let c = j.coverage, c < 0.5 {
                                StateWord(text: "低置信 \(Int(c * 100))%", owed: true)
                            }
                            Button("去看") { panel = .jobs }.controlSize(.small)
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
        AgendaItem(symbol: "eye", owed: true, title: "\(g.platform)：首轮采了 1 条，等你看一眼") {
            // 系统已经替你把第一次压到 1 条了，接下来只有你能判断那一条对不对。
            // 放在今日而不是设置里：一个躺在设置页里的待办等于没有待办
            Prose(text: "一个平台第一次采集，什么都还没验证过：城市对不对、岗位类型对不对、拿回来的是不是你想投的那种。所以第一次只开 1 页、只收 1 条。去岗位池看那一条，确认没问题再放行。",
                  font: D.small).foregroundStyle(D.quiet)
            TextField("看到的是什么？（可留空，但写一句，将来出事时你会想知道当时看的是什么）",
                      text: Binding(
                        get: { blessNote[g.platform] ?? "" },
                        set: { blessNote[g.platform] = $0 }))
                .textFieldStyle(.roundedBorder).frame(maxWidth: 460)
            HStack(spacing: D.inline) {
                Button("看过了，放行") {
                    Task { await model.bless(g.platform, blessNote[g.platform] ?? "") }
                }
                .buttonStyle(.ink).disabled(model.busy)
                Button("先去看那一条") { panel = .jobs }
            }
            .controlSize(.small)
        }
    }

    private func lockedGuard(_ g: GuardRow) -> some View {
        AgendaItem(symbol: "lock", owed: true, title: "\(g.platform) 被风控挡下了，已上锁") {
            Prose(text: g.lockReason ?? g.lockKind ?? "未知原因", font: D.small)
                .foregroundStyle(D.vermilion)
            // 对方刚告诉你它注意到你了，这时候重试是最糟的选择
            Prose(text: "不会自动恢复，也不会尝试绕过。隔一阵子、换个时间，再由你手动解开。",
                  font: D.small).foregroundStyle(D.quiet)
            Button("我知道了，解锁") { Task { await model.unlockGuard(g.platform) } }
                .controlSize(.small).disabled(model.busy)
        }
    }

    // MARK: 其余提醒

    private func unscored(_ t: TodaySummary) -> some View {
        AgendaItem(figure: "\(Int(t.unscored))", owed: true, title: "个岗位还没打分") {
            // 改了规则之后旧分数不可比
            Prose(text: "采集之后没跑过打分，或者你改了打分规则。改了规则之后旧分数不可比，要重算一遍才对得上账。",
                  font: D.small).foregroundStyle(D.quiet)
            Button(model.busy ? "打分中…" : "现在打分") { Task { await model.scoreJobs() } }
                .buttonStyle(.ink).controlSize(.small).disabled(model.busy)
        }
    }

    private func brokenSources(_ t: TodaySummary) -> some View {
        AgendaItem(figure: "\(t.brokenSources.count)", owed: true, title: "个采集源连续失败") {
            Prose(text: "连续失败三次以上通常意味着对方改版了。去看一眼页面再动采集器，别硬猜结构。",
                  font: D.small).foregroundStyle(D.quiet)
            ForEach(t.brokenSources, id: \.sourceId) { s in
                VStack(alignment: .leading, spacing: 1) {
                    HStack(spacing: D.inline) {
                        Text(s.sourceId).font(D.small)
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
            Prose(text: "系统按指纹把它们归并到了已有公司名下。指纹会猜错，而猜错的后果是两家不同的公司被合成一家，岗位去重也跟着错。",
                  font: D.small).foregroundStyle(D.quiet)
            Prose(text: "公司归并的人工确认界面还没做。在那之前，同一家公司的不同写法可能被当成两家。",
                  font: D.tiny).foregroundStyle(D.faint)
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
