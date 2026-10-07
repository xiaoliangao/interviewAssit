import SwiftUI

/// 练习：八股、算法、学习路线、今天该复习。
///
/// **这四栏的区别只有一个：谁决定今天练什么。** 前三栏你说了算（「今天就练 DP」，
/// 不管到不到期），最后一栏由排期说了算。它们共用同一张复习表，所以
/// 无论从哪个入口练，结果都落到同一处 —— 两套互不知情的记录会让
/// 「我到底会不会这道题」有两个答案。
///
/// 这一页在题库是空的时候也有用：它显示的是**大纲对照下你缺哪一块**。
/// 「今天到期 0 题」没有信息量，「MySQL 这 9 个考点你一道题都没有」有。
struct PracticePanel: View {
    @ObservedObject var model: AppModel
    @State private var tab: Tab
    @State private var sheet: Sheet?
    @State private var note = ""
    @State private var revealed = false

    /// 截图模式要能指定进哪一栏 —— 几栏长得完全不一样，
    /// 只拍第一栏等于没拍
    init(model: AppModel, tab: Tab = .daily) {
        self.model = model
        _tab = State(initialValue: tab)
    }

    /// 「今日一组」排第一（2026-10-04）：每天打开要做的是一份定量的清单，
    /// 挑一块练、按排期复习仍在后面几栏
    enum Tab: String, Hashable { case daily, concept, algorithm, tracks, due, sources }

    enum Sheet: Identifiable {
        case add(topic: String)
        case expand(topic: String)
        case importMd
        var id: String {
            switch self {
            case .add(let t): return "add:\(t)"
            case .expand(let t): return "expand:\(t)"
            case .importMd: return "import"
            }
        }
    }

    var body: some View {
        Group {
            if model.practiceItems != nil { running }
            else { outline }
        }
        .background(D.paper)
        .onAppear(perform: takeTabRequest)
        .onChange(of: model.practiceTabRequest) { _ in takeTabRequest() }
        .paperSheet(item: $sheet) { s in
            switch s {
            case .add(let topic):
                AddQuestionSheet(model: model, topic: topic) { sheet = nil }
            case .expand(let topic):
                ExpandSheet(model: model, topic: topic) { sheet = nil }
            case .importMd:
                ImportMdSheet(model: model) { sheet = nil }
            }
        }
    }

    private func takeTabRequest() {
        guard let t = model.practiceTabRequest else { return }
        model.practiceTabRequest = nil
        tab = t
        if t == .sources { Task { await model.loadPracticeSources() } }
    }

    // MARK: 大纲

    private var outline: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: D.between) {
                PanelHeader(title: "练习", summary: summary) {
                    if tab == .concept || tab == .algorithm {
                        HStack(spacing: D.inline) {
                            if let b = model.practiceBoard, b.total > 0 {
                                Button("全部练习") {
                                    Task {
                                        await model.startPractice(
                                            topic: nil,
                                            label: tab == .concept ? "全部基础知识" : "全部算法题")
                                    }
                                }
                                .controlSize(.small)
                                Button("错题练习") {
                                    Task {
                                        await model.startPractice(
                                            topic: nil, label: "错题练习", weakOnly: true)
                                    }
                                }
                                .controlSize(.small)
                            }
                            Button("导入 Markdown…") { sheet = .importMd }
                                .controlSize(.small)
                            // 「接知识库（Obsidian）」去掉了（2026-10-04）：知识库是侧栏单独一个面板。
                            // 2026-10-05 起它就是你选的文件夹，笔记文件夹直接选过去，不用搬
                        }
                    }
                }
                tabs
                switch tab {
                case .daily: DailyView(model: model)
                case .due: DrillView(model: model)
                case .tracks: TracksView(model: model)
                case .concept, .algorithm: coverage
                case .sources: PracticeSourcesView(model: model)
                }
            }
            .panelSurface()
        }
    }

    private var summary: String {
        switch tab {
        case .daily:
            guard let d = model.daily else { return "每日基础知识与算法练习" }
            return "今日 \(Int(d.conceptTarget)) 道基础知识 + \(Int(d.algorithmTarget)) 道算法 · 已完成 \(Int(d.done)) / \(d.items.count)"
        case .due:
            guard let b = model.drillBoard else { return "按复习计划到期的题目" }
            return "今日到期 \(Int(b.dueNow)) · 共 \(Int(b.total)) 题"
        case .tracks:
            return "按路线逐步学习，阅读链接指向第三方网站"
        case .concept, .algorithm:
            guard let b = model.practiceBoard else { return "按主题自由练习" }
            return "共 \(Int(b.total)) 题 · 今日到期 \(Int(b.due))"
        case .sources:
            guard let s = model.practiceSources, s.ready else { return "知识库中用于出题的笔记" }
            return "\(Int(s.notes)) 篇笔记 · 原有题目：基础知识 \(Int(s.cards.concept)) · 算法 \(Int(s.cards.algorithm))"
        }
    }

    @ViewBuilder private var tabs: some View {
        HStack(spacing: D.inline) {
            tabButton("今日练习", .daily,
                      owed: model.daily.map { $0.items.filter { !$0.done }.count } ?? 0)
            tabButton("基础知识", .concept)
            tabButton("算法", .algorithm)
            tabButton("学习路线", .tracks)
            // 「今天该复习」和前面三栏的区别只有一个：谁决定练什么。
            // 它曾经是侧栏上一个独立入口，于是同一批题在两个地方露面
            tabButton("待复习", .due, owed: Int(model.drillBoard?.dueNow ?? 0))
            tabButton("题源", .sources)
            Spacer()
        }
    }

    @ViewBuilder private func tabButton(_ label: String, _ t: Tab, owed: Int = 0) -> some View {
        Button {
            tab = t
            if t == .concept || t == .algorithm {
                Task { await model.switchKind(t == .concept ? .concept : .algorithm) }
            }
            if t == .sources { Task { await model.loadPracticeSources() } }
        } label: {
            HStack(spacing: 4) {
                Text(label).font(tab == t ? D.bodyEmph : D.body)
                if owed > 0 {
                    Text("\(owed)").font(D.tiny).monospacedDigit().foregroundStyle(D.vermilion)
                }
            }
        }
        .buttonStyle(.plain)
        .foregroundStyle(tab == t ? D.ink : D.quiet)
        .overlay(alignment: .bottom) {
            // 选中用一条底线，不用填色胶囊 —— 填色是留给「还欠一个判断」的
            Rectangle().fill(tab == t ? D.ink : .clear).frame(height: 1).offset(y: 4)
        }
    }

    @ViewBuilder private var coverage: some View {
        if let b = model.practiceBoard {
            VStack(alignment: .leading, spacing: D.group) {
                if b.total == 0 {
                    // 下面列的是提纲，不是题目 —— 这句必须说清楚，
                    // 否则人会以为题库里已经有这些题了
                    Prose(text: "\(tab == .concept ? "基础知识" : "算法")题库为空。以下为大纲，可在各主题中添加题目，真实面试中遇到的题目会更频繁地复习。",
                          font: D.small)
                        .foregroundStyle(D.vermilion)
                }
                SectionHead(text: "大纲", count: b.topics.count)
                ForEach(b.topics, id: \.topic) { t in
                    // 库整个是空的时候，每一块「一道题都没有」都上朱等于整屏全红，
                    // 朱就不再是信号了。那种情况上面那句话已经说过一遍
                    topicRow(t, owed: b.total > 0)
                    Divider().overlay(D.rule)
                }
                if !b.offSyllabus.isEmpty {
                    SectionHead(text: "大纲外", count: b.offSyllabus.count)
                        .padding(.top, D.group)
                    Text("自行添加的分类，以及知识库中大纲之外的主题。")
                        .font(D.small).foregroundStyle(D.quiet)
                    ForEach(b.offSyllabus, id: \.topic) { t in
                        topicRow(t, offSyllabus: true)
                        Divider().overlay(D.rule)
                    }
                }
            }
        } else {
            Empty(text: "正在读取…")
        }
    }

    @ViewBuilder private func topicRow(_ t: TopicCoverage,
                                      offSyllabus: Bool = false, owed: Bool = true) -> some View {
        LedgerRow(leadWidth: 120) {
            VStack(alignment: .leading, spacing: 1) {
                Text(t.topic).font(D.bodyEmph)
                if t.due > 0 {
                    StateWord(text: "到期 \(Int(t.due))", owed: true)
                } else if t.total > 0 {
                    Text("\(Int(t.total)) 题").font(D.tiny).monospacedDigit().foregroundStyle(D.faint)
                }
            }
        } content: {
            VStack(alignment: .leading, spacing: 4) {
                HStack(alignment: .firstTextBaseline, spacing: D.group) {
                    if t.total == 0 {
                        // 「一道题都没有」才是这一页真正要告诉你的事
                        Text(offSyllabus
                             ? "0 题"
                             : "暂无题目"
                               + (t.points.isEmpty ? "" : "，大纲含 \(t.points.count) 个考点"))
                            .font(D.small)
                            .foregroundStyle(offSyllabus ? D.faint : (owed ? D.vermilion : D.quiet))
                        kbCount(t)
                    } else {
                        // 总数要在这里出现一次：左栏到期时显示的是到期数，
                        // 只看「稳 0 弱 0」会以为这块是空的
                        Text("\(Int(t.total)) 题 · 已掌握 \(Int(t.solid)) · 待加强 \(Int(t.weak))")
                            .font(D.small).monospacedDigit().foregroundStyle(D.quiet)
                        if t.real > 0 {
                            Text("真题 \(Int(t.real))").font(D.small).foregroundStyle(D.quiet)
                        }
                        kbCount(t)
                    }
                    Spacer(minLength: D.inline)
                    if t.kbCards > 0 {
                        // 这一块笔记里原有的题，挑几道进题库（不问模型）
                        let n = min(5, Int(t.kbCards))
                        Button("加入 \(n) 道") {
                            Task {
                                await model.takeKbCards(kind: tab == .algorithm ? .algorithm : .concept, topic: t.topic, count: n)
                            }
                        }
                        .controlSize(.small)
                        .help("从知识库笔记中原有的题目加入")
                    }
                    if t.total > 0 {
                        Button("练习") {
                            Task { await model.startPractice(topic: t.topic, label: "\(t.topic) 专项") }
                        }
                        .controlSize(.small)
                    }
                    Button("添加题目…") { sheet = .add(topic: t.topic) }.controlSize(.small)
                    if t.total > 0 {
                        Button("扩展…") { sheet = .expand(topic: t.topic) }.controlSize(.small)
                    }
                }
                if !t.points.isEmpty {
                    DisclosureGroup {
                        VStack(alignment: .leading, spacing: 2) {
                            ForEach(t.points, id: \.self) { p in
                                Prose(text: "· " + p, font: D.tiny).foregroundStyle(D.faint)
                            }
                        }
                        .padding(.top, 4)
                    } label: {
                        Text("考点 \(t.points.count)").font(D.tiny).foregroundStyle(D.faint)
                    }
                }
            }
        }
    }

    /// 这一块在知识库里有几篇笔记、笔记里原有几道还没加入的题
    @ViewBuilder private func kbCount(_ t: TopicCoverage) -> some View {
        if t.kbNotes > 0 || t.kbCards > 0 {
            Text("知识库 \(Int(t.kbNotes)) 篇" + (t.kbCards > 0 ? " · 原有题目 \(Int(t.kbCards))" : ""))
                .font(D.small).monospacedDigit().foregroundStyle(D.quiet)
        }
    }

    // MARK: 练习进行中

    private var running: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: D.between) {
                PanelHeader(title: model.practiceLabel, summary: runningSummary) {
                    Button("结束") {
                        revealed = false
                        note = ""
                        Task { await model.quitPractice() }
                    }
                    .controlSize(.small)
                }
                if let a = model.lastAttempt {
                    // counted 要说出来 —— 不到期的题答对了不改下次时间，
                    // 不说的话人会以为白练了
                    Prose(text: (a.counted ? "✓ " : "· ") + a.reason
                          + (a.dueInDays.map { "，\(Int($0)) 天后复习。" } ?? ""),
                          font: D.small)
                        .foregroundStyle(a.counted ? D.quiet : D.faint)
                }
                if let cur = current { question(cur) }
                else {
                    Empty(text: "本组练习已完成。")
                    Button("返回") {
                        Task { await model.quitPractice() }
                    }
                    .buttonStyle(.ink)
                }
            }
            .panelSurface()
        }
    }

    private var current: PracticeItem? {
        guard let items = model.practiceItems, model.practiceIdx < items.count else { return nil }
        return items[model.practiceIdx]
    }

    private var runningSummary: String {
        guard let items = model.practiceItems, !items.isEmpty else { return "" }
        var s = "\(model.practiceIdx + 1) / \(items.count)"
        if model.currentPracticeKind == .algorithm {
            s += " · 用时 \(mmss(model.practiceSeconds))"
        }
        return s
    }

    @ViewBuilder private func question(_ q: PracticeItem) -> some View {
        VStack(alignment: .leading, spacing: D.group) {
            HStack(alignment: .firstTextBaseline, spacing: D.group) {
                if let t = q.topic, !t.isEmpty {
                    Text(t).font(D.small).foregroundStyle(D.quiet)
                }
                if let d = q.difficulty, let label = Self.diffLabel[d] {
                    Text(label).font(D.small).foregroundStyle(D.quiet)
                }
                if q.origin == "real_interview" {
                    // 真实面试考过的题和不知哪抄来的题不是一回事
                    StateWord(text: "真实面试题", owed: true)
                }
                if !q.due { StateWord(text: "未到复习日") }
                Spacer(minLength: D.inline)
                Text("练过 \(Int(q.attempts)) 次")
                    .font(D.tiny).monospacedDigit().foregroundStyle(D.faint)
            }

            Prose(text: q.content, font: D.question)

            HStack(spacing: D.inline) {
                Text("来源：\(q.sourceRef)").font(D.tiny).foregroundStyle(D.faint)
                if let u = q.url, !u.isEmpty {
                    Button("打开原题") { model.openLink(u) }.controlSize(.small)
                }
                if let f = q.kbFile ?? q.kbPage.map({ "wiki/\($0).md" }) {
                    // 出自知识库的题，练完能直接回那份笔记 —— 答不上来的时候最该看的就是它
                    Button("查看知识库笔记") { Task { await model.showKbFile(f) } }.buttonStyle(.note)
                }
            }

            if !q.due {
                Text("未到复习日：答对不影响复习计划，答错会计入。")
                    .font(D.tiny).foregroundStyle(D.faint)
            }

            if !revealed {
                Button("显示答案") {
                    revealed = true
                }
                .buttonStyle(.ink)
            } else {
                answers(q)
                TextEditor(text: $note)
                    .font(D.body).frame(maxWidth: D.proseWidth, minHeight: 56)
                    .overlay(RoundedRectangle(cornerRadius: 4).stroke(D.rule))
                Text("笔记（选填）：记录卡住的地方")
                    .font(D.tiny).foregroundStyle(D.faint)
                HStack(spacing: D.inline) {
                    ForEach(Self.grades[model.currentPracticeKind] ?? [], id: \.0) { g, label, hint in
                        Button(label) {
                            let n = note
                            note = ""
                            revealed = false
                            Task { await model.gradePractice(g, note: n) }
                        }
                        .controlSize(.small)
                        .help(hint)
                    }
                }
            }
        }
    }

    @ViewBuilder private func answers(_ q: PracticeItem) -> some View {
        VStack(alignment: .leading, spacing: D.group) {
            VStack(alignment: .leading, spacing: 4) {
                SectionHead(text: "标准答案")
                Prose(text: q.answerStandard ?? "（未填写）", font: D.small)
                    .foregroundStyle(q.answerStandard == nil ? D.faint : D.ink)
            }
            VStack(alignment: .leading, spacing: 4) {
                SectionHead(text: "我的答法")
                // 「我的答法」空着不是小事：面试时讲的应该是你做过的事，
                // 不是背下来的标准答案
                Prose(text: q.answerMine ?? "（未填写。结合自己的经历作答效果更好）",
                      font: D.small)
                    .foregroundStyle(q.answerMine == nil ? D.faint : D.ink)
            }
        }
        .padding(D.group)
        .frame(maxWidth: D.proseWidth, alignment: .leading)
        .background(D.sunken)
        .clipShape(RoundedRectangle(cornerRadius: 6))
    }

    // MARK: 词表

    static let diffLabel = ["easy": "基础", "medium": "进阶", "hard": "深入"]

    /// 自评档位。三种题的口径不同 —— 代码练习问的不是「写没写出来」，
    /// 是写完之后追问答不答得上
    static let grades: [PracticeQuery_kind: [(Double, String, String)]] = [
        .concept: [
            (5, "讲得清楚", "能讲出取舍和原因"),
            (4, "答上来了", ""),
            (3, "磕磕绊绊", ""),
            (2, "没答上来", "明天再次复习"),
            (0, "完全不会", "重新开始复习"),
        ],
        .algorithm: [
            (5, "一次写对", "思路和边界都正确"),
            (4, "改了几次后写出", ""),
            (3, "有思路但写得吃力", ""),
            (2, "看提示后写出", "重新开始复习"),
            (0, "看了题解", "重新开始复习"),
        ],
        .coding: [
            (5, "完成，追问也答得上", ""),
            (4, "完成，追问答得一般", ""),
            (3, "完成，但查阅了较多资料", ""),
            (2, "参照资料完成", "重新开始复习"),
            (0, "未完成", "重新开始复习"),
        ],
    ]
}

func mmss(_ sec: Int) -> String {
    String(format: "%02d:%02d", sec / 60, sec % 60)
}
