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

// MARK: - 给公司名找招聘官网

extension AppModel {
    var findingSite: Bool { siteFind.map { !$0.done } ?? false }

    func startFindSite(_ company: String) async {
        failure = nil
        do {
            let v = try await client.agentFindSiteStart(company)
            siteFind = v
            // 关掉订阅表就能看见它在浏览器里开的页：右边先摆成浏览器，左边在「网申」
            poolSource = .portal
            poolBrowser = true
            siteFindLoop?.cancel()
            siteFindLoop = Task { [weak self] in await self?.driveFindSite(v.id) }
        } catch { failure = error.localizedDescription }
    }

    func stopFindSite() async {
        guard let r = siteFind, !r.done else { return }
        if let v = try? await client.agentFindSiteStop(r.id) { siteFind = v }
    }

    private func driveFindSite(_ id: String) async {
        while let r = siteFind, r.id == id, !r.done, !Task.isCancelled {
            do {
                let v = try await client.agentFindSiteStep(id)
                guard siteFind?.id == id else { return }
                siteFind = v
            } catch {
                failure = error.localizedDescription
                if let v = try? await client.agentFindSiteStop(id) { siteFind = v }
                break
            }
        }
    }
}

/// 官网订阅里那一块：助手在找的时候一步一行，找到了把结果交回订阅表（那边有「订阅」钮）
struct FindSiteLog: View {
    @ObservedObject var model: AppModel
    let run: FindSiteView

    var body: some View {
        VStack(alignment: .leading, spacing: D.inline) {
            HStack(alignment: .firstTextBaseline, spacing: D.inline) {
                Text("正在查找「\(run.company)」的招聘官网").font(D.bodyEmph)
                Spacer(minLength: D.inline)
                if run.done {
                    Button("关闭") { model.siteFind = nil }.buttonStyle(.note)
                } else {
                    Button("停止") { Task { await model.stopFindSite() } }
                }
            }
            if run.done {
                StateWord(text: run.stopReason ?? "已停止", owed: run.result == nil)
                    .fixedSize(horizontal: false, vertical: true)
            } else {
                Text("第 \(Int(run.budget.steps)) / \(Int(run.budget.stepsMax)) 步 · 搜索 \(Int(run.budget.searches)) 次 · 打开 \(Int(run.budget.opens)) 页")
                    .font(D.tiny).monospacedDigit().foregroundStyle(D.faint)
            }
            VStack(alignment: .leading, spacing: 0) {
                ForEach(run.steps.reversed(), id: \.n) { s in
                    LedgerRow(dense: true, leadWidth: 22) {
                        Text("\(Int(s.n))").font(D.tiny).monospacedDigit().foregroundStyle(D.faint)
                    } content: {
                        VStack(alignment: .leading, spacing: 1) {
                            Text(s.thought.isEmpty ? s.did : "\(s.thought) · \(s.did)").font(D.small).lineLimit(2)
                            Text(s.result).font(D.tiny).foregroundStyle(s.ok ? D.faint : D.quiet).lineLimit(2)
                        }
                    }
                    Divider().overlay(D.rule)
                }
                if run.steps.isEmpty && !run.done {
                    Text("正在开始…").font(D.small).foregroundStyle(D.faint).padding(.vertical, 4)
                }
            }
        }
        .padding(D.group)
        .background(D.sunken, in: RoundedRectangle(cornerRadius: 6))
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
                            SectionHead(text: "助手搜索")
                            Spacer(minLength: D.inline)
                            Button("当前页面") { model.agentPane = false }
                                .buttonStyle(.note)
                                .help("查看当前页面的岗位信息")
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
                StateWord(text: run.stopReason ?? "已停止", owed: (run.stopReason ?? "").contains("风控"))
                    .fixedSize(horizontal: false, vertical: true)
            } else {
                Text(run.steps.last.map { $0.thought.isEmpty ? $0.did : $0.thought } ?? "正在开始…")
                    .font(D.bodyEmph).fixedSize(horizontal: false, vertical: true)
            }
            Text("第 \(Int(b.steps)) / \(Int(b.stepsMax)) 步 · 已打开 \(Int(b.opens)) / \(Int(b.opensMax)) 页 · 点击 \(Int(b.clicks)) 次 · 已收录 \(Int(b.collected)) / \(Int(b.collectMax))")
                .font(D.tiny).monospacedDigit().foregroundStyle(D.faint)
            // 目标摆在进度底下：看着它干活时要能对照「我让它找的是什么」
            Text(run.brief).font(D.tiny).foregroundStyle(D.quiet).lineSpacing(2).lineLimit(7)
                .fixedSize(horizontal: false, vertical: true)
                .help(run.brief)
            if let p = run.provider {
                Text("模型：\(model.providerName(p))").font(D.tiny).foregroundStyle(D.faint)
            }
        }
    }

    private var collected: some View {
        VStack(alignment: .leading, spacing: D.inline) {
            SectionHead(text: "已收录")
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
            SectionHead(text: "搜索记录")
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
                    Text("暂无").font(D.small).foregroundStyle(D.faint).padding(.vertical, 6)
                }
            }
        }
    }

    @ViewBuilder private var footer: some View {
        if run.done {
            HStack(spacing: D.inline) {
                Button("关闭") {
                    model.agent = nil
                    model.agentPane = false
                }
                Text("已收录的岗位已加入岗位池并完成评分。").font(D.tiny).foregroundStyle(D.faint)
                    .fixedSize(horizontal: false, vertical: true)
            }
        } else {
            HStack(spacing: D.inline) {
                Button("停止") { Task { await model.stopAgent() } }
                    .buttonStyle(.ink)
                Text("已收录的岗位会保留。").font(D.tiny).foregroundStyle(D.faint)
            }
        }
    }
}

extension AgentRunView {
    /// `--shot … jobs.agentlog` 用的示例：一轮跑到一半的样子。字是写死的，不进库
    static var shotSample: AgentRunView {
        let goal = AgentGoal(extra: "", sites: ["bytedance", "tencent"], maxCollect: 8)
        let steps: [(String, String, String, Bool)] = [
            ("先在字节搜 agent 后端", "在字节跳动搜索「agent 后端」", "找到 10 个", true),
            ("看第一条", "打开「AI Agent开发实习生-计算」", "已读取职位描述 693 字", true),
            ("方向和技术栈都对", "收录「字节跳动 · AI Agent开发实习生-计算」", "已加入岗位池 · 83 分", true),
            ("设计岗不要", "跳过「交互设计实习生」", "方向不符", true),
            ("换腾讯搜后台", "在腾讯搜索「后台开发 实习」", "页面上有 38 个可点元素", true),
            ("点开第一张卡片", "点击「后台开发 技术 ｜ 实习生 ｜ 工作地点：杭州」", "已打开「后台开发」，职位描述 512 字", true),
        ]
        return AgentRunView(
            id: "shot", goal: goal, brief: "招聘类型：实习\n城市：杭州\n岗位：后端开发、agent 开发", done: false, stopReason: nil,
            steps: steps.enumerated().map { i, s in AgentStepView(n: Double(i + 1), thought: s.0, did: s.1, result: s.2, ok: s.3) },
            collected: [AgentRunView_collectedItem(jobId: "shot1", title: "AI Agent开发实习生-计算", company: "字节跳动", finalScore: 83,
                                                   why: "职位描述写着 Go 与 Kubernetes，杭州，实习")],
            budget: AgentRunView_budget(steps: 6, stepsMax: 40, opens: 2, opensMax: 15, clicks: 1, clicksMax: 25, collected: 1, collectMax: 8),
            provider: "api:mine")
    }
}

// MARK: - `--agent-check`

/// `--agent-check site <公司名>` / `--agent-check collect "<补充要求>" [站点,站点] [收几个]`：
/// 招聘类型、城市、岗位照那份数据目录里的「采集条件」。
/// 照真的那条路跑一轮助手 —— 真 sidecar、内置浏览器（WebKit）、真模型接入点 —— 每一步打出来。
///
/// 和 `--ui-check` 的写路径一样危险：会真的发请求给模型、真的开网页，collect 还会真的往岗位池里收。
/// 所以**不指 `ASSIT_DATA_DIR` 不跑** —— 复制一份数据目录（连 `assit.sqlite-wal` 和 `secrets/`）再指过去
@MainActor
func runAgentCheck(_ args: [String]) async -> Int32 {
    guard ProcessInfo.processInfo.environment["ASSIT_DATA_DIR"] != nil else {
        print("AGENT-CHECK 不跑：先复制一份数据目录（连 assit.sqlite-wal 和 secrets/），用 ASSIT_DATA_DIR 指过去")
        return 2
    }
    guard let i = args.firstIndex(of: "--agent-check"), args.count > i + 2 else {
        print("用法：--agent-check site <公司名>　或　--agent-check collect \"<补充要求>\" [站点,站点] [收几个]")
        return 2
    }
    let mode = args[i + 1], text = args[i + 2]
    let model = AppModel()
    await model.boot()
    if let f = model.failure, !model.needsSetup {
        print("AGENT-CHECK FAIL 启动就失败了：\(f)")
        return 1
    }
    _ = BrowserPanel.show(model, source: nil)
    let started = Date()
    func stamp() -> String { String(format: "%5.1fs", Date().timeIntervalSince(started)) }
    func line(_ s: AgentStepView) {
        print("\(stamp())  \(Int(s.n)). \(s.ok ? "✓" : "✗") \(s.thought.isEmpty ? "" : "「\(s.thought)」")\(s.did) → \(s.result)")
    }
    let deadline = Date().addingTimeInterval(8 * 60)
    do {
        if mode == "site" {
            var v = try await model.client.agentFindSiteStart(text)
            print("找「\(text)」的招聘官网")
            var shown = 0
            while !v.done {
                if Date() > deadline { v = try await model.client.agentFindSiteStop(v.id); break }
                v = try await model.client.agentFindSiteStep(v.id)
                for s in v.steps.dropFirst(shown) { line(s) }
                shown = v.steps.count
            }
            print("停下：\(v.stopReason ?? "")　用的是 \(v.provider ?? "—")")
            if let r = v.result {
                print("结果：\(r.verdict.rawValue) · \(r.system ?? "—") · 公司 \(r.company ?? "—")")
                print("  订阅草稿：\(r.draft.map { "\($0.platform.rawValue) \($0.url ?? $0.adapter ?? $0.board ?? "") 浏览器UA=\($0.browserUa == true)" } ?? "（没有：采不了）")")
                print("  \(r.explain)")
            }
            print(v.result != nil ? "AGENT-CHECK OK" : "AGENT-CHECK 没找到")
            return v.result != nil ? 0 : 1
        }
        let setup = try await model.client.agentSetup()
        let sites = args.count > i + 3 ? args[i + 3].split(separator: ",").map(String.init) : setup.defaultSites
        let n = args.count > i + 4 ? Double(args[i + 4]) ?? 3 : 3
        var v = try await model.client.agentStart(AgentGoal(extra: text, sites: sites, maxCollect: n))
        print("采集：\(v.brief.replacingOccurrences(of: "\n", with: " / "))　站点 \(sites.joined(separator: ","))　收 \(Int(n)) 个")
        var shown = 0
        while !v.done {
            if Date() > deadline { v = try await model.client.agentStop(v.id); break }
            v = try await model.client.agentStep(v.id)
            for s in v.steps.dropFirst(shown) { line(s) }
            shown = v.steps.count
        }
        print("停下：\(v.stopReason ?? "")　用的是 \(v.provider ?? "—")")
        for c in v.collected {
            print("  收了 \(c.finalScore.map { "\(Int($0)) 分" } ?? "— 分")  \(c.company) · \(c.title) —— \(c.why)")
        }
        print(v.collected.isEmpty ? "AGENT-CHECK 一个都没收" : "AGENT-CHECK OK")
        return v.collected.isEmpty ? 1 : 0
    } catch {
        print("AGENT-CHECK FAIL \(error.localizedDescription)")
        return 1
    }
}
