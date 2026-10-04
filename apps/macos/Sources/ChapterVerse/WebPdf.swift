import AppKit
import PDFKit
import WebKit

/// 把简历 HTML 排成多页 A4 PDF。
///
/// 这一版是 C 阶段实测出来的配方，三条结论都是踩出来的：
///
/// ① **`WKWebView.printOperation` 不能用。** 六种配置全试过（设/不设 view.frame、
///    窗口可见与否、run() / runModal()、视图按单页高或内容全高），每次都是空白页，
///    而且分页不收敛 —— 第一次跑出了一个 2.85GB 的 PDF。
///
/// ② **`createPDF` 能渲染但不分页**，它按 rect 截图，给什么高度出多高的单页。
///    所以这里自己按页切，再用 PDFKit 合起来。
///
/// ③ **CSS px 不等于 PostScript point。** 前者 1/96 英寸，后者 1/72。
///    直接拿 595pt 当视图宽度等于只给了 A4 的 75%，排出来的东西大三分之一。
///    所以按 96dpi 的 CSS 尺寸布局，截完再缩 0.75 贴到真正的 A4 页上。
enum WebPdf {
    static let a4 = NSSize(width: 595.276, height: 841.89)      // A4，PostScript 点
    static let a4css = NSSize(width: 793.7, height: 1122.5)     // A4 在 96dpi 下的 CSS 像素
    static let ptPerCss: CGFloat = 72.0 / 96.0

    struct Result: Encodable {
        let ok: Bool
        var pdfPath: String?
        var reason: String?
    }

    static func render(html: String, to out: URL) async -> Result {
        await Renderer.shared.render(html: html, out: out)
    }

    /// `break-inside:avoid` / `break-after:avoid` 这两条 CSS，createPDF 完全不认。
    /// 模板已经用类名标出了哪些块不能切，这里把同一份语义读出来自己执行。
    ///
    /// 只量 `.r-entry` 是不够的：章节级的散列 bullet（比如「项目经历」）不在
    /// 任何 `.r-entry` 里，漏掉它的话切点会正好落在一行字中间，
    /// 上半截字形留在上一页 —— 这个现象 C 阶段截图确认过。
    static let measureJS = """
    (() => {
      const boxes = [];
      const sy = window.scrollY;
      const push = (t, b) => { if (b > t) boxes.push([t, b]); };
      document.querySelectorAll('.r-entry').forEach(el => {
        const r = el.getBoundingClientRect(); push(r.top + sy, r.bottom + sy);
      });
      document.querySelectorAll('.r-bullet, .r-head, .r-sub, .r-entry-head').forEach(el => {
        const r = el.getBoundingClientRect(); push(r.top + sy, r.bottom + sy);
      });
      document.querySelectorAll('.r-section-title').forEach(el => {
        const r = el.getBoundingClientRect();
        // break-after:avoid：标题不能独自留在页尾，和它后面第一块内容绑成一体。
        // 那一块可能是 .r-entry，也可能是散列的第一个 li
        let n = el.nextElementSibling, first = null;
        while (n && !first) {
          if (n.classList.contains('r-entry')) first = n;
          else if (n.querySelector) first = n.querySelector('.r-bullet');
          n = n.nextElementSibling;
        }
        push(r.top + sy, (first ? first.getBoundingClientRect().bottom : r.bottom) + sy);
      });
      return JSON.stringify({ h: document.documentElement.scrollHeight, boxes });
    })()
    """

    /// 切点落在某个整块中间就上提到那个块的顶端
    static func pageBreaks(total: CGFloat, boxes: [(CGFloat, CGFloat)], pageH: CGFloat) -> [(CGFloat, CGFloat)] {
        var pages: [(CGFloat, CGFloat)] = []
        var y: CGFloat = 0
        while y < total - 0.5 {
            var limit = min(y + pageH, total)
            if limit < total {
                let crossing = boxes.filter { $0.0 > y + 1 && $0.0 < limit && $0.1 > limit }
                if let highest = crossing.map({ $0.0 }).min() { limit = highest }
            }
            // 单个块比整页还高时没得避，照切 —— 否则这里会死循环
            if limit <= y + 1 { limit = min(y + pageH, total) }
            pages.append((y, limit))
            y = limit
        }
        return pages.isEmpty ? [(0, total)] : pages
    }

    /// 把按 CSS 尺寸截出来的一页重绘到真正的 A4 页上
    static func scaleToA4(_ data: Data) -> PDFPage? {
        guard let src = PDFDocument(data: data)?.page(at: 0), let cg = src.pageRef else { return nil }
        let out = NSMutableData()
        var box = CGRect(origin: .zero, size: a4)
        guard let consumer = CGDataConsumer(data: out as CFMutableData),
              let ctx = CGContext(consumer: consumer, mediaBox: &box, nil) else { return nil }
        ctx.beginPage(mediaBox: &box)
        ctx.scaleBy(x: ptPerCss, y: ptPerCss)
        // 最后一页不足整页高时要顶到上沿，不然内容会沉到页底
        let srcBox = cg.getBoxRect(.mediaBox)
        ctx.translateBy(x: 0, y: a4css.height - srcBox.height)
        ctx.drawPDFPage(cg)
        ctx.endPage()
        ctx.closePDF()
        return PDFDocument(data: out as Data)?.page(at: 0)
    }
}

/// 排版用的那个 WKWebView 必须活在主线程上，而且一次只能排一份 —— 排队来。
///
/// 这里早先名为排队、实为覆盖：第二份进来直接换掉 webView 和输出路径，
/// 两个等着的调用方都拿到第二份的结果。生成简历一次只要一份时看不出来；
/// 模板预览一打开就连着要十几份，生成也可能在这时候插进来 —— 那样拿到的 PDF
/// 是另一套模板的，文件名却是这一套的。
@MainActor
final class Renderer: NSObject, WKNavigationDelegate {
    static let shared = Renderer()

    private struct Job {
        let id = UUID()
        let html: String
        let out: URL
        let done: CheckedContinuation<WebPdf.Result, Never>
    }

    private var webView: WKWebView?
    private var queue: [Job] = []
    private var current: Job?

    func render(html: String, out: URL) async -> WebPdf.Result {
        await withCheckedContinuation { c in
            queue.append(Job(html: html, out: out, done: c))
            startNext()
        }
    }

    private func startNext() {
        guard current == nil, !queue.isEmpty else { return }
        let job = queue.removeFirst()
        current = job
        let cfg = WKWebViewConfiguration()
        // 量高度和量元素位置都要 JS，WKWebView 没有不靠 JS 拿这些的公开 API。
        // Electron 侧那个窗口是 javascript:false 的，这里做不到 —— 代价写在 D 阶段报告里
        cfg.defaultWebpagePreferences.allowsContentJavaScript = true
        let view = WKWebView(frame: NSRect(origin: .zero, size: WebPdf.a4css), configuration: cfg)
        view.navigationDelegate = self
        webView = view
        view.loadHTMLString(job.html, baseURL: nil)
        // 一份卡住（WebKit 一个回调都不给）不该把后面排着的全堵死
        Task { [weak self] in
            try? await Task.sleep(nanoseconds: 45_000_000_000)
            self?.settle(job.id, .init(ok: false, reason: "排版 45 秒没有结果"))
        }
    }

    /// 只结算还在排的那一份。超时之后旧的 WebView 才姗姗来迟的回调，
    /// 不该把下一份的结果顶掉
    private func settle(_ id: UUID, _ r: WebPdf.Result) {
        guard let job = current, job.id == id else { return }
        current = nil
        webView = nil
        job.done.resume(returning: r)
        startNext()
    }

    func webView(_ w: WKWebView, didFinish nav: WKNavigation!) {
        guard w === webView, let job = current else { return }
        w.evaluateJavaScript(WebPdf.measureJS) { [weak self] v, _ in
            guard let self, self.current?.id == job.id else { return }
            var total = WebPdf.a4css.height
            var boxes: [(CGFloat, CGFloat)] = []
            if let s = v as? String, let d = s.data(using: .utf8),
               let o = try? JSONSerialization.jsonObject(with: d) as? [String: Any] {
                total = CGFloat((o["h"] as? NSNumber)?.doubleValue ?? Double(total))
                if let raw = o["boxes"] as? [[Double]] {
                    boxes = raw.compactMap { $0.count == 2 ? (CGFloat($0[0]), CGFloat($0[1])) : nil }
                }
            }
            w.frame = NSRect(x: 0, y: 0, width: WebPdf.a4css.width, height: total)
            let pages = WebPdf.pageBreaks(total: total, boxes: boxes, pageH: WebPdf.a4css.height)
            self.slice(w, job, pages: pages)
        }
    }

    func webView(_ w: WKWebView, didFail nav: WKNavigation!, withError e: Error) {
        guard w === webView, let job = current else { return }
        settle(job.id, .init(ok: false, reason: "加载失败：\(e.localizedDescription)"))
    }

    func webView(_ w: WKWebView, didFailProvisionalNavigation nav: WKNavigation!, withError e: Error) {
        guard w === webView, let job = current else { return }
        settle(job.id, .init(ok: false, reason: "加载失败：\(e.localizedDescription)"))
    }

    private func slice(_ view: WKWebView, _ job: Job, pages: [(CGFloat, CGFloat)]) {
        let doc = PDFDocument()
        let out = job.out
        var i = 0
        func next() {
            guard current?.id == job.id else { return }
            guard i < pages.count else {
                do {
                    try FileManager.default.createDirectory(
                        at: out.deletingLastPathComponent(), withIntermediateDirectories: true)
                } catch {}
                if doc.write(to: out) {
                    settle(job.id, .init(ok: true, pdfPath: out.path))
                } else {
                    settle(job.id, .init(ok: false, reason: "写不进 \(out.path)"))
                }
                return
            }
            let cfg = WKPDFConfiguration()
            let (top, bottom) = pages[i]
            cfg.rect = CGRect(x: 0, y: top, width: WebPdf.a4css.width, height: bottom - top)
            view.createPDF(configuration: cfg) { [weak self] r in
                guard let self else { return }
                switch r {
                case .success(let d):
                    if let p = WebPdf.scaleToA4(d) { doc.insert(p, at: doc.pageCount) }
                    i += 1
                    next()
                case .failure(let e):
                    self.settle(job.id, .init(ok: false, reason: "第 \(i + 1) 页：\(e.localizedDescription)"))
                }
            }
        }
        next()
    }
}
