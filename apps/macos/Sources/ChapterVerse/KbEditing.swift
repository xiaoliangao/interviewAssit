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
            for t in [ProvidersGateArg0.kb_ingest, .kb_quiz, .practice_digest, .md_extract] {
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
            toast = r.deduped ? "这份资料之前收过了，没有多存一份" : "收进知识库的原件了。下一步：让模型整理"
            await loadKb()
            await openKbRaw(r.raw.id)
        } catch { failure = error.localizedDescription }
    }

    func importKbFolder() async {
        busy = true
        defer { busy = false }
        do {
            guard let r = try await client.kbImportFolder() else { return }
            toast = "收进 \(Int(r.added)) 份原件"
                + (r.deduped > 0 ? "，\(Int(r.deduped)) 份之前收过" : "")
                + (r.skipped.isEmpty ? "" : "，跳过 \(r.skipped.count) 个")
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
            toast = "写进知识库 \(r.written.count) 页：" + r.written.map(\.title).joined(separator: "、")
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
            toast = "这份提案放弃了，知识库没动"
            await loadKb()
        } catch { failure = error.localizedDescription }
    }

    /// 页面里写好的面试题收进题库。不经过模型，题和答案是页面结构切出来的
    func importPageQuestions(_ slug: String?) async {
        do {
            let r = try await client.kbImportPageQuestions(KbImportPageQuestionsArg0(slug: slug))
            toast = "收进题库 \(Int(r.added)) 道，其中 \(Int(r.withAnswer)) 道带着页面里的答案"
                + (r.skippedDuplicates > 0 ? "；\(Int(r.skippedDuplicates)) 道已经在库里" : "")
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
            practiceLabel = "今天这一组"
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
            toast = "收进题库 \(Int(r.added)) 道" + (toToday ? "，放进了今天这一组" : "")
                + (r.rejected > 0 ? "；\(Int(r.rejected)) 道核不上页面原文，没收" : "")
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
            toast = "今天的小结存下了，知识库日志里也记了一条"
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
        if let g = lastGrade, g < 3 { return ("上次没答上", true) }
        if due && repetitions > 0 { return ("到期", true) }
        if repetitions == 0 && lastGrade == nil { return ("还没练过", false) }
        if repetitions >= 2 { return ("稳", false) }
        return ("练过", false)
    }

    static func visibility(_ raw: String) -> String {
        ["public": "可公开", "private": "私有", "nda": "保密"][raw] ?? raw
    }

    static func reason(_ r: DailyItem_reason) -> (String, Bool) {
        switch r {
        case .due: return ("到期", true)
        case .weak: return ("上次没答上", true)
        case .fresh: return ("没练过", false)
        case .kb_new: return ("今天新出的", false)
        }
    }
}
