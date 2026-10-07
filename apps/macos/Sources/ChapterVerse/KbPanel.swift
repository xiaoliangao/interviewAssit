import SwiftUI

extension KbProposalView: Identifiable {}

/// 知识库面板里正在看的那一样
enum KbFocus: Equatable {
    case overview
    case page(String)
    case raw(String)
    /// 根上的规则 / 目录 / 日志文件
    case meta(String)
    /// 文件夹里的一张图片（相对知识库根的路径）
    case image(String)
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
            // 返回钉在顶上：长页面读到底不用再滑回去找它。它占的就是标题栏那一带（本来空着），正文的位置不变 ——
            // 挂成滚动区的 safeAreaInset 会在标题栏底下再让一截，返回钮和标题之间空出一大块。
            // 外层量标题栏多高、里层从窗口上沿排，和内置浏览器的工具条同一个做法（量的那层必须在外面）
            GeometryReader { outer in
                let band = outer.safeAreaInsets.top
                let bar = max(band, 40)
                let back = model.kbFocus != .overview
                ZStack(alignment: .top) {
                    ScrollViewReader { proxy in
                        ScrollView {
                            VStack(spacing: 0) {
                                Color.clear.frame(height: back ? bar : band).id(Self.top)
                                reader.panelSurface()
                            }
                        }
                        // 换一样看就从头读：不然点了页面里的链接，落在新一页的半中间
                        .onChange(of: model.kbFocus) { _ in proxy.scrollTo(Self.top, anchor: .top) }
                    }
                    if back { backBar.frame(height: bar) }
                }
                .ignoresSafeArea(.container, edges: .top)
            }
            .frame(maxWidth: .infinity)
            // 通到窗口上沿：标题栏是透明的，竖线停在半空会让顶上那一截看着像少画了一笔
            Divider().overlay(D.rule).ignoresSafeArea(.container, edges: .top)
            KbTree(model: model).frame(width: 260)
        }
        .background(D.paper)
        .paperSheet(item: $model.kbProposal) { v in KbProposalSheet(model: model, view: v) }
        // 文件夹是真源：你在别的工具里改了页面、往文件夹里放了笔记，回到这一页就该看到
        .task { await model.loadKb() }
        .onReceive(NotificationCenter.default.publisher(for: NSApplication.didBecomeActiveNotification)) { _ in
            Task { await model.loadKb() }
        }
    }

    private static let top = "kb-reader-top"

    private var backBar: some View {
        VStack(spacing: 0) {
            HStack {
                Button("‹ 返回") { Task { await model.kbGoBack() } }
                    .keyboardShortcut("[", modifiers: .command)
                Spacer()
            }
            .frame(maxWidth: D.column, maxHeight: .infinity, alignment: .leading)
            .padding(.horizontal, D.page)
            .frame(maxWidth: .infinity, alignment: .center)
            Divider().overlay(D.rule)
        }
        // 正文从它底下滚过去：标题栏那一带本来是透明的，不垫底就看得见字从按钮后面穿过
        .background(D.paper)
    }

    @ViewBuilder private var reader: some View {
        switch model.kbFocus {
        case .overview:
            KbOverviewView(model: model)
        case .page(let slug):
            if let p = model.kbPage, p.slug == slug { KbPageReader(model: model, page: p) }
            else { Empty(text: "正在读取…") }
        case .raw(let id):
            if let r = model.kbRaw, r.raw.id == id { KbRawReader(model: model, view: r) }
            else { Empty(text: "正在读取…") }
        case .meta(let name):
            if let m = model.kbMeta, m.name == name { KbMetaReader(model: model, view: m) }
            else { Empty(text: "正在读取…") }
        case .image(let rel):
            KbImageReader(model: model, rel: rel)
        }
    }
}

// MARK: - 总览

private struct KbOverviewView: View {
    @ObservedObject var model: AppModel
    @State private var question = ""

    var body: some View {
        VStack(alignment: .leading, spacing: D.between) {
            PanelHeader(title: "知识库", summary: summary) {
                if model.kb?.ready == true {
                    let upload = Button("上传资料…") { Task { await model.uploadKb() } }
                    // 还是空的时候它是这一页唯一该点的东西
                    if model.kb?.pages.isEmpty == true && model.kb?.raws.isEmpty == true { upload.buttonStyle(.ink) } else { upload }
                }
            }
            if let kb = model.kb {
                if kb.folder.missing { missing(kb.folder) }
                else if !kb.ready { intro }
                else {
                    folderLine(kb.folder)
                    content(kb)
                }
            } else {
                Empty(text: "正在读取…")
            }
        }
    }

    private var summary: String {
        guard let kb = model.kb, kb.ready else { return "选择一个文件夹，由 AI 把笔记整理成知识页面" }
        return "\(kb.pages.count) 页 · \(kb.raws.count) 份资料 · \(kb.categories.count) 个分类"
    }

    /// 用的是哪个文件夹。只写名字（界面上不出现路径），要看在哪点「在访达中显示」
    @ViewBuilder private func folderLine(_ f: KbFolderInfo) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(alignment: .firstTextBaseline, spacing: D.inline) {
                Text("文件夹").font(D.small).foregroundStyle(D.quiet)
                Text(f.custom ? f.name : "默认位置").font(D.bodyEmph)
                Button("在访达中显示") { Task { await model.revealKbFolder() } }.buttonStyle(.note)
                Button("更换…") { Task { await model.chooseKbFolder() } }.buttonStyle(.note).disabled(model.busy)
            }
            Text(f.custom ? "App 直接读写这个文件夹，不复制。它不在 App 的备份里。" : "在 App 的数据目录里，随备份保存。")
                .font(D.tiny).foregroundStyle(D.faint)
            if model.kb?.truncated == true {
                Text("文件夹里的文件太多，只读取了前 3000 个。").font(D.tiny).foregroundStyle(D.faint)
            }
        }
    }

    @ViewBuilder private var intro: some View {
        VStack(alignment: .leading, spacing: D.group) {
            Prose(text: "选择一个本机文件夹作为知识库。文件夹里已有的 Markdown 和文本笔记作为资料读取，不复制、不修改；AI 整理出的页面也写进这个文件夹。")
            Prose(text: "空文件夹会按 llm-wiki 模板初始化：资料、页面、整理规则、目录和日志。整理规则同样可供 Claude Code、Codex 读取。",
                  font: D.small).foregroundStyle(D.quiet)
            VStack(alignment: .leading, spacing: D.inline) {
                Button("选择文件夹…") { Task { await model.chooseKbFolder() } }.buttonStyle(.ink).disabled(model.busy)
                Button("使用默认位置") { Task { await model.useDefaultKbFolder() } }.disabled(model.busy)
            }
            KbGateNote(model: model, task: .kb_ingest)
        }
    }

    @ViewBuilder private func missing(_ f: KbFolderInfo) -> some View {
        VStack(alignment: .leading, spacing: D.group) {
            Prose(text: "找不到知识库文件夹「\(f.name)」。它可能被移动、改名，或所在的磁盘没有连接。")
            VStack(alignment: .leading, spacing: D.inline) {
                Button("重新选择…") { Task { await model.chooseKbFolder() } }.buttonStyle(.ink).disabled(model.busy)
                Button("使用默认位置") { Task { await model.useDefaultKbFolder() } }.disabled(model.busy)
            }
        }
    }

    /// 提问：只用知识库里的页面回答，引用都核对过是页面原文。回答不落盘，「存进知识库…」出一份整理建议
    @ViewBuilder private func ask(_ kb: KbOverview) -> some View {
        let blocked = model.blocked(.kb_query)
        VStack(alignment: .leading, spacing: D.group) {
            SectionHead(text: "提问")
            HStack(alignment: .firstTextBaseline, spacing: D.inline) {
                TextField("例：TCP 为什么要三次握手？", text: $question)
                    .textFieldStyle(.paper)
                    .onSubmit { if !blocked { Task { await model.askKb(question) } } }
                Button(model.kbAsking ? "正在回答…" : "提问") { Task { await model.askKb(question) } }
                    .disabled(blocked || model.kbAsking || question.trimmingCharacters(in: .whitespaces).isEmpty)
            }
            if blocked { KbGateNote(model: model, task: .kb_query) }
            if let a = model.kbAnswer { answer(a) }
        }
    }

    @ViewBuilder private func answer(_ a: KbAnswer) -> some View {
        VStack(alignment: .leading, spacing: D.group) {
            Text(a.grounded ? "依据 \(a.citations.count) 处页面原文" : "未找到依据，不能存进知识库")
                .font(D.tiny).foregroundStyle(D.faint)
            KbBlocksView(blocks: a.blocks, loadImage: { await model.kbImage($0) }) { url in model.followKbLink(url) }
            if !a.citations.isEmpty {
                VStack(alignment: .leading, spacing: 6) {
                    ForEach(Array(a.citations.enumerated()), id: \.offset) { _, c in
                        VStack(alignment: .leading, spacing: 2) {
                            Prose(text: "「\(c.quote)」", font: D.small).foregroundStyle(D.quiet)
                            Button(c.title) { Task { await model.openKbPage(c.slug) } }.buttonStyle(.note)
                        }
                    }
                }
            }
            HStack(spacing: D.inline) {
                Button("存进知识库…") { Task { await model.saveKbAnswer() } }.disabled(!a.grounded)
                Button("清除") { model.kbAnswer = nil }.buttonStyle(.note)
            }
        }
        .padding(.top, 4)
    }

    @ViewBuilder private func content(_ kb: KbOverview) -> some View {
        let todo = kb.raws.filter { $0.ingestedAt == nil && $0.pendingProposal == nil }
        VStack(alignment: .leading, spacing: D.between) {
            if !kb.pages.isEmpty { ask(kb) }

            if !kb.pending.isEmpty {
                VStack(alignment: .leading, spacing: 0) {
                    SectionHead(text: "待确认的整理建议", count: kb.pending.count)
                    ForEach(kb.pending, id: \.id) { p in
                        LedgerRow(dense: true, leadWidth: 72) {
                            StateWord(text: "待确认", owed: true)
                        } content: {
                            HStack(alignment: .firstTextBaseline, spacing: D.group) {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(p.rawName ?? "（资料已删除）").font(D.bodyEmph)
                                    Text((p.summary ?? "") + " · \(Int(p.ops)) 页").font(D.small).foregroundStyle(D.quiet)
                                }
                                Spacer(minLength: D.inline)
                                Button("查看") { Task { await model.openProposal(p.id) } }.controlSize(.small)
                            }
                        }
                        Divider().overlay(D.rule)
                    }
                }
            }

            if !todo.isEmpty {
                VStack(alignment: .leading, spacing: 0) {
                    SectionHead(text: "待整理的资料", count: todo.count)
                    KbGateNote(model: model, task: .kb_ingest).padding(.vertical, 4)
                    // 选的是笔记文件夹时这里动辄几百份：只列前几份，其余在右边的文件树里
                    ForEach(todo.prefix(8), id: \.id) { r in
                        LedgerRow(dense: true, leadWidth: 72) {
                            Text(KbWords.visibility(r.visibility.rawValue)).font(D.small).foregroundStyle(D.quiet)
                        } content: {
                            HStack(alignment: .firstTextBaseline, spacing: D.group) {
                                Button((r.name as NSString).lastPathComponent) { Task { await model.openKbRaw(r.id) } }
                                    .buttonStyle(.plain).font(D.body)
                                    .help(r.name)
                                Spacer(minLength: D.inline)
                                Button(model.busy ? "正在整理…" : "AI 整理") { Task { await model.proposeKb(r.id) } }
                                    .controlSize(.small)
                                    .disabled(model.busy || model.blocked(.kb_ingest, publicPayload: r.visibility == .public))
                            }
                        }
                        Divider().overlay(D.rule)
                    }
                    if todo.count > 8 {
                        Text("另有 \(todo.count - 8) 份未整理的资料，可在右侧文件树中找到。")
                            .font(D.small).foregroundStyle(D.quiet).padding(.top, 6)
                    }
                }
            }

            if kb.embeddedQuestions > 0 {
                HStack(alignment: .firstTextBaseline, spacing: D.group) {
                    Prose(text: "页面中有 \(Int(kb.embeddedQuestions)) 道面试题尚未加入题库。",
                          font: D.small)
                    Spacer(minLength: D.inline)
                    Button("加入题库") { Task { await model.importPageQuestions(nil) } }.controlSize(.small)
                }
            }

            if kb.pages.isEmpty && kb.pending.isEmpty && todo.isEmpty {
                Empty(text: "暂无页面。上传资料后可使用 AI 整理。")
            }

            lint(kb.lint)

            if !kb.recentLog.isEmpty {
                VStack(alignment: .leading, spacing: 4) {
                    SectionHead(text: "最近活动")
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
        // 体检报的是页面标识（可能带子文件夹），上屏念标题
        let titles = Dictionary((model.kb?.pages ?? []).map { ($0.slug, $0.title) }, uniquingKeysWith: { a, _ in a })
        let name = { (s: String) in titles[s] ?? s }
        if !l.brokenLinks.isEmpty || !l.orphans.isEmpty || !l.noSources.isEmpty {
            VStack(alignment: .leading, spacing: 4) {
                SectionHead(text: "检查")
                if !l.brokenLinks.isEmpty {
                    Prose(text: "链接到不存在的页面：" + l.brokenLinks.prefix(8).map { "\(name($0.from)) → \($0.to)" }.joined(separator: "，")
                          + (l.brokenLinks.count > 8 ? " 等 \(l.brokenLinks.count) 处" : ""),
                          font: D.small).foregroundStyle(D.quiet)
                }
                if !l.orphans.isEmpty {
                    Prose(text: "未被其他页面链接：" + l.orphans.prefix(8).map(name).joined(separator: "、"), font: D.small)
                        .foregroundStyle(D.quiet)
                }
                if !l.noSources.isEmpty {
                    Prose(text: "缺少来源的页面：" + l.noSources.prefix(8).map(name).joined(separator: "、"), font: D.small)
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
                Prose(text: g.message ?? "尚未配置模型服务。", font: D.small).foregroundStyle(D.quiet)
                HStack(spacing: D.inline) {
                    Button("前往设置") { model.jumpTo = .settings }.buttonStyle(.note)
                    // 没模型照样能用的那几件事，说出来 —— 不然这一页看着像整个坏了
                    Text(task == .kb_ingest ? "未配置模型时，仍可上传、浏览资料，并将页面中的题目加入题库。"
                         : "未配置模型时，仍可练习题库和手动添加题目。")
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
                PanelHeader(title: page.title, summary: summary) {
                    Button("生成题目") {
                        Task {
                            await model.quizFromKb(kind: isAlgo ? .algorithm : .concept, count: 3, slugs: [page.slug])
                            if model.quiz != nil { model.jumpTo = .practice }
                        }
                    }
                    .disabled(model.busy || model.blocked(.kb_quiz, publicPayload: page.visibility == .public))
                    // 灰着的按钮要说为什么灰 —— 每一页都摆一段「缺什么」太吵，挂在悬停上
                    .help(model.gate(.kb_quiz).flatMap { $0.ok ? nil : $0.message } ?? "根据本页生成 3 道题")
                }
                if let s = page.summary { Prose(text: s, font: D.small).foregroundStyle(D.quiet) }
            }
            KbBlocksView(blocks: page.blocks, skipTitle: page.title, loadImage: { await model.kbImage($0) }) { url in model.followKbLink(url) }
            questions
            if !page.interview.isEmpty {
                VStack(alignment: .leading, spacing: 4) {
                    SectionHead(text: "面试中的提问", count: page.interview.count)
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
                    SectionHead(text: "反向链接", count: page.backlinks.count)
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
        parts.append("来源 \(page.sources.count) 份")
        return parts.joined(separator: " · ")
    }

    /// 出过的题，带复习状态。状态读的是那一张复习表 —— 知识库里不另记一份「我会不会」
    @ViewBuilder private var questions: some View {
        let fresh = page.embedded.filter { !$0.duplicate }
        VStack(alignment: .leading, spacing: 0) {
            SectionHead(text: "相关题目", count: page.questions.count)
            if page.questions.isEmpty {
                Text("暂无题目。").font(D.small).foregroundStyle(D.quiet).padding(.vertical, 4)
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
                    Text("页面中有 \(fresh.count) 道面试题尚未加入题库").font(D.small).foregroundStyle(D.quiet)
                    Spacer(minLength: D.inline)
                    Button("加入题库") { Task { await model.importPageQuestions(page.slug) } }.controlSize(.small)
                }
                .padding(.top, D.inline)
            }
        }
    }

    @ViewBuilder private var sources: some View {
        VStack(alignment: .leading, spacing: D.inline) {
            SectionHead(text: "来源", count: page.sources.count)
            if page.sources.isEmpty {
                Text("暂无来源。").font(D.small).foregroundStyle(D.quiet)
            }
            ForEach(page.sources, id: \.file) { s in
                VStack(alignment: .leading, spacing: 2) {
                    if let id = s.rawId {
                        Button(s.name) { Task { await model.openKbRaw(id) } }.buttonStyle(.plain).font(D.bodyEmph)
                    } else {
                        Text(s.name + "（资料已删除）").font(D.bodyEmph).foregroundStyle(D.quiet)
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
    /// Markdown 资料默认看预览；出处核对要看的是原文，切过去一下就是
    @State private var source = false

    var body: some View {
        let r = view.raw
        let pending = view.proposals.first { $0.status == "pending" }
        VStack(alignment: .leading, spacing: D.between) {
            VStack(alignment: .leading, spacing: D.inline) {
                PanelHeader(title: (r.name as NSString).lastPathComponent, summary: summary) {
                    let go = Button(model.busy ? "正在整理…" : (r.ingestedAt == nil ? "AI 整理" : "重新整理")) {
                        Task { await model.proposeKb(r.id) }
                    }
                    .disabled(model.busy || pending != nil || model.blocked(.kb_ingest, publicPayload: r.visibility == .public))
                    if r.ingestedAt == nil && pending == nil { go.buttonStyle(.ink) } else { go }
                }
            }
            VStack(alignment: .leading, spacing: D.inline) {
                HStack(spacing: D.inline) {
                    Text("可见范围").font(D.small).foregroundStyle(D.quiet)
                    Picker("", selection: Binding(
                        get: { KbSetVisibilityArg1(rawValue: r.visibility.rawValue) ?? .private },
                        set: { v in Task { await model.setKbVisibility(r.id, v) } })) {
                        Text("公开").tag(KbSetVisibilityArg1.public)
                        Text("私有").tag(KbSetVisibilityArg1.private)
                        Text("保密").tag(KbSetVisibilityArg1.nda)
                    }
                    .pickerStyle(.segmented).labelsHidden().frame(width: 220)
                }
                Text("默认为私有，仅发送给允许私有内容的模型服务。公开博客、官方文档可设为公开；公司内部资料请设为保密，仅使用本地模型。")
                    .font(D.tiny).foregroundStyle(D.faint)
                    .frame(maxWidth: D.proseWidth, alignment: .leading)
                    .fixedSize(horizontal: false, vertical: true)
                if model.blocked(.kb_ingest, publicPayload: r.visibility == .public) { KbGateNote(model: model, task: .kb_ingest) }
            }
            if let p = pending {
                HStack(spacing: D.group) {
                    StateWord(text: "有待确认的整理建议", owed: true)
                    Button("查看") { Task { await model.openProposal(p.id) } }.controlSize(.small)
                }
            }
            if !view.pages.isEmpty {
                VStack(alignment: .leading, spacing: 4) {
                    SectionHead(text: "生成的页面", count: view.pages.count)
                    HStack(spacing: D.group) {
                        ForEach(view.pages, id: \.slug) { p in
                            Button(p.title) { Task { await model.openKbPage(p.slug) } }.buttonStyle(.note)
                        }
                    }
                }
            }
            VStack(alignment: .leading, spacing: D.group) {
                if let blocks = view.blocks {
                    Picker("", selection: $source) {
                        Text("预览").tag(false)
                        Text("原文").tag(true)
                    }
                    .pickerStyle(.segmented).labelsHidden().frame(width: 140)
                    if source { verbatim } else {
                        KbBlocksView(blocks: blocks, loadImage: { await model.kbImage($0) }) { url in model.followKbLink(url) }
                    }
                } else {
                    SectionHead(text: "原文")
                    verbatim
                }
                if view.truncated {
                    Text("内容较长，仅显示开头部分。").font(D.tiny).foregroundStyle(D.faint)
                }
            }
        }
    }

    /// 原文：等宽、原样。页面「出处」里引的句子要和这里一字不差
    private var verbatim: some View {
        Text(verbatim: view.text)
            .font(D.verbatimSmall)
            .textSelection(.enabled)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(D.group)
            .background(D.sunken)
            .clipShape(RoundedRectangle(cornerRadius: 6))
    }

    /// 上传的资料在 raw/ 里，说什么时候传的；文件夹里原有的笔记说它在哪个子文件夹（标题只写文件名）
    private var summary: String {
        let r = view.raw
        let dir = (r.file as NSString).deletingLastPathComponent
        let origin = r.file.hasPrefix("raw/") && !dir.contains("/") ? "上传于 \(Words.clock(r.addedAt))" : (dir.isEmpty ? "文件夹根目录" : dir)
        return "资料 · \(origin) · "
            + (r.ingestedAt.map { "已整理（\(Words.clock($0))）" } ?? "未整理")
            + " · \(Int(r.bytes / 1024) + 1) KB"
    }
}

// MARK: - 文件树（右侧）

private struct KbTree: View {
    @ObservedObject var model: AppModel
    @State private var query = ""

    /// 正在看的那一项在树上的路径
    private var focusPath: String? {
        switch model.kbFocus {
        case .page(let slug): return "wiki/\(slug).md"
        case .raw(let id): return model.kb?.tree.first { $0.rawId == id }?.path
        case .meta(let name): return name
        case .image(let rel): return rel
        case .overview: return nil
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: D.inline) {
                TextField("筛选", text: $query).textFieldStyle(.paper)
                Button { model.collapseKbTree() } label: { Image(systemName: "rectangle.compress.vertical") }
                    .buttonStyle(.icon).help("全部折叠")
                    .disabled(!model.kbTreeHasOpen)
                // 还没选文件夹时不让传：传了就等于替人选了默认位置
                Button { Task { await model.uploadKb() } } label: { Image(systemName: "plus") }
                    .buttonStyle(.icon).help("上传资料")
                    .disabled(model.kb?.ready != true)
            }
            .padding(.horizontal, D.group).padding(.vertical, D.group)
            Divider().overlay(D.rule)
            ScrollViewReader { proxy in
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 1) {
                        row(name: "总览", depth: 0, selected: model.kbFocus == .overview) { model.kbFocus = .overview }
                            .padding(.bottom, 6)
                        let tree = model.kb?.tree ?? []
                        if tree.isEmpty {
                            Text("暂无文件").font(D.small).foregroundStyle(D.faint).padding(.horizontal, D.inline)
                        } else if query.trimmingCharacters(in: .whitespaces).isEmpty {
                            ForEach(visible(tree), id: \.path) { r in node(r) }
                        } else {
                            let hits = matches(tree)
                            if hits.isEmpty {
                                Text("没有匹配的文件").font(D.small).foregroundStyle(D.faint).padding(.horizontal, D.inline)
                            }
                            ForEach(hits, id: \.path) { r in node(r, flat: true) }
                        }
                    }
                    .padding(.horizontal, D.inline).padding(.vertical, D.inline)
                }
                .onChange(of: model.kbFocus) { _ in
                    guard let p = focusPath else { return }
                    model.revealInKbTree(p)
                    withAnimation { proxy.scrollTo(p, anchor: .center) }
                }
                // 从别的面板跳进来时焦点已经定了，onChange 不会再响
                .onAppear {
                    guard let p = focusPath else { return }
                    model.revealInKbTree(p)
                    DispatchQueue.main.async { proxy.scrollTo(p, anchor: .center) }
                }
            }
        }
        .background(D.sunken)
    }

    /// 先序摊平的那一列里，跳过收起的文件夹底下的那几支
    private func visible(_ tree: [KbTreeRow]) -> [KbTreeRow] {
        var out: [KbTreeRow] = []
        var hideBelow: Double?
        for r in tree {
            if let h = hideBelow, r.depth > h { continue }
            hideBelow = nil
            out.append(r)
            if r.kind == .dir && !model.kbDirOpen(r.path) { hideBelow = r.depth }
        }
        return out
    }

    /// 筛选：名字或路径里有这几个字的文件，平铺列出来（最多 200 个）
    private func matches(_ tree: [KbTreeRow]) -> [KbTreeRow] {
        let q = query.trimmingCharacters(in: .whitespaces).lowercased()
        return Array(tree.filter { $0.kind != .dir && ($0.name.lowercased().contains(q) || $0.path.lowercased().contains(q)) }.prefix(200))
    }

    @ViewBuilder private func node(_ r: KbTreeRow, flat: Bool = false) -> some View {
        let depth = flat ? 0 : Int(r.depth)
        switch r.kind {
        case .dir:
            let open = model.kbDirOpen(r.path)
            let empty = (r.count ?? 0) == 0
            // 空文件夹也列（照磁盘上的样子），只是没有东西可展开
            row(name: r.name, depth: depth, selected: false, dir: empty ? "folder" : (open ? "chevron.down" : "chevron.right"),
                count: empty ? nil : r.count.map { Int($0) }, note: empty ? "空" : nil, noteOwed: false) {
                if !empty { model.toggleKbDir(r.path) }
            }
            .id(r.path)
        case .page:
            row(name: r.name, depth: depth, selected: model.kbFocus == .page(r.slug ?? ""), help: flat ? r.path : nil) {
                Task { await model.openKbPage(r.slug ?? "") }
            }
            .id(r.path)
        case .raw:
            row(name: r.name, depth: depth, selected: model.kbFocus == .raw(r.rawId ?? ""), quiet: true,
                note: r.pending == true ? "待确认" : nil, help: flat ? r.path : nil) {
                Task { await model.openKbRaw(r.rawId ?? "") }
            }
            .id(r.path)
        case .meta:
            row(name: r.name, depth: depth, selected: model.kbFocus == .meta(r.path), quiet: true) {
                Task { await model.openKbMeta(r.path) }
            }
            .id(r.path)
        case .image:
            row(name: r.name, depth: depth, selected: model.kbFocus == .image(r.path), quiet: true, help: flat ? r.path : nil) {
                model.kbFocus = .image(r.path)
            }
            .id(r.path)
        case .file:
            // App 不显示的文件（drawio、日志…）：交给系统默认的程序打开
            row(name: r.name, depth: depth, selected: false, quiet: true, help: "用默认应用打开") {
                Task { await model.openKbFile(r.path) }
            }
            .id(r.path)
        }
    }

    /// 一行。文件夹前面一个箭头，文件在同一列空着，名字对齐；一级缩进 12
    private func row(name: String, depth: Int, selected: Bool, dir: String? = nil, count: Int? = nil,
                     quiet: Bool = false, note: String? = nil, noteOwed: Bool = true, help: String? = nil,
                     action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 4) {
                if let dir {
                    Image(systemName: dir).font(.system(size: 9, weight: .semibold)).foregroundStyle(D.faint)
                        .frame(width: 12)
                } else if depth > 0 || name != "总览" {
                    Color.clear.frame(width: 12, height: 1)
                }
                Text(name).font(selected ? D.bodyEmph : D.small)
                    .foregroundStyle(selected ? D.ink : (dir != nil ? D.ink : (quiet ? D.quiet : D.ink)))
                    .lineLimit(1).truncationMode(.middle)
                Spacer(minLength: 4)
                if let note { Text(note).font(D.tiny).foregroundStyle(noteOwed ? D.vermilion : D.faint) }
                if let count { Text("\(count)").font(D.tiny).foregroundStyle(D.faint) }
            }
            .padding(.leading, CGFloat(depth) * 12)
            .padding(.horizontal, D.inline).padding(.vertical, 4)
            .background(RoundedRectangle(cornerRadius: 5).fill(selected ? D.ink.opacity(0.06) : .clear))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .help(help ?? "")
    }
}

/// 文件夹里的一张图片
private struct KbImageReader: View {
    @ObservedObject var model: AppModel
    let rel: String

    var body: some View {
        VStack(alignment: .leading, spacing: D.between) {
            VStack(alignment: .leading, spacing: D.inline) {
                PanelHeader(title: (rel as NSString).lastPathComponent,
                            summary: "图片 · " + ((rel as NSString).deletingLastPathComponent)) { EmptyView() }
            }
            KbImageView(src: "cvkb://file/" + (rel.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? rel),
                        alt: "", load: { await model.kbImage($0) })
                .id(rel)
        }
    }
}

/// 规则、目录、日志：只读，和资料一样能切原文
private struct KbMetaReader: View {
    @ObservedObject var model: AppModel
    let view: KbMetaView
    @State private var source = false

    var body: some View {
        VStack(alignment: .leading, spacing: D.between) {
            VStack(alignment: .leading, spacing: D.inline) {
                PanelHeader(title: view.name, summary: Self.role(view.name)) { EmptyView() }
            }
            Picker("", selection: $source) {
                Text("预览").tag(false)
                Text("原文").tag(true)
            }
            .pickerStyle(.segmented).labelsHidden().frame(width: 140)
            if source {
                Text(verbatim: view.text)
                    .font(D.verbatimSmall)
                    .textSelection(.enabled)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(D.group)
                    .background(D.sunken)
                    .clipShape(RoundedRectangle(cornerRadius: 6))
            } else {
                KbBlocksView(blocks: view.blocks, loadImage: { await model.kbImage($0) }) { url in model.followKbLink(url) }
            }
        }
    }

    static func role(_ name: String) -> String {
        switch name {
        case "AGENTS.md", "RULES.md": return "整理规则"
        case "CLAUDE.md": return "整理规则（供 Claude Code 读取）"
        case "index.md": return "目录"
        case "log.md": return "日志"
        default: return ""
        }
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
    /// 本地图片（cvkb://file/…）怎么取。不给就只显示说明文字
    var loadImage: ((String) async -> NSImage?)? = nil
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
                    let m = b.marks.flatMap { i < $0.count ? $0[i] : nil }
                    HStack(alignment: .firstTextBaseline, spacing: 6) {
                        Text(Self.bullet(b, m, i)).font(D.body).foregroundStyle(D.quiet)
                        Text(Self.md(item)).font(D.body).lineSpacing(3)
                            .foregroundStyle(m?.checked == true ? D.quiet : D.ink)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    .padding(.leading, CGFloat(m?.depth ?? 0) * 18)
                }
            }
        case .table:
            KbTableView(header: b.header ?? [], rows: b.rows ?? [], align: b.align ?? [])
        case .image:
            KbImageView(src: b.src ?? "", alt: b.text ?? "", load: loadImage)
        case .quote:
            HStack(alignment: .top, spacing: 10) {
                Rectangle().fill(D.ink.opacity(0.22)).frame(width: 2)
                Text(Self.md(b.text)).font(D.body).foregroundStyle(D.quiet).lineSpacing(3)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .fixedSize(horizontal: false, vertical: true)
        case .code:
            // 横向滚动框不按内容定高：不钉住高度的话，多行代码被压成一行、末尾一个「…」，后面几行全不见
            ScrollView(.horizontal) {
                Text(verbatim: b.text ?? "").font(D.verbatimSmall).textSelection(.enabled).padding(10)
                    .fixedSize()
            }
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(D.sunken)
            .clipShape(RoundedRectangle(cornerRadius: 6))
        case .rule:
            Divider().overlay(D.rule)
        }
    }

    /// 列表项前面那个记号：勾选框、原文的编号（空一行接着编的不从 1 重来）、圆点
    static func bullet(_ b: KbBlock, _ m: KbListMark?, _ i: Int) -> String {
        if let c = m?.checked { return c ? "☑" : "☐" }
        if b.ordered == true { return "\(Int(m?.n ?? Double(i + 1)))." }
        return (m?.depth ?? 0) > 0 ? "◦" : "·"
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

/// 表格。格子宽到 300 就折行；列多了整张表横着滚，不挤窄每一列
private struct KbTableView: View {
    let header: [String]
    let rows: [[String]]
    let align: [KbBlock_alignItem]

    var body: some View {
        ScrollView(.horizontal, showsIndicators: true) {
            Grid(alignment: .topLeading, horizontalSpacing: 0, verticalSpacing: 0) {
                GridRow {
                    ForEach(header.indices, id: \.self) { k in cell(header[k], k).font(D.small.weight(.semibold)) }
                }
                .background(D.sunken)
                ForEach(rows.indices, id: \.self) { r in
                    Divider().overlay(D.rule)
                    GridRow {
                        ForEach(header.indices, id: \.self) { k in cell(k < rows[r].count ? rows[r][k] : "", k).font(D.small) }
                    }
                }
            }
            .overlay(RoundedRectangle(cornerRadius: 4).stroke(D.rule))
            .padding(.bottom, 4)
        }
        // 同代码块：横向滚动框的高度钉在表格本身的高度上
        .fixedSize(horizontal: false, vertical: true)
    }

    private func cell(_ text: String, _ k: Int) -> some View {
        let a = k < align.count ? align[k] : .left
        return Text(KbBlocksView.md(text))
            .lineSpacing(2)
            .multilineTextAlignment(a == .center ? .center : a == .right ? .trailing : .leading)
            .fixedSize(horizontal: false, vertical: true)
            .padding(.horizontal, 8).padding(.vertical, 5)
            .frame(minWidth: 48, maxWidth: 300, alignment: a == .center ? .center : a == .right ? .trailing : .leading)
    }
}

/// 图片：网络图片按地址去取（和任何一个 Markdown 阅读器一样），知识库里的本地图片经 sidecar 取。
/// 取不到就显示说明文字 —— 防盗链、断网、文件挪走了都是这个样子
private struct KbImageView: View {
    let src: String
    let alt: String
    let load: ((String) async -> NSImage?)?
    @State private var local: NSImage?
    @State private var failed = false

    var body: some View {
        Group {
            if src.hasPrefix("https://"), let url = URL(string: src) {
                AsyncImage(url: url) { phase in
                    switch phase {
                    case .success(let img): img.resizable().scaledToFit()
                    case .failure: caption("图片无法加载")
                    default: caption("正在加载图片…")
                    }
                }
            } else if let img = local {
                Image(nsImage: img).resizable().scaledToFit()
            } else {
                caption(failed || load == nil ? "图片无法显示" : "正在加载图片…")
                    .task(id: src) {
                        guard let load else { return }
                        local = await load(src)
                        failed = local == nil
                    }
            }
        }
        .frame(maxWidth: D.proseWidth, alignment: .leading)
        .help(alt)
    }

    private func caption(_ state: String) -> some View {
        Text(alt.isEmpty ? state : "\(state)：\(alt)")
            .font(D.tiny).foregroundStyle(D.faint)
            .padding(.vertical, 6).padding(.horizontal, 8)
            .background(D.sunken)
            .clipShape(RoundedRectangle(cornerRadius: 4))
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
            else { toast = "资料已删除" }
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
                Text("整理建议：\(view.rawName ?? "（资料已删除）")").font(D.sectionTitle)
                Spacer()
                Button("关闭") { model.kbProposal = nil }
            }
            Text("使用 \(view.provider ?? "—") · \(KbWords.visibility(view.visibility.rawValue)) · \(Words.clock(view.createdAt))")
                .font(D.tiny).foregroundStyle(D.faint)
            if let s = view.summary, !s.isEmpty { Prose(text: s, font: D.small) }
            Prose(text: "请勾选要写入的页面。新建页面显示全文，修改页面显示改动。",
                  font: D.small).foregroundStyle(D.quiet)
            if view.status != .pending {
                StateWord(text: view.status == .applied ? "已写入" : "已放弃")
            }
            if view.ops.isEmpty {
                Empty(text: "没有可写入的页面，原因如下。")
            } else {
                HStack(spacing: D.inline) {
                    Button("全选（大幅删减的除外）") { picked = Set(view.ops.filter { !$0.shrinks }.map(\.slug)) }
                        .controlSize(.small)
                    Button("取消全选") { picked = [] }.controlSize(.small)
                    Spacer()
                    Text("已选 \(picked.count) / \(view.ops.count) 页").font(D.small).foregroundStyle(D.quiet)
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
                            SectionHead(text: "未采纳", count: view.dropped.count)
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
                Button(model.busy ? "正在写入…" : "写入知识库（\(picked.count) 页）") {
                    Task { _ = await model.applyKb(view.id, view.ops.map(\.slug).filter { picked.contains($0) }) }
                }
                .buttonStyle(.ink)
                .disabled(model.busy || picked.isEmpty || view.status != .pending)
                if view.status == .pending {
                    Button("放弃") { Task { await model.discardKb(view.id) } }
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
                // 新建页面时模型照规则补的字段（type / mastery / tags …）：写进文件之前摆出来
                if !op.front.isEmpty {
                    Prose(text: "页面属性：" + op.front.map { e in
                        "\(e.key): " + (e.list ? "[\(e.value.joined(separator: ", "))]" : (e.value.first ?? ""))
                    }.joined(separator: " · "), font: D.tiny).foregroundStyle(D.quiet)
                }
                Prose(text: "依据：" + op.quotes.prefix(2).map { "「\($0)」" }.joined(separator: " ")
                      + (op.quotes.count > 2 ? " 等 \(op.quotes.count) 条" : ""),
                      font: D.tiny).foregroundStyle(D.quiet)
                if !op.missingLinks.isEmpty {
                    Text("链接到不存在的页面：" + op.missingLinks.joined(separator: "、")).font(D.tiny).foregroundStyle(D.faint)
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

extension KbAnswer {
    /// `--shot kb.answer` 用的示例。引用指向知识库里第一页（有的话），字是写死的
    static func shotSample(page: KbPageRow?) -> KbAnswer {
        let slug = page?.slug ?? "tcp-handshake"
        let title = page?.title ?? "TCP 三次握手"
        return KbAnswer(
            question: "TCP 为什么要三次握手？",
            answer: "为了防止已失效的连接请求被服务端误收，并让双方确认彼此的收发能力。",
            blocks: [
                KbBlock(kind: .para, text: "为了防止已失效的连接请求被服务端误收，并让双方确认彼此的收发能力。"),
                KbBlock(kind: .list, items: ["第三次握手让服务端确认客户端的接收能力",
                                             "详见 [\(title)](cvkb://page/\(slug.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? slug))"],
                        ordered: false),
            ],
            grounded: true,
            citations: [KbCitation(slug: slug, title: title, quote: "三次握手是为了防止已失效的连接请求报文突然又传到服务端。")],
            dropped: 0,
            pages: [],
            visibility: .private,
            provider: "api:mine", model: "m")
    }
}
