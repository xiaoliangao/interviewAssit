import SwiftUI

extension AppModel {
    /// 地址是不是回环。界面据此决定要不要问「这上面跑的是什么」。
    ///
    /// 这里只做和 core 一样的字面量判断（`visibilityForEndpoint`），
    /// 不做 DNS 解析 —— 两边口径必须一致，否则界面说能到 nda、
    /// 实际路由按 public 走，那比不显示更糟
    var pIsLoopback: Bool {
        guard let h = URLComponents(string: pBaseUrl)?.host?.lowercased() else { return false }
        return ["localhost", "127.0.0.1", "::1", "0.0.0.0", "[::1]"].contains(h)
    }

    /// 路由报的是 `api:xxx` 这种内部名；上屏用设置里起的名字
    func providerName(_ ref: String) -> String {
        guard let p = settings?.providers.first(where: { $0.routeId == ref || $0.id == ref }) else { return ref }
        return p.label.isEmpty ? p.model : p.label
    }

    func loadSettings() async {
        do {
            settings = try await client.settingsRead()
            mailStatus = try await client.mailStatus()
        } catch { failure = error.localizedDescription }
    }

    func loadProviderDraft(_ p: ProviderView) {
        pEditingId = p.id
        pLabel = p.label
        pProtocol = p.protocol.rawValue
        pBaseUrl = p.baseUrl
        pModel = p.model
        pLocalEngine = p.localEngine?.rawValue ?? ""
        pAcceptsPrivate = p.acceptsPrivate ?? false
        pAcceptsRecordings = p.acceptsRecordings ?? false
        pAudioModel = p.audioModel ?? ""
        connTest = nil
    }

    private var providerDraft: ProviderView {
        ProviderView(
            // 新建时用名字派生 id；已有的保持不变，否则会变成新增一个
            id: pEditingId.isEmpty
                ? pLabel.lowercased().replacingOccurrences(of: " ", with: "-")
                : pEditingId,
            label: pLabel,
            protocol: ProviderView_protocol(rawValue: pProtocol) ?? .openai,
            baseUrl: pBaseUrl,
            model: pModel,
            enabled: true,
            // 只有回环地址才带上它。非回环地址传过去也会被 sidecar 丢掉 ——
            // 那种情况下字节确实离开了这台机器，声明什么都不改变这件事
            localEngine: pIsLoopback ? ProviderView_localEngine(rawValue: pLocalEngine) : nil,
            acceptsPrivate: pAcceptsPrivate,
            // Anthropic 协议没有转写接口，传过去也会被 sidecar 丢掉
            acceptsRecordings: pProtocol == "openai" && pAcceptsRecordings,
            audioModel: pProtocol == "openai" && !pAudioModel.isEmpty ? pAudioModel : nil)
    }

    func saveProvider(key: String?) async {
        do {
            _ = try await client.providersSave(providerDraft, key)
            await loadSettings()
            toast = "已保存"
        } catch { failure = error.localizedDescription }
    }

    func removeProvider(_ id: String) async {
        do {
            _ = try await client.providersRemove(id)
            await loadSettings()
        } catch { failure = error.localizedDescription }
    }

    func testProvider(_ p: ProviderView) async {
        busy = true
        defer { busy = false }
        do {
            let t = try await client.providersTest(p)
            connTest = t
            toast = t.ok ? "\(p.label) 连接成功（\(Int(t.latencyMs)) ms）" : "\(p.label) 连接失败：\(t.detail)"
        } catch { failure = error.localizedDescription }
    }

    func saveMail(user: String, host: String, password: String) async {
        do {
            _ = try await client.mailSave(.init(user: user, host: host, password: password))
            await loadSettings()
            toast = "已连接"
        } catch { failure = error.localizedDescription }
    }

    func forgetMail() async {
        do {
            _ = try await client.mailForget()
            await loadSettings()
        } catch { failure = error.localizedDescription }
    }

    /// 只读扫一遍。扫出来的东西写成**待确认**事件，不直接改投递状态
    func scanMail() async {
        busy = true
        defer { busy = false }
        do {
            let r = try await client.mailScan(nil)
            await loadApply()
            // seen 是看了多少封，written 是写成了多少条待确认事件 —— 两个数都要说，
            // 不然「扫了 200 封」看起来像干了很多事，其实可能一条都没提出来
            toast = "已检查 \(Int(r.seen)) 封邮件，识别出 \(Int(r.written)) 条进展"
                + (Int(r.ambiguous) > 0 ? "，\(Int(r.ambiguous)) 条无法匹配投递" : "")
        } catch { failure = error.localizedDescription }
    }

    func makeBackup() async {
        busy = true
        defer { busy = false }
        do {
            if let r = try await client.backupCreate(nil) {
                toast = "备份完成：\(Int(r.fileCount)) 个文件，\(Int(r.bytes) / 1024 / 1024) MB"
            }
        } catch { failure = error.localizedDescription }
    }

    func pickBackup() async {
        do {
            guard let r = try await client.backupPick() else { return }
            backupPicked = r.ok
                ? "备份有效：\(String(r.createdAt.prefix(10)))，\(Int(r.fileCount)) 个文件。"
                : "备份无效：缺少 \(r.missing.count) 个文件，\(r.corrupt.count) 个文件已损坏。"
            if r.ok {
                let go = await MainActor.run {
                    Panels.confirm(.object([
                        "title": .string("从备份恢复？"),
                        "message": .string("从备份恢复？"),
                        "detail": .string("当前数据会被保留在原位置旁边，应用将重新启动。密钥和邮箱密码不在备份中，恢复后需重新填写。"),
                        "confirmLabel": .string("恢复并重启"),
                    ]))
                }
                if go == 1 { _ = try await client.backupRestore() }
            }
        } catch { failure = error.localizedDescription }
    }
}
