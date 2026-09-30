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
        session = nil
        turns = []
        lastEffects = []
        await loadSessions()
    }

    /// 说完这一轮，让他接着问。
    ///
    /// 这是「像真实面试」的那一步：不在中间停下来自评，答完就接下一句。
    /// 追问是在 sidecar 那侧生成并当场念出来的，所以回执回到这里时那句话已经在念了 ——
    /// 于是**麦克风紧接着就开**，你可以抢在他念完之前接话，和真人对话一样
    func askFollowUp(_ turnId: String) async {
        let a = mockAnswer.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !a.isEmpty, !thinking else { return }
        thinking = true
        defer { thinking = false }
        stopDictation()
        do {
            _ = try await client.mockFollowup(.init(turnId: turnId, answer: a))
            mockAnswer = ""
            followUpNote = nil
            if let s = session { turns = try await client.ivTurns(s.id) }
            // 他已经在念了。趁这时候把麦克风打开 —— 真实面试里你也不必等他说完
            if canBargeIn { await startDictation() }
        } catch {
            // 追满了、没问出像样的问题、本机模型没起来 —— 这三种都不是故障，
            // 是「这一块到此为止，该你给个自评了」。所以走提示位，不是红色的 failure
            followUpNote = error.localizedDescription
        }
    }

    /// 交答案。听写还开着就先收了 —— 一道题答完了，麦克风没有理由继续开着
    func submitAnswer(_ turnId: String, verdict: String) async {
        stopDictation()
        let a = mockAnswer
        mockAnswer = ""
        dictationPartial = ""
        followUpNote = nil
        await answerTurn(turnId, answer: a, verdict: verdict)
    }

    // MARK: 念题与开口说
    //
    // 这两件事是一件事的两面：面试官在说的时候你能插话，这才叫对话。
    // 所以「念」和「听」共用一个停止入口，而不是各停各的。

    /// 念这道题。**回声消除可用时会同时开着麦克风** ——
    /// 你一开口它就停下来，不用伸手点「停」
    func speakQuestion(_ text: String) async {
        if canBargeIn && !dictating { await startDictation() }
        do { _ = try await client.ttsSpeak(text, nil) }
        catch { failure = error.localizedDescription }
        // 念完了。你从头到尾没出声，就没有理由继续开着麦克风；
        // 出过声说明你正在答，那就让它听下去
        if dictating && !dictation.heardVoice { stopDictation() }
    }

    /// 全停：念的停，听的也停。「停」只停一半会让人以为麦克风已经关了
    func hush() async {
        _ = try? await client.ttsStop()
        stopDictation()
    }

    func toggleDictation() async {
        if dictating { stopDictation() } else { await startDictation() }
    }

    func startDictation() async {
        dictationNote = nil
        if let why = dictation.unavailableReason() { dictationNote = why; return }
        if let why = await dictation.requestAccess() { dictationNote = why; return }

        // 你开口了就把念题那侧停掉。这是打断，不是错误 ——
        // 真实面试里打断面试官也不会有人报错
        dictation.onVoiceStart = { [weak self] in
            Task { @MainActor [weak self] in _ = try? await self?.client.ttsStop() }
        }
        dictation.onPartial = { [weak self] s in self?.dictationPartial = s }
        dictation.onTrouble = { [weak self] why in
            self?.dictationNote = why
            self?.dictating = false
            self?.dictationPartial = ""
        }
        dictation.onFinal = { [weak self] text in
            guard let self else { return }
            self.dictating = false
            self.dictationPartial = ""
            let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !t.isEmpty else { return }
            // 追加而不是覆盖：你可能先打了一段再补一句，
            // 两种输入方式在同一个答案里应该能共存
            if self.mockAnswer.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                self.mockAnswer = t
            } else {
                self.mockAnswer += "\n" + t
            }
            // 说完停两秒 = 这一轮结束，他接着问。
            // **自评不在这里**：真实面试里没有人在每句话之后停下来给自己打分，
            // 而这套系统的自评是那条反向边（改准备度，真实面试的还会进复核清单）——
            // 一块聊完给一次判断，比每轮给一次要值钱得多
            if let id = self.pendingTurn?.id { Task { await self.askFollowUp(id) } }
        }

        dictation.start()
        dictating = dictation.running
        // 回声消除到底开没开起来，只有真开过一次麦克风才知道。
        // 知道之后「边念边听」才敢自动开 —— 在那之前打断得手动点
        if dictating { canBargeIn = dictation.echoCancelled }
    }

    func stopDictation() {
        dictation.stop()
        dictating = false
        dictationPartial = ""
    }
}
