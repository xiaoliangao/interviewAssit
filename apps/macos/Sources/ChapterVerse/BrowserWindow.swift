import AppKit
import SwiftUI
import WebKit

/// 内置浏览器（DESIGN §4.2 ⑤）：主窗口里的一个面板，左边是网页，右边是侧栏。
///
/// 桌面端不再装 Chrome 扩展、不再配对本地桥，浏览器就嵌在 App 里。侧栏回答两件事 ——
/// 「这一页我见过没有、投过没有、值不值得」和「收进岗位池」—— 而这两件都只读页面，
/// **侧栏里没有任何替你点页面按钮的东西**。打招呼、投递都在页面里由你自己点，点完回来记一笔。
///
/// 起初是一扇独立的窗（「网页要宽，侧栏要一直在旁边」），2026-10-03 用户要求在一个窗口内完成，
/// 于是收进主窗口：目录可折叠、右侧栏可收起，网页该宽的时候就能宽。
/// 页面本身活在 `WebHost` 里，切到别的面板再切回来原样还在
enum BrowserPanel {
    /// 让 WebHost 知道怎么把页面摆出来。启动时装一次；之后 sidecar 开页时面板会自己切过来
    @MainActor static func install(_ model: AppModel) {
        // 不换栏：这里每开一张页、每切一次标签都会进来，换栏的话在网申栏点开一张官网页会被甩到 BOSS 栏
        WebHost.shared.present = { background in show(model, activate: !background, source: nil) }
    }

    /// 切到岗位池、右边换成浏览器，并把主窗口叫出来。activate = 切到前台；不切时只是摆到前面，不抢焦点。
    /// 浏览器不再单独占一个面板（2026-10-04 用户要求）：它在岗位池右边，两栏都有 ——
    /// 网申在官网上填表，BOSS 在页面里打招呼。source 给了就顺手换到那一栏：sidecar 开页只为采 BOSS，
    /// 所以默认是 BOSS；人从详情里点开一页时传 nil，留在原来那一栏。
    /// 返回主窗口：自检拍它用
    @MainActor @discardableResult
    static func show(_ model: AppModel, activate: Bool = true, source: JobFilter_source? = .boss) -> NSWindow {
        let w = MainWindow.current ?? openMainWindow(model)
        if let source { model.poolSource = source }
        model.poolBrowser = true
        model.jumpTo = .jobs
        if activate {
            w.makeKeyAndOrderFront(nil)
            NSApp.activate(ignoringOtherApps: true)
        } else if !w.isVisible {
            w.orderFront(nil)
        }
        return w
    }
}

extension AppModel {
    /// 在内置浏览器里开一页，右边换成浏览器，不换栏。已经开着这一页就切过去 —— 连点几下不该攒出一排一样的
    func openInBrowser(_ url: String) {
        BrowserPanel.show(self, source: nil)
        if let t = WebHost.shared.tabs.first(where: { $0.url == url }) { WebHost.shared.select(t.id) }
        else { WebHost.shared.userOpen(url, newTab: true) }
    }

    /// 「打开 BOSS」：选中的岗位有 BOSS 地址就开它，没有就开 BOSS 首页（已经有页面时只把浏览器换出来）
    func openBrowser() {
        if let u = detail?.urls.first(where: { $0.contains("zhipin.com") }) {
            openInBrowser(u)
        } else {
            BrowserPanel.show(self)
            openBossHome()
        }
    }

    /// 这个岗位在当前那一栏该开哪一页：BOSS 栏开 BOSS 的，网申栏开官网的；没有对应的就开随便哪个能开的
    func pageURL(_ d: JobDetail) -> String? {
        let http = d.urls.filter { $0.hasPrefix("http") }
        let boss = http.filter { $0.contains("zhipin.com") }
        let other = http.filter { !$0.contains("zhipin.com") }
        return (poolSource == .boss ? boss.first ?? other.first : other.first ?? boss.first)
    }

    /// 换到浏览器时一页都没开：BOSS 那一栏开首页；网申那一栏开选中岗位的官网页，没选就空着（地址栏能输）
    func fillEmptyBrowser() {
        guard WebHost.shared.tabs.isEmpty else { return }
        if poolSource == .boss { openBossHome() }
        else if let d = detail, let u = pageURL(d) { WebHost.shared.userOpen(u, newTab: true) }
    }
}

// MARK: - 窗口内容

struct BrowserView: View {
    @ObservedObject var model: AppModel
    @ObservedObject var web: WebHost
    /// 右侧栏收起与否，记住上次的选择。BOSS 的列表页本身就要 1200 宽，侧栏在那时候是奢侈品
    @AppStorage("browser.sidebar") private var sidebarShown = true
    /// 右侧栏的宽度，拖分隔线改，记住上次的值（和左边目录一样能拖）
    @AppStorage("browser.sidebarWidth") private var sidebarWidth: Double = Double(BrowserSidebar.width)

    var body: some View {
        // 工具条住进标题栏那一带（和红绿灯同一行），不再在它底下另起一行。
        // 那一带原来是空的：主窗口标题栏透明、内容铺到顶，但 SwiftUI 默认把它当安全区让出来 ——
        // 别的面板让出来没关系（面板头本来就有上边距），这里让出来就是网页上方白白一条 28 点的空。
        // 外层量标题栏多高（安全区）、在窗口里的横向位置；里层不让安全区，从窗口上沿开始排。
        // 只量不排的那一层必须在外面 —— 不让安全区的那层读到的安全区是 0
        GeometryReader { outer in
            let band = outer.safeAreaInsets.top
            let x = outer.frame(in: .global).minX
            GeometryReader { geo in
                // 量一次可用宽度：侧栏再宽也得给网页留够地方，不然窗口窄的时候整块内容会被挤出视口
                // 放进岗位池之后左边还有一列岗位，默认窗口里剩不下「网页 480 + 侧栏 240」——
                // 放不下就不摆侧栏，不然整块内容会被挤出视口（两头各切掉一截）
                content(range: BrowserSidebar.widthRange(total: geo.size.width), band: band,
                        lead: Self.clearLights(band: band, x: x),
                        fits: geo.size.width >= BrowserSidebar.webMinWidth + BrowserSidebar.widthRange(total: 0).lowerBound + 1)
                    .frame(width: geo.size.width, height: geo.size.height)
            }
            .ignoresSafeArea(.container, edges: .top)
        }
        .background(D.paper)
    }

    /// 工具条左端得从哪儿开始才不压红绿灯。目录收起时这一面板贴着窗口左缘，红绿灯就在工具条头上。
    /// 量窗口自己的缩放钮，不写死 —— 各版系统红绿灯的大小、间距不一样。
    /// 没有标题栏那一带（截图窗口、全屏）就不用让
    static func clearLights(band: CGFloat, x: CGFloat) -> CGFloat {
        guard band > 0, let b = MainWindow.current?.standardWindowButton(.zoomButton), let sv = b.superview else { return 0 }
        return sv.convert(b.frame, to: nil).maxX + D.group - x
    }

    private func content(range: ClosedRange<CGFloat>, band: CGFloat, lead: CGFloat, fits: Bool) -> some View {
        HStack(spacing: 0) {
            VStack(spacing: 0) {
                BrowserToolbar(web: web, sidebarShown: $sidebarShown, sidebarFits: fits, band: band, lead: lead,
                               collapseNav: { model.sidebarCollapsed.toggle() })
                // 一个标签都没有时不留一条空的标签栏 —— 空栏看着像少画了什么
                if !web.tabs.isEmpty { TabStrip(web: web) }
                Divider().overlay(D.rule)
                if web.currentId == nil {
                    // 网申那一栏开的是官网页：有选中的岗位就给它的那一页，不往 BOSS 上引
                    if model.poolSource == .portal {
                        BrowserEmpty(lead: "在左侧选择岗位以打开其官网页面，或在地址栏输入网址。",
                                     action: model.detail.flatMap { model.pageURL($0) }.map { u in ("打开「\(model.detail?.title ?? "")」", { model.openInBrowser(u) }) })
                    } else {
                        BrowserEmpty(lead: "在地址栏输入网址，或打开 BOSS 直聘。",
                                     action: ("打开 BOSS 直聘", { web.userOpen("https://www.zhipin.com/", newTab: true) }))
                    }
                } else if let e = web.currentError {
                    LoadFailure(error: e, retry: { web.reload() })
                } else {
                    WebContainer(web: web)
                }
            }
            .frame(minWidth: BrowserSidebar.webMinWidth)
            if sidebarShown && fits {
                Divider().overlay(D.rule)
                Group {
                    if let run = model.agent, model.agentPane {
                        AgentLog(model: model, run: run, band: band)
                    } else {
                        BrowserSidebar(model: model, web: web, band: band)
                    }
                }
                    .frame(width: min(max(CGFloat(sidebarWidth), range.lowerBound), range.upperBound))
                    .overlay(alignment: .leading) {
                        SidebarGrip(width: $sidebarWidth, range: range)
                    }
            }
        }
    }
}

/// 右侧栏左缘那条看不见的拖动带。
///
/// 压在侧栏这一侧、不叠到网页上：叠在 WKWebView 上的 SwiftUI 手势收不到鼠标 —— 底下那个
/// AppKit 视图会先把事件吃掉。侧栏有 20 的内边距，这 6 个点里没有任何内容。
/// 拖的时候按全局坐标算位移：拖动带自己跟着侧栏一起动，用本地坐标会自己追自己
private struct SidebarGrip: View {
    @Binding var width: Double
    let range: ClosedRange<CGFloat>
    @State private var start: Double?
    @State private var hovering = false

    var body: some View {
        Rectangle()
            .fill(Color.clear)
            .frame(width: 6)
            .overlay(alignment: .leading) {
                // 悬停或拖动时那条分隔线描深一点，告诉你「这条能拖」
                Rectangle().fill(D.ink.opacity(0.35)).frame(width: 1)
                    .opacity(hovering || start != nil ? 1 : 0)
            }
            .contentShape(Rectangle())
            .onHover { inside in
                // push / pop 要成对，不然光标会卡在箭头上
                if inside, !hovering { NSCursor.resizeLeftRight.push() }
                if !inside, hovering, start == nil { NSCursor.pop() }
                hovering = inside
            }
            .gesture(
                DragGesture(minimumDistance: 1, coordinateSpace: .global)
                    .onChanged { v in
                        if start == nil { start = width }
                        // 往左拖是变宽
                        let w = (start ?? width) - Double(v.translation.width)
                        width = min(max(w, Double(range.lowerBound)), Double(range.upperBound))
                    }
                    .onEnded { _ in
                        start = nil
                        if !hovering { NSCursor.pop() }
                    }
            )
            .help("拖动调整侧栏宽度")
    }
}

/// 还没有打开的页面。和别的面板一样是一页校样：宋体标题、墨线、一句请你动手的话
struct BrowserEmpty: View {
    let lead: String
    /// 那颗主按钮：字和动作。没有可开的就不摆
    var action: (String, () -> Void)?

    var body: some View {
        VStack(alignment: .leading, spacing: D.between) {
            PanelHeader(title: "内置浏览器", summary: "没有打开的页面")
            VStack(alignment: .leading, spacing: D.group) {
                Prose(text: lead)
                // 第一次进来最容易卡住的就是这一步：在 Chrome 里登录过，到这里却是未登录
                Prose(text: "内置浏览器的登录状态与 Safari、Chrome 相互独立，登录一次后会保留。",
                      font: D.small).foregroundStyle(D.quiet)
            }
            if let (label, run) = action {
                Button(label, action: run).buttonStyle(.ink)
            }
        }
        .panelSurface()
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
    }
}

/// 打不开的页面。WebKit 失败时什么都不画，空白上看不出「网址打错」和「代理没开」的区别 ——
/// 这里把原因说出来，再给一个真能重试的按钮（失败的页没有「当前页」，刷新钮背后得重开那个网址）
struct LoadFailure: View {
    let error: WebHost.LoadError
    let retry: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: D.between) {
            PanelHeader(title: "无法打开 \(error.host)", summary: "")
            VStack(alignment: .leading, spacing: D.group) {
                Text(error.what).font(D.bodyEmph)
                // 原样的网址放在一块沉底里：要对着它找「哪一位打错了」，得一字不差、能选中复制
                Text(error.url)
                    .font(D.verbatim).foregroundStyle(D.quiet)
                    .lineLimit(3).truncationMode(.middle)
                    .textSelection(.enabled)
                    .padding(.horizontal, 10).padding(.vertical, 7)
                    .frame(maxWidth: D.proseWidth, alignment: .leading)
                    .background(D.sunken)
                    .clipShape(RoundedRectangle(cornerRadius: 6, style: .continuous))
                if let why = error.why {
                    Prose(text: why, font: D.small).foregroundStyle(D.quiet)
                }
            }
            Button("重试", action: retry).buttonStyle(.ink)
        }
        .panelSurface()
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
    }
}

/// 标签条。当前那一个是墨字、字重高一档，脚下一道墨线 —— 像书边上翻到的那一页的索引签。
///
/// 不给当前标签垫一块底色：这套界面分层靠字重和留白，不靠框；
/// 深色下那块底和纸几乎一样深，本来也看不出哪个是当前
struct TabStrip: View {
    @ObservedObject var web: WebHost

    var body: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 2) {
                ForEach(web.tabs) { t in
                    TabItem(title: t.title, on: t.id == web.currentId, failed: web.errors[t.id] != nil,
                            select: { web.select(t.id) }, close: { web.close(t.id) })
                }
            }
            .padding(.horizontal, D.inline)
        }
        .frame(height: 32)
    }
}

private struct TabItem: View {
    let title: String
    let on: Bool
    /// 这一页没打开。只是一个灰色记号 —— 打不开不是「你欠一个判断」，不上朱
    let failed: Bool
    let select: () -> Void
    let close: () -> Void
    @State private var hover = false

    var body: some View {
        HStack(spacing: 6) {
            if failed {
                Image(systemName: "exclamationmark.circle").font(.system(size: 10)).foregroundStyle(D.quiet)
            }
            Text(title.isEmpty ? "新标签页" : title)
                .font(.system(size: 12, weight: on ? .medium : .regular))
                .foregroundStyle(on ? D.ink : D.quiet)
                .lineLimit(1).truncationMode(.tail)
            Button(action: close) {
                Image(systemName: "xmark").font(.system(size: 8, weight: .bold))
                    .frame(width: 16, height: 16)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .foregroundStyle(D.quiet)
            // 不在当前、又没悬停时藏起来：一排 × 读起来像一排「关掉我」。
            // 看不见的时候也点不到，免得点标签右半边时误关
            .opacity(on || hover ? 1 : 0)
            .allowsHitTesting(on || hover)
            .help("关闭标签页")
        }
        .padding(.leading, 12).padding(.trailing, 6)
        // 和标签条一样高：当前那一签的墨线正好压在底下那道分隔线上，像书边的索引签贴着页边。
        // 以前工具条夹在标签条和分隔线之间，这两道线碰不到；工具条挪上去之后差两点就成了一高一低两道线
        .frame(height: 32)
        .frame(maxWidth: 200, alignment: .leading)
        .background(alignment: .bottom) {
            Rectangle().fill(on ? D.ink : Color.clear).frame(height: 2)
        }
        .background(RoundedRectangle(cornerRadius: 5, style: .continuous)
            .fill(D.ink.opacity(hover && !on ? 0.04 : 0)).padding(.bottom, 2))
        .contentShape(Rectangle())
        .onTapGesture(perform: select)
        .onHover { hover = $0 }
        .help(title)
    }
}

/// 后退、前进、刷新、地址栏。这些都是「你在浏览」—— 和自动化无关
struct BrowserToolbar: View {
    @ObservedObject var web: WebHost
    @Binding var sidebarShown: Bool
    /// 这么宽摆不摆得下右侧栏。摆不下时那颗钮按了也不会出来，所以禁掉、说清楚为什么
    var sidebarFits = true
    /// 标题栏那一带的高度。工具条就排在这一带里，控件的中线和红绿灯对齐；0 = 没有标题栏（截图窗口）
    var band: CGFloat = 0
    /// 左端至少从这里开始（目录收起时给红绿灯让位，见 BrowserView.clearLights）
    var lead: CGFloat = 0
    /// 折叠主窗口左边的目录（⌃⌘S 同效）
    var collapseNav: () -> Void = {}
    @State private var address = ""

    /// 「收起目录」那颗钮在窗口里的位置（SwiftUI 的 global 坐标，左上角为原点）。只给 `--web-check` 用 ——
    /// SwiftUI 的辅助功能树要有辅助功能客户端连着才建，进程内问不到按钮在哪，只好让它自己报
    static var navFrame: CGRect = .zero

    private var currentURL: String { web.tabs.first { $0.id == web.currentId }?.url ?? "" }

    var body: some View {
        HStack(spacing: 2) {
            Button(action: collapseNav) { Image(systemName: "sidebar.left") }
                .keyboardShortcut("s", modifiers: [.command, .control]).help("显示或隐藏侧栏（⌃⌘S）")
                .background(GeometryReader { g in
                    Color.clear
                        .onAppear { Self.navFrame = g.frame(in: .global) }
                        .onChange(of: g.frame(in: .global)) { Self.navFrame = $0 }
                })
                .padding(.trailing, 6)
            Button { web.goBack() } label: { Image(systemName: "chevron.left") }
                .disabled(!web.canGoBack).help("后退")
            Button { web.goForward() } label: { Image(systemName: "chevron.right") }
                .disabled(!web.canGoForward).help("前进")
            Button { web.reload() } label: {
                Image(systemName: web.loading ? "xmark" : "arrow.clockwise")
            }
            .help("刷新")
            AddressField(text: $address) { web.userOpen(address) }
                .padding(.horizontal, 6)
            // 全览 / 1:1。写的是当前缩放：页面比视口窄时全览也是 100%，那就老实写 100%
            Button { web.fitToWidth.toggle() } label: {
                Text(web.fitToWidth ? "\(Int((web.zoom * 100).rounded()))%" : "1:1")
                    .font(D.verbatimSmall).monospacedDigit()
                    // 地址栏会把它挤成「10…」—— 百分比必须整个看得见
                    .fixedSize()
            }
            .help(web.fitToWidth ? "已缩放以适合宽度，点按恢复原始大小" : "原始大小，点按缩放以适合宽度")
            Button { sidebarShown.toggle() } label: { Image(systemName: "sidebar.right") }
                .disabled(!sidebarFits)
                .help(!sidebarFits ? "窗口太窄，隐藏左侧目录（⌃⌘S）或加宽窗口后可显示"
                      : sidebarShown ? "隐藏右侧栏" : "显示右侧栏")
        }
        .buttonStyle(.icon)
        .padding(.leading, max(D.inline, lead)).padding(.trailing, D.inline)
        .padding(.vertical, band > 0 ? 0 : 6)
        .frame(height: band > 0 ? band : nil)
        .onAppear { address = currentURL }
        .onChange(of: currentURL) { address = $0 }
    }
}

/// 地址栏。网址是「出处」，所以用等宽、放在一块沉底里，和失败页上那块原地址是同一个样子。
/// 不用 `.roundedBorder`：那是系统的白底蓝焦点环，放在纸上像贴了一张别的应用的截图
private struct AddressField: View {
    @Binding var text: String
    let submit: () -> Void
    @FocusState private var focused: Bool

    var body: some View {
        TextField("输入网址", text: $text)
            .textFieldStyle(.plain)
            .font(D.verbatim)
            .focused($focused)
            .onSubmit(submit)
            .padding(.horizontal, 10)
            // 22 而不是更高：工具条排在 28 点的标题栏那一带里，上下各留三点
            .frame(height: 22)
            .background(RoundedRectangle(cornerRadius: 6, style: .continuous).fill(D.sunken))
            // 焦点不用系统的蓝环，描一道深一点的墨线就够看出「现在在这里打字」
            .overlay(RoundedRectangle(cornerRadius: 6, style: .continuous)
                .stroke(focused ? D.ink.opacity(0.35) : D.rule, lineWidth: 1))
    }
}

/// 把当前标签页的 WKWebView 摆进来。换标签页只是换子视图 —— 网页本身不重建，登录态和滚动位置都在
struct WebContainer: NSViewRepresentable {
    @ObservedObject var web: WebHost

    /// 全览时网页视图比框大（见 WebHost.refit），超出的部分要裁掉 —— 不裁会盖到侧栏上
    final class Box: NSView {}

    final class Coordinator {
        var token: NSObjectProtocol?
        let box = Box()
    }
    func makeCoordinator() -> Coordinator { Coordinator() }

    /// 这一层（box）就是全览缩放的那个「框」：它的 bounds 被缩放，网页铺满它的 bounds（见 WebHost.refit）。
    /// 框一变大小（拖窗口、拖侧栏、折目录）就重算一次缩放
    func makeNSView(context: Context) -> NSView {
        let v = NSView()
        v.wantsLayer = true
        let box = context.coordinator.box
        box.wantsLayer = true
        box.layer?.masksToBounds = true
        if #available(macOS 14, *) { box.clipsToBounds = true }
        box.frame = v.bounds
        box.autoresizingMask = [.width, .height]
        box.postsFrameChangedNotifications = true
        v.addSubview(box)
        context.coordinator.token = NotificationCenter.default.addObserver(
            forName: NSView.frameDidChangeNotification, object: box, queue: .main) { [weak box, weak web] _ in
            Task { @MainActor in
                if let web, let w = web.current, w.superview === box { web.refit(w) }
            }
        }
        return v
    }

    static func dismantleNSView(_ v: NSView, coordinator: Coordinator) {
        if let t = coordinator.token { NotificationCenter.default.removeObserver(t) }
    }

    func updateNSView(_ v: NSView, context: Context) {
        let box = context.coordinator.box
        guard let w = web.current else {
            box.subviews.forEach { $0.removeFromSuperview() }
            return
        }
        if box.subviews.first !== w {
            box.subviews.forEach { $0.removeFromSuperview() }
            w.frame = box.bounds
            // 尺寸由 WebHost.refit 定（全览时比框大），不让 AppKit 按比例自动拉
            w.autoresizingMask = []
            box.addSubview(w)
            // 换了一页摆进来：按它那个站的宽度重定框的缩放
            web.refit(w)
        }
    }
}

// MARK: - 侧栏

/// 右边那一栏：这一页是什么、池里有没有、投过没有、该不该投 —— 以及「收进岗位池」。
///
/// 这一层只管读和写（`web:context` / `web:ingest-current`），怎么画在 `PageVerdict`
struct BrowserSidebar: View {
    /// 300 放得下一条账本行（标签 + 一句十几个字的结论）不折两次；再宽就是在和网页抢地方
    static let width: CGFloat = 300
    /// 网页那一栏至少留这么宽。再窄 BOSS 的卡片会挤成一列字，全览也救不回来
    static let webMinWidth: CGFloat = 480

    /// 侧栏能拖到多宽：至少 240（账本行的标签和值并排放得下），至多 560，且不挤占网页的最小宽度
    static func widthRange(total: CGFloat) -> ClosedRange<CGFloat> {
        let lower: CGFloat = 240
        return lower...max(lower, min(560, total - webMinWidth - 1))
    }

    @ObservedObject var model: AppModel
    @ObservedObject var web: WebHost
    /// 见 PageVerdict.band
    var band: CGFloat = 0
    @State private var ctx: WebPageContext?
    @State private var result: WebIngestResult?
    @State private var outline: WebOutlineResult?
    @State private var problem: String?
    @State private var working = false
    /// 这一页对应的池里那个岗位的详情。只在认出来的时候有 —— 认不出就不拿左边选中的那个凑，
    /// 不然网页上是一个岗位、旁边写的是另一个
    @State private var detail: JobDetail?
    /// 读出来的网申表。有值就弹出填表那张 sheet
    @State private var form: FormReview?

    private var tab: WebHost.Tab? { web.tabs.first { $0.id == web.currentId } }
    private var url: String { tab?.url ?? "" }
    /// 网申助手的那一轮只挂在它填的那一页上：切到别的标签页不显示
    private var agentHere: FormAgentView? {
        guard let a = model.formAgent else { return nil }
        return a.url.components(separatedBy: "#").first == url.components(separatedBy: "#").first ? a : nil
    }

    var body: some View {
        PageVerdict(
            title: tab?.title, url: url, ctx: ctx, result: result, outline: outline, problem: problem, working: working,
            detail: detail, band: band,
            onIngest: { Task { await ingest() } },
            onOutline: { Task { await saveOutline() } },
            onRecord: { jobId in
                Task {
                    await model.startRecord(jobId)
                    await load()
                }
            },
            onForm: { Task { await readForm() } },
            formAgent: agentHere,
            onFormAgent: {
                guard let id = web.currentId else { return }
                Task { await model.startFormAgent(tabId: id, jobHint: model.detail?.jobId) }
            },
            onFormAgentStop: { Task { await model.stopFormAgent() } },
            onFormAgentClose: {
                model.formAgent = nil
                Task { await load() }
            },
            autoApply: model.autoApply.map { AnyView(AutoApplyPane(model: model, run: $0, compact: true)) })
        .background(D.paper)
        .paperSheet(item: $form) { r in
            FormFillSheet(model: model, tabId: web.currentId ?? "", jobHint: model.detail?.jobId,
                          open: Binding(get: { form != nil }, set: { if !$0 { form = nil } }), review: r)
        }
        .onChange(of: form == nil) { closed in
            // 填过的表要在「记录投递」旁边数得出来
            if closed { Task { await load() } }
        }
        // 助手这一轮还在（跑着或刚停）：右上角留一个回到进度的口子，和进度那边的「这一页」对称
        .overlay(alignment: .topTrailing) {
            if model.agent != nil {
                Button("助手") { model.agentPane = true }
                    .buttonStyle(.note)
                    .frame(height: band > 0 ? band : nil)
                    .padding(.top, band > 0 ? 0 : D.group)
                    .padding(.trailing, D.group + 8)
            }
        }
        .task(id: ctx?.job?.jobId) {
            guard let id = ctx?.job?.jobId else { detail = nil; return }
            if model.detail?.jobId == id { detail = model.detail }
            else { detail = try? await model.client.jobsDetail(id) }
        }
        .task(id: url) {
            result = nil
            outline = nil
            problem = nil
            await load()
            // 每两秒再问一次，两种情况要它：
            // - BOSS 的新版列表页上点另一张卡片：地址不变，右边嵌着的详情换了
            // - 地址一变侧栏就问，那时新页面往往还没提交，页面里的 location 还是 about:blank ——
            //   问回来是「不认得的站」，而之后地址栏不再变，不重问就一直卡在这句上（踩过）
            // 只读地址和一条链接（core 的 currentJs），不碰正文。切走面板、换地址时这个 task 跟着取消
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 2_000_000_000)
                guard !Task.isCancelled, !working, url.hasPrefix("http"), let id = web.currentId,
                      let fresh = try? await model.client.webContextTab(id) else { continue }
                // 岗位池里这一条有没有也算：页面开着的时候，自动采集或别处把它收进来了，侧栏要跟上
                if fresh.platformJobId != ctx?.platformJobId || fresh.site != ctx?.site
                    || fresh.job?.postingId != ctx?.job?.postingId {
                    ctx = fresh
                    result = nil
                    problem = nil
                    web.uploadDefault = fresh.resume.map { URL(fileURLWithPath: $0.path) }
                }
            }
        }
    }

    private func load() async {
        guard url.hasPrefix("http") else {
            ctx = nil
            return
        }
        do {
            // 按标签页问，不按地址问：列表页右边嵌着详情时，岗位 id 不在地址里
            let c: WebPageContext
            if let id = web.currentId { c = try await model.client.webContextTab(id) }
            else { c = try await model.client.webContext(url) }
            ctx = c
            // 网站弹文件框时默认停在这一版简历上
            web.uploadDefault = c.resume.map { URL(fileURLWithPath: $0.path) }
        } catch {
            problem = Self.say(error)
        }
    }

    /// 把眼前这一页的结构存成文本。网站改版、侧栏认不出页面时，这就是「去看一眼」的那一眼
    private func saveOutline() async {
        guard let id = web.currentId else { return }
        problem = nil
        do { outline = try await model.client.webOutline(id) } catch { problem = Self.say(error) }
    }

    /// 读当前页上的表单。左边选中的岗位一起交过去：申请表那一页常认不出是哪个岗位
    private func readForm() async {
        guard let id = web.currentId else { return }
        working = true
        defer { working = false }
        problem = nil
        do {
            form = try await model.client.formPlan(id, model.detail?.jobId)
        } catch {
            problem = Self.say(error)
        }
    }

    private func ingest() async {
        guard let id = web.currentId else { return }
        working = true
        defer { working = false }
        problem = nil
        do {
            result = try await model.client.webIngestCurrent(id)
            try? await model.reload()
            await load()
        } catch {
            problem = Self.say(error)
        }
    }

    /// core 的错误第一行是给人看的结论，后面几行是给命令行用户的下一步（里面有命令）。
    /// 界面上只留第一行；风控锁上了就指到界面里解锁的那个地方
    static func say(_ e: Error) -> String {
        let first = e.localizedDescription.split(separator: "\n").first.map(String.init) ?? e.localizedDescription
        return first.contains("命中风控")
            ? first + "。采集已暂停，可在「今日」中恢复。"
            : first
    }
}

/// 侧栏的内容，只看数据不取数据。
///
/// 朱只用在「你还欠一个判断」上：90 天内投过同类岗（要不要再投，是你的决定）、
/// 风控锁上了或者页面认不出（要你来看一眼）。已投过、分数这些是事实，不上色。
/// **这里没有任何替你点页面的按钮**：收录读页面，「记录这次投递」是你在页面里投完之后的那一笔。
///
/// 上面滚动的是「这一页怎么样」，底下钉住的是「这一栏是什么」—— 后者不随页面变，
/// 所以不该跟着正文一起被滚走，也不该和结论挤在一处抢眼
struct PageVerdict: View {
    let title: String?
    let url: String
    let ctx: WebPageContext?
    let result: WebIngestResult?
    let outline: WebOutlineResult?
    let problem: String?
    let working: Bool
    /// 这一页对应的岗位详情（逐项证据、JD）。用户要「中间网页、右边详细的岗位信息」
    var detail: JobDetail? = nil
    /// 标题栏那一带的高度。侧栏也从窗口上沿开始排，第一个小节标题就坐在这一带里、和工具条同一行 ——
    /// 不然侧栏顶上是一条什么都没有的空白，正好和左边那条刚挪走的一样
    var band: CGFloat = 0
    let onIngest: () -> Void
    let onOutline: () -> Void
    let onRecord: (String) -> Void
    var onForm: () -> Void = {}
    var formAgent: FormAgentView? = nil
    var onFormAgent: () -> Void = {}
    var onFormAgentStop: () -> Void = {}
    var onFormAgentClose: () -> Void = {}
    /// 自动投递这一轮的进度（跑着、或者还有待你审核的）
    var autoApply: AnyView? = nil

    /// 侧栏的左右边距。比面板页边（32）收一档 —— 300 宽里留 64 的边，正文只剩一半
    private let inset: CGFloat = D.group + 8

    var body: some View {
        VStack(spacing: 0) {
            ScrollView {
                VStack(alignment: .leading, spacing: D.between - D.inline) {
                    page
                    if let a = autoApply {
                        VStack(alignment: .leading, spacing: D.inline) {
                            SectionHead(text: "自动投递")
                            a
                        }
                    }
                    if title != nil { job }
                    if url.hasPrefix("http") { formSection }
                    if let r = result { receipt(r) }
                    if let p = problem {
                        Prose(text: p, font: D.small).foregroundStyle(D.vermilion)
                    }
                    if let d = detail, d.jobId == ctx?.job?.jobId {
                        JobDetailSections(detail: d, compact: true)
                    }
                }
                .padding(.horizontal, inset).padding(.top, band > 0 ? 0 : D.group).padding(.bottom, D.between)
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            Divider().overlay(D.rule)
            footer
                .padding(.horizontal, inset).padding(.vertical, D.group)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    // MARK: 这一页

    private var page: some View {
        VStack(alignment: .leading, spacing: 6) {
            SectionHead(text: "当前页面")
                .frame(height: band > 0 ? band : nil)
            if let title {
                Text(title).font(D.bodyEmph).lineLimit(3)
                    .fixedSize(horizontal: false, vertical: true)
                Text(url).font(D.verbatimSmall).foregroundStyle(D.faint)
                    .lineLimit(2).truncationMode(.middle)
                    .textSelection(.enabled)
            } else {
                Text("没有打开的页面").font(D.small).foregroundStyle(D.quiet)
            }
        }
    }

    // MARK: 岗位

    private var job: some View {
        VStack(alignment: .leading, spacing: D.inline) {
            SectionHead(text: "岗位")
            verdict
        }
    }

    @ViewBuilder private var verdict: some View {
        if let c = ctx {
            if c.site == nil {
                state("无法识别岗位", note: "支持 BOSS 直聘、字节跳动、腾讯、美团、快手、B 站和飞书招聘的岗位详情页。其他官网可在「找岗位」中订阅。")
            } else if c.platformJobId == nil {
                state("\(c.siteLabel ?? "") · 非岗位详情页", note: "打开岗位详情页后即可加入岗位池。")
            } else if let j = c.job {
                inPool(c, j)
            } else {
                VStack(alignment: .leading, spacing: D.group) {
                    StateWord(text: "未加入岗位池")
                    Button(working ? "正在读取…" : "加入岗位池", action: onIngest)
                        .buttonStyle(.ink).disabled(working)
                    note("读取当前页面的职位描述。")
                }
            }
        } else if url.hasPrefix("http") {
            Text("正在读取…").font(D.small).foregroundStyle(D.faint)
        } else if !url.isEmpty {
            state("本地页面", note: nil)
        }
    }

    /// 池里已有这一条：先说是哪家哪个岗，再一行一件事地列账。
    /// 账本行的左栏是「问的是什么」，右栏是答案 —— 四行对齐，扫一眼左栏就知道问全了没有
    @ViewBuilder private func inPool(_ c: WebPageContext, _ j: WebPageContext_job) -> some View {
        VStack(alignment: .leading, spacing: D.group) {
            VStack(alignment: .leading, spacing: 2) {
                Text(j.company).font(D.bodyEmph).lineLimit(1)
                Text(j.title).font(D.small).foregroundStyle(D.quiet).lineLimit(2)
            }
            VStack(alignment: .leading, spacing: 0) {
                Divider().overlay(D.rule)
                ledger("岗位池") {
                    VStack(alignment: .leading, spacing: 6) {
                        Text(j.hasFullJd ? "已加入 · 完整描述" : "已加入 · 仅摘要").font(D.small)
                        if !j.hasFullJd {
                            Button(working ? "正在读取…" : "补全职位描述", action: onIngest)
                                .controlSize(.small).disabled(working)
                        }
                    }
                }
                ledger("投递") {
                    if let a = c.applied {
                        Text("已投递 · \(String(a.sentAt.prefix(10)))").font(D.small)
                    } else {
                        Text("未投递").font(D.small).foregroundStyle(D.quiet)
                    }
                }
                // 这一条已经投了，冷却说的就是它自己 —— 再上一行朱是把同一个事实念两遍
                if c.applied == nil {
                    ledger("投递间隔") { cooldown(c.cooldown) }
                }
                ledger("评分") {
                    VStack(alignment: .leading, spacing: 2) {
                        if let s = j.finalScore {
                            HStack(alignment: .firstTextBaseline, spacing: 3) {
                                Text(String(Int(s))).font(D.figureSmall)
                                Text("分").font(D.tiny).foregroundStyle(D.quiet)
                            }
                        } else {
                            // 没分就说没分，不放一个「—」占着数字的位置再念一遍
                            Text("未评分").font(D.small).foregroundStyle(D.quiet)
                        }
                        // 没披露的维度不计分母，分数因此可能被封顶 —— 写出来，别让一个分数假装是全貌
                        if !j.unknownDims.isEmpty {
                            Text("未注明：" + j.unknownDims.map(Words.dim).joined(separator: "、"))
                                .font(D.tiny).foregroundStyle(D.faint)
                        }
                    }
                }
            }
            if c.applied == nil {
                VStack(alignment: .leading, spacing: D.inline) {
                    Button("记录投递…") { onRecord(j.jobId) }
                        .buttonStyle(.ink)
                    note("在页面中完成投递后再记录，并选择实际发送的简历。")
                }
                .padding(.top, 4)
            }
        }
    }

    // MARK: 网申表

    private var formSection: some View {
        VStack(alignment: .leading, spacing: D.inline) {
            SectionHead(text: "网申表")
            if let n = ctx?.forms, n > 0 {
                Text("已填写 \(Int(n)) 张，记录投递时一并存档").font(D.small)
            }
            if let run = formAgent {
                FormAgentPane(run: run, onStop: onFormAgentStop, onClose: onFormAgentClose)
            }
            if formAgent?.done != false {
                HStack(spacing: D.inline) {
                    Button("助手填写", action: onFormAgent).buttonStyle(.ink).disabled(working)
                    Button(working ? "正在读取…" : "逐项填写…", action: onForm).disabled(working)
                }
                note("助手按个人资料和网申常答填写。不会提交。")
            }
        }
    }

    @ViewBuilder private func cooldown(_ cd: WebPageContext_cooldown?) -> some View {
        if let cd, cd.blocked {
            // 全栏唯一可能出现的朱：要不要再投一次同类岗，是你的决定
            StateWord(text: cd.reason, owed: true).fixedSize(horizontal: false, vertical: true)
        } else if let n = cd?.daysAgo {
            Text("\(Int(n)) 天前投过同类岗位，已超过建议间隔").font(D.small).foregroundStyle(D.quiet)
        } else {
            Text("未投过该公司同类岗位").font(D.small).foregroundStyle(D.quiet)
        }
    }

    private func ledger<C: View>(_ label: String, @ViewBuilder _ content: () -> C) -> some View {
        VStack(spacing: 0) {
            LedgerRow(dense: true, leadWidth: 32) {
                Text(label).font(D.tiny).foregroundStyle(D.faint).padding(.top, 1)
            } content: {
                content()
            }
            .padding(.vertical, 2)
            Divider().overlay(D.rule)
        }
    }

    // MARK: 回执与底栏

    private func receipt(_ r: WebIngestResult) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 5) {
                Image(systemName: "checkmark").font(.system(size: 10, weight: .semibold))
                Text("已加入岗位池").font(.system(size: 12, weight: .medium))
            }
            Text("\(Words.ingest(r.outcome)) · 职位描述 \(Int(r.jdChars)) 字"
                 + (r.finalScore.map { " · \(Int($0)) 分" } ?? ""))
                .font(D.tiny).foregroundStyle(D.quiet)
            ForEach(r.notes, id: \.self) { n in note(n) }
        }
    }

    private var footer: some View {
        VStack(alignment: .leading, spacing: D.group) {
            if url.hasPrefix("http") {
                // 采集器跟着网站改版的正道：拿一份真实结构来改，不猜、也不拿你的账号跑脚本。
                // 只记标签和样式名，正文不带；文件落在数据目录的 out 下
                VStack(alignment: .leading, spacing: 3) {
                    if let o = outline {
                        HStack(spacing: D.inline) {
                            Text("已导出页面结构 · \(Int(o.lines)) 行").font(D.tiny).foregroundStyle(D.quiet)
                            Button("在访达中显示") {
                                NSWorkspace.shared.activateFileViewerSelecting([URL(fileURLWithPath: o.path)])
                            }
                            .buttonStyle(.note)
                        }
                    } else {
                        Button("导出页面结构", action: onOutline).buttonStyle(.note)
                        note("用于反馈无法识别的页面，仅包含页面结构，不含文字内容。")
                    }
                }
            }
            note("助手只点击岗位卡片、翻页和筛选，不点击沟通、投递等按钮。沟通和投递请在页面中自行完成，然后回到这里记录。")
        }
    }

    private func state(_ word: String, note text: String?) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            StateWord(text: word)
            if let text { note(text) }
        }
    }

    private func note(_ text: String) -> some View {
        Prose(text: text, font: D.tiny).foregroundStyle(D.faint)
    }
}

// MARK: - `--web-check`

/// 自检用的合成表单页。**不访问任何招聘网站。**
///
/// 页面自己的脚本（页面世界）把收到的 input / change 记在正文里 ——
/// 于是「事件从隔离世界派出去，页面自己的监听器收到了」「文件交进去，页面读得到」
/// 都是读得回来的事实，而不是「调用没抛」
let webCheckHTML = """
<!doctype html><html><head><meta charset="utf-8"><title>内置浏览器自检 · 合成表单</title>
<style>
  body { font: 14px -apple-system, "PingFang SC", sans-serif; margin: 32px; color: #232120; background: #fbfaf6; }
  h1 { font: 600 20px "Songti SC", serif; } label, .row, p { display: block; margin: 12px 0 4px; }
  input, select, textarea { font: inherit; margin-left: 8px; } pre { background: #f2f0eb; padding: 8px; min-height: 3em; }
</style></head><body>
<h1>合成网申表（自检用，不联网）</h1>
<form onsubmit="return false">
  <label for="name">姓名</label><input id="name" name="name" required>
  <label>手机号码 <input name="phone" type="tel" placeholder="请输入手机号"></label>
  <div class="row"><span>邮箱</span><input name="email" aria-label="电子邮箱"></div>
  <label for="degree">学历</label>
  <select id="degree" name="degree"><option value="">请选择</option><option value="bk">本科</option><option value="ss">硕士</option></select>
  <p>自我评价</p><textarea name="intro" placeholder="不超过 500 字"></textarea>
  <div class="row"><span>简历附件</span><input type="file" name="resume" accept=".pdf"></div>
  <button>提交申请</button>
</form>
\(webCheckCardHTML)
<p>页面自己收到的事件：</p><pre id="log"></pre>
\(webCheckCardScript)
<script>
  const log = document.getElementById('log');
  document.addEventListener('submit', () => { log.textContent += 'submit\\n'; }, true);
  for (const t of ['input', 'change']) {
    document.addEventListener(t, (e) => {
      const el = e.target;
      const f = el.type === 'file' && el.files && el.files[0] ? ' file:' + el.files[0].name : '';
      log.textContent += t + ':' + el.name + f + '\\n';
    }, true);
  }
</script>
</body></html>
"""

/// 点击自检的靶子：一张合成岗位卡片（挂点击事件、没有链接，照腾讯的卡片做）和一颗不该点的「立即沟通」
private let webCheckCardHTML = """
<div id="card" style="cursor:pointer;margin:16px 0;padding:14px;width:320px;border:1px solid #c9c4b8">合成岗位卡片 · 后端开发实习生 · 杭州</div>
<button type="button" id="chat">立即沟通</button>
"""

/// 页面世界自己的监听器：记下点击是不是 isTrusted、落点在不在卡片里，再试着开一个新标签页 ——
/// 浏览器只让真的用户点击开新窗口，脚本派出来的点击开不出来
private let webCheckCardScript = """
<script>
  (() => {
    const out = (t) => { const l = document.getElementById('log'); if (l) l.textContent += t + '\\n'; else document.title += ' ' + t; };
    document.getElementById('card').addEventListener('click', (e) => {
      const r = e.currentTarget.getBoundingClientRect();
      const inside = e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
      out('click:card ' + (e.isTrusted ? 'trusted' : 'synthetic') + ' ' + (inside ? 'inside' : 'outside'));
      out('popup:' + (window.open('about:blank', '_blank') ? 'opened' : 'blocked'));
    });
    document.getElementById('chat').addEventListener('click', () => out('click:chat'));
  })();
</script>
"""

/// 一份最小的合法 PDF。只拿来交给文件框，内容无所谓
private let webCheckPDF = Data("""
%PDF-1.4
1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj
2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj
3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj
trailer<</Root 1 0 R>>
%%EOF

""".utf8)

/// `--web-check`：开内置浏览器装一张合成表单页，经 sidecar 走 HostBrowserBridge 把桥的每一项都走一遍。
///
/// 和 `--ui-check` 一样，「没有报错」不等于「做成了」：每一项都看读回值。
/// 路径是 外壳 → sidecar（`web:check`）→ `host:web-*` 反向调用 → 外壳的 WebHost → 页面，
/// 这一圈走通了，sidecar 开页采集用的就是同一条路
@MainActor
func runWebCheck() async -> Int32 {
    let model = AppModel()
    await model.boot()
    if let f = model.failure, !model.needsSetup {
        print("WEB-CHECK FAIL 启动就失败了：\(f)")
        return 1
    }
    let win = BrowserPanel.show(model)
    let tab = await WebHost.shared.openHTML(webCheckHTML)
    let pdf = FileManager.default.temporaryDirectory
        .appendingPathComponent("cv-web-check-\(UUID().uuidString.prefix(8)).pdf")
    try? webCheckPDF.write(to: pdf)
    defer { try? FileManager.default.removeItem(at: pdf) }

    var out: [String] = []
    var ok = true
    func check(_ label: String, _ pass: Bool, _ detail: String) {
        out.append("  \(label)  \(pass ? "✓" : "✗")  \(detail)")
        if !pass { ok = false }
    }

    // CV_WEB_PROBE：0 不探；给一个 http(s) 网址就探它（打包后想证明「这台机器开得了 BOSS」就靠这个）；别的都探 example.com
    let probeEnv = ProcessInfo.processInfo.environment["CV_WEB_PROBE"]
    let probe: String? = probeEnv == "0" ? nil : (probeEnv?.hasPrefix("http") == true ? probeEnv : "https://example.com")
    do {
        let r = try await model.client.webCheck(tab, WebCheckArg1(file: pdf.path, probeUrl: probe))
        let caps = r.capabilities
        check("能力", caps.channels.count == 7 && !caps.netListen,
              "\(caps.channels.count) 项 · 旁听 \(caps.netListen ? "能" : "否") · \(caps.engine)")
        check("snapshot", r.elements.count == 6, "\(r.elements.count) 个控件")
        let labels = r.elements.compactMap(\.label)
        check("label 三种取法", ["姓名", "手机号码", "电子邮箱", "学历"].allSatisfy(labels.contains),
              labels.joined(separator: "、"))
        check("旁边的字", r.elements.contains { $0.name == "intro" && $0.nearby == "自我评价" }, "自我评价")
        for f in r.filled {
            check("写入读回", f.ok, "\(f.label)：写「\(f.wrote)」读回「\(f.readBack ?? "")」" + (f.error.map { "（\($0)）" } ?? ""))
        }
        check("下拉选中", r.selected?.ok == true, "写「\(r.selected?.wrote ?? "")」读回「\(r.selected?.readBack ?? "")」")
        let up = r.uploaded
        check("文件读回", up?.ok == true && up?.name == pdf.lastPathComponent && Int(up?.size ?? -1) == webCheckPDF.count,
              "\(up?.name ?? up?.error ?? "没有文件框") · \(Int(up?.size ?? 0)) 字节（交过去 \(webCheckPDF.count)）")
        // 页面世界自己的监听器收到了：受控组件认的就是这些事件
        let seen = ["input:name", "change:degree", "file:\(pdf.lastPathComponent)"]
        check("页面收到事件", seen.allSatisfy(r.pageText.contains),
              seen.filter(r.pageText.contains).joined(separator: "、"))
        if let p = r.probe {
            let expectTitle = probe == "https://example.com" ? p.title == "Example Domain" : true
            check("https 加载", p.error == nil && expectTitle && p.chars > 0,
                  p.error ?? "\(p.title) · 正文 \(Int(p.chars)) 字")
        }
    } catch {
        check("经 sidecar 走桥", false, error.localizedDescription)
    }

    // 点击：列出来的、藏起来的、点下去页面看到的。页面世界的记录是唯一可信的回执 ——
    // 「调用没抛」可能是事件根本没送进网页视图
    func clickCheck(_ label: String, _ tab: String, readTitle: Bool) async {
        do {
            let c = try await model.client.webClickCheck(tab, nil)
            let seen = readTitle ? (WebHost.shared.tabs.first { $0.id == tab }?.title ?? "") : c.pageText
            check("\(label)列出", c.listed.contains { $0.contains("合成岗位卡片") } && !c.listed.contains { $0.contains("沟通") || $0.contains("提交") },
                  "交出 \(c.listed.count) 个 · 藏起 \(c.hidden.joined(separator: "、"))")
            check("\(label)真的点击", seen.contains("click:card trusted inside"),
                  c.errors.first ?? (seen.contains("click:card") ? (seen.components(separatedBy: "\n").first { $0.contains("click:card") } ?? seen) : "页面没收到点击"))
            check("\(label)开新标签页", seen.contains("popup:opened") && c.opened >= 1, "页面\(seen.contains("popup:opened") ? "开出了" : "没开出")新标签页 · 多出 \(Int(c.opened)) 个")
            check("\(label)沟通按钮不点", c.vetoed != nil && !seen.contains("click:chat"), c.vetoed ?? "没被拦下")
        } catch {
            check("\(label)点击", false, error.localizedDescription)
        }
    }
    await clickCheck("", tab, readTitle: false)

    // 页面结构大纲真的落了盘：这条路是采集器跟着网站改版的正道，坏了就只能回去猜页面结构
    do {
        let o = try await model.client.webOutline(tab)
        let text = (try? String(contentsOfFile: o.path, encoding: .utf8)) ?? ""
        check("结构大纲", o.lines > 10 && text.contains("input#name") && !text.contains("cv-check-1"),
              "\(Int(o.lines)) 行 · 有控件标签、没有填进去的值")
    } catch {
        check("结构大纲", false, error.localizedDescription)
    }

    // 网申：读表 → 只填照个人资料的那几格。读表会记「个人资料缺哪项」、填完会存快照，都是写 ——
    // 只对指过去的数据目录（一份副本）跑。另开一张干净的合成表单：上面那张已经被 web:check 填过了
    if ProcessInfo.processInfo.environment["ASSIT_DATA_DIR"] != nil {
        // 网申只认 http(s) 页面：给合成表单一个保留域名下的地址（.invalid 永远解析不到，不会联网）
        let ftab = await WebHost.shared.openHTML(webCheckHTML, baseURL: URL(string: "https://form-check.invalid/apply"))
        try? await Task.sleep(nanoseconds: 600_000_000)
        do {
            let r = try await model.client.formPlan(ftab, nil)
            let copy = r.fields.filter { $0.kind == .copy && $0.checked }
            let intro = r.fields.first { $0.label == "自我评价" }
            check("网申读表", intro?.kind == .write && intro?.checked == false && !r.fields.contains { $0.label.contains("提交") },
                  r.fields.map { "\($0.label)·\($0.kind.rawValue)\($0.checked ? "✓" : "")" }.joined(separator: " "))
            let o = try await model.client.formFill(FormFillArg0(planId: r.planId, checked: copy.map(\.ref), texts: [:]))
            var log = ""
            if case .string(let t)? = try? await WebHost.shared.eval(ftab, "document.getElementById('log').textContent") { log = t }
            let inputs = log.components(separatedBy: "\n").filter { $0.hasPrefix("input:") }.count
            check("网申填写", o.filled.count == copy.count && inputs >= copy.count && !o.submitted && !log.contains("submit"),
                  "勾了 \(copy.count) 项 · 填进 \(o.filled.count) 项 · 页面收到 input \(inputs) 次 · \(log.contains("submit") ? "表单被提交了" : "没有提交")"
                  + (o.failed.isEmpty ? "" : " · 未能填写 " + o.failed.map(\.label).joined(separator: "、")))
        } catch {
            let msg = error.localizedDescription
            if msg.contains("无法读取个人资料") { out.append("  网申  –  个人资料未通过校验，没法验") }
            else { check("网申", false, msg) }
        }
        WebHost.shared.close(ftab)
    } else {
        out.append("  网申  –  跳过（会写数据目录，指 ASSIT_DATA_DIR 到一份副本再跑）")
    }

    // 全览：比视口宽的页要缩到刚好放下，而且**排版视口要跟着变宽** —— 只是画小（magnification）
    // 的话 100vw 的顶栏只铺到一部分宽，那正是要防的样子。页宽取当前视口的 1.6 倍现算 ——
    // 写死一个数的话，窗口一窄就撞上「不缩到一半以下」的下限，测的成了下限而不是适配。本地页，不联网
    let vw0 = WebHost.shared.visibleWidth > 0 ? WebHost.shared.visibleWidth : 900
    let pw = Double(max(1000, Int(vw0 * 1.6)))
    let wide = await WebHost.shared.openHTML(
        "<!doctype html><html><head><title>宽页</title></head><body style='margin:0;min-width:\(Int(pw))px'><div style='height:1600px'></div>"
        + webCheckCardHTML + "<div style='height:1200px'></div>" + webCheckCardScript + "</body></html>")
    try? await Task.sleep(nanoseconds: 2_600_000_000)
    let vw = WebHost.shared.visibleWidth
    let z = WebHost.shared.zoom
    var layout = 0.0
    if case .number(let n)? = try? await WebHost.shared.eval(wide, "document.documentElement.clientWidth") { layout = n }
    // 页面自己的缩放必须还是 1：改它（pageZoom）会让 BOSS 搜索框里的 SVG 图标胀成一个大放大镜
    let pageZoom = WebHost.shared.current?.pageZoom ?? 0
    check("全览缩放", WebHost.shared.fitToWidth && z < 1 && abs(z - vw / pw) < 0.03 && layout >= pw - 10 && pageZoom == 1,
          "视口 \(Int(vw)) · 页宽 \(Int(pw)) · 缩到 \(Int((z * 100).rounded()))% · 排版视口 \(Int(layout)) · 页面缩放 \(pageZoom)")
    // 缩着、还得先滚下去才看得见的卡片：坐标要按缩放和滚动换算，点歪了页面会记 outside 或者根本没收到
    await clickCheck("缩放并滚动后", wide, readTitle: true)
    // 长页面滚得到底（2026-10-05）：全览时页面以为的视口比露出来的那一块高，最底下那一截滚不出来 ——
    // 网申表的提交钮就在那一截里。滚到底之后，页尾离视口顶的距离不能超过露出来的高度
    let boxH = WebHost.shared.current?.superview?.bounds.height ?? 0
    var tail = -1.0
    if case .number(let n)? = try? await WebHost.shared.eval(wide, "(() => { window.scrollTo(0, 1e9); return document.documentElement.scrollHeight - window.scrollY; })()") { tail = n }
    check("长页面滚得到底", tail > 0 && z > 0 && tail <= boxH / z + 2,
          "页尾离视口顶 \(Int(tail)) · 露出来 \(Int(z > 0 ? boxH / z : 0))（CSS 像素）")
    WebHost.shared.close(wide)

    // 反过来：有一整屏高吸顶栏的页面（BOSS 列表页右边的详情就是这样）照旧让 100vh 铺满框，底下不空一截
    let sticky = await WebHost.shared.openHTML(
        "<!doctype html><html><head><title>吸顶页</title></head><body style='margin:0;min-width:\(Int(pw))px'>"
        + "<div id='side' style='position:sticky;top:0;height:100vh;background:#ece8df'>吸顶栏</div><div style='height:3200px'></div></body></html>")
    try? await Task.sleep(nanoseconds: 2_600_000_000)
    // 实际缩放 = 网页视图宽 ÷ 页面自己看到的视口宽（和点击的换算同一个口径）。工具条上的百分比只跟着当前页更新、
    // magnification 有时报 1.0（docs/notes/browser.md 里记过），都不可信
    var vvw = 0.0
    if case .number(let n)? = try? await WebHost.shared.eval(sticky, "window.visualViewport ? visualViewport.width : innerWidth") { vvw = n }
    let z2 = vvw > 0 ? Double(WebHost.shared.current?.frame.width ?? 0) / vvw : 0
    var sideH = 0.0
    if case .number(let n)? = try? await WebHost.shared.eval(sticky, "document.getElementById('side').getBoundingClientRect().height") { sideH = n }
    let boxH2 = WebHost.shared.current?.superview?.bounds.height ?? 0
    check("一整屏吸顶栏铺满", boxH2 > 0 && abs(sideH * z2 - boxH2) <= max(4, boxH2 * 0.02),
          "吸顶栏画出来 \(Int(sideH * z2)) 点 · 框高 \(Int(boxH2)) 点 · 缩到 \(Int((z2 * 100).rounded()))%")
    WebHost.shared.close(sticky)

    // 页头挤坏了、页面却没溢出（2026-10-05 字节、携程）：右边绝对定位的一块压住了导航。全览要一档一档放宽排版视口，
    // 直到不压了为止。右边那块的宽度按当前视口现算：此刻压着最后一个栏目，再宽 100 来像素才放得下。
    // 地址挂在一个没有点的假站名下：按站记的宽度不和上面那几张本地页混，也不写进偏好
    let need = Double(vw0) + 100
    if let step = [1280.0, 1366, 1440, 1600].first(where: { $0 >= need }), step <= Double(vw0) * 2 {
        let blockW = Int(vw0) - 650
        let nav = (0..<6).map { "<a\($0 == 5 ? " id='last'" : "") style='display:inline-block;margin-right:60px;font:16px sans-serif'>栏目\($0 + 1)</a>" }.joined()
        let squeeze = await WebHost.shared.openHTML(
            "<!doctype html><html><head><title>挤页</title></head><body style='margin:0'>"
            + "<div style='position:relative;height:60px;white-space:nowrap'><div id='nav' style='position:absolute;left:200px;top:20px'>\(nav)</div>"
            + "<div id='right' style='position:absolute;right:0;top:10px;width:\(blockW)px;height:40px;background:#3b6ef5;color:#fff'>登录</div></div>"
            + "<div style='height:1200px'></div></body></html>", baseURL: URL(string: "https://squeeze-check/"))
        try? await Task.sleep(nanoseconds: 5_000_000_000)
        var r = [Double]()
        if case .array(let a)? = try? await WebHost.shared.eval(squeeze, "[document.documentElement.clientWidth, document.getElementById('last').getBoundingClientRect().right, document.getElementById('right').getBoundingClientRect().left]") {
            r = a.compactMap { if case .number(let n) = $0 { return n } else { return nil } }
        }
        check("页头挤坏了会放宽", r.count == 3 && r[0] > Double(vw0) + 2 && r[0] <= 1602 && r[1] <= r[2],
              r.count == 3 ? "视口 \(Int(vw0)) · 排版视口 \(Int(r[0])) · 导航到 \(Int(r[1])) · 右边那块从 \(Int(r[2])) 起" : "读不回来")
        WebHost.shared.close(squeeze)
    } else {
        out.append("  页头挤坏了会放宽  –  窗口太宽，压不出来，没法验")
    }

    // 真实页面上点一下（排查用）：CV_WEB_CLICK_URL 开那一页，CV_WEB_CLICK_TEXT 指定点哪个元素（字里包含它）。
    // 只点一下、只读回「开出了哪几页」，不登录、不填写。不设就不跑
    let env = ProcessInfo.processInfo.environment
    if let u = env["CV_WEB_CLICK_URL"], u.hasPrefix("http"), let t = env["CV_WEB_CLICK_TEXT"], !t.isEmpty {
        let real = WebHost.shared.userOpen(u, newTab: true)
        // 单页应用画得慢（腾讯校招在这里要十来秒）：等到要点的字出现在页面上，最多 25 秒
        let probe = "document.body ? document.body.innerText.indexOf(\(String(reflecting: t))) >= 0 : false"
        for _ in 0..<50 {
            try? await Task.sleep(nanoseconds: 500_000_000)
            if let real, case .bool(true)? = try? await WebHost.shared.eval(real, probe) { break }
        }
        try? await Task.sleep(nanoseconds: 1_000_000_000)
        if let real {
            do {
                let c = try await model.client.webClickCheck(real, t)
                out.append("  真实页面点击  \(c.clicked.map { "点了「\($0.prefix(40))」" } ?? "没点") · 开出 \(Int(c.opened)) 页 \(c.openedUrls.joined(separator: " ")) \(c.errors.joined(separator: "；"))")
                let now = WebHost.shared.tabs.first { $0.id == real }?.url ?? ""
                out.append("  点完原页地址  \(now)")
            } catch {
                out.append("  真实页面点击  ✗ \(error.localizedDescription)")
            }
            WebHost.shared.close(real)
        }
    }

    // 打不开的页面要说原因。靶子是本机的 1 号端口：WebKit 自己的端口黑名单当场拒绝，
    // 不走网络、不碰任何真实站点、和代理无关 —— 换台机器结果也一样
    let bad = WebHost.shared.userOpen("http://127.0.0.1:1/", newTab: true)
    var failure: WebHost.LoadError?
    for _ in 0..<40 where failure == nil {
        try? await Task.sleep(nanoseconds: 250_000_000)
        failure = bad.flatMap { WebHost.shared.errors[$0] }
    }
    let badTab = bad.flatMap { id in WebHost.shared.tabs.first { $0.id == id } }
    check("打不开会说原因",
          failure.map { !$0.what.isEmpty && $0.url.hasPrefix("http://127.0.0.1:1") } ?? false,
          failure.map { "\($0.what) · 标签「\(badTab?.title ?? "")」" } ?? "10 秒内没有报错")
    // 留着窗口给外面拍的时候，拍的就是这一页；平时关掉它，截图还是合成表单页
    if ProcessInfo.processInfo.environment["CV_WEB_HOLD"] == nil, let bad { WebHost.shared.close(bad) }

    // 工具条住在标题栏那一带。那一带默认归窗口管（拖窗口、双击缩放），点下去的事件要是被标题栏截走，
    // 工具条就是一排画得好好、按不动的按钮 —— 截图上一模一样。所以真点一下：往「收起目录」那颗钮上
    // 送一次按下 / 抬起，看目录真的收起了；收起之后它挪到窗口左缘，看它让开了红绿灯、还在那一带里，
    // 再点一次展开回来。往自己的窗口送事件 —— 不要辅助功能授权，也不动真实的鼠标
    let band = win.frame.height - win.contentLayoutRect.height
    let lights = win.standardWindowButton(.zoomButton).flatMap { b in b.superview.map { $0.convert(b.frame, to: nil) } } ?? .zero
    // global 是左上角为原点，窗口坐标是左下角为原点（内容铺满整扇窗，两者只差一次翻转）
    func navFrame() -> NSRect? {
        let g = BrowserToolbar.navFrame
        guard g.width > 0, let h = win.contentView?.bounds.height else { return nil }
        return NSRect(x: g.minX, y: h - g.maxY, width: g.width, height: g.height)
    }
    let inBand = { (r: NSRect) in r.midY > win.contentLayoutRect.maxY && r.maxY <= win.frame.height + 1 }
    // 窗口不在前台时，第一下只用来把它叫到前面、点不到按钮 —— 那测的是激活，不是工具条。
    // 自检跑的时候人可能正在用别的应用，抢一次焦点，抢不到就老实说这一项没验，不算过、也不算挂
    func front() async -> Bool {
        if win.isKeyWindow { return true }
        NSApp.activate(ignoringOtherApps: true)
        win.makeKeyAndOrderFront(nil)
        try? await Task.sleep(nanoseconds: 400_000_000)
        return win.isKeyWindow
    }
    func unverified(_ label: String) { out.append("  \(label)  –  窗口不在最前，没法验（点下去只会把窗口叫到前面）") }
    // 开浏览器时目录会自己收起来；这两项要从「目录开着」量起
    model.sidebarCollapsed = false
    try? await Task.sleep(nanoseconds: 700_000_000)
    if let before = navFrame() {
        if await front() {
            await click(win, at: NSPoint(x: before.midX, y: before.midY))
            try? await Task.sleep(nanoseconds: 900_000_000)
            let collapsed = model.sidebarCollapsed
            check("标题栏里点得到", inBand(before) && collapsed,
                  "标题栏高 \(Int(band)) · 钮离窗口上沿 \(Int(win.frame.height - before.maxY)) · 点完目录\(collapsed ? "收起了" : "没动")")
        } else {
            unverified("标题栏里点得到")
            model.sidebarCollapsed = true
            try? await Task.sleep(nanoseconds: 900_000_000)
        }
        if let after = navFrame(), model.sidebarCollapsed {
            let clear = inBand(after) && after.minX >= lights.maxX
            check("收起目录时让开红绿灯", clear, "红绿灯右缘 \(Int(lights.maxX)) · 钮左缘 \(Int(after.minX))")
            // 目录收起时的样子只有真窗口拍得到（离屏截图没有标题栏那一带）
            if let path = ProcessInfo.processInfo.environment["CV_WEB_SHOT_NAV"] {
                try? await Task.sleep(nanoseconds: 600_000_000)
                out.append("  截图（目录收起）  " + (await shootBrowser(win, to: path) ?? "✗ 没拍下来"))
            }
            // 没让开就不点：那一下会落在真的红绿灯上 —— 关窗就是退出应用
            if !clear {
                out.append("  红绿灯旁边也点得到  –  上一项没过，不点")
            } else if await front() {
                await click(win, at: NSPoint(x: after.midX, y: after.midY))
                try? await Task.sleep(nanoseconds: 900_000_000)
                check("红绿灯旁边也点得到", !model.sidebarCollapsed, model.sidebarCollapsed ? "目录还收着" : "点完目录回来了")
            } else {
                unverified("红绿灯旁边也点得到")
            }
        }
        model.sidebarCollapsed = false
    } else {
        check("标题栏里点得到", false, "工具条没画出来（找不到「收起目录」那颗钮）")
    }

    // 截图：给回执留一张「合成表单页 + 侧栏」。先让侧栏和页面画完
    try? await Task.sleep(nanoseconds: 1_200_000_000)
    out.append("  窗口号  \(win.windowNumber)")
    if let path = ProcessInfo.processInfo.environment["CV_WEB_SHOT"] {
        out.append("  截图  " + (await shootBrowser(win, to: path) ?? "✗ 没拍下来"))
    }
    if let s = ProcessInfo.processInfo.environment["CV_WEB_HOLD"], let n = Double(s), n > 0 {
        // 留着窗口给外面的 screencapture -l 拍
        print("WEB-CHECK HOLD \(win.windowNumber)")
        try? await Task.sleep(nanoseconds: UInt64(n * 1_000_000_000))
    }

    print((ok ? "WEB-CHECK OK" : "WEB-CHECK FAIL") + "\n" + out.joined(separator: "\n"))
    await model.client.stop()
    return ok ? 0 : 1
}

/// 往窗口里送一次单击，走的是 NSWindow.sendEvent —— 和真实点击进同一个分发口（标题栏、命中测试都在这条路上）。
/// 抬起先排进队列：按下之后要是有人开了自己的事件循环等抬起（拖窗口就是这样），它等得到，不会卡死
@MainActor
private func click(_ win: NSWindow, at p: NSPoint) async {
    func event(_ type: NSEvent.EventType) -> NSEvent? {
        NSEvent.mouseEvent(with: type, location: p, modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime,
                           windowNumber: win.windowNumber, context: nil, eventNumber: 0, clickCount: 1,
                           pressure: type == .leftMouseDown ? 1 : 0)
    }
    guard let down = event(.leftMouseDown), let up = event(.leftMouseUp) else { return }
    NSApp.postEvent(up, atStart: false)
    win.sendEvent(down)
    try? await Task.sleep(nanoseconds: 200_000_000)
}

/// 拍内置浏览器窗口。先试系统的 `screencapture -l`（要屏幕录制权限）；拍不到就自己合成：
/// 窗口其余部分走 cacheDisplay，网页那块走 WKWebView 的 takeSnapshot ——
/// 网页是另一个进程画的，cacheDisplay 拍不到它，只会留一块白
@MainActor
func shootBrowser(_ win: NSWindow, to path: String) async -> String? {
    let p = Process()
    p.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture")
    p.arguments = ["-x", "-o", "-l\(win.windowNumber)", path]
    if (try? p.run()) != nil {
        p.waitUntilExit()
        let size = (try? FileManager.default.attributesOfItem(atPath: path))?[.size] as? Int ?? 0
        if p.terminationStatus == 0, size > 10_000 { return "screencapture -l \(win.windowNumber) → \(size) 字节" }
    }
    guard let view = win.contentView,
          let rep = view.bitmapImageRepForCachingDisplay(in: view.bounds) else { return nil }
    view.layoutSubtreeIfNeeded()
    view.cacheDisplay(in: view.bounds, to: rep)
    var web: NSImage?
    var webRect = NSRect.zero
    if let wv = WebHost.shared.current, wv.window === win {
        web = try? await wv.takeSnapshot(configuration: nil)
        let r = wv.convert(wv.bounds, to: view)
        webRect = view.isFlipped ? NSRect(x: r.minX, y: view.bounds.height - r.maxY, width: r.width, height: r.height) : r
    }
    let img = NSImage(size: view.bounds.size)
    img.lockFocus()
    rep.draw(in: NSRect(origin: .zero, size: view.bounds.size))
    web?.draw(in: webRect)
    img.unlockFocus()
    guard let tiff = img.tiffRepresentation, let bmp = NSBitmapImageRep(data: tiff),
          let png = bmp.representation(using: .png, properties: [:]),
          (try? png.write(to: URL(fileURLWithPath: path))) != nil else { return nil }
    return "合成（cacheDisplay + takeSnapshot）→ \(png.count) 字节"
}
