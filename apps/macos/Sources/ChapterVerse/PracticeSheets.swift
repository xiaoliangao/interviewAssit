import SwiftUI

/// 录一道题。
///
/// **来源必填。** 大厂真题和不知哪抄来的题，复习优先级不一样；
/// 没有来源的题进了库就再也分不清了。加完来源留着，好接着录下一道。
struct AddQuestionSheet: View {
    @ObservedObject var model: AppModel
    /// 空串表示主题由你自己填 —— 题库里的题不一定属于提纲里的某一类
    let topic: String
    var onClose: () -> Void

    @State private var typedTopic = ""
    @State private var content = ""
    @State private var sourceType = "real_interview"
    @State private var sourceRef = ""
    @State private var difficulty = ""
    @State private var url = ""

    private static let sources: [(String, String)] = [
        ("real_interview", "我面到的真题"),
        ("manual", "手动录入的面经"),
        ("web_scrape", "网上看到的"),
        ("official_doc", "官方文档"),
    ]

    var body: some View {
        VStack(alignment: .leading, spacing: D.group) {
            Text(topic.isEmpty ? "加一道题" : "加一道题：\(topic)").font(D.sectionTitle)
            Text("真题默认标「已核实」，网上抄的默认「未核实」。")
                .font(D.small).foregroundStyle(D.quiet)

            TextEditor(text: $content)
                .font(D.body).frame(minWidth: 520, minHeight: 120)
                .overlay(RoundedRectangle(cornerRadius: 4).stroke(D.rule))

            if topic.isEmpty {
                TextField("主题（如 MySQL，可留空）", text: $typedTopic)
                    .textFieldStyle(.paper).frame(width: 240)
            }

            HStack(spacing: D.inline) {
                Picker("", selection: $sourceType) {
                    ForEach(Self.sources, id: \.0) { Text($0.1).tag($0.0) }
                }
                .labelsHidden().frame(width: 160)
                TextField("来源 *（如「2026-09-12 某某科技一面」或链接）", text: $sourceRef)
                    .textFieldStyle(.paper)
            }

            if model.practiceKind == .algorithm {
                HStack(spacing: D.inline) {
                    Picker("", selection: $difficulty) {
                        Text("难度（可留空）").tag("")
                        Text("简单").tag("easy")
                        Text("中等").tag("medium")
                        Text("困难").tag("hard")
                    }
                    .labelsHidden().frame(width: 140)
                    TextField("原题链接（可留空）", text: $url)
                        .textFieldStyle(.paper)
                }
            }

            HStack {
                Text("加完可以接着录下一道，来源会留着。")
                    .font(D.tiny).foregroundStyle(D.faint)
                Spacer()
                Button("关闭") { onClose() }
                Button("加入题库") {
                    let c = content
                    content = ""
                    url = ""
                    Task {
                        await model.addQuestion(
                            content: c,
                            topic: topic.isEmpty
                                ? (typedTopic.isEmpty ? nil : typedTopic) : topic,
                            sourceType: sourceType, sourceRef: sourceRef,
                            kind: model.practiceKind,
                            difficulty: difficulty.isEmpty ? nil : difficulty,
                            url: url.isEmpty ? nil : url)
                    }
                }
                .buttonStyle(.ink)
                .disabled(content.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                          || sourceRef.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            }
        }
        .padding(16)
        .frame(width: 620)
    }
}

/// 从已有的题往下扩展。
///
/// 两件事必须在界面上说清楚，否则这个功能会悄悄污染题库：
///
/// - **产出是提案，不是题目。** 默认一条都不勾，你看过才收
/// - **收进来的题可信度是「未核实」**，和你真面到的题不是一回事，复习权重也不一样
struct ExpandSheet: View {
    @ObservedObject var model: AppModel
    let topic: String
    var onClose: () -> Void

    @State private var seeking = "社招"
    @State private var difficulty = "medium"
    @State private var result: ExpandResult?
    @State private var picked: Set<Int> = []
    @State private var added = 0

    private static let diffs: [(String, String, String)] = [
        ("easy", "基础", "能说清概念和常见用法"),
        ("medium", "进阶", "要讲得出取舍和边界"),
        ("hard", "深入", "要扛得住连续追问，涉及权衡与失败场景"),
    ]

    var body: some View {
        VStack(alignment: .leading, spacing: D.group) {
            HStack {
                Text("扩展题库：\(topic)").font(D.sectionTitle)
                Spacer()
                Button("关闭") { onClose() }
            }
            Prose(text: "从这一块已有的题往下长。不会凭空生成一套题库 —— 那种题你没法判断它会不会真的被问到。",
                  font: D.small).foregroundStyle(D.quiet)

            HStack(spacing: D.inline) {
                Picker("", selection: $seeking) {
                    ForEach(["实习", "校招", "社招"], id: \.self) { Text($0).tag($0) }
                }
                .pickerStyle(.segmented).frame(width: 200).labelsHidden()
                Spacer()
                Picker("", selection: $difficulty) {
                    ForEach(Self.diffs, id: \.0) { Text($0.1).tag($0.0) }
                }
                .pickerStyle(.segmented).frame(width: 200).labelsHidden()
            }
            Text(Self.diffs.first { $0.0 == difficulty }?.2 ?? "")
                .font(D.tiny).foregroundStyle(D.faint)

            Button(model.busy ? "生成中…" : (result == nil ? "生成" : "重新生成")) {
                Task {
                    picked = []
                    added = 0
                    result = await model.expandQuestions(
                        topic: topic, seeking: seeking, difficulty: difficulty)
                }
            }
            .buttonStyle(.ink).disabled(model.busy)

            if added > 0 {
                Text("已收进题库 \(added) 道。").font(D.small).foregroundStyle(D.quiet)
            }
            if let r = result { proposals(r) }
            Spacer(minLength: 0)
        }
        .padding(16)
        .frame(width: 680, height: 620)
    }

    @ViewBuilder private func proposals(_ r: ExpandResult) -> some View {
        VStack(alignment: .leading, spacing: D.inline) {
            Text("基于 \(r.basedOn.count) 道已有的题 · 走 \(r.provider) · 敏感级 \(r.visibility.rawValue)")
                .font(D.tiny).foregroundStyle(D.faint)
            if !r.dropped.isEmpty {
                // 指不回任何一道已有题目的产出不会给你看 —— 但丢了多少要说
                Prose(text: "校验丢掉了 \(r.dropped.count) 条：\(r.dropped.map(\.reason).joined(separator: "、"))。",
                      font: D.tiny).foregroundStyle(D.faint)
            }
            if r.proposals.isEmpty {
                Empty(text: "这次没有可用的产出。换个难度再试一次。")
            } else {
                Text("勾上你认为这一档确实会问的。收进来的题标为「未核实」，复习优先级低于你真面到的题。")
                    .font(D.tiny).foregroundStyle(D.faint)
                ScrollView {
                    VStack(alignment: .leading, spacing: 0) {
                        ForEach(r.proposals.indices, id: \.self) { i in
                            let p = r.proposals[i]
                            HStack(alignment: .top, spacing: D.inline) {
                                Toggle("", isOn: Binding(
                                    get: { picked.contains(i) },
                                    set: { on in
                                        if on { picked.insert(i) } else { picked.remove(i) }
                                    }))
                                    .labelsHidden()
                                    .disabled(p.duplicate)
                                VStack(alignment: .leading, spacing: 2) {
                                    HStack(alignment: .firstTextBaseline, spacing: D.inline) {
                                        Prose(text: p.content, font: D.small)
                                            .foregroundStyle(p.duplicate ? D.faint : D.ink)
                                        if p.duplicate { StateWord(text: "库里已有") }
                                    }
                                    Prose(text: p.rationale, font: D.tiny).foregroundStyle(D.faint)
                                    Prose(text: "扩展自：\(p.fromContent)", font: D.tiny)
                                        .foregroundStyle(D.faint)
                                }
                            }
                            .padding(.vertical, 5)
                            Divider().overlay(D.rule)
                        }
                    }
                }
                Button("收进题库（\(picked.count)）") {
                    let chosen = picked.sorted().compactMap { i in
                        i < r.proposals.count ? r.proposals[i] : nil
                    }
                    Task {
                        added = await model.acceptExpanded(
                            chosen, seeking: seeking, difficulty: difficulty)
                        picked = []
                    }
                }
                .buttonStyle(.ink)
                .disabled(model.busy || picked.isEmpty)
            }
        }
    }
}

/// 从自己整理的 Markdown 笔记导题。
///
/// 界面上有两件事必须说清楚：
///
/// - **跳过了什么要逐类报出来。** 否则「我文件里明明有 80 条，怎么只认出 30 条」
///   没法查，而那是这类导入最常见的抱怨
/// - **可信度默认「未核实」。** 只有你明确勾了「这是我面到的真题」才升级 ——
///   那句话是你说的，不是从文件格式里推出来的
struct ImportMdSheet: View {
    @ObservedObject var model: AppModel
    var onClose: () -> Void

    @State private var parsed: MdParseResult?
    @State private var picked: Set<Int> = []
    @State private var real = false
    @State private var done: DrillImportMdResult?
    /// 让模型认题那条路（2026-10-04）。默认仍是不经过模型的那条
    @State private var byModel: Bool

    /// `byModel` 只给截图用：sheet 离屏拍不到，`--shot <图> practice.import` 直接把它摆出来
    init(model: AppModel, byModel: Bool = false, onClose: @escaping () -> Void) {
        self.model = model
        self.onClose = onClose
        _byModel = State(initialValue: byModel)
    }
    @State private var isPublic = false
    @State private var llm: MdLlmResult?
    @State private var llmPicked: Set<String> = []
    @State private var llmDone: DrillImportMdLlmResult?

    var body: some View {
        VStack(alignment: .leading, spacing: D.group) {
            HStack {
                Text("从 Markdown 导题").font(D.sectionTitle)
                Spacer()
                Button("关闭") { onClose() }
            }
            if parsed == nil && llm == nil && done == nil && llmDone == nil {
                Picker("", selection: $byModel) {
                    Text("按写法认（不经过模型）").tag(false)
                    Text("让模型认题").tag(true)
                }
                .pickerStyle(.segmented).labelsHidden().frame(width: 360)
            }
            if byModel {
                Prose(text: "给题藏在段落里的笔记用。模型每认出一道题，都得指出它依据的是笔记里哪一句 —— 对不上原文的不收；答案也只收笔记里的原话，模型自己写的答案一律扔掉。",
                      font: D.small).foregroundStyle(D.quiet)
            } else {
                Prose(text: "认两种写法：列表项，和以问号结尾的整行。二级标题变分类，三级拼成「主题 · 子主题」，代码块整块跳过。导进来的是你写的东西，不经过模型。",
                      font: D.small).foregroundStyle(D.quiet)
            }

            if let d = llmDone {
                llmFinished(d)
            } else if let r = llm {
                llmPicker(r)
            } else if byModel {
                llmStart
            } else if let d = done {
                finished(d)
            } else if let p = parsed {
                picker(p)
            } else {
                Button("选一份 Markdown 笔记") {
                    Task {
                        parsed = await model.pickMarkdown()
                        // 你选这份文件本来就是想把它导进来，
                        // 一条都不勾会让你在几十行里逐个点
                        picked = Set((parsed?.questions ?? [])
                            .filter { !$0.duplicate }.map { Int($0.line) })
                    }
                }
                .buttonStyle(.ink)
                Text(".md / .markdown / .txt 都行。文件不会被改动。")
                    .font(D.tiny).foregroundStyle(D.faint)
            }
            Spacer(minLength: 0)
        }
        .padding(16)
        .frame(width: 680, height: 620)
    }

    // MARK: 让模型认题

    @ViewBuilder private var llmStart: some View {
        // 缺什么在点之前说：没有接入点和敏感级不够是两句不同的话
        let g = model.gate(.md_extract)
        VStack(alignment: .leading, spacing: D.inline) {
            Toggle(isOn: $isPublic) {
                Text("这份笔记是公开资料（公开博客、官方文档）").font(D.small)
            }
            .toggleStyle(.paper)
            Text("不勾就按私有处理：只走你允许处理私有内容的接入点或本机模型。")
                .font(D.tiny).foregroundStyle(D.faint)
            if let g, model.blocked(.md_extract, publicPayload: isPublic) {
                Prose(text: g.message ?? "现在没有能用的模型接入点。", font: D.small)
                    .foregroundStyle(D.quiet)
            }
            Button(model.busy ? "模型在认…" : "选一份笔记让模型认题") {
                Task {
                    llm = await model.parseMdWithModel(isPublic: isPublic)
                    // 题面是模型的措辞，所以默认一道都不勾 —— 你看过才收（和题库扩展同一条规矩）
                    llmPicked = []
                }
            }
            .buttonStyle(.ink).disabled(model.busy || model.blocked(.md_extract, publicPayload: isPublic))
            Text(".md / .markdown / .txt 都行。文件不会被改动。")
                .font(D.tiny).foregroundStyle(D.faint)
        }
    }

    @ViewBuilder private func llmPicker(_ r: MdLlmResult) -> some View {
        let fresh = r.questions.filter { !$0.duplicate }
        VStack(alignment: .leading, spacing: D.inline) {
            HStack(alignment: .firstTextBaseline) {
                Text((r.file as NSString).lastPathComponent).font(D.bodyEmph)
                Spacer()
                Text("模型认出 \(r.questions.count) 道，\(fresh.count) 道是新的 · 走 \(r.provider)")
                    .font(D.small).foregroundStyle(D.quiet)
            }
            if !r.dropped.isEmpty {
                // 丢了多少、为什么丢，要说出来 —— 别让人以为模型只认出这么几道
                Prose(text: "对不上原文、丢掉了 \(r.dropped.count) 道：" + Array(Set(r.dropped.map(\.reason))).joined(separator: "；"),
                      font: D.tiny).foregroundStyle(D.faint)
            }
            if r.questions.isEmpty {
                Empty(text: "这次一道都没认出来。可以再试一次，或者换回不经过模型的那条路。")
                Button("换一份") { llm = nil }.controlSize(.small)
            } else {
                HStack(spacing: D.inline) {
                    Button("全选新的") { llmPicked = Set(fresh.map(\.id)) }.controlSize(.small)
                    Button("全不选") { llmPicked = [] }.controlSize(.small)
                    Spacer()
                    Text("选了 \(llmPicked.count) 道").font(D.small).foregroundStyle(D.quiet)
                }
                ScrollView {
                    VStack(alignment: .leading, spacing: 0) {
                        ForEach(r.questions, id: \.id) { q in
                            HStack(alignment: .top, spacing: D.inline) {
                                Toggle("", isOn: Binding(
                                    get: { llmPicked.contains(q.id) },
                                    set: { on in if on { llmPicked.insert(q.id) } else { llmPicked.remove(q.id) } }))
                                    .labelsHidden().toggleStyle(.paper).disabled(q.duplicate)
                                VStack(alignment: .leading, spacing: 2) {
                                    Prose(text: q.content, font: D.small)
                                        .foregroundStyle(q.duplicate ? D.faint : D.ink)
                                    // 依据和题面并排：题面是模型的话，依据是你的原文
                                    Prose(text: "依据（第 \(Int(q.line)) 行）：「\(q.quote)」", font: D.tiny)
                                        .foregroundStyle(D.quiet)
                                    if let a = q.answer {
                                        Prose(text: "答案（原文）：\(a)", font: D.tiny).foregroundStyle(D.faint).lineLimit(2)
                                    }
                                    HStack(spacing: D.inline) {
                                        if let t = q.topic { Text(t).font(D.tiny).foregroundStyle(D.quiet) }
                                        if q.duplicate { StateWord(text: "题库里已经有了") }
                                    }
                                }
                            }
                            .padding(.vertical, 4)
                            Divider().overlay(D.rule)
                        }
                    }
                }
                Toggle(isOn: $real) { Text("这份笔记记的是我自己面到的真题").font(D.small) }
                    .toggleStyle(.paper)
                HStack(spacing: D.inline) {
                    Button("收进题库（\(llmPicked.count) 道）") {
                        let chosen = r.questions.filter { llmPicked.contains($0.id) }
                        Task { llmDone = await model.importMdLlm(chosen, real: real) }
                    }
                    .buttonStyle(.ink).disabled(llmPicked.isEmpty)
                    Text("收进的题标为「未核实」，来源记着文件名、行号和「模型认的题，我已确认」。")
                        .font(D.tiny).foregroundStyle(D.faint)
                }
            }
        }
    }

    @ViewBuilder private func llmFinished(_ d: DrillImportMdLlmResult) -> some View {
        VStack(alignment: .leading, spacing: D.inline) {
            SectionHead(text: "导完了")
            Text("收进 \(Int(d.added)) 道"
                 + (d.skippedDuplicates > 0 ? "，\(Int(d.skippedDuplicates)) 道已经在库里" : "")
                 + (d.rejected > 0 ? "，\(Int(d.rejected)) 道再核一遍时对不上原文、没收" : "") + "。")
                .font(D.body)
            HStack {
                Button("再导一份") { llm = nil; llmDone = nil; llmPicked = [] }
                Button("完成") { onClose() }.buttonStyle(.ink)
            }
        }
    }

    @ViewBuilder private func finished(_ d: DrillImportMdResult) -> some View {
        VStack(alignment: .leading, spacing: D.inline) {
            SectionHead(text: "导完了")
            Text("收进 \(Int(d.added)) 道"
                 + (d.skippedDuplicates > 0 ? "，跳过 \(Int(d.skippedDuplicates)) 道重复的" : "") + "。")
                .font(D.body)
            // 三个月后翻到一道题还查得到它从哪来
            Prose(text: "来源记的是文件名加行号。可信度\(real ? "是「已核实」—— 你说了这是真题" : "是「未核实」")。",
                  font: D.tiny).foregroundStyle(D.faint)
            HStack {
                Button("再导一份") { parsed = nil; done = nil; picked = [] }
                Button("完成") { onClose() }.buttonStyle(.ink)
            }
        }
    }

    @ViewBuilder private func picker(_ p: MdParseResult) -> some View {
        let fresh = p.questions.filter { !$0.duplicate }.count
        VStack(alignment: .leading, spacing: D.inline) {
            HStack(alignment: .firstTextBaseline) {
                Text((p.file as NSString).lastPathComponent).font(D.bodyEmph)
                Spacer()
                Text("认出 \(p.questions.count) 条，其中 \(fresh) 条是新的")
                    .font(D.small).foregroundStyle(D.quiet)
            }
            if !p.skipped.isEmpty {
                Text("跳过：" + p.skipped.map { "\($0.reason) \(Int($0.count)) 处" }.joined(separator: "，"))
                    .font(D.tiny).foregroundStyle(D.faint)
            }

            if p.questions.isEmpty {
                Empty(text: "这份文件里一条都没认出来。条目要么是列表项（- 开头），要么是以问号结尾的整行。")
            } else {
                HStack(spacing: D.inline) {
                    Button("全选新的") {
                        picked = Set(p.questions.filter { !$0.duplicate }.map { Int($0.line) })
                    }
                    .controlSize(.small)
                    Button("全不选") { picked = [] }.controlSize(.small)
                    Spacer()
                    Text("选了 \(picked.count) 条").font(D.small).foregroundStyle(D.quiet)
                }
                ScrollView {
                    VStack(alignment: .leading, spacing: 0) {
                        ForEach(p.questions, id: \.line) { q in
                            HStack(alignment: .top, spacing: D.inline) {
                                Toggle("", isOn: Binding(
                                    get: { picked.contains(Int(q.line)) },
                                    set: { on in
                                        if on { picked.insert(Int(q.line)) }
                                        else { picked.remove(Int(q.line)) }
                                    }))
                                    .labelsHidden().disabled(q.duplicate)
                                VStack(alignment: .leading, spacing: 1) {
                                    Prose(text: q.content, font: D.small)
                                        .foregroundStyle(q.duplicate ? D.faint : D.ink)
                                    HStack(spacing: D.inline) {
                                        if let t = q.topic, !t.isEmpty {
                                            Text(t).font(D.tiny).foregroundStyle(D.quiet)
                                        }
                                        if q.duplicate { StateWord(text: "题库里已经有了") }
                                        Text("第 \(Int(q.line)) 行")
                                            .font(D.tiny).monospacedDigit().foregroundStyle(D.faint)
                                    }
                                }
                            }
                            .padding(.vertical, 4)
                            Divider().overlay(D.rule)
                        }
                    }
                }
                Toggle(isOn: $real) {
                    Text("这份笔记记的是我自己面到的真题").font(D.small)
                }
                Text("勾了可信度就是「已核实」，复习会排得更密。没面到过的题勾上去，只会让真正考过你的那些题被挤到后面。")
                    .font(D.tiny).foregroundStyle(D.faint)
                    .frame(maxWidth: D.proseWidth, alignment: .leading)
                    .fixedSize(horizontal: false, vertical: true)
                HStack(spacing: D.inline) {
                    Button("收进题库（\(picked.count) 条）") {
                        Task { done = await model.importMarkdown(lines: picked.sorted(), real: real) }
                    }
                    .buttonStyle(.ink).disabled(picked.isEmpty)
                    Text("收进的是\(model.practiceKind == .concept ? "八股" : (model.practiceKind == .algorithm ? "算法" : "代码"))题库。")
                        .font(D.tiny).foregroundStyle(D.faint)
                }
            }
        }
    }
}
