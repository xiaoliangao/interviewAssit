import SwiftUI

extension PrepPackView: Identifiable {}

/// 备战包的动作（plan S2.3）。
///
/// 生成是人的动作 —— 这里没有任何「排期一建就自动生成」的路径。
/// 材料没变时 core 不会新建，回执里的 notice 原样说给人听
extension AppModel {
    /// 打开某一版。版本清单一起取回来，sheet 里要能切「第 N 版 / 共 M 版」
    func openPrep(_ id: String) async {
        do {
            let v = try await client.prepGet(id)
            prepVersions = try await client.prepList(v.applicationId)
            prepPack = v
        } catch { failure = error.localizedDescription }
    }

    /// 生成一版。`scheduleId` 是从今日页那一场点进来的时候带上的
    func createPrep(_ applicationId: String, scheduleId: String? = nil) async {
        busy = true
        defer { busy = false }
        do {
            let v = try await client.prepCreate(.init(applicationId: applicationId, scheduleId: scheduleId))
            prepVersions = try await client.prepList(applicationId)
            prepPack = v
            toast = v.notice ?? "已生成备面资料第 \(Int(v.revision)) 版"
            // 今日页和投递管线上的入口要跟着变成「打开」
            upcoming = try await client.schedUpcoming(14)
            if applyPrep?.applicationId == applicationId || applyPrep == nil {
                applyPrep = try await client.prepLatest(applicationId)
            }
        } catch { failure = error.localizedDescription }
    }

    /// 只存备注。冻结物不动
    func savePrepNote(_ id: String, _ note: String) async {
        do {
            _ = try await client.prepNote(id, note.isEmpty ? nil : note)
            prepPack = try await client.prepGet(id)
            toast = "已保存备注"
        } catch { failure = error.localizedDescription }
    }

    /// 模拟面试页：选中的这个岗位有没有备战包
    func loadJobPrep() async {
        guard let job = detail?.jobId else { jobPrep = nil; return }
        do { jobPrep = try await client.prepForJob(job) }
        catch { jobPrep = nil }
    }

    /// 「按这个包出一套题」：关掉 sheet，切到模拟面试，按冻结的材料出题
    func mockFromPrep(_ id: String) async {
        mockPrepPackId = id
        prepPack = nil
        jumpTo = .mock
        await planMock()
    }
}
