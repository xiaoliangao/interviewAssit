import SwiftUI

/// 录音 → 面经：从转写里把「面试官的问题 + 我的回答」提出来。
///
/// 两步，每一步都停下来让人看：
///
/// 1. **脱敏稿**。工具删得掉的（你的名字、手机、这家公司的名字、密钥形态的东西）
///    已经删了并逐项列出；删不掉的（面试官的名字、部门、内部系统名）明说要你自己删。
///    发给模型的是你改过的这一版，不是原文
/// 2. **问答清单**。模型切错是常态 —— 把面试官的话归到你名下、把两问并成一问。
///    改完再存，存的时候**不带自评**：自评会记准备度、把真实面试答砸的主张送进复核清单，
///    而这一步只是誊写，判断留给你之后在逐题复盘里做
struct TranscriptSheet: View {
    @ObservedObject var model: AppModel
    let recording: RecordingRow
    /// 存好之后：关掉这一页、去面经里选中那一场
    var onSaved: (String) -> Void
    @Environment(\.dismiss) private var dismiss

    @State private var redacted: RedactedTranscript?
    @State private var text = ""
    @State private var turns: [Turn]?
    @State private var label = ""
    @State private var working = false
    /// 出错原样显示。PrivacyBlocked 的文案已经按「私有 / 保密」分好了出路，不再包一层
    @State private var problem: String?

    struct Turn: Identifiable {
        let id = UUID()
        var question: String
        var answer: String
    }

    var body: some View {
        VStack(alignment: .leading, spacing: D.group) {
            HStack(alignment: .firstTextBaseline) {
                Text("提取问答").font(D.sectionTitle)
                Text(recording.label).font(D.small).foregroundStyle(D.quiet)
                Spacer()
                Text(turns == nil ? "第 1 步 · 检查脱敏文本" : "第 2 步 · 检查问答")
                    .font(D.tiny).foregroundStyle(D.faint)
            }
            if let p = problem {
                Prose(text: p, font: D.small).foregroundStyle(D.vermilion)
            }
            if let turns {
                turnsStep(turns)
            } else {
                redactStep
            }
        }
        .padding(D.page)
        .frame(width: 720, height: 640, alignment: .topLeading)
        .task {
            label = recording.label
            do {
                let r = try await model.redactRecording(recording.id)
                redacted = r
                text = r.text
            } catch { problem = error.localizedDescription }
        }
    }

    // MARK: 第 1 步

    @ViewBuilder private var redactStep: some View {
        if let r = redacted {
            VStack(alignment: .leading, spacing: 2) {
                ForEach(r.removed.indices, id: \.self) { i in
                    Text("· \(r.removed[i])").font(D.tiny).foregroundStyle(D.quiet)
                }
            }
            // 工具认不出来的那一类，要你自己删 —— 这是这一步还欠着的判断
            Text(r.note).font(D.small).foregroundStyle(D.vermilion)
            TextEditor(text: $text)
                .font(D.small)
                .frame(minHeight: 300)
                .overlay(RoundedRectangle(cornerRadius: 4).stroke(D.rule))
            Text("文本按私有内容处理，仅发送给允许私有内容的模型服务。")
                .font(D.tiny).foregroundStyle(D.ink)
            HStack {
                Button("取消") { dismiss() }
                Spacer()
                Button(working ? "正在提取…" : "提取问答") { Task { await extract() } }
                    .buttonStyle(.ink)
                    .disabled(working || text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            }
        } else if problem == nil {
            Text("正在准备脱敏文本…").font(D.small).foregroundStyle(D.quiet)
        }
    }

    private func extract() async {
        working = true
        defer { working = false }
        problem = nil
        do {
            let r = try await model.extractTurns(recording.id, text: text)
            turns = r.turns.map { Turn(question: $0.question, answer: $0.answer) }
            if r.turns.isEmpty {
                problem = "未能提取问答，可手动添加。"
            }
        } catch { problem = error.localizedDescription }
    }

    // MARK: 第 2 步

    @ViewBuilder private func turnsStep(_ list: [Turn]) -> some View {
        ScrollView {
            VStack(alignment: .leading, spacing: D.group) {
                ForEach(list.indices, id: \.self) { i in
                    VStack(alignment: .leading, spacing: 4) {
                        HStack {
                            Text("第 \(i + 1) 问").font(D.tiny).foregroundStyle(D.faint)
                            Spacer()
                            Button(role: .destructive) { turns?.remove(at: i) } label: {
                                Image(systemName: "trash")
                            }
                            .buttonStyle(.icon).help("删除")
                        }
                        TextField("问题", text: binding(i, \.question), axis: .vertical)
                            .textFieldStyle(.paper).font(D.small)
                        TextField("回答（可留空）", text: binding(i, \.answer), axis: .vertical)
                            .textFieldStyle(.paper).font(D.small)
                            .lineLimit(2...8)
                    }
                    Divider().overlay(D.rule)
                }
                Button("添加") { turns?.append(Turn(question: "", answer: "")) }.controlSize(.small)
            }
        }
        HStack(spacing: D.inline) {
            Text("名称").font(D.small).foregroundStyle(D.quiet)
            TextField("例：一面", text: $label).textFieldStyle(.paper).frame(width: 220)
            Spacer()
            Button("返回上一步") { turns = nil; problem = nil }
            Button(working ? "正在保存…" : "保存为面试记录") { Task { await save() } }
                .buttonStyle(.ink)
                .disabled(working || label.isEmpty || !list.contains { !$0.question.isEmpty })
        }
        Text("保存时不含自评，可稍后在逐题复盘中填写。")
            .font(D.tiny).foregroundStyle(D.faint)
    }

    private func binding(_ i: Int, _ key: WritableKeyPath<Turn, String>) -> Binding<String> {
        Binding(
            get: { (turns ?? []).indices.contains(i) ? turns![i][keyPath: key] : "" },
            set: { v in if (turns ?? []).indices.contains(i) { turns![i][keyPath: key] = v } })
    }

    private func save() async {
        working = true
        defer { working = false }
        problem = nil
        do {
            let id = try await model.importTurns(
                recording.id, label: label,
                turns: (turns ?? []).map { ($0.question, $0.answer) })
            dismiss()
            onSaved(id)
        } catch { problem = error.localizedDescription }
    }
}
