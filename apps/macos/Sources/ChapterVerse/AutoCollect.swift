import AppKit
import SwiftUI

/// 自动采集的「敲」。到没到点、哪些源能跑、首轮闸门、风控锁 —— 全在 core 里判断；
/// 外壳只负责每隔一会儿问一次，再把结果画出来（DESIGN：外壳保留短操作与调度）。
///
/// 应用开着才跑：采集借的是应用里登录的会话，应用关了就没有会话可借。
extension AppModel {
    /// 启动后先等一会儿再敲第一下 —— 刚打开的那一分钟是你在看东西，不是它在翻页
    func startAutoCollect() {
        guard autoTask == nil else { return }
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
                autoNote = "\(Words.clock(ISO8601DateFormatter().string(from: Date()))) 自动采了一轮：新增 \(n) 个"
                    + (failed.isEmpty ? "" : "，出错的源：" + failed.joined(separator: "、"))
                try await reload()
                await loadSources()
            }
            collectTarget = try await client.sourcesTarget()
        } catch {
            // 自动跑的失败不弹窗打断你，但要留在看得见的地方
            autoNote = "自动采集没跑成：\(error.localizedDescription)"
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
            toast = "采集目标存好了"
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

    private static let cadence: [(Int, String)] = [(0, "不自动"), (6, "每 6 小时"), (12, "每 12 小时"), (24, "每天")]

    var body: some View {
        VStack(alignment: .leading, spacing: D.inline) {
            SectionHead(text: "采集目标")
            Grid(alignment: .leading, horizontalSpacing: D.inline, verticalSpacing: 8) {
                GridRow {
                    label("招聘类型")
                    Picker("", selection: $seeking) {
                        ForEach(SourcesSaveTargetArg0_seeking.allCases, id: \.self) { Text($0.rawValue).tag($0) }
                    }
                    .pickerStyle(.segmented).labelsHidden().fixedSize()
                }
                GridRow {
                    label("城市")
                    TextField("杭州、上海", text: $cities).textFieldStyle(.roundedBorder)
                }
                GridRow {
                    label("关键词")
                    TextField("agent 开发、后端开发 —— 每个词各搜一遍", text: $keywords).textFieldStyle(.roundedBorder)
                }
                GridRow {
                    label("自动采集")
                    HStack(spacing: D.inline) {
                        Picker("", selection: $hours) {
                            ForEach(Self.cadence, id: \.0) { Text($0.1).tag($0.0) }
                        }
                        .labelsHidden().fixedSize()
                        Text(status).font(D.tiny).foregroundStyle(D.faint)
                        Spacer(minLength: 0)
                        Button("存") { Task { await save() } }
                            .buttonStyle(.ink).disabled(!changed || model.busy)
                    }
                }
            }
            Prose(text: "招聘类型和城市也是打分的口径，改了会按新口径重新打分。实习和校招在腾讯、字节是另一个招聘站，会自动换过去。", font: D.tiny)
                .foregroundStyle(D.faint)
            Prose(text: "要登录的平台（BOSS）首轮要你自己点一次「采这个」、在「今日」放行之后才会自动跑；你正在用应用的时候它会等你停下来，再把内置浏览器翻出来采。", font: D.tiny)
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
        guard let t = model.collectTarget, t.everyHours > 0 else { return "只在你点「采一遍」时采" }
        var bits: [String] = []
        if let l = t.lastAutoAt { bits.append("上次 " + Words.clock(l)) }
        if let n = t.nextAutoAt { bits.append("下次 " + Words.clock(n)) } else { bits.append("暂时没有能自动跑的源") }
        return bits.joined(separator: " · ")
    }

    private static func split(_ s: String) -> [String] {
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
