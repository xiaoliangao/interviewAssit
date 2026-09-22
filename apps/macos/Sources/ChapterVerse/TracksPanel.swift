import SwiftUI

/// 技术学习路线。
///
/// 和「八股 / 算法」两个提纲的分工：提纲是横切的考点清单，路线是纵向的一条路 ——
/// 你不会按「计算机网络 → 操作系统」的顺序学 Go。
///
/// 这一页上只有三样东西，每一样都刻意不是别的：
///
/// - **要点**：这一段要搞明白的事。点一下进题库变成一道八股题
/// - **推荐阅读**：链接。内容不进这个仓库 —— 那些站点有版权，抄进来既违规
///   又会立刻过时，链接过去反而永远是最新的
/// - **代码练习**：附带「做完之后该能答上来的追问」。那几条追问才是重点 ——
///   面试问的从来不是你写没写过，是你为什么这么写
struct TracksView: View {
    @ObservedObject var model: AppModel
    @State private var pick: String?
    @State private var designing = false
    @State private var confirmDelete = false

    private static let diff = ["easy": "简单", "medium": "中等", "hard": "困难"]

    private var current: TrackView? {
        guard let list = model.tracks, !list.isEmpty else { return nil }
        return list.first { $0.id == pick } ?? list[0]
    }

    var body: some View {
        VStack(alignment: .leading, spacing: D.between) {
            if model.tracks == nil {
                Empty(text: "读取中…")
            } else if let cur = current {
                picker
                head(cur)
                ForEach(cur.stages, id: \.stageId) { s in
                    stage(cur, s)
                    Divider().overlay(D.rule)
                }
                // 这些练习的来源写的是 track:…，不是面经
                Text("代码练习是这个工具出的题，不是面经真题。进库后来源里看得出来。")
                    .font(D.tiny).foregroundStyle(D.faint)
            } else {
                Empty(text: "还没有路线。")
                designButton
            }
        }
        .sheet(isPresented: $designing) {
            DesignTrackSheet(model: model) { designing = false }
        }
    }

    // MARK: 选哪条

    @ViewBuilder private var picker: some View {
        HStack(spacing: D.inline) {
            // 勾过的技术栈排前面并标出来，但没勾的不隐藏 ——
            // 「我该不该学 Go」本身常常就是你打开这一页的原因
            ForEach(model.tracks ?? [], id: \.id) { t in
                Button {
                    pick = t.id
                } label: {
                    HStack(spacing: 4) {
                        Text(t.label + (t.mine ? " ✓" : ""))
                            .font(current?.id == t.id ? D.bodyEmph : D.body)
                        if t.due > 0 {
                            Text("\(Int(t.due))").font(D.tiny).monospacedDigit()
                                .foregroundStyle(D.vermilion)
                        }
                    }
                }
                .buttonStyle(.plain)
                .foregroundStyle(current?.id == t.id ? D.ink : D.quiet)
            }
            Spacer()
            designButton
        }
    }

    private var designButton: some View {
        Button("从 Markdown 设计一条") { designing = true }
            .controlSize(.small)
            .help("拿你自己的一份 Markdown 笔记，让模型排出学习顺序")
    }

    @ViewBuilder private func head(_ cur: TrackView) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            if cur.custom {
                HStack(spacing: D.inline) {
                    Text("这条是从你的 Markdown 设计出来的。")
                        .font(D.small).foregroundStyle(D.quiet)
                    Button("删掉这条路线") { confirmDelete = true }.controlSize(.small)
                }
                .confirmationDialog("删掉「\(cur.label)」这条路线？",
                                    isPresented: $confirmDelete, titleVisibility: .visible) {
                    Button("删掉", role: .destructive) {
                        pick = nil
                        Task { await model.removeTrack(cur.id) }
                    }
                    Button("取消", role: .cancel) {}
                } message: {
                    Text("已经加进题库的题不会跟着删。")
                }
            }
            Prose(text: cur.note, font: D.small).foregroundStyle(D.quiet)
            if cur.inLibrary > 0 {
                Text("题库里这条路线下有 \(Int(cur.inLibrary)) 题"
                     + (cur.due > 0 ? "，今天到期 \(Int(cur.due))" : "") + "。")
                    .font(D.small).foregroundStyle(D.quiet)
            } else {
                Text("这条路线你还一道题都没有。")
                    .font(D.small).foregroundStyle(D.vermilion)
            }
        }
    }

    // MARK: 一段

    @ViewBuilder private func stage(_ cur: TrackView, _ s: TrackView_stagesItem) -> some View {
        VStack(alignment: .leading, spacing: D.group) {
            HStack(alignment: .firstTextBaseline, spacing: D.group) {
                Text(s.title).font(D.sectionTitle)
                if s.due > 0 { StateWord(text: "到期 \(Int(s.due))", owed: true) }
                if s.weak > 0 { StateWord(text: "没答上来过 \(Int(s.weak))", owed: true) }
                Spacer(minLength: D.inline)
                Text(s.inLibrary == 0
                     ? "题库里还没有这一段"
                     : "题库 \(Int(s.inLibrary)) 题（练习 \(Int(s.coding))）")
                    .font(D.tiny).foregroundStyle(D.faint)
                if s.inLibrary > 0 {
                    Button("练这段") {
                        Task {
                            await model.startPractice(
                                topic: s.topic, label: "\(s.topic) 这一段", as: .coding)
                        }
                    }
                    .controlSize(.small)
                }
            }

            if !s.pointList.isEmpty {
                VStack(alignment: .leading, spacing: 2) {
                    Text("要搞明白的事").font(D.small).foregroundStyle(D.quiet)
                    ForEach(s.pointList.indices, id: \.self) { i in
                        // 按钮紧跟在这一条后面，不右对齐成一列 —— 七个按钮排成
                        // 一竖排会看着像是这一段的操作，而它们是逐条的
                        HStack(alignment: .firstTextBaseline, spacing: D.inline) {
                            Text("· " + s.pointList[i]).font(D.small)
                                .fixedSize(horizontal: false, vertical: true)
                            Button("进题库") {
                                Task { await model.addTrackPoint(cur.id, s.stageId, i) }
                            }
                            .controlSize(.small)
                            .help("加进题库当八股题。这是提纲条目，不是面经原题")
                            Spacer(minLength: 0)
                        }
                    }
                }
            }

            if !s.reading.isEmpty {
                VStack(alignment: .leading, spacing: 2) {
                    Text("推荐阅读　（第三方站点，内容不在本机）")
                        .font(D.small).foregroundStyle(D.quiet)
                    ForEach(s.reading, id: \.url) { r in
                        // 不用 .link 的系统蓝：这个界面只有墨色和朱，
                        // 而朱是留给「还欠一个判断」的。链接用下划线表示可点
                        Button { model.openLink(r.url) } label: {
                            Text("\(r.site) · \(r.title)").font(D.small).underline()
                        }
                        .buttonStyle(.plain).foregroundStyle(D.ink)
                    }
                }
            }

            if !s.exerciseList.isEmpty {
                VStack(alignment: .leading, spacing: D.inline) {
                    Text("代码练习").font(D.small).foregroundStyle(D.quiet)
                    ForEach(s.exerciseList, id: \.id) { ex in
                        let added = s.addedExercises.contains(ex.id)
                        VStack(alignment: .leading, spacing: 4) {
                            HStack(alignment: .firstTextBaseline, spacing: D.inline) {
                                Text(Self.diff[ex.difficulty.rawValue] ?? ex.difficulty.rawValue)
                                    .font(D.small).foregroundStyle(D.quiet).frame(width: 36, alignment: .leading)
                                Prose(text: ex.task, font: D.small)
                                Spacer(minLength: D.inline)
                                Button(added ? "已在题库" : "加进题库") {
                                    Task { await model.addTrackExercise(cur.id, s.stageId, ex.id) }
                                }
                                .controlSize(.small).disabled(added)
                            }
                            // 追问才是重点 —— 面试问的不是你写没写过
                            Text("做完要能答上来：").font(D.tiny).foregroundStyle(D.faint)
                            ForEach(ex.checks, id: \.self) { c in
                                Prose(text: "· " + c, font: D.tiny).foregroundStyle(D.faint)
                            }
                        }
                        .padding(.vertical, 4)
                    }
                }
            }
        }
    }
}

/// 从一份 Markdown 笔记设计一条学习路线。
///
/// 这一步确实需要判断，所以交给模型：同一份 Redis 笔记「该按什么顺序学、
/// 哪一段是分水岭」没有写在文件里。
///
/// 但**阅读链接只能从你这份文件里已经出现过的 URL 里挑**。模型编一个
/// 看起来很像的文档地址，是这类任务最常见也最难发现的错误 —— 地址能打开、
/// 内容却是另一回事，或者干脆 404。所以界面上要把丢掉了什么报出来。
struct DesignTrackSheet: View {
    @ObservedObject var model: AppModel
    var onClose: () -> Void

    @State private var file: String?
    @State private var id = ""
    @State private var label = ""
    @State private var stack = ""
    @State private var result: TracksDesignMdResult?

    var body: some View {
        VStack(alignment: .leading, spacing: D.group) {
            HStack {
                Text("从 Markdown 设计学习路线").font(D.sectionTitle)
                Spacer()
                Button("关闭") { onClose() }
            }

            if let r = result {
                VStack(alignment: .leading, spacing: D.inline) {
                    SectionHead(text: "设计好了：\(r.label)")
                    Text("分成 \(Int(r.stages)) 段，带 \(Int(r.readings)) 条阅读链接。由 \(r.provider) 排的顺序。")
                        .font(D.body)
                    if !r.dropped.isEmpty {
                        Text("丢掉了这些，因为它们不在你的文件里：")
                            .font(D.small).foregroundStyle(D.quiet)
                        ForEach(r.dropped.indices, id: \.self) { i in
                            Prose(text: "· \(r.dropped[i].reason)　\(r.dropped[i].text)", font: D.tiny)
                                .foregroundStyle(D.faint)
                        }
                    }
                    Prose(text: "阅读链接只从你这份文件里出现过的地址里挑。模型没法在这里编一个看起来很像的地址 —— 那种错误能打开、内容却是另一回事。",
                          font: D.tiny).foregroundStyle(D.faint)
                    Button("看看这条路线") { onClose() }.buttonStyle(.borderedProminent)
                }
            } else {
                HStack(spacing: D.inline) {
                    Button(file == nil ? "选一份 Markdown 笔记" : "换一份文件") {
                        Task {
                            // 和导题库共用同一份「刚选的文件」：选文件、读、解析
                            // 都在 sidecar 那边完成
                            if let r = await model.pickMarkdown() { file = r.file }
                        }
                    }
                    .disabled(model.busy)
                    if let f = file {
                        Text((f as NSString).lastPathComponent)
                            .font(D.small).foregroundStyle(D.quiet)
                    }
                }

                if file != nil {
                    HStack(spacing: D.inline) {
                        TextField("路线 id *（如 redis）", text: $id)
                            .textFieldStyle(.roundedBorder).frame(width: 150)
                        TextField("显示名 *（如 Redis）", text: $label)
                            .textFieldStyle(.roundedBorder).frame(width: 170)
                        TextField("技术栈词（可留空，如 redis, 缓存）", text: $stack)
                            .textFieldStyle(.roundedBorder)
                    }
                    Text("技术栈词对上你求职意向里勾的，这条路线就会排到前面去。")
                        .font(D.tiny).foregroundStyle(D.faint)
                    Button(model.busy ? "设计中…（要调模型，慢一点）" : "设计") {
                        Task {
                            result = await model.designTrack(
                                id: id.trimmingCharacters(in: .whitespaces),
                                label: label.trimmingCharacters(in: .whitespaces),
                                stackTerms: stack
                                    .split(whereSeparator: { ",，、 ".contains($0) })
                                    .map(String.init))
                        }
                    }
                    .buttonStyle(.borderedProminent)
                    .disabled(model.busy || id.trimmingCharacters(in: .whitespaces).isEmpty
                              || label.trimmingCharacters(in: .whitespaces).isEmpty)
                }
            }
            Spacer(minLength: 0)
        }
        .padding(16)
        .frame(width: 620, height: 420)
    }
}
