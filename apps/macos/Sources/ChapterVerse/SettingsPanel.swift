import SwiftUI

/// 设置：只放真配置，不放运营数据。
///
/// 这一页只有「配模型接入点」「选本机推理」「连邮箱」「备份」四件需要动手的事。
/// 解释性的东西放回各自的面板 —— 早先这页铺着任务路由表和隐私约束清单，
/// 全都只能看不能改，结果是唯一需要动手的那件事淹在解释文字里。
///
/// **敏感级不提供放开的开关。** `api:*` 只能处理可公开的内容，`local:*` 才能到保密级。
/// 这不是默认值，是硬编码 —— 私有代码没配本地模型时解析失败是正确行为，不是故障。
struct SettingsPanel: View {
    @ObservedObject var model: AppModel
    @State private var editing: ProviderView?
    @State private var key = ""
    @State private var mailUser = ""
    @State private var mailHost = ""
    @State private var mailPass = ""

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: D.between) {
                PanelHeader(title: "设置", summary: summary)
                providersBox
                if let l = model.settings?.local { LocalInferenceBox(model: model, local: l) }
                mailBox
                backupBox
            }
            .panelSurface()
        }
        .background(D.paper)
    }

    private var summary: String {
        guard let s = model.settings else { return "正在读取…" }
        var parts = ["\(s.providers.count) 个模型服务"]
        if s.configError != nil { parts.append("配置有误") }
        return parts.joined(separator: "　")
    }

    // MARK: 模型接入点

    @ViewBuilder private var providersBox: some View {
        VStack(alignment: .leading, spacing: D.group) {
            HStack {
                SectionHead(text: "模型服务")
                Spacer()
                Button("添加…") {
                    editing = ProviderView(id: "", label: "", protocol: .openai,
                                           baseUrl: "https://api.openai.com/v1",
                                           model: "", enabled: true)
                    key = ""
                }
                .controlSize(.small)
            }

            if let s = model.settings {
                if let e = s.configError {
                    Prose(text: e, font: D.small).foregroundStyle(D.vermilion)
                }

                ForEach(s.providers, id: \.id) { p in
                    LedgerRow(dense: true, leadWidth: 96) {
                        Text(p.maxVisibility.map { vis($0.rawValue) } ?? "—")
                            .font(D.small).foregroundStyle(D.quiet)
                    } content: {
                        HStack(alignment: .firstTextBaseline, spacing: D.inline) {
                            VStack(alignment: .leading, spacing: 1) {
                                Text("\(p.label)　\(p.model)").font(D.small)
                                Text(p.baseUrl).font(D.tiny).foregroundStyle(D.faint).lineLimit(1)
                            }
                            Spacer(minLength: D.inline)
                            if p.acceptsPrivate == true {
                                Text("可处理私有内容").font(D.tiny).foregroundStyle(D.quiet)
                                    .help("保密内容仍仅使用本地模型")
                            }
                            if p.acceptsRecordings == true, let m = p.audioModel, !m.isEmpty {
                                Text("可转写录音").font(D.tiny).foregroundStyle(D.quiet)
                                    .help("允许转写面试录音（\(m)），每次转写前会确认")
                            }
                            if p.hasKey == true, let h = p.keyHint {
                                Text("Key …\(h)").font(D.tiny).foregroundStyle(D.faint)
                            } else if p.loopback != true {
                                // 本机服务默认不校验 key，那一行上朱就是在催人做一件不用做的事
                                StateWord(text: "未填写密钥", owed: true)
                            }
                            // 地址够了但身份没填 —— 这是最容易被误会成「已经是本地了」的状态
                            if p.loopback == true && p.kind != .local {
                                StateWord(text: "未指定服务类型", owed: true)
                                    .help("未指定时按云端服务处理，仅发送公开内容")
                            }
                            if let used = p.usedFor, !used.isEmpty {
                                Text("用于 \(used.count) 项功能").font(D.tiny).foregroundStyle(D.faint)
                            } else {
                                Text("未使用").font(D.tiny).foregroundStyle(D.faint)
                            }
                            Button("测试连接") { Task { await model.testProvider(p) } }.controlSize(.small)
                            Button("编辑…") { editing = p; key = "" }.controlSize(.small)
                            Button("删除") { Task { await model.removeProvider(p.id) } }.controlSize(.small)
                        }
                    }
                    Divider().overlay(D.rule)
                }

                // 这条不是提示，是这个系统的隐私模型
                Prose(text: "云端模型服务默认只处理公开内容，可在编辑中允许处理私有内容或面试录音。保密内容始终只使用本地模型。",
                      font: D.tiny).foregroundStyle(D.faint)
            }
        }
        .paperSheet(item: $editing) { p in providerSheet(p) }
    }

    private func vis(_ v: String) -> String {
        ["public": "公开", "private": "私有", "nda": "保密"][v] ?? v
    }

    @ViewBuilder private func providerSheet(_ p: ProviderView) -> some View {
        VStack(alignment: .leading, spacing: D.group) {
            Text(p.id.isEmpty ? "添加模型服务" : "编辑模型服务").font(D.sectionTitle)
            Grid(alignment: .leading, horizontalSpacing: D.inline, verticalSpacing: D.inline) {
                GridRow {
                    Text("名称").font(D.small).foregroundStyle(D.quiet)
                    TextField("例：我的 GPT", text: $model.pLabel).textFieldStyle(.paper)
                }
                GridRow {
                    Text("协议").font(D.small).foregroundStyle(D.quiet)
                    Picker("", selection: $model.pProtocol) {
                        Text("OpenAI 兼容").tag("openai")
                        Text("Anthropic").tag("anthropic")
                    }.labelsHidden()
                }
                GridRow {
                    Text("地址").font(D.small).foregroundStyle(D.quiet)
                    TextField("https://…", text: $model.pBaseUrl).textFieldStyle(.paper)
                }
                GridRow {
                    Text("模型").font(D.small).foregroundStyle(D.quiet)
                    TextField("gpt-4o-mini", text: $model.pModel).textFieldStyle(.paper)
                }
                GridRow {
                    Text("Key").font(D.small).foregroundStyle(D.quiet)
                    SecureField(p.hasKey == true ? "留空保持不变" : "sk-…", text: $key)
                        .textFieldStyle(.paper)
                }
                // 只在回环地址上问。非回环地址问了也没用 ——
                // 那种情况下字节确实离开了这台机器，声明什么都不改变它
                if model.pIsLoopback {
                    GridRow {
                        Text("服务类型").font(D.small).foregroundStyle(D.quiet)
                        Picker("", selection: $model.pLocalEngine) {
                            Text("未指定").tag("")
                            Text("Ollama").tag("ollama")
                            Text("LM Studio").tag("lmstudio")
                            Text("vLLM").tag("vllm")
                            Text("llama.cpp").tag("llamacpp")
                            Text("其他本地服务").tag("other")
                        }.labelsHidden()
                    }
                }
            }
            .frame(width: 420)

            // 地址是必要条件，不是充分条件 —— 这一段必须说清为什么还要多问一句
            if model.pIsLoopback {
                Prose(text: model.pLocalEngine.isEmpty
                      ? "本机地址可能是转发到云端的代理，未指定服务类型时仅处理公开内容。指定后可处理私有和保密内容。"
                      : "将作为本地模型，可处理私有和保密内容。如更换了该端口上的服务，请同步修改。",
                      font: D.tiny)
                    .foregroundStyle(model.pLocalEngine.isEmpty ? D.vermilion : D.faint)
                    .frame(width: 420)
            } else {
                VStack(alignment: .leading, spacing: 6) {
                    Toggle("允许处理私有内容", isOn: $model.pAcceptsPrivate)
                        .font(D.small)
                    // 说清抬到哪儿为止。「打开隐私开关」这种说法会让人以为
                    // 从此什么都能发出去，而 nda 那一档是不动的
                    Prose(text: model.pAcceptsPrivate
                          ? "私有代码、面试回答等内容会发送给此服务。保密内容不会发送。"
                          : "默认仅发送公开内容。开启后，私有代码和面试回答也会发送，保密内容不会发送。",
                          font: D.tiny)
                        .foregroundStyle(D.faint)
                }
                .frame(width: 420, alignment: .leading)
            }

            // 录音单独一栏，不跟「私有内容」走：私有内容是你自己的东西，
            // 录音里有面试官的声音。只对 OpenAI 协议有意义 —— Anthropic 没有转写接口
            if model.pProtocol == "openai" {
                VStack(alignment: .leading, spacing: 6) {
                    Toggle("允许转写面试录音", isOn: $model.pAcceptsRecordings)
                        .font(D.small)
                    if model.pAcceptsRecordings {
                        TextField("转写模型，例：whisper-1", text: $model.pAudioModel)
                            .textFieldStyle(.paper)
                    }
                    Prose(text: "录音包含面试官的声音，因此需要单独开启，每次转写前还会再次确认。",
                          font: D.tiny)
                        .foregroundStyle(D.faint)
                }
                .frame(width: 420, alignment: .leading)
            }

            HStack {
                if let t = model.connTest {
                    Text(t.ok ? "连接成功（\(Int(t.latencyMs)) ms）" : t.detail)
                        .font(D.small)
                        .foregroundStyle(t.ok ? D.quiet : D.vermilion)
                }
                Spacer()
                Button("取消") { editing = nil; model.connTest = nil }
                Button("保存") {
                    let k = key
                    editing = nil; key = ""
                    Task { await model.saveProvider(key: k.isEmpty ? nil : k) }
                }
                .buttonStyle(.ink)
                .disabled(model.pLabel.isEmpty || model.pModel.isEmpty)
            }
            .frame(width: 420)
        }
        .padding(D.page)
        .onAppear { model.loadProviderDraft(p) }
    }

    // MARK: 邮箱

    @ViewBuilder private var mailBox: some View {
        VStack(alignment: .leading, spacing: D.group) {
            SectionHead(text: "邮箱")
            if let m = model.mailStatus {
                if let a = m.account {
                    HStack(spacing: D.inline) {
                        Text("\(a.user)　\(a.host)").font(D.small)
                        if !m.hasPassword { StateWord(text: "未填写密码", owed: true) }
                        Spacer()
                        Button("检查邮件") { Task { await model.scanMail() } }
                            .controlSize(.small).disabled(model.busy)
                        Button("断开") { Task { await model.forgetMail() } }.controlSize(.small)
                    }
                    // 只读扫描，写成待确认事件等你点
                    Prose(text: "仅读取邮件。识别出的面试邀请和拒信会作为待确认进展，在「投递进度」中确认后生效。",
                          font: D.tiny).foregroundStyle(D.faint)
                } else {
                    Grid(alignment: .leading, horizontalSpacing: D.inline, verticalSpacing: D.inline) {
                        GridRow {
                            Text("邮箱").font(D.small).foregroundStyle(D.quiet)
                            TextField("you@example.com", text: $mailUser).textFieldStyle(.paper)
                        }
                        GridRow {
                            Text("IMAP 服务器").font(D.small).foregroundStyle(D.quiet)
                            TextField("imap.example.com", text: $mailHost).textFieldStyle(.paper)
                        }
                        GridRow {
                            Text("密码").font(D.small).foregroundStyle(D.quiet)
                            SecureField("应用专用密码", text: $mailPass).textFieldStyle(.paper)
                        }
                    }
                    .frame(maxWidth: 420)
                    Button("连接") {
                        let u = mailUser, h = mailHost, p = mailPass
                        mailPass = ""
                        Task { await model.saveMail(user: u, host: h, password: p) }
                    }
                    .controlSize(.small)
                    .disabled(mailUser.isEmpty || mailHost.isEmpty || mailPass.isEmpty)
                }
            }
        }
    }

    // MARK: 备份

    @ViewBuilder private var backupBox: some View {
        VStack(alignment: .leading, spacing: D.group) {
            SectionHead(text: "备份")
            HStack(spacing: D.inline) {
                Button("备份到…") { Task { await model.makeBackup() } }.controlSize(.small)
                Button("从备份恢复…") { Task { await model.pickBackup() } }.controlSize(.small)
            }
            // 凭据不跟着备份走
            Prose(text: "备份包含投递记录、题库和复习进度等数据。密钥和邮箱密码不在备份中，恢复后需重新填写。",
                  font: D.tiny).foregroundStyle(D.faint)
            if let b = model.backupPicked {
                Prose(text: b, font: D.small).foregroundStyle(D.quiet)
            }
        }
    }
}

extension ProviderView: Identifiable {}
