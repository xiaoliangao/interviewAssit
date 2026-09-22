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
                    .textFieldStyle(.roundedBorder).frame(width: 240)
            }

            HStack(spacing: D.inline) {
                Picker("", selection: $sourceType) {
                    ForEach(Self.sources, id: \.0) { Text($0.1).tag($0.0) }
                }
                .labelsHidden().frame(width: 160)
                TextField("来源 *（如「2026-09-12 某某科技一面」或链接）", text: $sourceRef)
                    .textFieldStyle(.roundedBorder)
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
                        .textFieldStyle(.roundedBorder)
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
                .buttonStyle(.borderedProminent)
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
            .buttonStyle(.borderedProminent).disabled(model.busy)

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
                .buttonStyle(.borderedProminent)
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

    var body: some View {
        VStack(alignment: .leading, spacing: D.group) {
            HStack {
                Text("从 Markdown 导题").font(D.sectionTitle)
                Spacer()
                Button("关闭") { onClose() }
            }
            Prose(text: "认两种写法：列表项，和以问号结尾的整行。二级标题变分类，三级拼成「主题 · 子主题」，代码块整块跳过。导进来的是你写的东西，不经过模型。",
                  font: D.small).foregroundStyle(D.quiet)

            if let d = done {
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
                .buttonStyle(.borderedProminent)
                Text(".md / .markdown / .txt 都行。文件不会被改动。")
                    .font(D.tiny).foregroundStyle(D.faint)
            }
            Spacer(minLength: 0)
        }
        .padding(16)
        .frame(width: 680, height: 620)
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
                Button("完成") { onClose() }.buttonStyle(.borderedProminent)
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
                    .buttonStyle(.borderedProminent).disabled(picked.isEmpty)
                    Text("收进的是\(model.practiceKind == .concept ? "八股" : (model.practiceKind == .algorithm ? "算法" : "代码"))题库。")
                        .font(D.tiny).foregroundStyle(D.faint)
                }
            }
        }
    }
}

/// 接一个已经建好的个人知识库（Obsidian / 纯 Markdown 目录）当八股素材源。
///
/// **和「导入 Markdown」的区别是一句话：那边导的是一份题目清单，这边读的是
/// 一篇篇概念笔记 —— 题目在正文里，而且答案就写在题目后面。** 所以这条路
/// 收进来的题是带参考答案的，那是你自己写的，不是模型生成的。
///
/// 这一页上没有任何写回去的按钮，也不该有：知识库归你自己维护，
/// CV 只读它。排期、掌握度、错题都留在 CV 这边 ——
/// 两套互不知情的复习记录会让「我到底会不会」有两个答案。
struct VaultSheet: View {
    @ObservedObject var model: AppModel
    var onClose: () -> Void

    @State private var cfg: VaultConfigResult?
    @State private var scan: VaultScan?
    @State private var picked: Set<String> = []
    @State private var done: VaultImportResult?
    @State private var busy = false
    @State private var marker = "面试"
    @State private var scanRaw = false
    @State private var loaded = false

    var body: some View {
        VStack(alignment: .leading, spacing: D.group) {
            HStack {
                Text("接个人知识库").font(D.sectionTitle)
                Spacer()
                Button("关闭") { onClose() }
            }
            Prose(text: "从你已经写好的笔记里认出面试题，连你自己写的参考答案一起收进题库。只读 —— 你的知识库不会被改动一个字。",
                  font: D.small).foregroundStyle(D.quiet)

            if let d = done {
                finished(d)
            } else if let s = scan {
                picker(s)
            } else {
                setup
            }
            Spacer(minLength: 0)
        }
        .padding(16)
        .frame(width: 720, height: 640)
        .task {
            // .task 在重绘时会再跑 —— 没有这个闸门，你改一下标记词就被覆盖回去
            guard !loaded else { return }
            loaded = true
            cfg = await model.vaultConfig()
            if let c = cfg { marker = c.marker; scanRaw = c.include.isEmpty }
        }
    }

    // MARK: 还没接

    @ViewBuilder private var setup: some View {
        VStack(alignment: .leading, spacing: D.group) {
            if let c = cfg {
                VStack(alignment: .leading, spacing: 2) {
                    SectionHead(text: "已接的目录")
                    Text((c.root as NSString).lastPathComponent).font(D.bodyEmph)
                    // 这是唯一该露路径的地方：目录是用户自己挑的，得认得出是哪一个。
                    // 用 ~ 缩写而不是绝对路径 —— 家目录前缀既没信息量，
                    // 又是 --ui-check 明确拦的那种「界面里冒出 /Users/」
                    Text((c.root as NSString).abbreviatingWithTildeInPath)
                        .font(D.tiny).foregroundStyle(D.faint).lineLimit(1).truncationMode(.head)
                }
            }
            HStack(spacing: D.inline) {
                let pick = Button(cfg == nil ? "选知识库目录" : "换一个目录") {
                    Task {
                        busy = true
                        if let c = await model.pickVault() { cfg = c; marker = c.marker; scanRaw = c.include.isEmpty }
                        busy = false
                    }
                }
                // 还没接的时候它是这一页唯一该点的东西；接过之后主按钮是「扫一遍」
                if cfg == nil { pick.buttonStyle(.borderedProminent) } else { pick }
                if cfg != nil {
                    Button("不再接") {
                        Task { await model.forgetVault(); cfg = nil; scan = nil }
                    }
                }
            }

            if cfg != nil {
                Divider().overlay(D.rule)
                VStack(alignment: .leading, spacing: D.inline) {
                    SectionHead(text: "怎么认一道题")
                    HStack(spacing: D.inline) {
                        Text("标记词").font(D.small).foregroundStyle(D.quiet)
                        TextField("面试", text: $marker).frame(width: 120)
                    }
                    Text("认的是这样一行：> **\(marker.isEmpty ? "面试" : marker)**：「问题」→ 答案。一行里写几道就认几道，答案按位置配对。")
                        .font(D.tiny).foregroundStyle(D.faint)
                        .frame(maxWidth: D.proseWidth, alignment: .leading)
                        .fixedSize(horizontal: false, vertical: true)
                    Toggle(isOn: $scanRaw) {
                        Text("连原始资料目录一起扫").font(D.small)
                    }
                    Text("默认只扫 wiki 子目录。原始摘抄和归档篇幅大、通常没有题目标记，全扫一遍多半只是让你在几百个文件里翻。")
                        .font(D.tiny).foregroundStyle(D.faint)
                        .frame(maxWidth: D.proseWidth, alignment: .leading)
                        .fixedSize(horizontal: false, vertical: true)

                    Button("扫一遍看看") {
                        Task {
                            busy = true
                            let m = marker.trimmingCharacters(in: .whitespaces)
                            if let c = await model.saveVault(
                                root: cfg?.root ?? "",
                                include: scanRaw ? [] : ["wiki"],
                                marker: m.isEmpty ? "面试" : m) { cfg = c }
                            scan = await model.scanVault()
                            picked = Set((scan?.questions ?? []).filter { !$0.duplicate }.map(\.id))
                            busy = false
                        }
                    }
                    .buttonStyle(.borderedProminent).disabled(busy)
                }
            }
        }
    }

    // MARK: 扫出来了，勾选

    @ViewBuilder private func picker(_ s: VaultScan) -> some View {
        let fresh = s.questions.filter { !$0.duplicate }.count
        let withAnswer = s.questions.filter { ($0.answer ?? "").isEmpty == false }.count
        VStack(alignment: .leading, spacing: D.inline) {
            HStack(alignment: .firstTextBaseline) {
                Text("认出 \(s.questions.count) 道，其中 \(fresh) 道是新的")
                    .font(D.bodyEmph)
                Spacer()
                Button("重扫") { scan = nil; picked = [] }.controlSize(.small)
            }
            // 「一道都没扫到」和「指错了目录」长得一样，所以把看了多少文件说出来
            Text("看了 \(Int(s.filesSeen)) 个文件，\(Int(s.filesWithQuestions)) 个里面有题；\(withAnswer) 道带着你自己写的参考答案。")
                .font(D.small).foregroundStyle(D.quiet)
            if !s.skipped.isEmpty {
                Text("跳过：" + s.skipped.map { "\($0.reason) \(Int($0.count)) 处" }.joined(separator: "，"))
                    .font(D.tiny).foregroundStyle(D.faint)
            }

            if s.questions.isEmpty {
                Empty(text: "这个知识库里一道题都没认出来。认的是「> **\(s.root.isEmpty ? "面试" : marker)**：」开头的引用块 —— 如果你的笔记用的是别的写法，回上一步改标记词。")
                Button("回去改") { scan = nil }.controlSize(.small)
            } else {
                HStack(spacing: D.inline) {
                    Button("全选新的") { picked = Set(s.questions.filter { !$0.duplicate }.map(\.id)) }
                        .controlSize(.small)
                    Button("全不选") { picked = [] }.controlSize(.small)
                    Spacer()
                    Text("选了 \(picked.count) 道").font(D.small).foregroundStyle(D.quiet)
                }
                ScrollView {
                    VStack(alignment: .leading, spacing: 0) {
                        ForEach(s.questions, id: \.id) { q in
                            row(q)
                            Divider().overlay(D.rule)
                        }
                    }
                }
                Text("可信度记的是「未核实」—— 这些是你从课程和归档里整理的，不是有人真的拿它筛过你。真题那一档留给面经吸收。")
                    .font(D.tiny).foregroundStyle(D.faint)
                    .frame(maxWidth: D.proseWidth, alignment: .leading)
                    .fixedSize(horizontal: false, vertical: true)
                Button("收进八股题库（\(picked.count) 道）") {
                    Task { done = await model.importVault(ids: picked.sorted()) }
                }
                .buttonStyle(.borderedProminent).disabled(picked.isEmpty)
            }
        }
    }

    @ViewBuilder private func row(_ q: VaultQuestion) -> some View {
        HStack(alignment: .top, spacing: D.inline) {
            Toggle("", isOn: Binding(
                get: { picked.contains(q.id) },
                set: { on in if on { picked.insert(q.id) } else { picked.remove(q.id) } }))
                .labelsHidden().disabled(q.duplicate)
            VStack(alignment: .leading, spacing: 2) {
                Prose(text: q.content, font: D.small)
                    .foregroundStyle(q.duplicate ? D.faint : D.ink)
                if let a = q.answer, !a.isEmpty {
                    Prose(text: a, font: D.tiny)
                        .foregroundStyle(D.quiet).lineLimit(2)
                }
                HStack(spacing: D.inline) {
                    Text(q.topic).font(D.tiny).foregroundStyle(D.quiet)
                    if q.duplicate { StateWord(text: "题库里已经有了") }
                    // 没有参考答案不是错，但值得看见 —— 收进来之后你得自己补
                    if (q.answer ?? "").isEmpty { StateWord(text: "没有现成答案") }
                }
            }
        }
        .padding(.vertical, 4)
    }

    // MARK: 导完了

    @ViewBuilder private func finished(_ d: VaultImportResult) -> some View {
        VStack(alignment: .leading, spacing: D.inline) {
            SectionHead(text: "导完了")
            Text("收进 \(Int(d.added)) 道，其中 \(Int(d.withAnswer)) 道带着参考答案"
                 + (d.skippedDuplicates > 0 ? "；跳过 \(Int(d.skippedDuplicates)) 道重复的" : "") + "。")
                .font(D.body)
            Prose(text: "来源记的是笔记文件和行号，三个月后翻到一道题还查得回它出自哪一篇。你的知识库没有被改动。",
                  font: D.tiny).foregroundStyle(D.faint)
            HStack {
                Button("再扫一遍") { scan = nil; done = nil; picked = [] }
                Button("完成") { onClose() }.buttonStyle(.borderedProminent)
            }
        }
    }
}
