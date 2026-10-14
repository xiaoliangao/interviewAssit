import AppKit
import SwiftUI

/// 自动采集的「敲」。到没到点、哪些源能跑、首轮闸门、风控锁 —— 全在 core 里判断；
/// 外壳只负责每隔一会儿问一次，再把结果画出来（DESIGN：外壳保留短操作与调度）。
///
/// 应用开着才跑：采集借的是应用里登录的会话，应用关了就没有会话可借。
extension AppModel {
    /// 自检开关跑在复制出来的数据目录上，借的却是你真的登录态：那份副本里的首次采集确认过、
    /// 一天的页数另算，自检一跑过一分半就会替副本翻 BOSS，和真实那份的页数叠在一起。
    /// 2026-10-14 `--greet-check` 等人点对话的那几分钟里真翻了 9 页
    static let selfCheck = CommandLine.arguments.contains { $0 == "--shot" || ($0.hasPrefix("--") && $0.hasSuffix("-check")) }

    /// 启动后先等一会儿再敲第一下 —— 刚打开的那一分钟是你在看东西，不是它在翻页
    func startAutoCollect() {
        guard autoTask == nil, !Self.selfCheck else { return }
        autoTask = Task { @MainActor [weak self] in
            try? await Task.sleep(for: .seconds(90))
            while !Task.isCancelled {
                await self?.autoTick()
                try? await Task.sleep(for: .seconds(600))
            }
        }
        Task { await loadCollectTarget() }
    }

    /// 你此刻是不是正在用这个应用：它在最前面，而且一分半之内碰过键盘或鼠标。
    /// 要登录的平台采集时会把内置浏览器翻出来，正打着字的时候不该这样
    private var userActive: Bool {
        guard NSApp.isActive else { return false }
        let idle = CGEventSource.secondsSinceLastEventType(
            .combinedSessionState, eventType: CGEventType(rawValue: UInt32.max)!)
        return idle < 90
    }

    func autoTick() async {
        // 手动那一轮正在跑、或者还停在首次设置页：这一拍让过去
        guard !busy, !needsSetup else { return }
        do {
            let r = try await client.sourcesAutoTick(SourcesAutoTickArg0(userActive: userActive))
            if !r.ran.isEmpty {
                let n = r.ran.reduce(0) { $0 + Int($1.newJobs) }
                let failed = r.ran.filter { !$0.ok }.map(\.sourceId)
                autoNote = "\(Words.clock(ISO8601DateFormatter().string(from: Date()))) 自动采集完成，新增 \(n) 个"
                    + (failed.isEmpty ? "" : "，失败的来源：" + failed.joined(separator: "、"))
                try await reload()
                await loadSources()
            }
            collectTarget = try await client.sourcesTarget()
        } catch {
            // 自动跑的失败不弹窗打断你，但要留在看得见的地方
            autoNote = "自动采集失败：\(error.localizedDescription)"
        }
    }

    func loadCollectTarget() async {
        do { collectTarget = try await client.sourcesTarget() }
        catch { failure = error.localizedDescription }
    }

    /// 存目标。招聘类型和城市是打分口径的一部分 —— 改了就按新口径重打一遍分，
    /// 否则池子里的分数还是旧口径算的，排序会和你刚说的话对不上
    func saveCollectTarget(_ t: SourcesSaveTargetArg0) async -> Bool {
        failure = nil
        let before = collectTarget
        do {
            collectTarget = try await client.sourcesSaveTarget(t)
            if before?.seeking?.rawValue != t.seeking.rawValue || before?.cities != collectTarget?.cities {
                _ = try await client.scoreRun(nil)
                try await reload()
            }
            toast = "已保存采集条件"
            return true
        } catch {
            failure = error.localizedDescription
            return false
        }
    }
}

/// 采集源面板顶上那一块：你在找什么、多久自动找一次。
struct CollectTargetCard: View {
    @ObservedObject var model: AppModel

    @State private var seeking: SourcesSaveTargetArg0_seeking = .社招
    @State private var cities = ""
    @State private var keywords = ""
    @State private var hours = 0
    @State private var filled = false

    private static let cadence: [(Int, String)] = [(0, "关闭"), (6, "每 6 小时"), (12, "每 12 小时"), (24, "每天")]

    var body: some View {
        VStack(alignment: .leading, spacing: D.inline) {
            SectionHead(text: "采集条件")
            Grid(alignment: .leading, horizontalSpacing: D.inline, verticalSpacing: 8) {
                GridRow {
                    label("招聘类型")
                    FieldSegments(selection: $seeking,
                                  options: Array(SourcesSaveTargetArg0_seeking.allCases), title: { $0.rawValue })
                }
                GridRow {
                    label("城市")
                    TextField("例：杭州、上海", text: $cities).textFieldStyle(.paper)
                }
                GridRow {
                    label("岗位")
                    TextField("例：后端开发、agent 开发", text: $keywords).textFieldStyle(.paper)
                }
                GridRow {
                    label("自动采集")
                    HStack(spacing: D.inline) {
                        FieldPicker(selection: $hours, options: Self.cadence.map(\.0),
                                    title: { h in Self.cadence.first { $0.0 == h }?.1 ?? "每 \(h) 小时" })
                            .frame(width: 128)
                        Text(status).font(D.tiny).foregroundStyle(D.faint)
                        Spacer(minLength: 0)
                        Button("保存") { Task { await save() } }
                            .buttonStyle(.ink).disabled(!changed || model.busy)
                    }
                }
            }
            Prose(text: "招聘类型和城市同时用于评分，修改后会重新评分。每个岗位分别搜索。助手搜索也使用这些条件。", font: D.tiny)
                .foregroundStyle(D.faint)
            Prose(text: "BOSS 等需要登录的平台，首次采集需手动进行并在「今日」确认。使用应用期间不会自动采集。", font: D.tiny)
                .foregroundStyle(D.faint)
            if let note = model.autoNote {
                Text(note).font(D.tiny).foregroundStyle(D.quiet)
            }
        }
        .onAppear(perform: fill)
        .onChange(of: model.collectTarget?.everyHours) { _ in if !filled { fill() } }
    }

    private func label(_ s: String) -> some View {
        Text(s).font(D.small).foregroundStyle(D.quiet).gridColumnAlignment(.trailing)
    }

    private var status: String {
        guard let t = model.collectTarget, t.everyHours > 0 else { return "仅手动采集" }
        var bits: [String] = []
        if let l = t.lastAutoAt { bits.append("上次 " + Words.clock(l)) }
        if let n = t.nextAutoAt { bits.append("下次 " + Words.clock(n)) } else { bits.append("暂无可自动采集的来源") }
        return bits.joined(separator: " · ")
    }

    /// 「杭州、上海」「后端, 前端」都认。助手搜索那一页用同一个
    static func split(_ s: String) -> [String] {
        s.split(whereSeparator: { "、,，;；\n".contains($0) }).map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
    }

    private var changed: Bool {
        guard let t = model.collectTarget else { return true }
        return t.seeking?.rawValue != seeking.rawValue || t.cities != Self.split(cities)
            || t.keywords != Self.split(keywords) || Int(t.everyHours) != hours
    }

    private func fill() {
        guard let t = model.collectTarget else { return }
        filled = true
        seeking = t.seeking.flatMap { SourcesSaveTargetArg0_seeking(rawValue: $0.rawValue) } ?? .社招
        cities = t.cities.joined(separator: "、")
        keywords = t.keywords.joined(separator: "、")
        hours = Self.cadence.map(\.0).contains(Int(t.everyHours)) ? Int(t.everyHours) : 0
    }

    private func save() async {
        _ = await model.saveCollectTarget(SourcesSaveTargetArg0(
            seeking: seeking, cities: Self.split(cities), keywords: Self.split(keywords), everyHours: Double(hours)))
        fill()
    }
}
