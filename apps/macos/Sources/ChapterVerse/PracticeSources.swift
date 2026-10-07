import SwiftUI

/// 题源（DESIGN §9.7「从知识库出题」）：知识库里哪些笔记拿来出题、各归哪一块。
///
/// 知识库是用户自己的文件夹，怎么排的都有。core 按路径、标签、标题自动认主题、认笔记里原有的题；
/// 认错了、或者那个文件夹根本不是学习笔记（投资计划、投递记录），在这里**按文件夹**改。
/// 设置记在 App 自己的配置里，知识库文件夹一个字节不动 —— 这一页的字不去解释这一点，只说设置会怎样。
struct PracticeSourcesView: View {
    @ObservedObject var model: AppModel
    /// 展开着的文件夹。nil = 没动过：第一层只有两三个总文件夹（raw/、wiki/）时把它们展开，
    /// 不然要挑的那几个（投资、求职记录）全藏在第二层；再往下不展开 —— 一份八股仓库底下就有几十层
    @State private var opened: Set<String>?

    var body: some View {
        VStack(alignment: .leading, spacing: D.between) {
            if let s = model.practiceSources {
                if !s.ready {
                    VStack(alignment: .leading, spacing: D.inline) {
                        Empty(text: "暂无知识库笔记。")
                        Button("前往知识库") { model.jumpTo = .kb }
                    }
                } else {
                    Prose(text: "题库不足时，今日练习从这些笔记的原有题目中补充。以下设置不会修改知识库文件。",
                          font: D.small).foregroundStyle(D.quiet)
                    folders(s)
                    topics(s)
                }
            } else {
                Empty(text: "正在读取…")
            }
        }
        .task { if model.practiceSources == nil { await model.loadPracticeSources() } }
    }

    // MARK: 识别结果

    /// 每块认出了多少道原有题目。只是给人核对「认得对不对」：加题在「基础知识」「算法」两栏的大纲上，这里不重复摆按钮
    @ViewBuilder private func topics(_ s: PracticeSources) -> some View {
        VStack(alignment: .leading, spacing: D.inline) {
            SectionHead(text: "识别结果", count: s.topics.count)
            Text("主题后的数字为笔记中尚未加入题库的原有题目。")
                .font(D.tiny).foregroundStyle(D.faint)
            topicLine("基础知识", s.topics.filter { $0.syllabus && $0.kind != .algorithm })
            topicLine("算法", s.topics.filter { $0.syllabus && $0.kind == .algorithm })
            topicLine("大纲外", s.topics.filter { !$0.syllabus })
        }
    }

    @ViewBuilder private func topicLine(_ label: String, _ ts: [PracticeSourceTopic]) -> some View {
        if !ts.isEmpty {
            LedgerRow(dense: true, leadWidth: 72) {
                Text(label).font(D.small).foregroundStyle(D.quiet)
            } content: {
                Prose(text: ts.map { "\($0.topic) \(Int($0.cards))" }.joined(separator: " · "), font: D.small)
            }
        }
    }

    // MARK: 按文件夹

    @ViewBuilder private func folders(_ s: PracticeSources) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            SectionHead(text: "按文件夹", count: s.dirs.count)
                .padding(.bottom, 2)
            Text("关闭「出题」的文件夹不参与今日练习和生成题目。主题可改为大纲中的一项。")
                .font(D.tiny).foregroundStyle(D.faint)
                .padding(.bottom, D.inline)
            ForEach(visible(s.dirs), id: \.path) { d in
                folderRow(d, hasChildren: s.dirs.contains { $0.depth == d.depth + 1 && $0.path.hasPrefix(d.path + "/") }, choices: s.topicChoices)
                Divider().overlay(D.rule)
            }
        }
    }

    /// 先序摊平的那一列里，上级都展开着的才显示
    private var open: Set<String> {
        if let opened { return opened }
        let top = (model.practiceSources?.dirs ?? []).filter { $0.depth == 0 }
        return top.count <= 3 ? Set(top.map(\.path)) : []
    }

    private func toggle(_ path: String) {
        var o = open
        if o.contains(path) { o.remove(path) } else { o.insert(path) }
        opened = o
    }

    private func visible(_ dirs: [PracticeSourceDir]) -> [PracticeSourceDir] {
        dirs.filter { d in
            let parts = d.path.split(separator: "/").map(String.init)
            return (1..<max(parts.count, 1)).allSatisfy { open.contains(parts[0..<$0].joined(separator: "/")) }
        }
    }

    @ViewBuilder private func folderRow(_ d: PracticeSourceDir, hasChildren: Bool, choices: [String]) -> some View {
        let inherited = d.excluded && !d.ownExcluded
        HStack(alignment: .center, spacing: D.inline) {
            HStack(spacing: 4) {
                if hasChildren {
                    Button {
                        toggle(d.path)
                    } label: {
                        Image(systemName: open.contains(d.path) ? "chevron.down" : "chevron.right")
                            .font(.system(size: 9, weight: .semibold))
                            .frame(width: 12)
                    }
                    .buttonStyle(.icon)
                    .frame(width: 22)
                } else {
                    // 和展开钮一样宽：叶子文件夹的图标要和有子文件夹的那一行对齐
                    Color.clear.frame(width: 22, height: 1)
                }
                Image(systemName: "folder").font(.system(size: 11)).foregroundStyle(D.quiet)
                Text(d.name).font(D.body).lineLimit(1).truncationMode(.middle)
                    .foregroundStyle(d.excluded ? D.faint : D.ink)
            }
            .padding(.leading, CGFloat(d.depth) * 14)
            Spacer(minLength: D.inline)
            Text("\(Int(d.notes)) 篇" + counts(d))
                .font(D.tiny).monospacedDigit().foregroundStyle(D.faint)
                .lineLimit(1)
            FieldPicker(
                selection: Binding(
                    get: { d.override ?? "" },
                    set: { v in
                        Task {
                            await model.setSourceRule(v.isEmpty
                                ? PracticeSourceRuleArg0(path: d.path, resetTopic: true)
                                : PracticeSourceRuleArg0(path: d.path, topic: v))
                        }
                    }),
                options: [""] + choices,
                title: { $0.isEmpty ? "自动（\(d.topic ?? "按笔记")）" : $0 })
                .frame(width: 168)
                .disabled(d.excluded)
            Toggle("出题", isOn: Binding(
                get: { !d.excluded },
                set: { on in Task { await model.setSourceRule(PracticeSourceRuleArg0(path: d.path, exclude: !on)) } }))
                .toggleStyle(.paper)
                .font(D.small)
                .disabled(inherited)
                .help(inherited ? "上级文件夹已关闭出题" : "")
        }
        .padding(.vertical, 5)
    }

    private func counts(_ d: PracticeSourceDir) -> String {
        var parts: [String] = []
        if d.concept > 0 { parts.append("基础知识 \(Int(d.concept))") }
        if d.algorithm > 0 { parts.append("算法 \(Int(d.algorithm))") }
        return parts.isEmpty ? "" : " · " + parts.joined(separator: " · ")
    }
}
