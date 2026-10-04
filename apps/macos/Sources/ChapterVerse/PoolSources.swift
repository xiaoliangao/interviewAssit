import AppKit
import SwiftUI

/// 岗位池两栏各自的来路：网申靠订阅官网，BOSS 靠内置浏览器。
///
/// 订阅官网不是什么推送机制 —— 官网没有统一的 RSS 或提醒能接进来。所谓订阅，就是认出它跑在什么
/// 招聘系统上（`sources:detect`，判断全在 core），存成一个采集源，以后跟着自动采集一起查。
/// 认不出、加密的照实说，不猜、不逆向，指去 BOSS 那一栏。
extension AppModel {
    /// 网申那一栏的源：除了要登录的平台，全是
    var portalSources: [SourceRow] { sources.filter { $0.platform != .cdp } }

    var bossSource: SourceRow? { sources.first { $0.platform == .cdp && $0.site == "boss" } }

    /// 栏上的数。和侧栏那个数同一批（岗位池前 200 个），按挂牌算：同一个岗位两边都挂着就两边都数
    func poolCount(_ s: JobFilter_source) -> Int {
        jobs.filter { j in
            switch s {
            case .boss: return j.platforms.contains(where: Self.isBoss)
            case .portal: return j.platforms.contains(where: { !Self.isBoss($0) })
            }
        }.count
    }

    /// 和 core 的 BOSS_PLATFORMS 一致：采集来的是 boss，贴进来的带链接时是那个链接的域名
    nonisolated static func isBoss(_ platform: String) -> Bool { platform == "boss" || platform == "zhipin.com" }

    /// 网申那一栏的「查一遍」：订阅的官网逐个查。一个一个调而不是一次全跑 ——
    /// 全跑会把 BOSS 也带上，而 BOSS 要翻出浏览器、有首轮闸门，不该被「查官网」顺手触发
    func collectPortals() async {
        let ids = portalSources.filter(\.enabled).map(\.id)
        guard !ids.isEmpty else { return }
        busy = true
        defer { busy = false }
        var added = 0
        var failed: [String] = []
        for id in ids {
            do {
                let rs = try await client.sourcesCollect(id)
                added += rs.reduce(0) { $0 + Int($1.newJobs) }
                failed += rs.filter { !$0.ok }.map(\.sourceId)
            } catch {
                failed.append(id)
            }
        }
        toast = "查完了：新增 \(added) 个" + (failed.isEmpty ? "" : "，出错的：" + failed.joined(separator: "、"))
        do { try await reload() } catch { failure = error.localizedDescription }
    }

    /// BOSS 那一栏的「采 BOSS」：右边先换成浏览器，让你看着它翻哪一页 ——
    /// 采集本身由 sidecar 经 `host:web-*` 开页、滚动、读，不点页面上的任何按钮
    func collectBoss() async {
        guard let s = bossSource, s.enabled else { return }
        poolBrowser = true
        await collect(source: s.id)
    }

    /// 还没有 BOSS 这个源时补一个。关键词和城市不写 —— 跟着采集目标走
    func addBossSource() async {
        if await saveSource(SourceDraft(id: "boss", platform: .cdp, enabled: true, site: "boss")) {
            toast = "加上了 BOSS。先在右边的浏览器里登录一次"
            poolBrowser = true
            openBossHome()
        }
    }

    /// 浏览器里还没有页面就开 BOSS 首页 —— 不然换过去是一片空
    func openBossHome() {
        if WebHost.shared.tabs.isEmpty { WebHost.shared.userOpen("https://www.zhipin.com/", newTab: true) }
    }
}

extension SourceDraft {
    /// 生成的 DTO 全是 let，改一个字段得整个重建
    func with(company c: String?, note n: String?) -> SourceDraft {
        SourceDraft(id: id, platform: platform, enabled: enabled, note: n, board: board, company: c,
                    adapter: adapter, site: site, keywords: keywords, cities: cities, pages: pages,
                    browserUa: browserUa, urls: urls, url: url)
    }
}

/// 一个源在人眼里叫什么：公司名优先，其次备注，最后才是 id
func sourceName(_ s: SourceRow) -> String {
    if let c = s.company, !c.isEmpty { return c }
    if let n = s.note, !n.isEmpty { return n }
    if s.platform == .api { return ["tencent": "腾讯", "bytedance": "字节跳动"][s.adapter ?? ""] ?? s.id }
    return s.id
}

// MARK: - 右边看什么

/// 详情还是内置浏览器。两栏都有：网申在官网上填表，BOSS 在页面里登录、看它采、打招呼。
/// 浏览器那一侧点左边的岗位就是开它的页面（JobsColumn 里接）
struct PaneSwitch: View {
    @ObservedObject var model: AppModel

    var body: some View {
        TextTabs(
            selection: Binding(get: { model.poolBrowser }, set: { on in
                model.poolBrowser = on
                if on { model.fillEmptyBrowser() }
            }),
            options: [(false, "详情"), (true, "浏览器")],
            font: D.tiny, selectedFont: .system(size: 11, weight: .medium))
            .fixedSize()
    }
}

// MARK: - 网申那一栏的来路

struct PortalStrip: View {
    @ObservedObject var model: AppModel
    var subscribe: () -> Void

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: D.inline) {
            Text(line).font(D.tiny).foregroundStyle(D.faint).lineLimit(3)
            Spacer(minLength: D.inline)
            Button(model.portalSources.isEmpty ? "订阅一家" : "管理订阅", action: subscribe)
                .buttonStyle(.note)
            PaneSwitch(model: model)
        }
    }

    private var line: String {
        let subs = model.portalSources
        guard !subs.isEmpty else { return "还没订阅官网。填公司名或招聘页网址，认得出的就能订阅。" }
        let on = subs.filter(\.enabled).count
        var bits = ["订阅 \(on) 家官网" + (on < subs.count ? "（\(subs.count - on) 家停着）" : "")]
        if let t = model.collectTarget, t.everyHours > 0 {
            bits.append("每 \(Int(t.everyHours)) 小时查")
            if let n = t.nextAutoAt { bits.append("下次 " + Words.clock(n)) }
        } else {
            bits.append("只在你点「查一遍」时查")
        }
        let broken = subs.filter { $0.health.consecutiveFailures >= 3 }.count
        if broken > 0 { bits.append("\(broken) 家连着失败") }
        return bits.joined(separator: " · ")
    }
}

// MARK: - BOSS 那一栏的来路

struct BossStrip: View {
    @ObservedObject var model: AppModel

    var body: some View {
        let (text, owed) = state
        HStack(alignment: .firstTextBaseline, spacing: D.inline) {
            Text(text).font(D.tiny).foregroundStyle(owed ? D.vermilion : D.faint).lineLimit(3)
            Spacer(minLength: D.inline)
            if let s = model.bossSource {
                if !s.enabled {
                    Button("打开这个源") { Task { await model.enableSource(s.id, true) } }.buttonStyle(.note)
                }
            } else {
                Button("加上 BOSS") { Task { await model.addBossSource() } }.buttonStyle(.note)
            }
            PaneSwitch(model: model)
        }
    }

    /// 一句话说清这个源现在能不能跑、卡在哪。欠你一个判断的（风控锁、首轮等放行）才上朱
    private var state: (String, Bool) {
        guard let s = model.bossSource else {
            return ("还没加 BOSS 这个源。加上之后在浏览器里登录一次，就能采了。", false)
        }
        if !s.enabled { return ("BOSS 这个源关着，不采也不自动跑。", false) }
        let g = model.guards.first { $0.platform == "boss" }
        if let g, g.locked {
            return ("撞了风控，锁着" + (g.lockReason.map { "：\($0)" } ?? "") + "。去「今日」看过再解锁。", true)
        }
        // 一次都没碰过 BOSS 时闸门表里还没有它这一行 —— 那也是「首轮还没跑」
        if g?.firstRunPending ?? (s.health.lastOkAt == nil) {
            return (g?.firstRunAttempts ?? 0) > 0
                ? ("首轮采到了，等你在「今日」看过放行，之后才按正常节奏、才会自动采。", true)
                : ("首轮还没跑：先在浏览器里登录，再点「采 BOSS」—— 第一次只采 1 条，你看过放行之后才按正常节奏。", false)
        }
        var bits: [String] = []
        if let ok = s.health.lastOkAt { bits.append("上次采到 " + Words.clock(ok)) }
        if let g { bits.append("今天用了 \(Int(g.usedToday))/\(Int(g.dailyLimit)) 次") }
        if bits.isEmpty { bits.append("登录过就能采。采的时候右边会换成浏览器，让你看着它翻哪一页") }
        return (bits.joined(separator: " · "), false)
    }
}

// MARK: - 订阅官网

struct PortalSheet: View {
    @ObservedObject var model: AppModel
    @Binding var open: Bool

    @State private var query = ""
    @State private var result: DetectResult?
    @State private var detecting = false
    @State private var company = ""
    /// 刚订阅上的那一个，给「现在查一次」用
    @State private var justAdded: String?
    /// 「让助手找」走不走得通（按 public 问：载荷只有公司名和公开网页）
    @State private var finderGate: ModelGate?

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            PanelHeader(title: "官网订阅", summary: "官网没有统一的订阅入口。这里认出它用的招聘系统，存成一个采集源，跟着自动采集一起查。") {
                Button("关掉") { open = false }
            }
            ScrollView {
                VStack(alignment: .leading, spacing: D.group) {
                    ask
                    if let run = model.siteFind { FindSiteLog(model: model, run: run) }
                    if let r = result { verdict(r) }
                    Divider().overlay(D.rule)
                    subscriptions
                }
                .padding(.top, D.between)
            }
        }
        .padding(16)
        .frame(width: 640, height: 600)
        .onAppear { model.failure = nil }
        .task { finderGate = try? await model.client.providersGate(.site_finder, .public) }
        // 助手找到了：结果摆进和「认一下」同一块，那里有「订阅」钮 —— 订阅仍由人点
        .onChange(of: model.siteFind?.done) { done in
            guard done == true, let r = model.siteFind?.result else { return }
            result = r
            company = r.company ?? r.draft?.company ?? model.siteFind?.company ?? ""
            justAdded = nil
        }
    }

    private var ask: some View {
        VStack(alignment: .leading, spacing: D.inline) {
            HStack(spacing: D.inline) {
                TextField("公司名，或者它招聘页的网址", text: $query)
                    .textFieldStyle(.paper)
                    .onSubmit { Task { await detect() } }
                Button(detecting ? "在认…" : "认一下") { Task { await detect() } }
                    .buttonStyle(.ink)
                    .disabled(detecting || query.trimmingCharacters(in: .whitespaces).isEmpty)
                Button(model.findingSite ? "在找…" : "让助手找") { Task { await find() } }
                    .disabled(model.findingSite || finderGate?.ok != true || query.trimmingCharacters(in: .whitespaces).isEmpty)
                    .help(finderGate.flatMap { $0.ok ? nil : $0.message }
                          ?? "只知道公司名时用：助手在内置浏览器里用 Google 搜它的招聘官网，认出用的是哪家招聘系统。找到了等你点订阅")
            }
            Text("认得出的：腾讯、字节的招聘站，飞书招聘建的官网（*.jobs.feishu.cn），Greenhouse / Lever / Ashby，自带结构化岗位数据的页面。Moka、北森这类加密的采不了。只知道公司名、认不出来时点「让助手找」。")
                .font(D.tiny).foregroundStyle(D.faint).fixedSize(horizontal: false, vertical: true)
            if let g = finderGate, !g.ok {
                Text(g.message ?? "「让助手找」要一个模型接入点。").font(D.tiny).foregroundStyle(D.quiet)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    @ViewBuilder private func verdict(_ r: DetectResult) -> some View {
        VStack(alignment: .leading, spacing: D.inline) {
            HStack(alignment: .firstTextBaseline, spacing: D.inline) {
                Text(r.system ?? "认不出").font(D.bodyEmph)
                StateWord(text: Self.word[r.verdict] ?? "", owed: r.verdict == .unsupported)
            }
            Prose(text: r.explain, font: D.small).foregroundStyle(D.quiet)
            if let d = r.draft {
                HStack(spacing: D.inline) {
                    Text("公司名").font(D.small).foregroundStyle(D.quiet)
                    TextField("这家公司叫什么", text: $company).textFieldStyle(.paper).frame(width: 220)
                    if d.platform == .feishu && company.trimmingCharacters(in: .whitespaces).isEmpty {
                        Text("飞书招聘的接口不报公司名，要你填").font(D.tiny).foregroundStyle(D.vermilion)
                    }
                }
                HStack(spacing: D.inline) {
                    let exists = model.sources.contains { $0.id == d.id }
                    Button(exists ? "更新这个订阅" : (d.browserUa == true ? "订阅（用浏览器 UA）" : "订阅")) {
                        Task { await subscribe(d) }
                    }
                    .buttonStyle(.ink)
                    .disabled(model.busy || (d.platform == .feishu && company.trimmingCharacters(in: .whitespaces).isEmpty))
                    if let id = justAdded, id == d.id {
                        Button(model.busy ? "在查…" : "现在查一次") { Task { await model.collect(source: id) } }
                            .disabled(model.busy)
                    }
                    if let h = r.homepage { Button("去官网看看") { visit(h) } }
                }
            } else if let h = r.homepage {
                Button("去官网看看") { visit(h) }
            }
            if let f = model.failure {
                Prose(text: f, font: D.tiny).foregroundStyle(D.vermilion)
            }
        }
        .padding(D.group)
        .background(D.sunken, in: RoundedRectangle(cornerRadius: 6))
    }

    private static let word: [DetectResult_verdict: String] = [
        .ready: "能订阅", .needs_ua: "能订阅，要用浏览器 UA", .unsupported: "采不了", .unknown: "还认不出",
    ]

    @ViewBuilder private var subscriptions: some View {
        let subs = model.portalSources
        VStack(alignment: .leading, spacing: D.inline) {
            SectionHead(text: subs.isEmpty ? "已订阅" : "已订阅 \(subs.count) 家")
            if subs.isEmpty {
                Empty(text: "一家都还没订阅。订阅之后它跟着自动采集一起查，岗位落进岗位池的「网申」那一栏。")
            }
            ForEach(subs, id: \.id) { s in
                row(s)
                Divider().overlay(D.rule)
            }
            Text("查什么词、哪个城市、实习还是社招，跟着采集目标走 —— 在岗位池的「采集源」里改。")
                .font(D.tiny).foregroundStyle(D.faint)
        }
    }

    @ViewBuilder private func row(_ s: SourceRow) -> some View {
        let h = s.health
        let broken = h.consecutiveFailures >= 3
        VStack(alignment: .leading, spacing: 2) {
            HStack(alignment: .firstTextBaseline, spacing: D.inline) {
                Toggle("", isOn: Binding(get: { s.enabled }, set: { on in Task { await model.enableSource(s.id, on) } }))
                    .labelsHidden().toggleStyle(.paper)
                    .help(s.enabled ? "开着：「查一遍」和自动采集会带上它" : "停着：不查它")
                Text(sourceName(s)).font(D.bodyEmph)
                Text(SourcesSheet.platformName[s.platform.rawValue] ?? s.platform.rawValue)
                    .font(D.tiny).foregroundStyle(D.quiet)
                Spacer(minLength: D.inline)
                Text(h.lastOkAt.map { "带进来 \(Int(h.totalJobs)) 个 · 上次 " + Words.clock($0) } ?? "还没查过")
                    .font(D.tiny).monospacedDigit().foregroundStyle(broken ? D.vermilion : D.faint)
                Button("查这个") { Task { await model.collect(source: s.id) } }
                    .controlSize(.small).disabled(model.busy || !s.enabled)
                Button("退订") { Task { await model.removeSource(s.id) } }
                    .controlSize(.small)
                    .help("从订阅里拿掉。已经进了岗位池的岗位留着")
            }
            if !s.needs.isEmpty {
                Text(s.needs).font(D.tiny).foregroundStyle(D.vermilion).padding(.leading, 28)
            }
            if broken, let e = h.lastError {
                Text("连着失败 \(Int(h.consecutiveFailures)) 次：\(e)").font(D.tiny).foregroundStyle(D.vermilion)
                    .lineLimit(2).padding(.leading, 28)
            }
        }
        .padding(.vertical, 2)
    }

    private func detect() async {
        let q = query.trimmingCharacters(in: .whitespaces)
        guard !q.isEmpty else { return }
        detecting = true
        defer { detecting = false }
        model.failure = nil
        justAdded = nil
        do {
            let r = try await model.client.sourcesDetect(q)
            result = r
            company = r.company ?? r.draft?.company ?? ""
        } catch {
            model.failure = error.localizedDescription
        }
    }

    private func subscribe(_ d: SourceDraft) async {
        let c = company.trimmingCharacters(in: .whitespaces)
        let draft = d.with(company: c.isEmpty ? d.company : c, note: d.note ?? (c.isEmpty ? nil : c))
        if await model.saveSource(draft) {
            justAdded = draft.id
            model.toast = "订阅了\(c.isEmpty ? draft.id : c)，之后跟着自动采集一起查"
        }
    }

    /// 官网页开在内置浏览器里，不开系统浏览器（2026-10-04 用户要求）
    private func visit(_ url: String) {
        open = false
        model.poolSource = .portal
        model.openInBrowser(url)
    }

    private func find() async {
        let q = query.trimmingCharacters(in: .whitespaces)
        guard !q.isEmpty else { return }
        result = nil
        justAdded = nil
        await model.startFindSite(q)
    }
}
