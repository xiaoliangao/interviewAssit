import SwiftUI

/// 投递管线：我投出去的东西现在怎么样了。
///
/// 三条语义写在界面上：
///
/// - **投递由你在招聘网站完成，这里只记录。** 生成简历、填好表、程序成功退出，
///   都不是送达证明。所以「记录一次投递」要你指定那份实际发出去的 PDF
/// - **「我报告的」和「平台回执」分开显示。** 前者是你说的，后者是对方系统给的。
///   把两者混成一个状态，你就再也分不清「我以为进了二面」和「确实进了二面」
/// - **排期本地是真源，日历文件只是导出物。** 改期改的是这里，不是日历
struct ApplyPanel: View {
    @ObservedObject var model: AppModel
    @State private var openApp: String?

    /// 截图模式：第一条投递默认展开，时间线那块才拍得到
    init(model: AppModel, expandFirst: Bool = false) {
        self.model = model
        _openApp = State(initialValue: expandFirst ? model.pipeline.first?.id : nil)
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: D.between) {
                PanelHeader(title: "投递进度", summary: summary)
                upcoming
                queue
                pipeline
            }
            .panelSurface()
        }
        .background(D.paper)
    }

    private var summary: String {
        var parts = ["进行中 \(model.pipeline.count)"]
        if !model.queue.isEmpty { parts.append("待投 \(model.queue.count)") }
        let unconfirmed = model.pipeline.reduce(0) { $0 + Int($1.unconfirmedEvents) }
        if unconfirmed > 0 { parts.append("\(unconfirmed) 条进展待确认") }
        if !model.upcoming.isEmpty { parts.append("近期面试 \(model.upcoming.count)") }
        return parts.joined(separator: "　")
    }

    // MARK: 近期面试

    @ViewBuilder private var upcoming: some View {
        if !model.upcoming.isEmpty {
            VStack(alignment: .leading, spacing: D.inline) {
                SectionHead(text: "近期面试", count: model.upcoming.count)
                ForEach(model.upcoming, id: \.id) { s in
                    LedgerRow(dense: true, leadWidth: 104) {
                        Text(Self.when(s.startAt))
                            .font(D.small).monospacedDigit()
                            .foregroundStyle(Self.isSoon(s.startAt) ? D.vermilion : D.quiet)
                    } content: {
                        HStack(alignment: .firstTextBaseline, spacing: D.inline) {
                            Text("\(s.company)　\(s.round)").font(D.small)
                            if let l = s.location, !l.isEmpty {
                                Text(l).font(D.tiny).foregroundStyle(D.faint)
                            }
                            Spacer(minLength: D.inline)
                            Button("导出到日历") { Task { await model.exportIcs(s.id) } }
                                .controlSize(.small)
                        }
                    }
                    Divider().overlay(D.rule)
                }
            }
        }
    }

    // MARK: 待投队列

    @ViewBuilder private var queue: some View {
        if !model.queue.isEmpty {
            VStack(alignment: .leading, spacing: D.inline) {
                SectionHead(text: "待投递", count: model.queue.count)
                AutoApplyControls(model: model)
                ForEach(model.queue, id: \.jobId) { q in
                    LedgerRow(dense: true, leadWidth: 40) {
                        Text(q.score.map { String(Int($0)) } ?? "—")
                            .font(D.small).monospacedDigit().foregroundStyle(D.quiet)
                    } content: {
                        HStack(alignment: .firstTextBaseline, spacing: D.inline) {
                            VStack(alignment: .leading, spacing: 1) {
                                Text(q.title).font(D.small)
                                Text([q.company, q.city ?? ""].filter { !$0.isEmpty }
                                    .joined(separator: "　"))
                                    .font(D.tiny).foregroundStyle(D.faint)
                            }
                            Spacer(minLength: D.inline)
                            if q.applied {
                                Text("已投").font(D.tiny).foregroundStyle(D.quiet)
                            } else {
                                Button("记录投递") { Task { await model.startRecord(q.jobId) } }
                                    .controlSize(.small)
                            }
                            Button("移除") { Task { await model.dequeue(q.jobId) } }
                                .controlSize(.small)
                        }
                    }
                    Divider().overlay(D.rule)
                }
            }
        }
    }

    // MARK: 管线

    @ViewBuilder private var pipeline: some View {
        VStack(alignment: .leading, spacing: D.inline) {
            SectionHead(text: "进行中", count: model.pipeline.count)
            if model.pipeline.isEmpty {
                Empty(text: "暂无投递记录。在招聘网站完成投递后，回到这里记录。")
            }
            ForEach(model.pipeline, id: \.id) { r in
                let isOpen = openApp == r.id
                let toggle = {
                    openApp = isOpen ? nil : r.id
                    if !isOpen { Task { await model.openApplication(r.id) } }
                }
                LedgerRow(leadWidth: 72) {
                    VStack(alignment: .leading, spacing: 1) {
                        Text(String(r.sentAt.prefix(10)).dropFirst(5))
                            .font(D.small).monospacedDigit().foregroundStyle(D.quiet)
                        Text(Words.daysAgo(Int(r.daysSince))).font(D.tiny).foregroundStyle(D.faint)
                    }
                } content: {
                    VStack(alignment: .leading, spacing: 4) {
                        HStack(alignment: .firstTextBaseline, spacing: D.inline) {
                            Text("\(r.company) · \(r.title)").font(D.bodyEmph)
                            Spacer(minLength: D.inline)
                            StateWord(text: Words.event(r.status))
                            Disclosure(open: isOpen, action: toggle)
                        }
                        // 整行都能点开，不只是那个角
                        .contentShape(Rectangle())
                        .onTapGesture(perform: toggle)
                        HStack(spacing: D.group) {
                            Text(Words.channel(r.channel)).font(D.small).foregroundStyle(D.faint)
                            if Int(r.unconfirmedEvents) > 0 {
                                StateWord(text: "\(Int(r.unconfirmedEvents)) 条待确认", owed: true)
                            }
                            // 超过两周没动静，值得你主动跟进
                            if Int(r.daysSince) > 14 && r.lastEvent == nil {
                                StateWord(text: "两周无进展", owed: true)
                            }
                        }
                        if isOpen { timeline(r.id) }
                    }
                }
                Divider().overlay(D.rule)
            }
        }
    }

    @ViewBuilder private func timeline(_ id: String) -> some View {
        VStack(alignment: .leading, spacing: D.inline) {
            if let snap = model.snapshot {
                HStack(spacing: D.group) {
                    Text(snap.hasResume ? "投递简历 \(Self.size(snap.resumeBytes))" : "无投递简历")
                        .font(D.tiny)
                        .foregroundStyle(snap.hasResume ? D.faint : D.vermilion)
                    if snap.jd != nil { Text("已保存投递时的职位描述").font(D.tiny).foregroundStyle(D.faint) }
                    if !snap.forms.isEmpty {
                        Text("表单记录 \(snap.forms.count)").font(D.tiny).foregroundStyle(D.faint)
                    }
                }
            }

            prepLine(id)

            ForEach(model.timeline, id: \.id) { e in
                LedgerRow(dense: true, leadWidth: 84) {
                    // 事件时间和排期一样是带偏移的绝对时刻，按本机时区念 —— 切字符串念出来的是 UTC
                    Text(Self.when(e.occurredAt))
                        .font(D.tiny).monospacedDigit().foregroundStyle(D.faint)
                } content: {
                    HStack(alignment: .firstTextBaseline, spacing: D.inline) {
                        Text(Words.event(e.type)).font(D.small)
                        // 「我说的」和「平台给的回执」不能混成一个状态
                        Text(e.externalEvidence ? "来自平台" : "手动记录")
                            .font(D.tiny).foregroundStyle(D.faint)
                        if let d = e.detail, !d.isEmpty {
                            Text(d).font(D.tiny).foregroundStyle(D.quiet).lineLimit(1)
                        }
                        Spacer(minLength: D.inline)
                        if !e.confirmed && e.rejectedAt == nil {
                            StateWord(text: "待确认", owed: true)
                            Button("确认") { Task { await model.confirmEvent(e.id, appId: id) } }
                                .controlSize(.small)
                            Button("忽略") { Task { await model.rejectEvent(e.id, appId: id) } }
                                .controlSize(.small)
                        }
                    }
                }
            }

            HStack(spacing: D.inline) {
                Picker("", selection: $model.newEventType) {
                    ForEach(model.eventTypes, id: \.self) { Text(Words.event($0)).tag($0) }
                }.labelsHidden().frame(width: 130)
                Button("添加进展") { Task { await model.addEvent(id) } }
                    .controlSize(.small).disabled(model.newEventType.isEmpty)
            }
        }
        // 展开的那块垫一层极淡的底：它是这一行的附页，不是下一行
        .padding(D.group)
        .background(D.well)
        .clipShape(RoundedRectangle(cornerRadius: 6, style: .continuous))
        .padding(.top, 6)
    }

    // MARK: 备战包

    /// 这次投递有没有备战包。有：第几版、什么时候生成的、材料变没变；没有：一个按钮。
    /// 生成是人的动作 —— 排期建好不会自动生成
    @ViewBuilder private func prepLine(_ id: String) -> some View {
        HStack(spacing: D.inline) {
            if let p = model.applyPrep, p.applicationId == id {
                Text("备面资料 · 第 \(Int(p.revision)) 版 · \(String(p.createdAt.prefix(10)))")
                    .font(D.tiny).foregroundStyle(D.quiet)
                if !p.current.staleReasons.isEmpty {
                    StateWord(text: "资料有更新", owed: true)
                        .help(p.current.staleReasons.joined(separator: "\n"))
                }
                Button("打开") { Task { await model.openPrep(p.id) } }.controlSize(.small)
            } else {
                Text("暂无备面资料").font(D.tiny).foregroundStyle(D.faint)
                Button("生成备面资料") { Task { await model.createPrep(id) } }
                    .controlSize(.small).disabled(model.busy)
            }
        }
    }

    // MARK: 时间

    /// 排期存的是带偏移的绝对时刻（`toISOString()`，UTC、带毫秒）。
    /// 以前这里直接切字符串前 16 位，于是「后天 14:00」显示成「10-02 06:00」——
    /// 今日页早就按本机时区算了，这一页却还在念 UTC
    private static func when(_ iso: String) -> String {
        guard let d = parse(iso) else { return String(iso.prefix(16)).replacingOccurrences(of: "T", with: " ") }
        let c = Calendar.current.dateComponents([.month, .day, .hour, .minute], from: d)
        return String(format: "%02d-%02d %02d:%02d", c.month ?? 0, c.day ?? 0, c.hour ?? 0, c.minute ?? 0)
    }

    private static func isSoon(_ iso: String) -> Bool {
        guard let t = parse(iso) else { return false }
        return t.timeIntervalSinceNow < 48 * 3600
    }

    /// 带毫秒的先试，不带的再试 —— 默认的 ISO8601DateFormatter 见到 `.000Z` 直接返回 nil，
    /// 于是上面那个「48 小时内上朱」以前从来没亮过
    private static func parse(_ iso: String) -> Date? {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let d = f.date(from: iso) { return d }
        f.formatOptions = [.withInternetDateTime]
        return f.date(from: iso)
    }

    /// 字节数说人话。Double 除以 1024 会显示成「0.015625 KB」
    private static func size(_ bytes: Double) -> String {
        if bytes < 1024 { return "\(Int(bytes)) B" }
        if bytes < 1024 * 1024 { return "\(Int((bytes / 1024).rounded())) KB" }
        return String(format: "%.1f MB", bytes / 1024 / 1024)
    }
}
