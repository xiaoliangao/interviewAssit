import SwiftUI

extension KbProposalView: Identifiable {}

/// 知识库面板里正在看的那一样
enum KbFocus: Equatable {
    case overview
    case page(String)
    case raw(String)
}

/// 知识库（DESIGN §9.7，2026-10-04）：App 里维护的一份 wiki。
///
/// 回答的唯一问题是「我手上的资料整理成什么样了」。左边是读的地方 —— **渲染好的页面，不是源码**，
/// 页面之间的链接点得动；右边是文件树（用户原话：「右侧就增加一个知识库的文件树」），
/// 整理过的页面按分类排，原件单独一栏。
///
/// 这一页上能让模型动手的只有「让模型整理」，而它产出的是一份提案：
/// 打算新建哪几页、改哪几页、逐行改了什么，你勾哪页才写哪页。
struct KbPanel: View {
    @ObservedObject var model: AppModel

    var body: some View {
        HStack(spacing: 0) {
            ScrollView {
                reader.panelSurface()
            }
            .frame(maxWidth: .infinity)
            // 通到窗口上沿：标题栏是透明的，竖线停在半空会让顶上那一截看着像少画了一笔
            Divider().overlay(D.rule).ignoresSafeArea(.container, edges: .top)
            KbTree(model: model).frame(width: 260)
        }
        .background(D.paper)
        .paperSheet(item: $model.kbProposal) { v in KbProposalSheet(model: model, view: v) }
    }

    @ViewBuilder private var reader: some View {
        switch model.kbFocus {
        case .overview:
            KbOverviewView(model: model)
        case .page(let slug):
            if let p = model.kbPage, p.slug == slug { KbPageReader(model: model, page: p) }
            else { Empty(text: "读取中…") }
        case .raw(let id):
            if let r = model.kbRaw, r.raw.id == id { KbRawReader(model: model, view: r) }
            else { Empty(text: "读取中…") }
        }
    }
}

// MARK: - 总览

private struct KbOverviewView: View {
    @ObservedObject var model: AppModel

    var body: some View {
        VStack(alignment: .leading, spacing: D.between) {
            PanelHeader(title: "知识库", summary: summary) {
                HStack(spacing: D.inline) {
                    Button("从文件夹导入…") { Task { await model.importKbFolder() } }
                        .disabled(model.busy)
                    let upload = Button("上传资料…") { Task { await model.uploadKb() } }
                    // 还是空的时候它是这一页唯一该点的东西
                    if model.kb?.ready != true || model.kb?.pages.isEmpty == true { upload.buttonStyle(.ink) } else { upload }
                }
            }
            if let kb = model.kb {
                if !kb.ready { intro } else { content(kb) }
            } else {
                Empty(text: "读取中…")
            }
        }
    }

    private var summary: String {
        guard let kb = model.kb, kb.ready else { return "上传你的笔记和面经，模型按规则整理成一页一页，你看过才写" }
        return "\(kb.pages.count) 页 · \(kb.raws.count) 份原件 · 按 \(kb.categories.count) 个分类整理"
    }

    @ViewBuilder private var intro: some View {
        VStack(alignment: .leading, spacing: D.group) {
            Prose(text: "把你的笔记、面经、文章放进来，模型按一份规则把它们整理成一页一页的知识：一个概念一页，页面之间互相链接，同一个概念的新资料并进已有的那一页。")
            Prose(text: "每次整理都先给你看它打算新建哪几页、改哪几页、逐行改了什么，你勾了才写。原件原样留着，每一页都标着出自哪份原件的哪一句。练习面板的「今日一组」会从这些页面出题。",
                  font: D.small).foregroundStyle(D.quiet)
            Prose(text: "分类默认就是练习面板的那份提纲（计算机网络、操作系统、MySQL……），整理规则可以改。以前的笔记在别的文件夹里，用「从文件夹导入」一次搬过来。",
                  font: D.small).foregroundStyle(D.quiet)
            KbGateNote(model: model, task: .kb_ingest)
        }
    }

    @ViewBuilder private func content(_ kb: KbOverview) -> some View {
        let todo = kb.raws.filter { $0.ingestedAt == nil && $0.pendingProposal == nil }
        VStack(alignment: .leading, spacing: D.between) {
            if !kb.pending.isEmpty {
                VStack(alignment: .leading, spacing: 0) {
                    SectionHead(text: "等你看的整理提案", count: kb.pending.count)
                    ForEach(kb.pending, id: \.id) { p in
                        LedgerRow(dense: true, leadWidth: 72) {
                            StateWord(text: "待看", owed: true)
                        } content: {
                            HStack(alignment: .firstTextBaseline, spacing: D.group) {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(p.rawName ?? "（原件已删）").font(D.bodyEmph)
                                    Text((p.summary ?? "") + "　\(Int(p.ops)) 页").font(D.small).foregroundStyle(D.quiet)
                                }
                                Spacer(minLength: D.inline)
                                Button("看提案") { Task { await model.openProposal(p.id) } }.controlSize(.small)
                            }
                        }
                        Divider().overlay(D.rule)
                    }
                }
            }

            if !todo.isEmpty {
                VStack(alignment: .leading, spacing: 0) {
                    SectionHead(text: "还没整理的原件", count: todo.count)
                    KbGateNote(model: model, task: .kb_ingest).padding(.vertical, 4)
                    ForEach(todo, id: \.id) { r in
                        LedgerRow(dense: true, leadWidth: 72) {
                            Text(KbWords.visibility(r.visibility.rawValue)).font(D.small).foregroundStyle(D.quiet)
                        } content: {
                            HStack(alignment: .firstTextBaseline, spacing: D.group) {
                                Button(r.name) { Task { await model.openKbRaw(r.id) } }
                                    .buttonStyle(.plain).font(D.body)
                                Spacer(minLength: D.inline)
                                Button(model.busy ? "整理中…" : "让模型整理") { Task { await model.proposeKb(r.id) } }
                                    .controlSize(.small)
                                    .disabled(model.busy || model.blocked(.kb_ingest, publicPayload: r.visibility == .public))
                            }
                        }
                        Divider().overlay(D.rule)
                    }
                }
            }

            if kb.embeddedQuestions > 0 {
                HStack(alignment: .firstTextBaseline, spacing: D.group) {
                    Prose(text: "页面里写好的面试题还有 \(Int(kb.embeddedQuestions)) 道没进题库。题和答案是页面结构切出来的，不经过模型。",
                          font: D.small)
                    Spacer(minLength: D.inline)
                    Button("收进题库") { Task { await model.importPageQuestions(nil) } }.controlSize(.small)
                }
            }

            if kb.pages.isEmpty && kb.pending.isEmpty && todo.isEmpty {
                Empty(text: "还没有页面。上传一份资料，让模型整理一次。")
            }

            lint(kb.lint)

            if !kb.recentLog.isEmpty {
                VStack(alignment: .leading, spacing: 4) {
                    SectionHead(text: "最近")
                    ForEach(kb.recentLog, id: \.self) { l in
                        Text(Self.logLine(l)).font(D.small).foregroundStyle(D.quiet)
                    }
                }
            }
        }
    }

    /// log.md 的条目前缀是英文动词（照 Karpathy 原文，方便 grep），上屏时念成人话
    static func logLine(_ l: String) -> String {
        l.replacingOccurrences(of: "] ingest | ", with: "] 整理 · ")
            .replacingOccurrences(of: "] practice | ", with: "] 练习 · ")
            .replacingOccurrences(of: "[", with: "").replacingOccurrences(of: "]", with: "")
    }

    /// 体检：断链、孤页、没出处的页。都是灰字 —— 它们不是「你欠的判断」，是可以顺手补的地方
    @ViewBuilder private func lint(_ l: KbLint) -> some View {
        if !l.brokenLinks.isEmpty || !l.orphans.isEmpty || !l.noSources.isEmpty {
            VStack(alignment: .leading, spacing: 4) {
                SectionHead(text: "体检")
                if !l.brokenLinks.isEmpty {
                    Prose(text: "链到了还没有的页：" + l.brokenLinks.prefix(8).map { "\($0.from) → \($0.to)" }.joined(separator: "，")
                          + (l.brokenLinks.count > 8 ? " 等 \(l.brokenLinks.count) 处" : ""),
                          font: D.small).foregroundStyle(D.quiet)
                }
                if !l.orphans.isEmpty {
                    Prose(text: "没有别的页链到它：" + l.orphans.prefix(8).joined(separator: "、"), font: D.small)
                        .foregroundStyle(D.quiet)
                }
                if !l.noSources.isEmpty {
                    Prose(text: "没有出处的页（多半是在外面手写的）：" + l.noSources.prefix(8).joined(separator: "、"), font: D.small)
                        .foregroundStyle(D.quiet)
                }
            }
        }
    }
}

/// 「这一步现在走不走得通」。不通的时候把原因原样说出来，给一个去设置的出口
struct KbGateNote: View {
    @ObservedObject var model: AppModel
    let task: ProvidersGateArg0

    var body: some View {
        if let g = model.gate(task), !g.ok {
            VStack(alignment: .leading, spacing: 4) {
                Prose(text: g.message ?? "现在没有能用的模型接入点。", font: D.small).foregroundStyle(D.quiet)
                HStack(spacing: D.inline) {
                    Button("去设置") { model.jumpTo = .settings }.buttonStyle(.note)
                    // 没模型照样能用的那几件事，说出来 —— 不然这一页看着像整个坏了
                    Text(task == .kb_ingest ? "没有模型也能上传、浏览、把页面里写好的题收进题库。"
                         : "没有模型也能照着题库练、手动加题。")
                        .font(D.tiny).foregroundStyle(D.faint)
                }
            }
        }
    }
}

// MARK: - 页面

private struct KbPageReader: View {
    @ObservedObject var model: AppModel
    let page: KbPageView

    var body: some View {
        VStack(alignment: .leading, spacing: D.between) {
            VStack(alignment: .leading, spacing: D.inline) {
                Button("← 知识库总览") { model.kbFocus = .overview }.buttonStyle(.note)
                PanelHeader(title: page.title, summary: summary) {
                    Button("按这页出题") {
                        Task {
                            await model.quizFromKb(kind: isAlgo ? .algorithm : .concept, count: 3, slugs: [page.slug])
                            if model.quiz != nil { model.jumpTo = .practice }
                        }
                    }
                    .disabled(model.busy || model.blocked(.kb_quiz, publicPayload: page.visibility == .public))
                    // 灰着的按钮要说为什么灰 —— 每一页都摆一段「缺什么」太吵，挂在悬停上
                    .help(model.gate(.kb_quiz).flatMap { $0.ok ? nil : $0.message } ?? "按这一页出三道题，你勾了才收")
                }
                if let s = page.summary { Prose(text: s, font: D.small).foregroundStyle(D.quiet) }
            }
            KbBlocksView(blocks: page.blocks, skipTitle: page.title) { url in model.followKbLink(url) }
            questions
            if !page.interview.isEmpty {
                VStack(alignment: .leading, spacing: 4) {
                    SectionHead(text: "面经里问过", count: page.interview.count)
                    ForEach(Array(page.interview.enumerated()), id: \.offset) { _, t in
                        HStack(alignment: .firstTextBaseline, spacing: D.inline) {
                            Prose(text: t.question, font: D.small)
                            Spacer(minLength: D.inline)
                            Text(t.session).font(D.tiny).foregroundStyle(D.faint)
                        }
                    }
                }
            }
            sources
            if !page.backlinks.isEmpty {
                VStack(alignment: .leading, spacing: 4) {
                    SectionHead(text: "链到这一页的", count: page.backlinks.count)
                    HStack(spacing: D.group) {
                        ForEach(page.backlinks, id: \.slug) { b in
                            Button(b.title) { Task { await model.openKbPage(b.slug) } }.buttonStyle(.note)
                        }
                    }
                }
            }
        }
    }

    private var isAlgo: Bool { page.category == "算法与数据结构" }

    private var summary: String {
        var parts: [String] = []
        if let c = page.category { parts.append(c) }
        parts.append(KbWords.visibility(page.visibility.rawValue))
        if let u = page.updated { parts.append("更新于 \(u)") }
        parts.append("出处 \(page.sources.count) 份")
        return parts.joined(separator: " · ")
    }

    /// 出过的题，带复习状态。状态读的是那一张复习表 —— 知识库里不另记一份「我会不会」
    @ViewBuilder private var questions: some View {
        let fresh = page.embedded.filter { !$0.duplicate }
        VStack(alignment: .leading, spacing: 0) {
            SectionHead(text: "出过的题", count: page.questions.count)
            if page.questions.isEmpty {
                Text("这一页还没出过题。").font(D.small).foregroundStyle(D.quiet).padding(.vertical, 4)
            }
            ForEach(page.questions, id: \.id) { q in
                let (word, owed) = KbWords.review(due: q.due, repetitions: q.repetitions, lastGrade: q.lastGrade)
                LedgerRow(dense: true, leadWidth: 84) {
                    StateWord(text: word, owed: owed)
                } content: {
                    Prose(text: q.content, font: D.small)
                }
                Divider().overlay(D.rule)
            }
            if !fresh.isEmpty {
                HStack(alignment: .firstTextBaseline, spacing: D.group) {
                    Text("页面里写好的面试题有 \(fresh.count) 道还没进题库").font(D.small).foregroundStyle(D.quiet)
                    Spacer(minLength: D.inline)
                    Button("收进题库") { Task { await model.importPageQuestions(page.slug) } }.controlSize(.small)
                }
                .padding(.top, D.inline)
            }
        }
    }

    @ViewBuilder private var sources: some View {
        VStack(alignment: .leading, spacing: D.inline) {
            SectionHead(text: "出处", count: page.sources.count)
            if page.sources.isEmpty {
                Text("这一页没有出处 —— 多半是在外面手写的。").font(D.small).foregroundStyle(D.quiet)
            }
            ForEach(page.sources, id: \.file) { s in
                VStack(alignment: .leading, spacing: 2) {
                    if let id = s.rawId {
                        Button(s.name) { Task { await model.openKbRaw(id) } }.buttonStyle(.plain).font(D.bodyEmph)
                    } else {
                        Text(s.name + "（原件不在了）").font(D.bodyEmph).foregroundStyle(D.quiet)
                    }
                    ForEach(s.quotes, id: \.self) { q in
                        Prose(text: "「\(q)」", font: D.small).foregroundStyle(D.quiet)
                    }
                }
            }
        }
    }
}

// MARK: - 原件

private struct KbRawReader: View {
    @ObservedObject var model: AppModel
    let view: KbRawView

    var body: some View {
        let r = view.raw
        let pending = view.proposals.first { $0.status == "pending" }
        VStack(alignment: .leading, spacing: D.between) {
            VStack(alignment: .leading, spacing: D.inline) {
                Button("← 知识库总览") { model.kbFocus = .overview }.buttonStyle(.note)
                PanelHeader(title: r.name, summary: summary) {
                    let go = Button(model.busy ? "整理中…" : (r.ingestedAt == nil ? "让模型整理" : "再整理一次")) {
                        Task { await model.proposeKb(r.id) }
                    }
                    .disabled(model.busy || pending != nil || model.blocked(.kb_ingest, publicPayload: r.visibility == .public))
                    if r.ingestedAt == nil && pending == nil { go.buttonStyle(.ink) } else { go }
                }
            }
            VStack(alignment: .leading, spacing: D.inline) {
                HStack(spacing: D.inline) {
                    Text("能不能外传").font(D.small).foregroundStyle(D.quiet)
                    Picker("", selection: Binding(
                        get: { KbSetVisibilityArg1(rawValue: r.visibility.rawValue) ?? .private },
                        set: { v in Task { await model.setKbVisibility(r.id, v) } })) {
                        Text("可公开").tag(KbSetVisibilityArg1.public)
                        Text("私有").tag(KbSetVisibilityArg1.private)
                        Text("保密").tag(KbSetVisibilityArg1.nda)
                    }
                    .pickerStyle(.segmented).labelsHidden().frame(width: 220)
                }
                Text("默认私有：只走你允许处理私有内容的接入点或本机模型。公开博客、官方文档可以标成可公开；公司内部资料标成保密，只走本机模型。")
                    .font(D.tiny).foregroundStyle(D.faint)
                    .frame(maxWidth: D.proseWidth, alignment: .leading)
                    .fixedSize(horizontal: false, vertical: true)
                if model.blocked(.kb_ingest, publicPayload: r.visibility == .public) { KbGateNote(model: model, task: .kb_ingest) }
            }
            if let p = pending {
                HStack(spacing: D.group) {
                    StateWord(text: "有一份整理提案等你看", owed: true)
                    Button("看提案") { Task { await model.openProposal(p.id) } }.controlSize(.small)
                }
            }
            if !view.pages.isEmpty {
                VStack(alignment: .leading, spacing: 4) {
                    SectionHead(text: "从它整理出来的页", count: view.pages.count)
                    HStack(spacing: D.group) {
                        ForEach(view.pages, id: \.slug) { p in
                            Button(p.title) { Task { await model.openKbPage(p.slug) } }.buttonStyle(.note)
                        }
                    }
                }
            }
            VStack(alignment: .leading, spacing: 4) {
                SectionHead(text: "原文")
                // 原件就是原件：等宽、原样，不渲染 —— 它是出处，不是读物
                Text(verbatim: view.text)
                    .font(D.verbatimSmall)
                    .textSelection(.enabled)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(D.group)
                    .background(D.sunken)
                    .clipShape(RoundedRectangle(cornerRadius: 6))
                if view.truncated {
                    Text("太长，只显示了前面一部分。整理时模型核对引用用的是全文。").font(D.tiny).foregroundStyle(D.faint)
                }
            }
        }
    }

    private var summary: String {
        let r = view.raw
        return "原件 · 收进来于 \(Words.clock(r.addedAt)) · "
            + (r.ingestedAt.map { "整理过（\(Words.clock($0))）" } ?? "还没整理")
            + " · \(Int(r.bytes / 1024) + 1) KB"
    }
}

// MARK: - 文件树（右侧）

private struct KbTree: View {
    @ObservedObject var model: AppModel
    @State private var tab = 0

    /// 正在看原件时文件树停在「原件」那一栏，看页面时停在「页面」—— 不然右边高亮的那一行根本不在眼前
    private func follow(_ f: KbFocus) {
        switch f {
        case .raw: tab = 1
        case .page: tab = 0
        case .overview: break
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: D.inline) {
                Picker("", selection: $tab) {
                    Text("页面 \(model.kb?.pages.count ?? 0)").tag(0)
                    Text("原件 \(model.kb?.raws.count ?? 0)").tag(1)
                }
                .pickerStyle(.segmented).labelsHidden()
                Button { Task { await model.uploadKb() } } label: { Image(systemName: "plus") }
                    .buttonStyle(.icon).help("上传资料")
            }
            .padding(.horizontal, D.group).padding(.vertical, D.group)
            Divider().overlay(D.rule)
            ScrollView {
                VStack(alignment: .leading, spacing: 2) {
                    row("总览", selected: model.kbFocus == .overview) { model.kbFocus = .overview }
                        .padding(.bottom, 6)
                    if tab == 0 { pages } else { raws }
                }
                .padding(.horizontal, D.inline).padding(.vertical, D.inline)
            }
        }
        .background(D.sunken)
        .onAppear { follow(model.kbFocus) }
        .onChange(of: model.kbFocus) { follow($0) }
    }

    /// 按规则文件里的分类顺序排；规则里没有的分类（有人手改过 frontmatter）排在后面，照样列出来
    @ViewBuilder private var pages: some View {
        let kb = model.kb
        let all = kb?.pages ?? []
        let cats = (kb?.categories ?? []).filter { c in all.contains { $0.category == c } }
            + Array(Set(all.compactMap(\.category)).subtracting(kb?.categories ?? [])).sorted()
        if all.isEmpty {
            Text("还没有页面").font(D.small).foregroundStyle(D.faint).padding(.horizontal, D.inline)
        }
        ForEach(cats, id: \.self) { c in
            Text(c).font(D.tiny).foregroundStyle(D.faint)
                .padding(.horizontal, D.inline).padding(.top, 8).padding(.bottom, 2)
            ForEach(all.filter { $0.category == c }, id: \.slug) { p in
                row(p.title, selected: model.kbFocus == .page(p.slug)) { Task { await model.openKbPage(p.slug) } }
            }
        }
        let loose = all.filter { $0.category == nil }
        if !loose.isEmpty {
            Text("未分类").font(D.tiny).foregroundStyle(D.faint)
                .padding(.horizontal, D.inline).padding(.top, 8).padding(.bottom, 2)
            ForEach(loose, id: \.slug) { p in
                row(p.title, selected: model.kbFocus == .page(p.slug)) { Task { await model.openKbPage(p.slug) } }
            }
        }
    }

    @ViewBuilder private var raws: some View {
        let all = model.kb?.raws ?? []
        if all.isEmpty {
            Text("还没有原件").font(D.small).foregroundStyle(D.faint).padding(.horizontal, D.inline)
        }
        ForEach(all, id: \.id) { r in
            row(r.name, selected: model.kbFocus == .raw(r.id),
                note: r.pendingProposal != nil ? ("待看", true) : (r.ingestedAt == nil ? ("没整理", false) : nil)) {
                Task { await model.openKbRaw(r.id) }
            }
        }
    }

    private func row(_ title: String, selected: Bool, note: (String, Bool)? = nil,
                     action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 6) {
                Text(title).font(selected ? D.bodyEmph : D.small)
                    .foregroundStyle(selected ? D.ink : D.quiet)
                    .lineLimit(1).truncationMode(.middle)
                Spacer(minLength: 4)
                if let (t, owed) = note {
                    Text(t).font(D.tiny).foregroundStyle(owed ? D.vermilion : D.faint)
                }
            }
            .padding(.horizontal, D.inline).padding(.vertical, 4)
            .background(RoundedRectangle(cornerRadius: 5).fill(selected ? D.ink.opacity(0.06) : .clear))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
}

// MARK: - 渲染好的 Markdown

/// 一页的阅读视图。块级结构 core 已经拆好（标题、段落、列表、引用、代码），这里只画；
/// 每块里的行内 Markdown（粗体、代码、链接）交给 AttributedString。
///
/// 链接是墨色加下划线，不是系统强调色 —— 这套界面里除了朱没有第二种颜色
struct KbBlocksView: View {
    let blocks: [KbBlock]
    /// 页面第一行常常就是一个和标题同名的一级标题，面板头上已经写过一遍了
    var skipTitle: String?
    var onLink: (URL) -> OpenURLAction.Result

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            ForEach(Array(blocks.enumerated()), id: \.offset) { i, b in
                block(b, first: i == 0)
            }
        }
        .frame(maxWidth: D.proseWidth, alignment: .leading)
        .environment(\.openURL, OpenURLAction(handler: onLink))
        .tint(D.ink)
    }

    @ViewBuilder private func block(_ b: KbBlock, first: Bool) -> some View {
        switch b.kind {
        case .heading:
            if first && (b.level ?? 1) == 1 && String(Self.md(b.text).characters) == skipTitle {
                EmptyView()
            } else {
                Text(Self.md(b.text))
                    .font((b.level ?? 1) <= 2 ? D.sectionTitle : D.bodyEmph)
                    .padding(.top, 6)
            }
        case .para:
            Text(Self.md(b.text)).font(D.body).lineSpacing(4)
                .fixedSize(horizontal: false, vertical: true)
        case .list:
            VStack(alignment: .leading, spacing: 4) {
                ForEach(Array((b.items ?? []).enumerated()), id: \.offset) { i, item in
                    HStack(alignment: .firstTextBaseline, spacing: 6) {
                        Text(b.ordered == true ? "\(i + 1)." : "·").font(D.body).foregroundStyle(D.quiet)
                        Text(Self.md(item)).font(D.body).lineSpacing(3)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
            }
        case .quote:
            HStack(alignment: .top, spacing: 10) {
                Rectangle().fill(D.ink.opacity(0.22)).frame(width: 2)
                Text(Self.md(b.text)).font(D.body).foregroundStyle(D.quiet).lineSpacing(3)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .fixedSize(horizontal: false, vertical: true)
        case .code:
            ScrollView(.horizontal) {
                Text(verbatim: b.text ?? "").font(D.verbatimSmall).textSelection(.enabled).padding(10)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(D.sunken)
            .clipShape(RoundedRectangle(cornerRadius: 6))
        case .rule:
            Divider().overlay(D.rule)
        }
    }

    static func md(_ s: String?) -> AttributedString {
        let src = s ?? ""
        var a = (try? AttributedString(
            markdown: src, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace))) ?? AttributedString(src)
        let links = a.runs.filter { $0.link != nil }.map(\.range)
        for r in links {
            a[r].underlineStyle = .single
            a[r].foregroundColor = D.ink
        }
        return a
    }
}

extension AppModel {
    /// 页面里的链接：cvkb://page/<slug> 在面板里跳，cvkb://raw/<文件> 打开原件，http(s) 交给系统浏览器
    func followKbLink(_ url: URL) -> OpenURLAction.Result {
        guard url.scheme == "cvkb" else { return .systemAction }
        let target = url.path.removingPercentEncoding.map { String($0.drop { $0 == "/" }) } ?? ""
        switch url.host {
        case "page":
            Task { await openKbPage(target) }
        case "raw":
            if let r = kb?.raws.first(where: { $0.file == target }) { Task { await openKbRaw(r.id) } }
            else { toast = "这份原件不在了" }
        default:
            break
        }
        return .handled
    }
}

// MARK: - 整理提案

/// 模型提出的整理方案。**勾哪页写哪页**，一页不勾就什么都不写。
///
/// 默认一页都不勾：和题库扩展同一条规矩 —— 模型产出的东西默认不收，你看过才收。
/// 「全勾上」跳过标了「大幅删减」的那几页：把一页原文删掉一大半的修改，得你单独看过再勾
struct KbProposalSheet: View {
    @ObservedObject var model: AppModel
    let view: KbProposalView
    @State private var picked: Set<String> = []
    @State private var open: Set<String>

    init(model: AppModel, view: KbProposalView) {
        self.model = model
        self.view = view
        // 第一页默认展开：打开提案的第一眼就该看到它到底要写什么，而不是一列标题
        _open = State(initialValue: Set(view.ops.prefix(1).map(\.slug)))
    }

    var body: some View {
        VStack(alignment: .leading, spacing: D.group) {
            HStack(alignment: .firstTextBaseline) {
                Text("整理提案：\(view.rawName ?? "（原件已删）")").font(D.sectionTitle)
                Spacer()
                Button("关闭") { model.kbProposal = nil }
            }
            Text("走 \(view.provider ?? "—") · 内容按\(KbWords.visibility(view.visibility.rawValue))处理 · \(Words.clock(view.createdAt))")
                .font(D.tiny).foregroundStyle(D.faint)
            if let s = view.summary, !s.isEmpty { Prose(text: s, font: D.small) }
            Prose(text: "勾哪页写哪页。新建的看全文，修改的看逐行增删。每一页都带着出自原件的引用，写进去之后在页面底下的「出处」里。",
                  font: D.small).foregroundStyle(D.quiet)
            if view.status != .pending {
                StateWord(text: view.status == .applied ? "这份提案已经写过了" : "这份提案已经放弃了")
            }
            if view.ops.isEmpty {
                Empty(text: "这次没有可以写的页面。下面是没采纳的原因。")
            } else {
                HStack(spacing: D.inline) {
                    Button("全勾上（大幅删减的除外）") { picked = Set(view.ops.filter { !$0.shrinks }.map(\.slug)) }
                        .controlSize(.small)
                    Button("全不勾") { picked = [] }.controlSize(.small)
                    Spacer()
                    Text("勾了 \(picked.count) / \(view.ops.count) 页").font(D.small).foregroundStyle(D.quiet)
                }
            }
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    ForEach(view.ops, id: \.slug) { op in
                        opRow(op)
                        Divider().overlay(D.rule)
                    }
                    if !view.dropped.isEmpty {
                        VStack(alignment: .leading, spacing: 4) {
                            SectionHead(text: "没采纳的", count: view.dropped.count)
                            // 说出来，别让人以为模型只产出了这么几条 —— 被资料里的话指挥着去删页面的，就落在这里
                            ForEach(Array(view.dropped.enumerated()), id: \.offset) { _, d in
                                Prose(text: "\(d.text)：\(d.reason)", font: D.small).foregroundStyle(D.quiet)
                            }
                        }
                        .padding(.top, D.group)
                    }
                }
            }
            HStack(spacing: D.inline) {
                Button(model.busy ? "写入中…" : "写进知识库（\(picked.count) 页）") {
                    Task { _ = await model.applyKb(view.id, view.ops.map(\.slug).filter { picked.contains($0) }) }
                }
                .buttonStyle(.ink)
                .disabled(model.busy || picked.isEmpty || view.status != .pending)
                if view.status == .pending {
                    Button("放弃这份提案") { Task { await model.discardKb(view.id) } }
                }
                Spacer()
            }
        }
        .padding(16)
        .frame(width: 760, height: 680)
        .background(D.paper)
    }

    @ViewBuilder private func opRow(_ op: KbProposalOpView) -> some View {
        HStack(alignment: .top, spacing: D.inline) {
            Toggle("", isOn: Binding(
                get: { picked.contains(op.slug) },
                set: { on in if on { picked.insert(op.slug) } else { picked.remove(op.slug) } }))
                .labelsHidden().toggleStyle(.paper)
                .disabled(view.status != .pending)
            VStack(alignment: .leading, spacing: 4) {
                HStack(alignment: .firstTextBaseline, spacing: D.inline) {
                    Text(op.action == .create ? "新建" : "修改").font(D.small).foregroundStyle(D.quiet)
                    Text(op.title).font(D.bodyEmph)
                    Text(op.category).font(D.tiny).foregroundStyle(D.faint)
                    if op.shrinks { StateWord(text: "大幅删减", owed: true) }
                    Spacer(minLength: D.inline)
                    Disclosure(open: open.contains(op.slug)) {
                        if open.contains(op.slug) { open.remove(op.slug) } else { open.insert(op.slug) }
                    }
                }
                if !op.reason.isEmpty { Prose(text: op.reason, font: D.tiny).foregroundStyle(D.faint) }
                Prose(text: "依据：" + op.quotes.prefix(2).map { "「\($0)」" }.joined(separator: " ")
                      + (op.quotes.count > 2 ? " 等 \(op.quotes.count) 条" : ""),
                      font: D.tiny).foregroundStyle(D.quiet)
                if !op.missingLinks.isEmpty {
                    Text("链到了还没有的页：" + op.missingLinks.joined(separator: "、")).font(D.tiny).foregroundStyle(D.faint)
                }
                if open.contains(op.slug) { KbDiffView(lines: op.diff) }
            }
        }
        .padding(.vertical, 6)
    }
}

/// 逐行差异。增的是墨色、底下一层淡纸；删的是灰字加删除线 —— 不用红绿：
/// 这套界面里除了朱没有别的颜色，而朱留给「你还欠一个判断」
struct KbDiffView: View {
    let lines: [DiffLine]

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(Array(lines.enumerated()), id: \.offset) { _, l in
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Text(symbol(l.op)).font(D.verbatimSmall).foregroundStyle(D.quiet).frame(width: 12)
                    Text(verbatim: l.text.isEmpty ? " " : l.text)
                        .font(D.verbatimSmall)
                        .strikethrough(l.op == .del)
                        .italic(l.op == .gap)
                        .foregroundStyle(l.op == .add ? D.ink : (l.op == .same ? D.quiet : D.faint))
                        .fixedSize(horizontal: false, vertical: true)
                    Spacer(minLength: 0)
                }
                .padding(.horizontal, 6).padding(.vertical, 1)
                .background(l.op == .add ? D.ink.opacity(0.05) : .clear)
            }
        }
        .padding(.vertical, 4)
        .background(D.sunken)
        .clipShape(RoundedRectangle(cornerRadius: 6))
    }

    private func symbol(_ op: DiffLine_op) -> String {
        switch op {
        case .add: return "+"
        case .del: return "−"
        case .gap: return "⋯"
        case .same: return " "
        }
    }
}
