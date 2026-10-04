import AppKit
import SwiftUI

// 岗位池的管理（2026-10-04 用户要求「岗位池也要支持管理，可删除，可手动录入，需要一个手动录入的模版」）。
// 规则全在 core：删不掉的是谁、「别再收」记什么（jobs/manage.ts），模板认什么字段（jobs/manual.ts）。
// 这里只画和传话。

extension AppModel {
    /// 录进来当场打了分；返回逐条结果，坏的那条不连累别的
    func addManualJobs(_ jobs: [ManualJob]) async -> ManualAddResult? {
        do {
            let r = try await client.jobsAddManual(jobs)
            try await reload()
            return r
        } catch {
            failure = error.localizedDescription
            return nil
        }
    }

    func parseManualJobs(_ text: String) async -> JobsParseManualResult? {
        do { return try await client.jobsParseManual(text) } catch {
            failure = error.localizedDescription
            return nil
        }
    }

    func manualTemplate() async -> JobsManualTemplateResult? {
        try? await client.jobsManualTemplate()
    }

    func deleteJobs(_ ids: [String], forget: Bool) async -> DeleteJobsResult? {
        do {
            let r = try await client.jobsDelete(ids, forget)
            let gone = Set(r.deleted.map(\.jobId))
            poolChecked.subtract(gone)
            if let d = detail, gone.contains(d.jobId) { detail = nil }
            try await reload()
            return r
        } catch {
            failure = error.localizedDescription
            return nil
        }
    }
}

/// 手动录入岗位。
///
/// 两种填法，同一组字段：表单一次一条；模板是纯文本，在备忘录、聊天记录里攒着的也能整段贴回来，
/// 几条之间一行 `---`，一次录完。只认写明的字段，不从 JD 里猜公司和职位 —— 猜错了身份键就错，
/// 同一个岗位会在池子里出现两次
struct ManualJobSheet: View {
    @ObservedObject var model: AppModel
    @Binding var open: Bool
    /// 录完把它选中，右边直接是它的详情和分数
    @Binding var selected: String?

    enum Mode: Hashable { case form, template }
    @State private var mode: Mode = .form
    @State private var title = ""
    @State private var company = ""
    @State private var city = ""
    @State private var salary = ""
    @State private var url = ""
    @State private var jd = ""
    @State private var hire: ManualJob_hire?
    @State private var text = ""
    @State private var tpl: JobsManualTemplateResult?
    @State private var parsed: JobsParseManualResult?
    @State private var working = false
    @State private var result: ManualAddResult?

    var body: some View {
        VStack(alignment: .leading, spacing: D.group) {
            HStack(alignment: .firstTextBaseline, spacing: D.group) {
                Text("手动录入岗位").font(D.sectionTitle)
                Spacer(minLength: D.inline)
                if result == nil {
                    TextTabs(selection: $mode, options: [(.form, "填表"), (.template, "按模板（可多条）")],
                             font: D.small, selectedFont: .system(size: 12, weight: .medium))
                }
            }
            if let r = result {
                outcome(r)
            } else if mode == .form {
                form
            } else {
                templatePane
            }
        }
        .padding(D.page)
        .frame(width: 620)
        .task {
            tpl = await model.manualTemplate()
            if text.isEmpty { text = tpl?.template ?? "" }
        }
    }

    // MARK: 填表

    private var formProblem: String? {
        if title.trimmingCharacters(in: .whitespaces).isEmpty { return "填职位名称" }
        if company.trimmingCharacters(in: .whitespaces).isEmpty { return "填公司 —— 同一家的同一个职位靠它认重" }
        if jd.filter({ !$0.isWhitespace }).count < 20 { return "JD 至少 20 个字 —— 打分全靠它" }
        let u = url.trimmingCharacters(in: .whitespaces)
        if !u.isEmpty && !(u.hasPrefix("http://") || u.hasPrefix("https://")) { return "链接要以 http:// 或 https:// 开头" }
        return nil
    }

    private var form: some View {
        VStack(alignment: .leading, spacing: D.inline) {
            field("职位名称", $title, "比如：后端开发实习生", required: true)
            field("公司", $company, "比如：某某科技", required: true)
            HStack(spacing: D.group) {
                field("城市", $city, "杭州")
                field("薪资", $salary, "20-30K·14薪 / 200元/天", labelWidth: 36)
            }
            HStack(alignment: .firstTextBaseline, spacing: D.inline) {
                label("招聘类型")
                TextTabs(selection: $hire, options: [(nil, "不写"), (.实习, "实习"), (.校招, "校招"), (.社招, "社招")],
                         font: D.small, selectedFont: .system(size: 12, weight: .medium))
                Spacer()
            }
            field("链接", $url, "岗位页的网址（可不填；BOSS 的链接会进 BOSS 那一栏）")
            HStack(alignment: .top, spacing: D.inline) {
                label("JD", required: true).padding(.top, 4)
                TextEditor(text: $jd)
                    .font(.callout).frame(minHeight: 220)
                    .scrollContentBackground(.hidden).background(D.paper)
                    .overlay(RoundedRectangle(cornerRadius: 4).stroke(D.rule))
                    // TextEditor 没有占位字：空着的时候自己摆一行，点进去就被字盖住
                    .overlay(alignment: .topLeading) {
                        if jd.isEmpty {
                            Text("在招聘网站上复制整段职位描述贴进来（岗位职责、任职要求……）")
                                .font(.callout).foregroundStyle(D.faint)
                                .padding(.horizontal, 5).padding(.vertical, 1)
                                .allowsHitTesting(false)
                        }
                    }
            }
            HStack(spacing: D.inline) {
                Text(formProblem ?? "录进来当场打分").font(D.small).foregroundStyle(D.faint)
                Spacer()
                Button("取消") { open = false }
                Button(working ? "入库中…" : "入库") { Task { await submit([formJob]) } }
                    .buttonStyle(.ink)
                    .disabled(formProblem != nil || working)
            }
            .padding(.top, D.inline)
        }
    }

    private var formJob: ManualJob {
        let t = { (s: String) -> String? in
            let v = s.trimmingCharacters(in: .whitespacesAndNewlines)
            return v.isEmpty ? nil : v
        }
        return ManualJob(title: title.trimmingCharacters(in: .whitespaces), company: company.trimmingCharacters(in: .whitespaces),
                         city: t(city), salary: t(salary), hire: hire, url: t(url), jd: jd)
    }

    private func label(_ s: String, required: Bool = false, width: CGFloat = 64) -> some View {
        HStack(spacing: 1) {
            Text(s).font(D.small).foregroundStyle(D.quiet)
            if required { Text("*").font(D.small).foregroundStyle(D.faint) }
        }
        .frame(width: width, alignment: .trailing)
    }

    private func field(_ name: String, _ text: Binding<String>, _ prompt: String, required: Bool = false, labelWidth: CGFloat = 64) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: D.inline) {
            label(name, required: required, width: labelWidth)
            TextField(prompt, text: text).textFieldStyle(.paper)
        }
    }

    // MARK: 按模板

    private var templatePane: some View {
        VStack(alignment: .leading, spacing: D.inline) {
            Prose(text: "照这个样子写，几条之间用一行 --- 隔开，JD 放在最后。在别处攒好的直接整段贴进来；没填的那几行留着就行。",
                  font: D.small).foregroundStyle(D.quiet)
            HStack(spacing: D.group) {
                Button("复制空模板") {
                    NSPasteboard.general.clearContents()
                    NSPasteboard.general.setString(tpl?.template ?? "", forType: .string)
                    model.toast = "空模板已复制"
                }
                Button("填好的样子") { text = tpl?.example ?? "" }
                Button("清空重来") { text = tpl?.template ?? "" }
                Spacer()
            }
            .buttonStyle(.note)
            TextEditor(text: $text)
                .font(.system(.callout, design: .monospaced)).frame(minHeight: 260)
                .scrollContentBackground(.hidden).background(D.paper)
                .overlay(RoundedRectangle(cornerRadius: 4).stroke(D.rule))
                .onChange(of: text) { _ in parsed = nil }
            if let p = parsed { parsedList(p) }
            HStack(spacing: D.inline) {
                Spacer()
                Button("取消") { open = false }
                Button("认一下") { Task { parsed = await model.parseManualJobs(text) } }
                Button(working ? "入库中…" : "入库 \(parsed?.jobs.count ?? 0) 条") {
                    if let jobs = parsed?.jobs { Task { await submit(jobs) } }
                }
                .buttonStyle(.ink)
                .disabled((parsed?.jobs.isEmpty ?? true) || working)
            }
        }
    }

    @ViewBuilder private func parsedList(_ p: JobsParseManualResult) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text("认出 \(p.jobs.count) 条" + (p.problems.isEmpty ? "" : "，\(p.problems.count) 条有毛病没认"))
                .font(D.small).foregroundStyle(D.quiet)
            ForEach(Array(p.jobs.enumerated()), id: \.offset) { _, j in
                Text("· \(j.company)　\(j.title)" + [j.city, j.salary, j.hire?.rawValue].compactMap { $0 }.map { "　\($0)" }.joined())
                    .font(D.small).lineLimit(1)
            }
            // 有毛病的要你改：朱只出现在「你还欠一个判断」的地方
            ForEach(p.problems, id: \.self) { s in
                Text("· \(s)").font(D.small).foregroundStyle(D.vermilion).lineLimit(2)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    // MARK: 结果

    private func submit(_ jobs: [ManualJob]) async {
        working = true
        defer { working = false }
        guard let r = await model.addManualJobs(jobs) else { return }
        if let first = r.added.first {
            // 带 BOSS 链接的进 BOSS 那一栏：换过去再选中，不然选中的是一条这一栏里看不见的
            let toBoss = jobs.first(where: { $0.title == first.title })?.url?.contains("zhipin.com") == true
            model.poolSource = toBoss ? .boss : .portal
            selected = first.jobId
        }
        if r.failed.isEmpty && r.added.count == 1 {
            let s = r.added[0].finalScore.map { " · \(Int($0)) 分" } ?? ""
            model.toast = "已录入「\(r.added[0].title)」\(s)"
            open = false
        } else {
            result = r
        }
    }

    @ViewBuilder private func outcome(_ r: ManualAddResult) -> some View {
        VStack(alignment: .leading, spacing: D.inline) {
            SectionHead(text: "录进去的", count: r.added.count)
            if r.added.isEmpty { Empty(text: "一条都没进去。") }
            ForEach(r.added, id: \.jobId) { a in
                LedgerRow(dense: true, leadWidth: 40) {
                    Text(a.finalScore.map { String(Int($0)) } ?? "—").font(D.bodyEmph).monospacedDigit()
                } content: {
                    Text("\(a.company)　\(a.title)").font(D.small)
                }
            }
            if !r.failed.isEmpty {
                SectionHead(text: "没进去的", count: r.failed.count).padding(.top, D.inline)
                ForEach(Array(r.failed.enumerated()), id: \.offset) { _, f in
                    Text("· \(f.title)：\(f.why)").font(D.small).foregroundStyle(D.vermilion)
                }
            }
            HStack {
                Spacer()
                Button("再录几条") { result = nil; parsed = nil }
                Button("好") { open = false }.buttonStyle(.ink)
            }
            .padding(.top, D.inline)
        }
    }
}

/// 删岗位的确认。删不掉的（投过、批准过、生成过简历、挂着面试、忽略过）core 会说为什么，这里照实摆出来
struct DeleteJobsSheet: View {
    @ObservedObject var model: AppModel
    let jobs: [(id: String, title: String, company: String)]
    @Binding var open: Bool
    /// 默认勾上：删一个采集来的岗位，多半是「不想再看见它」，而不勾的话下一轮自动采集就把它收回来了
    @State private var forget = true
    @State private var working = false
    @State private var result: DeleteJobsResult?

    var body: some View {
        VStack(alignment: .leading, spacing: D.group) {
            Text(jobs.count == 1 ? "删掉这个岗位" : "删掉 \(jobs.count) 个岗位").font(D.sectionTitle)
            if let r = result { outcome(r) } else { confirm }
        }
        .padding(D.page)
        .frame(width: 460)
    }

    private var confirm: some View {
        VStack(alignment: .leading, spacing: D.group) {
            VStack(alignment: .leading, spacing: 2) {
                ForEach(jobs.prefix(8), id: \.id) { j in
                    Text("· \(j.company)　\(j.title)").font(D.small).lineLimit(1)
                }
                if jobs.count > 8 {
                    Text("……还有 \(jobs.count - 8) 个").font(D.small).foregroundStyle(D.faint)
                }
            }
            Toggle(isOn: $forget) {
                Text("以后采到同一条，不再收进来").font(D.small)
            }
            .toggleStyle(.paper)
            Prose(text: forget
                  ? "自动采集和采集助手都会跳过它。你在浏览器里亲手点「收进岗位池」就又算数了。手动录入的不受影响。"
                  : "只删掉现在这一份。下一轮采集碰到同一条，它会回来。",
                  font: D.tiny).foregroundStyle(D.faint)
            Prose(text: "投过的、批准过投递的、生成过定制简历的、挂着面试的删不掉 —— 那些记录要留着。不想投又想留个原因，用「不投这个」。",
                  font: D.tiny).foregroundStyle(D.faint)
            HStack {
                Spacer()
                Button("取消") { open = false }
                Button(working ? "删除中…" : "删除", role: .destructive) {
                    Task {
                        working = true
                        let r = await model.deleteJobs(jobs.map(\.id), forget: forget)
                        working = false
                        guard let r else { return }
                        if r.kept.isEmpty {
                            model.toast = "删了 \(r.deleted.count) 个" + (r.forgotten > 0 ? "，以后不再收" : "")
                            open = false
                        } else {
                            result = r
                        }
                    }
                }
                .buttonStyle(.ink)
                .disabled(working || jobs.isEmpty)
            }
        }
    }

    @ViewBuilder private func outcome(_ r: DeleteJobsResult) -> some View {
        VStack(alignment: .leading, spacing: D.inline) {
            Text("删了 \(r.deleted.count) 个，\(r.kept.count) 个没删：").font(D.small).foregroundStyle(D.quiet)
            ForEach(r.kept, id: \.jobId) { k in
                Text("· \(k.company)　\(k.title) —— \(k.why)").font(D.small).lineLimit(2)
            }
            HStack {
                Spacer()
                Button("好") { open = false }.buttonStyle(.ink)
            }
            .padding(.top, D.inline)
        }
    }
}

/// 管理模式底下那一条：选了几个、全选、删
struct PoolManageBar: View {
    @ObservedObject var model: AppModel
    let onDelete: () -> Void

    var body: some View {
        let all = model.jobGroups.flatMap { $0.jobs.map(\.jobId) }
        VStack(spacing: 0) {
            Divider().overlay(D.rule)
            HStack(spacing: D.group) {
                Text("已选 \(model.poolChecked.count)").font(D.small).monospacedDigit().foregroundStyle(D.quiet)
                Button(model.poolChecked.count == all.count && !all.isEmpty ? "全不选" : "全选这一栏") {
                    if model.poolChecked.count == all.count { model.poolChecked = [] } else { model.poolChecked = Set(all) }
                }
                .buttonStyle(.note)
                Spacer(minLength: D.inline)
                Button("删除…", role: .destructive, action: onDelete).disabled(model.poolChecked.isEmpty)
                Button("完成") { model.poolManaging = false }
            }
            .controlSize(.small)
            .padding(.horizontal, D.group).padding(.vertical, D.inline)
        }
        .background(D.paper)
    }
}
