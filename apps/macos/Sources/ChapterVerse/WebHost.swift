import AppKit
import WebKit

/// 内置浏览器的标签页（DESIGN §4.2 ⑤）。
///
/// 外壳这一侧只做三件事：开页、把 core 给的那段 JS 交给页面、把结果交回去。
/// 选择器、风控判定、入库全在 core —— 这里一个选择器都不写，否则 macOS 和
/// 将来的 Windows（WebView2）各抄一份，抄本会漂移。
///
/// 两条不能松的：
/// - **页面脚本只在隔离世界（`WKContentWorld.defaultClient`）里跑。** 隔离世界和页面共享 DOM、
///   不共享 JS 全局 —— 页面看不见我们的变量，我们也不改它的脚本、不包它的 fetch
/// - **这里不决定点什么。** 助手要点的时候（`host:web-click`），core 算好坐标、核过字（投递、沟通、登录这类不点），
///   这里只往那个坐标送一次真的鼠标事件。打招呼、投递都由人在页面里点
///
/// 数据存在 `WKWebsiteDataStore.default()`：App 自己的容器，天然和 Safari / Chrome 隔开 ——
/// 在这里登录 BOSS 是单独登录一次，不借、也不碰你浏览器里的 cookie。
@MainActor
final class WebHost: NSObject, ObservableObject {
    static let shared = WebHost()

    /// 外壳实现的七项网页能力。`host:web-capabilities` 把它原样报出去，自检拿它数「能力 7 项」
    static let channels = [
        "host:web-open", "host:web-close", "host:web-tabs",
        "host:web-eval", "host:web-upload", "host:web-capabilities", "host:web-click",
    ]

    struct Tab: Identifiable, Equatable {
        let id: String
        var title: String
        var url: String
    }

    @Published private(set) var tabs: [Tab] = []
    @Published var currentId: String?
    @Published private(set) var loading = false
    /// 全览：页面比视口宽时整页缩到刚好放下（用户要求「不管面板多宽，默认看到整站」）；
    /// 关掉就是 1:1。记住上次的选择。
    ///
    /// 做法：网页视图本身做得比框大（可见尺寸 ÷ 缩放），超出的部分被框裁掉，再用 `magnification`
    /// 按同一个比例画小 —— 排版视口就是「这个站的最小宽度」，画出来正好铺满框。拖窗口、拖侧栏
    /// 只改缩放比例，页面不重排。三条走过的弯路：
    /// - 只用 `magnification`、视图和框一样大：排版视口没变宽，`100vw` 的顶栏只铺到八成宽、
    ///   `100vh` 的吸顶详情区底下空一截
    /// - `pageZoom`（Safari 的 ⌘-）：排版对了，但页面加载完之后**每改一次**，BOSS 搜索框里那个
    ///   SVG 图标就胀成一个巨大的放大镜 —— 而拖窗口就是在不停地改它
    /// - 缩外面那层视图的 bounds（AppKit 的坐标缩放）：独立小程序里好好的，放进 App 里 WebKit
    ///   算可见区域时看不到这层缩放，只画左上角一块
    /// 都不往页面里注入任何东西；页面自己的 CSS 缩放始终是 1
    ///
    /// 高度另有一个坑（2026-10-05）：magnification 让页面以为自己的视口是「视图 ÷ 缩放」那么高，
    /// 而视图本身已经是「可见 ÷ 缩放」—— 页面以为的视口比露出来的那一块高出 1/缩放 倍，
    /// 滚动范围按它算，于是长页面最底下那一截永远滚不出来（63% 时 2905 高的页最后 850 像素看不见），
    /// 网申表最底下的提交钮就在那一截里。所以高度按页面分两种（`appLike`，见 measure）：
    /// - 整页滚动的普通页面：视图和框一样高 —— 页面以为的视口正好是露出来的那一块，滚得到底；
    ///   代价是 100vh 只有框高的「缩放」那么多，普通页面不靠它排版
    /// - 整页不滚的应用式页面、或者有一整屏高的吸顶 / 固定栏（BOSS 列表页右边的详情）：视图照旧
    ///   「可见 ÷ 缩放」那么高，100vh 正好铺满框；这类页面底下那一截是无限加载区或者根本不滚
    @Published var fitToWidth: Bool = (UserDefaults.standard.object(forKey: "browser.fit") as? Bool) ?? true {
        didSet {
            UserDefaults.standard.set(fitToWidth, forKey: "browser.fit")
            views.values.forEach { refit($0) }
        }
    }
    /// 当前页的缩放（1 = 原大）。工具条上那个百分比
    @Published private(set) var zoom: CGFloat = 1
    /// 每个站的最小排版宽度（CSS 像素）：页面横向溢出时量到的宽度。按站记、记在偏好里 ——
    /// 同一个站的页面最小宽度差不多，下次打开第一眼就是全览，不用先按窄视口排一遍再重排
    private var minWidths: [String: CGFloat] =
        ((UserDefaults.standard.dictionary(forKey: "browser.minWidths") as? [String: Double]) ?? [:])
            .mapValues { CGFloat($0) }
    private var frameObservers: [String: NSObjectProtocol] = [:]
    @Published private(set) var canGoBack = false
    @Published private(set) var canGoForward = false
    /// 打不开的页面：标签页 → 原因。WebKit 开页失败只回调一次、不画任何东西，页面区就是一片空白 ——
    /// 「网址打错」「代理没开」「证书被拆」在空白上长得一模一样，所以这里得把原因留下来
    @Published private(set) var errors: [String: LoadError] = [:]

    struct LoadError: Equatable {
        let url: String
        /// 一句话结论
        let what: String
        /// 多半是环境的那几种，给一句往哪儿看
        let why: String?
        var host: String { URL(string: url)?.host ?? url }
    }

    var currentError: LoadError? { currentId.flatMap { errors[$0] } }

    /// 导航追踪，走 stderr。「页面一片空白」时唯一能回答「load 走到了哪一步」的东西
    private func trace(_ w: WKWebView, _ what: String) {
        let id = ids[ObjectIdentifier(w)] ?? "?"
        FileHandle.standardError.write("[web] \(id) \(what) url=\(w.url?.absoluteString ?? "nil") loading=\(w.isLoading)\n".data(using: .utf8)!)
    }

    /// 网站弹文件框时默认停在哪个文件上：采用中的那一版简历。侧栏读到 `web:context` 后填
    var uploadDefault: URL?
    /// 把当前标签页摆进窗口。窗口那一层装上它；没装时页面照样在屏幕外跑
    var present: ((_ background: Bool) -> Void)?

    private var views: [String: WKWebView] = [:]
    /// 助手上一次点击的时刻。紧接着页面要开新标签页（腾讯的卡片就是），那一页不抢焦点 —— 是助手点出来的，不是人
    private var agentClickAt: Date = .distantPast
    private var ids: [ObjectIdentifier: String] = [:]
    /// 这一页是不是应用式页面（见 fitToWidth 的注释）。没量过按是算 —— 和以前一样，量完再改
    private var appLike: [ObjectIdentifier: Bool] = [:]
    private var observers: [String: [NSKeyValueObservation]] = [:]
    private var waiters: [String: [CheckedContinuation<Void, Never>]] = [:]
    private var seq = 0

    private lazy var configuration: WKWebViewConfiguration = {
        let c = WKWebViewConfiguration()
        c.websiteDataStore = .default()
        // 本机 Safari 本尊的 UA 尾巴。**不冒充 Chrome** —— WKWebView 本来就是 WebKit，
        // 说自己是 Safari 是实话；读不到 Safari 的版本就不设，用 WebKit 的默认值
        if let name = Self.safariName() { c.applicationNameForUserAgent = name }
        // 页面自己弹窗（不是你点出来的）一律不开
        c.preferences.javaScriptCanOpenWindowsAutomatically = false
        return c
    }()

    var current: WKWebView? { currentId.flatMap { views[$0] } }

    // MARK: 标签页

    /// 开一个标签页，等首屏加载完。到点还没完就照常返回 —— SPA 的卡片本来就是之后才画的，
    /// core 会自己等「卡片出来了没有」，这里卡住只会让一次超时变成一次失败
    func open(_ url: String, background: Bool, timeoutMs: Int?) async throws -> JSONValue {
        guard let u = URL(string: url), let scheme = u.scheme?.lowercased(), ["http", "https"].contains(scheme) else {
            throw HostError("只能打开 http 或 https 网址：\(url)")
        }
        let (id, w) = makeTab(configuration)
        show(id, background: background)
        w.load(URLRequest(url: u))
        await waitLoad(id, timeoutMs: timeoutMs ?? 30_000)
        // 开失败了就说失败：交一张空白页回去，core 只会报「认不出岗位结构」，离真因差着一层
        if let e = errors[id] { throw HostError("无法打开 \(e.host)：\(e.what)") }
        return tabJSON(id)
    }

    /// 自检用：把一张内置的合成页装进一个新标签页。不联网
    /// `baseURL`：页面自己的地址（location.href）。只决定页面认为自己在哪，不发请求 —— 网申自检要一个 https 地址
    func openHTML(_ html: String, baseURL: URL? = nil) async -> String {
        let (id, w) = makeTab(configuration)
        show(id, background: false)
        w.loadHTMLString(html, baseURL: baseURL)
        await waitLoad(id, timeoutMs: 10_000)
        return id
    }

    /// 人在地址栏里敲的、或者从岗位池点「内置浏览器」带过来的。和 `open` 的区别是不等加载、不回值
    @discardableResult
    func userOpen(_ text: String, newTab: Bool = false) -> String? {
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !t.isEmpty, let u = URL(string: t.contains("://") ? t : "https://\(t)") else { return nil }
        if !newTab, let w = current {
            w.load(URLRequest(url: u))
            return currentId
        }
        let (id, w) = makeTab(configuration)
        show(id, background: false)
        let nav = w.load(URLRequest(url: u))
        trace(w, "userOpen \(u.absoluteString) nav=\(nav == nil ? "nil" : "ok") window=\(w.window == nil ? "none" : "yes")")
        return id
    }

    func close(_ id: String) {
        guard let w = views.removeValue(forKey: id) else { return }
        w.stopLoading()
        w.navigationDelegate = nil
        w.uiDelegate = nil
        w.removeFromSuperview()
        ids.removeValue(forKey: ObjectIdentifier(w))
        appLike.removeValue(forKey: ObjectIdentifier(w))
        observers.removeValue(forKey: id)
        if let o = frameObservers.removeValue(forKey: id) { NotificationCenter.default.removeObserver(o) }
        resumeWaiters(id)
        let at = tabs.firstIndex { $0.id == id } ?? 0
        tabs.removeAll { $0.id == id }
        if currentId == id {
            // 关掉当前页回到它左边那一页 —— 采集开过又关掉的页，不该把你丢到最后一个标签上
            currentId = tabs.isEmpty ? nil : tabs[max(0, min(at - 1, tabs.count - 1))].id
            syncChrome()
        }
    }

    func select(_ id: String) {
        guard views[id] != nil else { return }
        currentId = id
        syncChrome()
        present?(true)
    }

    func tabList() -> JSONValue {
        .array(tabs.map { tabJSON($0.id) })
    }

    // MARK: 页面脚本

    /// 在隔离世界里执行一段 core 给的 JS，返回可 JSON 化的值
    ///
    /// 30 秒不回就当失败：页面正在跳走时（打开要登录的页、被脚本转到登录页）WebKit 偶尔一直不调完成回调，
    /// 等它的那一步就永远停在那里 —— 2026-10-05 在腾讯校招的简历页上真停住过，窗口画着、助手不动
    func eval(_ id: String, _ js: String) async throws -> JSONValue {
        guard let w = views[id] else { throw HostError("内置浏览器里没有这个标签页：\(id)") }
        return try await withCheckedThrowingContinuation { c in
            let once = Once()
            w.evaluateJavaScript(js, in: nil, in: .defaultClient) { r in
                guard once.first() else { return }
                switch r {
                case .success(let v): c.resume(returning: Self.json(v))
                case .failure(let e):
                    // 脚本没有返回值（undefined）时 WebKit 报「不支持的类型」—— 那是「没有值」，不是失败
                    if Self.isUndefined(e) { c.resume(returning: .null) }
                    else { c.resume(throwing: HostError("页面脚本出错：\(Self.message(e))")) }
                }
            }
            DispatchQueue.main.asyncAfter(deadline: .now() + 30) {
                guard once.first() else { return }
                c.resume(throwing: HostError("页面 30 秒没有响应，可能正在跳转"))
            }
        }
    }

    /// 完成回调和超时谁先到谁算，另一个什么都不做。两边都在主线程上
    private final class Once: @unchecked Sendable {
        private var done = false
        func first() -> Bool { if done { return false }; done = true; return true }
    }

    /// 把字节递给文件框。`script` 是 core 的 `UPLOAD_BODY`；字节作为参数绑定进去，不拼进脚本源码
    func upload(_ id: String, ref: String, file: JSONValue, script: String) async throws -> JSONValue {
        guard let w = views[id] else { throw HostError("内置浏览器里没有这个标签页：\(id)") }
        guard case .object(let f) = file, case .string(let name)? = f["name"],
              case .string(let mime)? = f["mime"], case .string(let b64)? = f["base64"] else {
            throw HostError("host:web-upload 的文件参数不对")
        }
        let args: [String: Any] = ["ref": ref, "name": name, "mime": mime, "base64": b64]
        return try await withCheckedThrowingContinuation { c in
            w.callAsyncJavaScript(script, arguments: args, in: nil, in: .defaultClient) { r in
                switch r {
                case .success(let v): c.resume(returning: Self.json(v))
                case .failure(let e): c.resume(throwing: HostError("页面脚本出错：\(Self.message(e))"))
                }
            }
        }
    }

    /// 在页面看得见的那一块里的这个点（CSS 像素）上点一下：移入、按下、抬起，三个真的鼠标事件，页面收到的是 isTrusted 的点击 ——
    /// 能触发只允许用户手势的事（开新标签页），和人点的一样。点哪、能不能点是 core 定的，这里不知道页面上写着什么。
    ///
    /// 事件直接交给网页视图，不经窗口分发：窗口不在前台时，经窗口分发的第一下只会把窗口叫到前面（`--web-check`
    /// 里工具条那几项就是这么量出来的），而助手跑的时候人多半在用别的应用。
    ///
    /// 坐标换算不问 `magnification`：2026-10-04 真跑腾讯校招，它报 1.0，页面却按 0.67 排（devicePixelRatio 0.67、
    /// 排版宽 2028），点到了右边一大截以外。页面自己报的「看得见的那一块有多宽」才准 —— 那一块铺满网页视图，
    /// 缩放 = 视图宽 ÷ 那一块的 CSS 宽；视图贴着框的左上角（见 `refit`）
    func click(_ id: String, x: Double, y: Double, viewportWidth: Double) async throws -> JSONValue {
        guard let w = views[id] else { throw HostError("内置浏览器里没有这个标签页：\(id)") }
        if id != currentId {
            select(id)
            try? await Task.sleep(nanoseconds: 400_000_000)
        }
        guard let box = w.superview, let win = w.window else {
            throw HostError("内置浏览器没有显示出来，无法点击")
        }
        let z = w.frame.width / CGFloat(viewportWidth)
        let local = NSPoint(
            x: w.frame.minX + CGFloat(x) * z,
            y: box.isFlipped ? w.frame.minY + CGFloat(y) * z : w.frame.maxY - CGFloat(y) * z)
        guard box.bounds.contains(local) else {
            throw HostError("点击位置不在可见区域内（视口 \(Int(x)),\(Int(y)) · 缩放 \(String(format: "%.2f", z)) · 网页 \(Int(w.frame.width))×\(Int(w.frame.height)) · 框 \(Int(box.bounds.width))×\(Int(box.bounds.height))）")
        }
        let p = box.convert(local, to: nil)
        trace(w, "click css=\(Int(x)),\(Int(y)) z=\(String(format: "%.3f", z)) frame=\(w.frame) box=\(box.bounds) flipped=\(box.isFlipped)/\(w.isFlipped) local=\(local) win=\(p)")
        func event(_ type: NSEvent.EventType) -> NSEvent? {
            NSEvent.mouseEvent(with: type, location: p, modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime,
                               windowNumber: win.windowNumber, context: nil, eventNumber: 0, clickCount: 1,
                               pressure: type == .leftMouseDown ? 1 : 0)
        }
        guard let move = event(.mouseMoved), let down = event(.leftMouseDown), let up = event(.leftMouseUp) else {
            throw HostError("无法生成鼠标事件")
        }
        agentClickAt = Date()
        // 人点之前鼠标先移过去、按下和抬起之间也有几十毫秒
        w.mouseMoved(with: move)
        try? await Task.sleep(nanoseconds: UInt64.random(in: 80...180) * 1_000_000)
        w.mouseDown(with: down)
        try? await Task.sleep(nanoseconds: UInt64.random(in: 60...130) * 1_000_000)
        w.mouseUp(with: up)
        return .object(["ok": .bool(true)])
    }

    /// macOS 的 WebKit 没有旁听网络的通道：如实报 false，core 改走读页面模式
    func capabilities() -> JSONValue {
        .object([
            "netListen": .bool(false),
            "engine": .string(Self.engineName()),
            "channels": .array(Self.channels.map { .string($0) }),
        ])
    }

    // MARK: 浏览器框架（后退、前进、刷新）

    func goBack() { current?.goBack() }
    func goForward() { current?.goForward() }
    /// 打不开的那一页没有「当前页」，WebKit 的 reload 会静静地什么都不做 —— 重新开一次那个网址
    func reload() {
        guard let id = currentId, let w = views[id] else { return }
        if w.url == nil, let e = errors[id], let u = URL(string: e.url) { w.load(URLRequest(url: u)) }
        else { w.reload() }
    }

    // MARK: 内部

    private func makeTab(_ cfg: WKWebViewConfiguration) -> (String, WKWebView) {
        seq += 1
        let id = "t\(seq)"
        let w = WKWebView(frame: NSRect(x: 0, y: 0, width: 1100, height: 800), configuration: cfg)
        w.navigationDelegate = self
        w.uiDelegate = self
        w.allowsBackForwardNavigationGestures = true
        views[id] = w
        ids[ObjectIdentifier(w)] = id
        tabs.append(Tab(id: id, title: "新标签页", url: ""))
        let touch: (WKWebView) -> Void = { [weak self] w in
            Task { @MainActor in self?.sync(w) }
        }
        // 视口一变就重算缩放：拖窗口、收侧栏、折目录都会改它的宽
        w.postsFrameChangedNotifications = true
        frameObservers[id] = NotificationCenter.default.addObserver(
            forName: NSView.frameDidChangeNotification, object: w, queue: .main) { [weak self] _ in
            Task { @MainActor in self?.refit(w) }
        }
        observers[id] = [
            w.observe(\.title) { w, _ in touch(w) },
            w.observe(\.url) { w, _ in touch(w) },
            w.observe(\.isLoading) { w, _ in touch(w) },
            w.observe(\.canGoBack) { w, _ in touch(w) },
            w.observe(\.canGoForward) { w, _ in touch(w) },
        ]
        return (id, w)
    }

    /// 新开的页成为当前页 —— 采集开的页也是：工具在做什么，你看得见。
    /// background 只是不抢焦点（不把应用切到前台），不是藏起来
    private func show(_ id: String, background: Bool) {
        currentId = id
        syncChrome()
        present?(background)
    }

    private func sync(_ w: WKWebView) {
        guard let id = ids[ObjectIdentifier(w)], let i = tabs.firstIndex(where: { $0.id == id }) else { return }
        // 开失败后 WebKit 把 url 清回 nil；这时标签和地址栏留着没打开的那个网址，人才知道失败的是哪一个
        let err = w.url == nil ? errors[id] : nil
        let url = w.url?.absoluteString ?? err?.url ?? ""
        let title = err.map { "无法打开 · \($0.host)" }
            ?? ((w.title ?? "").isEmpty ? (w.url?.host ?? "新标签页") : w.title!)
        if tabs[i].title != title || tabs[i].url != url { tabs[i] = Tab(id: id, title: title, url: url) }
        if id == currentId { syncChrome() }
    }

    private func syncChrome() {
        zoom = current.map(Self.scale(of:)) ?? 1
        loading = current?.isLoading ?? false
        canGoBack = current?.canGoBack ?? false
        canGoForward = current?.canGoForward ?? false
    }

    private func tabJSON(_ id: String) -> JSONValue {
        let t = tabs.first { $0.id == id }
        return .object([
            "tabId": .string(id),
            "url": .string(views[id]?.url?.absoluteString ?? t?.url ?? ""),
            "title": .string(views[id]?.title ?? t?.title ?? ""),
        ])
    }

    private func waitLoad(_ id: String, timeoutMs: Int) async {
        await withCheckedContinuation { (c: CheckedContinuation<Void, Never>) in
            waiters[id, default: []].append(c)
            Task { @MainActor [weak self] in
                try? await Task.sleep(nanoseconds: UInt64(max(timeoutMs, 0)) * 1_000_000)
                self?.resumeWaiters(id)
            }
        }
    }

    private func resumeWaiters(_ id: String) {
        for c in waiters.removeValue(forKey: id) ?? [] { c.resume() }
    }

    private func finished(_ w: WKWebView) {
        guard let id = ids[ObjectIdentifier(w)] else { return }
        resumeWaiters(id)
        sync(w)
        measure(w)
        // SPA 的正文多半是加载完之后才画出来的，那时宽度才定；再读一次
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) { [weak self] in self?.measure(w) }
        // 页头是脚本后画的单页应用（携程、字节）：1.5 秒时常常还没画完
        DispatchQueue.main.asyncAfter(deadline: .now() + 4) { [weak self] in self?.measure(w) }
    }

    // MARK: 全览

    /// 内容要多宽、排版视口宽度（CSS 像素）、「是不是应用式页面」（整页不滚，或者有一整屏高的吸顶 / 固定栏），
    /// 和「页头是不是挤坏了」。只读、不改 DOM —— 这是视口适配，不是页面逻辑，所以不走 core 的脚本表：
    /// Windows 那边 WebView2 有自己的 ZoomFactor，要的也不是这段
    ///
    /// 内容宽度不只看往右溢出：居中排的一排卡片比视口宽时两头一起出去（美团校招首页），左边那截 scrollWidth 不算。
    /// 被 overflow 裁着的（轮播里排在外面的那几张）、整个挪到屏幕外的（读屏用的 left: -9999px）不算 —— 那是本来就藏着的。
    ///
    /// 挤坏了：页面没溢出、只是挤在一起。2026-10-05 真站上看到两种：携程的导航「社会招聘」一个字一行竖着排，
    /// 字节页头右边的「社会招聘」按钮压住了「职位」。都只看页头那一带（顶上 200 像素）：
    /// 短标签（≤16 个字）折成好几行，或者一段字有三成以上被别的字、链接、按钮、带底色或边框的块盖住
    private static let layoutWidthJS = """
        (() => {
          const d = document.documentElement, ch = d.clientHeight, vw = d.clientWidth;
          let tall = d.scrollHeight <= ch + 2;
          let left = 0;
          const clipped = (el) => {
            for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
              const o = getComputedStyle(p).overflowX;
              if (o !== 'visible') return true;
            }
            return false;
          };
          // 逐个元素走一遍，不按任何选择器找：外壳不认识任何站的页面结构
          if (document.body) {
            const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT);
            let n = 0;
            for (let el = walk.nextNode(); el && n < 6000; el = walk.nextNode(), n++) {
              if (!tall && el.offsetHeight >= ch * 0.7) {
                const p = getComputedStyle(el).position;
                if (p === 'sticky' || p === 'fixed') tall = true;
              }
              const r = el.getBoundingClientRect();
              if (r.left < -2 && r.right > 0 && r.width < vw * 2 && r.height > 0 && -r.left > left && !clipped(el)) left = -r.left;
            }
          }
          const squeezed = (() => {
            if (!document.body) return false;
            const BAND = 200;
            const inBand = (r) => r.width > 0 && r.height > 0 && r.top < BAND && r.bottom > 0 && r.right > 0 && r.left < vw;
            const texts = [];
            const tw = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
            for (let t = tw.nextNode(); t && texts.length < 150; t = tw.nextNode()) {
              const s = (t.nodeValue || '').trim();
              const el = t.parentElement;
              if (!s || s.length > 16 || !el || el.closest('svg')) continue;
              const st = getComputedStyle(el);
              if (st.visibility === 'hidden' || Number(st.opacity) === 0 || st.writingMode.indexOf('vertical') === 0) continue;
              const range = document.createRange();
              range.selectNodeContents(t);
              const rs = Array.from(range.getClientRects()).filter(inBand);
              if (!rs.length) continue;
              const lines = new Set(rs.map((x) => Math.round(x.top))).size;
              if (lines >= 3 || (lines === 2 && s.length <= 6)) return true;
              texts.push({ el, r: rs[0] });
            }
            const boxes = [];
            const ew = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT);
            for (let el = ew.nextNode(); el && boxes.length <= 300; el = ew.nextNode()) {
              const r = el.getBoundingClientRect();
              if (!inBand(r) || r.width > vw * 0.6 || r.height > BAND) continue;
              const tag = el.tagName.toLowerCase();
              const st = getComputedStyle(el);
              if (st.visibility === 'hidden' || Number(st.opacity) === 0) continue;
              const painted = (st.backgroundColor && st.backgroundColor !== 'transparent' && st.backgroundColor.indexOf('rgba(0, 0, 0, 0)') < 0)
                || parseFloat(st.borderTopWidth) > 0 || parseFloat(st.borderLeftWidth) > 0;
              if (painted || tag === 'a' || tag === 'button') boxes.push({ el, r });
            }
            const area = (a) => Math.max(0, a.right - a.left) * Math.max(0, a.bottom - a.top);
            const meet = (a, b) => area({ left: Math.max(a.left, b.left), right: Math.min(a.right, b.right), top: Math.max(a.top, b.top), bottom: Math.min(a.bottom, b.bottom) });
            for (const t of texts) {
              const own = area(t.r);
              if (!own) continue;
              for (const o of texts) if (o !== t && !o.el.contains(t.el) && !t.el.contains(o.el) && meet(t.r, o.r) > own * 0.3) return true;
              for (const b of boxes) if (!b.el.contains(t.el) && !t.el.contains(b.el) && meet(t.r, b.r) > own * 0.3) return true;
            }
            return false;
          })();
          const need = Math.max(d.scrollWidth, document.body ? document.body.scrollWidth : 0) + Math.round(left);
          return [need, vw, tall ? 1 : 0, squeezed ? 1 : 0];
        })()
        """

    /// 页头挤坏了、但没有溢出可量的时候，按这几档放宽排版视口（常见的桌面宽度）
    private static let desktopSteps: [CGFloat] = [1280, 1366, 1440, 1600]

    /// 按站记宽度用的键。本地装进来的页（about:blank）没有 host，按协议名记
    private static func siteKey(_ w: WKWebView) -> String? { w.url.map { $0.host ?? $0.scheme ?? "" } }

    /// 横向溢出了，溢出时的内容宽度就是这个站的最小排版宽度；没溢出就什么都不改
    private func measure(_ w: WKWebView) {
        guard let host = Self.siteKey(w) else { return }
        w.evaluateJavaScript(Self.layoutWidthJS, in: nil, in: .defaultClient) { [weak self] r in
            guard case .success(let v) = r, let a = v as? [Double], a.count == 4 else { return }
            Task { @MainActor in
                guard let self else { return }
                let key = ObjectIdentifier(w)
                let app = a[2] > 0
                if self.appLike[key] != app {
                    self.appLike[key] = app
                    self.refit(w)
                }
                var want: CGFloat?
                if a[0] > a[1] + 2 { want = CGFloat(a[0]) }
                // 没溢出但页头挤坏了：往上放宽一档，排好之后再量一次，还挤就再放一档（最多到 1600、不缩到一半以下）
                else if a[3] > 0, self.fitToWidth, let box = w.superview?.bounds.width, box > 0,
                        let next = Self.desktopSteps.first(where: { $0 > CGFloat(a[1]) + 2 && $0 <= box * 2 }) {
                    want = next
                    DispatchQueue.main.asyncAfter(deadline: .now() + 0.8) { [weak self] in self?.measure(w) }
                }
                guard let want else { return }
                self.minWidths[host] = want
                // 只记真网站的；自检装进来的本地页（about:blank）不往偏好里写
                if w.url?.host != nil {
                    let real = self.minWidths.filter { $0.key.contains(".") }.mapValues { Double($0) }
                    UserDefaults.standard.set(real, forKey: "browser.minWidths")
                }
                self.refit(w)
            }
        }
    }

    /// 摆在窗口里那一页的可见宽度（点）。缩放之后网页自己的宽度是放大过的，问它不准
    var visibleWidth: CGFloat { current.map { $0.superview?.bounds.width ?? $0.bounds.width } ?? 0 }

    private static func scale(of w: WKWebView) -> CGFloat { w.magnification }

    /// 可见宽度比这个站的最小排版宽度窄就缩到刚好放下，不窄就 1:1。关了全览一律 1:1。
    /// 不缩到一半以下：哪个页面里有一条横向溢出的长轮播，量出来的宽度会离谱。
    /// 网页视图是可见尺寸 ÷ 缩放那么大、贴着框的左上角（框裁掉超出的部分），再按缩放画小：
    /// 网页的视口宽 = 可见宽度 ÷ 缩放 = 这个站的最小宽度，画出来正好铺满框。
    /// 点击、滚动的坐标换算是 WebKit 自己的 magnification 管的
    func refit(_ w: WKWebView) {
        guard let id = ids[ObjectIdentifier(w)], let box = w.superview else { return }
        let vw = box.bounds.width, vh = box.bounds.height
        guard vw > 0, vh > 0 else { return }
        var z: CGFloat = 1
        if fitToWidth, let host = Self.siteKey(w), let mw = minWidths[host], mw > 0 {
            z = max(0.5, min(1, vw / mw))
        }
        // 框不是翻转坐标（原点在左下）：要贴左上角，原点往下挪出多出来的那一截。
        // 高度：应用式页面「可见 ÷ 缩放」（100vh 铺满框），普通页面和框一样高（滚得到底），见 fitToWidth
        let h = (appLike[ObjectIdentifier(w)] ?? true) ? vh / z : vh
        let frame = NSRect(x: 0, y: vh - h, width: vw / z, height: h).integral
        if w.frame != frame { w.frame = frame }
        if abs(w.magnification - z) > 0.002 { w.setMagnification(z, centeredAt: .zero) }
        if id == currentId, zoom != z { zoom = z }
    }

    // MARK: 工具

    /// 本机 Safari 的版本，拼成 WebKit 的 UA 尾巴。读不到就是 nil
    static func safariName() -> String? {
        let plist = URL(fileURLWithPath: "/Applications/Safari.app/Contents/Info.plist")
        guard let d = NSDictionary(contentsOf: plist),
              let v = d["CFBundleShortVersionString"] as? String, !v.isEmpty else { return nil }
        return "Version/\(v) Safari/605.1.15"
    }

    static func engineName() -> String {
        let v = Bundle(for: WKWebView.self).infoDictionary?["CFBundleShortVersionString"] as? String
        return v.map { "WebKit \($0)" } ?? "WebKit"
    }

    /// evaluateJavaScript 交回来的 Foundation 值 → JSONValue
    static func json(_ v: Any?) -> JSONValue {
        switch v {
        case nil, is NSNull: return .null
        case let n as NSNumber:
            return CFGetTypeID(n) == CFBooleanGetTypeID() ? .bool(n.boolValue) : .number(n.doubleValue)
        case let s as String: return .string(s)
        case let a as [Any]: return .array(a.map { json($0) })
        case let d as [String: Any]: return .object(d.mapValues { json($0) })
        default: return .string(String(describing: v!))
        }
    }

    private static func isUndefined(_ e: Error) -> Bool {
        let ns = e as NSError
        return ns.domain == WKError.errorDomain && ns.code == WKError.Code.javaScriptResultTypeIsUnsupported.rawValue
    }

    private static func message(_ e: Error) -> String {
        let ns = e as NSError
        return (ns.userInfo["WKJavaScriptExceptionMessage"] as? String) ?? e.localizedDescription
    }
}

extension WebHost: WKNavigationDelegate, WKUIDelegate {
    func webView(_ w: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
        trace(w, "start")
        // 新一次导航开始，上一次的失败就作废（重试、或者人换了个网址）
        if let id = ids[ObjectIdentifier(w)], errors.removeValue(forKey: id) != nil { sync(w) }
    }

    func webView(_ w: WKWebView, didCommit navigation: WKNavigation!) {
        trace(w, "commit")
        // 新的一页开始画之前先按这个站记下的宽度定好缩放：没记过的站回到 1:1，加载完再量
        refit(w)
    }

    func webViewWebContentProcessDidTerminate(_ w: WKWebView) { trace(w, "WebContent 进程没了") }

    func webView(_ w: WKWebView, didFinish navigation: WKNavigation!) {
        trace(w, "finish")
        finished(w)
    }

    func webView(_ w: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        trace(w, "fail \((error as NSError).domain) \((error as NSError).code) \(error.localizedDescription)")
        if Self.isNotAFailure(error) { return }
        failed(w, error)
        finished(w)
    }

    func webView(_ w: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        trace(w, "prov-fail \((error as NSError).domain) \((error as NSError).code) \(error.localizedDescription)")
        if Self.isNotAFailure(error) { return }
        failed(w, error)
        finished(w)
    }

    /// 被下一次跳转顶掉的那一次（-999）不算完：等跳过去的那一页。
    /// 页面跳到 App 自定义协议（bosszp:// 之类）时 WebKit 报 102「被策略打断」，那也不是打不开
    private static func isNotAFailure(_ e: Error) -> Bool {
        let ns = e as NSError
        return (ns.domain == NSURLErrorDomain && ns.code == NSURLErrorCancelled)
            // 102 = WebKitErrorFrameLoadInterruptedByPolicyChange，Swift 的 WKError.Code 里没有这一个
            || (ns.domain == WKError.errorDomain && ns.code == 102)
    }

    private func failed(_ w: WKWebView, _ e: Error) {
        guard let id = ids[ObjectIdentifier(w)] else { return }
        let ns = e as NSError
        let url = (ns.userInfo[NSURLErrorFailingURLStringErrorKey] as? String)
            ?? w.url?.absoluteString ?? tabs.first { $0.id == id }?.url ?? ""
        let (what, why) = Self.describe(ns)
        errors[id] = LoadError(url: url, what: what, why: why)
    }

    /// 把 WebKit 的错误说成人话。why 只在「多半是环境」的那几种上给 ——
    /// 这台机器上最常见的一种：代理软件只给了一个本地端口、没开系统代理，
    /// 而内置浏览器和 Safari 一样只认系统设置，不认别处配的代理变量
    static func describe(_ ns: NSError) -> (String, String?) {
        let net = "内置浏览器使用系统的网络和代理设置。如果使用了代理软件，请确认已开启系统代理或 TUN 模式，或关闭代理后重试。"
        guard ns.domain == NSURLErrorDomain else { return (ns.localizedDescription, nil) }
        switch ns.code {
        case NSURLErrorCannotFindHost, NSURLErrorDNSLookupFailed:
            return ("找不到该域名", "请检查网址是否正确。")
        case NSURLErrorNotConnectedToInternet: return ("没有网络连接", nil)
        case NSURLErrorTimedOut: return ("连接超时", net)
        case NSURLErrorCannotConnectToHost: return ("无法连接服务器", net)
        case NSURLErrorNetworkConnectionLost: return ("连接已中断", net)
        case NSURLErrorSecureConnectionFailed, NSURLErrorServerCertificateUntrusted,
             NSURLErrorServerCertificateHasBadDate, NSURLErrorServerCertificateHasUnknownRoot,
             NSURLErrorServerCertificateNotYetValid:
            return ("无法建立安全连接", "证书不受信任，可能有代理在拦截 HTTPS。" + net)
        case NSURLErrorBadURL, NSURLErrorUnsupportedURL: return ("网址无效", nil)
        default: return (ns.localizedDescription, nil)
        }
    }

    /// 页面要开新窗口（`target=_blank`、你点出来的那种）：在内置浏览器里开一个新标签页。
    /// 必须用 WebKit 给的这份配置 —— 换一份它会直接崩
    func webView(_ w: WKWebView, createWebViewWith cfg: WKWebViewConfiguration,
                 for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        let (id, nw) = makeTab(cfg)
        show(id, background: Date().timeIntervalSince(agentClickAt) < 3)
        return nw
    }

    func webViewDidClose(_ w: WKWebView) {
        if let id = ids[ObjectIdentifier(w)] { close(id) }
    }

    /// 网站弹文件框：由 App 弹系统的选文件框，默认停在采用中的那一版简历上。
    /// 传哪一份是人选的 —— 这里只是把最可能的那一份摆在眼前
    func webView(_ w: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        let p = NSOpenPanel()
        p.canChooseFiles = true
        p.canChooseDirectories = parameters.allowsDirectories
        p.allowsMultipleSelection = parameters.allowsMultipleSelection
        p.message = uploadDefault == nil
            ? "选择要上传的文件"
            : "默认选中当前版本的简历。"
        // 给的是文件地址时，选文件框会停在它所在的目录、并把它选中
        if let u = uploadDefault { p.directoryURL = u }
        if let win = w.window {
            p.beginSheetModal(for: win) { r in completionHandler(r == .OK ? p.urls : nil) }
        } else {
            completionHandler(p.runModal() == .OK ? p.urls : nil)
        }
    }
}
