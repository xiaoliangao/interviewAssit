import AppKit
import PDFKit
import SwiftUI

/// 简历面板底部的模板一栏：每一套都是一张真实排出来的缩略图，点开看整页。
///
/// 以前这里只有名字和一句描述。「深蓝小标题配细下划线」读十遍也想象不出那张纸 ——
/// 选模板是一个看图的决定。
///
/// 缩略图的底一律是白的，深色模式下也是：它画的是要打印出来的那张纸，
/// 不是界面的一部分。所以格子里的字用固定的灰，不用随外观变的 `D.quiet` ——
/// 那个在深色下是浅色，印在白纸上就看不见了。
struct TemplateGallery: View {
    @ObservedObject var model: AppModel
    @State private var opened: OpenedTemplate?
    @State private var importing = false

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
                  ? "示例内容是编出来的，只为看版式。点开一张看整页，从那儿也能把它定成生成用的模板。"
                  : "用你的档案和最近一版简历的正文排。只在这台机器上排，不存档，退出就删。",
                  font: D.small)
                .foregroundStyle(D.quiet)
            if let p = model.previewProblem {
                Prose(text: p, font: D.small).foregroundStyle(D.vermilion)
            }
            LazyVGrid(
                columns: [GridItem(.adaptive(minimum: TemplateCard.width, maximum: TemplateCard.width + 16),
                                   spacing: D.group, alignment: .topLeading)],
                alignment: .leading, spacing: D.between - D.inline
            ) {
                ForEach(model.templates, id: \.id) { t in
                    TemplateCard(model: model, template: t) { opened = OpenedTemplate(template: t) }
                }
            }
        }
        // 切「示例 / 我的」就重新要一遍；进面板时也要一遍（命中缓存的很快）
        .task(id: model.previewSource) { await model.loadTemplatePreviews() }
        .paperSheet(item: $opened) { o in TemplatePreviewSheet(model: model, template: o.template) }
        .paperSheet(isPresented: $importing) { TemplateImportSheet(model: model, open: $importing) }
    }
}

struct OpenedTemplate: Identifiable {
    let template: ResumeTemplate
    var id: String { template.id }
}

/// 一张模板：缩略图 + 名字 + 一行小字（引擎、是不是自己导入的、生成是不是用它）
struct TemplateCard: View {
    static let width: CGFloat = 144
    @ObservedObject var model: AppModel
    let template: ResumeTemplate
    let open: () -> Void

    var body: some View {
        let p = model.templatePreviews[model.previewKey(template.id)]
        let chosen = (model.resumeTemplate.isEmpty ? "classic" : model.resumeTemplate) == template.id
        Button(action: open) {
            VStack(alignment: .leading, spacing: 6) {
                // 选中的那张在纸外面隔一圈再描边：描在纸边上的话，深色模式下白线压在白纸上就没了
                TemplatePage(template: template, preview: p, width: Self.width - 6)
                    .overlay(Rectangle().stroke(Color.black.opacity(0.12)))
                    .padding(3)
                    .overlay(Rectangle().stroke(chosen ? D.ink.opacity(0.8) : Color.clear, lineWidth: 1.5))
                Text(template.name).font(D.small).foregroundStyle(D.ink).lineLimit(1)
                Text(caption(chosen)).font(D.tiny).foregroundStyle(D.faint).lineLimit(1)
            }
            .frame(width: Self.width, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .help(template.note)
    }

    private func caption(_ chosen: Bool) -> String {
        var parts = [template.engine == .latex ? "LaTeX" : "网页"]
        if template.custom == true { parts.append("自己导入的") }
        if chosen { parts.append("生成用它") }
        return parts.joined(separator: " · ")
    }
}

/// 一页纸的格子：排好了画第一页，没排好说为什么。不留空白
struct TemplatePage: View {
    let template: ResumeTemplate
    let preview: TemplatePreview?
    let width: CGFloat

    /// 白纸上的字。固定的灰，见 TemplateGallery 顶上那段
    static let onPaper = Color(white: 0.42)

    var body: some View {
        ZStack {
            Color.white
            if let p = preview, p.ok, let path = p.pdfPath {
                PdfThumbView(path: path, width: width)
            } else if let p = preview, p.needs == "tex" {
                note("需要先装 TeX\n才能预览这一个", color: Self.onPaper)
            } else if let p = preview {
                // 自己导入的排不出来是你要修的；内置的排不出来是我们的问题，不上朱
                note("排不出来", color: template.custom == true ? D.vermilion : Self.onPaper)
                    .help(p.error ?? "")
            } else {
                note(template.engine == .latex ? "排版中…\nLaTeX 要十几秒" : "排版中…", color: Self.onPaper)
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

/// 点开一张模板：整页 PDF（可以往下翻），加上来源、许可，和「生成时用这一套」
struct TemplatePreviewSheet: View {
    @ObservedObject var model: AppModel
    let template: ResumeTemplate
    @Environment(\.dismiss) private var dismiss
    @State private var confirmDelete = false

    var body: some View {
        let p = model.templatePreviews[model.previewKey(template.id)]
        let chosen = (model.resumeTemplate.isEmpty ? "classic" : model.resumeTemplate) == template.id
        VStack(alignment: .leading, spacing: D.group) {
            HStack(alignment: .firstTextBaseline, spacing: D.inline) {
                Text(template.name).font(D.sectionTitle)
                Text(template.engine == .latex ? "LaTeX" : "网页").font(D.small).foregroundStyle(D.faint)
                if template.custom == true { Text("自己导入的").font(D.small).foregroundStyle(D.faint) }
                Spacer()
            }
            Prose(text: template.note, font: D.small).foregroundStyle(D.quiet)
            if let c = template.credit {
                // 借来的东西要记一笔来源和许可。自己导入的那份是你填的 —— 记下的是声明，不是证明
                Text((template.custom == true ? "你填的来源：" : "版式参考：") + "\(c.source)　许可：\(c.license)")
                    .font(D.tiny).foregroundStyle(D.faint).textSelection(.enabled)
            }
            if model.previewSource == .mine, let n = p?.note {
                Text(n).font(D.tiny).foregroundStyle(D.faint)
            }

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
            .frame(minWidth: 620, idealWidth: 660, minHeight: 640, idealHeight: 820)
            .background(D.sunken)
            .overlay(Rectangle().stroke(D.rule))

            HStack(spacing: D.group) {
                if template.custom == true {
                    Button("删掉这一套") { confirmDelete = true }.controlSize(.small)
                }
                if let p, p.ok, let path = p.pdfPath {
                    Button("在「预览」里打开") { model.openFile(path) }.buttonStyle(.note)
                        .help("要放大、选字或者打印的话")
                }
                Spacer()
                Button("关闭") { dismiss() }
                Button(chosen ? "生成时已经用它" : "生成时用这一套") {
                    model.resumeTemplate = template.id == "classic" ? "" : template.id
                    dismiss()
                }
                .buttonStyle(.ink)
                .disabled(chosen)
            }
        }
        .padding(16)
        // 显式给纸色：不给的话底是透明的，深色外观下字是浅色，落在白底上一个都看不见
        .background(D.paper)
        .confirmationDialog("删掉「\(template.name)」？", isPresented: $confirmDelete) {
            Button("删掉", role: .destructive) {
                let t = template
                dismiss()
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
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }
}

/// 整份 PDF，一页接一页往下翻。
///
/// 画成图而不是嵌 PDFView：PDFView 的页面是异步分块画的，离屏截图（`--shot`）
/// 拍到的是一张白纸 —— 拍不出来的东西就没法对着图调。要放大、选字、打印，
/// 底下有「在『预览』里打开」
struct PdfPagesView: View {
    let path: String
    private let pageWidth: CGFloat = 600

    var body: some View {
        let count = PdfThumb.pageCount(path)
        ScrollView {
            VStack(spacing: D.group) {
                ForEach(0..<count, id: \.self) { i in
                    PdfPageImage(path: path, index: i, width: pageWidth)
                        .frame(width: pageWidth, height: (pageWidth * 1.4142).rounded())
                        .overlay(Rectangle().stroke(Color.black.opacity(0.12)))
                }
            }
            .padding(D.group)
            .frame(maxWidth: .infinity)
        }
    }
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
        .task(id: "\(path)#\(index)") { image = PdfThumb.image(path, width: width, page: index) }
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
