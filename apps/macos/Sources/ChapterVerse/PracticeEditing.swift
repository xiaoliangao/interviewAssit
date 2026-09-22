import AppKit
import SwiftUI

/// 练习 / 题库 / 学习路线的动作。
///
/// 这三块共用同一张复习表。**两套互不知情的记录会让「我到底会不会这道题」
/// 有两个答案，那比没有记录更糟** —— 所以自己挑着练的结果和到期复习的结果
/// 回流到同一处，只是入口不同。
extension AppModel {
    // MARK: 读

    func loadPractice() async {
        do {
            practiceBoard = try await client.practiceBoard(
                PracticeBoardArg0(rawValue: practiceKind.rawValue) ?? .concept)
        } catch { failure = error.localizedDescription }
    }

    func loadDrill() async {
        do {
            due = try await client.drillDue(50)
            dueIdx = 0
            drillBoard = try await client.drillBoard()
            drillClaims = try await client.drillClaims()
        } catch { failure = error.localizedDescription }
    }

    func loadTracks() async {
        do { tracks = try await client.tracksBoard() }
        catch { failure = error.localizedDescription }
    }

    func switchKind(_ k: PracticeQuery_kind) async {
        practiceKind = k
        await loadPractice()
    }

    // MARK: 自己挑着练

    /// 开一组练习。`weakOnly` 是「只练错过的」。
    ///
    /// 和「今天该复习」的分工：这条路由你说了算，不管到不到期；
    /// 那条由 SM-2 排期说了算
    func startPractice(topic: String?, label: String,
                       weakOnly: Bool = false, as kind: PracticeQuery_kind? = nil) async {
        if let kind, kind != practiceKind { practiceKind = kind }
        do {
            practiceItems = try await client.practiceQueue(PracticeQuery(
                kind: practiceKind, topic: topic, weakOnly: weakOnly, limit: 40))
            practiceLabel = label
            practiceIdx = 0
            lastAttempt = nil
            startPracticeTimer()
        } catch { failure = error.localizedDescription }
    }

    func quitPractice() async {
        practiceTimer?.cancel()
        practiceTimer = nil
        practiceItems = nil
        await loadPractice()
    }

    /// 自评。分数由你填，这里只负责把它和用时、卡在哪一起记下去。
    ///
    /// 返回的 `counted` 要显示出来 —— 不到期的题答对了不改下次时间，
    /// 不说明的话人会以为白练了
    func gradePractice(_ grade: Double, note: String) async {
        guard let items = practiceItems, practiceIdx < items.count else { return }
        practiceTimer?.cancel()
        practiceTimer = nil
        do {
            lastAttempt = try await client.practiceAttempt(PracticeAttemptArg0(
                questionId: items[practiceIdx].id,
                grade: grade,
                // 只有算法题带用时。八股题传个秒数进去等于给它定了个「该多快」
                seconds: practiceKind == .algorithm ? Double(practiceSeconds) : nil,
                note: note.isEmpty ? nil : note))
            if practiceIdx + 1 < items.count {
                practiceIdx += 1
                startPracticeTimer()
            } else {
                practiceItems = []
            }
        } catch { failure = error.localizedDescription }
    }

    private func startPracticeTimer() {
        practiceTimer?.cancel()
        practiceSeconds = 0
        guard practiceKind == .algorithm else { return }
        practiceTimer = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 1_000_000_000)
                if Task.isCancelled { return }
                self?.practiceSeconds += 1
            }
        }
    }

    // MARK: 今天该复习

    func gradeDue(_ grade: Double) async {
        guard let list = due, dueIdx < list.count else { return }
        do {
            let r = try await client.drillGrade(list[dueIdx].id, grade)
            lastDrill = "下次 \(Int(r.dueInDays)) 天后（\(r.nextReviewAt.prefix(10))）"
            if dueIdx + 1 < list.count { dueIdx += 1 } else { await loadDrill() }
            drillBoard = try await client.drillBoard()
        } catch { failure = error.localizedDescription }
    }

    // MARK: 录题

    /// 手工录一道题。
    ///
    /// **来源必填。** 大厂真题和不知哪抄来的题复习优先级不一样，
    /// 而没有来源的题进了库就再也分不清了
    func addQuestion(content: String, topic: String?, sourceType: String, sourceRef: String,
                     kind: PracticeQuery_kind?, difficulty: String?, url: String?) async {
        do {
            let r = try await client.drillAdd(DrillAddArg0(
                content: content,
                topic: topic,
                sourceType: sourceType,
                sourceRef: sourceRef,
                kind: kind.flatMap { DrillAddArg0_kind(rawValue: $0.rawValue) },
                difficulty: difficulty.flatMap { DrillAddArg0_difficulty(rawValue: $0) },
                url: url))
            toast = r.created ? "已加进题库"
                : (r.upgraded ? "这题已有，可信度提升了" : "这题已经在库里了")
            await loadPractice()
            await loadDrill()
        } catch { failure = error.localizedDescription }
    }

    // MARK: 扩展题库
    //
    // 产出是**提案**，不入库。库里每道题都必须有来源，而模型生成的题
    // 来源就是模型 —— 人点过「收进来」之后，来源才是真话。

    func expandQuestions(topic: String, seeking: String, difficulty: String) async -> ExpandResult? {
        busy = true
        defer { busy = false }
        do {
            return try await client.drillExpand(DrillExpandArg0(
                seeking: DrillExpandArg0_seeking(rawValue: seeking) ?? .社招,
                difficulty: DrillExpandArg0_difficulty(rawValue: difficulty) ?? .medium,
                topic: topic,
                kind: practiceKind.rawValue))
        } catch {
            failure = error.localizedDescription
            return nil
        }
    }

    /// 收进题库。收进来的题可信度是「未核实」—— 它没被任何一场真实面试验证过
    func acceptExpanded(_ picked: [ProposedQuestion], seeking: String, difficulty: String) async -> Int {
        busy = true
        defer { busy = false }
        var n = 0
        do {
            for p in picked {
                _ = try await client.drillAcceptExpanded(DrillAcceptExpandedArg0(
                    content: p.content,
                    fromId: p.fromId,
                    seeking: DrillAcceptExpandedArg0_seeking(rawValue: seeking) ?? .社招,
                    difficulty: DrillAcceptExpandedArg0_difficulty(rawValue: difficulty) ?? .medium))
                n += 1
            }
        } catch { failure = error.localizedDescription }
        await loadPractice()
        return n
    }

    // MARK: 从 Markdown 导题
    //
    // 解析是确定性的，不让模型碰：导进来的是你自己整理的笔记，标题分了块、
    // 条目就是题，结构本身已经把答案写明白了。让模型再读一遍只会多两种失败 ——
    // 漏掉条目，以及顺手「改进」你的措辞。

    /// 选文件、读、解析都在 sidecar 那边走完 ——
    /// 界面这一层没有「读任意本地文件」的通道
    func pickMarkdown() async -> MdParseResult? {
        do { return try await client.drillPickMd() }
        catch {
            failure = error.localizedDescription
            return nil
        }
    }

    // MARK: 个人知识库

    /// 知识库这一组**只有读**。想往回写的时候先想一遍：那个目录是用户自己
    /// 维护的，CV 往里塞一行「已导入」就等于替他改了笔记。
    func vaultConfig() async -> VaultConfigResult? {
        do { return try await client.vaultConfig() }
        catch { failure = error.localizedDescription; return nil }
    }

    func pickVault() async -> VaultConfigResult? {
        do {
            guard let c = try await client.vaultPick() else { return nil }
            return VaultConfigResult(version: c.version, root: c.root, include: c.include, marker: c.marker)
        } catch { failure = error.localizedDescription; return nil }
    }

    func saveVault(root: String, include: [String], marker: String) async -> VaultConfigResult? {
        do {
            let c = try await client.vaultSave(
                VaultSaveArg0(root: root, include: include, marker: marker))
            return VaultConfigResult(version: c.version, root: c.root, include: c.include, marker: c.marker)
        } catch { failure = error.localizedDescription; return nil }
    }

    func forgetVault() async {
        do { _ = try await client.vaultForget() }
        catch { failure = error.localizedDescription }
    }

    func scanVault() async -> VaultScan? {
        do { return try await client.vaultScan() }
        catch { failure = error.localizedDescription; return nil }
    }

    func importVault(ids: [String]) async -> VaultImportResult? {
        do {
            let r = try await client.vaultImport(VaultImportArg0(ids: ids))
            await loadPractice()
            await loadDrill()
            return r
        } catch { failure = error.localizedDescription; return nil }
    }

    func importMarkdown(lines: [Int], real: Bool) async -> DrillImportMdResult? {
        do {
            let r = try await client.drillImportMd(DrillImportMdArg0(
                lines: lines.map(Double.init),
                kind: practiceKind.rawValue,
                fromRealInterview: real))
            await loadPractice()
            await loadDrill()
            return r
        } catch {
            failure = error.localizedDescription
            return nil
        }
    }

    // MARK: 学习路线

    func addTrackPoint(_ trackId: String, _ stageId: String, _ index: Int) async {
        do {
            let r = try await client.tracksAddPoint(trackId, stageId, Double(index))
            toast = r.created ? "已加进题库" : "这条已经在题库里了"
            await loadTracks()
            await loadPractice()
        } catch { failure = error.localizedDescription }
    }

    func addTrackExercise(_ trackId: String, _ stageId: String, _ exerciseId: String) async {
        do {
            let r = try await client.tracksAddExercise(trackId, stageId, exerciseId)
            toast = r.created ? "已加进题库" : "这道练习已经在题库里了"
            await loadTracks()
            await loadPractice()
        } catch { failure = error.localizedDescription }
    }

    func removeTrack(_ id: String) async {
        do {
            _ = try await client.tracksRemoveCustom(id)
            toast = "已删掉这条路线，题库里的题没跟着删"
            await loadTracks()
        } catch { failure = error.localizedDescription }
    }

    /// 让模型从一份 Markdown 笔记排出学习顺序。
    ///
    /// 这一步确实需要判断 —— 同一份 Redis 笔记「该按什么顺序学、哪一段是分水岭」
    /// 没有写在文件里。但阅读链接只能从这份文件里已经出现过的 URL 里挑：
    /// 模型编一个看起来很像的文档地址，是这类任务最常见也最难发现的错误
    func designTrack(id: String, label: String, stackTerms: [String]) async -> TracksDesignMdResult? {
        busy = true
        defer { busy = false }
        do {
            let r = try await client.tracksDesignMd(TracksDesignMdArg0(
                id: id, label: label, stackTerms: stackTerms))
            await loadTracks()
            return r
        } catch {
            failure = error.localizedDescription
            return nil
        }
    }

    // MARK: 今日

    func loadGuards() async {
        do { guards = try await client.guardList() }
        catch { failure = error.localizedDescription }
    }

    /// 采集。串行、限频，遇风控即停 —— 这些都在 core 那边，
    /// 界面只负责把结果说清楚：抓了多少、进了多少、哪个源出错了
    func collect(source: String? = nil) async {
        busy = true
        defer { busy = false }
        do {
            let rs = try await client.sourcesCollect(source)
            let newJobs = rs.reduce(0) { $0 + Int($1.newJobs) }
            let failed = rs.filter { !$0.ok }
            // 出错的源要指名道姓。「1 个源出错」查不出是哪一个，
            // 而采集器坏掉是常态不是意外
            toast = "采完了：新增 \(newJobs) 个"
                + (failed.isEmpty ? "" : "，出错的源：" + failed.map(\.sourceId).joined(separator: "、"))
            try await reload()
            await loadSources()
        } catch { failure = error.localizedDescription }
    }

    func scoreJobs() async {
        busy = true
        defer { busy = false }
        do {
            let r = try await client.scoreRun(nil)
            toast = "打了 \(Int(r.count)) 个岗位的分"
            try await reload()
        } catch { failure = error.localizedDescription }
    }

    /// 首轮放行。这一票只有你能投 —— 系统能做的只是把第一次压到 1 条
    func bless(_ platform: String, _ note: String) async {
        busy = true
        defer { busy = false }
        do {
            _ = try await client.guardBless(platform, note)
            await loadGuards()
            toast = "已放行，\(platform) 之后按正常节奏跑"
        } catch { failure = error.localizedDescription }
    }

    func unlockGuard(_ platform: String) async {
        busy = true
        defer { busy = false }
        do {
            _ = try await client.guardUnlock(platform)
            await loadGuards()
            toast = "已解锁"
        } catch { failure = error.localizedDescription }
    }

    /// 在浏览器里打开推荐阅读。
    ///
    /// 这些站点的内容不进这个仓库 —— 抄进来既碰版权又会立刻过时，
    /// 链接过去反而永远是最新的
    nonisolated func openLink(_ url: String) {
        guard let u = URL(string: url) else { return }
        NSWorkspace.shared.open(u)
    }
}
