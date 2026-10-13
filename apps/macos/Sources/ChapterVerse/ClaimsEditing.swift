import Foundation

/// 经历要点的另外几条写路径（2026-10-13）：补个人贡献、填核对清单、改参与程度、手写一条、从旧简历导入。
///
/// 以前要点只能从代码仓库长出来，长出来的个人贡献是待填模板而界面里没有输入框 ——
/// 正式版见到模板就拦，于是从界面走不通到一份能发出去的简历。
/// 规矩都在 core：新建的一律待确认、越级用词当场拦、导入只收原文、参与程度只能沿用或调低
extension AppModel {
    func setBoundary(_ id: String, _ text: String) async {
        await writeClaim("个人贡献已保存") { _ = try await client.claimsSetBoundary(id, text) }
    }

    func setDetails(_ id: String, _ d: ClaimDetailsInput) async {
        await writeClaim("核对清单已保存") { _ = try await client.claimsSetDetails(id, d) }
    }

    /// 账本里改参与程度的唯一一条路，原因必填（core 也会挡）
    func setLevel(_ id: String, _ level: ClaimsSetLevelArg1, _ note: String) async {
        await writeClaim("参与程度已改为「\(level.rawValue)」") { _ = try await client.claimsSetLevel(id, level, note) }
    }

    /// 报错留在 sheet 里给人看，不弹到全局：越级用词这种错，得对着刚写的那句话改
    func createClaim(_ d: ClaimDraftInput) async -> String? {
        do {
            _ = try await client.claimsCreate(d)
            try await reload()
            toast = "已添加"
            return nil
        } catch {
            return error.localizedDescription
        }
    }

    func claimSections() async -> [ClaimSection] {
        (try? await client.claimsSections()) ?? []
    }

    func loadClaimGate() async {
        gates[ProvidersGateArg0.claim_extract.rawValue] = try? await client.providersGate(.claim_extract, .private)
    }

    func extractResume(_ text: String) async -> (ResumeExtract?, String?) {
        busy = true
        defer { busy = false }
        do { return (try await client.claimsExtractResume(text), nil) }
        catch { return (nil, error.localizedDescription) }
    }

    func importResume(_ text: String, _ picks: [ResumeImportPick]) async -> ResumeImportResult? {
        do {
            let r = try await client.claimsImportResume(ClaimsImportResumeArg0(text: text, items: picks))
            try await reload()
            return r
        } catch {
            failure = error.localizedDescription
            return nil
        }
    }

    /// 同 `write`：写完立刻重读，真实结果只有重读才知道
    private func writeClaim(_ label: String, _ op: () async throws -> Void) async {
        do {
            try await op()
            try await reload()
            toast = label
        } catch {
            failure = error.localizedDescription
        }
    }
}
