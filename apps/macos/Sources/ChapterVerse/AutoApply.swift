import SwiftUI

/// 自动投递（2026-10-05）：待投队列逐个进申请表、填写，按你选的模式提交或等你审核。
/// 只挂在 BOSS 上的岗位点「立即沟通」打招呼（2026-10-13）：先写好一句招呼语等你确认，
/// 确认后在聊天页写进去 —— 审核后提交由你按「发送」，直接提交替你按。
///
/// 外壳只开一轮、一步一步要下去、画出来；进申请表、填、提交全在 core（`ucAutoApply`）。
/// 跑的时候右边换成内置浏览器，你看得见它开哪一页、填了什么
extension AppModel {
    var autoApplyRunning: Bool { autoApply.map { !$0.done } ?? false }

    /// 上次选的模式。默认审核后提交
    var autoApplyMode: AutoApplyStartArg0_mode {
        get { AutoApplyStartArg0_mode(rawValue: UserDefaults.standard.string(forKey: "autoApply.mode") ?? "") ?? .review }
        set { UserDefaults.standard.set(newValue.rawValue, forKey: "autoApply.mode"); objectWillChange.send() }
    }

    func startAutoApply() async {
        failure = nil
        do {
            let v = try await client.autoApplyStart(AutoApplyStartArg0(mode: autoApplyMode))
            autoApply = v
            BrowserPanel.show(self, source: .portal)
            driveAutoApply(v.runId)
        } catch { failure = error.localizedDescription }
    }

    func stopAutoApply() async {
        guard let a = autoApply else { return }
        if let v = try? await client.autoApplyStop(a.runId) { autoApply = v }
    }

    /// 登录好了、看过验证页了：接着跑
    func resumeAutoApply() async {
        guard let a = autoApply else { return }
        do {
            let v = try await client.autoApplyResume(a.runId)
            autoApply = v
            if !v.done { driveAutoApply(v.runId) }
        } catch { failure = error.localizedDescription }
    }

    /// greeting：BOSS 那一行侧栏里的招呼语（可能改过）；官网的是 nil
    func confirmAutoApply(_ jobId: String, greeting: String? = nil) async {
        guard let a = autoApply else { return }
        do {
            autoApply = try await client.autoApplyConfirm(a.runId, jobId, greeting)
            try? await reload()
        } catch { failure = error.localizedDescription }
    }

    /// 「未确认」的那一份你在页面上看过了：按当时传的那一版记投递
    func markAutoApplySent(_ jobId: String) async {
        guard let a = autoApply else { return }
        do {
            autoApply = try await client.autoApplyMarkSent(a.runId, jobId)
            try? await reload()
        } catch { failure = error.localizedDescription }
    }

    func skipAutoApply(_ jobId: String) async {
        guard let a = autoApply else { return }
        if let v = try? await client.autoApplySkip(a.runId, jobId) { autoApply = v }
    }

    /// 切到那一份的标签页（审核时看它填了什么）
    func showAutoApplyTab(_ tabId: String) {
        BrowserPanel.show(self, source: nil)
        WebHost.shared.select(tabId)
    }

    private func driveAutoApply(_ id: String) {
        autoApplyLoop?.cancel()
        autoApplyLoop = Task { [weak self] in
            while let self, let a = self.autoApply, a.runId == id, !a.done, !Task.isCancelled {
                do {
                    let v = try await self.client.autoApplyStep(id)
                    guard self.autoApply?.runId == id else { return }
                    self.autoApply = v
                } catch {
                    self.failure = error.localizedDescription
                    if let v = try? await self.client.autoApplyStop(id) { self.autoApply = v }
                    break
                }
            }
            // 投出去的要在「进行中」里看得见，队列里那一条也标成已投
            try? await self?.reload()
        }
    }
}

/// 自动投递这一轮：每个岗位一行。朱只给你要做的：待你审核的、未确认的、整轮停下等你的
struct AutoApplyPane: View {
    @ObservedObject var model: AppModel
    let run: AutoApplyView
    /// 侧栏里窄：按钮另起一行
    var compact = false

    var body: some View {
        VStack(alignment: .leading, spacing: D.inline) {
            HStack(spacing: D.inline) {
                if !run.done { ProgressView().controlSize(.small) }
                Text(headline).font(D.small)
            }
            if let m = run.message, run.stop == .login || run.stop == .risk || run.stop == .error {
                Prose(text: m, font: D.small).foregroundStyle(D.vermilion)
            }
            ForEach(run.items, id: \.jobId) { it in row(it) }
            if run.deferred > 0 {
                Text("另有 \(Int(run.deferred)) 个岗位留到下一轮。").font(D.tiny).foregroundStyle(D.faint)
            }
            HStack(spacing: D.inline) {
                if run.stop == .login || run.stop == .risk {
                    Button("继续") { Task { await model.resumeAutoApply() } }.buttonStyle(.ink).controlSize(.small)
                }
                if !run.done || run.stop == .login || run.stop == .risk {
                    Button("停止") { Task { await model.stopAutoApply() } }.controlSize(.small)
                } else {
                    Button("关闭") { model.autoApply = nil }.controlSize(.small)
                }
            }
        }
    }

    private var headline: String {
        let mode = run.mode == .direct ? "直接提交" : "审核后提交"
        if run.done { return "自动投递（\(mode)）· " + (run.message ?? "已结束") }
        let n = min(Int(run.cursor) + 1, run.items.count)
        return "自动投递（\(mode)）· 第 \(n) / \(run.items.count) 个"
    }

    private func word(_ it: AutoApplyItem) -> (String, Bool) {
        let boss = it.channel == .boss
        switch it.status {
        case .pending: return ("等待", false)
        case .opening: return (boss ? "正在打开岗位页" : "正在进入申请页", false)
        case .filling: return ("正在填写", false)
        case .submitting: return (boss ? "正在打招呼" : "正在提交", false)
        case .review: return (boss ? "待你确认" : "待你审核", true)
        case .submitted: return (boss ? "已打招呼" : "已投递", false)
        case .unconfirmed: return ("未确认", true)
        case .skipped: return ("已跳过", false)
        case .failed: return ("未完成", true)
        }
    }

    @ViewBuilder private func row(_ it: AutoApplyItem) -> some View {
        let (w, owed) = word(it)
        VStack(alignment: .leading, spacing: 4) {
            HStack(alignment: .firstTextBaseline, spacing: D.inline) {
                StateWord(text: w, owed: owed)
                Text("\(it.company) · \(it.title)").font(D.small).lineLimit(1)
            }
            if let why = it.why, !why.isEmpty {
                Prose(text: why, font: D.tiny).foregroundStyle(D.quiet)
            }
            if !it.consented.isEmpty {
                Text("已代为勾选：" + it.consented.joined(separator: "；")).font(D.tiny).foregroundStyle(D.faint)
            }
            if it.channel == .boss, it.status == .review, let g = it.greeting, let tab = it.tabId {
                GreetingBox(model: model, item: it, draft: g, tab: tab)
            } else if it.status == .review || it.status == .unconfirmed, let tab = it.tabId {
                HStack(spacing: D.inline) {
                    Button("查看") { model.showAutoApplyTab(tab) }.controlSize(.small)
                    if it.status == .review {
                        Button(it.channel == .boss ? "打招呼" : "提交") { Task { await model.confirmAutoApply(it.jobId) } }
                            .buttonStyle(.ink).controlSize(.small).disabled(model.autoApplyRunning)
                        Button("跳过") { Task { await model.skipAutoApply(it.jobId) } }.controlSize(.small)
                    } else if it.resumeLabel != nil {
                        // 没有传上去的那一版就记不了，只能去「投递进度」挑 PDF（why 里说了）
                        Button("记录投递") { Task { await model.markAutoApplySent(it.jobId) } }
                            .buttonStyle(.ink).controlSize(.small).disabled(model.autoApplyRunning)
                    }
                }
            }
        }
        .padding(.vertical, 2)
    }
}

/// BOSS 那一行：写好的招呼语，你看过、可以改，点「打招呼」才发。
/// 改过的字留在这一行里，换了岗位（jobId 变了）才换成那一行的草稿
private struct GreetingBox: View {
    @ObservedObject var model: AppModel
    let item: AutoApplyItem
    let draft: GreetingDraft
    let tab: String
    @State private var text: String

    init(model: AppModel, item: AutoApplyItem, draft: GreetingDraft, tab: String) {
        self.model = model
        self.item = item
        self.draft = draft
        self.tab = tab
        _text = State(initialValue: draft.text)
    }

    private var origin: String {
        if text.trimmingCharacters(in: .whitespacesAndNewlines) != draft.text { return "已修改" }
        let used = draft.claimIds.isEmpty ? "" : " · 用到 \(draft.claimIds.count) 条经历要点"
        return draft.source == .model ? "按岗位写的" + used : "模板" + used
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            FieldEditor(text: $text, height: 92)
            Text(origin).font(D.tiny).foregroundStyle(D.faint)
            if let f = draft.fallback, draft.source == .template {
                Prose(text: f, font: D.tiny).foregroundStyle(D.faint)
            }
            HStack(spacing: D.inline) {
                Button("查看") { model.showAutoApplyTab(tab) }.controlSize(.small)
                Button("打招呼") { Task { await model.confirmAutoApply(item.jobId, greeting: text) } }
                    .buttonStyle(.ink).controlSize(.small)
                    .disabled(model.autoApplyRunning || text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                Button("跳过") { Task { await model.skipAutoApply(item.jobId) } }.controlSize(.small)
            }
        }
    }
}

/// 「投递进度」待投递那一节顶上：选模式、开始
struct AutoApplyControls: View {
    @ObservedObject var model: AppModel

    var body: some View {
        VStack(alignment: .leading, spacing: D.inline) {
            if let run = model.autoApply {
                AutoApplyPane(model: model, run: run)
            } else {
                Picker("", selection: Binding(get: { model.autoApplyMode }, set: { model.autoApplyMode = $0 })) {
                    Text("审核后提交").tag(AutoApplyStartArg0_mode.review)
                    Text("直接提交").tag(AutoApplyStartArg0_mode.direct)
                }
                .pickerStyle(.segmented).labelsHidden().fixedSize()
                Text(model.autoApplyMode == .direct
                     ? "逐个进入官网申请页填写；填写完整的直接提交，有缺项的留给你审核。只在 BOSS 上的岗位写好招呼语等你确认，确认后自动发送。需要登录时会停下等你。"
                     : "逐个进入官网申请页填写，填完停在页面上，你核对后点「提交」。只在 BOSS 上的岗位写好招呼语等你确认，确认后写进聊天框，由你按「发送」。需要登录时会停下等你。")
                    .font(D.tiny).foregroundStyle(D.faint)
                Button("自动投递") { Task { await model.startAutoApply() } }
                    .buttonStyle(.ink).controlSize(.small)
                    .disabled(model.busy || !model.queue.contains { !$0.applied })
            }
        }
        .padding(.bottom, D.inline)
    }
}

extension AutoApplyView {
    /// `--shot apply.auto`：跑完一轮的样子。写死的示例，不进库、不开页
    static var shotSample: AutoApplyView {
        func item(_ n: Int, _ company: String, _ title: String, _ ch: AutoApplyItem_channel, _ st: AutoApplyItem_status,
                  _ why: String?, resume: String? = "通用版", greeting: GreetingDraft? = nil) -> AutoApplyItem {
            AutoApplyItem(jobId: "j\(n)", company: company, title: title, channel: ch, status: st, why: why,
                          tabId: "t\(n)", consented: st == .submitted && ch == .portal ? ["我已阅读并同意《候选人隐私政策》"] : [],
                          resumeLabel: resume, greeting: greeting)
        }
        return AutoApplyView(
            runId: "aa_shot", mode: .review,
            items: [
                item(1, "示例科技", "后端开发实习生", .portal, .submitted, "投递成功"),
                item(2, "示例网络", "服务端开发实习生", .portal, .review, "必填项未填：身份证号"),
                item(3, "示例数据", "数据开发实习生", .boss, .review, nil,
                     greeting: GreetingDraft(text: "您好，我是某某大学计算机专业的硕士研究生（27届），每周可实习 4 天。做过：参与订单服务的接口开发。对「数据开发实习生」这个岗位很感兴趣，希望能进一步沟通。",
                                             source: .model, claimIds: ["claim-demo-1"])),
                item(4, "示例智能", "AI 应用开发实习生", .boss, .unconfirmed, "招呼语已写进聊天框。请在页面上按「发送」，发出后点「记录投递」。"),
                item(5, "示例互娱", "Go 开发实习生", .boss, .skipped, "BOSS 首次采集待确认。在「今日」中确认后才能自动打招呼"),
            ],
            cursor: 5, done: true, stop: .done, message: "已投递 1 个，2 个待你处理", deferred: 0)
    }
}

// MARK: - 自检：`--greet-check`（2026-10-13）

/// 招呼语这一段能不发出任何东西就验到的部分：
///
/// 1. 给 BOSS 上的几个岗位各写一句（真模型、过闸门、没过用模板），打出来 —— 不开页。
///    `CV_GREET_JOBS=<id,id>` 指定岗位，默认取 BOSS 栏里有薪资（读过详情页）的前三个
/// 2. `CV_GREET_CHAT=1`：开 BOSS 的聊天页，等你在窗口里点开一个**已有的**对话（挑没有未读的），
///    把一句话写进输入框、读回来、看找不找得到「发送」、再擦掉。**不点「发送」**
///
/// 会调模型、会开 BOSS 的聊天页，所以**不指 `ASSIT_DATA_DIR` 不跑**（复制一份）
@MainActor
func runGreetCheck(_ args: [String]) async -> Int32 {
    let env = ProcessInfo.processInfo.environment
    guard env["ASSIT_DATA_DIR"] != nil else {
        print("GREET-CHECK 不跑：先复制一份数据目录（连 assit.sqlite-wal 和 secrets/），用 ASSIT_DATA_DIR 指过去")
        return 2
    }
    let model = AppModel()
    await model.boot()
    if let f = model.failure, !model.needsSetup {
        print("GREET-CHECK FAIL 启动就失败了：\(f)")
        return 1
    }
    var ok = true
    do {
        var ids = (env["CV_GREET_JOBS"] ?? "").split(separator: ",").map { String($0).trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
        if ids.isEmpty {
            let boss = try await model.client.jobsQuery(JobFilter(platforms: ["boss"], limit: 50))
            ids = boss.filter { $0.salaryRaw != nil && $0.platforms == ["boss"] }.prefix(3).map(\.jobId)
        }
        for id in ids {
            let g = try await model.client.greetingDraft(id)
            let job = model.jobs.first { $0.jobId == id }
            print("── \(job.map { "\($0.company) · \($0.title)" } ?? id)")
            print("  \(g.source == .model ? "模型" : "模板") · \(g.text.count) 字 · 用到 \(g.claimIds.count) 条经历要点")
            if let f = g.fallback { print("  没用模型那一版：\(f)") }
            print("  「\(g.text)」")
            if g.text.isEmpty { ok = false }
        }
    } catch {
        print("GREET-CHECK FAIL 写招呼语：\(error.localizedDescription)")
        return 1
    }
    guard env["CV_GREET_CHAT"] == "1" else { return ok ? 0 : 1 }

    _ = BrowserPanel.show(model, source: nil)
    guard let tab = WebHost.shared.userOpen("https://www.zhipin.com/web/geek/chat", newTab: true) else { return 2 }
    print("聊天页已打开：请在窗口里点开一个已有的对话（挑没有未读的）。最多等 10 分钟，不会发出任何东西")
    let probe = "测试写入，不会发送"
    var seen = ""
    var picked = false
    for _ in 0..<300 {
        try? await Task.sleep(nanoseconds: 2_000_000_000)
        guard let r = try? await model.client.webChatCheck(tab, probe) else { continue }
        // 认不出输入框时只打卡在哪一步（对话区、没选中那一屏、顶上几个字），不打页面上的字
        let at = "对话区 \(r.root ? "✓" : "✗") · 没选中 \(r.empty ? "是" : "否") · 输入框 \(r.input ? "✓" : "✗") · 顶上 \(r.header.count) 字"
        if at != seen { print("  \(at)"); seen = at }
        if r.root && !r.empty { picked = true }
        if !r.input { continue }
        print("  地址：\(r.url)")
        print("  对话顶上：\(r.header.isEmpty ? "（没认出）" : "认出了 \(r.header.count) 个字")")
        print("  你发过的：\(Int(r.mine)) 条")
        print("  写进去：\(r.wrote ? "✓" : "✗") 读回「\(r.readBack)」")
        print("  「发送」：\(r.send ? "✓ 找得到（没有点）" : "✗ 没找到")")
        print("  擦掉：\(r.cleared ? "✓" : "✗ 输入框里还有字，请手动删掉")")
        if let e = r.error { print("  ✗ \(e)") }
        if let o = try? await model.client.webOutline(tab) { print("  结构大纲：\(o.path)（\(Int(o.lines)) 行）") }
        let pass = r.wrote && r.send && r.cleared && r.error == nil
        print(pass ? "GREET-CHECK OK" : "GREET-CHECK 写入这一段没过")
        return pass && ok ? 0 : 1
    }
    // 等满了还没认出输入框：多半是选择器对不上真实页面，留一份结构大纲对着改
    if let o = try? await model.client.webOutline(tab) { print("  结构大纲：\(o.path)（\(Int(o.lines)) 行）") }
    print(picked ? "GREET-CHECK 对话打开了，但没认出输入框：选择器对不上这一页，对着结构大纲改" : "GREET-CHECK 没等到你点开对话")
    return 1
}
