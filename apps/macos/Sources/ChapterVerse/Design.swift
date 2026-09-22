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
/// 底色和文字色全部走系统语义色，不自己定义调色板。这是你每天要待很久的
/// macOS 工具，该像系统自带应用一样，深色模式也因此天然正确。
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
    static let rule = Color.primary.opacity(0.08)
    static let paper = Color(nsColor: .textBackgroundColor)
    static let sunken = Color(nsColor: .underPageBackgroundColor)

    // MARK: 字号
    //
    // 11 / 12 / 13 / 15 / 20 / 28。正文 13（macOS 默认），
    // 每一档之间差得足够多，让层级不靠猜。

    static let body = Font.system(size: 13)
    static let bodyEmph = Font.system(size: 13, weight: .medium)
    static let small = Font.system(size: 12)
    static let tiny = Font.system(size: 11)
    static let sectionTitle = Font.system(size: 15, weight: .semibold)
    static let panelTitle = Font.system(size: 20, weight: .semibold)
    /// 要被互相比较的数字。等宽数位，不是等宽字体 —— 前者是功能，后者是装饰
    static let figure = Font.system(size: 28, weight: .medium).monospacedDigit()

    // MARK: 间距
    //
    // 4 的倍数。行内 8、组内 12、组间 24、页边 28

    static let inline: CGFloat = 8
    static let group: CGFloat = 12
    static let between: CGFloat = 24
    static let page: CGFloat = 28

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

/// 面板头：标题 + 一行摘要 + 分隔线。每个面板都这三行，形成节奏
struct PanelHeader<Trailing: View>: View {
    let title: String
    let summary: String
    @ViewBuilder var trailing: Trailing

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(alignment: .firstTextBaseline) {
                Text(title).font(D.panelTitle)
                Spacer()
                trailing
            }
            Text(summary)
                .font(D.small).foregroundStyle(D.quiet)
                .padding(.top, 2)
            Divider().overlay(D.rule).padding(.top, D.group).padding(.bottom, -D.inline)
        }
    }
}

extension PanelHeader where Trailing == EmptyView {
    init(title: String, summary: String) {
        self.init(title: title, summary: summary) { EmptyView() }
    }
}

/// 小节标题。不用全大写 eyebrow，不用装饰线 —— 一个字重的差别就够了
struct SectionHead: View {
    let text: String
    var count: Int?

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            Text(text).font(D.sectionTitle)
            if let count {
                Text("\(count)").font(D.small).foregroundStyle(D.faint).monospacedDigit()
            }
        }
    }
}

/// 一个待办数字。大字号 + 小标签，右对齐等宽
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
        .padding(.vertical, dense ? 5 : D.group)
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

extension View {
    /// 面板统一的外边距和底色
    func panelSurface() -> some View {
        self.padding(.horizontal, D.page)
            .padding(.vertical, D.between)
            .frame(maxWidth: .infinity, alignment: .leading)
    }
}
