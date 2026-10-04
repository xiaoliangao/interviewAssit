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
            PanelHeader(title: "岗位来源", summary: summary) {
                HStack(spacing: D.inline) {
                    Button("添加…") { editing = Editing(row: nil) }.controlSize(.small)
                    Button("完成") { open = false }.controlSize(.small)
                }
            }
            ScrollView {
                VStack(alignment: .leading, spacing: D.group) {
                    CollectTargetCard(model: model)
                    Divider().overlay(D.rule)
                    if model.sources.isEmpty {
                        Empty(text: "暂无岗位来源。也可以在「找岗位」中手动录入岗位。")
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
        var parts = ["\(model.sources.count) 个来源，已启用 \(on) 个"]
        if bad > 0 { parts.append("\(bad) 个连续失败") }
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
                    .help(s.enabled ? "已启用" : "已停用")
                VStack(alignment: .leading, spacing: 1) {
                    HStack(spacing: 6) {
                        Text(sourceName(s)).font(D.bodyEmph)
                        Text(Self.platformName[s.platform.rawValue] ?? s.platform.rawValue)
                            .font(D.tiny).foregroundStyle(D.quiet)
                    }
                    Text(detail(s)).font(D.tiny).foregroundStyle(D.faint).lineLimit(1)
                }
                Spacer(minLength: D.inline)
                VStack(alignment: .trailing, spacing: 1) {
                    Text("已收录 \(Int(h.totalJobs)) 个")
                        .font(D.small).monospacedDigit().foregroundStyle(D.quiet)
                    Text(h.lastOkAt.map { "上次成功 " + Words.clock($0) } ?? "尚未成功")
                        .font(D.tiny)
                        .foregroundStyle(broken ? D.vermilion : D.faint)
                }
                Button("采集") { Task { await model.collect(source: s.id) } }
                    .controlSize(.small).disabled(model.busy || !s.enabled)
                Button("编辑…") { editing = Editing(row: s) }.controlSize(.small)
                Button(role: .destructive) {
                    Task { await model.removeSource(s.id) }
                } label: { Image(systemName: "trash") }
                    .buttonStyle(.icon)
            }
            // 「这条路缺什么」必须在点采集之前说。以前要登录的那几个平台
            // 是点下去、等一会儿、再收到一句「找不到 agent-browser-cli」
            if !s.needs.isEmpty {
                VStack(alignment: .leading, spacing: 6) {
                    Prose(text: s.needs, font: D.tiny).foregroundStyle(D.vermilion)
                    // 字节、飞书招聘只认浏览器请求：开关留给人点（这一下就是那次显式选择），但不用再进编辑页找
                    if Self.needsUa(s) {
                        Button("开启") { Task { _ = await model.saveSource(s.draft(browserUa: true, enabled: true)) } }
                            .controlSize(.small).disabled(model.busy)
                            .help("对该来源使用浏览器 UA，并启用")
                    }
                }
                .padding(.leading, 28)
            }
            if broken, let e = h.lastError {
                Prose(text: "连续失败 \(Int(h.consecutiveFailures)) 次：\(e)", font: D.tiny)
                    .foregroundStyle(D.vermilion).padding(.leading, 28)
                Text("连续失败通常是网站改版所致，请检查后再编辑。")
                    .font(D.tiny).foregroundStyle(D.faint).padding(.leading, 28)
            }
        }
        .padding(.vertical, 4)
    }

    private func detail(_ s: SourceRow) -> String {
        var bits: [String] = []
        let name = sourceName(s)
        if let b = s.board, !b.isEmpty, b != name { bits.append(b) }
        if let c = s.company, !c.isEmpty, c != name { bits.append(c) }
        if let k = s.keywords, !k.isEmpty { bits.append(k.joined(separator: "、")) }
        else if s.platform == .api || s.platform == .cdp || s.platform == .feishu { bits.append("关键词和城市使用采集条件") }
        if let u = s.urls, !u.isEmpty { bits.append("\(u.count) 个页面") }
        if s.browserUa == true { bits.append("浏览器 UA") }
        return bits.joined(separator: "　")
    }

    static func needsUa(_ s: SourceRow) -> Bool {
        s.browserUa != true && (s.platform == .feishu || (s.platform == .api && s.adapter == "bytedance"))
    }

    static let platformName: [String: String] = [
        "greenhouse": "Greenhouse", "lever": "Lever", "ashby": "Ashby",
        "api": "公司招聘站", "cdp": "需登录的平台", "jsonld": "标准岗位页面", "feishu": "飞书招聘",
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
                        StateWord(text: b.netListen ? "读取网络响应" : "读取页面内容")
                        Text(b.engine).font(D.tiny).foregroundStyle(D.faint)
                    }
                }
                Prose(text: "需要登录的平台在内置浏览器中采集，请先在「找岗位」中打开 BOSS 并登录。采集只读取页面上显示的岗位，不点击任何按钮；遇到验证会立即停止。",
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
                Text(isNew ? "添加岗位来源" : "编辑「\(id)」").font(D.sectionTitle)
                Spacer()
                Button("取消") { onClose() }
            }
            FormGrid {
                GridRow {
                    field("名称", 4) {
                        TextField("例：tencent", text: $name)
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
                    Text("名称创建后不能修改")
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
                    TextField("招聘页网址中的公司标识", text: $board)
                        .textFieldStyle(.paper)
                }
            }
        case .lever:
            GridRow {
                field("company", 12) {
                    TextField("jobs.lever.co/<公司标识>", text: $company)
                        .textFieldStyle(.paper)
                }
            }
        case .api:
            GridRow {
                field("适配器", 4) {
                    FieldPicker($adapter, options: ["tencent", "bytedance"],
                                titles: ["tencent": "腾讯", "bytedance": "字节跳动"])
                }
                field("页数", 3) {
                    TextField("3", text: $pages).textFieldStyle(.paper)
                }
                field(" ", 5) {
                    Toggle(isOn: $browserUa) { Text("使用浏览器 UA").font(D.body) }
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
                    TextField("例：某某科技", text: $company).textFieldStyle(.paper)
                }
                field("页数", 3) {
                    TextField("3", text: $pages).textFieldStyle(.paper)
                }
                field(" ", 5) {
                    Toggle(isOn: $browserUa) { Text("使用浏览器 UA").font(D.body) }
                        .toggleStyle(.paper)
                        .frame(height: D.fieldHeight)
                }
            }
            keywordRow
        case .jsonld:
            GridRow {
                field("页面网址（每行一个）", 12) {
                    FieldEditor(text: $urls).font(D.small)
                }
            }
            GridRow {
                field("公司名（页面未注明时使用）", 12) {
                    TextField("例：某某科技有限公司", text: $company)
                        .textFieldStyle(.paper)
                }
            }
        }
    }

    @ViewBuilder private var keywordRow: some View {
        GridRow {
            field("关键词", 6) {
                TextField("逗号分隔，留空使用采集条件", text: $keywords).textFieldStyle(.paper)
            }
            field("城市", 6) {
                TextField("逗号分隔，留空不限", text: $cities).textFieldStyle(.paper)
            }
        }
    }

    private var hint: String {
        switch platform {
        case .feishu:
            return "飞书招聘站点需要使用浏览器 UA。社招和校招通常是两个站点（/index 和 /campus）。也可以在「找岗位」中订阅官网，自动识别。"
        case .api where adapter == "bytedance":
            return "字节跳动的接口需要使用浏览器 UA。默认关闭，开启前请确认。"
        case .cdp:
            return "使用你已登录的浏览器会话采集，不主动发送请求。存在平台风险，默认关闭；采集限频，遇到验证立即停止。"
        case .jsonld:
            return "适用于提供 schema.org JobPosting 结构化数据的岗位页面。"
        default:
            return "公开接口，无需登录。"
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
