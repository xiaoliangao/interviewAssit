import SwiftUI

/// 自动投递（2026-10-05）：待投队列逐个进申请表、填写，按你选的模式提交或等你审核。
/// 只挂在 BOSS 上的岗位点「立即沟通」打招呼（2026-10-13），两种模式照旧。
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

    func confirmAutoApply(_ jobId: String) async {
        guard let a = autoApply else { return }
        do {
            autoApply = try await client.autoApplyConfirm(a.runId, jobId)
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
            if it.status == .review || it.status == .unconfirmed, let tab = it.tabId {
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
                     ? "逐个进入官网申请页填写；填写完整的直接提交，有缺项的留给你审核。只在 BOSS 上的岗位直接点「立即沟通」。需要登录时会停下等你。"
                     : "逐个进入官网申请页填写，填完停在页面上，你核对后点「提交」。只在 BOSS 上的岗位停在岗位页，你点「打招呼」。需要登录时会停下等你。")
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
                  _ why: String?, resume: String? = "通用版") -> AutoApplyItem {
            AutoApplyItem(jobId: "j\(n)", company: company, title: title, channel: ch, status: st, why: why,
                          tabId: "t\(n)", consented: st == .submitted && ch == .portal ? ["我已阅读并同意《候选人隐私政策》"] : [],
                          resumeLabel: resume)
        }
        return AutoApplyView(
            runId: "aa_shot", mode: .review,
            items: [
                item(1, "示例科技", "后端开发实习生", .portal, .submitted, "投递成功"),
                item(2, "示例网络", "服务端开发实习生", .portal, .review, "必填项未填：身份证号"),
                item(3, "示例数据", "数据开发实习生", .boss, .review, nil),
                item(4, "示例智能", "AI 应用开发实习生", .boss, .unconfirmed, "已点击「立即沟通」，未看到发送提示。请在页面上确认后，点「记录投递」。"),
                item(5, "示例互娱", "Go 开发实习生", .boss, .skipped, "BOSS 首次采集待确认。在「今日」中确认后才能自动打招呼"),
            ],
            cursor: 5, done: true, stop: .done, message: "已投递 1 个，2 个待你处理", deferred: 0)
    }
}
