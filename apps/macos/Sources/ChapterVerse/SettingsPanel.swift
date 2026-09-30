import SwiftUI

/// 设置：只放真配置，不放运营数据。
///
/// 这一页只有「配模型接入点」「连邮箱」「备份」三件需要动手的事。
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
                mailBox
                backupBox
            }
            .panelSurface()
        }
        .background(D.paper)
    }

    private var summary: String {
        guard let s = model.settings else { return "读取中" }
        var parts = ["\(s.providers.count) 个接入点"]
        if s.keychain == .none { parts.append("钥匙串不可用") }
        if s.configError != nil { parts.append("配置有问题") }
        return parts.joined(separator: "　")
    }

    // MARK: 模型接入点

    @ViewBuilder private var providersBox: some View {
        VStack(alignment: .leading, spacing: D.group) {
            HStack {
                SectionHead(text: "模型接入点")
                Spacer()
                Button("加一个") {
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
                if s.keychain == .none {
                    // 钥匙串不可用时拒绝保存，不退化成写文件
                    Prose(text: "这台机器上的系统钥匙串不可用，所以没法保存 key。不会退而把它写进文件里。",
                          font: D.small).foregroundStyle(D.vermilion)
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
                                Text("含私有").font(D.tiny).foregroundStyle(D.quiet)
                                    .help("你声明过允许它处理私有内容；保密级仍然只走本机")
                            }
                            if p.acceptsRecordings == true, let m = p.audioModel, !m.isEmpty {
                                Text("可转写录音").font(D.tiny).foregroundStyle(D.quiet)
                                    .help("你声明过允许把面试录音发给它（\(m)）。每次转写还会再问一遍")
                            }
                            if p.hasKey == true, let h = p.keyHint {
                                Text("key …\(h)").font(D.tiny).foregroundStyle(D.faint)
                            } else {
                                StateWord(text: "没填 key", owed: true)
                            }
                            // 地址够了但身份没填 —— 这是最容易被误会成「已经是本地了」的状态
                            if p.loopback == true && p.kind != .local {
                                StateWord(text: "没说明跑的是什么", owed: true)
                                    .help("回环地址也可能是转发到云端的中转，所以仍按可公开对待")
                            }
                            if let used = p.usedFor, !used.isEmpty {
                                Text("\(used.count) 个任务用它").font(D.tiny).foregroundStyle(D.faint)
                            } else {
                                Text("没有任务用它").font(D.tiny).foregroundStyle(D.faint)
                            }
                            Button("测一下") { Task { await model.testProvider(p) } }.controlSize(.small)
                            Button("改") { editing = p; key = "" }.controlSize(.small)
                            Button("删") { Task { await model.removeProvider(p.id) } }.controlSize(.small)
                        }
                    }
                    Divider().overlay(D.rule)
                }

                if !s.builtins.isEmpty {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("这台机器上自带的").font(D.small).foregroundStyle(D.quiet)
                        ForEach(s.builtins.indices, id: \.self) { i in
                            let b = s.builtins[i]
                            HStack(spacing: D.inline) {
                                Text(b.id).font(D.tiny)
                                Text(b.model).font(D.tiny).foregroundStyle(D.faint)
                                // 「没装」要上朱：侧栏那个朱色徽标说的就是这件事，
                                // 页面里对应那一行却是灰的，两边对不上
                                if b.available {
                                    Text("可用").font(D.tiny).foregroundStyle(D.faint)
                                } else {
                                    StateWord(text: "没装", owed: true)
                                }
                            }
                        }
                    }
                }

                // 这条不是提示，是这个系统的隐私模型
                Prose(text: "云端接入点默认只处理可公开的内容。私有代码和面试回答要对某个接入点单独打开；面试录音另有一栏，勾了之后每次转写还要再确认一遍；保密级的只走本机模型 —— 没配本机模型时它们会被拦下，那是正确行为。",
                      font: D.tiny).foregroundStyle(D.faint)
            }
        }
        .sheet(item: $editing) { p in providerSheet(p) }
    }

    private func vis(_ v: String) -> String {
        ["public": "可公开", "private": "私有", "nda": "保密"][v] ?? v
    }

    @ViewBuilder private func providerSheet(_ p: ProviderView) -> some View {
        VStack(alignment: .leading, spacing: D.group) {
            Text(p.id.isEmpty ? "加一个接入点" : "改接入点").font(D.sectionTitle)
            Grid(alignment: .leading, horizontalSpacing: D.inline, verticalSpacing: D.inline) {
                GridRow {
                    Text("名字").font(D.small).foregroundStyle(D.quiet)
                    TextField("我的 GPT", text: $model.pLabel).textFieldStyle(.roundedBorder)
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
                    TextField("https://…", text: $model.pBaseUrl).textFieldStyle(.roundedBorder)
                }
                GridRow {
                    Text("模型").font(D.small).foregroundStyle(D.quiet)
                    TextField("gpt-4o-mini", text: $model.pModel).textFieldStyle(.roundedBorder)
                }
                GridRow {
                    Text("Key").font(D.small).foregroundStyle(D.quiet)
                    SecureField(p.hasKey == true ? "不填就保持原样" : "sk-…", text: $key)
                        .textFieldStyle(.roundedBorder)
                }
                // 只在回环地址上问。非回环地址问了也没用 ——
                // 那种情况下字节确实离开了这台机器，声明什么都不改变它
                if model.pIsLoopback {
                    GridRow {
                        Text("跑的是什么").font(D.small).foregroundStyle(D.quiet)
                        Picker("", selection: $model.pLocalEngine) {
                            Text("没说明").tag("")
                            Text("Ollama").tag("ollama")
                            Text("LM Studio").tag("lmstudio")
                            Text("vLLM").tag("vllm")
                            Text("llama.cpp").tag("llamacpp")
                            Text("其它本机推理服务").tag("other")
                        }.labelsHidden()
                    }
                }
            }
            .frame(width: 420)

            // 地址是必要条件，不是充分条件 —— 这一段必须说清为什么还要多问一句
            if model.pIsLoopback {
                Prose(text: model.pLocalEngine.isEmpty
                      ? "这是回环地址，但没说明上面跑的是什么，所以仍然只按「可公开」对待。127.0.0.1 上也可能是一条转发到云端的中转 —— 从地址上看不出区别。选一个之后它才能处理私有代码和保密内容。"
                      : "按本机模型对待，能处理私有和保密内容。这是你的声明，不是系统证实的 —— 换掉这个端口后面的服务，记得回来改这里。",
                      font: D.tiny)
                    .foregroundStyle(model.pLocalEngine.isEmpty ? D.vermilion : D.faint)
                    .frame(width: 420)
            } else {
                VStack(alignment: .leading, spacing: 6) {
                    Toggle("允许它处理我的私有内容", isOn: $model.pAcceptsPrivate)
                        .font(D.small)
                    // 说清抬到哪儿为止。「打开隐私开关」这种说法会让人以为
                    // 从此什么都能发出去，而 nda 那一档是不动的
                    Prose(text: model.pAcceptsPrivate
                          ? "本机代码、面试回答这类会发给它。**保密级的不会** —— 标了保密的仓库仍然只走本机推理服务；面试录音另有下面那一栏。private 是你自己的东西，nda 是你对别人的承诺。"
                          : "默认只发可公开的内容。打开之后，本机代码和面试回答也会发给它 —— 保密级的仍然不会。",
                          font: D.tiny)
                        .foregroundStyle(D.faint)
                }
                .frame(width: 420, alignment: .leading)
            }

            // 录音单独一栏，不跟「私有内容」走：私有内容是你自己的东西，
            // 录音里有面试官的声音。只对 OpenAI 协议有意义 —— Anthropic 没有转写接口
            if model.pProtocol == "openai" {
                VStack(alignment: .leading, spacing: 6) {
                    Toggle("允许把面试录音发给它转写", isOn: $model.pAcceptsRecordings)
                        .font(D.small)
                    if model.pAcceptsRecordings {
                        TextField("转写用的模型，如 whisper-1 / gpt-4o-transcribe", text: $model.pAudioModel)
                            .textFieldStyle(.roundedBorder)
                    }
                    Prose(text: "这和「允许处理私有内容」是两个不同的决定：私有内容是你自己的东西；录音里有对方的声音，这是你替对方做的决定，工具证实不了对方同意过。所以单独一栏、单独勾，勾了之后每次转写还要再确认一遍。",
                          font: D.tiny)
                        .foregroundStyle(D.faint)
                }
                .frame(width: 420, alignment: .leading)
            }

            HStack {
                if let t = model.connTest {
                    Text(t.ok ? "连上了 \(Int(t.latencyMs))ms" : t.detail)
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
                .buttonStyle(.borderedProminent)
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
                        if !m.hasPassword { StateWord(text: "没有密码", owed: true) }
                        Spacer()
                        Button("扫一遍") { Task { await model.scanMail() } }
                            .controlSize(.small).disabled(model.busy)
                        Button("断开") { Task { await model.forgetMail() } }.controlSize(.small)
                    }
                    // 只读扫描，写成待确认事件等你点
                    Prose(text: "只读取，不回信、不删信。扫出来的面试邀约和拒信会写成待确认的事件，要你在投递管线里点确认才算数。",
                          font: D.tiny).foregroundStyle(D.faint)
                } else {
                    Grid(alignment: .leading, horizontalSpacing: D.inline, verticalSpacing: D.inline) {
                        GridRow {
                            Text("邮箱").font(D.small).foregroundStyle(D.quiet)
                            TextField("you@example.com", text: $mailUser).textFieldStyle(.roundedBorder)
                        }
                        GridRow {
                            Text("IMAP 服务器").font(D.small).foregroundStyle(D.quiet)
                            TextField("imap.example.com", text: $mailHost).textFieldStyle(.roundedBorder)
                        }
                        GridRow {
                            Text("密码").font(D.small).foregroundStyle(D.quiet)
                            SecureField("应用专用密码", text: $mailPass).textFieldStyle(.roundedBorder)
                        }
                    }
                    .frame(maxWidth: 420)
                    Button("连上") {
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
            Prose(text: "投递记录、事件、题库、复习进度这些重采不回来的东西都在备份里。API key 和邮箱密码不在——它们在系统钥匙串里，恢复之后要重新填一次。",
                  font: D.tiny).foregroundStyle(D.faint)
            if let b = model.backupPicked {
                Prose(text: b, font: D.small).foregroundStyle(D.quiet)
            }
        }
    }
}

extension ProviderView: Identifiable {}
