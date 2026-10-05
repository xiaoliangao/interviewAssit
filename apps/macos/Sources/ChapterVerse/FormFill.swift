import SwiftUI

extension FormReview: Identifiable { public var id: String { planId } }

/// 网申填表（plan S4.5）：读当前页上的表单 → 在这里逐项看、逐项勾 → 只填勾了的。
///
/// 规矩都在 core（`usecases/form.ts`），这一屏只负责把计划摆出来、把你勾了什么交回去：
/// - 照个人资料填的默认勾上（页面上已经有值的不勾）；文字一律不勾，要你看过、勾上才填
/// - 留给你的（期望薪资、到岗时间、单选、勾选「我已阅读并同意」）只列出来，没有勾选框 —— 这一屏碰不到它们
/// - 没有提交：填完停在这里，提交在页面上由你点
///
/// 填写那一下字就交给了网站（网申页会自动保存），所以提醒放在填写按钮旁边，不放在填完之后
struct FormFillSheet: View {
    @ObservedObject var model: AppModel
    let tabId: String
    /// 左边选中的岗位：申请表那一页认不出是哪个岗位时，这张表算在它上面
    let jobHint: String?
    @Binding var open: Bool
    @State var review: FormReview
    /// 截图用：直接摆成填完的样子
    var shotOutcome: FormFillOutcome? = nil

    @State private var checked: Set<String> = []
    @State private var texts: [String: String] = [:]
    @State private var outcome: FormFillOutcome?
    @State private var problem: String?
    /// 表变了、页面换了、读取过期：只能重读
    @State private var stale = false
    @State private var working = false

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            header
                .padding(.horizontal, D.page).padding(.top, D.page).padding(.bottom, D.group)
            Divider().overlay(D.rule)
            ScrollView {
                VStack(alignment: .leading, spacing: D.between - D.inline) {
                    if let o = outcome { result(o) } else { plan }
                }
                .padding(.horizontal, D.page).padding(.vertical, D.group + 4)
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            Divider().overlay(D.rule)
            footer
                .padding(.horizontal, D.page).padding(.vertical, D.group + 2)
        }
        .frame(width: 640, height: 660)
        .onAppear {
            reset()
            if let o = shotOutcome { outcome = o }
        }
    }

    private func reset() {
        checked = Set(review.fields.filter(\.checked).map(\.ref))
        texts = Dictionary(uniqueKeysWithValues: review.fields.compactMap { f in
            f.suggestion.map { (f.ref, $0.text) }
        })
    }

    // MARK: 抬头

    private var header: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .firstTextBaseline, spacing: D.group) {
                Text("填写网申表").font(D.sectionTitle)
                Spacer(minLength: D.inline)
                Text(review.domain).font(D.verbatimSmall).foregroundStyle(D.faint).lineLimit(1)
            }
            if let j = review.job {
                Text("\(j.company) · \(j.title)" + (j.from == .selected ? "（岗位池中选中的岗位）" : ""))
                    .font(D.small).foregroundStyle(D.quiet).lineLimit(2)
            } else {
                Text("未对应到岗位池中的岗位。填写内容会存档，但不会并入投递记录。")
                    .font(D.small).foregroundStyle(D.quiet)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    // MARK: 计划

    private func of(_ k: FormReviewField_kind) -> [FormReviewField] { review.fields.filter { $0.kind == k } }

    @ViewBuilder private var plan: some View {
        let copy = of(.copy), upload = of(.upload), write = of(.write), yours = of(.yours), unknown = of(.unknown)
        if !copy.isEmpty {
            section("个人资料", copy.count) {
                ForEach(copy, id: \.ref) { f in copyRow(f) }
            }
        }
        if !upload.isEmpty {
            section("简历", nil) {
                ForEach(upload, id: \.ref) { f in uploadRow(f) }
            }
        }
        if !write.isEmpty {
            section("需要确认的文字", write.count) {
                ForEach(write, id: \.ref) { f in writeRow(f) }
            }
        }
        if !yours.isEmpty {
            section("请在页面上填写", yours.count) {
                ForEach(yours, id: \.ref) { f in noteRow(f) }
            }
        }
        if !unknown.isEmpty {
            section("无法识别", unknown.count) {
                ForEach(unknown, id: \.ref) { f in noteRow(f) }
            }
        }
    }

    private func section<C: View>(_ title: String, _ count: Int?, @ViewBuilder _ rows: () -> C) -> some View {
        VStack(alignment: .leading, spacing: D.inline) {
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                Text(title).font(D.bodyEmph)
                if let count { Text("\(count)").font(D.small).monospacedDigit().foregroundStyle(D.faint) }
            }
            VStack(alignment: .leading, spacing: 0) {
                Divider().overlay(D.rule)
                rows()
            }
        }
    }

    private func check(_ ref: String) -> Binding<Bool> {
        Binding(get: { checked.contains(ref) }, set: { on in
            if on { checked.insert(ref) } else { checked.remove(ref) }
        })
    }

    /// 必填的星号接在字后面、同一段字里：分成两个 Text 的话，字一折行星号就掉到右下角
    private func label(_ f: FormReviewField) -> some View {
        (Text(f.label) + (f.required ? Text(" *").foregroundColor(D.faint) : Text("")))
            .font(D.small).lineLimit(2)
            .frame(width: 140, alignment: .leading)
    }

    private func rowFrame<C: View>(@ViewBuilder _ content: () -> C) -> some View {
        VStack(spacing: 0) {
            content().padding(.vertical, 7).frame(maxWidth: .infinity, alignment: .leading)
            Divider().overlay(D.rule)
        }
    }

    private func copyRow(_ f: FormReviewField) -> some View {
        rowFrame {
            HStack(alignment: .firstTextBaseline, spacing: D.inline) {
                Toggle(isOn: check(f.ref)) { label(f) }.toggleStyle(.paper)
                VStack(alignment: .leading, spacing: 2) {
                    Text(f.value ?? "").font(D.small).textSelection(.enabled)
                    if let c = f.current, c != f.value {
                        Text("页面上已有：\(c)").font(D.tiny).foregroundStyle(D.faint).lineLimit(1)
                    }
                }
            }
        }
    }

    private func uploadRow(_ f: FormReviewField) -> some View {
        rowFrame {
            HStack(alignment: .firstTextBaseline, spacing: D.inline) {
                Toggle(isOn: check(f.ref)) { label(f) }.toggleStyle(.paper)
                VStack(alignment: .leading, spacing: 2) {
                    if let r = review.resume {
                        Text(r.label).font(D.small)
                        Text("\(r.fileName) · \(Self.size(r.bytes))").font(D.tiny).foregroundStyle(D.faint)
                    }
                    if let c = f.current {
                        Text("页面上已有：\(c)").font(D.tiny).foregroundStyle(D.faint).lineLimit(1)
                    }
                }
            }
        }
    }

    private func writeRow(_ f: FormReviewField) -> some View {
        let text = Binding(get: { texts[f.ref] ?? "" }, set: { v in
            texts[f.ref] = v
            // 动手改了就是要用它：替你勾上，免得改完忘了勾、什么都没填进去
            if !v.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { checked.insert(f.ref) }
        })
        let n = (texts[f.ref] ?? "").count
        let over = f.maxLength.map { n > Int($0) } ?? false
        return rowFrame {
            VStack(alignment: .leading, spacing: 6) {
                HStack(alignment: .firstTextBaseline, spacing: D.inline) {
                    Toggle(isOn: check(f.ref)) { label(f) }.toggleStyle(.paper)
                    Text(f.suggestion.map { "依据 \($0.claimIds.count) 条经历要点" } ?? (f.note ?? ""))
                        .font(D.tiny).foregroundStyle(D.faint)
                    Spacer(minLength: D.inline)
                    Text(f.maxLength.map { "\(n) / \(Int($0))" } ?? "\(n) 字")
                        .font(D.tiny).monospacedDigit()
                        .foregroundStyle(over ? D.vermilion : D.faint)
                }
                FieldEditor(text: text, height: f.suggestion == nil ? 64 : 96)
                if over {
                    Text("超出页面字数限制").font(D.tiny).foregroundStyle(D.vermilion)
                }
            }
        }
    }

    private func noteRow(_ f: FormReviewField) -> some View {
        rowFrame {
            HStack(alignment: .firstTextBaseline, spacing: D.inline) {
                label(f).padding(.leading, 20)
                Text(f.note ?? "").font(D.small).foregroundStyle(D.quiet)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    static func size(_ bytes: Double) -> String {
        bytes >= 1_048_576 ? String(format: "%.1f MB", bytes / 1_048_576) : "\(max(1, Int((bytes / 1024).rounded()))) KB"
    }

    // MARK: 结果

    @ViewBuilder private func result(_ o: FormFillOutcome) -> some View {
        VStack(alignment: .leading, spacing: D.group) {
            HStack(spacing: 5) {
                Image(systemName: "checkmark").font(.system(size: 11, weight: .semibold))
                Text("已填写 \(o.filled.count) 项" + (o.uploaded.isEmpty ? "" : " · 已上传简历"))
                    .font(.system(size: 13, weight: .medium))
            }
            if o.fillId != nil {
                Text(o.job != nil ? "已存档，记录投递时一并保存。" : "已存档。")
                    .font(D.small).foregroundStyle(D.quiet)
            }
        }
        if !o.failed.isEmpty {
            section("未能填写", o.failed.count) {
                ForEach(o.failed, id: \.ref) { x in
                    rowFrame {
                        HStack(alignment: .firstTextBaseline, spacing: D.inline) {
                            Text(x.label).font(D.small).frame(width: 140, alignment: .leading)
                            Text(x.error).font(D.small).foregroundStyle(D.vermilion)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    }
                }
            }
        }
        if !o.left.isEmpty {
            section("请在页面上填写", o.left.count) {
                ForEach(o.left, id: \.ref) { x in
                    rowFrame {
                        HStack(alignment: .firstTextBaseline, spacing: D.inline) {
                            // 必填又还空着：你欠一个判断
                            Text(x.label + (x.required ? " *" : "")).font(D.small)
                                .foregroundStyle(x.required ? D.vermilion : Color.primary)
                                .frame(width: 140, alignment: .leading)
                            Text(x.why).font(D.small).foregroundStyle(D.quiet)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    }
                }
            }
        }
    }

    // MARK: 底栏

    private var fillable: [FormReviewField] {
        review.fields.filter { checked.contains($0.ref) && [.copy, .upload, .write].contains($0.kind) }
    }

    /// 勾了文字却是空的：填写钮灰着，说哪一格
    private var emptyWrite: FormReviewField? {
        fillable.first { $0.kind == .write && (texts[$0.ref] ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
    }

    private var footer: some View {
        VStack(alignment: .leading, spacing: D.inline) {
            if let p = problem {
                Prose(text: p, font: D.small).foregroundStyle(D.vermilion)
            }
            HStack(alignment: .firstTextBaseline, spacing: D.inline) {
                if outcome != nil {
                    Text("提交请在页面上完成。").font(D.small).foregroundStyle(D.faint)
                    Spacer()
                    Button("完成") { open = false }.buttonStyle(.ink)
                } else if stale {
                    Spacer()
                    Button("取消") { open = false }
                    Button(working ? "正在读取…" : "重新读取") { Task { await reread() } }
                        .buttonStyle(.ink).disabled(working)
                } else {
                    Text(emptyWrite.map { "「\($0.label)」还没有内容" } ?? "网站可能会自动保存填写的内容。不会提交。")
                        .font(D.small).foregroundStyle(D.faint)
                        .fixedSize(horizontal: false, vertical: true)
                    Spacer(minLength: D.inline)
                    Button("取消") { open = false }
                    Button(working ? "正在填写…" : "填写 \(fillable.count) 项") { Task { await fill() } }
                        .buttonStyle(.ink)
                        .disabled(fillable.isEmpty || emptyWrite != nil || working)
                }
            }
        }
    }

    private func fill() async {
        working = true
        defer { working = false }
        problem = nil
        let refs = fillable.map(\.ref)
        let mine = texts.filter { refs.contains($0.key) }
        do {
            outcome = try await model.client.formFill(FormFillArg0(planId: review.planId, checked: refs, texts: mine))
        } catch {
            let msg = BrowserSidebar.say(error)
            problem = msg
            // 表变了、页面换了、读取过期：这份计划用不了了
            if msg.hasSuffix("请重新读取。") { stale = true }
        }
    }

    private func reread() async {
        working = true
        defer { working = false }
        problem = nil
        do {
            review = try await model.client.formPlan(tabId, jobHint)
            stale = false
            reset()
        } catch {
            problem = BrowserSidebar.say(error)
        }
    }
}

// MARK: - 截图用的示例（`--shot … jobs.form` / `jobs.formdone`）。人名、学校都是编的

extension FormReview {
    static var shotSample: FormReview {
        func f(_ ref: String, _ label: String, _ kind: FormReviewField_kind, value: String? = nil, note: String? = nil,
               suggestion: FormReviewField_suggestion? = nil, max: Double? = nil, current: String? = nil,
               required: Bool = false, checked: Bool = false) -> FormReviewField {
            FormReviewField(ref: ref, label: label, kind: kind, value: value, suggestion: suggestion, maxLength: max,
                            note: note, current: current, required: required, checked: checked)
        }
        let intro = "参与搜索服务召回优化，补齐离线评测；负责支付对账模块的设计与实现，对账差错从人工排查改为自动告警。"
        return FormReview(
            planId: "fp_sample", url: "https://jobs.example-tech.cn/campus/position/7300001/apply", domain: "jobs.example-tech.cn",
            title: "投递申请", job: FormReview_job(jobId: "j1", company: "示例科技", title: "后端开发实习生", from: .selected),
            resume: FormReview_resume(label: "后端实习 · 第 2 版", fileName: "resume.pdf", bytes: 88_064),
            fields: [
                f("@e1", "姓名", .copy, value: "林同学", required: true, checked: true),
                f("@e2", "手机号码", .copy, value: "138 0000 2222", required: true, checked: true),
                f("@e3", "邮箱", .copy, value: "lin@example.net", current: "old@example.org"),
                f("@e5", "本科院校", .copy, value: "某某工业大学", checked: true),
                f("@e12", "附件简历", .upload, value: "resume.pdf", checked: true),
                f("@e10", "自我评价", .write, suggestion: FormReviewField_suggestion(text: intro, chars: Double(intro.count), claimIds: ["a", "b"]), max: 200),
                f("@e11", "为什么选择我们", .write, note: "没有可用的建议，请自己填写"),
                f("@e4", "毕业院校", .yours, note: "个人资料里有 2 段教育经历，请在页面上逐段填写"),
                f("@e7", "期望城市", .yours, note: "求职偏好：杭州、上海", required: true),
                f("@e8", "期望薪资", .yours, note: "需要你自己决定"),
                f("@e9", "每周可实习天数", .yours, note: "求职偏好：每周 4 天", required: true),
                f("@e13", "性别", .yours, note: "单选项，请在页面上选择"),
                f("@e14", "我已阅读并同意《隐私政策》", .yours, note: "勾选项，请在页面上确认", required: true),
                f("@e15", "身高", .unknown, note: "无法识别这一项"),
            ],
            excludedClaims: 0)
    }
}

extension FormFillOutcome {
    static var shotSample: FormFillOutcome {
        FormFillOutcome(
            fillId: "ff_sample",
            filled: [("@e1", "姓名", "林同学"), ("@e2", "手机号码", "138 0000 2222"), ("@e5", "本科院校", "某某工业大学"), ("@e10", "自我评价", "…")]
                .map { FormFillOutcome_filledItem(ref: $0.0, label: $0.1, value: $0.2) },
            uploaded: [FormFillOutcome_uploadedItem(ref: "@e12", fileName: "resume.pdf")],
            left: [("@e7", "期望城市", "求职偏好：杭州、上海", true), ("@e8", "期望薪资", "需要你自己决定", false),
                   ("@e9", "每周可实习天数", "求职偏好：每周 4 天", true), ("@e14", "我已阅读并同意《隐私政策》", "勾选项，请在页面上确认", true)]
                .map { FormFillOutcome_leftItem(ref: $0.0, label: $0.1, why: $0.2, required: $0.3) },
            failed: [FormFillOutcome_failedItem(ref: "@e6", label: "出生日期", error: "该项为只读，请在页面上填写")],
            job: FormFillOutcome_job(jobId: "j1", company: "示例科技", title: "后端开发实习生", from: .selected),
            submitted: false)
    }
}
