import AppKit
import PDFKit
import SwiftUI

/// 简历面板底部的模板一栏：左边一列卡片（缩略图 + 简介，自己滚），右边是选中那一套的整页。
///
/// 照 BOSS 列表页的样子排：左边扫一眼挑，右边细看。以前是一张点开就比窗口还高的 sheet，
/// 后来是铺满版心的两列大缩略图 —— 挑到第五排时右边那一页早就滚出屏幕了。
/// 现在两栏各自滚、整块高度固定：挑哪张都看得见它的整页。
///
/// 只有名字和一句描述是不够的。「深蓝小标题配细下划线」读十遍也想象不出那张纸 ——
/// 选模板是一个看图的决定。
///
/// 缩略图的底一律是白的，深色模式下也是：它画的是要打印出来的那张纸，
/// 不是界面的一部分。所以纸上的字用固定的灰，不用随外观变的 `D.quiet` ——
/// 那个在深色下是浅色，印在白纸上就看不见了。
struct TemplateGallery: View {
    @ObservedObject var model: AppModel
    /// 右边正在看哪一套。没点过就看生成用的那一套 —— 进来第一眼就是「我现在用的长什么样」
    @State private var viewing: String?
    @State private var importing = false

    static let listWidth: CGFloat = 300
    /// 整块的高度。一屏放得下、又让右边那页至少露出大半张；再高就得滚面板才看得到底
    static let height: CGFloat = 660

    var body: some View {
        VStack(alignment: .leading, spacing: D.group) {
            HStack(alignment: .firstTextBaseline, spacing: D.group) {
                SectionHead(text: "模板", count: model.templates.count)
                Spacer()
                Picker("", selection: $model.previewSource) {
                    Text("示例内容").tag(TemplatesPreviewArg1.sample)
                    Text("我的内容").tag(TemplatesPreviewArg1.mine)
                }
                .pickerStyle(.segmented).labelsHidden().frame(width: 168)
                .help("示例内容是编的；我的内容用你的档案和最近一版的正文")
                Button("导入模板…") { importing = true }.controlSize(.small)
            }
            Prose(text: model.previewSource == .sample
                  ? "示例内容是编出来的，只为看版式。在左边挑一套，右边就是它的整页。"
                  : "用你的档案和最近一版简历的正文排。只在这台机器上排，不存档，退出就删。",
                  font: D.small)
                .foregroundStyle(D.quiet)
            if let p = model.previewProblem {
                Prose(text: p, font: D.small).foregroundStyle(D.vermilion)
            }
            HStack(spacing: 0) {
                ScrollView {
                    LazyVStack(spacing: D.inline) {
                        ForEach(model.templates, id: \.id) { t in
                            TemplateCard(model: model, template: t, selected: t.id == current?.id) { viewing = t.id }
                        }
                    }
                    .padding(D.inline + 2)
                }
                .frame(width: Self.listWidth)
                .background(D.well)
                Rectangle().fill(D.rule).frame(width: 1)
                if let t = current {
                    TemplatePreviewPane(model: model, template: t)
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                } else {
                    Spacer()
                }
            }
            .frame(height: Self.height)
            .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).stroke(D.rule))
        }
        // 切「示例 / 我的」就重新要一遍；进面板时也要一遍（命中缓存的很快）
        .task(id: model.previewSource) { await model.loadTemplatePreviews() }
        .paperSheet(isPresented: $importing) { TemplateImportSheet(model: model, open: $importing) }
    }

    /// 正在看的那一套。点过的被删了（导入的可以删）就退回生成用的那一套
    private var current: ResumeTemplate? {
        let chosen = model.resumeTemplate.isEmpty ? "classic" : model.resumeTemplate
        return model.templates.first { $0.id == viewing } ?? model.templates.first { $0.id == chosen }
            ?? model.templates.first
    }
}

/// 左边一张卡片：小缩略图 + 名字 + 引擎 + 两行说明。
///
/// 选中的那张换沉一档的底、描一道墨线（和 BOSS 左栏的选中态一个意思）；
/// 「生成用它」是另一件事，写成名字旁边的一个小标 —— 两件事别用同一个记号
struct TemplateCard: View {
    static let thumbWidth: CGFloat = 60
    @ObservedObject var model: AppModel
    let template: ResumeTemplate
    let selected: Bool
    let open: () -> Void
    @State private var hovering = false

    var body: some View {
        let p = model.templatePreviews[model.previewKey(template.id)]
        let chosen = (model.resumeTemplate.isEmpty ? "classic" : model.resumeTemplate) == template.id
        Button(action: open) {
            HStack(alignment: .top, spacing: D.group) {
                TemplatePage(template: template, preview: p, width: Self.thumbWidth, compact: true)
                    .overlay(Rectangle().stroke(Color.black.opacity(0.12)))
                VStack(alignment: .leading, spacing: 3) {
                    HStack(alignment: .firstTextBaseline, spacing: 6) {
                        Text(template.name).font(D.bodyEmph).foregroundStyle(D.ink).lineLimit(1)
                        Spacer(minLength: 4)
                        if chosen {
                            Text("生成用它").font(D.tiny).foregroundStyle(D.ink)
                                .padding(.horizontal, 5).padding(.vertical, 1)
                                .overlay(RoundedRectangle(cornerRadius: 3).stroke(D.ink.opacity(0.5)))
                        }
                    }
                    Text(engineLine).font(D.tiny).foregroundStyle(D.faint).lineLimit(1)
                    Text(template.note).font(D.small).foregroundStyle(D.quiet)
                        .lineLimit(2).fixedSize(horizontal: false, vertical: true)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .padding(D.inline + 2)
            .background(
                RoundedRectangle(cornerRadius: 6, style: .continuous)
                    .fill(selected ? D.sunken : (hovering ? D.paper.opacity(0.9) : D.paper)))
            .overlay(
                RoundedRectangle(cornerRadius: 6, style: .continuous)
                    .stroke(selected ? D.ink.opacity(0.7) : D.rule, lineWidth: selected ? 1.2 : 1))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .onHover { hovering = $0 }
    }

    private var engineLine: String {
        var parts = [template.engine == .latex ? "LaTeX" : "网页"]
        if template.custom == true { parts.append("自己导入的") }
        else if let c = template.credit { parts.append(c.source) }
        return parts.joined(separator: " · ")
    }
}

/// 一页纸的格子：排好了画第一页，没排好说为什么。不留空白
struct TemplatePage: View {
    let template: ResumeTemplate
    let preview: TemplatePreview?
    let width: CGFloat
    /// 卡片里那种 60 宽的小图：两行说明塞不下，只留一两个字，原因写在右边那栏
    var compact = false

    /// 白纸上的字。固定的灰，见 TemplateGallery 顶上那段
    static let onPaper = Color(white: 0.42)

    var body: some View {
        ZStack {
            Color.white
            if let p = preview, p.ok, let path = p.pdfPath {
                PdfThumbView(path: path, width: width)
            } else if let p = preview, p.needs == "tex" {
                note(compact ? "要 TeX" : "需要先装 TeX\n才能预览这一个", color: Self.onPaper)
            } else if let p = preview {
                // 自己导入的排不出来是你要修的；内置的排不出来是我们的问题，不上朱
                note(compact ? "排不出" : "排不出来", color: template.custom == true ? D.vermilion : Self.onPaper)
                    .help(p.error ?? "")
            } else {
                note(compact ? "排版中" : (template.engine == .latex ? "排版中…\nLaTeX 要十几秒" : "排版中…"),
                     color: Self.onPaper)
            }
        }
        .frame(width: width, height: (width * 1.4142).rounded())
        .clipped()
    }

    private func note(_ s: String, color: Color) -> some View {
        Text(s).font(D.tiny).foregroundStyle(color)
            .multilineTextAlignment(.center).padding(8)
    }
}

/// PDF 第一页的缩略图。按两倍像素画，Retina 上不糊
struct PdfThumbView: View {
    let path: String
    let width: CGFloat
    @State private var image: NSImage?

    var body: some View {
        Group {
            if let image {
                Image(nsImage: image).resizable().interpolation(.high).aspectRatio(contentMode: .fit)
            } else {
                Color.white
            }
        }
        .task(id: path) { image = PdfThumb.image(path, width: width) }
    }
}

@MainActor
enum PdfThumb {
    /// 路径里带着内容的 hash，换了内容就是另一个路径 —— 按路径缓存不会拿到旧图
    private static var cache: [String: NSImage] = [:]

    static func image(_ path: String, width: CGFloat, page index: Int = 0) -> NSImage? {
        let key = "\(path)@\(Int(width))#\(index)"
        if let hit = cache[key] { return hit }
        guard let page = PDFDocument(url: URL(fileURLWithPath: path))?.page(at: index) else { return nil }
        let box = page.bounds(for: .mediaBox)
        let scale = 2 * width / max(box.width, 1)
        let img = page.thumbnail(of: NSSize(width: box.width * scale, height: box.height * scale), for: .mediaBox)
        cache[key] = img
        return img
    }

    static func pageCount(_ path: String) -> Int {
        PDFDocument(url: URL(fileURLWithPath: path))?.pageCount ?? 0
    }
}

/// 右边那一栏：顶上一条固定的抬头（名字、说明、来源、「生成时用这一套」），底下整页自己滚。
/// 页面宽度跟着这一栏量出来再画，不定死 —— 窗口多宽它就多宽
struct TemplatePreviewPane: View {
    @ObservedObject var model: AppModel
    let template: ResumeTemplate
    @State private var confirmDelete = false

    var body: some View {
        let p = model.templatePreviews[model.previewKey(template.id)]
        let chosen = (model.resumeTemplate.isEmpty ? "classic" : model.resumeTemplate) == template.id
        VStack(alignment: .leading, spacing: 0) {
            VStack(alignment: .leading, spacing: 6) {
                HStack(alignment: .firstTextBaseline, spacing: D.inline) {
                    Text(template.name).font(D.sectionTitle)
                    Text(template.engine == .latex ? "LaTeX" : "网页").font(D.tiny).foregroundStyle(D.faint)
                    if template.custom == true { Text("自己导入的").font(D.tiny).foregroundStyle(D.faint) }
                    Spacer(minLength: D.inline)
                    Button(chosen ? "生成时已经用它" : "生成时用这一套") {
                        model.resumeTemplate = template.id == "classic" ? "" : template.id
                    }
                    .buttonStyle(.ink).controlSize(.small)
                    .disabled(chosen)
                }
                Text(template.note).font(D.small).foregroundStyle(D.quiet)
                    .lineLimit(2).fixedSize(horizontal: false, vertical: true)
                HStack(spacing: D.group) {
                    if let c = template.credit {
                        // 借来的东西要记一笔来源和许可。自己导入的那份是你填的 —— 记下的是声明，不是证明
                        Text((template.custom == true ? "你填的来源：" : "版式参考：") + "\(c.source)　许可：\(c.license)")
                            .font(D.tiny).foregroundStyle(D.faint).textSelection(.enabled).lineLimit(1)
                    }
                    Spacer(minLength: 0)
                    if let p, p.ok, let path = p.pdfPath {
                        Button("在「预览」里打开") { model.openFile(path) }.buttonStyle(.note)
                            .help("要放大、选字或者打印的话")
                    }
                    if template.custom == true {
                        Button("删掉这一套") { confirmDelete = true }.buttonStyle(.note)
                    }
                }
                if model.previewSource == .mine, let n = p?.note {
                    Text(n).font(D.tiny).foregroundStyle(D.faint)
                }
            }
            .padding(.horizontal, D.group + 4)
            .padding(.vertical, D.group)
            Rectangle().fill(D.rule).frame(height: 1)

            ScrollView {
                Group {
                    if let p, p.ok, let path = p.pdfPath {
                        PdfPagesView(path: path)
                    } else if let p, p.needs == "tex" {
                        reason("需要先装 TeX 才能预览这一个。推荐装 tectonic：只有一个程序，宏包用到时自己下载；"
                               + "不想装的话，网页那几套不需要任何额外安装。", owed: false)
                    } else if let p {
                        reason(p.error ?? "排不出来", owed: template.custom == true)
                    } else {
                        reason(template.engine == .latex ? "正在排版。LaTeX 第一次排一张要十几秒。" : "正在排版。", owed: false)
                    }
                }
                .frame(maxWidth: .infinity)
            }
            // 换一套就回到第一页的顶上：上一套翻到第二页，新的一套不该从半截开始
            .id(template.id)
            .background(D.sunken)
        }
        .confirmationDialog("删掉「\(template.name)」？", isPresented: $confirmDelete) {
            Button("删掉", role: .destructive) {
                let t = template
                Task { await model.removeTemplate(t) }
            }
        } message: {
            Text("删的只是导入的这份模板。已经用它生成过的简历都还在，不受影响。")
        }
    }

    private func reason(_ s: String, owed: Bool) -> some View {
        Prose(text: s, font: D.small)
            .foregroundStyle(owed ? D.vermilion : D.quiet)
            .textSelection(.enabled)
            .padding(D.between)
            .frame(maxWidth: .infinity, minHeight: 240, alignment: .topLeading)
    }
}

/// 整份 PDF，一页接一页往下排，宽度跟着外面那一栏。滚动交给外面（右栏自己那个 ScrollView）。
///
/// 画成图而不是嵌 PDFView：PDFView 的页面是异步分块画的，离屏截图（`--shot`）
/// 拍到的是一张白纸 —— 拍不出来的东西就没法对着图调。要放大、选字、打印，
/// 抬头里有「在『预览』里打开」
struct PdfPagesView: View {
    let path: String
    @State private var width: CGFloat = 440

    var body: some View {
        let count = PdfThumb.pageCount(path)
        VStack(spacing: D.group) {
            ForEach(0..<count, id: \.self) { i in
                PdfPageImage(path: path, index: i, width: width)
                    .frame(width: width, height: (width * 1.4142).rounded())
                    .overlay(Rectangle().stroke(Color.black.opacity(0.12)))
                    .shadow(color: .black.opacity(0.08), radius: 3, y: 1)
            }
        }
        .padding(D.group + 4)
        .frame(maxWidth: .infinity)
        // 量出这一栏有多宽再画：页面按两倍像素画，宽度变了要重画，所以宽度进 PdfPageImage 的 task id
        .background(GeometryReader { g in
            Color.clear
                .onAppear { width = fit(g.size.width) }
                .onChange(of: g.size.width) { width = fit($0) }
        })
    }

    private func fit(_ w: CGFloat) -> CGFloat { max(240, (w - 2 * (D.group + 4)).rounded(.down)) }
}

struct PdfPageImage: View {
    let path: String
    let index: Int
    let width: CGFloat
    @State private var image: NSImage?

    var body: some View {
        ZStack {
            Color.white
            if let image { Image(nsImage: image).resizable().interpolation(.high).aspectRatio(contentMode: .fit) }
        }
        .task(id: "\(path)#\(index)@\(Int(width))") { image = PdfThumb.image(path, width: width, page: index) }
    }
}

/// 导入一套模板。先说清要什么样的文件、哪些写法不收，再去选文件 ——
/// 选完才被拒、还看不懂为什么，是这类入口最常见的样子
struct TemplateImportSheet: View {
    @ObservedObject var model: AppModel
    @Binding var open: Bool
    @State private var engine: TemplatesImportFileArg0 = .html
    @State private var name = ""
    @State private var source = ""
    @State private var license = ""
    @State private var problem: String?
    @State private var working = false

    var body: some View {
        VStack(alignment: .leading, spacing: D.group) {
            Text("导入模板").font(D.sectionTitle)
            Picker("", selection: $engine) {
                Text("网页模板：一段 CSS").tag(TemplatesImportFileArg0.html)
                Text("LaTeX 模板：一份完整的 .tex").tag(TemplatesImportFileArg0.latex)
            }
            .pickerStyle(.radioGroup).labelsHidden()

            Prose(text: engine == .html ? Self.htmlHelp : Self.latexHelp, font: D.small)
                .foregroundStyle(D.quiet)
            // 名字单独一行、等宽、空格分开：混在句子里会在连字符处折行，折成「.r-」和「what」
            Text(engine == .html ? Self.htmlNames : Self.latexNames)
                .font(D.verbatimSmall).foregroundStyle(D.quiet).textSelection(.enabled)
                .frame(maxWidth: D.proseWidth, alignment: .leading)
                .fixedSize(horizontal: false, vertical: true)

            VStack(alignment: .leading, spacing: D.inline) {
                field("名字", "不填就用文件名", $name)
                field("来源", "网址，或者从哪儿拿到的", $source)
                field("许可", "比如 MIT；不知道就空着", $license)
            }

            // 这一句是给你的，不是免责声明：没写许可的东西默认保留所有权利
            Prose(text: "来源和许可由你自己负责。没写许可的模板默认保留所有权利 —— 自己用一般没事，"
                  + "拿去分发或商用之前先问清楚作者。", font: D.small)
                .foregroundStyle(D.ink)

            if let problem {
                ScrollView {
                    Text(problem).font(D.small).foregroundStyle(D.vermilion)
                        .textSelection(.enabled)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                .frame(maxHeight: 180)
            }

            HStack {
                if working {
                    Text(engine == .latex ? "正在用示例内容试排，LaTeX 要十几秒…" : "正在用示例内容试排…")
                        .font(D.small).foregroundStyle(D.quiet)
                }
                Spacer()
                Button("取消") { open = false }.disabled(working)
                Button("选文件并导入") {
                    working = true
                    problem = nil
                    Task {
                        let r = await model.importTemplate(engine: engine, name: name, source: source, license: license)
                        working = false
                        switch r {
                        case .done: open = false
                        case .cancelled: break
                        case .failed(let why): problem = why
                        }
                    }
                }
                .buttonStyle(.ink)
                .disabled(working)
            }
        }
        .padding(16)
        .frame(width: 540)
        .background(D.paper)
    }

    private func field(_ label: String, _ hint: String, _ text: Binding<String>) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: D.inline) {
            Text(label).font(D.small).foregroundStyle(D.quiet).frame(width: 36, alignment: .leading)
            TextField(hint, text: text).textFieldStyle(.roundedBorder).font(D.small)
        }
    }

    static let htmlHelp =
        "只换外观，不换内容，认的是简历骨架上的类名（下面这些）。不能用 content 往纸上加字，"
        + "也不能改待补占位符的样子 —— 模板只管排版，加上去的字不经过任何一道核实。"
        + "导入前会用示例内容试排一遍，排不出来就不导入。"

    static let htmlNames =
        ".resume .r-head .r-name .r-role .r-contacts .r-contact .r-section .r-section-title "
        + ".r-entry .r-entry-head .r-what .r-when .r-sub .r-bullets .r-bullet"

    static let latexHelp =
        "一份完整的 .tex，用下面这几个占位符：正文放在 {{body}}，抬头可以用另外几个。"
        + "要用 ctexart 或 xeCJK —— 小节标题是中文的。模板自己写的字会印进每一份简历，"
        + "所以里面不能留「主导」「负责」这类词（下载来的模板常带着原作者的示例内容）。"
        + "本机装了 TeX 的话，导入前会用示例内容试排一遍。"

    static let latexNames = "{{body}} {{name}} {{role}} {{contacts}} {{summary}}"
}
