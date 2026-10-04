import AppKit
import SwiftUI

/// 仓库相关的动作。
///
/// 这些操作里有几个是长任务（clone、解压、扫描），它们在 sidecar 里跑，
/// 可以取消。界面上统一用 `busy` 挡住重复点击 —— 连点两下 clone 会得到
/// 两个半成品目录，而不是一个仓库。
extension AppModel {
    func loadRepos() async {
        do {
            repos = try await client.reposList()
            ghStatus = try await client.reposGhStatus()
        } catch {
            failure = error.localizedDescription
        }
    }

    /// 接一个本地目录。路径从系统对话框来 —— 不开「读任意本地路径」的通道给界面
    func addLocalRepo() async {
        guard let dir = await MainActor.run(body: { Panels.pickDir(.object(["title": .string("选择仓库目录")])) })
        else { return }
        await longTask("已添加") {
            // 默认私有：私有代码只走本地模型，宁可事后放宽也不要默认外发
            _ = try await client.reposAddLocal(.init(localPath: dir, visibility: "private"))
        }
    }

    func importArchive() async {
        guard let file = await MainActor.run(body: {
            Panels.pickFile(.object([
                "title": .string("选择压缩包"),
                "extensions": .array([.string("zip"), .string("tgz"), .string("gz")]),
            ]))
        }) else { return }
        await longTask("已导入") {
            _ = try await client.reposImportArchive(.init(file: file, visibility: "private"))
        }
    }

    /// 改一个仓库的可见级。
    ///
    /// **这不是标签，是能力开关** —— `public` 的仓库可以交给云端接入点解析，
    /// `private` / `nda` 只走本机推理服务。接本地目录时默认按 `private` 算
    /// （我们无从知道那份代码能不能外传），但你自己知道，所以要能改。
    func setRepoVisibility(_ fullName: String, _ v: ReposSetVisibilityArg1) async {
        do {
            _ = try await client.reposSetVisibility(fullName, v)
            try await reload()
        } catch { failure = error.localizedDescription }
    }

    func cloneRepo(_ ref: String, isPrivate: Bool) async {
        await longTask("已导入") {
            _ = try await client.reposClone(.init(ref: ref, visibility: isPrivate ? "private" : "public"))
        }
    }

    func removeRepo(_ fullName: String) async {
        await longTask("已移除") { _ = try await client.reposRemove(fullName) }
    }

    /// 结构扫描。**不调模型** —— 模块、文件、commit 归因全是数出来的
    func scanRepo(_ fullName: String) async {
        busy = true
        defer { busy = false }
        do {
            scan = try await client.repomapScan(fullName, nil)
            propose = nil
            repos = try await client.reposList()
        } catch {
            failure = error.localizedDescription
        }
    }

    /// 出候选：把扫描结果写成待确认的主张文件
    func proposeRepo(_ fullName: String) async {
        busy = true
        defer { busy = false }
        do {
            let p = try await client.repomapPropose(fullName, nil)
            propose = p
            // 候选直接进事实库，账本要跟着刷新
            try await reload()
            toast = Int(p.proposed) > 0
                ? "生成了 \(Int(p.proposed)) 条候选要点，请在「经历要点」中确认"
                : "未生成候选要点"
        } catch {
            failure = error.localizedDescription
        }
    }

    func loadGhRepos() async {
        busy = true
        defer { busy = false }
        do { ghRepos = try await client.reposGhList() }
        catch { failure = error.localizedDescription }
    }

    func ghSave(_ token: String) async {
        do {
            let r = try await client.reposGhSaveToken(token)
            ghStatus = try await client.reposGhStatus()
            toast = "已连接 \(r.login)"
        } catch {
            failure = error.localizedDescription
        }
    }

    func ghForget() async {
        do {
            _ = try await client.reposGhForgetToken()
            ghStatus = try await client.reposGhStatus()
            ghRepos = []
            toast = "已移除访问令牌"
        } catch {
            failure = error.localizedDescription
        }
    }

    private func longTask(_ label: String, _ op: () async throws -> Void) async {
        busy = true
        defer { busy = false }
        do {
            try await op()
            await loadRepos()
            toast = label
        } catch {
            failure = error.localizedDescription
        }
    }
}
