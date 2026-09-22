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
                resumeVersionId: versions.first { $0.adoptedAt != nil }?.id))
        } catch { failure = error.localizedDescription }
    }

    func startMock() async {
        busy = true
        defer { busy = false }
        do {
            let r = try await client.mockStart(.init(
                jobId: detail?.jobId,
                resumeVersionId: versions.first { $0.adoptedAt != nil }?.id))
            mockPlan = nil
            await loadSessions()
            if let s = sessions.first(where: { $0.id == r.sessionId }) { await openSession(s) }
        } catch { failure = error.localizedDescription }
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

    func speak(_ text: String) async {
        do { _ = try await client.ttsSpeak(text, nil) }
        catch { failure = error.localizedDescription }
    }

    func stopSpeaking() async {
        _ = try? await client.ttsStop()
    }
}
