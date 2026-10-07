import SwiftUI

/// 知识库与每日练习的动作（DESIGN §9.7，2026-10-04）。
///
/// 两条规矩在这一层看得见：
///
/// - **模型写的东西先给人看。** 整理（`proposeKb`）只产出一份提案，`applyKb` 只写人勾中的那几页；
///   出题（`quizFromKb`）和小结（`digestToday`）同理，收下 / 存下才落地
/// - **缺什么在点之前说。** `gate(_:)` 按真实路由问一遍，不发生成请求 ——
///   「敏感级不够」和「压根没有接入点」是两句不同的话，出路也不同
extension AppModel {
    // MARK: 读

    func loadKb() async {
        do {
            kb = try await client.kbOverview()
            // 三个会用到模型的入口一次问齐。按 private 问：上传的资料默认就是 private
            for t in [ProvidersGateArg0.kb_ingest, .kb_query, .kb_quiz, .practice_digest, .md_extract] {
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

    // MARK: 原件

    /// 选文件在 sidecar 那边弹 —— 外壳没有「读任意本地文件」的通道
    func uploadKb() async {
        do {
            guard let r = try await client.kbUpload() else { return }
            toast = r.deduped ? "该资料已存在" : "已上传，可使用 AI 整理"
            await loadKb()
            await openKbRaw(r.raw.id)
        } catch { failure = error.localizedDescription }
    }

    // MARK: 文件夹

    /// 知识库就是你选的那个文件夹，App 不拷贝。选文件夹在 sidecar 那边弹，可以当场新建一个空的
    func chooseKbFolder() async {
        busy = true
        defer { busy = false }
        do {
            guard let r = try await client.kbChooseFolder() else { return }
            toast = Self.folderToast(r)
            kbFocus = .overview
            kbAnswer = nil
            KbImageCache.shared.removeAllObjects()
            kbOpenDirs = nil
            kbBack = []
            await loadKb()
        } catch { failure = error.localizedDescription }
    }

    func useDefaultKbFolder() async {
        do {
            let r = try await client.kbUseDefaultFolder()
            toast = Self.folderToast(r)
            kbFocus = .overview
            kbAnswer = nil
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

    private static func folderToast(_ r: ChooseKbFolderResult) -> String {
        let made = r.created.contains("wiki") && r.created.contains("raw") ? "，已按模板初始化" : ""
        return "知识库：\(r.folder.name)\(made)。\(Int(r.pages)) 页，\(Int(r.raws)) 份资料"
    }

    // MARK: 提问

    /// 对着知识库提问。回答只给你看，不落盘
    func askKb(_ question: String) async {
        let q = question.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !q.isEmpty else { return }
        kbAsking = true
        defer { kbAsking = false }
        do { kbAnswer = try await client.kbAsk(q) }
        catch { failure = error.localizedDescription }
    }

    /// 回答存成资料，出一份整理建议 —— 照旧在 sheet 里勾了才写
    func saveKbAnswer() async {
        guard let a = kbAnswer else { return }
        do {
            kbProposal = try await client.kbSaveAnswer(a)
            kbAnswer = nil
            await loadKb()
        } catch { failure = error.localizedDescription }
    }

    func setKbVisibility(_ id: String, _ v: KbSetVisibilityArg1) async {
        do {
            _ = try await client.kbSetVisibility(id, v)
            await loadKb()
            await openKbRaw(id)
        } catch { failure = error.localizedDescription }
    }

    // MARK: 整理

    /// 让模型提一份整理方案。**不写任何文件** —— 提案出来了要你逐页看
    func proposeKb(_ rawId: String) async {
        busy = true
        defer { busy = false }
        do {
            kbProposal = try await client.kbPropose(rawId)
            await loadKb()
        } catch { failure = error.localizedDescription }
    }

    func openProposal(_ id: String) async {
        do { kbProposal = try await client.kbProposal(id) }
        catch { failure = error.localizedDescription }
    }

    /// 只写勾中的那几页。这是模型产出落到文件的唯一一条路
    func applyKb(_ id: String, _ slugs: [String]) async -> Bool {
        busy = true
        defer { busy = false }
        do {
            let r = try await client.kbApply(id, slugs)
            toast = "已写入 \(r.written.count) 页：" + r.written.map(\.title).joined(separator: "、")
            kbProposal = nil
            await loadKb()
            if let first = r.written.first { await openKbPage(first.slug) }
            return true
        } catch {
            failure = error.localizedDescription
            return false
        }
    }

    func discardKb(_ id: String) async {
        do {
            _ = try await client.kbDiscard(id)
            kbProposal = nil
            toast = "已放弃整理建议"
            await loadKb()
        } catch { failure = error.localizedDescription }
    }

    /// 页面里写好的面试题收进题库。不经过模型，题和答案是页面结构切出来的
    func importPageQuestions(_ slug: String?) async {
        do {
            let r = try await client.kbImportPageQuestions(KbImportPageQuestionsArg0(slug: slug))
            toast = "已加入题库 \(Int(r.added)) 道，其中 \(Int(r.withAnswer)) 道含答案"
                + (r.skippedDuplicates > 0 ? "，\(Int(r.skippedDuplicates)) 道已存在" : "")
            await loadKb()
            if let slug { await openKbPage(slug) }
            await loadPractice()
            await loadDaily()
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

    /// 从知识库出题。产出是提案，不进题库
    func quizFromKb(kind: DailyQuizArg0_kind, count: Int, slugs: [String]? = nil) async {
        busy = true
        defer { busy = false }
        do {
            quiz = try await client.dailyQuiz(DailyQuizArg0(kind: kind, count: Double(count), slugs: slugs))
        } catch { failure = error.localizedDescription }
    }

    /// 收下勾中的题，并放进今天这一组。收进来的题可信度是「未核实」，参考是页面原文
    func acceptQuiz(_ picked: [KbQuizProposal], toToday: Bool = true) async {
        busy = true
        defer { busy = false }
        do {
            let r = try await client.dailyAccept(DailyAcceptArg0(
                items: picked.map {
                    AcceptQuizItem(page: $0.page, question: $0.question, quote: $0.quote,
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

    /// 你点了「存下」才写：练习记录里一份，知识库日志里一条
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
