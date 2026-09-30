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
                PanelHeader(title: "今日", summary: "只列需要你动手的事。")
                if let t = model.today {
                    schedules
                    pendingEvents
                    staleApplications
                    dueDrill
                    newJobs(t)
                    firstRunGuards
                    lockedGuards
                    unscored(t)
                    brokenSources(t)
                    pendingAliases(t)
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

    private func nothingToDo(_ t: TodaySummary) -> Bool {
        t.newToday == 0 && t.unscored == 0 && t.brokenSources.isEmpty && t.pendingAliases == 0
            && model.upcoming.isEmpty && unconfirmed == 0 && (model.drillBoard?.dueNow ?? 0) == 0
            && model.guards.allSatisfy { !$0.locked && !($0.firstRunPending && $0.firstRunAttempts > 0) }
    }

    private var unconfirmed: Int {
        model.pipeline.reduce(0) { $0 + Int($1.unconfirmedEvents) }
    }

    // MARK: 接下来要面的

    @ViewBuilder private var schedules: some View {
        if !model.upcoming.isEmpty {
            VStack(alignment: .leading, spacing: 0) {
                SectionHead(text: "接下来要面的", count: model.upcoming.count)
                    .padding(.bottom, D.inline)
                ForEach(model.upcoming, id: \.id) { s in
                    LedgerRow(dense: true, leadWidth: 128) {
                        HStack(spacing: D.inline) {
                            // 24 小时内的上朱：这是唯一一件错过就补不回来的事
                            Text(Self.dayWord(s.startAt))
                                .font(D.bodyEmph)
                                .foregroundStyle(s.hoursAway >= 0 && s.hoursAway < 24
                                                 ? D.vermilion : D.ink)
                            Text(Self.hhmm(s.startAt))
                                .font(D.small).monospacedDigit().foregroundStyle(D.quiet)
                        }
                    } content: {
                        HStack(alignment: .firstTextBaseline, spacing: D.inline) {
                            Text(s.round).font(D.small).foregroundStyle(D.quiet)
                            Text("\(s.company) · \(s.title)").font(D.small)
                            if let l = s.location, !l.isEmpty {
                                Text(l).font(D.tiny).foregroundStyle(D.faint)
                            }
                            Spacer(minLength: D.inline)
                            Text(Self.away(s.hoursAway))
                                .font(D.tiny).monospacedDigit().foregroundStyle(D.faint)
                            // 有包就「备战」，没有就生成 —— 生成是人点的这一下，不会自动发生
                            if let pid = s.latestPrepPackId {
                                Button("备战") { Task { await model.openPrep(pid) } }.controlSize(.small)
                            } else {
                                Button("生成备战包") {
                                    Task { await model.createPrep(s.applicationId, scheduleId: s.id) }
                                }
                                .controlSize(.small).disabled(model.busy)
                            }
                            Button("看这次投递") { panel = .apply }.controlSize(.small)
                        }
                    }
                    Divider().overlay(D.rule)
                }
                // 排期是本地真源，日历文件只是导出物
                Text("时间存在本机，不读你的系统日历。")
                    .font(D.tiny).foregroundStyle(D.faint).padding(.top, 4)
            }
        }
    }

    // MARK: 等你点头的事件

    @ViewBuilder private var pendingEvents: some View {
        if unconfirmed > 0 {
            VStack(alignment: .leading, spacing: D.inline) {
                SectionHead(text: "\(unconfirmed) 条事件等你确认")
                // 确认之前它们不改状态、不进漏斗 —— 一封「很遗憾」可能是另一个岗位的
                Prose(text: "邮件解析出来的。确认之前它们不改投递状态、也不进漏斗 —— 一封「很遗憾」可能说的是另一个岗位，所以这一步必须有人点。",
                      font: D.small).foregroundStyle(D.quiet)
                Button("去投递管线确认") { panel = .apply }.buttonStyle(.borderedProminent)
            }
        }
    }

    @ViewBuilder private var staleApplications: some View {
        let stale = model.pipeline.filter { $0.daysSince >= 14 && $0.status == "sent" }
        if !stale.isEmpty {
            VStack(alignment: .leading, spacing: 0) {
                SectionHead(text: "\(stale.count) 份投出去超过两周没动静")
                // 「没回复」和「我没记」长得一模一样
                Prose(text: "先去看一眼是不是漏记了事件，确实没动静再决定要不要跟进 —— 这个工具不会替你联系 HR。",
                      font: D.small).foregroundStyle(D.quiet).padding(.bottom, D.inline)
                ForEach(stale.prefix(5), id: \.id) { r in
                    LedgerRow(dense: true, leadWidth: 64) {
                        Text("\(Int(r.daysSince)) 天")
                            .font(D.small).monospacedDigit().foregroundStyle(D.vermilion)
                    } content: {
                        HStack(alignment: .firstTextBaseline, spacing: D.inline) {
                            Text("\(r.company) · \(r.title)").font(D.small)
                            Spacer(minLength: D.inline)
                            Text(r.channel).font(D.tiny).foregroundStyle(D.faint)
                            Button("去看") { panel = .apply }.controlSize(.small)
                        }
                    }
                    Divider().overlay(D.rule)
                }
            }
        }
    }

    @ViewBuilder private var dueDrill: some View {
        if let d = model.drillBoard, d.dueNow > 0 {
            VStack(alignment: .leading, spacing: D.inline) {
                SectionHead(text: "今天该复习 \(Int(d.dueNow)) 题")
                Prose(text: "按间隔重复排到今天的。真实面试里答错过的排最前 —— 那是有人真的拿它筛过你。",
                      font: D.small).foregroundStyle(D.quiet)
                Button("去练") { panel = .practice }.buttonStyle(.borderedProminent)
            }
        }
    }

    // MARK: 新增高分岗位

    @ViewBuilder private func newJobs(_ t: TodaySummary) -> some View {
        VStack(alignment: .leading, spacing: D.group) {
            SectionHead(text: "新增高分岗位")
            HStack(alignment: .bottom, spacing: D.between) {
                Figure(value: Int(t.newHighScore), label: "24 小时内新增且 ≥ \(Int(t.highScoreThreshold)) 分")
                Text("共新增 \(Int(t.newToday)) 个")
                    .font(D.small).monospacedDigit().foregroundStyle(D.faint)
                Spacer()
                Button(model.busy ? "采集中…" : "采集") { Task { await model.collect() } }
                    .controlSize(.small).disabled(model.busy)
                Button(model.busy ? "打分中…" : "打分") { Task { await model.scoreJobs() } }
                    .controlSize(.small).disabled(model.busy)
            }
            ForEach(t.topNew, id: \.jobId) { j in
                LedgerRow(dense: true, leadWidth: 48) {
                    Text(j.finalScore.map { String(Int($0)) } ?? "—")
                        .font(D.bodyEmph).monospacedDigit()
                } content: {
                    HStack(alignment: .firstTextBaseline, spacing: D.inline) {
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
                }
                Divider().overlay(D.rule)
            }
        }
    }

    // MARK: 首轮闸门

    @ViewBuilder private var firstRunGuards: some View {
        ForEach(model.guards.filter { $0.firstRunPending && $0.firstRunAttempts > 0 },
                id: \.platform) { g in
            VStack(alignment: .leading, spacing: D.inline) {
                SectionHead(text: "\(g.platform)：首轮采了 1 条，等你看一眼")
                // 系统已经替你把第一次压到 1 条了，接下来只有你能判断那一条对不对。
                // 放在今日而不是设置里：一个躺在设置页里的待办等于没有待办
                Prose(text: "一个平台第一次采集，什么都还没验证过：城市对不对、岗位类型对不对、拿回来的是不是你想投的那种。所以第一次只开 1 页、只收 1 条。去岗位池看那一条，确认没问题再放行。",
                      font: D.small).foregroundStyle(D.quiet)
                HStack(spacing: D.inline) {
                    TextField("看到的是什么？（可留空，但写一句，将来出事时你会想知道当时看的是什么）",
                              text: Binding(
                                get: { blessNote[g.platform] ?? "" },
                                set: { blessNote[g.platform] = $0 }))
                        .textFieldStyle(.roundedBorder).frame(maxWidth: 420)
                    Button("先去看那一条") { panel = .jobs }.controlSize(.small)
                    Button("看过了，放行") {
                        Task { await model.bless(g.platform, blessNote[g.platform] ?? "") }
                    }
                    .buttonStyle(.borderedProminent).disabled(model.busy)
                }
            }
        }
    }

    @ViewBuilder private var lockedGuards: some View {
        ForEach(model.guards.filter(\.locked), id: \.platform) { g in
            VStack(alignment: .leading, spacing: D.inline) {
                SectionHead(text: "\(g.platform) 被风控挡下了，已上锁")
                Prose(text: g.lockReason ?? g.lockKind ?? "未知原因", font: D.small)
                    .foregroundStyle(D.vermilion)
                // 对方刚告诉你它注意到你了，这时候重试是最糟的选择
                Prose(text: "不会自动恢复，也不会尝试绕过。隔一阵子、换个时间，再由你手动解开。",
                      font: D.small).foregroundStyle(D.quiet)
                Button("我知道了，解锁") { Task { await model.unlockGuard(g.platform) } }
                    .controlSize(.small).disabled(model.busy)
            }
        }
    }

    // MARK: 其余提醒

    @ViewBuilder private func unscored(_ t: TodaySummary) -> some View {
        if t.unscored > 0 {
            VStack(alignment: .leading, spacing: D.inline) {
                SectionHead(text: "\(Int(t.unscored)) 个岗位还没打分")
                // 改了规则之后旧分数不可比
                Prose(text: "采集之后没跑过打分，或者你改了打分规则。改了规则之后旧分数不可比，要重算一遍才对得上账。",
                      font: D.small).foregroundStyle(D.quiet)
                Button(model.busy ? "打分中…" : "现在打分") { Task { await model.scoreJobs() } }
                    .controlSize(.small).disabled(model.busy)
            }
        }
    }

    @ViewBuilder private func brokenSources(_ t: TodaySummary) -> some View {
        if !t.brokenSources.isEmpty {
            VStack(alignment: .leading, spacing: D.inline) {
                SectionHead(text: "采集源异常", count: t.brokenSources.count)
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
    }

    @ViewBuilder private func pendingAliases(_ t: TodaySummary) -> some View {
        if t.pendingAliases > 0 {
            VStack(alignment: .leading, spacing: D.inline) {
                SectionHead(text: "\(Int(t.pendingAliases)) 个公司别名待确认")
                // 指纹会猜错，而猜错的后果是两家公司被合成一家、岗位去重跟着错
                Prose(text: "系统按指纹把它们归并到了已有公司名下。指纹会猜错，而猜错的后果是两家不同的公司被合成一家，岗位去重也跟着错。",
                      font: D.small).foregroundStyle(D.quiet)
                Prose(text: "公司归并的人工确认界面还没做。在那之前，同一家公司的不同写法可能被当成两家。",
                      font: D.tiny).foregroundStyle(D.faint)
            }
        }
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
