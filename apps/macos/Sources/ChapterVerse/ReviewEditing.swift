import SwiftUI

/// 面经与录音的动作。
///
/// 这一块是整个系统唯一真正的闭环：
/// 简历上一条主张 → 被追问 → 答不上来 → 标成准备不足 → 真实面试的进复核清单，账本由你改。
extension AppModel {
    // MARK: 逐题复盘

    func openReview(_ id: String) async {
        do {
            reviewId = id
            writeup = nil
            lastEffects = []
            turns = try await client.ivTurns(id)
            absorbed = try await client.ivAbsorbed(id)
        } catch { failure = error.localizedDescription }
    }

    func closeReview() {
        reviewId = nil
        turns = []
        writeup = nil
        lastEffects = []
    }

    /// 记一场面试。
    ///
    /// **类型不是标签，它改变后果**：真实面试答不上来会进复核清单
    /// （那是关于「现在讲不讲得清」最强的证据），模拟里答砸只标准备不足。账本都不自动改
    func startReview(kind: String, label: String) async {
        do {
            let id = try await client.ivStart(.init(kind: kind, label: label))
            await loadSessions()
            await openReview(id)
            toast = "开始记了，想起一道打一道"
        } catch { failure = error.localizedDescription }
    }

    func addTurn(question: String, claimId: String?) async {
        guard let id = reviewId else { return }
        do {
            _ = try await client.ivAddTurn(.init(
                sessionId: id, question: question, claimId: claimId))
            turns = try await client.ivTurns(id)
            await loadSessions()
        } catch { failure = error.localizedDescription }
    }

    /// 自评一轮。返回的 effects 就是账本里被改动的东西
    func answerReviewTurn(_ turnId: String, answer: String, verdict: String) async {
        do {
            lastEffects = try await client.ivAnswer(.init(
                turnId: turnId, answer: answer, verdict: verdict))
            if let id = reviewId { turns = try await client.ivTurns(id) }
            try await reload()
        } catch { failure = error.localizedDescription }
    }

    func analyzeReview() async {
        guard let id = reviewId else { return }
        busy = true
        defer { busy = false }
        do {
            let r = try await client.ivAnalyze(id, false)
            turns = try await client.ivTurns(id)
            toast = "分析了 \(r.analyzed.count) 轮"
                + (r.skipped.isEmpty ? "" : "，跳过 \(r.skipped.count) 轮（\(r.skipped.map(\.reason).joined(separator: "、"))）")
        } catch { failure = error.localizedDescription }
    }

    /// 生成面经。`publicOnly` 只带你逐轮标过「可公开」的那些 ——
    /// 人是真的会把面经发出去，而一份完整面经里混着雇主的架构细节
    func makeWriteup(publicOnly: Bool) async {
        guard let id = reviewId else { return }
        busy = true
        defer { busy = false }
        do { writeup = try await client.ivWriteup(id, publicOnly) }
        catch { failure = error.localizedDescription }
    }

    /// 标成可以进公开面经。
    ///
    /// 这是公开导出的唯一入口，点这一下就是你在说「这段话里没有雇主内部信息」——
    /// 没有任何自动规则能替你做这个判断
    func markPublic(_ turnId: String, _ on: Bool) async {
        do {
            if on { _ = try await client.ivMarkPublic(turnId) }
            else { _ = try await client.ivUnmarkPublic(turnId) }
            if let id = reviewId { turns = try await client.ivTurns(id) }
        } catch { failure = error.localizedDescription }
    }

    /// 整场收进练习。真实面试的题收进去就是「已核实」，复习时排最前
    func absorbSession() async {
        guard let id = reviewId else { return }
        busy = true
        defer { busy = false }
        do {
            let r = try await client.ivAbsorbSession(id)
            absorbed = try await client.ivAbsorbed(id)
            toast = "收了 \(r.absorbed.count) 道进练习"
                + (r.skipped.isEmpty ? "" : "，跳过 \(r.skipped.count) 道")
            await loadDrill()
        } catch { failure = error.localizedDescription }
    }

    func absorbReviewTurn(_ turnId: String) async {
        do {
            _ = try await client.ivAbsorbTurn(turnId, nil)
            if let id = reviewId { absorbed = try await client.ivAbsorbed(id) }
            await loadDrill()
        } catch { failure = error.localizedDescription }
    }

    // MARK: 录音存档

    func loadRecordings() async {
        do {
            recordings = try await client.recList()
            recEngine = try await client.recEngine()
        } catch { failure = error.localizedDescription }
    }

    /// 导入一份你自己录好的录音。
    ///
    /// 这个工具不录音 —— 选文件、复制进存档、解析时长都在 sidecar 那边完成，
    /// 外壳只负责把「确认」这一步摆在前面
    func importRecording(label: String, jobId: String?) async {
        busy = true
        defer { busy = false }
        do {
            guard let r = try await client.recImport(.init(
                label: label.isEmpty ? nil : label, jobId: jobId)) else { return }  // 取消了选文件
            await loadRecordings()
            if r.needsConversion {
                toast = r.note ?? "存档了，但这个格式本机转写引擎读不了"
            } else {
                // 存的是原件，不再转码 —— 转写时才临时转一份 WAV，用完就删
                toast = "已存档" + (r.deduped ? "，和之前那份是同一个文件" : "")
            }
        } catch { failure = error.localizedDescription }
    }

    /// 转写。`cloud` 为 nil 就是本机 —— 没装本地引擎时的报错本身就是安装指引，
    /// 原样显示给人看，**不会**自己换成云端。云端只在用户这一次选了某个接入点、
    /// 并且在确认框里点了之后才传进来
    func transcribe(_ id: String, cloud: ProviderView? = nil) async {
        busy = true
        defer { busy = false }
        do {
            let r = try await client.recTranscribe(id, cloud.map { RecTranscribeArg1(cloud: $0.id) })
            await loadRecordings()
            let place: String
            switch r.engine {
            case .cloud: place = "云端 \(cloud.map { $0.label.isEmpty ? $0.id : $0.label } ?? "")"
            case .apple_speech: place = "系统语音识别，本机"
            default: place = "\(r.engine.rawValue)，本机"
            }
            toast = "转写完成：\(Int(r.chars)) 字，\(Int(r.segments)) 段（\(place)）"
        } catch { failure = error.localizedDescription }
    }

    /// 让系统下载它那个为长录音做的中文识别模型。只在点了按钮之后才走 ——
    /// 下的是 Apple 的模型、由系统管理，不碰任何一份录音
    func installTranscribeModel() async {
        installingModel = true
        defer { installingModel = false }
        do {
            recEngine = try await client.recInstallEngine()
            toast = "系统转写模型下好了" + (recEngine?.label.map { "：\($0)" } ?? "")
        } catch { failure = error.localizedDescription }
    }

    // MARK: 录音 → 面经
    //
    // 三步各一个函数，都往外抛：错误显示在那张表单里，不是顶上的横幅 ——
    // 横幅被表单挡着，人看不见「为什么切不了」

    /// 确定性脱敏，不调模型。产出是给人审的稿子
    func redactRecording(_ id: String) async throws -> RedactedTranscript {
        try await client.recRedact(id)
    }

    /// 模型切问答。输入是人审过的脱敏稿；走「私有」那一档路由
    func extractTurns(_ id: String, text: String) async throws -> ExtractedTurns {
        try await client.recExtractTurns(.init(recordingId: id, redactedText: text))
    }

    /// 入库，不带自评。返回新建的那一场
    func importTurns(_ id: String, label: String, turns: [(String, String)]) async throws -> String {
        let r = try await client.recImportTurns(.init(
            recordingId: id, label: label,
            turns: turns.map { RecImportTurnsArg0_turnsItem(question: $0.0, answer: $0.1) }))
        await loadSessions()
        toast = "存成了一场面经：\(Int(r.count)) 问。答得怎么样，在逐题复盘里自己判"
        return r.sessionId
    }

    func showTranscript(_ id: String) async {
        do { transcript = try await client.recTranscript(id) }
        catch { failure = error.localizedDescription }
    }

    func setKeep(_ id: String, _ keep: Bool) async {
        do {
            _ = try await client.recKeep(id, keep)
            await loadRecordings()
        } catch { failure = error.localizedDescription }
    }

    func deleteAudio(_ id: String) async {
        do {
            _ = try await client.recDeleteAudio(id)
            await loadRecordings()
            toast = "音频已删，记录那一行留着"
        } catch { failure = error.localizedDescription }
    }
}
