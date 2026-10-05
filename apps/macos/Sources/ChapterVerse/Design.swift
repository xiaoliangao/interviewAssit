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
                    // 窄栏里「网申 28」会被折成两行，标签只占一行
                    Text(o.label).font(on ? selectedFont : font).lineLimit(1).fixedSize()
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

// MARK: - 表单字段
//
// 一张排好的表：标签是小字、在上；值写在一块比卡片浅一档的纸上，四周一道发丝线。
//
// 不用系统的 `.roundedBorder`、弹出按钮和勾选框：前者是纯白底加一圈投影，放在暖纸上
// 像从别的应用里剪下来贴上的；后两者是强调色画的 —— 一页事实库五颗蓝色上下箭头、
// 一个蓝勾，全是「既不是墨、也不是朱」的颜色。
//
// 状态全靠那道线说话：悬停深一点，打字时变成墨线（不是一圈蓝光），错了变成朱 ——
// 和整套界面「朱 = 还欠一个判断」是同一个意思。文本框、多行框、弹出选择共用同一副外壳，
// 所以三样东西排在一行里高度一样、边缘对得齐。

extension D {
    static let fieldHeight: CGFloat = 26
    static let fieldHeightSmall: CGFloat = 22
    static let fieldRadius: CGFloat = 5
    /// 能写字的那块纸。浅色下比卡片浅一档（一张小纸片压在卡上），深色下比卡片深一档（凹下去）——
    /// 两种外观里都和周围分得开，又都不是一块刺眼的纯白 / 纯黑
    static let fieldFill = Color(
        light: Color(red: 0.996, green: 0.993, blue: 0.984),
        dark: Color(red: 0.094, green: 0.090, blue: 0.084))
    static let fieldEdge = Color.primary.opacity(0.13)
    static let fieldEdgeHover = Color.primary.opacity(0.24)
    /// 正在打字的那一格。墨线够看出「现在在这里」，用不着系统那圈蓝光
    static let fieldEdgeFocus = Color.primary.opacity(0.60)
}

private struct FieldInvalidKey: EnvironmentKey { static let defaultValue = false }

extension EnvironmentValues {
    /// 这一格的值没过校验。外壳的线变朱 —— 文本框、弹出选择都认它
    var fieldInvalid: Bool {
        get { self[FieldInvalidKey.self] }
        set { self[FieldInvalidKey.self] = newValue }
    }
}

extension View {
    func fieldInvalid(_ on: Bool) -> some View { environment(\.fieldInvalid, on) }
}

/// 字段外壳：纸底 + 发丝线，线的深浅说状态。
///
/// `onTap` 给文本框用：内边距那一圈不在 NSTextField 里，点上去本来什么都不发生 ——
/// 框画得比字大，就得让整块都点得进去
struct FieldChrome: ViewModifier {
    var focused = false
    var onTap: (() -> Void)?
    @Environment(\.isEnabled) private var enabled
    @Environment(\.fieldInvalid) private var invalid
    @Environment(\.controlSize) private var size
    @State private var hover = false

    func body(content: Content) -> some View {
        let small = size == .small || size == .mini
        let shape = RoundedRectangle(cornerRadius: D.fieldRadius, style: .continuous)
        content
            .padding(.horizontal, small ? 7 : 8)
            .padding(.vertical, small ? 3 : 4)
            .frame(minHeight: small ? D.fieldHeightSmall : D.fieldHeight)
            .background(paper(shape))
            .overlay(shape.strokeBorder(edge, lineWidth: 1).allowsHitTesting(false))
            .onHover { hover = $0 }
    }

    /// 禁用的不留纸底：「印在那儿的字」和「留给你写的空」该一眼分开。
    /// 点击手势只在给了 `onTap` 时才挂 —— 弹出选择的外壳在按钮里面，挂上就把按钮的点击吃掉了
    @ViewBuilder private func paper(_ shape: RoundedRectangle) -> some View {
        let fill = shape.fill(enabled ? D.fieldFill : Color.clear)
        if let onTap {
            fill.contentShape(shape).onTapGesture(perform: onTap)
        } else {
            fill
        }
    }

    private var edge: Color {
        if !enabled { return D.rule }
        if invalid { return D.vermilion.opacity(focused ? 1 : 0.8) }
        if focused { return D.fieldEdgeFocus }
        return hover ? D.fieldEdgeHover : D.fieldEdge
    }
}

/// 文本框。`.textFieldStyle(.paper)`，SecureField 也认
struct PaperFieldStyle: TextFieldStyle {
    func _body(configuration: TextField<Self._Label>) -> some View {
        PaperFieldBody(field: configuration)
    }
}

/// 焦点得存在一个 View 里，TextFieldStyle 自己存不住 @FocusState
private struct PaperFieldBody<Field: View>: View {
    let field: Field
    @FocusState private var focused: Bool

    var body: some View {
        field
            .textFieldStyle(.plain)
            .focused($focused)
            .modifier(FieldChrome(focused: focused, onTap: { focused = true }))
    }
}

extension TextFieldStyle where Self == PaperFieldStyle {
    static var paper: PaperFieldStyle { .init() }
}

/// 多行框。TextEditor 不吃 textFieldStyle，单独包一层，外壳是同一副
struct FieldEditor: View {
    @Binding var text: String
    var height: CGFloat = 76
    @FocusState private var focused: Bool

    var body: some View {
        TextEditor(text: $text)
            .scrollContentBackground(.hidden)
            .focused($focused)
            // 不给行距，几行字上下贴在一起，像一块没排过的草稿（用户截图：「里面的内容太紧凑了」）
            .lineSpacing(5)
            // TextEditor 里面自带 5 点的行首空白，再叠外壳的内边距字就比单行框缩进一截
            .padding(.horizontal, -5)
            // 上下也留一口气：第一行不顶着框线
            .padding(.vertical, 4)
            .frame(height: height - 8)
            .modifier(FieldChrome(focused: focused, onTap: { focused = true }))
    }
}

/// 弹出选择。
///
/// 合上时的那个框是自己画的；点开的是系统原生菜单 —— 键盘、勾选、VoiceOver 都是现成的。
/// 不用 `Picker`：macOS 上弹出按钮的样子换不掉，右端那颗箭头永远是强调色。
///
/// 菜单从框的下沿落下、左边对齐、至少和框一样宽 —— 落点是确定的，不随选中项上下跳。
/// 当前值不在选项里（文件里手写了一个界面不认识的值）时照原样显示，
/// 不像 `Picker` 那样显示成一片空白：宁可露出那个字，也不要让它看起来像「没填」
struct FieldPicker<Value: Hashable>: View {
    @Binding var selection: Value
    let options: [Value]
    let title: (Value) -> String
    /// 哪个值算「还没选」—— 框里显示成占位符那种灰
    var unset: Value?

    @Environment(\.isEnabled) private var enabled
    @State private var anchor = MenuAnchorBox()

    var body: some View {
        let empty = unset.map { $0 == selection } ?? false
        Button(action: open) {
            HStack(spacing: 6) {
                Text(title(selection))
                    .foregroundStyle(!enabled ? D.faint : empty ? D.faint : D.ink)
                    .lineLimit(1)
                Spacer(minLength: 0)
                Image(systemName: "chevron.up.chevron.down")
                    .font(.system(size: 9, weight: .semibold))
                    .foregroundStyle(enabled ? D.quiet : D.faint)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .modifier(FieldChrome())
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .background(MenuAnchor(box: anchor))
        .accessibilityValue(title(selection))
    }

    private func open() {
        guard let view = anchor.view else { return }
        let menu = NSMenu()
        menu.autoenablesItems = false
        menu.font = NSFont.systemFont(ofSize: 13)
        for v in options {
            let target = MenuTarget { selection = v }
            let item = NSMenuItem(title: title(v), action: #selector(MenuTarget.fire(_:)), keyEquivalent: "")
            item.target = target
            // NSMenuItem 对 target 是弱引用，挂在 representedObject 上才活得到被点的那一刻
            item.representedObject = target
            if v == selection { item.state = .on }
            menu.addItem(item)
        }
        menu.minimumWidth = view.bounds.width
        // 锚点视图不是翻转坐标：y 为负就是框的下沿再往下一点
        menu.popUp(positioning: nil, at: NSPoint(x: 0, y: -3), in: view)
    }
}

extension FieldPicker where Value == String {
    /// 字符串选项。空串 = 还没选：框里是灰的「未填」，菜单里也留着这一项好让你清空
    init(_ selection: Binding<String>, options: [String], titles: [String: String] = [:],
         unsetLabel: String = "未填") {
        self.init(selection: selection, options: options,
                  title: { $0.isEmpty ? unsetLabel : (titles[$0] ?? $0) }, unset: "")
    }
}

/// 菜单要一个 NSView 当坐标系。SwiftUI 的视图没有，就在背景里垫一个空的
final class MenuAnchorBox { weak var view: NSView? }

private struct MenuAnchor: NSViewRepresentable {
    let box: MenuAnchorBox
    func makeNSView(context: Context) -> NSView {
        let v = NSView()
        box.view = v
        return v
    }
    func updateNSView(_ v: NSView, context: Context) { box.view = v }
}

private final class MenuTarget: NSObject {
    let run: () -> Void
    init(_ run: @escaping () -> Void) { self.run = run }
    @objc func fire(_ sender: Any?) { run() }
}

/// 分段选择：选项少、又要一眼看全的时候用（招聘类型）。
/// 选中那一段是压在槽里的一张小纸片，没选中的是灰字 —— 不用墨块，墨块是留给主操作的
struct FieldSegments<Value: Hashable>: View {
    @Binding var selection: Value
    let options: [Value]
    let title: (Value) -> String

    var body: some View {
        HStack(spacing: 2) {
            ForEach(options, id: \.self) { v in
                let on = v == selection
                Button { selection = v } label: {
                    Text(title(v))
                        .font(on ? D.bodyEmph : D.body)
                        .foregroundStyle(on ? D.ink : D.quiet)
                        .padding(.horizontal, 12)
                        .frame(maxHeight: .infinity)
                        .background(RoundedRectangle(cornerRadius: D.fieldRadius - 1.5, style: .continuous)
                            .fill(on ? D.segmentOn : Color.clear))
                        .overlay(RoundedRectangle(cornerRadius: D.fieldRadius - 1.5, style: .continuous)
                            .strokeBorder(on ? D.fieldEdge : Color.clear, lineWidth: 1))
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
            }
        }
        .padding(2)
        .frame(height: D.fieldHeight)
        .background(RoundedRectangle(cornerRadius: D.fieldRadius, style: .continuous)
            .fill(D.ink.opacity(0.05)))
        .fixedSize(horizontal: true, vertical: false)
    }
}

extension D {
    /// 分段里选中的那一段。深色下要比槽亮 —— 「抬起来」在两种外观里方向相反
    static let segmentOn = Color(
        light: Color(red: 0.996, green: 0.993, blue: 0.984),
        dark: Color(red: 0.235, green: 0.228, blue: 0.216))
}

/// 勾选框：`.toggleStyle(.paper)`。
///
/// 勾上是一个墨色实心小方块，像在印好的表格上把那一格涂黑；没勾是一个空框。
/// 不用系统的勾选框：它勾上之后是一块强调色（多半是蓝）
struct PaperCheckboxStyle: ToggleStyle {
    func makeBody(configuration: Configuration) -> some View {
        PaperCheckbox(configuration: configuration)
    }
}

private struct PaperCheckbox: View {
    let configuration: ToggleStyleConfiguration
    @Environment(\.isEnabled) private var enabled
    @State private var hover = false

    var body: some View {
        let on = configuration.isOn
        let box = RoundedRectangle(cornerRadius: 3.5, style: .continuous)
        Button { configuration.isOn.toggle() } label: {
            HStack(spacing: 6) {
                ZStack {
                    box.fill(on ? D.inkFill : D.fieldFill)
                    box.strokeBorder(on ? Color.clear : D.ink.opacity(hover ? 0.5 : 0.32), lineWidth: 1)
                    if on {
                        Image(systemName: "checkmark")
                            .font(.system(size: 8.5, weight: .bold))
                            .foregroundStyle(D.onInk)
                    }
                }
                .frame(width: 14, height: 14)
                configuration.label
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .opacity(enabled ? 1 : 0.5)
        .onHover { hover = $0 }
        .accessibilityValue(on ? "已勾选" : "未勾选")
    }
}

extension ToggleStyle where Self == PaperCheckboxStyle {
    static var paper: PaperCheckboxStyle { .init() }
}

/// 表单里的一格：标签在上、控件在下。
///
/// 「必填」只在还空着的时候上朱 —— 填好了它就不欠你什么了，退成灰字留个记号
struct FormField<Content: View>: View {
    let label: String
    var required = false
    var owed = false
    /// 「必填」之外还有一种「网申必填」：空着不拦简历，只是网申表单要
    var mark = "必填"
    @ViewBuilder var content: Content

    var body: some View {
        VStack(alignment: .leading, spacing: 5) {
            HStack(alignment: .firstTextBaseline, spacing: 4) {
                Text(label).foregroundStyle(D.quiet)
                if required {
                    Text(mark).foregroundStyle(owed ? D.vermilion : D.faint)
                }
            }
            .font(D.tiny)
            .lineLimit(1)
            content
        }
    }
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
            "sent": "已投递", "acknowledged": "已查看", "replied": "已回复",
            "screening": "筛选中", "assessment": "笔试 / 测评", "interview": "面试",
            "offer": "Offer", "rejected": "未通过", "withdrawn": "已撤回",
        ][t] ?? t
    }

    static func channel(_ c: String) -> String {
        ["chat": "直聊", "form": "网申", "email": "邮件", "external": "其他渠道", "unknown": "未知渠道",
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
            "new_job": "新岗位", "merged_into_existing": "已合并到已有岗位",
            "jd_changed": "职位描述已更新", "unchanged": "无变化",
            "posting_updated": "岗位信息已更新",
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
