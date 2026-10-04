import SwiftUI

extension AppModel {
    func loadSessions() async {
        do { sessions = try await client.ivSessions() }
        catch { failure = error.localizedDescription }
    }

    /// 先出题给人看，不直接开始。一套题值不值得花半小时，得先让人看见它问什么
    func planMock() async {
        busy = true
        defer { busy = false }
        do {
            mockPlan = try await client.mockPlan(.init(
                jobId: detail?.jobId,
                resumeVersionId: versions.first { $0.adoptedAt != nil }?.id,
                prepPackId: mockPrepPackId))
        } catch { failure = error.localizedDescription }
    }

    func startMock() async {
        busy = true
        defer { busy = false }
        do {
            let r = try await client.mockStart(.init(
                jobId: detail?.jobId,
                resumeVersionId: versions.first { $0.adoptedAt != nil }?.id,
                prepPackId: mockPrepPackId))
            mockPlan = nil
            await loadSessions()
            if let s = sessions.first(where: { $0.id == r.sessionId }) { await openSession(s) }
        } catch { failure = error.localizedDescription }
        warmUpInterviewer()
        // 对话模式下按了「开始」就是要开口了 —— 不必再点一次「开始对话」
        if voice.mode == .talk, session != nil { await voice.start() }
    }

    /// 把本机模型先叫醒，不等它。
    ///
    /// 冷启动要把几个 G 的权重装回内存，十几秒起步 —— 不预热的话那十几秒会整整齐齐
    /// 落在「你答完第一题、等他开口」的那个停顿里，而之后每一轮都只要一两秒。
    /// 失败不报错：没配本机模型是一种正常状态，不该在开场弹一个错
    func warmUpInterviewer() {
        Task { _ = try? await client.mockWarmup() }
    }

    func openSession(_ s: SessionRow) async {
        voice.reset()
        mockWrapUp = false
        do {
            session = s
            turns = try await client.ivTurns(s.id)
            lastEffects = []
        } catch { failure = error.localizedDescription }
    }

    /// 作答 + 自评。返回的 effects 是这一答改动了什么 ——
    /// 只会是 readiness 一类，不会是责任等级
    func answerTurn(_ turnId: String, answer: String, verdict: String) async {
        do {
            lastEffects = try await client.ivAnswer(.init(
                turnId: turnId, answer: answer, verdict: verdict))
            if let s = session { turns = try await client.ivTurns(s.id) }
            // 账本可能被改了准备度，跟着刷新
            try await reload()
        } catch { failure = error.localizedDescription }
    }

    func analyzeSession(_ id: String) async {
        busy = true
        defer { busy = false }
        do {
            let r = try await client.ivAnalyze(id, false)
            turns = try await client.ivTurns(id)
            toast = "分析了 \(r.analyzed.count) 题"
                + (r.skipped.isEmpty ? "" : "，跳过 \(r.skipped.count) 题")
        } catch { failure = error.localizedDescription }
    }

    /// 没答上来的题转进题库，下次复习会碰到
    func absorbTurn(_ turnId: String) async {
        do {
            let r = try await client.ivAbsorbTurn(turnId, nil)
            toast = r.created ? "已加进题库" : "题库里已经有这道了"
        } catch { failure = error.localizedDescription }
    }

    func endMock(_ id: String) async {
        voice.reset()
        mockWrapUp = false
        session = nil
        turns = []
        lastEffects = []
        await loadSessions()
    }

    // MARK: 收尾：逐块过一遍
    //
    // 对话模式下自评留到一场结束后给（DESIGN §8.5.1）。打字模式下当场给的，这里只是摆出来

    /// 这一场的全部块，按题的顺序
    var mockBlocks: [[TurnRow]] {
        turns.filter { $0.parentTurnId == nil }.map { block(of: $0) }
    }

    /// 这一块已经有你的判断了吗。
    ///
    /// 「跳过」分两种：一个字没说就跳过（对话模式点了「跳过这题」）不算判断 ——
    /// 同一块前面几轮要是答过，那几轮还欠一个自评；答了字又选「跳过」才是判断
    func blockVerdict(_ b: [TurnRow]) -> TurnRow_verdict? {
        b.last { t in
            guard let v = t.verdict else { return false }
            return v != .skipped || !(t.answer ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        }?.verdict
    }

    func owesVerdict(_ b: [TurnRow]) -> Bool {
        blockVerdict(b) == nil && b.contains { !($0.answer ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
    }

    /// 给这一块一个自评。落在最后一条有回答的那一轮上 —— 反向边就在这一下走
    func judgeBlock(_ b: [TurnRow], verdict: String) async {
        guard let t = b.last(where: { !($0.answer ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty })
        else { return }
        await answerTurn(t.id, answer: t.answer ?? "", verdict: verdict)
    }

    /// 改一轮的转写。只改字，不碰自评
    func saveAnswerText(_ turnId: String, _ text: String) async {
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !t.isEmpty else { return }
        do {
            _ = try await client.mockSaveAnswer(.init(turnId: turnId, answer: t))
            if let s = session { turns = try await client.ivTurns(s.id) }
        } catch { failure = error.localizedDescription }
    }

    // MARK: 打字模式
    //
    // 对话模式在 MockVoice.swift。这里是退路：一来一回都是你点，面试官出不出声也是你点

    /// 说完这一轮，让他接着问。
    ///
    /// 不在中间停下来自评，答完就接下一句 —— 自评是一整块聊完之后的一次判断。
    /// 追问不再自动念（2026-10-04 起声音归外壳）：打字模式是给不方便出声的时候用的，
    /// 想听就点「念给我听」
    func askFollowUp(_ turnId: String) async {
        // 听写还开着就先收 —— 收的那一下会把最后一句追加进答案框
        if voice.dictating { voice.stopDictation() }
        let a = mockAnswer.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !a.isEmpty, !thinking else { return }
        thinking = true
        defer { thinking = false }
        do {
            _ = try await client.mockFollowup(.init(turnId: turnId, answer: a))
            mockAnswer = ""
            followUpNote = nil
            if let s = session { turns = try await client.ivTurns(s.id) }
        } catch {
            // 追满了、没问出像样的问题、本机模型没起来 —— 这三种都不是故障，
            // 是「这一块到此为止，该你给个自评了」。所以走提示位，不是红色的 failure
            followUpNote = error.localizedDescription
        }
    }

    /// 交答案。听写还开着就先收了 —— 一道题答完了，麦克风没有理由继续开着
    func submitAnswer(_ turnId: String, verdict: String) async {
        if voice.dictating { voice.stopDictation() }
        voice.hush()
        let a = mockAnswer
        mockAnswer = ""
        followUpNote = nil
        await answerTurn(turnId, answer: a, verdict: verdict)
    }
}
