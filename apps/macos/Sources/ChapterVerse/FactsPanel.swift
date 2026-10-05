import SwiftUI

/// 12 列的表单网格。
///
/// **`Grid` + `gridCellColumns(n)` 本身构不成一个 12 列网格。** SwiftUI 的列宽是按
/// 内容算的 —— 一个 span 4 的格子和一个 span 6 的格子谁宽，取决于里面装了什么，
/// 而不是 4 和 6 的比例。这一页之前就栽在这儿：注释写着「分界都落在第 6 列，
/// 三段扫下来是一条竖线」，实际渲染出来每一行的右边缘都不在一处，
/// 付了网格的成本没拿到网格的好处。
///
/// 加一行零高度的标尺就真了：12 个都想占满宽度的空格子把可用宽度均分，
/// 此后 `gridCellColumns(n)` 才真的是 n/12。**改这里之前先截图看**，
/// 对齐这种事读代码看不出来。
struct FormGrid<Content: View>: View {
    @ViewBuilder var content: Content

    private var rowGap: CGFloat { 14 }

    var body: some View {
        Grid(alignment: .topLeading, horizontalSpacing: 12, verticalSpacing: rowGap) {
            GridRow {
                ForEach(0..<12, id: \.self) { _ in
                    Color.clear.frame(height: 0)
                }
            }
            content
        }
        // 标尺那一行高度是零，行距却照算 —— 每张表顶上平白多出一截空，
        // 「第 1 条」和它底下的框隔得比框和框之间还远
        .padding(.top, -rowGap)
    }
}

/// 事实库：档案与求职偏好。
///
/// 这是整条链路的源头 —— 简历里的每一个字段、打分用的每一条口径，都从这里来。
/// 两件事写在界面上：
///
/// 1. **文件是真源。** 保存写回 `data/facts/profile.yaml` 和 rubric，DB 只是索引。
///    所以保存之后要 `sync` 才会影响打分。
/// 2. **档案字段永不经过改写模型。** 这里没有「帮我润色」按钮，以后也不该有。
struct FactsPanel: View {
    @ObservedObject var model: AppModel

    /// 网申表单最常问的那一批，顺序照着真实表单排。
    ///
    /// `span` 一律取 3 的倍数（共 12 列）。不是为了整齐好看 —— 是因为
    /// 只要所有分界都落在 3/6/9 上，四段扫下来就只有三条竖线；
    /// 而「按内容各取各的宽」会让每一行都长出一条自己的边。
    private struct Field {
        let key: String, label: String
        var required = false
        var placeholder = ""
        var options: [String]? = nil
        var span = 3
        /// 网申必填（core 的 `APPLY_PROFILE_FIELDS`）：空着标朱，但不拦生成简历
        var apply = false
    }

    /// 每一行是一类事：称呼与生日 / 怎么联系你 / 证件 / 身份登记 / 籍贯与户口 / 链接。
    /// 以前按单个表单的先后排，15 格凑出五行半，最后一行只剩一个微信号吊在左边；
    /// 按类分行之后扫下来每一行回答一个问题。证件、QQ、LinkedIn 是 2026-10-05 对着腾讯、字节的网申表加的
    private static let basic: [Field] = [
        .init(key: "name.zh", label: "姓名", required: true, placeholder: "与证件一致"),
        .init(key: "name.en", label: "英文名 / 拼音", placeholder: "San Zhang"),
        .init(key: "gender", label: "性别", options: ["", "男", "女"]),
        .init(key: "birth", label: "出生年月", placeholder: "1998-05"),
        .init(key: "phone", label: "手机", required: true, placeholder: "13800000000"),
        .init(key: "email", label: "邮箱", required: true, placeholder: "you@example.com", span: 6),
        .init(key: "wechat", label: "微信号"),
        .init(key: "qq", label: "QQ 号"),
        .init(key: "political", label: "政治面貌",
              options: ["", "群众", "共青团员", "中共党员", "民主党派", "其他"]),
        .init(key: "ethnicity", label: "民族", placeholder: "汉族"),
        .init(key: "marital", label: "婚姻状况", options: ["", "未婚", "已婚", "保密"]),
        .init(key: "city", label: "现居城市", placeholder: "杭州", span: 4),
        // 籍贯和户口是两个字段，国企表单分开问 —— 别合并。并排放，差别一眼看得见
        .init(key: "hometown", label: "籍贯", placeholder: "浙江 杭州", span: 4),
        .init(key: "hukou", label: "户口所在地", placeholder: "浙江 杭州", span: 4),
        .init(key: "github", label: "GitHub", placeholder: "https://github.com/…", span: 4),
        .init(key: "linkedin", label: "LinkedIn", placeholder: "https://linkedin.com/in/…", span: 4),
        .init(key: "website", label: "个人主页 / 博客", placeholder: "https://…", span: 4),
    ]

    /// 只存在本机的那几项（core 的 `LOCAL_FIELDS`）：存进密钥文件、不进个人资料文件、不进备份，填表时不给模型看。
    /// 单开一节是为了让「这几项去哪了」一眼看得见 —— 和基本信息混在一起，人会以为它们也跟着备份走
    private static let local: [Field] = [
        .init(key: "id.type", label: "证件类型",
              options: ["", "居民身份证", "护照", "港澳居民来往内地通行证", "台湾居民来往大陆通行证", "外国人永久居留身份证"], span: 4,
              apply: true),
        .init(key: "id.number", label: "证件号码", span: 8, apply: true),
        .init(key: "emergency.name", label: "紧急联系人", span: 4),
        .init(key: "emergency.relation", label: "与本人关系", options: ["", "父亲", "母亲", "配偶", "兄弟姐妹", "朋友", "其他"], span: 4),
        .init(key: "emergency.phone", label: "紧急联系人电话", span: 4),
    ]

    /// 教育经历允许「其他」，rubric 的最高学历不允许 —— contract 里就是两个枚举。
    /// rubric 那份不写在这里：`RubricDraft_degree` 已经是生成出来的，多写一份就会漂移
    private static let eduDegrees = ["大专", "本科", "硕士", "博士", "其他"]

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: D.group) {
                if let v = model.facts {
                    PanelHeader(title: "个人资料", summary: summary(v)) {
                        HStack(spacing: D.inline) {
                            Button("保存") { Task { await model.saveFacts() } }
                                .buttonStyle(.ink).controlSize(.small)
                                .disabled(!model.factsDirty)
                            // 保存只写文件；打分读的是库。两步分开是故意的
                            Button("重新载入") { Task { await model.syncFacts() } }
                                .help("从资料文件重新载入经历要点和评分规则")
                                .controlSize(.small)
                        }
                    }
                    .padding(.bottom, D.group)
                    basicSection(v)
                    localSection(v)
                    rubricSection(v)
                    internSection()
                    recordsSection("教育经历", kind: .education)
                    recordsSection("工作与实习", kind: .employment)
                    recordsSection("项目经历", kind: .project)
                    recordsSection("证书", kind: .certificate)
                    recordsSection("语言", kind: .language)
                    recordsSection("获奖", kind: .award)
                    answersSection()
                    findingsSection(v)
                } else {
                    Empty(text: model.status)
                }
            }
            .panelSurface()
        }
        .background(D.paper)
    }

    private func summary(_ v: FactsView) -> String {
        var parts = [v.domain.name]
        if model.factsDirty { parts.append("有未保存的修改") }
        let errs = v.findings.filter { $0.severity == .error }.count
        if errs > 0 { parts.append("\(errs) 处需要修正") }
        return parts.joined(separator: "　")
    }

    // MARK: 基本信息

    @ViewBuilder private func basicSection(_ v: FactsView) -> some View {
        section("基本信息", note: "按原样用于简历和网申表单，不会经过 AI 处理") {
            FormGrid {
                ForEach(Self.rows(Self.basic), id: \.first!.key) { row in
                    GridRow {
                        ForEach(row, id: \.key) { f in
                            fieldCell(v, f).gridCellColumns(f.span)
                        }
                    }
                }
            }
        }
    }

    @ViewBuilder private func localSection(_ v: FactsView) -> some View {
        section("证件与紧急联系人", note: "只保存在本机，不进备份，填表时不发给 AI。") {
            FormGrid {
                ForEach(Self.rows(Self.local), id: \.first!.key) { row in
                    GridRow {
                        ForEach(row, id: \.key) { f in
                            fieldCell(v, f).gridCellColumns(f.span)
                        }
                    }
                }
            }
        }
    }

    /// 把字段按 span 凑成每行正好 12 列
    private static func rows(_ fs: [Field]) -> [[Field]] {
        var out: [[Field]] = []
        var cur: [Field] = []
        var width = 0
        for f in fs {
            if width + f.span > 12 { out.append(cur); cur = []; width = 0 }
            cur.append(f); width += f.span
        }
        if !cur.isEmpty { out.append(cur) }
        return out
    }

    /// 网格里的一格：标签在上、控件填满格子。
    ///
    /// 抽出来是因为一个界面里出现两套表单排法，眼睛每次都要重新找基线 ——
    /// 而这正是这一页之前的样子：基本信息走网格，底下几段靠手写宽度
    @ViewBuilder private func cell<C: View>(
        _ label: String, _ span: Int, required: Bool = false, mark: String = "必填", owed: Bool = false,
        @ViewBuilder _ content: () -> C
    ) -> some View {
        FormField(label: label, required: required, owed: owed, mark: mark) { content() }
            .gridCellColumns(span)
    }

    @ViewBuilder private func fieldCell(_ v: FactsView, _ f: Field) -> some View {
        let value = model.draft.fields[f.key] ?? ""
        let issue = problem(v, "fields.\(f.key)", current: value, saved: v.profile.fields[f.key] ?? "")
        FormField(label: f.label, required: f.required || f.apply, owed: (f.required || f.apply) && value.isEmpty,
                  mark: f.apply ? "网申必填" : "必填") {
            if let opts = f.options {
                FieldPicker(model.fieldBinding(f.key), options: opts)
            } else {
                TextField(f.placeholder, text: model.fieldBinding(f.key))
                    .textFieldStyle(.paper)
            }
        }
        .fieldInvalid(issue != nil)
        .help(issue ?? "")
    }

    /// 校验挂到具体那一格上，框描成朱。
    ///
    /// 只认 error —— 提醒在底下是灰字，不该把框描红。也只在框里还是被校验的那个值时才描：
    /// 校验跑的是文件，不是草稿，你改过的格子（哪怕还没保存）就不再喊 ——
    /// 否则刚改对的那一格还红着，看着像没改进去。比的是值不是「改没改过」：
    /// 删掉一条经历之后下标会错位，值对得上才说明说的是同一件事
    private func problem(_ v: FactsView, _ path: String, current: String, saved: String) -> String? {
        guard !current.isEmpty, current == saved else { return nil }
        return v.findings.first {
            // 两种写法都有：zod 给 `records.education.0.school`，手写规则给 `records.education[0].school`
            $0.severity == .error
                && ($0.where ?? "").replacingOccurrences(of: "[", with: ".")
                    .replacingOccurrences(of: "]", with: "") == path
        }?.message
    }

    // MARK: 求职偏好

    @ViewBuilder private func rubricSection(_ v: FactsView) -> some View {
        section("求职偏好", note: "用于岗位评分") {
            FormGrid {
                GridRow {
                    cell("求职类型", 3) {
                        // 改的是打分口径，不是一个标签：实习/校招下「工作年限」这一维不适用
                        FieldPicker(model.rubricSeeking, options: ["实习", "校招", "社招"])
                    }
                    cell("最高学历", 3) {
                        // 只有这四档 —— 教育经历那边的「其他」在这里 schema 不收
                        FieldPicker(model.rubricDegree, options: [""] + RubricDraft_degree.allCasesList)
                    }
                    cell("工作年限", 3) {
                        TextField("3", text: model.rubricExpYears)
                            .textFieldStyle(.paper)
                    }
                    // 勾选框自带标签，上面再挂一个「接受远程」就是同一句话说两遍。
                    // 标签位留空、勾选框占一个输入框那么高，是为了让它和同一行的框居中对齐
                    cell(" ", 3) {
                        Toggle(isOn: model.rubricRemote) {
                            Text("接受远程").font(D.body)
                        }
                        .toggleStyle(.paper)
                        .frame(height: D.fieldHeight)
                    }
                }
                GridRow {
                    cell("月薪下限", 3) {
                        TextField("25000", text: model.rubricSalaryFloor)
                            .textFieldStyle(.paper)
                    }
                    cell("月薪目标", 3) {
                        TextField("40000", text: model.rubricSalaryTarget)
                            .textFieldStyle(.paper)
                    }
                    cell("意向城市", 6) {
                        TextField("逗号分隔，例：杭州, 上海", text: model.rubricCities)
                            .textFieldStyle(.paper)
                    }
                }
                // 说明跟着它解释的那一行走，不吊在整段末尾 ——
                // 吊在末尾的说明谁也不知道在说哪一个框
                GridRow {
                    hint("低于下限不得分，达到目标得满分；留空则不参与评分。")
                }
                GridRow {
                    cell("意向职能（逗号分隔，留空不限）", 12) {
                        TextField("backend, sre", text: model.rubricRoles)
                            .textFieldStyle(.paper)
                    }
                }
                GridRow {
                    cell("\(v.domain.skillLabel)（逗号分隔）", 12) {
                        TextField("Go, Kubernetes, PostgreSQL", text: model.rubricStack)
                            .textFieldStyle(.paper)
                    }
                }
                GridRow {
                    hint("与职位要求匹配计分，需使用词表中的写法（共 \(v.stackCatalog.reduce(0) { $0 + $1.items.count }) 项）。")
                }
            }
        }
    }

    // MARK: 实习意向

    /// 存的是默认值，不是答案。
    ///
    /// 「每周来几天」「接不接受调剂」和期望薪资是一类问题：每一家都可能答得不一样，
    /// 所以填表时它们只被高亮提示，永远不代填。这里写下来，是为了你填的时候
    /// 手边有一个自己想好过的数
    @ViewBuilder private func internSection() -> some View {
        section("实习意向", note: "助手填写网申时使用，填写后单独列出供你核对。") {
            FormGrid {
                GridRow {
                    cell("每周可实习天数", 3) {
                        TextField("4", text: model.preferenceBinding("intern_days_per_week"))
                            .textFieldStyle(.paper)
                    }
                    cell("可实习月数", 3) {
                        TextField("6", text: model.preferenceBinding("intern_months"))
                            .textFieldStyle(.paper)
                    }
                    cell("最早到岗", 3) {
                        TextField("2026-07-01", text: model.preferenceBinding("available_from"))
                            .textFieldStyle(.paper)
                    }
                    cell("接受岗位 / 城市调剂", 3) {
                        FieldPicker(model.preferenceBinding("accept_adjustment"),
                                    options: ["", "true", "false"],
                                    titles: ["true": "接受", "false": "不接受"])
                    }
                }
            }
        }
    }

    /// 网格里横跨整行的一句说明
    @ViewBuilder private func hint(_ text: String) -> some View {
        Prose(text: text, font: D.tiny)
            .foregroundStyle(D.faint)
            .gridCellColumns(12)
    }

    // MARK: 经历

    enum RecordKind { case education, employment, certificate, language, award, project }

    @ViewBuilder private func recordsSection(_ title: String, kind: RecordKind) -> some View {
        // **列表长度取自草稿，不是取自读回来的快照。**
        // 以前这里读 `v.profile.records`，于是「加一条」点了不出现（新行只进了草稿），
        // 删除更糟：卡片数不变、草稿少了一行，剩下的卡片整体错位一格 ——
        // 你以为删掉了第一条，实际看到的是第二条的数据顶了上来。
        let rows = model.records(kind)
        section(title, count: rows.count) {
            VStack(alignment: .leading, spacing: D.group) {
                if rows.isEmpty {
                    Text("暂无记录。留空时简历不显示此栏。")
                        .font(D.small).foregroundStyle(D.quiet)
                }
                ForEach(rows.indices, id: \.self) { i in
                    recordCard(kind: kind, index: i)
                    if i < rows.count - 1 { Divider().overlay(D.rule) }
                }
                Button("添加") { model.addRecord(kind) }.controlSize(.small)
            }
        }
    }

    /// 一条经历。
    ///
    /// **每一格都要有标签。** 以前这里只有占位符，而占位符在填上值之后就消失了 ——
    /// 于是一条填好的教育经历是两个日期框，你分不出哪个是入学哪个是毕业。
    /// 这些值会被原样抄进简历和网申表单，抄错的代价不是「不好看」。
    @ViewBuilder private func recordCard(kind: RecordKind, index: Int) -> some View {
        VStack(alignment: .leading, spacing: D.group) {
            // 删除挪到卡片抬头。它以前占着网格最后一列，于是那一行只能凑到 11 列，
            // 右边缘和上下两行差一格 —— 一个按钮把整段的对齐搅了
            HStack {
                Text("第 \(index + 1) 条").font(D.tiny).foregroundStyle(D.faint)
                Spacer()
                Button(role: .destructive) { model.removeRecord(kind, index) } label: {
                    Image(systemName: "trash")
                }
                .buttonStyle(.icon)
                .help("删除")
            }
            FormGrid {
                if kind == .education {
                    GridRow {
                        recordCell(kind, index, "school", "学校全称", "浙江大学", 6, required: true)
                        recordCell(kind, index, "degree", "学历", nil, 3, opts: Self.eduDegrees, required: true)
                        recordCell(kind, index, "major", "专业", "计算机科学与技术", 3, required: true)
                    }
                    GridRow {
                        recordCell(kind, index, "college", "学院 / 院系", "计算机科学与技术学院", 6, apply: true)
                        recordCell(kind, index, "start_at", "入学", "2016-09", 3, required: true)
                        recordCell(kind, index, "end_at", "毕业", "2020-06", 3, apply: true)
                    }
                    GridRow {
                        recordCell(kind, index, "study_mode", "学习形式", nil, 3, opts: ["", "全日制", "非全日制"], apply: true)
                        recordCell(kind, index, "is_statutory", "是否统招", nil, 3, opts: ["", "true", "false"],
                                   titles: ["true": "是", "false": "否"])
                        recordCell(kind, index, "gpa", "GPA", "3.6/4.0", 3)
                        recordCell(kind, index, "rank", "专业排名", "前 10%", 3)
                    }
                    GridRow {
                        recordCell(kind, index, "courses", "主修课程", "数据结构、操作系统、计算机网络", 12)
                    }
                    GridRow {
                        recordCell(kind, index, "research", "研究方向", "研究生填写", 6)
                        recordCell(kind, index, "lab", "实验室", "", 3)
                        recordCell(kind, index, "advisor", "导师", "", 3)
                    }
                    GridRow {
                        recordCell(kind, index, "papers", "论文", "题目、期刊或会议、第几作者", 12, multiline: true)
                    }
                } else if kind == .project {
                    GridRow {
                        recordCell(kind, index, "name", "项目名称", "分布式任务调度系统", 6)
                        recordCell(kind, index, "role", "角色", "核心开发", 3)
                        recordCell(kind, index, "link", "链接", "https://…", 3)
                    }
                    GridRow {
                        recordCell(kind, index, "start_at", "开始", "2024-10", 3)
                        recordCell(kind, index, "end_at", "结束", "进行中可留空", 3)
                    }
                    GridRow {
                        recordCell(kind, index, "description", "项目描述", "网申时原样填写", 12, multiline: true)
                    }
                } else if kind == .certificate {
                    GridRow {
                        recordCell(kind, index, "name", "名称", "软件设计师", 6)
                        recordCell(kind, index, "issuer", "颁发方", "工业和信息化部", 3)
                        recordCell(kind, index, "issued_at", "取得", "2023-05", 3)
                    }
                    GridRow {
                        // 过期证书进不了简历和表单 —— 空着表示长期有效
                        recordCell(kind, index, "expires_at", "有效期至", "长期有效可留空", 3)
                        recordCell(kind, index, "credential_id", "证书编号", "", 3)
                    }
                } else if kind == .language {
                    GridRow {
                        recordCell(kind, index, "language", "语言", "英语", 3)
                        recordCell(kind, index, "exam", "考试", "CET-6", 3)
                        recordCell(kind, index, "score", "分数", "560", 3)
                        recordCell(kind, index, "issued_at", "时间", "2022-12", 3)
                    }
                    GridRow {
                        recordCell(kind, index, "level", "掌握程度", nil, 3, opts: ["", "母语", "精通", "熟练", "良好", "一般"])
                    }
                } else if kind == .award {
                    GridRow {
                        recordCell(kind, index, "name", "名称", "国家奖学金", 6)
                        recordCell(kind, index, "level", "级别", "国家级", 3)
                        recordCell(kind, index, "issuer", "颁发方", "教育部", 3)
                    }
                    GridRow {
                        recordCell(kind, index, "issued_at", "时间", "2022-10", 3)
                    }
                    GridRow {
                        recordCell(kind, index, "description", "描述", "网申时原样填写", 12, multiline: true)
                    }
                } else {
                    // kind 单独列出来：网申表单几乎都把「工作经历」和「实习经历」分成两张表，
                    // 混成一栏的后果很实际
                    GridRow {
                        recordCell(kind, index, "company", "公司全称", "某某科技有限公司", 6)
                        recordCell(kind, index, "title", "职位", "后端开发工程师", 3)
                        recordCell(kind, index, "kind", "性质", nil, 3, opts: ["工作", "实习"])
                    }
                    GridRow {
                        recordCell(kind, index, "department", "部门", "基础架构", 6)
                        recordCell(kind, index, "city", "城市", "杭州", 6)
                    }
                    GridRow {
                        recordCell(kind, index, "start_at", "入职", "2020-07", 3)
                        recordCell(kind, index, "end_at", "离职", "2023-08", 3)
                        recordCell(kind, index, "is_current", "是否在职", nil, 3, opts: ["", "true", "false"],
                                   titles: ["true": "在职", "false": "已离职"])
                    }
                    GridRow {
                        recordCell(kind, index, "description", "工作内容", "网申时原样填写", 12, multiline: true)
                    }
                }
            }
        }
    }

    @ViewBuilder private func recordCell(
        _ kind: RecordKind, _ i: Int, _ key: String, _ label: String,
        _ placeholder: String?, _ span: Int, opts: [String]? = nil, titles: [String: String] = [:],
        multiline: Bool = false, required: Bool = false, apply: Bool = false
    ) -> some View {
        let rows = model.records(kind)
        let current = i < rows.count ? rows[i].text(key) : ""
        let saved = savedRecords(kind)
        let issue = model.facts.flatMap {
            problem($0, "records.\(kind).\(i).\(key)",
                    current: current,
                    saved: i < saved.count ? RecordDraft(original: saved[i]).text(key) : "")
        }
        // 学校、学历、专业、入学是这条经历本身的必填（空着存不下）；学院、毕业、学习形式只是网申要
        cell(label, span, required: required || apply, mark: apply ? "网申必填" : "必填",
             owed: (required || apply) && current.isEmpty) {
            Group {
                if let opts {
                    FieldPicker(model.recordBinding(kind, i, key), options: opts, titles: titles)
                } else if multiline {
                    TextField(placeholder ?? "", text: model.recordBinding(kind, i, key), axis: .vertical)
                        .textFieldStyle(.paper)
                        .lineLimit(3...10)
                } else {
                    TextField(placeholder ?? "", text: model.recordBinding(kind, i, key))
                        .textFieldStyle(.paper)
                }
            }
            .fieldInvalid(issue != nil)
            .help(issue ?? "")
        }
    }

    // MARK: 网申常答

    /// 你写好的回答。助手填网申时按问题对上表单那一格，回答原样填进去
    @ViewBuilder private func answersSection() -> some View {
        let rows = model.draft.answers
        section("网申常答", note: "助手填写网申时按原文使用。", count: rows.count) {
            VStack(alignment: .leading, spacing: D.group) {
                if rows.isEmpty {
                    Text("暂无回答。添加常见问题的回答，例如自我评价、职业规划、期望薪资。")
                        .font(D.small).foregroundStyle(D.quiet)
                }
                ForEach(rows.indices, id: \.self) { i in
                    VStack(alignment: .leading, spacing: D.group) {
                        HStack {
                            Text("第 \(i + 1) 条").font(D.tiny).foregroundStyle(D.faint)
                            Spacer()
                            Button(role: .destructive) { model.removeAnswer(i) } label: {
                                Image(systemName: "trash")
                            }
                            .buttonStyle(.icon)
                            .help("删除")
                        }
                        FormGrid {
                            GridRow {
                                cell("问题", 12) {
                                    TextField("例：自我评价", text: model.answerBinding(i, \.q))
                                        .textFieldStyle(.paper)
                                }
                            }
                            GridRow {
                                cell("回答", 12) {
                                    TextField("例：面议", text: model.answerBinding(i, \.a), axis: .vertical)
                                        .textFieldStyle(.paper)
                                        .lineLimit(2...10)
                                }
                            }
                        }
                    }
                    if i < rows.count - 1 { Divider().overlay(D.rule) }
                }
                Button("添加") { model.addAnswer() }.controlSize(.small)
                // 几家网申都问、又不在别处的题（2026-10-05 腾讯、字节、小鹏）：点一下加上问题，回答自己写
                let asked = Set(rows.map { $0.q.trimmingCharacters(in: .whitespaces) })
                let common = Self.commonQuestions.filter { !asked.contains($0) }
                if !common.isEmpty {
                    HStack(spacing: D.inline) {
                        Text("常见问题").font(D.tiny).foregroundStyle(D.faint)
                        ForEach(common, id: \.self) { q in
                            Button(q) { model.addAnswer(q) }.buttonStyle(.note)
                        }
                    }
                }
            }
        }
    }

    private static let commonQuestions = ["从哪里获知招聘信息", "推荐方式", "内推码", "职业规划", "兴趣爱好", "是否有亲属在本公司任职"]

    /// 读回来的那份（校验跑的就是它），用来判断框里的值是不是被校验的那个
    private func savedRecords(_ kind: RecordKind) -> [[String: JSONValue?]] {
        guard let r = model.facts?.profile.records else { return [] }
        switch kind {
        case .education: return r.education
        case .employment: return r.employment
        case .certificate: return r.certificate
        case .language: return r.language
        case .award: return r.award
        case .project: return r.project
        }
    }

    // MARK: 校验

    @ViewBuilder private func findingsSection(_ v: FactsView) -> some View {
        if !v.findings.isEmpty || !v.fieldRequests.isEmpty {
            section("校验") {
                VStack(alignment: .leading, spacing: D.inline) {
                    ForEach(v.findings.indices, id: \.self) { i in
                        let f = v.findings[i]
                        LedgerRow(dense: true) {
                            StateWord(text: f.severity == .error ? "需修正" : "提示",
                                      owed: f.severity == .error)
                        } content: {
                            VStack(alignment: .leading, spacing: 2) {
                                Prose(text: f.message, font: D.small)
                                if let h = f.hint {
                                    Prose(text: h, font: D.tiny).foregroundStyle(D.faint)
                                }
                            }
                        }
                        Divider().overlay(D.rule)
                    }
                    let pending = v.fieldRequests.filter { $0.status == .pending }
                    if !pending.isEmpty {
                        Prose(text: "网申表单需要但尚未填写的信息：\(pending.map(\.label).joined(separator: "、"))",
                              font: D.small)
                            .foregroundStyle(D.quiet)
                    }
                }
            }
        }
    }

    // MARK: 零件

    /// 一段就是一张卡。
    ///
    /// 之前四段是平铺的，25 个输入框连成一堵墙，视线找不到落脚点 ——
    /// 而这四段本来就是四件事（照抄进表单的 / 决定打分的 / 两段履历）。
    /// 底色沉一档，输入框那块更浅的纸就自己浮出来了（深色下反过来，框凹下去）。
    @ViewBuilder private func section<C: View>(
        _ title: String, note: String? = nil, count: Int? = nil, @ViewBuilder _ content: () -> C
    ) -> some View {
        // 抬头和第一行框之间要比行与行之间宽一档，不然抬头读起来像是第一行的标签
        VStack(alignment: .leading, spacing: D.between - D.inline) {
            VStack(alignment: .leading, spacing: 2) {
                SectionHead(text: title, count: count)
                if let note {
                    Text(note).font(D.tiny).foregroundStyle(D.faint)
                }
            }
            content()
        }
        .padding(D.between - D.inline)
        .frame(maxWidth: .infinity, alignment: .leading)
        // 极淡的底 + 一条发丝边，不用 D.sunken：那一档在浅色下是块实灰，
        // 四张卡铺下来整页发暗，看着像全被禁用了。卡片只需要划出边界，
        // 不需要自己成为页面上最重的东西
        .background(Color.primary.opacity(0.025))
        .clipShape(RoundedRectangle(cornerRadius: 6))
        .overlay(RoundedRectangle(cornerRadius: 6).stroke(D.rule))
    }
}

extension RubricDraft_degree {
    /// 生成的枚举没有 CaseIterable（生成器不加协议，免得和 core 的改动打架），
    /// 这里补一份给下拉框用
    static let allCasesList = ["大专", "本科", "硕士", "博士"]
}
