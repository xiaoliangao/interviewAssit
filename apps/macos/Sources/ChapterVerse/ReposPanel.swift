import AppKit
import SwiftUI

/// 代码仓库：主张的来源。
///
/// 链路是「接仓库 → 结构扫描 → 出候选 → 到账本里复核」。这个面板管前三步。
///
/// 两条纪律写在界面上：
///
/// - **结构扫描不调模型。** 模块、文件数、commit 归因全是数出来的，可复算。
///   模型在这一步完全不参与 —— 它只能在后面给算出来的节点贴标签
/// - **归因拿不到就说拿不到。** 没有 git 历史的压缩包，`我的 commit` 是 unavailable，
///   不是 0% —— 「不可归因」和「查明了没参与」是两回事
struct ReposPanel: View {
    @ObservedObject var model: AppModel
    @State private var ghToken = ""
    @State private var showToken = false

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: D.between) {
                PanelHeader(title: "代码仓库", summary: summary) {
                    // 三条路直接摆成三颗按钮，不收进「接一个仓库」菜单：SwiftUI 的 Menu 在这个 App 里
                    // 不认自定义按钮样式（根上传的、直接挂的都不认，永远画成系统的白胶囊 + 蓝箭头；
                    // 同样的代码放进一个空白小程序里却认得，2026-10-04 没查出差在哪）。
                    // 只有三项，摊开还省一次点击
                    HStack(spacing: D.inline) {
                        Button("接本地目录…") { Task { await model.addLocalRepo() } }
                        Button("导入压缩包…") { Task { await model.importArchive() } }
                        if model.ghStatus?.available == true {
                            Button("从 GitHub 拉取…") { Task { await model.loadGhRepos() } }
                        }
                    }
                }

                if model.repos.isEmpty {
                    Empty(text: "还没有接仓库。接一个进来，扫一遍就能得到待复核的主张候选。")
                } else {
                    repoList
                }

                if let s = model.scan { scanResult(s) }
                if let p = model.propose { proposeResult(p) }
                githubBox
            }
            .panelSurface()
        }
        .background(D.paper)
    }

    private var summary: String {
        var parts = ["\(model.repos.count) 个仓库"]
        let broken = model.repos.filter { !$0.exists }.count
        if broken > 0 { parts.append("\(broken) 个找不到了") }
        if let g = model.ghStatus, g.available, let l = g.login { parts.append("GitHub \(l)") }
        return parts.joined(separator: "　")
    }

    // MARK: 仓库列表

    @ViewBuilder private var repoList: some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(model.repos, id: \.full_name) { r in
                LedgerRow(leadWidth: 96) {
                    VStack(alignment: .leading, spacing: 1) {
                        // 可改，不是只读标签：它决定这个仓库能不能交给云端模型解析。
                        // 接本地目录时默认按「私有」算 —— 我们无从知道那份代码
                        // 能不能外传，但你自己知道
                        Picker("", selection: Binding(
                            get: { ReposSetVisibilityArg1(rawValue: r.visibility.rawValue) ?? .private },
                            set: { v in Task { await model.setRepoVisibility(r.full_name, v) } })) {
                            Text("可公开").tag(ReposSetVisibilityArg1.public)
                            Text("私有").tag(ReposSetVisibilityArg1.private)
                            Text("保密").tag(ReposSetVisibilityArg1.nda)
                        }
                        .labelsHidden().controlSize(.small).frame(width: 88)
                        Text(r.source.rawValue).font(D.tiny).foregroundStyle(D.faint)
                    }
                } content: {
                    VStack(alignment: .leading, spacing: 4) {
                        HStack(alignment: .firstTextBaseline, spacing: D.inline) {
                            Text(r.full_name).font(D.bodyEmph)
                            if !r.exists {
                                StateWord(text: "路径没了", owed: true)
                            }
                            Spacer(minLength: D.inline)
                            Button("扫描") { Task { await model.scanRepo(r.full_name) } }
                                .controlSize(.small).disabled(model.busy || !r.exists)
                            Button("出候选") { Task { await model.proposeRepo(r.full_name) } }
                                .controlSize(.small).disabled(model.busy || !r.exists)
                            Button("移除") { Task { await model.removeRepo(r.full_name) } }
                                .controlSize(.small)
                        }
                        HStack(spacing: D.group) {
                            if !r.isGit {
                                // 没有 git 历史 → 归因不可得。这不是 0%
                                StateWord(text: "没有 git 历史，归因不可得", owed: true)
                            } else {
                                Text("我的提交 \(Int(r.myCommits)) / \(Int(r.totalCommits))")
                                    .font(D.small).monospacedDigit().foregroundStyle(D.quiet)
                            }
                            if r.authors.isEmpty {
                                // 作者身份没填对，扫出来的归因全是错的
                                StateWord(text: "没填作者身份", owed: true)
                            } else {
                                Text("身份 \(r.authors.joined(separator: "、"))")
                                    .font(D.small).foregroundStyle(D.faint).lineLimit(1)
                            }
                        }
                    }
                }
                Divider().overlay(D.rule)
            }
        }
    }

    // MARK: 扫描结果

    @ViewBuilder private func scanResult(_ s: ScanView) -> some View {
        VStack(alignment: .leading, spacing: D.group) {
            SectionHead(text: "扫描：\(s.fullName)")
            HStack(spacing: D.between) {
                Figure(value: Int(s.files), label: "文件")
                Figure(value: Int(s.moduleCount), label: "模块")
                Figure(value: Int(s.myCommits), label: "我的提交")
                Figure(value: Int(s.totalCommits), label: "总提交")
            }
            Prose(text: "结构和归因都是数出来的，模型没有参与这一步。", font: D.tiny)
                .foregroundStyle(D.faint)

            if !s.diagnostics.isEmpty {
                VStack(alignment: .leading, spacing: 2) {
                    ForEach(s.diagnostics.indices, id: \.self) { i in
                        Prose(text: s.diagnostics[i], font: D.small).foregroundStyle(D.vermilion)
                    }
                }
            }

            if !s.modules.isEmpty {
                VStack(alignment: .leading, spacing: 0) {
                    ForEach(s.modules.prefix(12), id: \.path) { m in
                        LedgerRow(dense: true, leadWidth: 64) {
                            Text(m.myShare.map { "\(Int($0 * 100))%" } ?? "不可归因")
                                .font(D.small).monospacedDigit()
                                .foregroundStyle(m.myShare == nil ? D.vermilion : D.quiet)
                        } content: {
                            HStack(alignment: .firstTextBaseline, spacing: D.inline) {
                                Text(m.path).font(D.small)
                                Text("\(Int(m.fileCount)) 个文件").font(D.tiny)
                                    .monospacedDigit().foregroundStyle(D.faint)
                            }
                        }
                        Divider().overlay(D.rule)
                    }
                }
            }
        }
    }

    // MARK: 候选

    @ViewBuilder private func proposeResult(_ p: ProposeView) -> some View {
        VStack(alignment: .leading, spacing: D.group) {
            SectionHead(text: "候选", count: Int(p.proposed))
            if Int(p.proposed) == 0 {
                Prose(text: "一条候选都没出。多半是归因拿不到（没有 git 历史），或者作者身份没填对。",
                      font: D.small).foregroundStyle(D.vermilion)
            } else {
                Prose(text: "已经写成 \(p.claimFiles.count) 条待确认的主张。到「主张账本」逐条复核 —— 没复核过的进不了最终简历。",
                      font: D.small)
            }
            if p.boundaryTodo {
                // 边界是「团队成果 vs 我的贡献」，模型写不了
                Prose(text: "候选里的「边界」是空的，要你自己补：这块具体哪部分是你做的。",
                      font: D.small).foregroundStyle(D.vermilion)
            }
            if !p.skipped.isEmpty {
                VStack(alignment: .leading, spacing: 2) {
                    ForEach(p.skipped.indices, id: \.self) { i in
                        let s = p.skipped[i]
                        Prose(text: "跳过 \(s.module)：\(s.reason)", font: D.tiny)
                            .foregroundStyle(D.faint)
                    }
                }
            }
        }
    }

    // MARK: GitHub

    @ViewBuilder private var githubBox: some View {
        VStack(alignment: .leading, spacing: D.group) {
            SectionHead(text: "GitHub")
            if let g = model.ghStatus {
                HStack(spacing: D.inline) {
                    Text(g.available ? "已连接 \(g.login ?? "")" : "没连接")
                        .font(D.small).foregroundStyle(g.available ? D.ink : D.quiet)
                    if g.available && !g.canSeePrivate {
                        Text("看不到私有仓库").font(D.small).foregroundStyle(D.quiet)
                    }
                    if let r = g.reason, !g.available {
                        Text(r).font(D.small).foregroundStyle(D.quiet)
                    }
                    Spacer()
                    if g.hasToken {
                        Button("忘掉令牌", role: .destructive) { Task { await model.ghForget() } }.controlSize(.small)
                    } else {
                        Button(showToken ? "取消" : "填个人令牌") { showToken.toggle() }
                            .controlSize(.small)
                    }
                }
                if showToken && !g.hasToken {
                    HStack(spacing: D.inline) {
                        SecureField("ghp_…", text: $ghToken)
                            .textFieldStyle(.paper).frame(maxWidth: 320)
                        Button("保存") {
                            let t = ghToken
                            ghToken = ""; showToken = false
                            Task { await model.ghSave(t) }
                        }
                        .controlSize(.small).disabled(ghToken.count < 10)
                    }
                    // 令牌进密钥文件（App 数据的 secrets/），库里只存引用名
                    Prose(text: "令牌存在这台机器的 App 数据里（专门记密钥的那个文件，只有你能读、不进备份），数据库里不留。",
                          font: D.tiny).foregroundStyle(D.faint)
                }
                if !model.ghRepos.isEmpty {
                    VStack(alignment: .leading, spacing: 0) {
                        ForEach(model.ghRepos.prefix(20), id: \.fullName) { r in
                            LedgerRow(dense: true, leadWidth: 64) {
                                Text(r.isPrivate ? "私有" : "公开")
                                    .font(D.small).foregroundStyle(D.quiet)
                            } content: {
                                HStack(alignment: .firstTextBaseline, spacing: D.inline) {
                                    Text(r.fullName).font(D.small)
                                    if let l = r.language { Text(l).font(D.tiny).foregroundStyle(D.faint) }
                                    Spacer(minLength: D.inline)
                                    Button("拉下来") { Task { await model.cloneRepo(r.fullName, isPrivate: r.isPrivate) } }
                                        .controlSize(.small).disabled(model.busy)
                                }
                            }
                            Divider().overlay(D.rule)
                        }
                    }
                }
            } else {
                Text("读取中").font(D.small).foregroundStyle(D.quiet)
            }
        }
    }
}
