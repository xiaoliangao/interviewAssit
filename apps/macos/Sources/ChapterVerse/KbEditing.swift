import SwiftUI

/// 知识库与每日练习的动作（DESIGN §9.7）。知识库是你在本地自己维护的文件夹，这里只读它（2026-10-07）。
///
/// 两条规矩在这一层看得见：
///
/// - **模型写的东西先给人看。** 出题（`quizFromKb`）和小结（`digestToday`）都是提案，收下 / 存下才进 App 的库
/// - **缺什么在点之前说。** `gate(_:)` 按真实路由问一遍，不发生成请求 ——
///   「敏感级不够」和「压根没有接入点」是两句不同的话，出路也不同
extension AppModel {
    // MARK: 读

    func loadKb() async {
        do {
            kb = try await client.kbOverview()
            // 会用到模型的几个入口一次问齐。按 private 问：页面没写敏感级就按 private 算
            for t in [ProvidersGateArg0.kb_quiz, .practice_digest, .md_extract] {
                gates[t.rawValue] = try await client.providersGate(t, .private)
            }
        } catch { failure = error.localizedDescription }
    }

    func gate(_ t: ProvidersGateArg0) -> ModelGate? { gates[t.rawValue] }

    /// 这一步现在点了也走不通。闸是按「私有」问的：内容标成可公开时，「敏感级不够」不再挡路，
    /// 但「压根没有接入点」照样挡 —— 两种不通出路不同，判断也得分开
    func blocked(_ t: ProvidersGateArg0, publicPayload: Bool = false) -> Bool {
        guard let g = gate(t), !g.ok else { return false }
        return g.reason == ModelGate_reason.none || !publicPayload
    }

    func openKbPage(_ slug: String) async {
        do {
            kbPage = try await client.kbPage(slug)
            kbFocus = .page(slug)
        } catch { failure = error.localizedDescription }
    }

    func openKbRaw(_ id: String) async {
        do {
            kbRaw = try await client.kbRaw(id)
            kbFocus = .raw(id)
        } catch { failure = error.localizedDescription }
    }

    /// 资料、页面里的本地图片（cvkb://file/<路径>）。只经 sidecar 取，外壳不自己读文件；取过的记在内存里
    func kbImage(_ src: String) async -> NSImage? {
        guard src.hasPrefix("cvkb://file/") else { return nil }
        let rel = String(src.dropFirst("cvkb://file/".count)).removingPercentEncoding ?? ""
        if let hit = KbImageCache.shared.object(forKey: rel as NSString) { return hit }
        guard let a = try? await client.kbAsset(rel), let data = Data(base64Encoded: a.base64),
              let img = NSImage(data: data) else { return nil }
        KbImageCache.shared.setObject(img, forKey: rel as NSString)
        return img
    }

    func openKbMeta(_ name: String) async {
        do {
            kbMeta = try await client.kbMeta(name)
            kbFocus = .meta(name)
        } catch { failure = error.localizedDescription }
    }

    /// 文件树上 App 不显示的文件（drawio、日志…）交给系统打开
    func openKbFile(_ rel: String) async {
        do {
            if try await client.kbOpenFile(rel) == false { toast = "无法打开这个文件" }
        } catch { failure = error.localizedDescription }
    }

    /// 顶上的「‹ 返回」：回到上一样；那一样已经读不出来（文件夹里删了）就再往前，一样都没有就回总览
    func kbGoBack() async {
        kbGoingBack = true
        defer { kbGoingBack = false }
        while let prev = kbBack.popLast() {
            guard prev != kbFocus else { continue }
            do {
                switch prev {
                case .page(let slug): kbPage = try await client.kbPage(slug)
                case .raw(let id): kbRaw = try await client.kbRaw(id)
                case .meta(let name): kbMeta = try await client.kbMeta(name)
                case .overview, .image: break
                }
                kbFocus = prev
                return
            } catch { continue }
        }
        kbFocus = .overview
    }

    // MARK: 文件树

    /// 文件树全部折叠
    func collapseKbTree() { kbOpenDirs = [] }

    var kbTreeHasOpen: Bool { (kb?.tree ?? []).contains { $0.kind == .dir && kbDirOpen($0.path) } }

    /// 没动过时只展开 wiki/ 这一层：底下的子文件夹（concepts、sources…）收着排成一列，一眼看得到有哪几类；
    /// 资料动辄几百篇，全展开等于没有树
    func kbDirOpen(_ path: String) -> Bool {
        kbOpenDirs.map { $0.contains(path) } ?? (path == "wiki")
    }

    func toggleKbDir(_ path: String) {
        var open = kbOpenDirs ?? Set((kb?.tree ?? []).filter { $0.kind == .dir && kbDirOpen($0.path) }.map(\.path))
        if open.contains(path) { open.remove(path) } else { open.insert(path) }
        kbOpenDirs = open
    }

    /// 打开的那一项所在的文件夹一路展开（从页面里的链接跳过去时，右边要跟得上）
    func revealInKbTree(_ path: String) {
        let parts = path.split(separator: "/").dropLast()
        guard !parts.isEmpty else { return }
        var open = kbOpenDirs ?? Set((kb?.tree ?? []).filter { $0.kind == .dir && kbDirOpen($0.path) }.map(\.path))
        var prefix = ""
        for p in parts {
            prefix = prefix.isEmpty ? String(p) : "\(prefix)/\(p)"
            open.insert(prefix)
        }
        if open != kbOpenDirs { kbOpenDirs = open }
    }

    /// 从别的面板跳进知识库的某一页（练习里「出自知识库『X』」）
    func showKbPage(_ slug: String) async {
        await openKbPage(slug)
        jumpTo = .kb
    }

    /// 同上，按笔记的路径：wiki/ 下的是页面，别的是资料
    func showKbFile(_ file: String) async {
        if file.hasPrefix("wiki/"), file.hasSuffix(".md") {
            await showKbPage(String(file.dropFirst(5).dropLast(3)))
            return
        }
        if kb == nil { await loadKb() }
        guard let id = kb?.raws.first(where: { $0.file == file })?.id else {
            toast = "这份笔记已不在知识库中"
            return
        }
        await openKbRaw(id)
        revealInKbTree(file)
        jumpTo = .kb
    }

    // MARK: 文件夹

    /// 知识库就是你选的那个文件夹，App 只读它。选文件夹在 sidecar 那边弹
    func chooseKbFolder() async {
        busy = true
        defer { busy = false }
        do {
            guard let r = try await client.kbChooseFolder() else { return }
            toast = "知识库：\(r.folder.name)。\(Int(r.pages)) 页，\(Int(r.raws)) 份资料"
            kbFocus = .overview
            KbImageCache.shared.removeAllObjects()
            kbOpenDirs = nil
            kbBack = []
            await loadKb()
        } catch { failure = error.localizedDescription }
    }

    func revealKbFolder() async {
        do { _ = try await client.kbRevealFolder() }
        catch { failure = error.localizedDescription }
    }

    /// 笔记里原有的题收进题库。不经过模型：题是笔记里写好的问句标题、问答对、「面试」标记、力扣链接，参考答案是笔记原文
    func takeKbCards(file: String) async {
        do {
            let r = try await client.practiceTakeCards(PracticeTakeCardsArg0(file: file, count: 50))
            toast = "已加入题库 \(Int(r.added)) 道"
            if case .page(let slug) = kbFocus { await openKbPage(slug) }
            if case .raw(let id) = kbFocus { await openKbRaw(id) }
            await loadKb()
            await loadPractice()
        } catch { failure = error.localizedDescription }
    }

    /// 大纲、题源里「加入 N 道」：这一块从笔记原有的题里挑几道
    func takeKbCards(kind: PracticeTakeCardsArg0_kind, topic: String, count: Int) async {
        do {
            let r = try await client.practiceTakeCards(PracticeTakeCardsArg0(kind: kind, topic: topic, count: Double(count)))
            toast = r.added > 0 ? "已加入题库 \(Int(r.added)) 道" : "这一块没有可加入的题目"
            await loadPractice()
            if practiceSources != nil { await loadPracticeSources() }
        } catch { failure = error.localizedDescription }
    }

    func openPracticeTab(_ t: PracticePanel.Tab) {
        practiceTabRequest = t
        jumpTo = .practice
    }

    // MARK: 题源

    func loadPracticeSources() async {
        do { practiceSources = try await client.practiceSources() }
        catch { failure = error.localizedDescription }
    }

    /// 按文件夹设「出不出题」「归哪一块」。记在 App 的配置里，知识库文件夹不动
    func setSourceRule(_ rule: PracticeSourceRuleArg0) async {
        do {
            practiceSources = try await client.practiceSourceRule(rule)
            await loadPractice()
        } catch { failure = error.localizedDescription }
    }

    // MARK: 每日练习

    func loadDaily() async {
        do { daily = try await client.dailyGet() }
        catch { failure = error.localizedDescription }
    }

    /// 开始今天这一组。八股和算法混在一起，按组卷时定的顺序出 ——
    /// 再排一遍就把「到期的先上」那条规则打乱了
    func startDaily() async {
        guard let d = daily else { return }
        let left = d.items.filter { !$0.done }.map(\.questionId)
        let ids = left.isEmpty ? d.items.map(\.questionId) : left
        guard !ids.isEmpty else { return }
        do {
            practiceItems = try await client.practiceQueue(PracticeQuery(kind: practiceKind, ids: ids))
            practiceLabel = "今日练习"
            practiceIdx = 0
            lastAttempt = nil
            restartPracticeTimer()
        } catch { failure = error.localizedDescription }
    }

    /// 从知识库出题（不给 files 就由 core 挑笔记）。产出是提案，不进题库
    func quizFromKb(kind: DailyQuizArg0_kind, count: Int, files: [String]? = nil) async {
        busy = true
        defer { busy = false }
        do {
            quiz = try await client.dailyQuiz(DailyQuizArg0(kind: kind, count: Double(count), files: files))
        } catch { failure = error.localizedDescription }
    }

    /// 收下勾中的题，并放进今天这一组。收进来的题可信度是「未核实」，参考是笔记原文
    func acceptQuiz(_ picked: [KbQuizProposal], toToday: Bool = true) async {
        busy = true
        defer { busy = false }
        do {
            let r = try await client.dailyAccept(DailyAcceptArg0(
                items: picked.map {
                    AcceptQuizItem(file: $0.file, question: $0.question, quote: $0.quote,
                                   kind: AcceptQuizItem_kind(rawValue: $0.kind.rawValue) ?? .concept,
                                   difficulty: $0.difficulty.flatMap { AcceptQuizItem_difficulty(rawValue: $0.rawValue) })
                },
                toToday: toToday))
            toast = "已加入题库 \(Int(r.added)) 道" + (toToday ? "，并加入今日练习" : "")
                + (r.rejected > 0 ? "，\(Int(r.rejected)) 道与原文不符" : "")
            quiz = nil
            await loadDaily()
            await loadPractice()
            await loadKb()
        } catch { failure = error.localizedDescription }
    }

    /// 让模型总结今天。只给你看，不存
    func digestToday() async {
        busy = true
        defer { busy = false }
        do { digest = try await client.dailyDigest() }
        catch { failure = error.localizedDescription }
    }

    /// 你点了「保存」才写，只写进练习记录（知识库文件夹不动）
    func saveDigest() async {
        guard let d = digest else { return }
        do {
            _ = try await client.dailySaveDigest(d)
            digest = nil
            toast = "已保存今日小结"
            await loadDaily()
            await loadKb()
        } catch { failure = error.localizedDescription }
    }

    // MARK: 让模型认 Markdown 里的题

    func parseMdWithModel(isPublic: Bool) async -> MdLlmResult? {
        busy = true
        defer { busy = false }
        do { return try await client.drillParseMdLlm(DrillParseMdLlmArg0(public: isPublic, pick: true)) }
        catch {
            failure = error.localizedDescription
            return nil
        }
    }

    func importMdLlm(_ picked: [MdLlmQuestion], real: Bool) async -> DrillImportMdLlmResult? {
        do {
            let r = try await client.drillImportMdLlm(DrillImportMdLlmArg0(
                items: picked.map {
                    DrillImportMdLlmArg0_itemsItem(content: $0.content, quote: $0.quote, answer: $0.answer, topic: $0.topic)
                },
                kind: practiceKind.rawValue,
                fromRealInterview: real))
            await loadPractice()
            await loadDrill()
            await loadDaily()
            return r
        } catch {
            failure = error.localizedDescription
            return nil
        }
    }
}

/// 一页的复习状态，念成人话。状态来自同一张复习表 —— 知识库里不另记一份「我会不会」
enum KbWords {
    static func review(due: Bool, repetitions: Double, lastGrade: Double?) -> (String, Bool) {
        if let g = lastGrade, g < 3 { return ("上次未答出", true) }
        if due && repetitions > 0 { return ("到期", true) }
        if repetitions == 0 && lastGrade == nil { return ("未练习", false) }
        if repetitions >= 2 { return ("已掌握", false) }
        return ("已练习", false)
    }

    static func visibility(_ raw: String) -> String {
        ["public": "公开", "private": "私有", "nda": "保密"][raw] ?? raw
    }

    static func reason(_ r: DailyItem_reason) -> (String, Bool) {
        switch r {
        case .due: return ("到期", true)
        case .weak: return ("上次未答出", true)
        case .fresh: return ("未练习", false)
        case .kb_card: return ("知识库题目", false)
        case .kb_new: return ("今日新题", false)
        }
    }
}

/// 本地图片的内存缓存。键是相对知识库根的路径，所以换文件夹时清空（两个文件夹里都有 `assets/1.png`）
enum KbImageCache {
    static let shared: NSCache<NSString, NSImage> = {
        let c = NSCache<NSString, NSImage>()
        c.countLimit = 200
        return c
    }()
}
