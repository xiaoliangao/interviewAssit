import AppKit
import WebKit
import PDFKit

let A4 = NSSize(width: 595.276, height: 841.89)          // A4，PostScript 点
/// A4 在 96dpi 下的 CSS 像素尺寸。
/// WKPDFConfiguration 按 1 CSS px = 1 pt 截取，而 CSS 的 px 是 1/96 英寸、
/// PostScript 的 pt 是 1/72 英寸 —— 直接用 595pt 当视图宽度，等于只给了 A4 的 75%，
/// 排出来的东西会大三分之一。所以按 CSS 尺寸布局，截完再缩回去。
let A4CSS = NSSize(width: 793.7, height: 1122.5)
let PT_PER_CSS: CGFloat = 72.0 / 96.0

func note(_ m: String) { FileHandle.standardError.write((m + "\n").data(using: .utf8)!) }
func fail(_ m: String) -> Never { note("FAIL " + m); exit(1) }

/// 硬看门狗：跑在独立线程上。
/// NSPrintOperation.run() 会自己转 runloop，挂在主队列上的定时器不保证被调度到 ——
/// 第一版就是这么跑出一个 2.85GB 的 PDF 的：内部超时压根没触发。
func watchdog(seconds: Int) {
    let t = Thread {
        Thread.sleep(forTimeInterval: Double(seconds))
        note("FAIL 看门狗超时 \(seconds)s")
        exit(2)
    }
    t.start()
}

final class Runner: NSObject, WKNavigationDelegate {
    let webView: WKWebView
    let out: URL
    let mode: String
    let window: NSWindow
    let maxPages: Int
    var smartBoxes: [(CGFloat, CGFloat)] = []

    init(out: URL, mode: String, maxPages: Int) {
        self.out = out; self.mode = mode; self.maxPages = maxPages
        let cfg = WKWebViewConfiguration()
        // spike 里放开 JS：要量内容高度，WKWebView 没有不靠 JS 拿 scrollHeight 的公开 API。
        // 这件事本身就是结论的一部分 —— 见报告
        cfg.defaultWebpagePreferences.allowsContentJavaScript =
            ProcessInfo.processInfo.environment["MEASURE"] == "1"
        webView = WKWebView(frame: NSRect(origin: .zero, size: A4CSS), configuration: cfg)
        window = NSWindow(contentRect: NSRect(origin: .zero, size: A4CSS),
                          styleMask: [.borderless], backing: .buffered, defer: false)
        super.init()
        window.contentView = webView
        webView.navigationDelegate = self
        // WKWebView 的内容跑在另一个进程里。窗口从没上过屏时，打印路径
        // 有可能拿到一个还没有内容的图层 —— 这是 12 页空白的头号嫌疑
        if ProcessInfo.processInfo.environment["SHOW_WINDOW"] == "1" {
            window.setFrameOrigin(NSPoint(x: -10000, y: -10000))   // 挪到屏幕外，不打扰人
            window.orderFrontRegardless()
        }
    }

    func load(_ f: URL) { webView.loadFileURL(f, allowingReadAccessTo: f.deletingLastPathComponent()) }

    func webView(_ w: WKWebView, didFinish nav: WKNavigation!) {
        if ProcessInfo.processInfo.environment["MEASURE"] == "1" {
            w.evaluateJavaScript(Runner.measureJS) { [self] v, _ in
                var h = Double(A4CSS.height)
                if let json = v as? String, let d = json.data(using: .utf8),
                   let o = try? JSONSerialization.jsonObject(with: d) as? [String: Any] {
                    h = (o["h"] as? NSNumber)?.doubleValue ?? h
                    if ProcessInfo.processInfo.environment["SMART"] == "1",
                       let raw = o["boxes"] as? [[Double]] {
                        smartBoxes = raw.compactMap { $0.count == 2 ? (CGFloat($0[0]), CGFloat($0[1])) : nil }
                    }
                }
                note("量到内容高度        \(h)pt（约 \(String(format: "%.2f", h / A4.height)) 页）")
                // 视图撑到内容全高，让 NSPrintOperation 有东西可切
                webView.frame = NSRect(x: 0, y: 0, width: A4CSS.width, height: h)
                window.setContentSize(NSSize(width: A4CSS.width, height: h))
                webView.layoutSubtreeIfNeeded()
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { [self] in
                    mode == "create" ? runCreate() : (mode == "slice" ? runSlice(total: h) : runPrint())
                }
            }
            return
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) { [self] in
            mode == "create" ? runCreate() : runPrint()
        }
    }
    func webView(_ w: WKWebView, didFail nav: WKNavigation!, withError e: Error) { fail("加载失败 \(e)") }
    func webView(_ w: WKWebView, didFailProvisionalNavigation nav: WKNavigation!, withError e: Error) { fail("加载失败 \(e)") }

    /// 逐页截图再拼。createPDF 是唯一能拿到内容的 API，但它不分页 ——
    /// 那就自己按 A4 高度一页一页截，最后用 PDFKit 合成一份多页 PDF。

    /// 量出所有「不可切割」的块。模板已经用 CSS 标好了它们
    /// （.r-entry 是 break-inside:avoid，.r-section-title 是 break-after:avoid），
    /// 这里只是把同一份语义读出来自己执行 —— WebKit 的 createPDF 不认这些规则。
    static let measureJS = """
    (() => {
      const boxes = [];
      const push = (top, bottom) => boxes.push([top, bottom]);
      const sy = window.scrollY;
      document.querySelectorAll('.r-entry').forEach(el => {
        const r = el.getBoundingClientRect();
        push(r.top + sy, r.bottom + sy);
      });
      // 每个 li 单独也算一个整块。章节级的散列 bullet（如「项目经历」）不在
      // .r-entry 里 —— 只量 .r-entry 会把它们漏掉，切点正好落在一行字中间，
      // 结果是上半截字形留在上一页。这里比 Chromium 更保守：Chromium 允许
      // 在多行 li 的行间断开，我们整条不拆，对一页纸的简历来说无所谓
      document.querySelectorAll('.r-bullet, .r-head, .r-sub, .r-entry-head').forEach(el => {
        const r = el.getBoundingClientRect();
        if (r.height > 0) push(r.top + sy, r.bottom + sy);
      });
      // break-after:avoid：小标题不能独自留在页尾，把它和紧随其后的第一个条目绑成一体
      document.querySelectorAll('.r-section-title').forEach(el => {
        const r = el.getBoundingClientRect();
        let bottom = r.bottom;
        // 跟在标题后面的第一块内容：可能是 .r-entry，也可能是章节级散列的
        // 第一个 li（「项目经历」就是后者）。只找 .r-entry 会让标题独自留在页尾
        let n = el.nextElementSibling;
        let first = null;
        while (n && !first) {
          if (n.classList.contains('r-entry')) first = n;
          else first = n.querySelector ? n.querySelector('.r-bullet') : null;
          n = n.nextElementSibling;
        }
        if (first) bottom = first.getBoundingClientRect().bottom;
        push(r.top + sy, bottom + sy);
      });
      return JSON.stringify({ h: document.documentElement.scrollHeight, boxes });
    })()
    """

    /// 按不可切割块算出每页的起止。
    static func pageBreaks(total: CGFloat, boxes: [(CGFloat, CGFloat)], pageH: CGFloat) -> [(CGFloat, CGFloat)] {
        var pages: [(CGFloat, CGFloat)] = []
        var y: CGFloat = 0
        while y < total - 0.5 {
            var limit = min(y + pageH, total)
            if limit < total {
                // 落在某个整块中间就往上提到那个块的顶端
                let crossing = boxes.filter { $0.0 > y + 1 && $0.0 < limit && $0.1 > limit }
                if let highest = crossing.map({ $0.0 }).min() { limit = highest }
            }
            // 单个块比一整页还高时没得避，照切，否则会死循环
            if limit <= y + 1 { limit = min(y + pageH, total) }
            pages.append((y, limit))
            y = limit
        }
        return pages
    }

    func runSlice(total: CGFloat) {
        let pages: [(CGFloat, CGFloat)] = smartBoxes.isEmpty
            ? stride(from: CGFloat(0), to: total, by: A4CSS.height).map { ($0, min($0 + A4CSS.height, total)) }
            : Runner.pageBreaks(total: total, boxes: smartBoxes, pageH: A4CSS.height)
        let pageCount = pages.count
        note("切 \(pageCount) 页\(smartBoxes.isEmpty ? "（朴素等分）" : "（避开 \(smartBoxes.count) 个整块）")")
        let doc = PDFDocument()
        var idx = 0

        func next() {
            if idx >= pageCount {
                doc.write(to: out)
                let size = (try? FileManager.default.attributesOfItem(atPath: out.path))?[.size] as? Int ?? 0
                print("ok \(size)")
                exit(0)
            }
            let cfg = WKPDFConfiguration()
            let (y, bottom) = pages[idx]
            cfg.rect = CGRect(x: 0, y: y, width: A4CSS.width, height: bottom - y)
            webView.createPDF(configuration: cfg) { r in
                switch r {
                case .success(let d):
                    if let scaled = Runner.scaleToA4(d) { doc.insert(scaled, at: doc.pageCount) }
                    idx += 1
                    next()
                case .failure(let e): fail("第 \(idx + 1) 页 createPDF \(e)")
                }
            }
        }
        next()
    }

    /// 把一页按 CSS 尺寸截出来的 PDF 重绘到真正的 A4 页上（缩放 72/96）
    static func scaleToA4(_ data: Data) -> PDFPage? {
        guard let src = PDFDocument(data: data)?.page(at: 0),
              let cgSrc = src.pageRef else { return nil }
        let out = NSMutableData()
        var box = CGRect(origin: .zero, size: A4)
        guard let consumer = CGDataConsumer(data: out as CFMutableData),
              let ctx = CGContext(consumer: consumer, mediaBox: &box, nil) else { return nil }
        ctx.beginPage(mediaBox: &box)
        ctx.scaleBy(x: PT_PER_CSS, y: PT_PER_CSS)
        // 源页高度不足一整页时（最后一页），要把它顶到页面上沿
        let srcBox = cgSrc.getBoxRect(.mediaBox)
        ctx.translateBy(x: 0, y: A4CSS.height - srcBox.height)
        ctx.drawPDFPage(cgSrc)
        ctx.endPage()
        ctx.closePDF()
        return PDFDocument(data: out as Data)?.page(at: 0)
    }

    func runCreate() {
        webView.createPDF(configuration: WKPDFConfiguration()) { [self] r in
            switch r {
            case .success(let d): try? d.write(to: out); print("ok \(d.count)"); exit(0)
            case .failure(let e): fail("createPDF \(e)")
            }
        }
    }

    func runPrint() {
        let info = NSPrintInfo()
        info.paperSize = A4
        info.topMargin = 0; info.bottomMargin = 0; info.leftMargin = 0; info.rightMargin = 0
        info.horizontalPagination = .fit
        info.verticalPagination = .automatic
        info.isHorizontallyCentered = false
        info.isVerticallyCentered = false
        info.jobDisposition = .save
        info.dictionary()[NSPrintInfo.AttributeKey.jobSavingURL] = out as NSURL
        // 页数上限。没有它，分页一旦不收敛就会一直写下去
        info.dictionary()[NSPrintInfo.AttributeKey.firstPage] = 1 as NSNumber
        info.dictionary()[NSPrintInfo.AttributeKey.lastPage] = maxPages as NSNumber

        note("paperSize            \(info.paperSize)")
        note("imageablePageBounds  \(info.imageablePageBounds)")
        note("margins              T\(info.topMargin) B\(info.bottomMargin) L\(info.leftMargin) R\(info.rightMargin)")
        note("scalingFactor        \(info.scalingFactor)")
        note("webView.frame        \(webView.frame)")

        let op = webView.printOperation(with: info)
        op.showsPrintPanel = false
        op.showsProgressPanel = false
        if ProcessInfo.processInfo.environment["KEEP_FRAME"] == "1" {
            op.view?.frame = webView.frame
        }
        note("op.view.frame        \(op.view?.frame.debugDescription ?? "—")")
        if ProcessInfo.processInfo.environment["MODAL"] == "1" {
            // Apple 对文档型应用推荐的路径。跑完之后 runloop 还要转一下才写完文件
            op.runModal(for: window, delegate: nil, didRun: nil, contextInfo: nil)
            let deadline = Date().addingTimeInterval(20)
            while Date() < deadline {
                RunLoop.current.run(mode: .default, before: Date().addingTimeInterval(0.2))
                let n = (try? FileManager.default.attributesOfItem(atPath: out.path))?[.size] as? Int ?? 0
                if n > 0 { break }
            }
        } else {
            let ok = op.run()
            if !ok { fail("printOperation 返回 false") }
        }
        let size = (try? FileManager.default.attributesOfItem(atPath: out.path))?[.size] as? Int ?? 0
        print("ok \(size)")
        exit(0)
    }
}

let a = CommandLine.arguments
guard a.count >= 4 else { fail("用法: WebPdf <print|create> <in.html> <out.pdf> [最大页数]") }
let maxPages = a.count >= 5 ? Int(a[4]) ?? 12 : 12
watchdog(seconds: Int(ProcessInfo.processInfo.environment["WATCHDOG"] ?? "") ?? 45)
let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let r = Runner(out: URL(fileURLWithPath: a[3]), mode: a[1], maxPages: maxPages)
r.load(URL(fileURLWithPath: a[2]))
app.run()
