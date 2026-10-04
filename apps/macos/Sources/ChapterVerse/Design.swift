import SwiftUI

/// 视觉系统。
///
/// 一条规则统领全部：**整个界面只有墨色和纸色，唯一的彩色是「朱」，
/// 而朱只出现在「你还欠一个判断」的地方** —— 待确认的主张、没核实的指标、
/// 过期的事实。看见红就是还没弄完，看不见红就是可以发出去了。
///
/// 这不是配色偏好，是这个产品的内核：文档反复强调「待确认 / 已确认」
/// 「未披露 / 不适用 / 评了 0 分」这些状态不能互相冒充。让它们长得不一样，
/// 是界面的第一职责。所以其余一切 —— 分数、公司、日期、正文 —— 一律不上色，
/// 把唯一的高饱和度留给那一件事。
///
/// **整体是一张校样。** 名字取自 *chapter and verse*（出处一字不差地指出来），
/// 朱本来就是校对批注的颜色 —— 所以标题用宋体、底色是略带暖意的纸、
/// 页面是一栏限宽的版心，而不是铺满窗口的表格。字重和留白分层，不靠框。
///
/// 文字色仍走系统语义色（`primary` / `secondary`），深色模式因此天然正确；
/// 只有纸色和墨色按钮是自己定的，而且两套外观各给一份。
enum D {
    // MARK: 颜色

    /// 朱 —— 校对和批注的红。只用在「还欠一个判断」上，不用作装饰或强调
    static let vermilion = Color(
        light: Color(red: 0.62, green: 0.17, blue: 0.15),
        dark: Color(red: 0.88, green: 0.44, blue: 0.40))

    static let ink = Color.primary
    static let quiet = Color.secondary
    /// 比 secondary 再退一层。给那些「在那儿就行，不需要读」的东西
    static let faint = Color.secondary.opacity(0.65)
    static let rule = Color.primary.opacity(0.09)
    /// 纸。只暖一点点 —— 暖到能和系统白区分开、又不至于像泛黄的旧纸。
    /// 深色下是带一点棕的墨底，而不是纯黑：纯黑上的朱会发荧光
    static let paper = Color(
        light: Color(red: 0.984, green: 0.978, blue: 0.962),
        dark: Color(red: 0.121, green: 0.117, blue: 0.110))
    /// 比纸再沉一档。代码块、答案这种「贴在纸上的另一张纸」
    static let sunken = Color(
        light: Color(red: 0.950, green: 0.942, blue: 0.922),
        dark: Color(red: 0.160, green: 0.155, blue: 0.146))
    /// 卡片的底：极淡。卡片只需要划出边界，不需要自己成为页面上最重的东西
    static let well = Color.primary.opacity(0.025)
    /// 墨色按钮的底和字。主操作一页最多一个，所以它可以是全页最重的一块
    static let inkFill = Color(
        light: Color(red: 0.14, green: 0.13, blue: 0.12),
        dark: Color(red: 0.92, green: 0.90, blue: 0.86))
    static let onInk = Color(
        light: Color(red: 0.984, green: 0.978, blue: 0.962),
        dark: Color(red: 0.121, green: 0.117, blue: 0.110))

    // MARK: 字
    //
    // 正文是系统字（苹方），13 / 12 / 11 三档；标题是宋体粗，16 / 24。
    // 宋体只用在 ≥ 16 的地方 —— 小字号下它的横画太细，读起来发虚。
    // 数字用 New York（系统衬线）的等宽数位，和宋体标题是同一种笔意。

    static let body = Font.system(size: 13)
    static let bodyEmph = Font.system(size: 13, weight: .medium)
    static let small = Font.system(size: 12)
    static let tiny = Font.system(size: 11)
    static let sectionTitle = display(16)
    static let panelTitle = display(24)
    /// 题面。被练、被追问的那一句话，是这一屏的主角
    static let question = display(18)
    /// 要被互相比较的数字。等宽数位，不是等宽字体 —— 前者是功能，后者是装饰
    static let figure = Font.system(size: 30, weight: .regular, design: .serif).monospacedDigit()
    static let figureSmall = Font.system(size: 17, weight: .regular, design: .serif).monospacedDigit()
    /// 照原样抄下来的字符串：网址、失败时的原地址。等宽 ——「出处一字不差」，
    /// 一个字符一个格子，抄错一位看得出来。正文里不用它
    static let verbatim = Font.system(size: 12, design: .monospaced)
    static let verbatimSmall = Font.system(size: 11, design: .monospaced)

    /// 宋体粗。系统自带（Songti.ttc），找不到时 SwiftUI 会退回系统字，不会崩
    static func display(_ size: CGFloat) -> Font { .custom("STSongti-SC-Bold", size: size) }

    // MARK: 间距
    //
    // 4 的倍数。行内 8、组内 12、组间 28、页边 32

    static let inline: CGFloat = 8
    static let group: CGFloat = 12
    static let between: CGFloat = 28
    static let page: CGFloat = 32

    /// 版心宽。行尾的按钮离行首超过这个距离，眼睛就接不上了 ——
    /// 以前内容铺满整个窗口，「加题」和它属于的那一行隔着大半屏
    static let column: CGFloat = 780
    /// 正文限宽。超过 66 个字符一行，眼睛回到行首时会找错行
    static let proseWidth: CGFloat = 620
}

extension Color {
    /// 按外观取色。深色模式下朱要提亮，否则在深底上糊成一团
    init(light: Color, dark: Color) {
        self = Color(nsColor: NSColor(name: nil) { appearance in
            appearance.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua
                ? NSColor(dark) : NSColor(light)
        })
    }
}

// MARK: - 构件
//
// 面板之间共用同一套词汇。同一种东西在哪个面板都长一样，
// 人只需要学一次

/// 面板头：宋体标题 + 一行摘要 + 一道墨线。
///
/// 墨线比页面里别的分隔线重 —— 那是书页上标题下面的那一道，
/// 它说「从这里开始是正文」，别的线只是在正文里分行
struct PanelHeader<Trailing: View>: View {
    let title: String
    let summary: String
    @ViewBuilder var trailing: Trailing

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(alignment: .center, spacing: D.inline) {
                Text(title).font(D.panelTitle)
                Spacer(minLength: D.group)
                trailing.controlSize(.small)
            }
            if !summary.isEmpty {
                Text(summary)
                    .font(D.small).foregroundStyle(D.quiet)
                    .padding(.top, 6)
            }
            Rectangle().fill(D.ink.opacity(0.75)).frame(height: 1)
                .padding(.top, 14).padding(.bottom, -6)
        }
    }
}

extension PanelHeader where Trailing == EmptyView {
    init(title: String, summary: String) {
        self.init(title: title, summary: summary) { EmptyView() }
    }
}

/// 小节标题。不用全大写 eyebrow，不用装饰线 —— 宋体和字重的差别就够了
struct SectionHead: View {
    let text: String
    var count: Int?

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            Text(text).font(D.sectionTitle)
            if let count {
                Text("\(count)")
                    .font(.system(size: 13, design: .serif)).monospacedDigit()
                    .foregroundStyle(D.faint)
            }
        }
    }
}

/// 一个待办数字。大字号 + 小标签
struct Figure: View {
    let value: Int
    let label: String
    /// 这个数字是不是「还欠的」。是就上朱
    var owed = false

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text("\(value)")
                .font(D.figure)
                // 零不该用黑体大字占住视线 —— 「没有」不是一条信息
                .foregroundStyle(value == 0 ? D.faint : (owed ? D.vermilion : D.ink))
            Text(label).font(D.tiny).foregroundStyle(D.quiet)
        }
    }
}

/// 议程的一项：左边一个数，右边「这是什么事 · 为什么 · 下一步」。
///
/// 今日页的每一条都是这个形状。数放在页边而不是标题里，
/// 扫一眼左栏就知道今天一共欠了几件、各欠多少 —— 和账本行左栏放状态是同一个道理
struct AgendaItem<Content: View>: View {
    /// 页边那个数。nil 时放一个记号（比如锁），不硬凑一个数
    var figure: String?
    var symbol: String?
    var owed = false
    let title: String
    @ViewBuilder var content: Content

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: D.group + 4) {
            Group {
                if let figure {
                    Text(figure).font(D.figure)
                } else if let symbol {
                    Image(systemName: symbol).font(.system(size: 20, weight: .light))
                }
            }
            .foregroundStyle(owed ? D.vermilion : D.ink)
            .frame(width: 56, alignment: .trailing)
            VStack(alignment: .leading, spacing: 6) {
                Text(title).font(D.sectionTitle)
                content
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }
}

/// 字标。衬线斜体的「&」是这个名字里唯一的装饰
struct Wordmark: View {
    var body: some View {
        HStack(spacing: 0) {
            Text("Chapter ")
            Text("&").italic()
            Text(" Verse")
        }
        .font(.system(size: 12, design: .serif))
        .foregroundStyle(D.faint)
    }
}

/// 状态词。**不是彩色胶囊** —— 那会让四个正交维度看起来像四个同级标签。
/// 只有「还欠判断」的那个词上朱，其余是灰字
struct StateWord: View {
    let text: String
    var owed = false

    var body: some View {
        Text(text)
            .font(D.small)
            .foregroundStyle(owed ? D.vermilion : D.quiet)
    }
}

/// 账本行。左侧留一条窄栏给状态，正文占主列
struct LedgerRow<Leading: View, Content: View>: View {
    /// 一行一条的清单用紧凑档；一行是一件要你判断的事时用宽松档
    var dense = false
    var leadWidth: CGFloat = 72
    @ViewBuilder var leading: Leading
    @ViewBuilder var content: Content

    var body: some View {
        HStack(alignment: .top, spacing: D.group) {
            leading.frame(width: leadWidth, alignment: .leading)
            content.frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(.vertical, dense ? 6 : D.group)
    }
}

/// 限宽正文。长文本不该横贯整个窗口
struct Prose: View {
    let text: String
    var font: Font = D.body

    var body: some View {
        Text(text)
            .font(font)
            .lineSpacing(3)
            .frame(maxWidth: D.proseWidth, alignment: .leading)
            .fixedSize(horizontal: false, vertical: true)
    }
}

/// 空状态。是一句请你动手的话，不是一句抱歉
struct Empty: View {
    let text: String
    var body: some View {
        Text(text)
            .font(D.body).foregroundStyle(D.quiet)
            .frame(maxWidth: D.proseWidth, alignment: .leading)
    }
}

/// 墨色按钮：一页里那一个主操作。
///
/// 不用系统的 `.borderedProminent`：它是强调色（多半是蓝），而这套界面里
/// 除了朱没有第二种颜色。也不能简单地把 tint 设成 primary —— 深色模式下
/// primary 是白，按钮字也是白，字就没了
struct InkButtonStyle: ButtonStyle {
    @Environment(\.isEnabled) private var enabled
    @Environment(\.controlSize) private var size

    func makeBody(configuration: Configuration) -> some View {
        let small = size == .small || size == .mini
        // 禁用时不是「半透明的墨块」—— 那是一大块灰底配灰字，看着像坏了。
        // 退成一张淡底灰字的空白按钮：还在那儿，但显然现在点不了
        configuration.label
            .font(.system(size: small ? 12 : 13, weight: .medium))
            .foregroundStyle(enabled ? D.onInk : D.faint)
            .padding(.horizontal, small ? 10 : 14)
            .padding(.vertical, small ? 3 : 5)
            .background(RoundedRectangle(cornerRadius: 5, style: .continuous)
                .fill(enabled ? D.inkFill : D.ink.opacity(0.06)))
            .opacity(configuration.isPressed ? 0.78 : 1)
            .contentShape(Rectangle())
    }
}

extension ButtonStyle where Self == InkButtonStyle {
    static var ink: InkButtonStyle { .init() }
}

/// 纸色按钮：主操作以外的按钮，全 App 的默认样式。
///
/// 纸上一道细墨线围出的框，墨字、不加粗。尺寸和墨色按钮一模一样 ——「取消」挨着「入库」时
/// 一样高、一样圆角，差别只在一个实心、一个空心，层级一眼就分开了。
/// 不用系统默认的 bordered：那是一枚白底灰边的胶囊，贴在暖纸上像从别的 App 剪下来的
/// （用户原话「这几个按钮和 app 风格不兼容」）。
///
/// 删除这类操作**不上朱**：朱只留给「还欠一个判断」，红的删除钮会让整页看着像没弄完。
/// 危险靠位置（排在一行最后）和确认框说；这里只让字退成灰、悬停才回到墨色 ——
/// 它在那儿，但不是你常按的那一颗
struct PaperButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        PaperButtonBody(configuration: configuration)
    }
}

private struct PaperButtonBody: View {
    let configuration: ButtonStyleConfiguration
    @Environment(\.isEnabled) private var enabled
    @Environment(\.controlSize) private var size
    @State private var hover = false

    var body: some View {
        let small = size == .small || size == .mini
        let shape = RoundedRectangle(cornerRadius: 5, style: .continuous)
        let quietRole = configuration.role == .destructive && !hover
        configuration.label
            .font(.system(size: small ? 12 : 13))
            .foregroundStyle(!enabled ? D.faint : (quietRole ? D.quiet : D.ink))
            .padding(.horizontal, small ? 10 : 14)
            .padding(.vertical, small ? 3 : 5)
            .background(shape.fill(D.ink.opacity(
                !enabled ? 0 : configuration.isPressed ? 0.09 : hover ? 0.045 : 0)))
            // 线画在框里面（strokeBorder），不然空心钮比实心钮胖一圈，并排时对不齐。
            // 禁用时线几乎退没 —— 只把字调灰的话，它和危险操作那颗灰字钮长得一样
            .overlay(shape.strokeBorder(D.ink.opacity(
                !enabled ? 0.08 : hover ? 0.34 : 0.2), lineWidth: 1))
            .contentShape(Rectangle())
            .onHover { hover = $0 }
    }
}

extension ButtonStyle where Self == PaperButtonStyle {
    static var paper: PaperButtonStyle { .init() }
}

/// 一排文字页签：选中的加粗、底下一道墨线，没选中的是灰字。
///
/// 不用系统的分段控件：它和系统按钮是同一种白底胶囊。也不用填色表示选中 ——
/// 填色是留给「还欠一个判断」的（练习面板顶上那排页签是同一个长相）
struct TextTabs<Value: Hashable>: View {
    @Binding var selection: Value
    let options: [(value: Value, label: String)]
    var font: Font = D.body
    var selectedFont: Font = D.bodyEmph

    var body: some View {
        HStack(spacing: D.group) {
            ForEach(options, id: \.value) { o in
                let on = o.value == selection
                Button { selection = o.value } label: {
                    Text(o.label).font(on ? selectedFont : font)
                }
                .buttonStyle(.plain)
                .foregroundStyle(on ? D.ink : D.quiet)
                .overlay(alignment: .bottom) {
                    Rectangle().fill(on ? D.ink : .clear).frame(height: 1).offset(y: 4)
                }
            }
        }
    }
}

/// 图标按钮：工具条上那种只有一个图形的按钮。
///
/// 图形压成灰，禁用时再退一档，悬停时才回到墨色。不用系统的 `.borderless`：
/// 它拿强调色（多半是蓝）给图形上色，一排蓝箭头会是界面里唯一一块
/// 既不是墨、也不是朱的颜色 —— 和侧栏图标压灰是同一个理由
struct IconButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        IconButtonBody(configuration: configuration)
    }
}

/// 悬停态得存在一个 View 里，ButtonStyle 自己存不住 @State
private struct IconButtonBody: View {
    let configuration: ButtonStyleConfiguration
    @Environment(\.isEnabled) private var enabled
    @State private var hover = false

    var body: some View {
        configuration.label
            .font(.system(size: 13))
            // 禁用的不藏起来 —— 后退钮消失会让一排按钮左右跳；退成一个很淡的影子
            .foregroundStyle(!enabled ? D.quiet.opacity(0.3) : (hover ? D.ink : D.quiet))
            .frame(width: 26, height: 24)
            .background(RoundedRectangle(cornerRadius: 5, style: .continuous)
                .fill(D.ink.opacity(!enabled ? 0 : configuration.isPressed ? 0.10 : hover ? 0.05 : 0)))
            .contentShape(Rectangle())
            .onHover { hover = $0 }
    }
}

extension ButtonStyle where Self == IconButtonStyle {
    static var icon: IconButtonStyle { .init() }
}

/// 旁注式按钮：次要操作写成一行灰色小字，悬停才描下划线。
///
/// 墨色按钮一屏只有一个。剩下那些「有时候用得上」的操作要是都长成按钮，
/// 就会和主操作争视线 —— 校样页边的批注是这个分量：在那儿，找得到，不喊你。
/// 不用 SwiftUI 自带的 `.link`：那是强调色
struct NoteButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        NoteButtonBody(configuration: configuration)
    }
}

private struct NoteButtonBody: View {
    let configuration: ButtonStyleConfiguration
    @Environment(\.isEnabled) private var enabled
    @State private var hover = false

    var body: some View {
        configuration.label
            .font(D.tiny)
            .foregroundStyle(!enabled ? D.faint : (hover ? D.ink : D.quiet))
            .underline(hover && enabled)
            .opacity(configuration.isPressed ? 0.6 : 1)
            .contentShape(Rectangle())
            .onHover { hover = $0 }
    }
}

extension ButtonStyle where Self == NoteButtonStyle {
    static var note: NoteButtonStyle { .init() }
}

/// 展开 / 收起。一个转过去的角，而不是两个字的按钮 ——
/// 一列「展开 展开 展开」读起来像是每一行都有件事要你做
struct Disclosure: View {
    let open: Bool
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Image(systemName: "chevron.right")
                .font(.system(size: 11, weight: .semibold))
                .rotationEffect(.degrees(open ? 90 : 0))
                .foregroundStyle(D.quiet)
                .frame(width: 22, height: 22)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .help(open ? "收起" : "展开")
    }
}

extension View {
    /// 面板统一的版心：限宽、居中、纸色。
    ///
    /// `wide` 给真正需要横向空间的面板（多列表单）。
    /// 其余一律进版心 —— 宽屏上铺满只会让行尾离行首更远
    func panelSurface(wide: Bool = false) -> some View {
        self.frame(maxWidth: wide ? .infinity : D.column, alignment: .leading)
            .padding(.horizontal, D.page)
            .padding(.top, D.between)
            .padding(.bottom, D.between * 2)
            .frame(maxWidth: .infinity, alignment: .center)
    }

    /// 卡片：极淡的底 + 一条发丝边。事实库那种一段一段的表单用
    func card() -> some View {
        self.padding(D.between - D.inline)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(D.well)
            .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).stroke(D.rule))
    }

    /// 弹出一张 sheet，带上这套界面的纸和按钮。**所有 sheet 都走这里，不直接写 `.sheet`。**
    ///
    /// sheet 是另一棵视图树：根上设的 `.buttonStyle` 进不去（macOS 27 SDK 上验过），
    /// 不补的话主窗口里是纸色按钮，一弹出来又变回系统胶囊；底色也一样，回到系统的灰白。
    /// 每个调用点各挂一次会漏 —— 下一张新 sheet 不会记得 ——
    /// 所以收成一个入口，`tests/shell-style.test.ts` 拦裸 `.sheet(`
    func paperSheet<Content: View>(
        isPresented: Binding<Bool>, @ViewBuilder content: @escaping () -> Content
    ) -> some View {
        sheet(isPresented: isPresented) { content().onPaper() }
    }

    func paperSheet<Item: Identifiable, Content: View>(
        item: Binding<Item?>, @ViewBuilder content: @escaping (Item) -> Content
    ) -> some View {
        sheet(item: item) { content($0).onPaper() }
    }

    fileprivate func onPaper() -> some View {
        buttonStyle(.paper).background(D.paper)
    }
}

/// 装一棵 SwiftUI 视图树进 AppKit。**主窗口、截图都走这里，不直接 `NSHostingView(`。**
///
/// 按钮的默认样式只能从树根往下传，树根有几个就得设几次 —— 截图要是漏了，
/// 拍出来的就是系统按钮，对着它调出来的界面和真窗口不是一个东西
@MainActor
func paperHost<V: View>(_ root: V) -> NSHostingView<some View> {
    NSHostingView(rootView: root.buttonStyle(.paper))
}

// MARK: - 词

/// core 里的枚举值是英文的（sent / chat / rejected），界面上念成人话。
///
/// 对不上的原样显示：宁可露一个英文词，也不要把一个新加的状态
/// 静默显示成别的状态
enum Words {
    /// 库里的时间有两种写法：`datetime('now')`（UTC、不带时区）和 `toISOString()`（带 Z）。
    /// 都按本机时区念 —— 直接切字符串念的是 UTC，在 UTC+8 差八个小时
    static func clock(_ s: String) -> String {
        guard let d = moment(s) else { return String(s.prefix(16)) }
        let cal = Calendar.current
        let hm = String(format: "%02d:%02d", cal.component(.hour, from: d), cal.component(.minute, from: d))
        if cal.isDateInToday(d) { return "今天 " + hm }
        if cal.isDateInYesterday(d) { return "昨天 " + hm }
        if cal.isDateInTomorrow(d) { return "明天 " + hm }
        let c = cal.dateComponents([.month, .day], from: d)
        return "\(c.month ?? 0)月\(c.day ?? 0)日 " + hm
    }

    static func moment(_ s: String) -> Date? {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let d = f.date(from: s) { return d }
        f.formatOptions = [.withInternetDateTime]
        if let d = f.date(from: s) { return d }
        f.formatOptions = [.withFullDate, .withTime, .withColonSeparatorInTime, .withSpaceBetweenDateAndTime]
        f.timeZone = TimeZone(identifier: "UTC")
        return f.date(from: s)
    }

    static func event(_ t: String) -> String {
        [
            "sent": "已投递", "acknowledged": "收到回执", "replied": "有人回复",
            "screening": "筛选中", "assessment": "笔试 / 测评", "interview": "面试",
            "offer": "offer", "rejected": "没过", "withdrawn": "撤回了",
        ][t] ?? t
    }

    static func channel(_ c: String) -> String {
        ["chat": "直聊", "form": "网申", "email": "邮件投递", "external": "外部渠道", "unknown": "渠道未知",
         "boss": "BOSS 直聊"][c] ?? c
    }

    /// 打分维度的人话名字。
    ///
    /// 枚举值是契约里的标识符，不是给人读的 —— 界面上出现 `core_stack`
    /// 和出现一个文件路径是同一类问题。认不出来的（用户自定义维度）
    /// 原样显示，总比显示空白强
    static func dim(_ k: String) -> String {
        [
            "core_stack": "技术栈", "experience": "工作年限", "salary": "薪资",
            "location": "城市", "schedule": "作息", "company": "公司", "education": "学历",
        ][k] ?? k
    }

    /// 入库的结果。`jd_changed` 对收录来说多半是「列表摘要换成了 JD 全文」
    static func ingest(_ o: String) -> String {
        [
            "new_job": "新岗位", "merged_into_existing": "并进了池里已有的同一个岗位",
            "jd_changed": "JD 有更新，存了新的一版", "unchanged": "和池里那份一样",
            "posting_updated": "挂牌信息更新了",
        ][o] ?? o
    }

    /// 「0 天前」不是人话
    static func daysAgo(_ n: Int) -> String {
        switch n {
        case ..<1: return "今天"
        case 1: return "昨天"
        default: return "\(n) 天前"
        }
    }
}
