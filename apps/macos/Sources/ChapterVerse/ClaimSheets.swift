import SwiftUI

/// 参与程度，从低到高。新建、导入、改账本都按这个顺序列
let claimLevels = ["参与", "负责模块", "主导方案或交付", "项目负责人"]

/// 多行输入框。TextEditor 没有占位提示，空着时把例子画在底下
struct ClaimEditor: View {
    @Binding var text: String
    var placeholder = ""
    var minHeight: CGFloat = 56

    var body: some View {
        ZStack(alignment: .topLeading) {
            TextEditor(text: $text)
                .font(D.body)
                .scrollContentBackground(.hidden)
            if text.isEmpty && !placeholder.isEmpty {
                Text(placeholder).font(D.body).foregroundStyle(D.faint)
                    .padding(.leading, 5).padding(.top, 1)
                    .allowsHitTesting(false)
            }
        }
        .frame(maxWidth: D.proseWidth, minHeight: minHeight)
        .padding(4)
        .overlay(RoundedRectangle(cornerRadius: 4).stroke(D.rule))
    }
}

/// 手写一条经历要点。
///
/// 课程项目、比赛、拿不到公司代码的实习，以前在 App 里没地方写。
/// 添加后是「待确认」：亲手写的也走同一道门，确认是另一次动作
struct NewClaimSheet: View {
    @ObservedObject var model: AppModel
    var onClose: () -> Void

    @State private var fact = ""
    @State private var wording = ""
    @State private var boundary = ""
    @State private var level = "参与"
    @State private var section = ""
    @State private var tags = ""
    @State private var visibility = "private"
    @State private var sections: [ClaimSection] = []
    @State private var error: String?
    @State private var saving = false

    private static let vis: [(String, String)] = [("public", "公开"), ("private", "私有"), ("nda", "保密")]

    private var ready: Bool {
        !fact.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            && !boundary.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    var body: some View {
        VStack(alignment: .leading, spacing: D.group) {
            Text("添加经历要点").font(D.sectionTitle)

            ScrollView {
                VStack(alignment: .leading, spacing: D.group) {
                    labeled("经历内容", hint: "照实写做了什么") {
                        ClaimEditor(text: $fact, placeholder: "例：给校园二手平台加了按学校分区的搜索，响应从 2 秒降到 300 毫秒")
                    }
                    labeled("简历措辞", hint: "选填。不填则使用经历内容") {
                        ClaimEditor(text: $wording, minHeight: 44)
                    }
                    labeled("个人贡献", hint: "团队做了什么，你自己做了什么") {
                        ClaimEditor(text: $boundary, placeholder: "例：三人小组；搜索和分区是我做的，前端由队友完成")
                    }
                    labeled("参与程度", hint: "简历措辞不能超过它") {
                        Picker("", selection: $level) {
                            ForEach(claimLevels, id: \.self) { Text($0).tag($0) }
                        }
                        .pickerStyle(.segmented).labelsHidden().frame(maxWidth: 440)
                    }
                    labeled("归属", hint: "挂到哪段经历下面") {
                        VStack(alignment: .leading, spacing: 4) {
                            Picker("", selection: $section) {
                                Text("项目经历").tag("")
                                ForEach(sections, id: \.name) { s in
                                    Text("\(s.name)（\(kindWord(s.kind))）").tag(s.name)
                                }
                            }
                            .labelsHidden().frame(maxWidth: 440)
                            if sections.isEmpty {
                                Text("在「个人资料」中添加工作、实习或项目后可选择。")
                                    .font(D.tiny).foregroundStyle(D.faint)
                            }
                        }
                    }
                    labeled("技术栈", hint: "选填。按岗位挑选要点时会用到") {
                        TextField("例：Go、Redis、Elasticsearch", text: $tags)
                            .textFieldStyle(.paper).frame(maxWidth: 440)
                    }
                    labeled("可见范围", hint: nil) {
                        Picker("", selection: $visibility) {
                            ForEach(Self.vis, id: \.0) { Text($0.1).tag($0.0) }
                        }
                        .pickerStyle(.segmented).labelsHidden().frame(width: 220)
                    }
                }
                .padding(.trailing, 8)
            }

            if let error {
                Prose(text: error, font: D.small).foregroundStyle(D.vermilion)
            }
            HStack(alignment: .firstTextBaseline, spacing: D.inline) {
                Text("添加后为「待确认」，确认后才会用于正式版简历。")
                    .font(D.tiny).foregroundStyle(D.faint)
                Spacer()
                Button("取消") { onClose() }
                Button(saving ? "正在添加…" : "添加") { Task { await save() } }
                    .buttonStyle(.ink).disabled(!ready || saving)
            }
        }
        .padding(16)
        .frame(width: 640, height: 680)
        .task { sections = await model.claimSections() }
    }

    private func save() async {
        saving = true
        defer { saving = false }
        let words = tags.split(whereSeparator: { ",，、; ；".contains($0) })
            .map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
        let w = wording.trimmingCharacters(in: .whitespacesAndNewlines)
        let d = ClaimDraftInput(
            sourceFact: fact, wording: w.isEmpty ? nil : w, boundary: boundary,
            level: ClaimDraftInput_level(rawValue: level) ?? .参与,
            section: section.isEmpty ? nil : section, tags: words,
            visibility: ClaimDraftInput_visibility(rawValue: visibility))
        error = await model.createClaim(d)
        if error == nil { onClose() }
    }

    private func kindWord(_ k: ClaimSection_kind) -> String {
        switch k {
        case .work: return "工作"
        case .intern: return "实习"
        case .project: return "项目"
        }
    }

    @ViewBuilder private func labeled<C: View>(
        _ label: String, hint: String?, @ViewBuilder _ content: () -> C
    ) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                Text(label).font(D.small).foregroundStyle(D.ink)
                if let hint { Text(hint).font(D.tiny).foregroundStyle(D.faint) }
            }
            content()
        }
    }
}

/// 从旧简历导入。
///
/// 模型在这里只切分、不改写：每条都是原文，对不上的丢掉并说丢了几条。
/// 参与程度由原文用词推出来，只能沿用或调低；个人贡献留待填写，补上之前进不了正式版
struct ImportResumeSheet: View {
    @ObservedObject var model: AppModel
    var onClose: () -> Void

    @State private var text: String
    @State private var result: ResumeExtract?
    @State private var picked: Set<String> = []
    @State private var levels: [String: String] = [:]
    @State private var error: String?
    @State private var done: ResumeImportResult?

    /// `sample` 只给截图用：sheet 离屏拍不到，`--shot <图> claims.import` 把识别结果直接摆出来
    init(model: AppModel, sample: ResumeExtract? = nil, onClose: @escaping () -> Void) {
        self.model = model
        self.onClose = onClose
        _text = State(initialValue: sample == nil ? "" : "（示例）")
        _result = State(initialValue: sample)
        _picked = State(initialValue: Set((sample?.items ?? []).filter { !$0.duplicate }.map(\.id)))
        // 截图里摆一条调低过的，好看见那句提示
        _levels = State(initialValue: sample == nil ? [:] : ["3": "负责模块"])
    }

    var body: some View {
        VStack(alignment: .leading, spacing: D.group) {
            HStack {
                Text("从旧简历导入").font(D.sectionTitle)
                Spacer()
                Button("关闭") { onClose() }
            }
            if let d = done {
                finished(d)
            } else if let r = result {
                review(r)
            } else {
                paste
            }
            Spacer(minLength: 0)
        }
        .padding(16)
        .frame(width: 720, height: 680)
        .task { await model.loadClaimGate() }
    }

    // MARK: 粘贴

    @ViewBuilder private var paste: some View {
        let g = model.gate(.claim_extract)
        VStack(alignment: .leading, spacing: D.inline) {
            Prose(text: "粘贴简历全文。每条经历按原文导入，不会改写。", font: D.small)
                .foregroundStyle(D.quiet)
            ClaimEditor(text: $text, placeholder: "从 PDF 或 Word 中复制全部文字，粘贴到这里", minHeight: 360)
                .frame(maxWidth: .infinity)
            Text("姓名、手机、邮箱在发送给模型前删除。")
                .font(D.tiny).foregroundStyle(D.faint)
            if let g, !g.ok {
                Prose(text: g.message ?? "尚未配置模型服务。", font: D.small).foregroundStyle(D.quiet)
            }
            if let error {
                Prose(text: error, font: D.small).foregroundStyle(D.vermilion)
            }
            Button(model.busy ? "正在识别…" : "识别") {
                Task {
                    error = nil
                    let (r, e) = await model.extractResume(text)
                    error = e
                    if let r {
                        result = r
                        // 原文是你自己的字，进来的又都是待确认 —— 默认全勾，已有的除外
                        picked = Set(r.items.filter { !$0.duplicate }.map(\.id))
                        levels = [:]
                    }
                }
            }
            .buttonStyle(.ink)
            .disabled(model.busy || text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                      || (g.map { !$0.ok } ?? false))
        }
    }

    // MARK: 勾选

    @ViewBuilder private func review(_ r: ResumeExtract) -> some View {
        let fresh = r.items.filter { !$0.duplicate }
        VStack(alignment: .leading, spacing: D.inline) {
            HStack(alignment: .firstTextBaseline) {
                Text("识别出 \(r.items.count) 条，其中新的 \(fresh.count) 条").font(D.bodyEmph)
                Spacer()
                Text("使用 \(r.provider)").font(D.small).foregroundStyle(D.quiet)
            }
            if !r.removed.isEmpty {
                Text("发送前已删除：\(r.removed.joined(separator: "、"))。")
                    .font(D.tiny).foregroundStyle(D.faint)
            }
            if !r.dropped.isEmpty {
                // 丢了多少要说出来，别让人以为模型只认出这么几条
                Text("与原文不符或不像一条经历，已舍弃 \(r.dropped.count) 条。")
                    .font(D.tiny).foregroundStyle(D.faint)
            }
            if r.items.isEmpty {
                Empty(text: "未识别出经历。可重试，或逐条添加。")
                Button("重新粘贴") { result = nil }
            } else {
                HStack(spacing: D.inline) {
                    Button("全选") { picked = Set(fresh.map(\.id)) }.controlSize(.small)
                    Button("取消全选") { picked = [] }.controlSize(.small)
                    Spacer()
                    Text("已选 \(picked.count) 条").font(D.small).foregroundStyle(D.quiet)
                }
                ScrollView {
                    VStack(alignment: .leading, spacing: 0) {
                        ForEach(r.items, id: \.id) { it in
                            item(it)
                            Divider().overlay(D.rule)
                        }
                    }
                    .padding(.trailing, 8)
                }
                HStack(alignment: .firstTextBaseline, spacing: D.inline) {
                    Button("添加 \(picked.count) 条") {
                        let picks = r.items.filter { picked.contains($0.id) }.map { it in
                            ResumeImportPick(
                                quote: it.quote, section: it.section, tags: it.tags,
                                level: ResumeImportPick_level(rawValue: levels[it.id] ?? it.level.rawValue) ?? .参与)
                        }
                        Task { done = await model.importResume(text, picks) }
                    }
                    .buttonStyle(.ink).disabled(picked.isEmpty)
                    Text("添加后为「待确认」，个人贡献待填写。")
                        .font(D.tiny).foregroundStyle(D.faint)
                    Spacer()
                    Button("重新粘贴") { result = nil }.controlSize(.small)
                }
            }
        }
    }

    @ViewBuilder private func item(_ it: ResumeItem) -> some View {
        let allowed = Array(claimLevels.prefix(through: claimLevels.firstIndex(of: it.level.rawValue) ?? 0))
        let lv = levels[it.id] ?? it.level.rawValue
        HStack(alignment: .top, spacing: D.inline) {
            Toggle("", isOn: Binding(
                get: { picked.contains(it.id) },
                set: { on in if on { picked.insert(it.id) } else { picked.remove(it.id) } }))
                .labelsHidden().toggleStyle(.paper).disabled(it.duplicate)
            VStack(alignment: .leading, spacing: 4) {
                Prose(text: it.quote, font: D.small)
                    .foregroundStyle(it.duplicate ? D.faint : D.ink)
                HStack(spacing: D.group) {
                    Text(it.section ?? "项目经历").font(D.tiny)
                        .foregroundStyle(it.sectionInProfile ? D.quiet : D.faint)
                        .help(it.sectionInProfile ? "简历中排在这段工作经历下" : "简历中排在项目经历下")
                    if !it.tags.isEmpty {
                        Text(it.tags.joined(separator: " · ")).font(D.tiny).foregroundStyle(D.faint)
                    }
                    if it.duplicate { StateWord(text: "已有") }
                }
                if !it.duplicate {
                    HStack(spacing: D.inline) {
                        Text("参与程度").font(D.tiny).foregroundStyle(D.quiet)
                        if allowed.count > 1 {
                            Picker("", selection: Binding(
                                get: { lv }, set: { levels[it.id] = $0 })) {
                                ForEach(allowed, id: \.self) { Text($0).tag($0) }
                            }
                            .labelsHidden().frame(width: 150).controlSize(.small)
                        } else {
                            Text(lv).font(D.tiny)
                        }
                    }
                    // 调低了而原文还写着那个词：措辞不改的话，这条连预览版都排不出来
                    if let w = it.levelWord, lv != it.level.rawValue {
                        Prose(text: "原文写的是「\(w)」。调低后请在经历要点中修改简历措辞，否则无法生成简历。",
                              font: D.tiny).foregroundStyle(D.vermilion)
                    }
                }
            }
        }
        .padding(.vertical, 6)
    }

    // MARK: 完成

    @ViewBuilder private func finished(_ d: ResumeImportResult) -> some View {
        VStack(alignment: .leading, spacing: D.inline) {
            SectionHead(text: "导入完成")
            Text("已添加 \(d.created.count) 条经历要点"
                 + (d.skipped > 0 ? "，\(Int(d.skipped)) 条已存在" : "")
                 + (d.rejected > 0 ? "，\(Int(d.rejected)) 条与原文不符" : "") + "。")
                .font(D.body)
            Prose(text: "新添加的均为「待确认」。补上个人贡献并确认后，才会用于正式版简历。",
                  font: D.small).foregroundStyle(D.quiet)
            HStack {
                Button("继续导入") { result = nil; done = nil; picked = []; levels = [:]; text = "" }
                Button("完成") { onClose() }.buttonStyle(.ink)
            }
        }
    }
}

extension ResumeExtract {
    /// `--shot … claims.import` 用的示例。字是写死的，不进库
    static var shotSample: ResumeExtract {
        ResumeExtract(
            items: [
                ResumeItem(id: "1", quote: "负责订单系统的库存扣减模块，使用 Redis 和 MySQL 处理并发超卖",
                           section: "杭州盈通网络科技有限公司", sectionInProfile: true, tags: ["Redis", "MySQL"],
                           level: .负责模块, levelWord: "负责", duplicate: false),
                ResumeItem(id: "2", quote: "参与支付回调链路的重构", section: "杭州盈通网络科技有限公司",
                           sectionInProfile: true, tags: [], level: .参与, levelWord: nil, duplicate: true),
                ResumeItem(id: "3", quote: "主导整体架构设计，基于 Elasticsearch 实现按学校分区的搜索",
                           section: "校园二手交易平台", sectionInProfile: false, tags: ["Elasticsearch"],
                           level: .主导方案或交付, levelWord: "主导整体", duplicate: false),
            ],
            dropped: [ResumeExtract_droppedItem(reason: "与原文不符", text: "负责订单系统库存扣减，QPS 提升 300%")],
            removed: ["姓名", "手机号", "邮箱"],
            provider: "api:示例")
    }
}
