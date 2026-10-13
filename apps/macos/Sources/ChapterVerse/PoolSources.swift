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

    /// 栏上的数，core 按全库数（`jobs:counts`），按挂牌算：同一个岗位两边都挂着就两边都数。
    /// 以前拿 `jobs`（前 200 个）数：池子过了 200，刚采来、没评分的排在最后，BOSS 栏里有一条、栏上写着 0
    func poolCount(_ s: JobFilter_source) -> Int {
        switch s {
        case .boss: return Int(jobCounts?.boss ?? 0)
        case .portal: return Int(jobCounts?.portal ?? 0)
        }
    }

    var poolTotal: Int { Int(jobCounts?.total ?? Double(jobs.count)) }

    /// 和 core 的 BOSS_PLATFORMS 一致：采集来的是 boss，贴进来的带链接时是那个链接的域名
    nonisolated static func isBoss(_ platform: String) -> Bool { platform == "boss" || platform == "zhipin.com" }

    /// 网申那一栏的「查一遍」：订阅的官网逐个查。一个一个调而不是一次全跑 ——
    /// 全跑会把 BOSS 也带上，而 BOSS 要翻出浏览器、有首轮闸门，不该被「查官网」顺手触发
    func collectPortals() async {
        // 缺浏览器 UA 的跑了也是 405，和自动采集一样跳过（那一行底下有开启的按钮）
        let subs = portalSources.filter { $0.enabled && !SourcesSheet.needsUa($0) }
        guard !subs.isEmpty else { return }
        busy = true
        defer { busy = false }
        var added = 0
        var failed: [String] = []
        for s in subs {
            do {
                let rs = try await client.sourcesCollect(s.id)
                added += rs.reduce(0) { $0 + Int($1.newJobs) }
                if rs.contains(where: { !$0.ok }) { failed.append(sourceName(s)) }
            } catch {
                failed.append(sourceName(s))
            }
        }
        toast = "检查完成，新增 \(added) 个" + (failed.isEmpty ? "" : "，失败：" + failed.joined(separator: "、"))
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
            toast = "已添加 BOSS，请在内置浏览器中登录"
            poolBrowser = true
            openBossHome()
        }
    }

    /// 浏览器里还没有页面就开 BOSS 首页 —— 不然换过去是一片空
    func openBossHome() {
        if WebHost.shared.tabs.isEmpty { WebHost.shared.userOpen("https://www.zhipin.com/", newTab: true) }
    }
}

extension SourceRow {
    /// 只改「浏览器 UA」和「启用」两项，别的照原样存回去
    func draft(browserUa ua: Bool, enabled on: Bool) -> SourceDraft {
        SourceDraft(id: id, platform: SourceDraft_platform(rawValue: platform.rawValue) ?? .api, enabled: on, note: note,
                    board: board, company: company, adapter: adapter, site: site, keywords: keywords, cities: cities,
                    pages: pages, browserUa: ua, urls: urls, url: url)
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

/// 「缺什么」那一行。字节、飞书招聘只认浏览器请求：开关留给人点（这一下就是那次显式选择），
/// 但按钮必须就在这一行 —— 2026-10-05 用户在「订阅官网」里只看得到红字、没有按钮，
/// 于是打开了「启用」，UA 没开，每次检查都失败
struct SourceNeeds: View {
    @ObservedObject var model: AppModel
    let source: SourceRow

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Prose(text: source.needs, font: D.tiny).foregroundStyle(D.vermilion)
            if SourcesSheet.needsUa(source) {
                Button("使用浏览器 UA") {
                    Task { _ = await model.saveSource(source.draft(browserUa: true, enabled: true)) }
                }
                .controlSize(.small).disabled(model.busy)
                .help("对该来源使用浏览器 UA，并启用")
            }
        }
    }
}

/// 一个源在人眼里叫什么：公司名优先，其次备注，最后才是 id
/// 来源的 id 是文件里的键（tencent / boss），上屏用人认得的名字
func sourceName(_ s: SourceRow) -> String {
    if let c = s.company, !c.isEmpty { return c }
    let known = ["tencent": "腾讯", "bytedance": "字节跳动", "boss": "BOSS 直聘",
                 "51job": "前程无忧", "liepin": "猎聘", "zhaopin": "智联招聘"]
    if let k = known[s.adapter ?? s.site ?? ""] { return k }
    // 备注是手写的自由文本，常常是一整句说明，只有短的才拿来当名字
    if let n = s.note?.trimmingCharacters(in: .whitespaces), !n.isEmpty, n.count <= 20 { return n }
    if let b = s.board, !b.isEmpty { return b }
    return s.id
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
            PanelHeader(title: "订阅官网", summary: "识别官网使用的招聘系统，订阅后定期检查新岗位。") {
                Button("完成") { open = false }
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
                TextField("公司名或招聘页网址", text: $query)
                    .textFieldStyle(.paper)
                    .onSubmit { Task { await detect() } }
                Button(detecting ? "正在识别…" : "识别") { Task { await detect() } }
                    .buttonStyle(.ink)
                    .disabled(detecting || query.trimmingCharacters(in: .whitespaces).isEmpty)
                Button(model.findingSite ? "正在查找…" : "助手查找") { Task { await find() } }
                    .disabled(model.findingSite || finderGate?.ok != true || query.trimmingCharacters(in: .whitespaces).isEmpty)
                    .help(finderGate.flatMap { $0.ok ? nil : $0.message }
                          ?? "根据公司名在网上查找招聘官网")
            }
            Text("支持腾讯、字节跳动、飞书招聘、Greenhouse、Lever、Ashby，以及提供结构化岗位数据的页面。Moka、北森等加密站点不支持。")
                .font(D.tiny).foregroundStyle(D.faint).fixedSize(horizontal: false, vertical: true)
            if let g = finderGate, !g.ok {
                Text(g.message ?? "「助手查找」需要先配置模型服务。").font(D.tiny).foregroundStyle(D.quiet)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    @ViewBuilder private func verdict(_ r: DetectResult) -> some View {
        VStack(alignment: .leading, spacing: D.inline) {
            HStack(alignment: .firstTextBaseline, spacing: D.inline) {
                Text(r.system ?? "无法识别").font(D.bodyEmph)
                StateWord(text: Self.word[r.verdict] ?? "", owed: r.verdict == .unsupported)
            }
            Prose(text: r.explain, font: D.small).foregroundStyle(D.quiet)
            if let d = r.draft {
                HStack(spacing: D.inline) {
                    Text("公司名").font(D.small).foregroundStyle(D.quiet)
                    TextField("例：某某科技", text: $company).textFieldStyle(.paper).frame(width: 220)
                    if d.platform == .feishu && company.trimmingCharacters(in: .whitespaces).isEmpty {
                        Text("飞书招聘站点需填写公司名").font(D.tiny).foregroundStyle(D.vermilion)
                    }
                }
                HStack(spacing: D.inline) {
                    let exists = model.sources.contains { $0.id == d.id }
                    Button(exists ? "更新订阅" : (d.browserUa == true ? "订阅（使用浏览器 UA）" : "订阅")) {
                        Task { await subscribe(d) }
                    }
                    .buttonStyle(.ink)
                    .disabled(model.busy || (d.platform == .feishu && company.trimmingCharacters(in: .whitespaces).isEmpty))
                    if let id = justAdded, id == d.id {
                        Button(model.busy ? "正在检查…" : "立即检查") { Task { await model.collect(source: id) } }
                            .disabled(model.busy)
                    }
                    if let h = r.homepage { Button("打开官网") { visit(h) } }
                }
            } else if let h = r.homepage {
                Button("打开官网") { visit(h) }
            }
            if let f = model.failure {
                Prose(text: f, font: D.tiny).foregroundStyle(D.vermilion)
            }
        }
        .padding(D.group)
        .background(D.sunken, in: RoundedRectangle(cornerRadius: 6))
    }

    private static let word: [DetectResult_verdict: String] = [
        .ready: "可订阅", .needs_ua: "可订阅（需使用浏览器 UA）", .unsupported: "不支持", .unknown: "无法识别",
    ]

    @ViewBuilder private var subscriptions: some View {
        let subs = model.portalSources
        VStack(alignment: .leading, spacing: D.inline) {
            SectionHead(text: subs.isEmpty ? "已订阅" : "已订阅 \(subs.count) 家")
            if subs.isEmpty {
                Empty(text: "暂无订阅。订阅后，新岗位会加入网申栏。")
            }
            ForEach(subs, id: \.id) { s in
                row(s)
                Divider().overlay(D.rule)
            }
            Text("关键词、城市和招聘类型在「岗位来源」中设置。")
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
                    .help(s.enabled ? "已启用" : "已停用")
                Text(sourceName(s)).font(D.bodyEmph)
                Text(SourcesSheet.platformName[s.platform.rawValue] ?? s.platform.rawValue)
                    .font(D.tiny).foregroundStyle(D.quiet)
                Spacer(minLength: D.inline)
                Text(h.lastOkAt.map { "已收录 \(Int(h.totalJobs)) 个 · 上次检查 " + Words.clock($0) } ?? "尚未检查")
                    .font(D.tiny).monospacedDigit().foregroundStyle(broken ? D.vermilion : D.faint)
                Button("检查") { Task { await model.collect(source: s.id) } }
                    .controlSize(.small).disabled(model.busy || !s.enabled || SourcesSheet.needsUa(s))
                Button("取消订阅") { Task { await model.removeSource(s.id) } }
                    .controlSize(.small)
                    .help("已加入岗位池的岗位会保留")
            }
            if !s.needs.isEmpty {
                SourceNeeds(model: model, source: s).padding(.leading, 28)
            }
            if broken, let e = h.lastError {
                Text("连续失败 \(Int(h.consecutiveFailures)) 次：\(e)").font(D.tiny).foregroundStyle(D.vermilion)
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
            model.toast = "已订阅 \(c.isEmpty ? draft.id : c)"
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

// MARK: - `--collect-check`

/// `--collect-check [来源 id]`（默认 boss）：照「采 BOSS」那条路跑一轮 —— 真 sidecar、内置浏览器（WebKit）、
/// 你自己在内置浏览器里的登录态 —— 跑之前、跑之后各打一遍那个平台的闸门。
/// 闸门一条不少：首次采集没确认时只开 1 页、收 1 条；暂停着的一页不开。
/// 会往岗位池里收、会记账、撞上验证会上锁，所以**不指 `ASSIT_DATA_DIR` 不跑**。
///
/// `CV_COLLECT_DETAIL=<岗位页网址>`：不采集，照人那样开那一页、走「收进岗位池」那条路读一次。
/// 首次采集不开详情页，读 JD 全文这一段只有这样才验得到（一页，和人点开一样）
@MainActor
func runCollectCheck(_ args: [String]) async -> Int32 {
    guard ProcessInfo.processInfo.environment["ASSIT_DATA_DIR"] != nil else {
        print("COLLECT-CHECK 不跑：先复制一份数据目录（连 assit.sqlite-wal 和 secrets/），用 ASSIT_DATA_DIR 指过去")
        return 2
    }
    let id = args.firstIndex(of: "--collect-check").flatMap { i in
        args.count > i + 1 && !args[i + 1].hasPrefix("-") ? args[i + 1] : nil
    } ?? "boss"
    let model = AppModel()
    await model.boot()
    if let f = model.failure, !model.needsSetup {
        print("COLLECT-CHECK FAIL 启动就失败了：\(f)")
        return 1
    }
    do {
        guard let s = try await model.client.sourcesList().first(where: { $0.id == id }) else {
            print("COLLECT-CHECK FAIL 没有来源「\(id)」")
            return 2
        }
        let t = try await model.client.sourcesTarget()
        print("来源 \(s.id) · \(s.platform.rawValue) · \(s.site ?? "—") · \(s.enabled ? "启用" : "停用")")
        print("  采集目标：\(t.seeking?.rawValue ?? "不限") · 城市 \(t.cities.joined(separator: "、")) · 关键词 \(t.keywords.joined(separator: "、"))")
        if !s.needs.isEmpty { print("  缺：\(s.needs)") }
        let platform = s.site ?? s.platform.rawValue
        func gate(_ when: String) async {
            guard let g = try? await model.client.guardList().first(where: { $0.platform == platform }) else { return }
            print("  闸门（\(when)）：\(g.locked ? "已暂停 \(g.lockKind ?? "") \(g.lockReason ?? "")" : "未暂停")"
                  + " · 首次采集 \(g.firstRunPending ? "待确认（试过 \(Int(g.firstRunAttempts)) 次）" : "已确认")"
                  + " · 今天 \(Int(g.usedToday))/\(Int(g.dailyLimit)) 页")
        }
        await gate("跑之前")
        let win = BrowserPanel.show(model, source: nil)
        if let u = ProcessInfo.processInfo.environment["CV_COLLECT_DETAIL"], u.hasPrefix("http") {
            return await readDetail(model, win, u)
        }
        if let u = ProcessInfo.processInfo.environment["CV_COLLECT_OUTLINE"], u.hasPrefix("http") {
            return await outlineOnly(model, win, u)
        }
        let started = Date()
        // 采集开的页跑完就关了；记下它最后停在哪儿，一个都没收时好回去看
        var lastUrl = ""
        let watch = Task { @MainActor in
            while !Task.isCancelled {
                if let u = WebHost.shared.tabs.last?.url, u.hasPrefix("http") { lastUrl = u }
                try? await Task.sleep(nanoseconds: 300_000_000)
            }
        }
        let rs = try await model.client.sourcesCollect(id)
        watch.cancel()
        for r in rs {
            print(String(format: "%5.1fs  ", Date().timeIntervalSince(started))
                  + "\(r.ok ? "✓" : "✗") 读到 \(Int(r.fetched)) · 收录 \(Int(r.ingested)) · 新岗位 \(Int(r.newJobs))"
                  + (r.error.map { " · \($0)" } ?? ""))
            for x in r.rejected { print("    · \(x.reason)") }
        }
        await gate("跑之后")
        let ok = rs.allSatisfy(\.ok) && rs.contains { $0.ingested > 0 }
        if !ok, !lastUrl.isEmpty {
            await lookAgain(model, win, lastUrl)
        }
        print(ok ? "COLLECT-CHECK OK" : "COLLECT-CHECK 一个都没收")
        return ok ? 0 : 1
    } catch {
        print("COLLECT-CHECK FAIL \(error.localizedDescription)")
        return 1
    }
}

/// 一个都没收时回去看那一页上到底是什么：照人在地址栏里敲的那样开（不经采集、不记账），
/// 打出地址、标题和正文开头，存一份结构大纲；`CV_COLLECT_SHOT=<图>` 再拍下窗口。
/// 「认不出岗位结构」可能是没登录、验证页，也可能是改版 —— 只有看到页面才分得清
@MainActor
private func lookAgain(_ model: AppModel, _ win: NSWindow, _ url: String) async {
    print("回看 \(url)")
    guard let tab = WebHost.shared.userOpen(url, newTab: true) else { return }
    try? await Task.sleep(nanoseconds: 12_000_000_000)
    let js = "JSON.stringify({u: location.href, t: document.title, b: document.body ? document.body.innerText.slice(0, 1200) : ''})"
    if case .string(let s)? = try? await WebHost.shared.eval(tab, js),
       let d = s.data(using: .utf8), let o = try? JSONSerialization.jsonObject(with: d) as? [String: String] {
        print("  地址：\(o["u"] ?? "")")
        print("  标题：\(o["t"] ?? "")")
        print("  正文开头：\((o["b"] ?? "").replacingOccurrences(of: "\n", with: " ⏎ "))")
    }
    if let r = try? await model.client.webOutline(tab) { print("  结构大纲：\(r.path)（\(Int(r.lines)) 行）") }
    if let path = ProcessInfo.processInfo.environment["CV_COLLECT_SHOT"] {
        print("  截图：" + (await shootBrowser(win, to: path) ?? "✗ 没拍下来"))
    }
}

/// `CV_COLLECT_OUTLINE=<网址>`：照人那样开一页（不经采集、不记账），只存结构大纲、打出地址和标题 ——
/// 不打正文（聊天页的正文是别人发给你的话）。对着没见过的页面写选择器用（2026-10-13：BOSS 聊天页的输入框和「发送」）。
/// `CV_COLLECT_SHOT=<图>` 再拍窗口
@MainActor
private func outlineOnly(_ model: AppModel, _ win: NSWindow, _ url: String) async -> Int32 {
    guard let tab = WebHost.shared.userOpen(url, newTab: true) else { return 2 }
    try? await Task.sleep(nanoseconds: 12_000_000_000)
    if case .string(let s)? = try? await WebHost.shared.eval(tab, "JSON.stringify([location.href, document.title])") {
        print("  页面：\(s)")
    }
    if let r = try? await model.client.webOutline(tab) { print("  结构大纲：\(r.path)（\(Int(r.lines)) 行）") }
    if let path = ProcessInfo.processInfo.environment["CV_COLLECT_SHOT"] {
        print("  截图：" + (await shootBrowser(win, to: path) ?? "✗ 没拍下来"))
    }
    return 0
}

@MainActor
private func readDetail(_ model: AppModel, _ win: NSWindow, _ url: String) async -> Int32 {
    print("详情 \(url)")
    guard let tab = WebHost.shared.userOpen(url, newTab: true) else { return 2 }
    try? await Task.sleep(nanoseconds: 10_000_000_000)
    do {
        let r = try await model.client.webIngestCurrent(tab)
        print("  \(r.outcome) · \(r.company) · \(r.title) · JD \(Int(r.jdChars)) 字" + (r.finalScore.map { " · \(Int($0)) 分" } ?? ""))
        for n in r.notes { print("    · \(n)") }
        print(r.jdChars > 0 ? "COLLECT-CHECK OK" : "COLLECT-CHECK 没读到 JD")
        return r.jdChars > 0 ? 0 : 1
    } catch {
        print("COLLECT-CHECK FAIL \(error.localizedDescription)")
        await lookAgain(model, win, url)
        return 1
    }
}
