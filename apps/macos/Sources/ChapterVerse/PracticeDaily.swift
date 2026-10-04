import SwiftUI

/// 今日一组（DESIGN §9.7，2026-10-04）：每天一份定量的清单 —— 八股几道、算法几道。
///
/// 题从题库里挑，顺序就是规则：到期的复习先上，上次没答上的其次，然后是没练过的。
/// **不够就说差几道，不拿练稳的题凑数**：没到期的题提前练对了不改排期，凑进来只是多花时间。
/// 差的那几道可以从知识库出 —— 模型按页面出题，每道题都指回一页、带一句页面原文，你勾了才收。
///
/// 做完让模型看看今天的自评和卡点，说说哪里薄弱。小结只给你看，存不存你定，它不改任何排期。
struct DailyView: View {
    @ObservedObject var model: AppModel
    @State private var adding = false
    @State private var picked: Set<Int> = []

    var body: some View {
        VStack(alignment: .leading, spacing: D.between) {
            if let d = model.daily {
                list(d)
                shortfall(d)
                if let q = model.quiz { quiz(q) }
                digest(d)
            } else {
                Empty(text: "正在读取…")
            }
        }
        .paperSheet(isPresented: $adding) {
            AddQuestionSheet(model: model, topic: "") { adding = false }
        }
        .onChange(of: model.quiz?.proposals.count) { _ in picked = [] }
    }

    // MARK: 清单

    @ViewBuilder private func list(_ d: DailySet) -> some View {
        let left = d.items.filter { !$0.done }.count
        VStack(alignment: .leading, spacing: 0) {
            HStack(alignment: .firstTextBaseline, spacing: D.group) {
                SectionHead(text: "今日练习", count: d.items.count)
                Spacer(minLength: D.inline)
                if !d.items.isEmpty {
                    Button(left == 0 ? "再练一遍" : (Int(d.done) > 0 ? "继续（剩余 \(left) 道）" : "开始练习")) {
                        Task { await model.startDaily() }
                    }
                    .buttonStyle(.ink)
                }
            }
            .padding(.bottom, D.inline)
            if d.items.isEmpty {
                Prose(text: "题库中暂无可练习的题目。可从知识库生成，或手动添加。",
                      font: D.small).foregroundStyle(D.quiet)
            }
            ForEach(d.items, id: \.questionId) { item in
                row(item)
                Divider().overlay(D.rule)
            }
        }
    }

    @ViewBuilder private func row(_ i: DailyItem) -> some View {
        let (word, owed) = KbWords.reason(i.reason)
        LedgerRow(dense: true, leadWidth: 84) {
            if i.done {
                Text("✓ \(Int(i.grade ?? 0)) 分").font(D.small).monospacedDigit().foregroundStyle(D.quiet)
            } else {
                StateWord(text: word, owed: owed)
            }
        } content: {
            VStack(alignment: .leading, spacing: 2) {
                Prose(text: i.content, font: D.body).foregroundStyle(i.done ? D.quiet : D.ink)
                HStack(spacing: D.inline) {
                    Text(i.kind == .algorithm ? "算法" : (i.kind == .coding ? "代码练习" : "基础知识"))
                        .font(D.tiny).foregroundStyle(D.faint)
                    if let t = i.topic, !t.isEmpty { Text(t).font(D.tiny).foregroundStyle(D.faint) }
                    if let p = i.kbPage {
                        Button("来自知识库「\(i.kbTitle ?? p)」") { Task { await model.showKbPage(p) } }
                            .buttonStyle(.note)
                    }
                }
            }
        }
    }

    // MARK: 不够数

    @ViewBuilder private func shortfall(_ d: DailySet) -> some View {
        let c = Int(d.short.concept)
        let a = Int(d.short.algorithm)
        if c > 0 || a > 0 {
            let noPages = model.kb?.pages.isEmpty != false
            let gate = model.gate(.kb_quiz)
            VStack(alignment: .leading, spacing: D.inline) {
                SectionHead(text: "题目不足")
                Prose(text: "还差 " + [c > 0 ? "\(c) 道基础知识" : "", a > 0 ? "\(a) 道算法" : ""].filter { !$0.isEmpty }.joined(separator: "、")
                      + "。已掌握的题目不会重复加入。",
                      font: D.small).foregroundStyle(D.quiet)
                HStack(spacing: D.inline) {
                    if c > 0 {
                        Button(model.busy ? "正在生成…" : "从知识库生成 \(c) 道") {
                            Task { await model.quizFromKb(kind: .concept, count: c) }
                        }
                        .disabled(model.busy || noPages || gate?.ok == false)
                    }
                    if a > 0 {
                        Button(model.busy ? "正在生成…" : "生成 \(a) 道算法题") {
                            Task { await model.quizFromKb(kind: .algorithm, count: a) }
                        }
                        .disabled(model.busy || noPages || gate?.ok == false)
                    }
                    Button("添加题目…") { adding = true }
                }
                .controlSize(.small)
                if noPages {
                    HStack(spacing: D.inline) {
                        Text("知识库为空，无法生成题目。").font(D.small).foregroundStyle(D.quiet)
                        Button("前往知识库") { model.jumpTo = .kb }.buttonStyle(.note)
                    }
                } else {
                    KbGateNote(model: model, task: .kb_quiz)
                }
            }
        }
    }

    // MARK: 模型出的题（提案）

    @ViewBuilder private func quiz(_ q: KbQuizResult) -> some View {
        VStack(alignment: .leading, spacing: D.inline) {
            HStack(alignment: .firstTextBaseline) {
                SectionHead(text: "生成的题目", count: q.proposals.count)
                Spacer()
                Button("放弃") { model.quiz = nil }.buttonStyle(.note)
            }
            Text("使用 \(q.provider) · 来自 " + q.pages.map { "「\($0.title)」" }.joined(separator: "")
                 + "。题目依据均来自页面原文，请勾选要收录的题目。")
                .font(D.tiny).foregroundStyle(D.faint)
                .frame(maxWidth: D.proseWidth, alignment: .leading)
                .fixedSize(horizontal: false, vertical: true)
            if !q.dropped.isEmpty {
                Prose(text: "已舍弃 \(q.dropped.count) 道：" + Array(Set(q.dropped.map(\.reason))).joined(separator: "；"),
                      font: D.tiny).foregroundStyle(D.faint)
            }
            if q.proposals.isEmpty {
                Empty(text: "未生成可用的题目，请重试或选择其他页面。")
            }
            ForEach(Array(q.proposals.enumerated()), id: \.offset) { idx, p in
                HStack(alignment: .top, spacing: D.inline) {
                    Toggle("", isOn: Binding(
                        get: { picked.contains(idx) },
                        set: { on in if on { picked.insert(idx) } else { picked.remove(idx) } }))
                        .labelsHidden().toggleStyle(.paper).disabled(p.duplicate)
                    VStack(alignment: .leading, spacing: 2) {
                        HStack(alignment: .firstTextBaseline, spacing: D.inline) {
                            Prose(text: p.question, font: D.small).foregroundStyle(p.duplicate ? D.faint : D.ink)
                            if p.duplicate { StateWord(text: "题库已有") }
                        }
                        Prose(text: "来自「\(p.pageTitle)」：「\(p.quote)」", font: D.tiny).foregroundStyle(D.quiet)
                    }
                }
                .padding(.vertical, 3)
            }
            if !q.proposals.isEmpty {
                Button("加入题库和今日练习（\(picked.count)）") {
                    let chosen = picked.sorted().compactMap { $0 < q.proposals.count ? q.proposals[$0] : nil }
                    Task { await model.acceptQuiz(chosen) }
                }
                .buttonStyle(.ink).disabled(model.busy || picked.isEmpty)
                Text("收录的题目标记为「未核实」，参考答案为页面原文。")
                    .font(D.tiny).foregroundStyle(D.faint)
            }
        }
    }

    // MARK: 当日小结

    @ViewBuilder private func digest(_ d: DailySet) -> some View {
        if Int(d.done) > 0 || d.digest != nil || model.digest != nil {
            VStack(alignment: .leading, spacing: D.inline) {
                SectionHead(text: "今日小结")
                if let saved = d.digest {
                    digestBody(saved)
                    Text("已保存。").font(D.tiny).foregroundStyle(D.faint)
                } else if let g = model.digest {
                    digestBody(g)
                    HStack(spacing: D.inline) {
                        Button("保存") { Task { await model.saveDigest() } }.buttonStyle(.ink)
                        Button("放弃") { model.digest = nil }
                    }
                    Text("使用 \(g.provider)。保存后记入练习记录，不影响复习计划。")
                        .font(D.tiny).foregroundStyle(D.faint)
                } else {
                    HStack(spacing: D.inline) {
                        Button(model.busy ? "正在总结…" : "生成今日小结") { Task { await model.digestToday() } }
                            .disabled(model.busy || model.blocked(.practice_digest))
                        Text("根据今天的自评和笔记生成。").font(D.tiny).foregroundStyle(D.faint)
                    }
                    // 和上面「还差几道」是同一句「缺什么」时不再说第二遍 —— 一屏两段一样的话只会让人跳过两段
                    if !sameGateShownAbove(d) { KbGateNote(model: model, task: .practice_digest) }
                }
            }
        }
    }

    private func sameGateShownAbove(_ d: DailySet) -> Bool {
        let shortShown = (d.short.concept > 0 || d.short.algorithm > 0) && model.kb?.pages.isEmpty == false
        guard shortShown, let q = model.gate(.kb_quiz), let g = model.gate(.practice_digest), !q.ok, !g.ok else { return false }
        return q.reason == g.reason
    }

    @ViewBuilder private func digestBody(_ g: DailyDigest) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Prose(text: g.summary)
            ForEach(Array(g.weak.enumerated()), id: \.offset) { _, w in
                HStack(alignment: .firstTextBaseline, spacing: D.inline) {
                    Text(w.topic).font(D.bodyEmph)
                    Prose(text: w.why, font: D.small).foregroundStyle(D.quiet)
                    if let p = w.page {
                        Button("查看页面") { Task { await model.showKbPage(p) } }.buttonStyle(.note)
                    }
                }
            }
            if !g.next.isEmpty {
                Prose(text: "明天：" + g.next.joined(separator: "；"), font: D.small).foregroundStyle(D.quiet)
            }
        }
        .padding(D.group)
        .frame(maxWidth: D.proseWidth, alignment: .leading)
        .background(D.sunken)
        .clipShape(RoundedRectangle(cornerRadius: 6))
    }
}
