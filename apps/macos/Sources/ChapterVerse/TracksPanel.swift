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
                Empty(text: "正在读取…")
            } else if let cur = current {
                picker
                head(cur)
                ForEach(cur.stages, id: \.stageId) { s in
                    stage(cur, s)
                    Divider().overlay(D.rule)
                }
                // 这些练习的来源写的是 track:…，不是面经
                Text("代码练习为应用提供的题目，不是面试真题。")
                    .font(D.tiny).foregroundStyle(D.faint)
            } else {
                Empty(text: "暂无学习路线。")
                designButton
            }
        }
        .paperSheet(isPresented: $designing) {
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
        Button("从 Markdown 创建…") { designing = true }
            .controlSize(.small)
            .help("根据 Markdown 笔记生成学习路线")
    }

    @ViewBuilder private func head(_ cur: TrackView) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            if cur.custom {
                HStack(spacing: D.inline) {
                    Text("由 Markdown 笔记生成。")
                        .font(D.small).foregroundStyle(D.quiet)
                    Button("删除路线", role: .destructive) { confirmDelete = true }.controlSize(.small)
                }
                .confirmationDialog("删除路线「\(cur.label)」？",
                                    isPresented: $confirmDelete, titleVisibility: .visible) {
                    Button("删除", role: .destructive) {
                        pick = nil
                        Task { await model.removeTrack(cur.id) }
                    }
                    Button("取消", role: .cancel) {}
                } message: {
                    Text("已加入题库的题目会保留。")
                }
            }
            Prose(text: cur.note, font: D.small).foregroundStyle(D.quiet)
            if cur.inLibrary > 0 {
                Text("题库中有 \(Int(cur.inLibrary)) 题"
                     + (cur.due > 0 ? "，今日到期 \(Int(cur.due))" : "") + "。")
                    .font(D.small).foregroundStyle(D.quiet)
            } else {
                Text("该路线暂无题目。")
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
                if s.weak > 0 { StateWord(text: "待加强 \(Int(s.weak))", owed: true) }
                Spacer(minLength: D.inline)
                Text(s.inLibrary == 0
                     ? "暂无题目"
                     : "题库 \(Int(s.inLibrary)) 题（练习 \(Int(s.coding))）")
                    .font(D.tiny).foregroundStyle(D.faint)
                if s.inLibrary > 0 {
                    Button("练习") {
                        Task {
                            await model.startPractice(
                                topic: s.topic, label: s.topic, as: .coding)
                        }
                    }
                    .controlSize(.small)
                }
            }

            if !s.pointList.isEmpty {
                VStack(alignment: .leading, spacing: 2) {
                    Text("学习要点").font(D.small).foregroundStyle(D.quiet)
                    ForEach(s.pointList.indices, id: \.self) { i in
                        // 按钮紧跟在这一条后面，不右对齐成一列 —— 七个按钮排成
                        // 一竖排会看着像是这一段的操作，而它们是逐条的
                        HStack(alignment: .firstTextBaseline, spacing: D.inline) {
                            Text("· " + s.pointList[i]).font(D.small)
                                .fixedSize(horizontal: false, vertical: true)
                            Button("加入题库") {
                                Task { await model.addTrackPoint(cur.id, s.stageId, i) }
                            }
                            .controlSize(.small)
                            .help("作为基础知识题加入题库")
                            Spacer(minLength: 0)
                        }
                    }
                }
            }

            if !s.reading.isEmpty {
                VStack(alignment: .leading, spacing: 2) {
                    Text("推荐阅读（第三方网站）")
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
                                Button(added ? "已在题库" : "加入题库") {
                                    Task { await model.addTrackExercise(cur.id, s.stageId, ex.id) }
                                }
                                .controlSize(.small).disabled(added)
                            }
                            // 追问才是重点 —— 面试问的不是你写没写过
                            Text("完成后应能回答：").font(D.tiny).foregroundStyle(D.faint)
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
                Text("从 Markdown 创建学习路线").font(D.sectionTitle)
                Spacer()
                Button("关闭") { onClose() }
            }

            if let r = result {
                VStack(alignment: .leading, spacing: D.inline) {
                    SectionHead(text: "已创建：\(r.label)")
                    Text("共 \(Int(r.stages)) 个阶段，\(Int(r.readings)) 条阅读链接 · 使用 \(r.provider)")
                        .font(D.body)
                    if !r.dropped.isEmpty {
                        Text("以下内容不在原文件中，已舍弃：")
                            .font(D.small).foregroundStyle(D.quiet)
                        ForEach(r.dropped.indices, id: \.self) { i in
                            Prose(text: "· \(r.dropped[i].reason)　\(r.dropped[i].text)", font: D.tiny)
                                .foregroundStyle(D.faint)
                        }
                    }
                    Prose(text: "阅读链接仅来自原文件中的网址。",
                          font: D.tiny).foregroundStyle(D.faint)
                    Button("查看路线") { onClose() }.buttonStyle(.ink)
                }
            } else {
                HStack(spacing: D.inline) {
                    Button(file == nil ? "选择文件…" : "重新选择…") {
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
                        TextField("路线 ID（必填，例：redis）", text: $id)
                            .textFieldStyle(.paper).frame(width: 150)
                        TextField("名称（必填，例：Redis）", text: $label)
                            .textFieldStyle(.paper).frame(width: 170)
                        TextField("相关技术（选填，例：redis, 缓存）", text: $stack)
                            .textFieldStyle(.paper)
                    }
                    Text("与求职偏好中技术栈匹配的路线会优先显示。")
                        .font(D.tiny).foregroundStyle(D.faint)
                    Button(model.busy ? "正在创建…" : "创建") {
                        Task {
                            result = await model.designTrack(
                                id: id.trimmingCharacters(in: .whitespaces),
                                label: label.trimmingCharacters(in: .whitespaces),
                                stackTerms: stack
                                    .split(whereSeparator: { ",，、 ".contains($0) })
                                    .map(String.init))
                        }
                    }
                    .buttonStyle(.ink)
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
