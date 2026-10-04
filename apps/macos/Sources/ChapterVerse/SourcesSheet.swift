import SwiftUI

/// 采集源：配了哪几个、跑得怎么样、加一个。
///
/// **这是运营数据，不是配置，所以它在岗位池里而不在设置页。** 「智联已经
/// 五天没抓到东西了」要在你看岗位池的时候撞见，而不是等你某天想起来去翻设置。
///
/// 改的是 `facts/sources.yaml` —— 那个文件是真源，这个界面只是它的另一个
/// 编辑器。你手写在里面的注释会留着。
struct SourcesSheet: View {
    @ObservedObject var model: AppModel
    @Binding var open: Bool

    /// 正在编辑哪一条。`SourceRow?` 包一层是因为「新建」也要能表示
    @State private var editing: Editing?
    @State private var browser: WebCapabilities?
    @State private var loaded = false

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            PanelHeader(title: "采集源", summary: summary) {
                HStack(spacing: D.inline) {
                    Button("加一个") { editing = Editing(row: nil) }.controlSize(.small)
                    Button("关掉") { open = false }.controlSize(.small)
                }
            }
            ScrollView {
                VStack(alignment: .leading, spacing: D.group) {
                    CollectTargetCard(model: model)
                    Divider().overlay(D.rule)
                    if model.sources.isEmpty {
                        Empty(text: "还没有配采集源。加一个之后「采一遍」才有东西可采 —— 在那之前，粘贴岗位这条路一直是通的，后面的处理完全一样。")
                            .padding(.top, D.group)
                    }
                    ForEach(model.sources, id: \.id) { s in
                        row(s)
                        Divider().overlay(D.rule)
                    }
                    bridgeBlock
                }
                .padding(.top, D.group)
            }
        }
        .padding(16)
        .frame(width: 760, height: 620)
        .paperSheet(item: $editing) { e in
            SourceEditor(model: model, row: e.row) { editing = nil }
        }
        .task {
            guard !loaded else { return }
            loaded = true
            await model.loadSources()
            await model.loadCollectTarget()
            browser = try? await model.client.webCapabilities()
        }
    }

    private var summary: String {
        let on = model.sources.filter(\.enabled).count
        let bad = model.sources.filter { $0.health.consecutiveFailures >= 3 }.count
        var parts = ["\(model.sources.count) 个源，开着 \(on) 个"]
        if bad > 0 { parts.append("\(bad) 个连着失败") }
        return parts.joined(separator: "　")
    }

    // MARK: 一行一个源

    @ViewBuilder private func row(_ s: SourceRow) -> some View {
        let h = s.health
        // 连续失败 ≥3 基本就是对方改版了。这不是「还欠一个判断」，
        // 是一件坏了的事 —— 但它同样该被一眼看见
        let broken = h.consecutiveFailures >= 3
        VStack(alignment: .leading, spacing: 4) {
            HStack(alignment: .firstTextBaseline, spacing: D.inline) {
                Toggle("", isOn: Binding(
                    get: { s.enabled },
                    set: { on in Task { await model.enableSource(s.id, on) } }))
                    .labelsHidden().toggleStyle(.paper)
                    .help(s.enabled ? "开着：「采一遍」和自动采集会带上它" : "关着：不采它")
                VStack(alignment: .leading, spacing: 1) {
                    HStack(spacing: 6) {
                        Text(s.id).font(D.bodyEmph)
                        Text(Self.platformName[s.platform.rawValue] ?? s.platform.rawValue)
                            .font(D.tiny).foregroundStyle(D.quiet)
                    }
                    Text(detail(s)).font(D.tiny).foregroundStyle(D.faint).lineLimit(1)
                }
                Spacer(minLength: D.inline)
                VStack(alignment: .trailing, spacing: 1) {
                    Text("带进来 \(Int(h.totalJobs)) 个")
                        .font(D.small).monospacedDigit().foregroundStyle(D.quiet)
                    Text(h.lastOkAt.map { "上次成功 " + Words.clock($0) } ?? "从没成功过")
                        .font(D.tiny)
                        .foregroundStyle(broken ? D.vermilion : D.faint)
                }
                Button("采这个") { Task { await model.collect(source: s.id) } }
                    .controlSize(.small).disabled(model.busy || !s.enabled)
                Button("改") { editing = Editing(row: s) }.controlSize(.small)
                Button(role: .destructive) {
                    Task { await model.removeSource(s.id) }
                } label: { Image(systemName: "trash") }
                    .buttonStyle(.icon)
            }
            // 「这条路缺什么」必须在点采集之前说。以前要登录的那几个平台
            // 是点下去、等一会儿、再收到一句「找不到 agent-browser-cli」
            if !s.needs.isEmpty {
                Prose(text: s.needs, font: D.tiny).foregroundStyle(D.vermilion)
                    .padding(.leading, 28)
            }
            if broken, let e = h.lastError {
                Prose(text: "连着失败 \(Int(h.consecutiveFailures)) 次：\(e)", font: D.tiny)
                    .foregroundStyle(D.vermilion).padding(.leading, 28)
                Text("连续失败 ≥3 通常意味着对方改版了。别硬猜页面结构 —— 去看一眼再改。")
                    .font(D.tiny).foregroundStyle(D.faint).padding(.leading, 28)
            }
        }
        .padding(.vertical, 4)
    }

    private func detail(_ s: SourceRow) -> String {
        var bits: [String] = []
        if let b = s.board, !b.isEmpty { bits.append(b) }
        if let c = s.company, !c.isEmpty { bits.append(c) }
        if let a = s.adapter, !a.isEmpty { bits.append(a) }
        if let site = s.site, !site.isEmpty { bits.append(site) }
        if let k = s.keywords, !k.isEmpty { bits.append(k.joined(separator: "、")) }
        else if s.platform == .api || s.platform == .cdp || s.platform == .feishu { bits.append("关键词和城市跟随采集目标") }
        if let u = s.urls, !u.isEmpty { bits.append("\(u.count) 个页面") }
        if s.browserUa == true { bits.append("浏览器 UA") }
        return bits.joined(separator: "　")
    }

    static let platformName: [String: String] = [
        "greenhouse": "Greenhouse", "lever": "Lever", "ashby": "Ashby",
        "api": "自建招聘站", "cdp": "要登录的平台", "jsonld": "标准 JobPosting 页面", "feishu": "飞书招聘",
    ]

    // MARK: 内置浏览器

    /// 要登录的平台走 App 自带的浏览器（DESIGN §4.2 ⑤）。以前这里是「装扩展桥」的说明 ——
    /// 图形外壳不再需要它：浏览器就在 App 里，登录一次就行
    @ViewBuilder private var bridgeBlock: some View {
        if model.sources.contains(where: { $0.platform == .cdp }) {
            VStack(alignment: .leading, spacing: D.inline) {
                SectionHead(text: "内置浏览器")
                if let b = browser {
                    HStack(spacing: 6) {
                        StateWord(text: b.netListen ? "旁听页面响应" : "读页面上显示出来的岗位")
                        Text(b.engine).font(D.tiny).foregroundStyle(D.faint)
                    }
                }
                Prose(text: "要登录的平台在 App 自带的浏览器里采：先在岗位池「找岗位」那一页、BOSS 那一块点「打开 BOSS」、在那里登录一次（和你的 Safari、Chrome 是分开的）。「采一遍」会打开搜索页、让页面自己往下翻，这里只读页面上已经显示出来的岗位，不替你发任何请求、不点任何按钮。即便如此它仍有平台风险：串行、限频、遇验证码即停，不绕过。",
                      font: D.tiny).foregroundStyle(D.faint)
                Button("打开 BOSS") { open = false; model.openBrowser() }
                    .controlSize(.small)
            }
            .padding(.top, D.inline)
        }
    }
}

/// 加一个源 / 改一个源。
///
/// 六个平台各要各的字段，所以这张表按平台换内容 —— 而不是把 12 个框
/// 全摆出来让你猜哪几个该填。
///
/// 每一格是一个本地 @State，保存时才拼成 DTO。生成的 DTO 全是 let，
/// 挨个字段绑定要为每次输入重建整个结构体 —— 那是给编译器找活干。
struct SourceEditor: View, Identifiable {
    @ObservedObject var model: AppModel
    let id: String
    var onClose: () -> Void

    @State private var name: String
    @State private var platform: SourceDraft_platform
    @State private var board: String
    @State private var company: String
    @State private var adapter: String
    @State private var site: String
    @State private var pages: String
    @State private var browserUa: Bool
    @State private var keywords: String
    @State private var cities: String
    @State private var urls: String
    @State private var url: String

    /// `nil` = 新建。改已有的那一条时 id 不让动 —— 改 id 等于删一条加一条，
    /// 而那会把它跑过的历史（collector_runs 按 source_id 记）丢在一边
    init(model: AppModel, row: SourceRow?, onClose: @escaping () -> Void) {
        self.model = model
        self.id = row?.id ?? "＋"
        self.onClose = onClose
        _name = State(initialValue: row?.id ?? "")
        _platform = State(initialValue:
            row.flatMap { SourceDraft_platform(rawValue: $0.platform.rawValue) } ?? .greenhouse)
        _board = State(initialValue: row?.board ?? "")
        _company = State(initialValue: row?.company ?? "")
        _adapter = State(initialValue: row?.adapter ?? "tencent")
        _site = State(initialValue: row?.site ?? "boss")
        _pages = State(initialValue: String(Int(row?.pages ?? 3)))
        _browserUa = State(initialValue: row?.browserUa ?? false)
        _keywords = State(initialValue: (row?.keywords ?? []).joined(separator: ", "))
        _cities = State(initialValue: (row?.cities ?? []).joined(separator: ", "))
        _urls = State(initialValue: (row?.urls ?? []).joined(separator: "\n"))
        _url = State(initialValue: row?.url ?? "")
    }

    private var isNew: Bool { id == "＋" }

    var body: some View {
        VStack(alignment: .leading, spacing: D.group) {
            HStack {
                Text(isNew ? "加一个采集源" : "改「\(id)」").font(D.sectionTitle)
                Spacer()
                Button("取消") { onClose() }
            }
            FormGrid {
                GridRow {
                    field("名字", 4) {
                        TextField("给它起个名，比如 tencent", text: $name)
                            .textFieldStyle(.paper).disabled(!isNew)
                    }
                    field("平台", 8) {
                        FieldPicker(selection: $platform, options: Array(SourceDraft_platform.allCases),
                                    title: { SourcesSheet.platformName[$0.rawValue] ?? $0.rawValue })
                    }
                }
                perPlatform
            }
            Prose(text: hint, font: D.tiny).foregroundStyle(D.faint)
            if let f = model.failure {
                Prose(text: f, font: D.tiny).foregroundStyle(D.vermilion)
            }
            HStack(spacing: D.inline) {
                Button("保存") {
                    Task { if await model.saveSource(draft()) { onClose() } }
                }
                .buttonStyle(.ink)
                .disabled(name.trimmingCharacters(in: .whitespaces).isEmpty)
                if !isNew {
                    Text("名字不能改 —— 它是这条源跑过多少次的账本键")
                        .font(D.tiny).foregroundStyle(D.faint)
                }
            }
            Spacer(minLength: 0)
        }
        .padding(16)
        .frame(width: 620, height: 400)
        .onAppear { model.failure = nil }
    }

    @ViewBuilder private var perPlatform: some View {
        switch platform {
        case .greenhouse, .ashby:
            GridRow {
                field("board", 12) {
                    TextField("招聘页地址里公司那一段", text: $board)
                        .textFieldStyle(.paper)
                }
            }
        case .lever:
            GridRow {
                field("company", 12) {
                    TextField("jobs.lever.co/<这一段>", text: $company)
                        .textFieldStyle(.paper)
                }
            }
        case .api:
            GridRow {
                field("适配器", 4) {
                    FieldPicker($adapter, options: ["tencent", "bytedance"],
                                titles: ["tencent": "腾讯", "bytedance": "字节"])
                }
                field("翻几页", 3) {
                    TextField("3", text: $pages).textFieldStyle(.paper)
                }
                field(" ", 5) {
                    Toggle(isOn: $browserUa) { Text("用浏览器 UA").font(D.body) }
                        .toggleStyle(.paper)
                        .frame(height: D.fieldHeight)
                }
            }
            keywordRow
        case .cdp:
            GridRow {
                field("平台", 12) {
                    FieldPicker($site, options: ["boss", "51job", "liepin", "zhaopin"],
                                titles: ["boss": "BOSS 直聘", "51job": "51job", "liepin": "猎聘", "zhaopin": "智联"])
                }
            }
            keywordRow
        case .feishu:
            GridRow {
                field("官网地址", 12) {
                    TextField("https://<公司>.jobs.feishu.cn/index", text: $url).textFieldStyle(.paper)
                }
            }
            GridRow {
                field("公司名", 4) {
                    TextField("接口不报公司名", text: $company).textFieldStyle(.paper)
                }
                field("翻几页", 3) {
                    TextField("3", text: $pages).textFieldStyle(.paper)
                }
                field(" ", 5) {
                    Toggle(isOn: $browserUa) { Text("用浏览器 UA").font(D.body) }
                        .toggleStyle(.paper)
                        .frame(height: D.fieldHeight)
                }
            }
            keywordRow
        case .jsonld:
            GridRow {
                field("页面地址（一行一个）", 12) {
                    FieldEditor(text: $urls).font(D.small)
                }
            }
            GridRow {
                field("公司名（页面上没写时的兜底）", 12) {
                    TextField("某某科技有限公司", text: $company)
                        .textFieldStyle(.paper)
                }
            }
        }
    }

    @ViewBuilder private var keywordRow: some View {
        GridRow {
            field("关键词（逗号分隔，空 = 取默认排序）", 6) {
                TextField("后端, Go", text: $keywords).textFieldStyle(.paper)
            }
            field("城市（逗号分隔，空 = 不限）", 6) {
                TextField("杭州, 上海", text: $cities).textFieldStyle(.paper)
            }
        }
    }

    private var hint: String {
        switch platform {
        case .feishu:
            return "飞书招聘建的官网（蔚来、小鹏这一类）共用一套公开接口，但它对非浏览器 UA 返回 405 —— 不打开上面那个开关就采不到。社招和校招常是两个站，地址里的 /index 和 /campus。更省事的是在岗位池「网申」那一栏点「订阅一家」，贴网址让它自己认。"
        case .api where adapter == "bytedance":
            return "字节的接口对非浏览器 UA 直接返回 405 —— 不打开上面那个开关就采不到。默认不打开是因为「UA 如实声明自己是个本地求职工具」是这个项目的一条原则，改它该是你的一次明确决定。"
        case .cdp:
            return "这条路要接管你自己已经登录的浏览器，旁听页面自己发的请求 —— 工具不替你发任何请求。即便如此它仍有平台风险，所以默认是关的，串行、限频、遇验证码即停。"
        case .jsonld:
            return "任何输出 schema.org JobPosting 的页面都能抓 —— Moka、北森、以及大量大厂自建招聘站都会输出（因为要被搜索引擎收录）。"
        default:
            return "公开接口，不用登录，零风险。"
        }
    }

    @ViewBuilder private func field<C: View>(
        _ label: String, _ span: Int, @ViewBuilder _ content: () -> C
    ) -> some View {
        FormField(label: label) { content() }
            .gridCellColumns(span)
    }

    private static func list(_ s: String) -> [String] {
        s.split(whereSeparator: { ",，、\n".contains($0) })
            .map { $0.trimmingCharacters(in: .whitespaces) }
            .filter { !$0.isEmpty }
    }

    private func draft() -> SourceDraft {
        SourceDraft(
            id: name.trimmingCharacters(in: .whitespaces),
            platform: platform,
            // 新建的源默认开着 —— 你刚填完它就是想用它。
            // 已有的开关在列表那边，这张表不动它
            enabled: model.sources.first { $0.id == name }?.enabled ?? true,
            board: board, company: company, adapter: adapter, site: site,
            keywords: Self.list(keywords), cities: Self.list(cities),
            pages: Double(Int(pages) ?? 3), browserUa: browserUa,
            urls: Self.list(urls), url: url)
    }
}

/// `sheet(item:)` 要一个 Identifiable。「新建」是 nil，所以不能直接用 SourceRow
struct Editing: Identifiable {
    let row: SourceRow?
    var id: String { row?.id ?? "＋" }
}
