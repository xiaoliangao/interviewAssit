import SwiftUI

/// 设置页「本机推理」一节。
///
/// 以前这里列的是一个内置接入点：「local:ollama　qwen2.5-coder:7b　没装」。机器上什么都没装时
/// 它也照样在，看起来像一个配好了、只是坏掉的东西，还点名了一个用户从没选过的模型 ——
/// 于是人会去怀疑自己是不是装过什么。现在：没检测到就直说没检测到，并说清它管什么、
/// 没有它会怎样、怎么装；检测到了就把那一家里真有的模型列出来让人挑。挑之前路由里没有它。
///
/// 错误信息（保密级被拦下时）指的就是这一节的名字，改标题要连那边一起改。
struct LocalInferenceBox: View {
    @ObservedObject var model: AppModel
    let local: LocalInferenceView
    /// 每一家下拉框里此刻指着的模型。没动过就跟着已选的那个
    @State private var picks: [String: String] = [:]

    var body: some View {
        VStack(alignment: .leading, spacing: D.group) {
            HStack(alignment: .firstTextBaseline) {
                SectionHead(text: "本地模型")
                headline
                Spacer()
                Button("重新检测") { Task { await model.rescanLocal() } }
                    .controlSize(.small)
                    .disabled(model.busy)
            }

            if anythingToList {
                VStack(alignment: .leading, spacing: 0) {
                    ForEach(local.engines, id: \.engine) { e in
                        engineRow(e)
                        Divider().overlay(D.rule)
                    }
                }
            }
            if !local.others.isEmpty {
                Text("手动添加的本地服务：\(local.others.joined(separator: "、"))")
                    .font(D.small).foregroundStyle(D.quiet)
            }

            // 这一段回答「它是干什么的」。没有它时被拦下的那些步骤，人第一次碰到时
            // 只会看到一句报错 —— 这里得先把「这是故意的」说在前面
            Prose(text: "保密的仓库和经历要点只交给本地模型处理。未配置本地模型时，涉及保密内容的功能不可用，私有和公开内容不受影响。",
                  font: D.tiny).foregroundStyle(D.faint)

            if !anythingToList && local.others.isEmpty {
                Prose(text: "安装 Ollama 或 LM Studio 并下载模型，保持运行后点「重新检测」。LM Studio 需在 Developer 页面开启本地服务。",
                      font: D.tiny).foregroundStyle(D.faint)
                HStack(spacing: D.group) {
                    ForEach(local.engines, id: \.engine) { e in
                        Button("\(e.label) 官网 ↗") { model.openLink(e.site) }.buttonStyle(.note)
                    }
                }
            }
            if local.engines.contains(where: \.running) {
                // 「回环地址是必要条件，不是充分条件」落到界面上就是这一句：
                // 选的那一下就是声明，而声明证实不了端口后面是什么
                Prose(text: "选择后，保密内容将交给该模型处理。请确认该服务确实在本机运行。",
                      font: D.tiny).foregroundStyle(D.faint)
            }
        }
    }

    /// 两家都没开、也都没选过 —— 列两行「没开」不如一句「没有检测到」
    private var anythingToList: Bool {
        local.engines.contains { $0.running || $0.chosen != nil }
    }

    /// 标题旁那一句结论。只有「开着却还没选」和「选的不在了」上朱 ——
    /// 没装不是欠账：不碰保密级内容的人一辈子都不需要它
    @ViewBuilder private var headline: some View {
        let chosen = local.engines.filter { $0.chosen != nil }
        if let e = chosen.first(where: { $0.running && $0.chosen?.missing == false }), let c = e.chosen {
            StateWord(text: "使用中：\(e.label) · \(c.model)")
        } else if let e = chosen.first(where: { $0.chosen?.missing == true }), let c = e.chosen {
            StateWord(text: "\(e.label) 中找不到 \(c.model)", owed: true)
        } else if let e = chosen.first, let c = e.chosen {
            StateWord(text: "\(e.label) · \(c.model)（未运行）")
        } else if !local.others.isEmpty {
            StateWord(text: "使用手动添加的服务")
        } else if let e = local.engines.first(where: { $0.running && !$0.models.isEmpty }) {
            StateWord(text: "已检测到 \(e.label)，请选择模型", owed: true)
        } else if let e = local.engines.first(where: \.running) {
            StateWord(text: "已检测到 \(e.label)，暂无模型")
        } else {
            StateWord(text: "未检测到")
        }
    }

    /// 不用 LedgerRow：它的左栏按顶对齐，而这一行右边有下拉框，正文被它撑着往下沉，
    /// 「Ollama」和「开着 · 2 个模型」就不在一条线上了
    @ViewBuilder private func engineRow(_ e: LocalEngineView) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: D.group) {
            Text(e.label).font(D.small).frame(width: 96, alignment: .leading)
            HStack(alignment: .firstTextBaseline, spacing: D.inline) {
                if !e.running {
                    Text(e.chosen.map { "未运行 · 已选择 \($0.model)" } ?? "未运行")
                        .font(D.small).foregroundStyle(D.quiet)
                    Spacer(minLength: D.inline)
                } else if e.models.isEmpty {
                    Text("运行中，暂无模型。请在 \(e.label) 中下载模型")
                        .font(D.small).foregroundStyle(D.quiet)
                    Spacer(minLength: D.inline)
                } else {
                    Text("运行中 · \(e.models.count) 个模型").font(D.small).foregroundStyle(D.quiet)
                    Spacer(minLength: D.inline)
                    Picker("", selection: pick(e)) {
                        // 没选过时停在这一格，而不是默认指着列表第一个 ——
                        // 那等于替人挑了，正是这一节要去掉的东西
                        if e.chosen == nil || e.chosen?.missing == true {
                            Text("选择模型").tag("")
                        }
                        ForEach(e.models, id: \.self) { m in Text(m).tag(m) }
                    }
                    .labelsHidden().controlSize(.small)
                    .frame(maxWidth: 220)
                    let p = pick(e).wrappedValue
                    let same = p == e.chosen?.model && e.chosen?.missing == false
                    if e.chosen == nil && !local.configured {
                        // 一个还没做的决定：唯一的主操作
                        Button("使用") { Task { await model.useLocalModel(e.engine, p) } }
                            .buttonStyle(.ink).controlSize(.small)
                            .disabled(p.isEmpty || model.busy)
                    } else if e.chosen == nil {
                        // 已经在用另一家了：这一家只是备选，不该和主操作争视线
                        Button("同时使用") { Task { await model.useLocalModel(e.engine, p) } }
                            .controlSize(.small)
                            .disabled(p.isEmpty || model.busy)
                    } else {
                        Button("切换") { Task { await model.useLocalModel(e.engine, p) } }
                            .controlSize(.small)
                            .disabled(p.isEmpty || same || model.busy)
                    }
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(.vertical, 6)
    }

    private func pick(_ e: LocalEngineView) -> Binding<String> {
        Binding(
            get: {
                if let p = picks[e.engine.rawValue] { return p }
                if let c = e.chosen, !c.missing { return c.model }
                return ""
            },
            set: { picks[e.engine.rawValue] = $0 })
    }
}

extension AppModel {
    /// 人在某一家那一行亲手挑了一个模型。sidecar 那边会现探一次，只收此刻真有的
    func useLocalModel(_ engine: LocalEngineView_engine, _ name: String) async {
        guard !name.isEmpty, let arg = ProvidersUseLocalArg0(rawValue: engine.rawValue) else { return }
        busy = true
        defer { busy = false }
        do {
            let r = try await client.providersUseLocal(arg, name)
            await loadSettings()
            toast = "保密内容将使用本地模型 \(r.model)"
        } catch { failure = error.localizedDescription }
    }

    /// 「再找一次」。探测就在读设置那一跳里，重读一遍就是重探一遍
    func rescanLocal() async {
        busy = true
        defer { busy = false }
        await loadSettings()
        guard let l = settings?.local else { return }
        let up = l.engines.filter(\.running).map(\.label)
        toast = up.isEmpty ? "未检测到本地模型服务" : "已检测到 \(up.joined(separator: "、"))"
    }
}
