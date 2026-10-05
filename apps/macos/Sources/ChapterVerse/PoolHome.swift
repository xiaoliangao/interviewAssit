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
                    Button("评分校准") {
                        reviewing = true
                        Task { await model.loadReview() }
                    }
                    .help("对比评分与你的实际选择")
                    Button("岗位来源") { sourcesOpen = true }
                        .help("管理岗位来源、采集条件和自动采集频率")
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
            ? "岗位池为空，可通过以下方式添加岗位。"
            : "岗位池共 \(n) 个岗位 · 网申 \(model.poolCount(.portal)) · BOSS \(model.poolCount(.boss))"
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
            SectionHead(text: "使用步骤")
            VStack(alignment: .leading, spacing: 10) {
                step(1, "添加岗位", "使用助手搜索、订阅官网、采集 BOSS 或手动录入。")
                step(2, "筛选", "在左侧查看评分和评分明细，不合适的可忽略或删除。")
                step(3, "投递", "在官网或 BOSS 打开岗位页面，自行完成投递。")
                step(4, "记录", "在浏览器侧栏点「记录投递」，投递会进入「投递进度」。")
            }
        }
    }

    private func step(_ n: Int, _ title: String, _ how: String) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: D.group) {
            Text("\(n)").font(.system(size: 13, design: .serif)).monospacedDigit().foregroundStyle(D.faint)
                .frame(width: 12, alignment: .trailing)
            Text(title).font(D.bodyEmph).frame(width: 64, alignment: .leading)
            Text(how).font(D.body).foregroundStyle(D.quiet).lineSpacing(3)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    // MARK: 订阅官网

    private var portalBlock: some View {
        let subs = model.portalSources
        return block("订阅官网",
                     lead: "订阅后定期检查官网的新岗位，并加入网申栏。输入公司名或招聘页网址即可订阅。",
                     status: subs.isEmpty ? nil : portalLine) {
            Button(subs.isEmpty ? "订阅官网…" : "管理订阅…") { subscribing = true }
            if !subs.isEmpty {
                Button(model.busy ? "正在检查…" : "立即检查") {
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
        var bits = ["已订阅 \(on) 家" + (on < subs.count ? "（\(subs.count - on) 家已停用）" : "")]
        if let t = model.collectTarget, t.everyHours > 0 {
            bits.append("每 \(Int(t.everyHours)) 小时检查")
            if let n = t.nextAutoAt { bits.append("下次 " + Words.clock(n)) }
        } else {
            bits.append("仅手动检查")
        }
        let noUa = subs.filter { $0.enabled && SourcesSheet.needsUa($0) }.count
        if noUa > 0 { bits.append("\(noUa) 家需开启浏览器 UA") }
        let broken = subs.filter { $0.health.consecutiveFailures >= 3 && !SourcesSheet.needsUa($0) }.count
        if broken > 0 { bits.append("\(broken) 家检查失败") }
        return bits.joined(separator: " · ")
    }

    // MARK: BOSS

    private var bossBlock: some View {
        let (line, owed) = bossLine
        return block("BOSS 直聘",
                     lead: "在内置浏览器中登录 BOSS 直聘后即可采集。内置浏览器的登录状态与 Safari、Chrome 相互独立。",
                     status: line, owed: owed) {
            if let s = model.bossSource {
                if s.enabled {
                    Button("打开 BOSS") {
                        model.poolSource = .boss
                        model.poolBrowser = true
                        model.openBossHome()
                    }
                    .help("在内置浏览器中打开 BOSS 直聘")
                    Button(model.busy ? "正在采集…" : "采集 BOSS") {
                        model.poolSource = .boss
                        Task { await model.collectBoss() }
                    }
                    .disabled(model.busy || model.agentRunning)
                } else {
                    Button("启用") { Task { await model.enableSource(s.id, true) } }
                }
            } else {
                Button("添加 BOSS") {
                    model.poolSource = .boss
                    Task { await model.addBossSource() }
                }
            }
        }
    }

    /// 一句话说清 BOSS 现在能不能采、卡在哪。欠你一个判断的（风控锁、首轮等放行）才上朱
    private var bossLine: (String, Bool) {
        guard let s = model.bossSource else { return ("尚未添加。", false) }
        if !s.enabled { return ("已停用。", false) }
        let g = model.guards.first { $0.platform == "boss" }
        if let g, g.locked {
            return ("遇到验证，已暂停采集" + (g.lockReason.map { "（\($0)）" } ?? "") + "。请在「今日」中处理。", true)
        }
        // 一次都没碰过 BOSS 时闸门表里还没有它这一行 —— 那也是「首轮还没跑」
        if g?.firstRunPending ?? (s.health.lastOkAt == nil) {
            return (g?.firstRunAttempts ?? 0) > 0
                ? ("首次采集已完成，请在「今日」确认结果。确认后才会自动采集。", true)
                : ("尚未进行首次采集。首次只采集 1 个岗位，确认后才会自动采集。", false)
        }
        var bits: [String] = []
        if let ok = s.health.lastOkAt { bits.append("上次采集 " + Words.clock(ok)) }
        if let g { bits.append("今日已用 \(Int(g.usedToday)) / \(Int(g.dailyLimit)) 次") }
        if bits.isEmpty { bits.append("登录后即可采集") }
        return (bits.joined(separator: " · "), false)
    }

    // MARK: 自己录

    private var manualBlock: some View {
        block("手动录入",
              lead: "填写或粘贴职位信息，支持一次录入多个。在内置浏览器中打开官网岗位页时，也可在侧栏点「加入岗位池」。",
              status: nil) {
            Button("手动录入…") { manual = true }
            Button("打开浏览器") {
                model.poolBrowser = true
                model.fillEmptyBrowser()
            }
            .help("打开内置浏览器")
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
    // 招聘类型、城市、岗位就是「采集条件」那一份（rubric + sources.yaml），不另存一套：
    // 搜的和评分按的必须是同一个口径。改了的话，开始搜索前先存回去
    @State private var seeking: SourcesSaveTargetArg0_seeking = .社招
    @State private var cities = ""
    @State private var keywords = ""
    /// 上一次从采集条件填进来的样子。条件在别处改了、而这里没动过，就跟着刷新
    @State private var filledKey = ""
    @State private var extra = ""
    @State private var sites: Set<String> = []
    @State private var maxCollect = 8
    @State private var gate: ModelGate?
    @State private var problem: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            SectionHead(text: "助手搜索")
            Prose(text: "按采集条件在 BOSS 直聘和招聘官网中搜索，符合的岗位加入岗位池。").foregroundStyle(D.quiet)
            if let a = model.agent { progress(a).padding(.top, 6) }
            if !model.agentRunning { form.padding(.top, 10) }
        }
        .task { await load() }
        .onAppear(perform: refill)
        .onChange(of: targetKey) { _ in refill() }
    }

    // MARK: 跑着 / 跑完

    @ViewBuilder private func progress(_ a: AgentRunView) -> some View {
        let b = a.budget
        VStack(alignment: .leading, spacing: 6) {
            if a.done {
                StateWord(text: "上次搜索：" + (a.stopReason ?? "已停止"), owed: (a.stopReason ?? "").contains("风控"))
                    .fixedSize(horizontal: false, vertical: true)
            } else {
                Text(a.steps.last.map { $0.thought.isEmpty ? $0.did : $0.thought } ?? "正在开始…")
                    .font(D.bodyEmph).fixedSize(horizontal: false, vertical: true)
            }
            Text("第 \(Int(b.steps)) 步 · 已打开 \(Int(b.opens)) 页 · 已收录 \(Int(b.collected)) / \(Int(b.collectMax))")
                .font(D.small).monospacedDigit().foregroundStyle(D.quiet)
            HStack(spacing: D.inline) {
                Button(a.done ? "查看详情" : "查看进度") {
                    model.poolBrowser = true
                    model.agentPane = true
                }
                if !a.done { Button("停止") { Task { await model.stopAgent() } } }
            }
            .padding(.top, 4)
        }
    }

    // MARK: 目标

    private var form: some View {
        VStack(alignment: .leading, spacing: 20) {
            FormField(label: "招聘类型") {
                FieldSegments(selection: $seeking,
                              options: Array(SourcesSaveTargetArg0_seeking.allCases), title: { $0.rawValue })
            }
            FormField(label: "城市") {
                TextField("例：杭州、上海", text: $cities).textFieldStyle(.paper)
            }
            FormField(label: "岗位") {
                TextField("例：后端开发、agent 开发", text: $keywords).textFieldStyle(.paper)
                hint(changed
                     ? (scoringChanged ? "以上三项即「采集条件」。开始搜索时会保存修改，并重新评分。"
                                       : "以上三项即「采集条件」。开始搜索时会保存修改。")
                     : "以上三项即「采集条件」，订阅官网和 BOSS 采集也使用。每个岗位分别搜索。")
            }
            FormField(label: "补充要求") {
                TextField("选填，例：Go 优先，不要外包", text: $extra).textFieldStyle(.paper)
                if let p = setup?.preferences, !p.isEmpty {
                    hint("同时参考求职偏好中的" + p.joined(separator: "和") + "。")
                }
            }
            FormField(label: "搜索范围") { siteList }
            FormField(label: "收录上限") {
                FieldPicker(selection: $maxCollect, options: [3, 5, 8, 12, 20], title: { "\($0) 个" }).frame(width: 110)
            }
            HStack(alignment: .center, spacing: D.group + 4) {
                Button("开始搜索") { Task { await start() } }
                    .buttonStyle(.ink)
                    .fixedSize()
                    .disabled(gate?.ok != true || sites.isEmpty || model.busy
                              || (CollectTargetCard.split(keywords).isEmpty
                                  && extra.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty))
                note
            }
            .padding(.top, 2)
        }
    }

    private func hint(_ s: String) -> some View {
        Text(s).font(D.tiny).foregroundStyle(D.faint).lineSpacing(2).fixedSize(horizontal: false, vertical: true)
            .padding(.top, 2)
    }

    // MARK: 采集条件

    private var targetKey: String {
        guard let t = model.collectTarget else { return "" }
        return [t.seeking?.rawValue ?? "", t.cities.joined(separator: "、"), t.keywords.joined(separator: "、")].joined(separator: "|")
    }

    private var formKey: String {
        [seeking.rawValue, CollectTargetCard.split(cities).joined(separator: "、"),
         CollectTargetCard.split(keywords).joined(separator: "、")].joined(separator: "|")
    }

    private var changed: Bool { model.collectTarget != nil && formKey != targetKey }

    /// 招聘类型和城市也是评分的口径，改了要重新评分；只改岗位不用
    private var scoringChanged: Bool {
        guard let t = model.collectTarget else { return false }
        return t.seeking?.rawValue != seeking.rawValue || t.cities != CollectTargetCard.split(cities)
    }

    private func refill() {
        guard let t = model.collectTarget, filledKey.isEmpty || formKey == filledKey else { return }
        seeking = t.seeking.flatMap { SourcesSaveTargetArg0_seeking(rawValue: $0.rawValue) } ?? .社招
        cities = t.cities.joined(separator: "、")
        keywords = t.keywords.joined(separator: "、")
        filledKey = formKey
    }

    @ViewBuilder private var siteList: some View {
        if let s = setup {
            VStack(alignment: .leading, spacing: 10) {
                siteRow("招聘平台", s.sites.filter { Self.platformIds.contains($0.id) }, s)
                siteRow("公司官网", s.sites.filter { !Self.platformIds.contains($0.id) }, s)
            }
            .padding(.top, 2)
            if let boss = s.sites.first(where: { $0.id == "boss" }), !s.defaultSites.contains("boss") {
                Text("BOSS 直聘：" + boss.note + "。")
                    .font(D.tiny).foregroundStyle(D.faint).lineSpacing(2).fixedSize(horizontal: false, vertical: true)
                    .padding(.top, 2)
            }
        } else if let p = problem {
            Prose(text: p, font: D.small).foregroundStyle(D.vermilion)
        } else {
            Text("正在读取…").font(D.small).foregroundStyle(D.faint)
        }
    }

    private static let platformIds: Set<String> = ["boss", "web"]
    /// 勾过、取消过的站记在本机（每个站一项，没表过态的按 core 的默认）：新订阅的官网照旧默认勾上
    private static let choicesKey = "agent.siteChoices"

    private func siteRow(_ title: String, _ list: [AgentSite], _ s: AgentSetup) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: D.inline) {
            Text(title).font(D.tiny).foregroundStyle(D.faint).frame(width: 56, alignment: .leading)
            // 公司会随订阅变多：一行放不下就折行，不撑成等宽的格子（四个字被拉开一大截）
            Flow(spacing: 20, lineSpacing: 8) {
                ForEach(list, id: \.id) { site in
                    // BOSS 首轮没放行时 core 不把它放进默认勾选：那一页得人自己采、自己看
                    let locked = site.id == "boss" && !s.defaultSites.contains("boss")
                    Toggle(isOn: Binding(
                        get: { sites.contains(site.id) },
                        set: { on in choose(site.id, on) })) {
                        Text(site.label).font(D.body).foregroundStyle(locked ? D.faint : D.ink)
                    }
                    .toggleStyle(.paper)
                    .disabled(locked)
                    .help(site.note)
                }
            }
        }
    }

    private func choose(_ id: String, _ on: Bool) {
        if on { sites.insert(id) } else { sites.remove(id) }
        var choices = UserDefaults.standard.dictionary(forKey: Self.choicesKey) as? [String: Bool] ?? [:]
        choices[id] = on
        UserDefaults.standard.set(choices, forKey: Self.choicesKey)
    }

    private func initialSites(_ s: AgentSetup) -> Set<String> {
        let choices = UserDefaults.standard.dictionary(forKey: Self.choicesKey) as? [String: Bool] ?? [:]
        let bossLocked = !s.defaultSites.contains("boss")
        return Set(s.sites.map(\.id).filter { id in
            if id == "boss" && bossLocked { return false }
            return choices[id] ?? s.defaultSites.contains(id)
        })
    }

    /// 点之前就说：缺模型去哪配、开始之后在哪看它干活、它不会做什么
    @ViewBuilder private var note: some View {
        if let g = gate, !g.ok {
            HStack(alignment: .firstTextBaseline, spacing: D.inline) {
                Prose(text: g.message ?? "尚未配置模型服务。", font: D.small).foregroundStyle(D.quiet)
                Button("前往设置") { model.jumpTo = .settings }.buttonStyle(.note)
            }
        } else {
            Text("搜索过程显示在内置浏览器中，可随时停止。助手只读取页面，不会投递或发送消息。"
                 + (gate?.provider.map { "模型：\(model.providerName($0))。" } ?? ""))
                .font(D.small).foregroundStyle(D.faint).lineSpacing(3)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    private func load() async {
        do {
            let s = try await model.client.agentSetup()
            setup = s
            if sites.isEmpty { sites = initialSites(s) }
        } catch { problem = error.localizedDescription }
        gate = try? await model.client.providersGate(.collect_agent, .private)
    }

    private func start() async {
        guard let s = setup else { return }
        model.failure = nil
        if changed {
            let saved = await model.saveCollectTarget(SourcesSaveTargetArg0(
                seeking: seeking, cities: CollectTargetCard.split(cities), keywords: CollectTargetCard.split(keywords),
                everyHours: model.collectTarget?.everyHours ?? 0))
            guard saved else { return }
            filledKey = formKey
        }
        let goal = AgentGoal(extra: extra, sites: s.sites.map(\.id).filter(sites.contains), maxCollect: Double(maxCollect))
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
