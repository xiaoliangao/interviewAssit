import SwiftUI

/// 岗位池的首页：右边没选岗位的时候摆这一页。
///
/// 2026-10-04 用户：「最开始右边的空白不美观」「岗位池应该怎么使用」「怎么让 agent 去采集？就点一个去采集吗？
/// 我也看不到具体工作过程，也没有设置目标的地方」。以前把岗位弄进来的五六个入口全挤在 320 宽那一栏的抬头里
/// （录入、让助手采、查一遍、管理订阅、采集源、口径复盘、详情 | 浏览器），而右边最宽的地方只有一句「选一个岗位」。
/// 现在左边那一栏只管看岗位，怎么用、从哪弄进来都在这一页 —— 助手的目标也就地写，不藏在一张 sheet 里。
///
/// 每一块读起来是同一个顺序：标题 → 一句它是什么 → 现在怎么样 → 能点什么。按钮放在字的下面、靠左 ——
/// 第一版把按钮推到 780 宽那一行的最右端，字挤在左边折成两行，眼睛得横穿整页才找得到要点哪颗（用户说太紧凑）
struct PoolHome: View {
    @ObservedObject var model: AppModel
    @Binding var selected: String?
    @State private var manual = false
    @State private var subscribing = false
    @State private var sourcesOpen = false
    @State private var reviewing = false

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                PanelHeader(title: "找岗位", summary: summary) { EmptyView() }
                if let f = model.failure {
                    Prose(text: f, font: D.small).foregroundStyle(D.vermilion).padding(.top, D.group)
                }
                howTo.padding(.top, D.between)
                part { AgentGoalForm(model: model) }
                part { portalBlock }
                part { bossBlock }
                part { manualBlock }
                HStack(spacing: D.group + 4) {
                    Button("口径复盘") {
                        reviewing = true
                        Task { await model.loadReview() }
                    }
                    .help("打分规则和你的真实取舍差在哪")
                    Button("采集源与自动采集") { sourcesOpen = true }
                        .help("全部采集源、采集目标（招聘类型、城市、关键词）和自动采集的节奏")
                    Spacer()
                }
                .buttonStyle(.note)
                .padding(.top, D.between)
            }
            .panelSurface()
        }
        .background(D.paper)
        .paperSheet(isPresented: $manual) { ManualJobSheet(model: model, open: $manual, selected: $selected) }
        .paperSheet(isPresented: $subscribing) { PortalSheet(model: model, open: $subscribing) }
        .paperSheet(isPresented: $sourcesOpen) { SourcesSheet(model: model, open: $sourcesOpen) }
        .paperSheet(isPresented: $reviewing) { ReviewSheet(model: model, open: $reviewing) }
    }

    private var summary: String {
        let n = model.jobs.count
        return n == 0
            ? "岗位池回答「市场上有什么值得投」。池子还是空的 —— 先用下面任意一种把岗位弄进来。"
            : "岗位池回答「市场上有什么值得投」。左边 \(n) 个岗位按公司分好了堆、按分数排好了序；这一页管怎么把更多岗位弄进来。"
    }

    /// 一块和一块之间一道发丝线：这一页是几件并列的事，不是一篇连着读的文章
    private func part<Content: View>(@ViewBuilder _ content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            Rectangle().fill(D.rule).frame(height: 1)
            content().padding(.top, D.between - 4)
        }
        .padding(.top, D.between)
    }

    /// 四步。每一步只说「在哪、点什么」，不解释原理
    private var howTo: some View {
        VStack(alignment: .leading, spacing: D.group) {
            SectionHead(text: "怎么用")
            VStack(alignment: .leading, spacing: 10) {
                step(1, "把岗位弄进来", "下面四种任选：让助手找、订阅官网、采 BOSS、自己录")
                step(2, "在左边挑", "点开一个看分数和逐项证据。不想投的点「不投这个」，录错的点「删除」")
                step(3, "亲手投", "详情里点「在官网上打开」或「在 BOSS 上打开」，在页面里自己填表、打招呼")
                step(4, "回来记一笔", "浏览器右栏点「记录这次投递」，它进投递管线，当时的 JD 和简历冻结下来")
            }
        }
    }

    private func step(_ n: Int, _ title: String, _ how: String) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: D.group) {
            Text("\(n)").font(.system(size: 13, design: .serif)).monospacedDigit().foregroundStyle(D.faint)
                .frame(width: 12, alignment: .trailing)
            Text(title).font(D.bodyEmph).frame(width: 88, alignment: .leading)
            Text(how).font(D.body).foregroundStyle(D.quiet).lineSpacing(3)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    // MARK: 订阅官网

    private var portalBlock: some View {
        let subs = model.portalSources
        return block("订阅官网，自动查",
                     lead: "订阅之后跟着自动采集一起查，新岗位自己进网申那一栏。填公司名或招聘页网址，认得出它用的招聘系统就能订阅；不知道网址，订阅表里可以让助手找。",
                     status: subs.isEmpty ? nil : portalLine) {
            Button(subs.isEmpty ? "订阅一家" : "管理订阅") { subscribing = true }
            if !subs.isEmpty {
                Button(model.busy ? "查着…" : "现在查一遍") {
                    model.poolSource = .portal
                    Task { await model.collectPortals() }
                }
                .disabled(model.busy || model.agentRunning)
            }
        }
    }

    private var portalLine: String {
        let subs = model.portalSources
        let on = subs.filter(\.enabled).count
        var bits = ["订阅了 \(on) 家" + (on < subs.count ? "（\(subs.count - on) 家停着）" : "")]
        if let t = model.collectTarget, t.everyHours > 0 {
            bits.append("每 \(Int(t.everyHours)) 小时自动查")
            if let n = t.nextAutoAt { bits.append("下次 " + Words.clock(n)) }
        } else {
            bits.append("只在你点「现在查一遍」时查")
        }
        let broken = subs.filter { $0.health.consecutiveFailures >= 3 }.count
        if broken > 0 { bits.append("\(broken) 家连着失败") }
        return bits.joined(separator: " · ")
    }

    // MARK: BOSS

    private var bossBlock: some View {
        let (line, owed) = bossLine
        return block("BOSS 直聘",
                     lead: "BOSS 的岗位在内置浏览器里读。先在那里登录一次（和 Safari、Chrome 是分开的），再点「采 BOSS」，右边换成浏览器，看着它翻页。",
                     status: line, owed: owed) {
            if let s = model.bossSource {
                if s.enabled {
                    Button("打开 BOSS") {
                        model.poolSource = .boss
                        model.poolBrowser = true
                        model.openBossHome()
                    }
                    .help("在内置浏览器里打开 BOSS 首页")
                    Button(model.busy ? "采集中…" : "采 BOSS") {
                        model.poolSource = .boss
                        Task { await model.collectBoss() }
                    }
                    .disabled(model.busy || model.agentRunning)
                } else {
                    Button("打开这个源") { Task { await model.enableSource(s.id, true) } }
                }
            } else {
                Button("加上 BOSS") {
                    model.poolSource = .boss
                    Task { await model.addBossSource() }
                }
            }
        }
    }

    /// 一句话说清 BOSS 现在能不能采、卡在哪。欠你一个判断的（风控锁、首轮等放行）才上朱
    private var bossLine: (String, Bool) {
        guard let s = model.bossSource else { return ("还没加这个源。", false) }
        if !s.enabled { return ("这个源关着，不采也不自动跑。", false) }
        let g = model.guards.first { $0.platform == "boss" }
        if let g, g.locked {
            return ("撞了风控，锁着" + (g.lockReason.map { "：\($0)" } ?? "") + "。去「今日」看过再解锁。", true)
        }
        // 一次都没碰过 BOSS 时闸门表里还没有它这一行 —— 那也是「首轮还没跑」
        if g?.firstRunPending ?? (s.health.lastOkAt == nil) {
            return (g?.firstRunAttempts ?? 0) > 0
                ? ("首轮采到了，等你在「今日」看过放行。放行之后助手和自动采集才碰 BOSS。", true)
                : ("首轮还没跑。第一次只采 1 条，你看过放行之后，助手和自动采集才碰它。", false)
        }
        var bits: [String] = []
        if let ok = s.health.lastOkAt { bits.append("上次采到 " + Words.clock(ok)) }
        if let g { bits.append("今天用了 \(Int(g.usedToday))/\(Int(g.dailyLimit)) 次") }
        if bits.isEmpty { bits.append("登录过就能采") }
        return (bits.joined(separator: " · "), false)
    }

    // MARK: 自己录

    private var manualBlock: some View {
        block("自己录",
              lead: "复制来的 JD、朋友转来的岗位：填表一次一条，或者照模板一次贴好几条，录完当场打分。在内置浏览器里看到合适的官网岗位页，右栏点「收进岗位池」也行。",
              status: nil) {
            Button("录入") { manual = true }
            Button("打开浏览器") {
                model.poolBrowser = true
                model.fillEmptyBrowser()
            }
            .help("内置浏览器：地址栏里输官网的网址；BOSS 栏会先开 BOSS 首页")
        }
    }

    /// 标题 → 它是什么（正文字号）→ 现在怎么样（小一号、墨色，欠你判断时上朱）→ 按钮（靠左）
    private func block<Buttons: View>(_ title: String, lead: String, status: String?, owed: Bool = false,
                                      @ViewBuilder buttons: () -> Buttons) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            SectionHead(text: title)
            Prose(text: lead).foregroundStyle(D.quiet)
            if let status {
                Text(status).font(D.small).monospacedDigit()
                    .foregroundStyle(owed ? D.vermilion : D.ink)
                    .fixedSize(horizontal: false, vertical: true)
            }
            HStack(spacing: D.inline) { buttons() }.padding(.top, 4)
        }
    }
}

/// 「让助手找」：目标、去哪儿找、收几个，就在首页上写 —— 以前藏在一张 sheet 里，用户以为「没有设置目标的地方」。
///
/// 开始之后右边换成浏览器：网页是它正在看的那一页，右栏是它每一步想干什么、干了什么、收了什么（`AgentLog`），
/// 随时能停。跑着的时候这一块变成进度，一键回去看它干活
struct AgentGoalForm: View {
    @ObservedObject var model: AppModel

    @State private var setup: AgentSetup?
    @State private var brief = ""
    @State private var sites: Set<String> = []
    @State private var maxCollect = 8
    @State private var gate: ModelGate?
    @State private var problem: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            SectionHead(text: "让助手找")
            Prose(text: "写下要找什么。它在内置浏览器里搜、读岗位页，把合你目标的收进左边，照常打分。").foregroundStyle(D.quiet)
            if let a = model.agent { progress(a).padding(.top, 6) }
            if !model.agentRunning { form.padding(.top, 10) }
        }
        .task { await load() }
    }

    // MARK: 跑着 / 跑完

    @ViewBuilder private func progress(_ a: AgentRunView) -> some View {
        let b = a.budget
        VStack(alignment: .leading, spacing: 6) {
            if a.done {
                StateWord(text: "上一轮：" + (a.stopReason ?? "停了"), owed: (a.stopReason ?? "").contains("风控"))
                    .fixedSize(horizontal: false, vertical: true)
            } else {
                Text(a.steps.last.map { $0.thought.isEmpty ? $0.did : $0.thought } ?? "在想第一步…")
                    .font(D.bodyEmph).fixedSize(horizontal: false, vertical: true)
            }
            Text("第 \(Int(b.steps)) 步 · 开了 \(Int(b.opens)) 页 · 收了 \(Int(b.collected)) / \(Int(b.collectMax)) 个")
                .font(D.small).monospacedDigit().foregroundStyle(D.quiet)
            HStack(spacing: D.inline) {
                Button(a.done ? "看每一步" : "看它干活") {
                    model.poolBrowser = true
                    model.agentPane = true
                }
                if !a.done { Button("停下") { Task { await model.stopAgent() } } }
            }
            .padding(.top, 4)
        }
    }

    // MARK: 目标

    private var form: some View {
        VStack(alignment: .leading, spacing: 20) {
            FormField(label: "找什么") {
                FieldEditor(text: $brief, height: 140)
                Text("写成人话：方向、城市、招聘类型、会什么、不要什么。先照你的采集目标和打分规则拼了一份，这段字会交给模型。")
                    .font(D.tiny).foregroundStyle(D.faint).lineSpacing(2).fixedSize(horizontal: false, vertical: true)
                    .padding(.top, 2)
            }
            FormField(label: "去哪儿找") { siteList }
            FormField(label: "这一轮最多收") {
                FieldPicker(selection: $maxCollect, options: [3, 5, 8, 12, 20], title: { "\($0) 个" }).frame(width: 110)
            }
            HStack(alignment: .center, spacing: D.group + 4) {
                Button("开始找") { Task { await start() } }
                    .buttonStyle(.ink)
                    .fixedSize()
                    .disabled(gate?.ok != true || sites.isEmpty || model.busy
                              || brief.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                note
            }
            .padding(.top, 2)
        }
    }

    @ViewBuilder private var siteList: some View {
        if let s = setup {
            // 站点会随订阅的飞书招聘官网变多：排成一行、放不下就折行，不撑成等宽的格子（四个字被拉开一大截）
            Flow(spacing: 22, lineSpacing: 8) {
                ForEach(s.sites, id: \.id) { site in
                    // BOSS 首轮没放行时 core 不把它放进默认勾选：那一页得人自己采、自己看
                    let locked = site.id == "boss" && !s.defaultSites.contains("boss")
                    Toggle(isOn: Binding(
                        get: { sites.contains(site.id) },
                        set: { on in if on { sites.insert(site.id) } else { sites.remove(site.id) } })) {
                        Text(site.label).font(D.body).foregroundStyle(locked ? D.faint : D.ink)
                    }
                    .toggleStyle(.paper)
                    .disabled(locked)
                    .help(site.note)
                }
            }
            .padding(.top, 2)
            if let boss = s.sites.first(where: { $0.id == "boss" }), !s.defaultSites.contains("boss") {
                Text("BOSS 灰着：" + boss.note.replacingOccurrences(of: "首轮还没放行：", with: "首轮还没放行，"))
                    .font(D.tiny).foregroundStyle(D.faint).lineSpacing(2).fixedSize(horizontal: false, vertical: true)
                    .padding(.top, 2)
            }
        } else if let p = problem {
            Prose(text: p, font: D.small).foregroundStyle(D.vermilion)
        } else {
            Text("读取中…").font(D.small).foregroundStyle(D.faint)
        }
    }

    /// 点之前就说：缺模型去哪配、开始之后在哪看它干活、它不会做什么
    @ViewBuilder private var note: some View {
        if let g = gate, !g.ok {
            HStack(alignment: .firstTextBaseline, spacing: D.inline) {
                Prose(text: g.message ?? "现在没有能用的模型接入点。", font: D.small).foregroundStyle(D.quiet)
                Button("去设置") { model.jumpTo = .settings }.buttonStyle(.note)
            }
        } else {
            Text("开始之后右边换成浏览器，右栏一步一步写着它干了什么，随时能停。它只搜、只读、只收：不点页面上的按钮，不打招呼，不投递。"
                 + (gate?.provider.map { "交给 \($0)。" } ?? ""))
                .font(D.small).foregroundStyle(D.faint).lineSpacing(3)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    private func load() async {
        do {
            let s = try await model.client.agentSetup()
            setup = s
            if brief.isEmpty { brief = s.defaultBrief }
            if sites.isEmpty { sites = Set(s.defaultSites) }
        } catch { problem = error.localizedDescription }
        gate = try? await model.client.providersGate(.collect_agent, .private)
    }

    private func start() async {
        guard let s = setup else { return }
        model.failure = nil
        let goal = AgentGoal(brief: brief, sites: s.sites.map(\.id).filter(sites.contains), maxCollect: Double(maxCollect))
        await model.startAgent(goal)
    }
}

/// 从左往右排，一行放不下就折到下一行。每一项保持自己的宽度
struct Flow: Layout {
    var spacing: CGFloat = 8
    var lineSpacing: CGFloat = 8

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let rows = arrange(width: proposal.width ?? .infinity, subviews: subviews)
        let width = rows.map { $0.width }.max() ?? 0
        let height = rows.reduce(0) { $0 + $1.height } + lineSpacing * CGFloat(max(rows.count - 1, 0))
        return CGSize(width: proposal.width.map { min($0, width) } ?? width, height: height)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var y = bounds.minY
        for row in arrange(width: bounds.width, subviews: subviews) {
            var x = bounds.minX
            for i in row.items {
                let size = subviews[i].sizeThatFits(.unspecified)
                subviews[i].place(at: CGPoint(x: x, y: y + (row.height - size.height) / 2), proposal: ProposedViewSize(size))
                x += size.width + spacing
            }
            y += row.height + lineSpacing
        }
    }

    private struct Row { var items: [Int] = []; var width: CGFloat = 0; var height: CGFloat = 0 }

    private func arrange(width: CGFloat, subviews: Subviews) -> [Row] {
        var rows: [Row] = []
        var row = Row()
        for i in subviews.indices {
            let size = subviews[i].sizeThatFits(.unspecified)
            let next = row.items.isEmpty ? size.width : row.width + spacing + size.width
            if !row.items.isEmpty && next > width {
                rows.append(row)
                row = Row()
            }
            row.width = row.items.isEmpty ? size.width : row.width + spacing + size.width
            row.height = max(row.height, size.height)
            row.items.append(i)
        }
        if !row.items.isEmpty { rows.append(row) }
        return rows
    }
}
