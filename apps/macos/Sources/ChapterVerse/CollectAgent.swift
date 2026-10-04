import SwiftUI

/// 采集助手（plan S5.6；2026-10-04 用户要「让 app 里的 agent 操作内置浏览器完成目标职位的采集」）。
///
/// 外壳这一侧只做三件事：开一轮、一步一步要下去、画出来。能做什么全在 core ——
/// 动作表是固定的（搜、开、收、跳过、结束），模型给不出网址，也没有点页面按钮的那条路。
/// 这里没有在后台自己跑的东西：循环只在 `agentLoop` 里，停下就是不再要下一步
extension AppModel {
    var agentRunning: Bool { agent.map { !$0.done } ?? false }

    func startAgent(_ goal: AgentGoal) async {
        failure = nil
        do {
            let v = try await client.agentStart(goal)
            agent = v
            agentPane = true
            // 人要看着它在浏览器里搜、开页：把浏览器摆出来。只搜官网时左边换到「网申」—— 收进来的落在那一栏
            if !goal.sites.contains("boss") { poolSource = .portal }
            poolBrowser = true
            agentLoop?.cancel()
            agentLoop = Task { [weak self] in await self?.driveAgent(v.id) }
        } catch { failure = error.localizedDescription }
    }

    func stopAgent() async {
        guard let a = agent, !a.done else { return }
        // 不取消循环：跑到一半的那一步在 core 的检查点自己收手（等 BOSS 间隔、等模型回话的时候都算），
        // 回来的就是停下之后的样子
        if let v = try? await client.agentStop(a.id) { agent = v }
    }

    private func driveAgent(_ id: String) async {
        var seen = agent?.collected.count ?? 0
        while let a = agent, a.id == id, !a.done, !Task.isCancelled {
            do {
                let v = try await client.agentStep(id)
                guard agent?.id == id else { return }
                agent = v
            } catch {
                // 采集正占着锁、sidecar 出错：这一轮停下，原因写进进度
                failure = error.localizedDescription
                if let v = try? await client.agentStop(id) { agent = v }
                break
            }
            // 收进来一个就刷新左边的岗位池 —— 不然进度里写着「收了」，池子里却没有
            if let n = agent?.collected.count, n > seen {
                seen = n
                await loadGroups()
            }
        }
    }
}

// MARK: - 开一轮

struct AgentCollectSheet: View {
    @ObservedObject var model: AppModel
    @Binding var open: Bool

    @State private var setup: AgentSetup?
    @State private var brief = ""
    @State private var sites: Set<String> = []
    @State private var maxCollect = 8
    @State private var gate: ModelGate?
    @State private var problem: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            PanelHeader(title: "让助手采",
                        summary: "助手在内置浏览器里替你搜、读岗位页，挑合你目标的收进岗位池。它只搜、只读、只收：不点页面上的任何按钮，不打招呼，不投递。每一步都摆在浏览器右边，随时能停。") {
                Button("关掉") { open = false }
            }
            ScrollView {
                VStack(alignment: .leading, spacing: D.between - D.inline) {
                    goalField
                    siteList
                    limits
                }
                .padding(.top, D.between)
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            Divider().overlay(D.rule)
            footer.padding(.top, D.group)
        }
        .padding(16)
        .frame(width: 600, height: 640)
        .task { await load() }
    }

    private var goalField: some View {
        VStack(alignment: .leading, spacing: D.inline) {
            SectionHead(text: "找什么")
            FieldEditor(text: $brief, height: 132)
            Text("先照采集目标和打分规则拼了一份。写成人话就行：方向、城市、招聘类型、不要什么。这段字会交给模型。")
                .font(D.tiny).foregroundStyle(D.faint).fixedSize(horizontal: false, vertical: true)
        }
    }

    @ViewBuilder private var siteList: some View {
        VStack(alignment: .leading, spacing: D.inline) {
            SectionHead(text: "去哪儿找")
            if let s = setup {
                ForEach(s.sites, id: \.id) { site in
                    // BOSS 首轮没放行时 core 不把它放进默认勾选：那一页得人自己采、自己看
                    let locked = site.id == "boss" && !s.defaultSites.contains("boss")
                    HStack(alignment: .top, spacing: D.inline) {
                        Toggle("", isOn: Binding(
                            get: { sites.contains(site.id) },
                            set: { on in if on { sites.insert(site.id) } else { sites.remove(site.id) } }))
                            .labelsHidden().toggleStyle(.paper)
                            .disabled(locked)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(site.label).font(D.bodyEmph).foregroundStyle(locked ? D.faint : D.ink)
                            Text(site.note).font(D.tiny).foregroundStyle(D.faint)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    }
                }
            } else if let p = problem {
                Prose(text: p, font: D.small).foregroundStyle(D.vermilion)
            } else {
                Text("读取中…").font(D.small).foregroundStyle(D.faint)
            }
        }
    }

    private var limits: some View {
        VStack(alignment: .leading, spacing: D.inline) {
            SectionHead(text: "收几个")
            HStack(spacing: D.inline) {
                Text("这一轮最多收").font(D.small).foregroundStyle(D.quiet)
                FieldPicker(selection: $maxCollect, options: [3, 5, 8, 12, 20], title: { "\($0) 个" })
                    .frame(width: 90)
            }
            Text("一轮最多走 40 步、开 15 个详情页、搜 10 次。BOSS 的详情页之间隔 10–25 秒，和采集一样；撞上验证页整轮停下、上锁。")
                .font(D.tiny).foregroundStyle(D.faint).fixedSize(horizontal: false, vertical: true)
        }
    }

    private var footer: some View {
        HStack(alignment: .center, spacing: D.inline) {
            VStack(alignment: .leading, spacing: 4) {
                if let g = gate, !g.ok {
                    // 点之前就说缺什么：「没有接入点」和「敏感级不够」是两句话（同知识库）
                    Prose(text: g.message ?? "现在没有能用的模型接入点。", font: D.tiny).foregroundStyle(D.quiet)
                    Button("去设置") {
                        open = false
                        model.jumpTo = .settings
                    }
                    .buttonStyle(.note)
                } else if let f = model.failure {
                    Prose(text: f, font: D.tiny).foregroundStyle(D.vermilion)
                } else if let p = gate?.provider {
                    Text("交给 \(p)。目标和读到的岗位按「私有」处理，到不了只收公开内容的接入点。")
                        .font(D.tiny).foregroundStyle(D.faint).fixedSize(horizontal: false, vertical: true)
                }
            }
            Spacer(minLength: D.inline)
            Button("开始") { Task { await start() } }
                .buttonStyle(.ink)
                .disabled(gate?.ok != true || sites.isEmpty || model.agentRunning || model.busy
                          || brief.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
        }
    }

    private func load() async {
        model.failure = nil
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
        let goal = AgentGoal(brief: brief, sites: s.sites.map(\.id).filter(sites.contains), maxCollect: Double(maxCollect))
        await model.startAgent(goal)
        if model.failure == nil { open = false }
    }
}

// MARK: - 进度（浏览器右栏）

/// 一轮的进度。最新的一步排在最上面 —— 跑着的时候眼睛该在「它正在干什么」，不该自己往下滚
struct AgentLog: View {
    @ObservedObject var model: AppModel
    let run: AgentRunView
    /// 见 PageVerdict.band：小节标题坐在标题栏那一带里
    var band: CGFloat = 0

    private let inset: CGFloat = D.group + 8

    var body: some View {
        VStack(spacing: 0) {
            ScrollView {
                VStack(alignment: .leading, spacing: D.between - D.inline) {
                    VStack(alignment: .leading, spacing: 6) {
                        HStack(alignment: .center) {
                            SectionHead(text: "采集助手")
                            Spacer(minLength: D.inline)
                            Button("这一页") { model.agentPane = false }
                                .buttonStyle(.note)
                                .help("看浏览器里这一页的岗位详情")
                        }
                        .frame(height: band > 0 ? band : nil)
                        state
                    }
                    if !run.collected.isEmpty { collected }
                    steps
                }
                .padding(.horizontal, inset).padding(.top, band > 0 ? 0 : D.group).padding(.bottom, D.between)
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            Divider().overlay(D.rule)
            footer
                .padding(.horizontal, inset).padding(.vertical, D.group)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
        .background(D.paper)
    }

    @ViewBuilder private var state: some View {
        let b = run.budget
        VStack(alignment: .leading, spacing: 4) {
            if run.done {
                // 撞了风控是唯一要你接着做判断的停法（去解锁），只有它上朱
                StateWord(text: run.stopReason ?? "停了", owed: (run.stopReason ?? "").contains("风控"))
                    .fixedSize(horizontal: false, vertical: true)
            } else {
                Text(run.steps.last.map { $0.thought.isEmpty ? $0.did : $0.thought } ?? "在想第一步…")
                    .font(D.bodyEmph).fixedSize(horizontal: false, vertical: true)
            }
            Text("第 \(Int(b.steps)) / \(Int(b.stepsMax)) 步 · 开了 \(Int(b.opens)) / \(Int(b.opensMax)) 页 · 收了 \(Int(b.collected)) / \(Int(b.collectMax)) 个")
                .font(D.tiny).monospacedDigit().foregroundStyle(D.faint)
            if let p = run.provider {
                Text("用的是 \(p)").font(D.tiny).foregroundStyle(D.faint)
            }
        }
    }

    private var collected: some View {
        VStack(alignment: .leading, spacing: D.inline) {
            SectionHead(text: "收进岗位池的")
            VStack(alignment: .leading, spacing: 0) {
                ForEach(run.collected, id: \.jobId) { c in
                    Divider().overlay(D.rule)
                    LedgerRow(dense: true, leadWidth: 28) {
                        Text(c.finalScore.map { "\(Int($0))" } ?? "—")
                            .font(D.small).monospacedDigit().foregroundStyle(D.quiet)
                    } content: {
                        VStack(alignment: .leading, spacing: 2) {
                            Text("\(c.company) · \(c.title)").font(D.small).lineLimit(2)
                            // 模型那句「为什么收」只是旁注：分数是确定性打分打的，不看它
                            Text(c.why).font(D.tiny).foregroundStyle(D.faint).lineLimit(3)
                        }
                    }
                }
            }
        }
    }

    private var steps: some View {
        VStack(alignment: .leading, spacing: D.inline) {
            SectionHead(text: "每一步")
            VStack(alignment: .leading, spacing: 0) {
                ForEach(run.steps.reversed(), id: \.n) { s in
                    Divider().overlay(D.rule)
                    LedgerRow(dense: true, leadWidth: 22) {
                        Text("\(Int(s.n))").font(D.tiny).monospacedDigit().foregroundStyle(D.faint)
                    } content: {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(s.did).font(D.small).lineLimit(2)
                            Text(s.result).font(D.tiny)
                                .foregroundStyle(s.ok ? D.faint : D.quiet)
                                .lineLimit(3)
                        }
                    }
                }
                if run.steps.isEmpty {
                    Text("还没有").font(D.small).foregroundStyle(D.faint).padding(.vertical, 6)
                }
            }
        }
    }

    @ViewBuilder private var footer: some View {
        if run.done {
            HStack(spacing: D.inline) {
                Button("收起") {
                    model.agent = nil
                    model.agentPane = false
                }
                Text("收进来的岗位在左边的岗位池里，照常打了分。").font(D.tiny).foregroundStyle(D.faint)
                    .fixedSize(horizontal: false, vertical: true)
            }
        } else {
            HStack(spacing: D.inline) {
                Button("停下") { Task { await model.stopAgent() } }
                    .buttonStyle(.ink)
                Text("已经收进来的留着。").font(D.tiny).foregroundStyle(D.faint)
            }
        }
    }
}

/// 岗位池那一栏抬头上的入口。跑着的时候变成一行进度 + 停，回到详情那一侧也看得见它还在跑
struct AgentEntry: View {
    @ObservedObject var model: AppModel
    let ask: () -> Void

    var body: some View {
        if let a = model.agent, !a.done {
            HStack(spacing: D.inline) {
                Button("助手在采 · 第 \(Int(a.budget.steps)) 步 · 收了 \(Int(a.budget.collected)) 个") {
                    model.poolBrowser = true
                    model.agentPane = true
                }
                .buttonStyle(.note)
                .help("看助手每一步干了什么")
                Spacer(minLength: 4)
                Button("停") { Task { await model.stopAgent() } }.buttonStyle(.note)
            }
        } else {
            Button("让助手采…", action: ask)
                .disabled(model.busy)
                .help("让模型在内置浏览器里替你搜、读岗位页，挑合你目标的收进来。不点页面按钮，不投递")
        }
    }
}

extension AgentRunView {
    /// `--shot … jobs.agentlog` 用的示例：一轮跑到一半的样子。字是写死的，不进库
    static var shotSample: AgentRunView {
        let goal = AgentGoal(brief: "找后端实习，杭州", sites: ["bytedance", "tencent"], maxCollect: 8)
        let steps: [(String, String, String, Bool)] = [
            ("先在字节搜 agent 后端", "在字节跳动搜「agent 后端」", "搜到 10 个", true),
            ("看第一条", "打开「AI Agent开发实习生-计算」", "读到职位描述 693 字", true),
            ("方向和技术栈都对", "收「字节跳动 · AI Agent开发实习生-计算」", "收进岗位池 · 83 分", true),
            ("设计岗不要", "跳过「交互设计实习生」", "方向不对", true),
            ("换腾讯搜后台", "在腾讯搜「后台开发 实习」", "搜到 6 个", true),
            ("看这条的要求", "打开「后台开发」", "读到职位描述 512 字", true),
        ]
        return AgentRunView(
            id: "shot", goal: goal, done: false, stopReason: nil,
            steps: steps.enumerated().map { i, s in AgentStepView(n: Double(i + 1), thought: s.0, did: s.1, result: s.2, ok: s.3) },
            collected: [AgentRunView_collectedItem(jobId: "shot1", title: "AI Agent开发实习生-计算", company: "字节跳动", finalScore: 83,
                                                   why: "职位描述写着 Go 与 Kubernetes，杭州，实习")],
            budget: AgentRunView_budget(steps: 6, stepsMax: 40, opens: 2, opensMax: 15, collected: 1, collectMax: 8),
            provider: "api:mine")
    }
}
