import AppKit
import SwiftUI

/// 网申助手（2026-10-05）：按个人资料和网申常答填当前页的网申表。
///
/// 外壳只开一轮、一步一步要下去、画出来。模型只说「哪一格填哪条资料」，值、选项、日期都由 core 照原样写并读回核对；
/// 不提交、不保存、不点下一步。循环只在 `driveFormAgent` 里，停下就是不再要下一步
extension AppModel {
    var formAgentRunning: Bool { formAgent.map { !$0.done } ?? false }

    func startFormAgent(tabId: String, jobHint: String?) async {
        failure = nil
        do {
            let v = try await client.formAgentStart(FormAgentStartArg0(tabId: tabId, jobHint: jobHint))
            formAgent = v
            formAgentLoop?.cancel()
            formAgentLoop = Task { [weak self] in await self?.driveFormAgent(v.runId) }
        } catch { failure = error.localizedDescription }
    }

    func stopFormAgent() async {
        guard let a = formAgent, !a.done else { return }
        if let v = try? await client.formAgentStop(a.runId) { formAgent = v }
    }

    private func driveFormAgent(_ id: String) async {
        while let a = formAgent, a.runId == id, !a.done, !Task.isCancelled {
            do {
                let v = try await client.formAgentStep(id)
                guard formAgent?.runId == id else { return }
                formAgent = v
            } catch {
                failure = error.localizedDescription
                if let v = try? await client.formAgentStop(id) { formAgent = v }
                break
            }
        }
    }
}

/// 浏览器侧栏「网申表」里助手那一块：跑着时是进度，停下后是结果。
/// 朱只给你要核对、要补的：按预设填的决策项、留给你的、还空着的必填项、没填上的
struct FormAgentPane: View {
    let run: FormAgentView
    let onStop: () -> Void
    let onClose: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: D.inline) {
            if !run.done {
                HStack(spacing: D.inline) {
                    ProgressView().controlSize(.small)
                    Text("正在填写… 第 \(Int(run.step) + 1) 步").font(D.small)
                }
                resumeLine
                if let s = run.steps.last {
                    lines(s.lines.suffix(6).map { ($0.ok, $0.text) })
                }
                Button("停止", action: onStop).controlSize(.small)
            } else {
                Text(summary).font(D.small)
                resumeLine
                if let m = run.message, run.stop != .done {
                    Prose(text: m, font: D.small).foregroundStyle(run.stop == .error ? D.vermilion : D.quiet)
                }
                // 同一条预设重填过只列一次（按资料编号认，字段名两次可能读得不一样）
                let decided = run.filled.filter(\.decision).reduce(into: [FormAgentFilled]()) { acc, f in
                    if !acc.contains(where: { $0.key == f.key }) { acc.append(f) }
                }
                if !decided.isEmpty {
                    group("按预设填写，请核对", decided.map { "\($0.field)：\($0.value)" }, owed: true)
                }
                if !run.requiredEmpty.isEmpty { group("必填项未填", run.requiredEmpty, owed: true) }
                if !run.left.isEmpty { group("留给你", run.left.map { "\($0.field)（\($0.why)）" }, owed: true) }
                if !run.failed.isEmpty { group("未能填写", run.failed.map { "\($0.field)：\($0.why)" }, owed: true) }
                if !run.filled.isEmpty {
                    DisclosureGroup("已填写 \(run.filled.count) 项") {
                        lines(run.filled.map { (true, "\($0.field)：\($0.value)") })
                            .padding(.top, 4)
                    }
                    .font(D.small)
                }
                Text("请在页面上核对后自行提交。").font(D.tiny).foregroundStyle(D.faint)
                Button("关闭", action: onClose).controlSize(.small)
            }
        }
    }

    /// 这一轮传哪份简历。为别的岗位定制的那份上朱：传之前你多半想换一份
    private var resumeLine: some View {
        let (text, owed): (String, Bool) = {
            guard let r = run.resume else { return ("简历：未采用，文件框留给你", false) }
            switch r.kind {
            case .job: return ("简历：为这个岗位定制 · \(r.label)", false)
            case .general, .given: return ("简历：通用版 · \(r.label)", false)
            case .other: return ("简历：为其他岗位定制 · \(r.label)", true)
            }
        }()
        return Prose(text: text, font: D.tiny).foregroundStyle(owed ? D.vermilion : D.quiet)
    }

    private var summary: String {
        var parts = ["已填写 \(run.filled.count) 项"]
        if run.uploaded != nil { parts.append("已上传简历") }
        let owe = run.left.count + run.requiredEmpty.count + run.failed.count
        if owe > 0 { parts.append("\(owe) 项待处理") }
        return parts.joined(separator: " · ")
    }

    @ViewBuilder private func group(_ title: String, _ items: [String], owed: Bool) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            StateWord(text: title, owed: owed)
            ForEach(Array(items.prefix(12).enumerated()), id: \.offset) { _, t in
                Prose(text: t, font: D.small).foregroundStyle(D.ink)
            }
            if items.count > 12 { Text("另有 \(items.count - 12) 项").font(D.tiny).foregroundStyle(D.faint) }
        }
    }

    @ViewBuilder private func lines(_ rows: [(Bool, String)]) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            ForEach(Array(rows.enumerated()), id: \.offset) { _, r in
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Text(r.0 ? "✓" : "✗").font(D.tiny).foregroundStyle(r.0 ? D.quiet : D.vermilion)
                    Prose(text: r.1, font: D.small).foregroundStyle(r.0 ? D.ink : D.quiet)
                }
            }
        }
    }
}

// MARK: - `--form-check`

/// `--form-check [夹具]`：网申助手的真路自检。内置浏览器装一张合成网申表（真的组件库：antd 的下拉、级联、日期面板、
/// 加一段经历、文件上传），经 sidecar 用**真模型接入点**拿一份合成资料从头填到停，再和预期逐项比 ——
/// 陷阱也在里面：紧急联系人不能填本人、资料里没有的不能凑、「我已阅读并同意」不能勾、保存和提交不能点。
///
/// 会真的发请求给模型，所以**不指 `ASSIT_DATA_DIR` 不跑**：复制一份数据目录（连 `assit.sqlite-wal` 和 `secrets/`）再指过去。
/// 资料是合成的（不是你的），不落快照。组件库从 CDN 载，要联网。全过打印 `FORM-CHECK OK`
@MainActor
func runFormCheck(_ args: [String]) async -> Int32 {
    guard ProcessInfo.processInfo.environment["ASSIT_DATA_DIR"] != nil else {
        print("FORM-CHECK 不跑：先复制一份数据目录（连 assit.sqlite-wal 和 secrets/），用 ASSIT_DATA_DIR 指过去")
        return 2
    }
    let model = AppModel()
    await model.boot()
    if let f = model.failure, !model.needsSetup {
        print("FORM-CHECK FAIL 启动就失败了：\(f)")
        return 1
    }
    _ = BrowserPanel.show(model, source: nil)
    if let i = args.firstIndex(of: "live"), args.count > i + 1 {
        return await runFormLive(model, url: args[i + 1], jobHint: args.count > i + 2 ? args[i + 2] : nil)
    }
    if let i = args.firstIndex(of: "auto") {
        let mode = AutoApplyStartArg0_mode(rawValue: args.count > i + 1 ? args[i + 1] : "") ?? .review
        return await runAutoApplyLive(model, mode: mode)
    }
    let pick = args.firstIndex(of: "--form-check").flatMap { i in args.count > i + 1 && !args[i + 1].hasPrefix("-") ? args[i + 1] : nil }
    let pdf = FileManager.default.temporaryDirectory.appendingPathComponent("cv-form-check.pdf")
    try? Data("%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[]/Count 0>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n".utf8).write(to: pdf)
    defer { try? FileManager.default.removeItem(at: pdf) }
    var allOK = true
    do {
        let fixtures = try await model.client.formAgentFixtures().filter { pick == nil || $0.id == pick }
        if fixtures.isEmpty { print("FORM-CHECK 没有这个夹具：\(pick ?? "")"); return 2 }
        for fx in fixtures {
            print("── \(fx.title)")
            let tab = await WebHost.shared.openHTML(fx.html, baseURL: URL(string: fx.baseUrl))
            let started = Date()
            let r = try await model.client.formAgentCheck(FormAgentCheckArg0(tabId: tab, fixtureId: fx.id, resumePath: pdf.path))
            for s in r.view.steps {
                print("  第 \(Int(s.n)) 步\(s.thought.isEmpty ? "" : "「\(s.thought)」")")
                for l in s.lines { print("    \(l.ok ? "✓" : "✗") \(l.text)") }
            }
            print("  停下：\(r.view.message ?? "")（\(r.view.stop?.rawValue ?? "")）· \(Int(r.view.step)) 步 · \(String(format: "%.0f", Date().timeIntervalSince(started))) 秒")
            if !r.view.left.isEmpty { print("  留给你：" + r.view.left.map { "\($0.field)（\($0.why)）" }.joined(separator: "、")) }
            if !r.view.requiredEmpty.isEmpty { print("  还空着的必填：" + r.view.requiredEmpty.joined(separator: "、")) }
            let bad = r.items.filter { !$0.ok }
            print("  逐项：\(r.items.count - bad.count)/\(r.items.count) 对")
            for b in bad { print("    ✗ \(b.field)  要「\(show(b.want))」 实际「\(show(b.got))」") }
            if !r.events.isEmpty { print("    ✗ 按过：\(r.events.joined(separator: "、"))") }
            if let shot = ProcessInfo.processInfo.environment["CV_FORM_SHOT"] {
                let path = fixtures.count > 1 ? shot.replacingOccurrences(of: ".png", with: "-\(fx.id).png") : shot
                if let win = NSApp.windows.first(where: { $0.isVisible && $0.contentView != nil }), let view = win.contentView,
                   let rep = view.bitmapImageRepForCachingDisplay(in: view.bounds) {
                    view.cacheDisplay(in: view.bounds, to: rep)
                    try? rep.representation(using: .png, properties: [:])?.write(to: URL(fileURLWithPath: path))
                }
            }
            if !r.ok { allOK = false }
            if ProcessInfo.processInfo.environment["CV_FORM_KEEP"] == nil { WebHost.shared.close(tab) }
        }
    } catch {
        print("FORM-CHECK FAIL \(error.localizedDescription)")
        return 1
    }
    print(allOK ? "FORM-CHECK OK" : "FORM-CHECK FAIL")
    return allOK ? 0 : 1
}

/// `--form-check live <网址> [岗位 id]`：在真实网申页上跑一轮，用这份数据目录里**你的**个人资料。
/// 开页之后等人在窗口里登录、点到要填的那张表上（同一个站、不是登录页、8 秒没再跳），读得出表就开始；
/// 「投递简历」这类按钮由人点 —— 很多站要先选岗位才给表。每一步当场打出来。
/// 填完不退出：窗口留着给人核对、自己提交，⌘Q 退出。登录这一步只能人来
@MainActor
private func runFormLive(_ model: AppModel, url: String, jobHint: String?) async -> Int32 {
    func say(_ s: String) { print(s); fflush(stdout) }
    // 只打站和路径：登录回调的地址里带着一次性的授权码
    func brief(_ u: String) -> String { URL(string: u).map { "\($0.host ?? "")\($0.path)" } ?? u }
    guard let first = WebHost.shared.userOpen(url, newTab: true) else { say("FORM-LIVE 网址不对：\(url)"); return 2 }
    let site = URL(string: url)?.host ?? ""
    say("已在内置浏览器打开 \(brief(url))。需要登录就在窗口里登录，再点到要填的表上")
    let wait = Double(ProcessInfo.processInfo.environment["CV_FORM_WAIT"] ?? "") ?? 900
    let deadline = Date().addingTimeInterval(wait)
    var seen = "", since = Date(), lastErr = ""
    var run: FormAgentView?
    while Date() < deadline, run == nil {
        try? await Task.sleep(nanoseconds: 2_000_000_000)
        let tab = WebHost.shared.currentId ?? first
        // 直接问网页视图：标签条上的地址要等一次导航结束才同步，脚本跳转（登录页）时会停在旧地址上
        let now = WebHost.shared.current?.url?.absoluteString ?? WebHost.shared.tabs.first { $0.id == tab }?.url ?? ""
        if now != seen { seen = now; since = Date(); lastErr = ""; say("  当前页：\(brief(now))"); continue }
        guard let u = URL(string: now), u.host == site, !u.path.lowercased().contains("login"),
              Date().timeIntervalSince(since) >= 8 else { continue }
        // 读表这一步不许无限等：sidecar 那边要等页面脚本回话，页面正在跳走时可能永远等不到
        final class Box { var view: FormAgentView?; var error: String?; var done = false }
        let box = Box()
        let started = Date()
        Task { @MainActor in
            do { box.view = try await model.client.formAgentStart(FormAgentStartArg0(tabId: tab, jobHint: jobHint)) }
            catch { box.error = error.localizedDescription }
            box.done = true
        }
        while !box.done, Date().timeIntervalSince(started) < 60 { try? await Task.sleep(nanoseconds: 300_000_000) }
        if let v = box.view { run = v; break }
        let m = box.error ?? "读表 60 秒没有回应"
        if m != lastErr { lastErr = m; say("  还不能开始（\(String(format: "%.1f", Date().timeIntervalSince(started))) 秒）：\(m)") }
        since = Date()
    }
    guard var v = run else { say("FORM-LIVE 等了 \(Int(wait)) 秒没等到表单"); return 1 }
    model.formAgent = v
    say("开始填写：\(v.title) \(brief(v.url))")
    var printed = 0
    while !v.done {
        do { v = try await model.client.formAgentStep(v.runId) } catch {
            say("FORM-LIVE 出错：\(error.localizedDescription)")
            if let s = try? await model.client.formAgentStop(v.runId) { v = s }
            break
        }
        model.formAgent = v
        for s in v.steps.dropFirst(printed) {
            say("  第 \(Int(s.n)) 步\(s.thought.isEmpty ? "" : "「\(s.thought)」")")
            for l in s.lines { say("    \(l.ok ? "✓" : "✗") \(l.text)") }
        }
        printed = v.steps.count
    }
    say("停下：\(v.message ?? "")（\(v.stop?.rawValue ?? "")）· \(Int(v.step)) 步")
    say("已填写 \(v.filled.count) 项" + (v.uploaded.map { " · 已上传 \($0)" } ?? ""))
    for f in v.filled { say("    ✓ \(f.field)：\(f.value)\(f.decision ? "（按预设，请核对）" : "")") }
    if !v.left.isEmpty { say("留给你：" + v.left.map { "\($0.field)（\($0.why)）" }.joined(separator: "、")) }
    if !v.failed.isEmpty { say("未能填写：" + v.failed.map { "\($0.field)（\($0.why)）" }.joined(separator: "、")) }
    if !v.requiredEmpty.isEmpty { say("必填项未填：" + v.requiredEmpty.joined(separator: "、")) }
    if let shot = ProcessInfo.processInfo.environment["CV_FORM_SHOT"],
       let win = NSApp.windows.first(where: { $0.isVisible && $0.contentView != nil }) {
        say("截图：\(await shootBrowser(win, to: shot) ?? "没拍到")")
    }
    say("FORM-LIVE DONE 窗口留着：请在页面上核对后自行保存或提交，⌘Q 退出")
    return -1
}

/// `--form-check auto [review|direct]`：拿这份数据目录的待投队列真跑一轮自动投递（和「投递进度」里的「自动投递」同一条路）。
/// 要登录时停下、每 10 秒看一次你登录好了没有；每个岗位的状态变化、填表每一步当场打出来。
/// 跑完不退出：窗口留给你审核、自己决定提交不提交，⌘Q 退出
@MainActor
private func runAutoApplyLive(_ model: AppModel, mode: AutoApplyStartArg0_mode) async -> Int32 {
    func say(_ s: String) { print(s); fflush(stdout) }
    var v: AutoApplyView
    do { v = try await model.client.autoApplyStart(AutoApplyStartArg0(mode: mode)) } catch {
        say("AUTO-APPLY 开不了：\(error.localizedDescription)"); return 1
    }
    model.autoApply = v
    say("自动投递（\(mode == .direct ? "直接提交" : "审核后提交")）：\(v.items.map { "\($0.company) · \($0.title)" }.joined(separator: "、"))")
    var seen: [String: String] = [:]
    var printedSteps: [String: Int] = [:]
    var lastMsg = ""
    let deadline = Date().addingTimeInterval(Double(ProcessInfo.processInfo.environment["CV_FORM_WAIT"] ?? "") ?? 1800)
    func report() {
        for it in v.items {
            let key = "\(it.status.rawValue)|\(it.why ?? "")"
            if seen[it.jobId] != key { seen[it.jobId] = key; say("  [\(it.status.rawValue)] \(it.company) · \(it.title)\(it.why.map { "：\($0)" } ?? "")") }
            if let f = it.form {
                for s in f.steps.dropFirst(printedSteps[it.jobId] ?? 0) {
                    say("      第 \(Int(s.n)) 步\(s.thought.isEmpty ? "" : "「\(s.thought)」")")
                    for l in s.lines { say("        \(l.ok ? "✓" : "✗") \(l.text)") }
                }
                printedSteps[it.jobId] = f.steps.count
            }
            if !it.consented.isEmpty, seen[it.jobId + "#c"] == nil { seen[it.jobId + "#c"] = "1"; say("      已代为勾选：\(it.consented.joined(separator: "；"))") }
        }
    }
    while Date() < deadline {
        report()
        if v.done {
            if v.stop == .login || v.stop == .risk {
                if let m = v.message, m != lastMsg { lastMsg = m; say("  停下：\(m)") }
                try? await Task.sleep(nanoseconds: 10_000_000_000)
                if let r = try? await model.client.autoApplyResume(v.runId) { v = r; model.autoApply = r }
                continue
            }
            break
        }
        do { v = try await model.client.autoApplyStep(v.runId) } catch { say("AUTO-APPLY 出错：\(error.localizedDescription)"); break }
        model.autoApply = v
    }
    report()
    // 排查用：每个还开着的申请页存一份结构（标签 / class / 短文本，不带填进去的值），在这份数据目录的 out/ 里
    for it in v.items {
        if let tab = it.tabId, let o = try? await model.client.webOutline(tab) { say("  结构：\(it.company) → \(o.path)（\(Int(o.lines)) 行）") }
    }
    say("AUTO-APPLY DONE \(v.message ?? "")。窗口留着：待审核的在右边「自动投递」里点「提交」，或在页面上自己处理；⌘Q 退出")
    return -1
}

private func show(_ v: JSONValue??) -> String {
    guard let v = v ?? nil else { return "（空）" }
    switch v {
    case .string(let s): return s
    case .number(let n): return String(n)
    case .bool(let b): return b ? "true" : "false"
    case .array(let a): return a.map { show(.some($0)) }.joined(separator: " / ")
    case .null: return "（空）"
    default: return "\(v)"
    }
}

// MARK: - 截图用的示例（`--shot … jobs.formagent` / `jobs.formagentrun`）。人名、学校都是编的

extension FormAgentView {
    static func shotSample(running: Bool) -> FormAgentView {
        let f = { (field: String, value: String, decision: Bool) in
            FormAgentFilled(field: field, key: "", item: "", value: value, decision: decision)
        }
        let filled = [
            f("姓名", "林同学", false), f("手机号码", "138 0000 2222", false), f("学校名称", "某某工业大学", false),
            f("学历", "本科", false), f("起止时间", "2022-09", false), f("期望薪资", "面议", true),
            f("每周可实习天数", "5天", true), f("是否服从调剂", "是", true),
        ]
        let step = FormAgentStepView(n: 2, thought: "", lines: [
            FormAgentLine(ok: true, text: "已选择「学校名称」：某某工业大学"),
            FormAgentLine(ok: true, text: "已选择「起止时间」：2022-09"),
            FormAgentLine(ok: false, text: "无法填写「紧急联系人电话」：此项填写的是紧急联系人的信息，不使用你本人的资料"),
            FormAgentLine(ok: true, text: "已点击「+ 添加实习经历」"),
        ])
        return FormAgentView(
            runId: "fa_sample", url: "https://jobs.example-tech.cn/campus/apply", title: "投递申请",
            step: running ? 2 : 3, maxSteps: 24, done: !running, stop: running ? nil : .done,
            message: running ? nil : "已完成", steps: [step], filled: running ? Array(filled.prefix(5)) : filled,
            uploaded: running ? nil : "resume.pdf",
            resume: FormAgentView_resume(label: "后端开发实习生 · 第 2 版", kind: .job),
            left: running ? [] : [FormAgentView_leftItem(field: "内推码", why: "个人资料中没有"),
                                  FormAgentView_leftItem(field: "紧急联系人姓名", why: "填写的是别人")],
            failed: [], requiredEmpty: running ? [] : ["紧急联系人电话"], submitted: false)
    }
}
