import AppKit
import SwiftUI

/// Chapter & Verse macOS 外壳。
///
/// 这一层只做三件事：把 sidecar 拉起来、把返回的数据画出来、把外壳能力交回去。
/// 领域逻辑一行都不在这里 —— 它在 `apps/sidecar/`，和 Electron 外壳共用同一份。
@MainActor
final class AppModel: ObservableObject {
    @Published var status = "正在启动…"
    @Published var context: AppContext?
    @Published var today: TodaySummary?
    @Published var jobs: [JobRow] = []
    /// 岗位池和两栏上的数，按全库数。`jobs` 只是前 200 个，拿它数会漏掉排在后面的（刚采来、没评分的）
    @Published var jobCounts: JobCounts?
    /// 岗位池当前那一栏按公司分的堆。分组在 core 里算（排序规则只该有一处实现），外壳只负责展开收起
    @Published var jobGroups: [JobGroup] = []
    /// 岗位池的两栏：网申（官网、飞书招聘、贴进来的）和 BOSS。按挂牌分，同一个岗位两边都挂着就两栏都有。
    /// 以前是「按公司 / 按渠道」两种分法 —— 实际上渠道就是这两类，而两类的「怎么来、怎么投」完全不同：
    /// 网申靠订阅官网、填表投；BOSS 靠内置浏览器采、在页面里打招呼
    @Published var poolSource: JobFilter_source = .portal {
        didSet { if oldValue != poolSource { Task { await loadGroups() } } }
    }
    /// 岗位池右边放浏览器还是岗位详情。浏览器不再单独占一个面板（2026-10-04 用户要求）：
    /// 它在岗位池右边，两栏都有 —— 网申在官网上填表，BOSS 采集时看它翻哪一页、投递时在里面打招呼。
    ///
    /// 开浏览器时把左边的目录收起来，排成「岗位池 | 网页 | 这个岗位的详情」三栏（用户要求）：
    /// 网页要宽，而目录在那时候用不上。换回详情时再放出来 —— 只放我们收的那一次，你自己收的不动
    @Published var poolBrowser = false {
        didSet {
            guard oldValue != poolBrowser else { return }
            if poolBrowser {
                if !sidebarCollapsed { sidebarCollapsed = true; navFoldedForBrowser = true }
            } else if navFoldedForBrowser {
                sidebarCollapsed = false
                navFoldedForBrowser = false
            }
        }
    }
    private var navFoldedForBrowser = false
    /// 收起来的那几堆。默认全展开 —— 一进来就看见岗位，而不是看见一排文件夹
    @Published var collapsed: Set<String> = []
    /// 岗位池的「管理」模式：每行前面出一个勾，底下一条「删除选中的」。平时不出 —— 每行多一个框，
    /// 而一天里删东西的时候远少于看岗位的时候
    @Published var poolManaging = false {
        didSet { if !poolManaging { poolChecked = [] } }
    }
    @Published var poolChecked: Set<String> = []
    @Published var sources: [SourceRow] = []
    /// 采集目标：招聘类型和城市（rubric 里那两项）、关键词、自动采集的节奏
    @Published var collectTarget: CollectTargetView?
    /// 最近一次自动采集说了什么。自动跑的东西不弹窗，但不能悄悄发生
    @Published var autoNote: String?
    var autoTask: Task<Void, Never>?
    @Published var detail: JobDetail?
    @Published var claims: [ClaimRow] = []
    @Published var claimStats: ClaimStats?
    /// 训练在 2026-09-30 之前自动改过的账本记录，等人逐条复核
    @Published var autoEdits: [AutoEditRow] = []
    @Published var facts: FactsView?
    @Published var draft = FactsDraft()
    @Published var factsDirty = false
    @Published var templates: [ResumeTemplate] = []
    @Published var latexProbe: LatexProbe?
    // 模板预览（TemplatesEditing.swift）。键是「内容来源:模板」，排出来一张填一张
    @Published var templatePreviews: [String: TemplatePreview] = [:]
    @Published var previewSource: TemplatesPreviewArg1 = .sample
    /// 「我的内容」排不了的原因。那不是某一套模板的事，只说一次
    @Published var previewProblem: String?
    /// 生成用哪一套（空串 = 默认）。放这里不放面板：导入完、点开大图之后都要能把它选上
    @Published var resumeTemplate = ""
    var previewTask: Task<Void, Never>?
    @Published var versions: [ResumeVersionRow] = []
    @Published var lastResume: GenerateForJobResult?
    /// BOSS 在线简历文案。和 lastResume 分开放：那一份按岗位出，这一份给所有 HR 看
    @Published var bossCopy: BossCopy?
    @Published var repos: [RepoStatus] = []
    @Published var ghStatus: GhStatus?
    @Published var ghRepos: [GhRepo] = []
    @Published var scan: ScanView?
    @Published var propose: ProposeView?
    @Published var pipeline: [PipelineRow] = []
    @Published var queue: [QueuedJob] = []
    @Published var upcoming: [ScheduleRow] = []
    @Published var timeline: [TimelineEntry] = []
    @Published var snapshot: AppSnapshot?
    @Published var eventTypes: [String] = []
    @Published var newEventType = ""
    @Published var settings: SettingsView?
    @Published var mailStatus: MailStatus?
    @Published var connTest: ConnectionTest?
    @Published var backupPicked: String?
    // 接入点编辑草稿
    @Published var pEditingId = ""
    @Published var pLabel = ""
    @Published var pProtocol = "openai"
    @Published var pBaseUrl = ""
    @Published var pModel = ""
    /// 用户声明的本机引擎身份。空串 = 没声明，那样回环地址也只到 public
    @Published var pLocalEngine = ""
    /// 你允许这个云端接入点处理私有内容。抬到 private，抬不到 nda
    @Published var pAcceptsPrivate = false
    /// 你允许把面试录音发给这个接入点转写。和上面那个是两个决定：录音里有对方的声音
    @Published var pAcceptsRecordings = false
    @Published var pAudioModel = ""
    @Published var review: RubricReview?
    @Published var sessions: [SessionRow] = []
    @Published var session: SessionRow?
    @Published var turns: [TurnRow] = []
    @Published var mockPlan: MockPlan?
    /// 按哪一版备战包出题。nil = 按当前岗位与采用中的简历
    @Published var mockPrepPackId: String?
    /// 打开着的备战包（sheet）。nil = 没开
    @Published var prepPack: PrepPackView?
    /// 那次投递的全部版本，sheet 里切版本用
    @Published var prepVersions: [PrepPackRow] = []
    /// 投递管线里展开的那一条最新的备战包
    @Published var applyPrep: PrepPackView?
    /// 模拟面试页选中的岗位最新的备战包
    @Published var jobPrep: PrepPackRow?
    /// 让别的面板把人带去某个面板（备战包里「按这个包出一套题」要切到模拟面试）
    @Published var jumpTo: Panel?
    /// 主窗口左边的目录收起了没有。浏览器面板的工具条和 ⌃⌘S 都改它
    @Published var sidebarCollapsed = false
    @Published var lastEffects: [ReverseEdgeEffect] = []
    /// 这一题写到一半的答案。和接入点草稿、事件类型一样放在这里 ——
    /// 听写要往里追加文字，而面板里的 @State 外面够不着
    @Published var mockAnswer = ""
    /// 他正在想下一问（打字模式）。单独一个标记而不是复用 `busy` —— `busy` 会禁掉一整片按钮，
    /// 而这半秒里「停」和「开口说」恰恰必须还能点
    @Published var thinking = false
    /// 追不下去的原因（追满了 / 没问出像样的 / 本机模型没起来）。
    /// 这三种都不是故障，是「该你给个自评了」，所以不走红色的 failure
    @Published var followUpNote: String?
    /// 模拟面试的声音和对话（MockVoice.swift）。音频不落盘，进库的只有文字
    lazy var voice = MockVoice(model: self)
    /// 这一场停在「逐块过一遍」上：对话模式下点了结束，或者说完了收尾那句
    @Published var mockWrapUp = false

    /// 还没回答的那一问。计划里的题和追问在这里没有区别 —— 都是等你开口的一轮
    var pendingTurn: TurnRow? { turns.first { $0.answer == nil } }

    /// 这一问所在的「块」：根问题 + 它的全部追问，按顺序。
    /// 复盘和自评的单位是块不是轮 —— 拆开一条条看的时候，每一句听着都答得挺好
    func block(of turn: TurnRow) -> [TurnRow] {
        let root = turn.parentTurnId ?? turn.id
        return turns
            .filter { $0.id == root || $0.parentTurnId == root }
            .sorted { $0.seq < $1.seq }
    }

    // 练习 / 题库 / 学习路线。
    // 队列叫 practiceItems 而不是 queue —— queue 已经是「待投队列」了，
    // 两个都是「排着队等我处理的东西」，撞名一次就会改错地方
    @Published var practiceKind: PracticeQuery_kind = .concept
    @Published var practiceBoard: PracticeBoard?
    @Published var practiceItems: [PracticeItem]?
    @Published var practiceLabel = ""
    @Published var practiceIdx = 0
    /// 只对算法题计时。八股题想久一点不等于答得差，给它挂个秒表
    /// 只会制造一种「快 = 好」的错觉
    @Published var practiceSeconds = 0
    @Published var lastAttempt: AttemptResult?
    @Published var due: [DueQuestion]?
    @Published var dueIdx = 0
    @Published var drillBoard: DrillBoard?
    @Published var drillClaims: [ClaimDrillStat] = []
    @Published var lastDrill: String?
    @Published var tracks: [TrackView]?
    // 知识库与每日练习（DESIGN §9.7，2026-10-04）。动作在 KbEditing.swift
    @Published var kb: KbOverview?
    /// 知识库面板里正在看的那一样。放在 model 上而不是面板的 @State：
    /// 练习面板上点「出自知识库『X』」要能把它切过去
    @Published var kbFocus: KbFocus = .overview {
        // 记下从哪来：顶上的「‹ 返回」回到上一样，不是一律回总览 —— 从一页的链接跳到另一页，返回该回那一页
        didSet {
            guard !kbGoingBack, oldValue != kbFocus else { return }
            kbBack.append(oldValue)
            if kbBack.count > 50 { kbBack.removeFirst() }
        }
    }
    var kbBack: [KbFocus] = []
    var kbGoingBack = false
    @Published var kbPage: KbPageView?
    @Published var kbRaw: KbRawView?
    /// 根上的规则 / 目录 / 日志文件（文件树上点开的）
    @Published var kbMeta: KbMetaView?
    /// 文件树上展开着的文件夹。nil = 还没动过，按默认（页面那一支展开、资料收着）
    @Published var kbOpenDirs: Set<String>?
    /// 「这一步现在走不走得通」，按任务记。点之前就要能说缺什么
    @Published var gates: [String: ModelGate] = [:]
    @Published var daily: DailySet?
    /// 题源：知识库里哪些文件夹出题、各归哪一块（练习面板的「题源」一栏）
    @Published var practiceSources: PracticeSources?
    /// 从别的面板跳进练习的某一栏（知识库总览「题源」、生成题目之后回今日练习）。练习面板读到就清掉
    @Published var practiceTabRequest: PracticePanel.Tab?
    @Published var quiz: KbQuizResult?
    @Published var digest: DailyDigest?
    @Published var guards: [GuardRow] = []
    // 采集助手（plan S5.6）。动作和视图在 CollectAgent.swift
    /// 这一轮（跑着的或刚停的）。外壳一步一调：每一步回来都画一遍，人随时能停
    @Published var agent: AgentRunView?
    /// 浏览器右栏显示助手的进度还是「这一页」。助手跑起来时默认看进度
    @Published var agentPane = true
    var agentLoop: Task<Void, Never>?
    /// 给公司名找招聘官网的那一轮（官网订阅里点「让助手找」）。找到了摆回订阅表，订阅仍由人点
    @Published var siteFind: FindSiteView?
    var siteFindLoop: Task<Void, Never>?
    /// 网申助手的那一轮（浏览器侧栏「网申表」里点「助手填写」）。动作和视图在 FormAgent.swift
    @Published var formAgent: FormAgentView?
    var formAgentLoop: Task<Void, Never>?
    /// 自动投递（AutoApply.swift）：待投队列这一轮
    @Published var autoApply: AutoApplyView?
    var autoApplyLoop: Task<Void, Never>?
    /// 事实库还没建起来。**这是首次启动的正常状态，不是故障** ——
    /// 打包后的应用没有命令行，所以「缺了就补一份」必须能在界面里发生
    @Published var needsSetup = false
    // 面经：打开的那一场、这一场里哪几轮收进练习了、录音存档
    @Published var reviewId: String?
    @Published var absorbed: [IvAbsorbedResultItem] = []
    @Published var writeup: SavedWriteup?
    @Published var recordings: [RecordingRow] = []
    /// 本机转写引擎的状态。以前只有点了转写、失败了才知道装没装
    @Published var recEngine: EngineStatus?
    /// 系统转写模型正在下。可能要几分钟，单独一个标志，不占着 busy 让别的按钮都灰掉
    @Published var installingModel = false
    @Published var transcript: SavedTranscript?
    var practiceTimer: Task<Void, Never>?
    /// 生成简历要跑模板、可能还要调模型和排 PDF，不是一瞬间的事。
    /// 不挡住按钮的话，人会连点，然后拿到两个版本
    @Published var busy = false
    /// 写操作的回执。账本类操作要让人看见「确实写进去了」，不能静默成功
    @Published var toast: String?
    @Published var failure: String?

    let client = SidecarClient(host: MacHost()) { line in
        FileHandle.standardError.write((line + "\n").data(using: .utf8)!)
    }

    private static func repoRoot() -> URL {
        if let p = ProcessInfo.processInfo.environment["CV_REPO"] {
            return URL(fileURLWithPath: p)
        }
        // .build/debug/ChapterVerse → apps/macos → 仓库根。
        //
        // `absoluteURL` 不能省。argv[0] 常常是相对路径（文档里就是
        // `./.build/debug/ChapterVerse` 这么跑的），这时 URL 会一直带着一个 base，
        // 往上退五层退的只是 relativePath —— 打印出来的 `path` 看着完全正确，
        // 但 Process 启动子进程时用的是那段相对路径，于是它跑到工作目录下
        // 去找 tsx，报一句「找不到 tsx」，而 FileManager 查同一个 URL 却说存在
        return URL(fileURLWithPath: CommandLine.arguments[0]).absoluteURL.standardized
            .deletingLastPathComponent()   // debug
            .deletingLastPathComponent()   // .build
            .deletingLastPathComponent()   // apps/macos
            .deletingLastPathComponent()   // apps
            .deletingLastPathComponent()
    }

    /// 怎么把 sidecar 起起来。两种布局，差别只在这个结构体里。
    struct Launch {
        let node: URL
        let script: URL
        /// core 找 `<cwd>/data`，所以工作目录决定你看到哪个库。
        /// 开发期钉在仓库根；打包后钉在家目录（那儿不会有 data/，
        /// 于是落到指针文件或 ~/.assit-interview/data —— 这是确定的）
        let cwd: URL
        var env: [String: String] = [:]
        let packaged: Bool
    }

    /// 打包后的布局：`Resources/sidecar/sidecar.js` 在，就按 .app 跑。
    ///
    /// 裸二进制（`swift build` 出来那个）的 `Bundle.main.resourceURL` 指向
    /// 可执行文件所在目录，那里没有这个文件，所以同一个判断对两边都成立
    static func launchPlan() -> Launch? {
        // 本机转写的小工具（cv-transcribe）和外壳的可执行文件放在一起 —— .app 里是 Contents/MacOS，
        // 开发期是 .build/debug，两种布局同一个判断。告诉 core 它在哪，core 才能像调 whisper 一样调它
        var transcribe: [String: String] = [:]
        if let tool = Bundle.main.executableURL?.absoluteURL.deletingLastPathComponent()
            .appendingPathComponent("cv-transcribe"),
           FileManager.default.isExecutableFile(atPath: tool.path) {
            transcribe["ASSIT_TRANSCRIBE_BIN"] = tool.path
        }
        if let res = Bundle.main.resourceURL {
            let script = res.appendingPathComponent("sidecar/sidecar.js")
            let node = res.appendingPathComponent("node")
            if FileManager.default.fileExists(atPath: script.path),
               FileManager.default.fileExists(atPath: node.path) {
                return Launch(
                    node: node, script: script,
                    cwd: FileManager.default.homeDirectoryForCurrentUser,
                    env: [
                        "ASSIT_SQLITE_NATIVE_BINDING":
                            res.appendingPathComponent("sidecar/better_sqlite3.node").path,
                        "ASSIT_REGISTRY_DIR":
                            res.appendingPathComponent("vendor/employer-registry").path,
                    ].merging(transcribe) { a, _ in a },
                    packaged: true)
            }
        }
        let root = repoRoot()
        let tsx = root.appendingPathComponent("node_modules/.bin/tsx")
        guard FileManager.default.fileExists(atPath: tsx.path) else { return nil }
        // 开发期直接用 tsx 跑 TS 源码，和 tests/sidecar.test.ts 里一样
        return Launch(
            node: tsx,
            script: root.appendingPathComponent("apps/sidecar/src/index.ts"),
            cwd: root, env: transcribe, packaged: false)
    }

    func boot() async {
        // sidecar 开页采集时，内置浏览器的窗口要自己出来（DESIGN §4.2 ⑤）
        BrowserPanel.install(self)
        guard let plan = Self.launchPlan() else {
            failure = "找不到 tsx，先在仓库根跑一次 pnpm install"
            return
        }
        // 起不来的时候最想知道的是「它到底去哪儿找的」。这行走 stderr，
        // 不进界面 —— 界面上不出现文件系统路径
        FileHandle.standardError.write(
            "[shell] \(plan.packaged ? "packaged" : "dev") script=\(plan.script.path)\n"
                .data(using: .utf8)!)
        do {
            let ready = try await client.start(
                node: plan.node, script: plan.script,
                dataDir: ProcessInfo.processInfo.environment["ASSIT_DATA_DIR"],
                cwd: plan.cwd, extraEnv: plan.env)
            status = "已连接 · pid \(ready.pid)"
            // 先问一句上下文再决定做什么。`app:context` 是唯一一个
            // 事实库不存在也不会抛的通道 —— 它把「没有」当成一个可报告的状态，
            // 而 reload() 里的其余调用会直接抛。全新的机器上那等于开都开不起来
            let ctx = try await client.appContext()
            context = ctx
            if ctx.rubricVersion == nil {
                needsSetup = true
                return
            }
            try await reload()
            startAutoCollect()
        } catch {
            // 原始 NSError 带着它真正找的那个路径。localizedDescription 只说
            // 「找不到 tsx」，而 tsx 明明在 —— 差别全在 userInfo 里
            let e = error as NSError
            FileHandle.standardError.write(
                "[shell] boot failed: \(e.domain) \(e.code) \(e.userInfo)\n".data(using: .utf8)!)
            failure = error.localizedDescription
        }
    }

    func reload() async throws {
        context = try await client.appContext()
        today = try await client.todayGet(nil)
        jobs = try await client.jobsQuery(JobFilter(limit: 200))
        jobCounts = try await client.jobsCounts()
        // 两栏底下那一行要看源：订阅了几家官网、BOSS 那个源能不能跑
        sources = try await client.sourcesList()
        jobGroups = try await client.jobsGrouped(JobFilter(limit: 200, source: poolSource), .company)
        claims = try await client.claimsList()
        claimStats = try await client.claimsStats()
        autoEdits = try await client.claimsAutoEdits()
        let f = try await client.factsRead()
        facts = f
        // 有未保存的改动时不要把草稿冲掉 —— 别的操作触发的一次重读
        // 不该让人正在填的表单回到起点
        if !factsDirty { adoptFacts(f) }
        templates = try await client.templatesList()
        latexProbe = try await client.templatesLatexProbe()
        versions = try await client.resumeVersions(nil)
        repos = try await client.reposList()
        ghStatus = try await client.reposGhStatus()
        await loadApply()
        await loadSettings()
        await loadSessions()
        // 知识库和今日一组在前：它们顺带同步出题索引，大纲上「知识库 N 篇」读的是那份索引
        await loadKb()
        await loadDaily()
        await loadPractice()
        await loadDrill()
        await loadTracks()
        await loadGuards()
    }

    /// 生成一版简历。
    ///
    /// PDF 是外壳排的 —— sidecar 会反过来调 `host:pdf`（见 WebPdf.swift）。
    /// 所以这条路径同时验三样：领域逻辑、反向调用、WebKit 的分页。
    func generateResume(mode: String, rewrite: Bool, template: String?, jdText: String?) async {
        busy = true
        defer { busy = false }
        do {
            let r = try await client.resumeGenerate(.init(
                jobId: detail?.jobId,
                jdText: jdText,
                mode: ResumeGenerateArg0_mode(rawValue: mode),
                rewrite: rewrite,
                template: template))
            lastResume = r
            versions = try await client.resumeVersions(nil)
            // HTML 出来了不代表 PDF 出来了，回执要分开说
            toast = r.pdfPath != nil
                ? "已生成 PDF（\(r.templateUsed)）"
                : "PDF 生成失败，已生成网页版：\(r.pdfError ?? "原因未知")"
        } catch {
            failure = error.localizedDescription
        }
    }

    /// BOSS 在线简历文案。不按岗位出 —— 选中的岗位只拿来给关键词排序，
    /// 不改变选哪些主张；不调模型，所以点多少次都是同一份
    func makeBossCopy() async {
        busy = true
        defer { busy = false }
        do {
            bossCopy = try await client.bossCopy(.init(jobId: detail?.jobId))
        } catch {
            failure = error.localizedDescription
        }
    }

    func adopt(_ id: String) async {
        do {
            _ = try await client.resumeAdopt(id)
            versions = try await client.resumeVersions(nil)
            toast = "已设为当前版本"
        } catch { failure = error.localizedDescription }
    }

    func unadopt(_ id: String) async {
        do {
            _ = try await client.resumeUnadopt(id)
            versions = try await client.resumeVersions(nil)
            toast = "已取消当前版本"
        } catch { failure = error.localizedDescription }
    }

    /// 用系统默认程序打开。
    ///
    /// `resume:open` 在协议里属于 SHELL_ONLY —— sidecar 没有实现它，发过去只会被拒。
    /// 这类零领域逻辑的通道由外壳自己接：Electron 用 shell.openPath，这里用 NSWorkspace
    nonisolated func openFile(_ path: String) {
        NSWorkspace.shared.open(URL(fileURLWithPath: path))
    }

    /// 粘贴一份 JD 入库。
    ///
    /// 这是把岗位弄进来的最短路径，也是唯一不依赖采集器的那条 ——
    /// 采集要借浏览器会话、要限频、遇风控即停，而贴一份 JD 什么都不需要。
    func pasteJob(_ jdText: String) async {
        do {
            let r = try await client.jobsPaste(.init(jdText: jdText))
            try await reload()
            toast = "已加入岗位池（\(r.outcome)）"
        } catch {
            failure = error.localizedDescription
        }
    }

    /// 忽略一个岗位。
    ///
    /// **原因是枚举，不是自由文本。** 消费方是「口径复盘」里的
    /// `reasonClusters`，它按原因分组 —— 自由文本会聚成 N 个只有一条的簇，
    /// 「你最常因为什么放弃一个岗位」就永远答不出来，而那是记这份数据
    /// 唯一的理由。个案细节写备注，不要拼进原因里。
    func ignoreJob(_ jobId: String, reason: JobsIgnoreArg1, note: String) async {
        do {
            _ = try await client.jobsIgnore(jobId, reason, nil, note.isEmpty ? nil : note)
            try await reload()
            toast = "已忽略"
        } catch { failure = error.localizedDescription }
    }

    func unignoreJob(_ jobId: String) async {
        do {
            _ = try await client.jobsUnignore(jobId)
            try await reload()
        } catch { failure = error.localizedDescription }
    }

    /// 口径复盘：你的打分规则和真实偏好差在哪。
    ///
    /// 只给事实，不自动改 rubric —— 偏好会变，自动调参会把
    /// 「这周心情不好多忽略了几个」固化成规则。
    func loadReview() async {
        do { review = try await client.jobsReview(.init()) }
        catch { failure = error.localizedDescription }
    }

    // MARK: 采集源

    func loadSources() async {
        do { sources = try await client.sourcesList() }
        catch { failure = error.localizedDescription }
    }

    /// 存一个源。**成功才关窗** —— 填错了要停在原地看见错在哪，
    /// 而不是窗关掉、列表没变、你以为存上了
    func saveSource(_ d: SourceDraft) async -> Bool {
        failure = nil
        do { sources = try await client.sourcesSave(d); return true }
        catch { failure = error.localizedDescription; return false }
    }

    func removeSource(_ id: String) async {
        do { sources = try await client.sourcesRemove(id) }
        catch { failure = error.localizedDescription }
    }

    func enableSource(_ id: String, _ on: Bool) async {
        do { sources = try await client.sourcesEnable(id, on) }
        catch { failure = error.localizedDescription }
    }

    /// 换栏只重算分堆，不重拉别的
    func loadGroups() async {
        do { jobGroups = try await client.jobsGrouped(JobFilter(limit: 200, source: poolSource), .company) }
        catch { failure = error.localizedDescription }
    }

    /// 账本写操作统一从这里过：写完立刻重读。
    ///
    /// 不在本地改一份内存状态了事 —— 改 claim 状态会连带写文件和事件，
    /// 真实结果只有重读才知道（`setClaimField` 有可能因为真源文件缺失而拒绝）。
    private func write(_ label: String, _ op: () async throws -> Void) async {
        do {
            try await op()
            try await reload()
            toast = label
        } catch {
            failure = error.localizedDescription
        }
    }

    func setStatus(_ id: String, _ status: String, _ note: String) async {
        await write("已改为「\(status)」") {
            _ = try await client.claimsSetStatus(id, status, note.isEmpty ? nil : note)
        }
    }

    /// 人对准备度的补偿事件。只动准备度，账本一个字不动；理由必填（core 也会挡）
    func reviseReadiness(_ id: String, _ readiness: ClaimsReviseReadinessArg1, _ note: String) async {
        await write(readiness == .solid ? "已标记为掌握" : "已标记为待加强") {
            _ = try await client.claimsReviseReadiness(id, readiness, note)
        }
    }

    /// 复核清单里的「降责任等级」：改账本（唯一的写路径，理由必填），
    /// 再记一条准备度的人工事件把「待复核」清掉 —— 改账本和改准备度是两件事，
    /// set-level 只管前者。准备度仍记为没讲清：改了账本不等于讲得清了
    func resolveReviewByLevel(_ id: String, _ level: ClaimsSetLevelArg1, _ note: String) async {
        await write("参与程度已改为「\(level.rawValue)」") {
            _ = try await client.claimsSetLevel(id, level, note)
            _ = try await client.claimsReviseReadiness(id, .failed, "核对后修改了参与程度：\(note)")
        }
    }

    /// 复核清单里的「转待确认」：同上，改的是核实状态
    func resolveReviewByStatus(_ id: String, _ note: String) async {
        await write("已改为待确认") {
            _ = try await client.claimsSetStatus(id, "待确认", note)
            _ = try await client.claimsReviseReadiness(id, .failed, "复核后转待确认：\(note)")
        }
    }

    /// 复核一条训练当年自动改过的记录。撤销 = 追加补偿事件，不删旧的
    func reviewAutoEdit(_ eventId: Double, _ decision: ClaimsReviewAutoEditArg1, _ note: String) async {
        await write(decision == .reverted ? "已撤销该修改" : "已保留该修改") {
            _ = try await client.claimsReviewAutoEdit(eventId, decision, note)
        }
    }

    func setWording(_ id: String, _ wording: String) async {
        await write("措辞已保存") { _ = try await client.claimsSetWording(id, wording) }
    }

    func undo(_ eventId: Double) async {
        await write("已撤销") { _ = try await client.claimsUndo(eventId, nil) }
    }

    func open(_ jobId: String) async {
        do { detail = try await client.jobsDetail(jobId) } catch { failure = error.localizedDescription }
    }
}

enum Panel: String, CaseIterable, Identifiable {
    case today, jobs, apply, claims, facts, resume, repos, practice, kb, mock, review, settings
    var id: String { rawValue }
    var title: String {
        switch self {
        case .today: return "今日"
        case .jobs: return "岗位池"
        case .claims: return "经历要点"
        case .facts: return "个人资料"
        case .resume: return "简历"
        case .repos: return "代码仓库"
        case .apply: return "投递进度"
        case .settings: return "设置"
        case .mock: return "模拟面试"
        case .practice: return "练习"
        case .kb: return "知识库"
        case .review: return "面试复盘"
        }
    }
    var icon: String {
        switch self {
        case .today: return "sun.horizon"
        case .jobs: return "tray.full"
        case .claims: return "checkmark.seal"
        case .facts: return "person.text.rectangle"
        case .resume: return "doc.richtext"
        case .repos: return "folder.badge.gearshape"
        case .apply: return "paperplane"
        case .settings: return "gearshape"
        case .mock: return "mic"
        case .practice: return "square.stack.3d.up"
        case .kb: return "books.vertical"
        case .review: return "text.book.closed"
        }
    }
}

struct ContentView: View {
    @ObservedObject var model: AppModel
    /// 截图模式下预先选中一行 —— 不选的话详情面板永远是那句占位文案，
    /// 而第三个面板恰恰是最该看一眼的
    @State private var selected: String?
    @State private var panel: Panel

    // 默认落在今日：它是每天的入口，回答「今天该干什么」
    init(model: AppModel, preselect: String? = nil, panel: Panel = .today) {
        self.model = model
        _selected = State(initialValue: preselect)
        _panel = State(initialValue: panel)
    }

    var body: some View {
        // 这里**不**挂 `.task { boot() }`：入口那边已经 await 过了。
        // 两处都调会起两个 sidecar，而 sidecar 是唯一开库的进程
        Group {
            if model.needsSetup { SetupView(model: model) } else { main }
        }
    }

    private var main: some View {
        // 侧栏可折叠（⌃⌘S，浏览器工具条上也有一颗）：网页要宽，220 的目录在那时候是奢侈品
        let columns = Binding<NavigationSplitViewVisibility>(
            get: { model.sidebarCollapsed ? .detailOnly : .all },
            set: { model.sidebarCollapsed = ($0 == .detailOnly) })
        return NavigationSplitView(columnVisibility: columns) {
            SidebarView(model: model, panel: $panel).frame(minWidth: SidebarView.width)
        } detail: {
            switch panel {
            case .today: TodayPanel(model: model, panel: $panel)
            case .jobs: JobsPanel(model: model, selected: $selected)
            case .claims: ClaimsPanel(model: model)
            case .facts: FactsPanel(model: model)
            case .resume: ResumePanel(model: model)
            case .repos: ReposPanel(model: model)
            case .apply: ApplyPanel(model: model)
            case .settings: SettingsPanel(model: model)
            case .practice: PracticePanel(model: model)
            case .kb: KbPanel(model: model)
            case .mock: MockPanel(model: model)
            case .review: ReviewPanel(model: model)
            }
        }
        .onChange(of: selected) { id in
            guard let id else { return }
            Task { await model.open(id) }
        }
        .onChange(of: model.jumpTo) { p in
            guard let p else { return }
            panel = p
            model.jumpTo = nil
        }
        // 视图出现之前就有人要求跳转（sidecar 开页、自检）：onChange 不管初值，这里补上
        .onAppear {
            if let p = model.jumpTo {
                panel = p
                model.jumpTo = nil
            }
        }
        // 备战包从三个面板都能打开，所以 sheet 挂在这一层
        .paperSheet(item: $model.prepPack) { v in PrepSheet(model: model, view: v) }
    }
}

/// 首次启动：事实库还不存在。
///
/// 这一屏存在的理由是**打包后的应用没有命令行**。以前这种情况下
/// 界面直接死在启动，还让你去跑一条你手上根本没有的命令 ——
/// 对着一台刚装好的机器，那等于这个应用打不开。
///
/// 只补缺的，绝不覆盖已有文件：事实库是手写的，它是这个系统里最贵的东西。
struct SetupView: View {
    @ObservedObject var model: AppModel

    var body: some View {
        VStack(alignment: .leading, spacing: D.between) {
            VStack(alignment: .leading, spacing: D.group) {
                Wordmark()
                PanelHeader(title: "开始使用", summary: "先创建个人资料。")
            }

            Prose(text: "将创建一套初始资料：基本信息、一条示例经历、岗位来源和评分规则。已有的文件不会被覆盖。")

            // 为什么是事实库排在最前面：这个工具的差异化在证据，不在让模型改简历
            Prose(text: "创建后，把示例经历换成你自己的。简历里的每一句都来自这些经历。",
                  font: D.small).foregroundStyle(D.quiet)

            if let f = model.failure {
                Prose(text: f, font: D.small).foregroundStyle(D.vermilion)
            }

            Button(model.busy ? "正在创建…" : "创建个人资料") {
                Task { await model.scaffoldFacts() }
            }
            .buttonStyle(.ink).disabled(model.busy)
        }
        .panelSurface()
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .background(D.paper)
    }
}

/// 侧栏：今日汇总 + 岗位池。
/// 单独成一个视图不是为了整洁 —— 截图模式要用同样这块内容，
/// 但不能用 NavigationSplitView 装（ImageRenderer 渲不出它，只给一张占位图）
struct SidebarView: View {
    /// 目录的宽度。开浏览器时岗位池那一列收成同样宽（用户要求「和主页面左栏一致」）
    static let width: CGFloat = 220

    @ObservedObject var model: AppModel
    @Binding var panel: Panel

    /// 今日那一行上的数字：真正要你动手的事有几件。
    /// 「新增了 30 个岗位」不算 —— 那是结果，不是待办
    private var alerts: Int {
        guard let t = model.today else { return 0 }
        return t.brokenSources.count + (t.unscored > 0 ? 1 : 0)
            + model.pipeline.reduce(0) { $0 + Int($1.unconfirmedEvents) }
            + model.guards.filter { $0.locked || ($0.firstRunPending && $0.firstRunAttempts > 0) }.count
    }

    var body: some View {
        List(selection: $panel) {
            Section {
                // 今日不属于任何一段：它是每天的入口，不是某个阶段里的一步
                row(.today, count: nil, owed: alerts)
                if let t = model.today {
                    // 不是图表，是「今天还欠什么」。欠的才上朱。
                    // 以前是两个 28 号的大数字独占一段，比面板标题还抢眼 ——
                    // 侧栏是目录，目录里不该有全屏最大的字
                    HStack(alignment: .firstTextBaseline, spacing: D.group) {
                        digest(Int(t.newToday), "新增")
                        digest(Int(t.unscored), "待评分", owed: true)
                        if !t.brokenSources.isEmpty {
                            digest(t.brokenSources.count, "来源异常", owed: true)
                        }
                    }
                    .padding(.leading, 28).padding(.bottom, 2)
                }
            }
            // 分组照文档的分法：按你在哪个阶段用它，不按功能相似度
            Section("投递") {
                // 内置浏览器不单独占一行（2026-10-04）：它收在岗位池 BOSS 那一栏里
                row(.jobs, count: model.poolTotal)
                row(.apply, count: model.pipeline.count,
                    owed: model.pipeline.reduce(0) { $0 + Int($1.unconfirmedEvents) })
                row(.facts, count: nil)
                row(.repos, count: model.repos.count,
                    owed: model.repos.filter { $0.authors.isEmpty || !$0.exists }.count)
                row(.claims, count: model.claims.count,
                    owed: model.claims.filter { $0.status == "待确认" }.count)
                row(.resume, count: model.versions.count)
            }
            Section("面试") {
                // 「今天该复习」收在练习里面，不单独开一行 —— 它和练习问的是
                // 同一个问题（这道题我还要不要再练），只是一个由排期说了算、
                // 一个由你自己挑。分成两行的下场是同一批题在两处露面，
                // 而你得先想清楚今天该点哪一个
                row(.practice, count: model.practiceBoard.map { Int($0.total) },
                    owed: Int(model.drillBoard?.dueNow ?? 0))
                // 知识库是练习的素材，不是另一种练习：所以排在练习后面、模拟面试前面。
                // 它是你自己在本地维护的，App 只读 —— 这里没有「你欠的判断」，不上朱
                row(.kb, count: model.kb.map { $0.pages.count })
                row(.mock, count: model.sessions.count)
                // 模拟面试是「我决定要做的一件事」，面经是「已经发生过的一场」——
                // 两者去的地方不同：前者出题，后者记账
                row(.review, count: model.sessions.count,
                    owed: model.sessions.reduce(0) { $0 + Int($1.failed) })
            }
            Section {
                // 一天点不到一次，但必须随时找得到。混在功能项里只会占掉一个
                // 视线最先扫到的位置
                row(.settings, count: nil,
                    owed: model.settings?.providers.isEmpty == true ? 1 : 0)
            }
        }
        .listStyle(.sidebar)
        .safeAreaInset(edge: .bottom) {
            if let t = model.toast {
                // 回执贴在底部，不插进导航里
                Text(t).font(D.tiny).foregroundStyle(D.quiet)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, D.group).padding(.vertical, D.inline)
            } else {
                // 标题栏藏起来之后，这是界面里唯一写着名字的地方
                Wordmark().frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, D.group + 4).padding(.vertical, D.group)
            }
        }
    }

    @ViewBuilder private func row(_ p: Panel, count: Int?, owed: Int = 0) -> some View {
        HStack {
            // 图标压成灰。侧栏默认拿强调色（多半是蓝）给图标上色，
            // 一列蓝图标是这套界面里唯一一块既不是墨、也不是朱的颜色
            Label {
                Text(p.title)
            } icon: {
                Image(systemName: p.icon).foregroundStyle(D.quiet)
            }
            Spacer()
            if owed > 0 {
                // 有多少条等着你判断 —— 这是侧栏唯一该上色的地方
                Text("\(owed)").font(.system(size: 11, weight: .semibold)).monospacedDigit()
                    .foregroundStyle(D.vermilion)
            } else if let count, count > 0 {
                Text("\(count)").font(D.tiny).monospacedDigit().foregroundStyle(D.faint)
            }
        }
        .tag(p)
    }

    /// 今日下面那一行小结。数字用衬线，和今日页页边的大数字是同一种字
    @ViewBuilder private func digest(_ n: Int, _ label: String, owed: Bool = false) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 3) {
            Text("\(n)").font(D.figureSmall)
                .foregroundStyle(n == 0 ? D.faint : (owed ? D.vermilion : D.ink))
            Text(label).font(D.tiny).foregroundStyle(D.quiet)
        }
    }
}

/// 岗位池：左边一列表，右边详情 —— BOSS 那一栏右边也可以换成内置浏览器。
/// 不用 NavigationSplitView 再套一层 —— 它的 detail 列是懒创建的，截图拍不到
struct JobsPanel: View {
    @ObservedObject var model: AppModel
    @Binding var selected: String?

    var body: some View {
        HSplitView {
            // 封个顶：HSplitView 不太理 idealWidth，不封的话列表和右边对半分 ——
            // 一列岗位用不了 600 宽，而网页和详情都缺宽度
            // 浏览器那一侧：岗位池收成和目录一样宽，网页才宽得起来
            JobsColumn(model: model, selected: $selected)
                .frame(minWidth: model.poolBrowser ? SidebarView.width : 300,
                       idealWidth: model.poolBrowser ? SidebarView.width : 340,
                       maxWidth: model.poolBrowser ? SidebarView.width : 420)
            if model.poolBrowser {
                // 页面活在 WebHost 里，换回详情再换回来原样还在
                BrowserView(model: model, web: WebHost.shared)
                    .frame(minWidth: BrowserSidebar.webMinWidth)
            } else {
                DetailPane(model: model, selected: $selected).frame(minWidth: 360)
            }
        }
    }
}

/// 岗位池左边那一栏：两行抬头、列表。
///
/// 单独成一个视图是为了截图能装**同一块**内容。以前截图只装了下面的列表，
/// 于是用户嫌「挤成两行」的那排按钮，偏偏是截图里唯一看不见的东西。
///
/// 这一栏只管「看岗位」。把岗位弄进来的那些事（让助手找、订阅官网、采 BOSS、录入、采集源、口径复盘）
/// 2026-10-04 全搬去了右边的岗位池首页（`PoolHome`）—— 以前挤在这 320 宽的抬头里一共四行、十来个钮，
/// 用户说「信息密度太大」，而右边最宽的地方只摆着一句「选一个岗位」。抬头上留一颗「找岗位」回首页
struct JobsColumn: View {
    @ObservedObject var model: AppModel
    @Binding var selected: String?
    @State private var deleting = false

    var body: some View {
        VStack(spacing: 0) {
            if model.poolBrowser { compactHead } else { fullHead }
            Divider().overlay(D.rule)
            GroupedJobList(model: model, selected: $selected)
            if model.poolManaging && !model.poolBrowser {
                PoolManageBar(model: model) { deleting = true }
            }
        }
        .background(D.paper)
        // 右边是浏览器的时候，点一个岗位就是要看它的页面。等详情回来再开 —— 地址在详情里
        .onChange(of: model.detail?.jobId) { id in
            guard model.poolBrowser, let id, id == selected, let d = model.detail, let u = model.pageURL(d) else { return }
            model.openInBrowser(u)
        }
        // 换栏、忽略之后，选中的那个不在列表里了：右边别还摆着它 —— 看着像是这一栏里的
        .onReceive(model.$jobGroups) { groups in
            guard let sel = selected, !groups.contains(where: { $0.jobs.contains { $0.jobId == sel } }) else { return }
            selected = nil
            model.detail = nil
        }
        .paperSheet(isPresented: $deleting) { DeleteJobsSheet(model: model, jobs: checkedJobs, open: $deleting) }
        // 换栏之后选中的那些不在眼前了：不带着它们去删
        .onChange(of: model.poolSource) { _ in model.poolChecked = [] }
    }

    /// 勾中的岗位（按列表里的先后），给删除确认摆名字
    private var checkedJobs: [(id: String, title: String, company: String)] {
        model.jobGroups.flatMap { g in
            g.jobs.filter { model.poolChecked.contains($0.jobId) }.map { (id: $0.jobId, title: $0.title, company: $0.company) }
        }
    }

    /// 回首页：右边换回首页（目标、订阅、BOSS、录入都在那儿）
    private func goHome() {
        selected = nil
        model.detail = nil
        model.poolBrowser = false
    }

    /// 浏览器那一侧的抬头：220 宽里只放「回去」、两栏和这一栏的采集钮。
    /// 粘贴、口径复盘、采集源、订阅这些低频的事回到首页再做 —— 挤进来每一样都只剩半个字
    private var compactHead: some View {
        VStack(alignment: .leading, spacing: D.inline) {
            HStack(alignment: .firstTextBaseline, spacing: D.inline) {
                // 目录是开浏览器时我们收起来的，人得有一个看得见的地方回去 ——
                // 工具条左端那颗图标只开目录、不换回详情，没人会把它当成「返回」
                // 用纸色按钮不用旁注：这是这一屏唯一的出口，得一眼找得到
                Button { model.poolBrowser = false } label: {
                    HStack(spacing: 3) {
                        Image(systemName: "chevron.left").font(.system(size: 10, weight: .semibold))
                        Text("返回")
                    }
                }
                .controlSize(.small)
                // 不挂 esc：按键等价先于网页拿到按键，网页里按 esc 关个弹层就会把人踢出浏览器
                .help(selected == nil ? "返回找岗位" : "返回岗位详情")
                Spacer(minLength: D.inline)
                HStack(alignment: .firstTextBaseline, spacing: 4) {
                    Text("岗位池").font(D.bodyEmph)
                    Text("\(model.poolTotal)").font(D.tiny).monospacedDigit().foregroundStyle(D.faint)
                }
            }
            HStack(alignment: .firstTextBaseline, spacing: D.inline) {
                tabs
                Spacer(minLength: 4)
                collectButton.controlSize(.small)
            }
            if let a = model.agent, !a.done {
                HStack(spacing: D.inline) {
                    Button("助手 · 第 \(Int(a.budget.steps)) 步 · 已收录 \(Int(a.budget.collected))") { model.agentPane = true }
                        .help("查看助手进度")
                    Spacer(minLength: 4)
                    Button("停止") { Task { await model.stopAgent() } }
                }
                .buttonStyle(.note)
            }
        }
        .padding(.horizontal, D.group).padding(.top, D.group).padding(.bottom, D.group)
    }

    /// 只在窄栏（开着浏览器时）出现，放不下四个字的钮：旁边已经选着网申 / BOSS，钮上只留动词
    @ViewBuilder private var collectButton: some View {
        switch model.poolSource {
        case .portal:
            Button(model.busy ? "正在检查…" : "检查") { Task { await model.collectPortals() } }
                .disabled(model.busy || model.agentRunning || model.portalSources.isEmpty)
                .help(model.portalSources.isEmpty ? "尚未订阅官网" : "检查已订阅官网的新岗位")
        case .boss:
            Button(model.busy ? "正在采集…" : "采集") { Task { await model.collectBoss() } }
                .disabled(model.busy || model.agentRunning || model.bossSource?.enabled != true)
                .help("在内置浏览器中采集 BOSS 直聘的岗位")
        }
    }

    /// 两栏不是同一批岗位的两种排法：网申的岗位来自你订阅的官网、投的时候填一张表；
    /// BOSS 的岗位是内置浏览器在页面上读到的、投的时候在页面里打招呼
    private var tabs: some View {
        TextTabs(
            selection: Binding(get: { model.poolSource }, set: { model.poolSource = $0 }),
            options: [(.portal, "网申 \(model.poolCount(.portal))"), (.boss, "BOSS \(model.poolCount(.boss))")],
            font: D.small, selectedFont: .system(size: 12, weight: .medium))
    }

    /// 两行：岗位池几个 + 回首页；两栏 + 管理。助手跑着的时候「找岗位」换成它的进度
    private var fullHead: some View {
        VStack(alignment: .leading, spacing: D.inline) {
            HStack(alignment: .firstTextBaseline, spacing: D.inline) {
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Text("岗位池").font(D.sectionTitle)
                    Text("\(model.poolTotal)").font(D.small).monospacedDigit().foregroundStyle(D.faint)
                }
                Spacer(minLength: D.inline)
                if let a = model.agent, !a.done {
                    Button("助手搜索中 · 已收录 \(Int(a.budget.collected))") {
                        model.poolBrowser = true
                        model.agentPane = true
                    }
                    .buttonStyle(.note)
                    .help("查看助手进度")
                } else {
                    Button("找岗位") { goHome() }
                        .controlSize(.small)
                        .fixedSize()
                        .disabled(selected == nil && model.detail == nil)
                        .help("助手搜索、订阅官网、采集 BOSS、手动录入")
                }
            }
            HStack(alignment: .firstTextBaseline, spacing: D.group) {
                tabs
                Spacer(minLength: D.inline)
                Button(model.poolManaging ? "完成" : "管理") { model.poolManaging.toggle() }
                    .buttonStyle(.note)
                    .help("选择岗位并批量删除")
            }
        }
        .padding(.horizontal, D.group).padding(.top, D.group).padding(.bottom, D.inline + 2)
    }
}

/// 分堆的岗位列表。
///
/// 用 `List` 的 `Section` 而不是自己画 —— 选中态、键盘上下键、滚动位置
/// 都是 List 给的，手写一遍必然漏掉其中一样。
struct GroupedJobList: View {
    @ObservedObject var model: AppModel
    @Binding var selected: String?

    var body: some View {
        if model.jobGroups.isEmpty {
            // 空的那一栏要说岗位从哪来，不然看着像坏了
            Text(model.poolSource == .boss
                 ? "暂无 BOSS 岗位。可在「找岗位」中登录并采集 BOSS 直聘。"
                 : "暂无网申岗位。可在「找岗位」中使用助手搜索、订阅官网或手动录入。")
                .font(D.small).foregroundStyle(D.quiet)
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                .padding(D.group)
                .background(D.paper)
        } else {
            list
        }
    }

    private var list: some View {
        List(selection: $selected) {
            ForEach(model.jobGroups, id: \.key) { g in
                Section {
                    if !model.collapsed.contains(g.key) {
                        ForEach(g.jobs, id: \.jobId) { j in
                            HStack(alignment: .firstTextBaseline, spacing: 6) {
                                if model.poolManaging && !model.poolBrowser {
                                    Toggle("", isOn: Binding(
                                        get: { model.poolChecked.contains(j.jobId) },
                                        set: { on in
                                            if on { model.poolChecked.insert(j.jobId) } else { model.poolChecked.remove(j.jobId) }
                                        }))
                                        .labelsHidden().toggleStyle(.paper)
                                }
                                // 每行不用再重复公司名 —— 抬头已经说了
                                JobRowView(job: j, showCompany: false)
                            }
                            .tag(j.jobId)
                        }
                    }
                } header: {
                    header(g)
                }
            }
        }
        .listStyle(.inset)
        // 列表自带一块纯白底，夹在两块纸色中间像是贴上去的一条胶带
        .scrollContentBackground(.hidden)
        .background(D.paper)
    }

    @ViewBuilder private func header(_ g: JobGroup) -> some View {
        let shut = model.collapsed.contains(g.key)
        Button {
            if shut { model.collapsed.remove(g.key) } else { model.collapsed.insert(g.key) }
        } label: {
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                Image(systemName: shut ? "chevron.right" : "chevron.down")
                    .font(.system(size: 9)).foregroundStyle(D.faint)
                VStack(alignment: .leading, spacing: 1) {
                    HStack(alignment: .firstTextBaseline, spacing: 6) {
                        Text(g.label).font(D.bodyEmph).foregroundStyle(D.ink).lineLimit(1)
                        // 以前是「投过 1　3　100」三个裸数字并排，谁是谁全靠猜
                        Text("\(Int(g.count)) 个" + (g.applied > 0 ? " · 已投 \(Int(g.applied))" : ""))
                            .font(D.tiny).monospacedDigit().foregroundStyle(D.quiet).lineLimit(1)
                    }
                    if !g.hint.isEmpty {
                        Text(g.hint).font(D.tiny).foregroundStyle(D.faint).lineLimit(1)
                    }
                }
                Spacer(minLength: D.inline)
                // 这一堆里最高的那个分。和下面每行右边的分数对齐，一眼看出谁是头名
                Text(g.topScore.map { String(Int($0)) } ?? "—")
                    .font(D.small).monospacedDigit()
                    .foregroundStyle(g.topScore == nil ? D.faint : D.quiet)
                    .help("该公司岗位的最高分")
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
}

/// 口径复盘：你的打分规则和真实偏好差在哪。
///
/// 两张表各说一件事：**高分却被你忽略**的，说明规则高估了某些维度；
/// **低分却被你投**的，说明低估了。第三块是忽略原因的分布 ——
/// 这也是为什么忽略原因必须是枚举：自由文本在这里会摊成一堆只有一条的行，
/// 「你最常因为什么放弃一个岗位」就永远答不出来。
///
/// **不自动改 rubric。** 偏好会变，自动调参会把「这周心情不好多忽略了几个」
/// 固化成规则。这里只把事实摆出来，改不改、怎么改是你的判断。
struct ReviewSheet: View {
    @ObservedObject var model: AppModel
    @Binding var open: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            PanelHeader(title: "评分校准", summary: summary) {
                Button("完成") { open = false }.controlSize(.small)
            }
            if let r = model.review {
                ScrollView {
                    VStack(alignment: .leading, spacing: D.between) {
                        block("高分但已忽略", r.highScoreIgnored,
                              hint: "评分可能偏高的岗位。")
                        block("低分但已投递", r.lowScoreApplied,
                              hint: "评分可能偏低的岗位。")
                        clusters(r.reasonClusters)
                        Prose(text: "评分规则不会自动调整，需要时在「个人资料」的求职偏好中修改。",
                              font: D.tiny).foregroundStyle(D.faint)
                    }
                    .padding(.top, D.between)
                }
            } else {
                Empty(text: "正在读取…").padding(.top, D.between)
            }
        }
        .padding(D.page).frame(width: 620, height: 520)
    }

    private var summary: String {
        guard let r = model.review else { return "正在读取…" }
        return "高分忽略 \(r.highScoreIgnored.count) · 低分投递 \(r.lowScoreApplied.count)"
    }

    @ViewBuilder private func block(_ title: String, _ rows: [ReviewRow], hint: String) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            SectionHead(text: title, count: rows.count)
            Prose(text: hint, font: D.small).foregroundStyle(D.quiet)
                .padding(.top, 2).padding(.bottom, D.inline)
            if rows.isEmpty {
                Empty(text: "暂无。")
            }
            ForEach(rows, id: \.jobId) { row in
                LedgerRow(dense: true, leadWidth: 40) {
                    Text(row.score.map { String(Int($0)) } ?? "—")
                        .font(D.bodyEmph).monospacedDigit()
                } content: {
                    VStack(alignment: .leading, spacing: 1) {
                        Text("\(row.company) · \(row.title)").font(D.small)
                        HStack(spacing: D.inline) {
                            if let why = row.reason {
                                Text(why).font(D.tiny).foregroundStyle(D.quiet)
                            }
                            // 备注是个案信息，不参与聚类，但看的时候要看得到
                            if let n = row.note, !n.isEmpty {
                                Text(n).font(D.tiny).foregroundStyle(D.faint)
                            }
                            Text(String(row.at.prefix(10)))
                                .font(D.tiny).monospacedDigit().foregroundStyle(D.faint)
                        }
                    }
                }
                Divider().overlay(D.rule)
            }
        }
    }

    @ViewBuilder private func clusters(_ cs: [RubricReview_reasonClustersItem]) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            SectionHead(text: "忽略原因分布", count: cs.count)
                .padding(.bottom, D.inline)
            if cs.isEmpty {
                Empty(text: "暂无忽略记录。")
            }
            ForEach(cs, id: \.reason) { c in
                LedgerRow(dense: true, leadWidth: 40) {
                    Text("\(Int(c.count))").font(D.bodyEmph).monospacedDigit()
                } content: {
                    HStack(alignment: .firstTextBaseline, spacing: D.inline) {
                        Text(c.reason).font(D.small)
                        Spacer(minLength: D.inline)
                        if let avg = c.avgScore {
                            Text("平均 \(Int(avg)) 分").font(D.tiny)
                                .monospacedDigit().foregroundStyle(D.faint)
                        }
                    }
                }
                Divider().overlay(D.rule)
            }
        }
    }
}

struct DetailPane: View {
    @ObservedObject var model: AppModel
    @Binding var selected: String?
    var body: some View {
        content
            // 必须显式给底色。不给的话底是透明的，而文字用的是当前外观下的
            // .primary —— 深色窗口配深色字，内容全在却一个字看不见。
            // 这种 bug 读数据的自检查不出来（数据是对的），只有看图才知道
            .background(Color(nsColor: .textBackgroundColor))
    }

    @ViewBuilder private var content: some View {
        if let d = model.detail {
            JobDetailView(detail: d, model: model)
        } else {
            // 没选岗位的时候不摆空白：摆岗位池首页（怎么用、让助手找、订阅、BOSS、录入）。
            // 读数据出的错也在那一页顶上说 —— 以前这里整页换成「没能读到数据」，连助手的目标都写不了
            PoolHome(model: model, selected: $selected)
        }
    }
}

/// 截图专用的排布。内容是同样那两块视图，只是容器换成 HStack ——
/// NavigationSplitView 在 ImageRenderer 下渲不出来
struct ShotView: View {
    @ObservedObject var model: AppModel
    @State var selected: String?
    /// 截图期间不会变，用常量而不是 @State —— 传给 @State 的初值容易被忽略掉
    var panel: Panel = .jobs
    /// `--shot <图> practice.tracks` 里点号后面那一段。哪个面板怎么解释它是它自己的事
    var subTab: String = ""
    var body: some View {
        HStack(spacing: 0) {
            // 截图里侧栏不接受点击，给个常量绑定即可
            SidebarView(model: model, panel: .constant(panel)).frame(width: 200)
            Divider()
            switch panel {
            case .today:
                TodayPanel(model: model, panel: .constant(.today)).frame(maxWidth: .infinity)
            case .jobs where subTab == "sources":
                // 采集源是岗位池上的一张 sheet，sheet 离屏拍不到 —— 直接把它的内容摆进来
                SourcesSheet(model: model, open: .constant(true)).frame(maxWidth: .infinity)
            case .jobs where subTab == "subscribe":
                PortalSheet(model: model, open: .constant(true)).frame(maxWidth: .infinity)
            case .jobs where subTab == "manual":
                // 手动录入的 sheet，同上
                // sheet 在真界面里由 paperSheet 给纸底；摆进截图得自己给，不然深色外观下字是白底白字
                ManualJobSheet(model: model, open: .constant(true), selected: $selected)
                    .frame(maxWidth: .infinity, maxHeight: .infinity).background(D.paper)
            case .jobs where subTab == "form" || subTab == "formdone":
                // 网申填表那张 sheet（内置浏览器侧栏「填写表单…」弹出来的），同上；字是写死的示例
                FormFillSheet(model: model, tabId: "", jobHint: nil, open: .constant(true), review: FormReview.shotSample,
                              shotOutcome: subTab == "formdone" ? FormFillOutcome.shotSample : nil)
                    .frame(maxWidth: .infinity, maxHeight: .infinity).background(D.paper)
            case .jobs where subTab == "formagent" || subTab == "formagentrun":
                // 浏览器侧栏「网申表」里助手那一块：跑着 / 停下。字是写死的示例
                VStack(alignment: .leading, spacing: D.inline) {
                    SectionHead(text: "网申表")
                    FormAgentPane(run: FormAgentView.shotSample(running: subTab == "formagentrun"), onStop: {}, onClose: {})
                }
                .padding(D.group + 8).frame(width: 300, alignment: .topLeading)
                .frame(maxHeight: .infinity, alignment: .top).background(D.paper)
                Spacer()
            case .jobs where subTab == "delete":
                DeleteJobsSheet(model: model, jobs: model.jobGroups.flatMap { $0.jobs }.prefix(3).map { (id: $0.jobId, title: $0.title, company: $0.company) },
                                open: .constant(true))
                    .frame(maxWidth: .infinity, maxHeight: .infinity).background(D.paper)
            case .jobs where subTab == "browser" || subTab == "web" || subTab == "agentlog":
                // 右边换成浏览器（`jobs.browser` 在 BOSS 栏，`jobs.web` 在网申栏）
                JobsColumn(model: model, selected: $selected).frame(width: SidebarView.width)
                Divider()
                BrowserView(model: model, web: WebHost.shared).frame(maxWidth: .infinity)
            case .jobs:
                // 用的就是真界面那一栏（抬头 + 列表），不再在这里另抄一份 ——
                // 抄的那份漂移了，截图就再也拍不出真实的样子（已经发生过两次）
                JobsColumn(model: model, selected: $selected).frame(width: 320)
                Divider()
                DetailPane(model: model, selected: $selected).frame(maxWidth: .infinity)
            case .claims:
                ClaimsPanel(model: model, expandFirst: true).frame(maxWidth: .infinity)
            case .facts:
                FactsPanel(model: model).frame(maxWidth: .infinity)
            case .resume:
                ResumePanel(model: model).frame(maxWidth: .infinity)
            case .repos:
                ReposPanel(model: model).frame(maxWidth: .infinity)
            case .apply:
                ApplyPanel(model: model, expandFirst: true).frame(maxWidth: .infinity)
            case .settings:
                SettingsPanel(model: model).frame(maxWidth: .infinity)
            case .practice:
                PracticePanel(model: model, tab: PracticePanel.Tab(rawValue: subTab) ?? .daily)
                    .frame(maxWidth: .infinity)
            case .kb:
                KbPanel(model: model).frame(maxWidth: .infinity)
            case .mock:
                MockPanel(model: model).frame(maxWidth: .infinity)
            case .review:
                ReviewPanel(model: model, tab: ReviewPanel.Tab(rawValue: subTab) ?? .turns)
                    .frame(maxWidth: .infinity)
            }
        }
    }
}

struct JobRowView: View {
    let job: JobRow
    /// 按公司分堆的时候抬头已经写了公司名，每一行再重复一遍是 30 行一样的字
    var showCompany = true

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: D.group) {
            VStack(alignment: .leading, spacing: 2) {
                Text(job.title).font(D.body).lineLimit(2)
                HStack(spacing: 6) {
                    if showCompany {
                        Text(job.company).font(D.small).foregroundStyle(D.quiet)
                    }
                    if let c = job.city, !c.isEmpty {
                        Text(c).font(D.small).foregroundStyle(D.faint)
                    }
                    // 「没披露」和「评了低分」是两回事，不能长一样。但它不是你欠的判断 ——
                    // 以前每行都上朱，一列下来满屏红点，真正等你放行、解锁的那几处反倒不显眼
                    if !job.unknownDims.isEmpty {
                        StateWord(text: "\(job.unknownDims.count) 项未注明", owed: false)
                    }
                }
                .lineLimit(1)
            }
            Spacer(minLength: D.inline)
            Text(job.finalScore.map { String(Int($0)) } ?? "—")
                .font(D.bodyEmph).monospacedDigit()
                .foregroundStyle(job.finalScore == nil ? D.faint : D.ink)
        }
        .padding(.vertical, 3)
    }
}

struct JobDetailView: View {
    let detail: JobDetail
    @ObservedObject var model: AppModel
    @State private var ignoring = false
    @State private var deleting = false
    @State private var reason: JobsIgnoreArg1 = .技术栈不对口
    @State private var note = ""

    private var summary: String {
        [detail.company, detail.city ?? "", detail.salaryRaw ?? "薪资未注明"]
            .filter { !$0.isEmpty }.joined(separator: " · ")
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: D.between) {
                PanelHeader(title: detail.title, summary: summary) {
                    if let r = detail.ignoredReason {
                        HStack(spacing: D.inline) {
                            StateWord(text: "已忽略：\(r)")
                            Button("撤销") { Task { await model.unignoreJob(detail.jobId) } }
                                .controlSize(.small)
                        }
                    } else {
                        HStack(spacing: D.inline) {
                            // 投递在网站上由你亲手完成，都在内置浏览器里：BOSS 的打招呼，官网的填表
                            if let u = model.pageURL(detail) {
                                Button(u.contains("zhipin.com") ? "在 BOSS 打开" : "在官网打开") { model.openInBrowser(u) }
                                    .controlSize(.small)
                            }
                            Button("忽略") { ignoring = true }.controlSize(.small)
                            Button("删除", role: .destructive) { deleting = true }
                                .controlSize(.small)
                                .help("从岗位池删除。已投递或已生成简历的岗位不能删除")
                        }
                    }
                }

                JobDetailSections(detail: detail)
            }
            .panelSurface()
        }
        .background(D.paper)
        .paperSheet(isPresented: $ignoring) { ignoreSheet }
        .paperSheet(isPresented: $deleting) {
            DeleteJobsSheet(model: model, jobs: [(id: detail.jobId, title: detail.title, company: detail.company)], open: $deleting)
        }
    }

    /// 忽略一个岗位。
    ///
    /// 原因是从固定几项里选的，不是随手写一句 —— 「口径复盘」按原因分组，
    /// 自由文本会聚成一堆只有一条的簇，那份统计就再也说明不了任何事。
    /// 个案细节进备注。
    private var ignoreSheet: some View {
        VStack(alignment: .leading, spacing: D.group) {
            Text("忽略岗位").font(D.sectionTitle)
            Prose(text: "\(detail.company) · \(detail.title)", font: D.small).foregroundStyle(D.quiet)

            Picker("", selection: $reason) {
                ForEach(JobsIgnoreArg1.allCases, id: \.self) { Text($0.rawValue).tag($0) }
            }
            .labelsHidden().pickerStyle(.radioGroup)

            VStack(alignment: .leading, spacing: 4) {
                Text("备注（选填）").font(D.small).foregroundStyle(D.quiet)
                TextField("补充说明", text: $note).textFieldStyle(.paper)
            }

            Prose(text: "忽略原因会用于「评分校准」。", font: D.tiny).foregroundStyle(D.faint)

            HStack {
                Spacer()
                Button("取消") { ignoring = false }
                Button("忽略") {
                    let r = reason, n = note
                    ignoring = false; note = ""
                    Task { await model.ignoreJob(detail.jobId, reason: r, note: n) }
                }
                .buttonStyle(.ink)
            }
        }
        .padding(D.page).frame(width: 420)
    }
}

/// 岗位详情的正文：逐项证据、三种「没分」、封顶，和当时的 JD。
/// 岗位池的详情和内置浏览器右边那一栏共用这一份 —— 两处说的是同一个岗位，不该长两个样子
struct JobDetailSections: View {
    let detail: JobDetail
    /// 浏览器右边那一栏窄：账本行左栏收窄
    var compact = false

    private static func dim(_ k: String) -> String { Words.dim(k) }

    var body: some View {
        VStack(alignment: .leading, spacing: D.between) {
            if let t = detail.trace {
                VStack(alignment: .leading, spacing: D.group) {
                    SectionHead(text: "评分明细", count: t.components.count)
                    // 分数说的是「这个岗位对你合不合适」，不是「这个岗位好不好」
                    ForEach(t.components.keys.sorted(), id: \.self) { k in
                        if let c = t.components[k] {
                            LedgerRow(dense: true, leadWidth: compact ? 56 : 72) {
                                VStack(alignment: .leading, spacing: 1) {
                                    Text(Self.dim(k)).font(D.small).foregroundStyle(D.quiet)
                                    Text("\(Int(c.score))/\(Int(c.max_score))")
                                        .font(D.small).monospacedDigit()
                                }
                            } content: {
                                Prose(text: c.evidence, font: D.small)
                            }
                            Divider().overlay(D.rule)
                        }
                    }
                    // 三种「没分」必须长得不一样，否则它们互相冒充。
                    // 未披露上朱（这份 JD 说得不够，分数别当真，值得你去问一句）；
                    // 不适用是灰的（已经有结论的事，不欠你判断）；
                    // 评了 0 分则老老实实待在上面的逐项证据里
                    if !t.unknown_dims.isEmpty {
                        Text("JD 未注明，不参与评分：\(t.unknown_dims.map { Self.dim($0.rawValue) }.joined(separator: "、"))")
                            .font(D.small).foregroundStyle(D.vermilion)
                    }
                    if let na = t.na_dims, !na.isEmpty {
                        Text("不适用，不参与评分：\(na.map { Self.dim($0.rawValue) }.joined(separator: "、"))")
                            .font(D.small).foregroundStyle(D.quiet)
                    }

                    // 封顶要说出来。不说的话，上面逐项加起来是 85，
                    // 标题上却写着 60 —— 那个差额没有任何地方解释得了，
                    // 而「分数可追溯」正是这个面板存在的理由。
                    //
                    // 这里用灰不用朱：封顶是一条已经生效的规则，是解释，
                    // 不是「你还欠一个判断」。真正欠判断的是上面那行未披露
                    if let by = t.capped_by, !by.isEmpty {
                        VStack(alignment: .leading, spacing: 2) {
                            Text("触发上限「\(by)」：\(Int(t.raw_score)) 分降为 \(Int(t.final_score)) 分")
                                .font(D.small).foregroundStyle(D.ink)
                            if t.caps.count > 1 {
                                // 触发 ≠ 真的封住了：分数本来就更低时不会生效
                                Text("另触发（未生效）：\(t.caps.filter { $0 != by }.joined(separator: "、"))")
                                    .font(D.tiny).foregroundStyle(D.faint)
                            }
                        }
                    } else if !t.caps.isEmpty {
                        Text("触发上限（未生效）：\(t.caps.joined(separator: "、"))")
                            .font(D.tiny).foregroundStyle(D.faint)
                    }
                }
            } else {
                Empty(text: "尚未按当前规则评分。")
            }

            if let jd = detail.jdText, !jd.isEmpty {
                VStack(alignment: .leading, spacing: D.group) {
                    SectionHead(text: "职位描述")
                    Prose(text: jd, font: D.small)
                        .textSelection(.enabled)
                }
            }
        }
    }
}

// MARK: - 入口

/// `--ui-check`：不开窗口，把真实数据拉一遍读回来再退出。
///
/// 和 Electron 外壳那个同名开关是同一件事：「没有报错」不等于「渲染出了内容」，
/// 一棵空的 SwiftUI 视图树同样安安静静。这个模式让 D 阶段的验收可以无人值守。
func runUICheck() async -> Int32 {
    let model = await AppModel()
    await model.boot()
    var out: [String] = []
    /// 失败也要把已经攒下的东西打出来。
    /// 早先是直接 `return done(1)`，于是一次 PDF 生成失败只留下一个退出码 ——
    /// 什么都看不到，只能反复加日志重跑
    func done(_ code: Int32) -> Int32 {
        print((code == 0 ? "UI-CHECK OK" : "UI-CHECK FAIL") + "\n"
              + out.map { "  " + $0 }.joined(separator: "\n"))
        return code
    }
    // 空目录首次启动：这条路径必须自己走得通，否则一台刚装好的机器打不开应用。
    // 放在最前面，是因为后面每一项读回都以事实库存在为前提
    if await model.needsSetup {
        await model.scaffoldFacts()
        out.append("首次启动      事实库不存在 → 生成模板 → "
            + (await model.needsSetup ? "✗ 仍然没建起来" : "✓ 建好了，后面这些都是新库读回来的"))
        if await model.needsSetup { return done(1) }
    }
    if let f = await model.failure { print("UI-CHECK FAIL \(f)"); return done(1) }
    guard let ctx = await model.context, let today = await model.today else {
        print("UI-CHECK FAIL 没拿到上下文"); return done(1)
    }
    out.append("数据目录      \(ctx.dataDir)")
    out.append("档案版本      \(ctx.profileVersion) · rubric \(ctx.rubricVersion ?? "(未配置)")")
    out.append("今日          新增 \(Int(today.newToday))，未打分 \(Int(today.unscored))，异常源 \(today.brokenSources.count)")
    // 本机推理是读设置那一跳里现探的。打出结论 + 每一家的状态，
    // 好对得上设置页那一节画的是不是同一件事（以前那里列着一个写死模型名的内置接入点）
    if let l = await model.settings?.local {
        let rows = l.engines.map { e in
            "\(e.label) " + (e.running ? "开着 \(e.models.count) 个模型" : "没开")
                + (e.chosen.map { " · 选了 \($0.model)" + ($0.missing ? "（已不在）" : "") } ?? "")
        }
        out.append("本机推理      " + (l.configured ? "已选" : "没选") + " · " + rows.joined(separator: " · ")
            + (l.others.isEmpty ? "" : " · 手动加的 \(l.others.count) 个"))
    } else {
        out.append("本机推理      ✗ 没读到")
    }
    let jobs = await model.jobs
    out.append("岗位池        \(jobs.count) 行")
    // 栏上的数不拿这一页数（它只有前 200 个），而是全库另问一次 —— 两个对不上才是常态
    if let c = await model.jobCounts {
        out.append("              全库 \(Int(c.total)) 个 · 网申 \(Int(c.portal)) · BOSS \(Int(c.boss))")
    } else {
        out.append("              ✗ 全库的数没读到")
    }
    for j in jobs.prefix(3) {
        out.append("              \(j.finalScore.map { String(Int($0)) } ?? "—")  \(j.company) · \(j.title)")
    }
    // 分堆和列表是同一批岗位的两条路。只验列表的话，分组那条挂了也没人知道 ——
    // 而它挂掉的样子是「列表空着」，看着像没采到岗位
    let groups = await model.jobGroups
    out.append("岗位池分堆    \(groups.count) 堆（按公司）· 共 \(groups.reduce(0) { $0 + Int($1.count) }) 个")
    for g in groups.prefix(3) {
        out.append("              \(g.label) · \(Int(g.count)) 个 · \(g.hint)")
    }
    await model.loadSources()
    let srcs = await model.sources
    out.append("采集源        \(srcs.count) 个，开着 \(srcs.filter(\.enabled).count) 个")
    for x in srcs {
        let h = x.health
        let state = h.consecutiveFailures >= 3
            ? "连着失败 \(Int(h.consecutiveFailures)) 次"
            : (h.lastOkAt.map { "上次成功 " + Words.clock($0) } ?? "从没成功过")
        out.append("              \(x.id) · \(x.platform.rawValue) · \(state) · 带进来 \(Int(h.totalJobs)) 个"
                   + (x.needs.isEmpty ? "" : " · 缺：\(x.needs)"))
    }
    // 内置浏览器的能力经 sidecar 问一圈：外壳 → sidecar → host:web-capabilities → 外壳。
    // 这一行出得来，说明反向调用这条路是通的 —— 采集开页走的也是它
    if let c = try? await model.client.webCapabilities() {
        out.append("内置浏览器    能力 \(c.channels.count) 项 · 旁听 \(c.netListen ? "能" : "否")")
    } else {
        out.append("内置浏览器    ✗ 没问到能力")
        return done(1)
    }
    if let first = jobs.first {
        await model.open(first.jobId)
        if let d = await model.detail {
            out.append("详情抽屉      \(d.title) · 挂牌 \(d.postings.count) 次 · JD \(d.jdText?.count ?? 0) 字")
            out.append("逐项证据      \(d.trace?.components.count ?? 0) 项 · 未披露 \(d.trace?.unknown_dims.count ?? 0) 项")
        } else {
            out.append("详情抽屉      (空 —— 抽屉没拿到内容)")
            if let f = await model.failure { out.append("失败原因      \(f)") }
        }
    }
    out.append("主张账本      \(await model.claims.count) 条"
        + (await model.claimStats.map { " · 可用 \(Int($0.usable)) · 有证据 \(Int($0.withEvidence)) · 缺复核清单 \(Int($0.noDetails))" } ?? "")
        // 准备度和上面的事实维度正交：训练只改它
        + " · 准备不足 \(await model.claims.filter { [.failed, .shaky].contains($0.readiness.state) }.count)"
        + " · 待复核 \(await model.claims.filter { $0.readiness.needsReview }.count)")
    out.append("训练自动改过的记录 \(await model.autoEdits.count) 条"
        + " · 还没复核 \(await model.autoEdits.filter { $0.review == nil }.count)")
    if let c = await model.claims.first {
        out.append("首条主张      \(c.status) · \(c.level) · \(c.visibility) · \(c.sourceFact.prefix(24))")
        out.append("             事件 \(c.events.count) 条 · 复核清单 \(c.details.count) 项 · 待补指标 \(c.pendingMetrics.count) 个")
    }

    if let f = await model.facts {
        out.append("事实库        档案 \(f.profile.fields.count) 字段 · 教育 \(f.profile.records.education.count) · 工作 \(f.profile.records.employment.count)")
        out.append("求职口径      \(f.rubric.seeking?.rawValue ?? "未填(按社招算)") · \(f.rubric.degree?.rawValue ?? "未填学历") · 技术栈 \((f.rubric.stack ?? []).count) 项 · 意向城市 \((f.rubric.cities ?? []).count) 个")
        out.append("校验          \(f.findings.count) 条 · 职业方向 \(f.domain.name) · 可选技能 \(f.stackCatalog.reduce(0) { $0 + $1.items.count }) 项")
    }

    // BOSS 文案只读不写，默认就验。事实库不合规时它会拒绝 —— 那是一句要说出来的话，
    // 不是这次自检的失败，所以报出来就把 failure 清掉
    await model.makeBossCopy()
    if let b = await model.bossCopy {
        out.append("BOSS 文案     \(b.fields.count) 段 · 没进文案的主张 \(b.excluded.count) 条"
            + b.fields.map { " · \($0.title) \(Int($0.chars))/\(Int($0.max))" }.joined())
    } else {
        out.append("BOSS 文案     没出来：\(await model.failure ?? "没有结果")")
        await MainActor.run { model.failure = nil }
    }
    let tplCheck = await model.checkTemplatePreviews()
    out.append("模板预览      \(tplCheck.line)")
    if !tplCheck.ok { return done(1) }

    out.append("今日待办      "
        + "排期 \(await model.upcoming.count) 场 · 待确认事件 "
        + "\(await model.pipeline.reduce(0) { $0 + Int($1.unconfirmedEvents) }) 条 · 采集闸门 "
        + "\(await model.guards.count) 个平台"
        + (await model.guards.contains(where: \.locked) ? "（有被风控锁住的）" : ""))
    if let b = await model.practiceBoard {
        out.append("练习          \(Int(b.total)) 题 · 今天到期 \(Int(b.due)) · 提纲 \(b.topics.count) 块"
            + " · 一道题都没有的 \(Int(b.emptyTopics)) 块 · 提纲之外 \(b.offSyllabus.count) 块")
    }
    out.append("今天该复习    \(await model.due?.count ?? 0) 道到期"
        + (await model.drillBoard.map {
            " · 题库共 \(Int($0.total)) · 错题本 \($0.weakest.count) · 主题 \($0.byTopic.count)" } ?? ""))
    out.append("主张追问史    \(await model.drillClaims.count) 条"
        + (await model.drillClaims.filter { $0.failed > 0 }.count > 0
           ? " · 答砸过 \(await model.drillClaims.filter { $0.failed > 0 }.count) 条" : ""))
    if let t = await model.tracks {
        let stages = t.reduce(0) { $0 + $1.stages.count }
        let reading = t.reduce(0) { $0 + $1.stages.reduce(0) { $0 + $1.reading.count } }
        out.append("学习路线      \(t.count) 条 · \(stages) 段 · 阅读链接 \(reading) 条"
            + " · 对上你技术栈的 \(t.filter(\.mine).count) 条")
    }
    // 知识库与今日一组（2026-10-04）。「模型闸」一行是点之前就问出来的「缺什么」——
    // 敏感级不够和压根没有接入点是两句话，这里也分开印
    if let k = await model.kb {
        out.append("知识库        " + (k.ready
            ? "\(k.pages.count) 页 · 资料 \(k.raws.count) 份"
              + " · 笔记里原有的题 基础知识 \(Int(k.cards.concept)) / 算法 \(Int(k.cards.algorithm))"
            : k.folder.missing ? "文件夹找不到了" : "还没选文件夹") + " · 分类 \(k.categories.count) 个"
            + " · 文件夹 " + (k.folder.custom ? "自选" : "默认位置") + (k.folder.schema.map { "（规则 \($0)）" } ?? ""))
    } else {
        out.append("知识库        ✗ 没读到")
        return done(1)
    }
    // 题源（2026-10-07）：出题用的笔记、各块的原有题目。经 sidecar 问回来的，读不到就是这条链路断了
    if let ps = try? await model.client.practiceSources() {
        out.append("题源          笔记 \(Int(ps.notes)) 篇 · 文件夹 \(ps.dirs.count) 个 · 主题 \(ps.topics.count) 块"
            + " · 已加入 \(Int(ps.taken)) · 关闭出题的 \(Int(ps.excludedCards))")
    } else {
        out.append("题源          ✗ 没读到")
        return done(1)
    }
    let gates = await model.gates
    out.append("模型闸        " + ["kb_quiz", "practice_digest", "md_extract"].map { t in
        "\(t) " + (gates[t].map { $0.ok ? "通" : ($0.reason == .privacy ? "敏感级不够" : "没有接入点") } ?? "没问到")
    }.joined(separator: " · "))
    // 采集助手（2026-10-04）：能去哪几个站、默认勾了哪些、模型闸通不通。只读，不开一轮
    if let a = try? await model.client.agentSetup() {
        let g = try? await model.client.providersGate(.collect_agent, .private)
        out.append("采集助手      站 \(a.sites.count) 个（\(a.sites.map(\.label).joined(separator: "、"))）· 默认勾 \(a.defaultSites.count) 个"
            + " · 模型闸 " + (g.map { $0.ok ? "通" : ($0.reason == .privacy ? "敏感级不够" : "没有接入点") } ?? "没问到"))
    } else {
        out.append("采集助手      ✗ 没读到")
        return done(1)
    }
    if let d = await model.daily {
        out.append("今日一组      \(d.items.count) 道 · 做完 \(Int(d.done)) · 还差八股 \(Int(d.short.concept)) 算法 \(Int(d.short.algorithm))"
            + (d.digest != nil ? " · 小结已存" : ""))
    } else {
        out.append("今日一组      ✗ 没读到")
        return done(1)
    }

    await model.loadRecordings()
    out.append("录音存档      \(await model.recordings.count) 份"
        + " · 已转写 \(await model.recordings.filter(\.hasTranscript).count)"
        + " · 格式读不了 \(await model.recordings.filter(\.needsConversion).count)"
        + " · 音频已删 \(await model.recordings.filter { !$0.fileExists }.count)")
    // 只印引擎名，不印 hint —— 没装时那段是安装指引，里面有命令
    await model.loadSettings()
    out.append("转写引擎      " + (await model.recEngine.map { e in
            (e.label ?? "本机没装") + (e.space.map { " · \($0)" } ?? "")
                + (e.canInstallSystemModel ? " · 系统转写模型可下载" : "")
        } ?? "(没读到)")
        + " · 声明过可转写录音的接入点 \(await model.settings?.providers.filter { $0.acceptsRecordings == true }.count ?? 0) 个")
    // 备战包：按投递一条条问。真实数据没有投递时是 0，照样要走得通
    var packs = 0, stalePacks = 0
    await model.loadApply()
    for r in await model.pipeline {
        if let rows = try? await model.client.prepList(r.id) {
            packs += rows.count
            stalePacks += rows.filter(\.stale).count
        }
    }
    out.append("备战包        \(packs) 个 · 过时 \(stalePacks)")
    out.append("面经          \(await model.sessions.count) 场"
        + " · 答砸过 \(await model.sessions.filter { $0.failed > 0 }.count) 场"
        + " · 改过准备度 \(await model.sessions.filter { $0.readinessChanges > 0 }.count) 场")
    // 模拟面试的声音：只读状态，不弹权限框、不开麦
    out.append(await MainActor.run { () -> String in
        let zh = InterviewerVoice.installed(refresh: true)
        return "模拟面试语音  听写 " + (Dictation().unavailableReason() == nil ? "本机可用" : "用不了")
            + " · 中文声音 \(zh.count) 个" + (zh.first.map { "，最好的 \($0.name)（\($0.qualityWord)）" } ?? "")
    })

    // 写路径：默认不跑。它会真的改账本和 claims 文件，
    // 只在显式开了 CV_WRITE_CHECK 的临时数据目录里验
    if ProcessInfo.processInfo.environment["CV_WRITE_CHECK"] == "1",
       let c = await model.claims.first {
        let before = c.status
        let target = before == "已确认" ? "待确认" : "已确认"
        await model.setStatus(c.id, target, "ui-check 写路径验证")
        // 按 id 找回来：列表把待确认排在前面，确认之后 first 就换成了另一条
        let after = await model.claims.first { $0.id == c.id }?.status
        out.append("写路径        \(before) → \(after ?? "?")"
            + (after == target ? "  ✓" : "  ✗ 没写进去" + ((await model.failure).map { "：\($0)" } ?? "")))
        // 账本只增不改：改一次要留下一条事件
        out.append("账本事件      \(await model.claims.first { $0.id == c.id }?.events.count ?? 0) 条")
        // 确认 = 核实一次。没有核实日期的「已确认」会让事实库校验失败、所有简历都生成不了（2026-10-13 修）
        var verifiedOk = true
        if target == "已确认" {
            let v = await model.claims.first { $0.id == c.id }?.lastVerified
            verifiedOk = v != nil
            out.append("核实日期      \(v ?? "空")" + (verifiedOk ? "  ✓" : "  ✗ 确认时没写"))
        }
        // 个人贡献：写进去、读回来、再写回原样
        let probe = "ui-check 个人贡献 \(Int(Date().timeIntervalSince1970))"
        await model.setBoundary(c.id, probe)
        let gotBoundary = await model.claims.first { $0.id == c.id }?.boundary
        out.append("个人贡献      " + (gotBoundary == probe ? "写入 ✓" : "✗ 没写进去"))
        if !c.boundary.isEmpty { await model.setBoundary(c.id, c.boundary) }
        // 改回去，别把临时目录留在半路状态
        await model.setStatus(c.id, before, "ui-check 复原")
        if after != target || !verifiedOk || gotBoundary != probe { return done(1) }
    }

    if ProcessInfo.processInfo.environment["CV_WRITE_CHECK"] == "1" {
        // 档案写回：改一个字段、保存、重读，看是不是真的进了文件
        let probe = "ui-check-\(Int(Date().timeIntervalSince1970))"
        await MainActor.run { model.fieldBinding("website").wrappedValue = probe }
        await model.saveFacts()
        let back = await model.facts?.profile.fields["website"]
        out.append("档案写回      " + (back == probe ? "✓" : "✗ 读回来是 \(back ?? "nil")"))
        if back != probe { return done(1) }

        // 「字段能读回来」远不够 —— 写回的文件还得过 contract 校验。
        // 早先这里只验了前者，于是一次把布尔字段写成字符串的保存照样报 ✓，
        // 而它的实际后果是整个事实库的主张全部作废
        let errs = await model.facts?.findings.filter { $0.severity == .error } ?? []
        out.append("档案仍合 schema  " + (errs.isEmpty ? "✓" : "✗ \(errs.count) 个错误：" + errs.prefix(2).map { "\($0.where ?? "") \($0.message)" }.joined(separator: "；")))
        if !errs.isEmpty { return done(1) }

        // 手动录入 → 删除（2026-10-04 岗位池的管理）：把岗位弄进来的最短路径，不依赖采集器；
        // 再删掉它，证明删得掉、删完池子里真没了。按模板认一遍再录，走的是界面上「按模板」那条路
        let tplText = "职位：后端开发工程师\n公司：自检科技\n城市：杭州\n薪资：25-40K·14薪\n招聘类型：社招\nJD：\n岗位职责：负责订单系统的设计与开发，参与高并发场景下的性能优化。\n任职要求：本科及以上学历，3 年以上 Go 或 Java 经验，熟悉 MySQL 与 Redis。"
        let parsed = await model.parseManualJobs(tplText)
        out.append("模板认题      " + (parsed?.jobs.count == 1 && parsed?.problems.isEmpty == true ? "1 条  ✓" : "✗ \(parsed?.problems.joined(separator: "；") ?? "没认出来")"))
        guard let pj = parsed?.jobs, pj.count == 1 else { return done(1) }
        let added = await model.addManualJobs(pj)
        let newId = added?.added.first?.jobId
        let inPool = await model.jobs.contains { $0.jobId == newId }
        out.append("手动录入      " + (newId != nil && inPool ? "进池子、\(added?.added.first?.finalScore.map { "\(Int($0)) 分" } ?? "没打上分")  ✓" : "✗ 没进去"))
        guard let newId, inPool else { return done(1) }
        let del = await model.deleteJobs([newId], forget: false)
        let gone = await !model.jobs.contains { $0.jobId == newId }
        out.append("删除岗位      " + (del?.deleted.count == 1 && gone ? "✓" : "✗ \(del?.kept.first?.why ?? "还在池子里")"))
        if !gone { return done(1) }

        // 练习的写路径：录一道题 → 把它排进队列 → 自评 → 看它算没算数。
        // 「读得到题库」证明不了这条 —— 自评要写进复习表，
        // 而不到期的题答对了是不改下次时间的，那条分支同样得看得见
        await model.addQuestion(
            content: "ui-check：一致性哈希解决了什么问题？",
            topic: "ui-check", sourceType: "manual", sourceRef: "ui-check 写路径验证",
            kind: .concept, difficulty: nil, url: nil)
        await model.startPractice(topic: "ui-check", label: "ui-check")
        let n = await model.practiceItems?.count ?? 0
        out.append("录题入队      \(n) 道" + (n >= 1 ? "  ✓" : "  ✗ 录进去了但排不出来"))
        if n < 1 { return done(1) }
        await model.gradePractice(4, note: "ui-check")
        if let a = await model.lastAttempt {
            out.append("自评写回      \(a.counted ? "算数" : "没算数")：\(a.reason)"
                + (a.dueInDays.map { " · 下次 \(Int($0)) 天后" } ?? ""))
        } else {
            out.append("自评写回      ✗ 没有回执")
            return done(1)
        }
        await model.quitPractice()

        // 简历：这条路径会让 sidecar 反过来调 host:pdf，
        // 也就是第一次在真实简历上跑 WebKit 的分页
        if let j = await model.jobs.first {
            await model.open(j.jobId)
            await model.generateResume(mode: "draft", rewrite: false, template: nil, jdText: nil)
            if let r = await model.lastResume {
                out.append("简历生成      \(r.bullets.count) 条 bullet · 模板 \(r.templateUsed)")
                out.append("HTML          \(r.htmlPath)")
                if let pdf = r.pdfPath {
                    let n = (try? FileManager.default.attributesOfItem(atPath: pdf))?[.size] as? Int ?? 0
                    out.append("PDF           \(pdf)  \(n) 字节" + (n > 1000 ? "  ✓" : "  ✗ 太小"))
                    if n <= 1000 { return done(1) }
                } else {
                    out.append("PDF           ✗ 没出来：\(r.pdfError ?? "未知")")
                    return done(1)
                }
                if !r.droppedMetrics.isEmpty {
                    out.append("略过的指标    \(r.droppedMetrics.map(\.claimId).joined(separator: "、"))")
                }
            } else {
                out.append("简历生成      ✗ \(await model.failure ?? "没有结果")")
                return done(1)
            }

            // 最终稿闸门：待确认的主张必须让它失败，而不是悄悄渲出来
            await MainActor.run { model.failure = nil }
            await model.generateResume(mode: "final", rewrite: false, template: nil, jdText: nil)
            let blocked = await model.failure != nil
            out.append("最终稿闸门    " + (blocked ? "✓ 拦下了（\(await model.failure ?? "")）" : "✗ 没拦住，待确认的主张进了最终稿"))
            if !blocked { return done(1) }
            await MainActor.run { model.failure = nil }
        }
    }

    // 界面上不该出现文件系统路径和命令行调用，和 Electron 侧同一条纪律
    // 界面上不该出现开发者视角的东西。除了路径和命令，
    // 「CLI」「终端」这类词同样是 —— 它们等于让人去用另一个工具
    let devWords = ["/Users/", "assit ", ".yaml", "sqlite", "CLI", "命令行", "终端"]
    let leaks = out.dropFirst().filter { line in devWords.contains { line.contains($0) } }
    out.append("路径泄漏      \(leaks.isEmpty ? "无" : leaks.joined(separator: " ⏐ "))")
    await model.client.stop()
    return done(leaks.isEmpty ? 0 : 1)
}

/// `--shot <输出.png>`：把界面离屏渲染成图片。
///
/// 和 Electron 外壳的 `--shot` 是同一件事：视觉问题读代码看不出来 ——
/// 对比度够不够、一屏挤不挤、哪块文字糊了，只有看图才知道。
/// 离屏渲染而不是截屏，是因为截屏会把整个桌面一起拍进去。
@MainActor
func runShot(to path: String, panel: Panel, subTab: String = "") async -> Int32 {
    let model = AppModel()
    await model.boot()
    if let f = model.failure { print("SHOT FAIL \(f)"); return 1 }
    let first = model.jobs.first?.jobId
    if let first { await model.open(first) }
    // 模拟面试那一屏只有「进行中」才画得出答题区（念题、开口说、自评），
    // 而会话是点开才载的。和上面预选一个岗位同理：不预开就只能拍到一张空屏，
    // 而空屏证明不了那一屏长什么样
    if panel == .mock, let s = model.sessions.first { await model.openSession(s) }
    // 岗位池的 BOSS 那一栏：`jobs.boss` 右边是详情，`jobs.browser` 右边是浏览器
    // `jobs.web` 是网申那一栏右边换成浏览器
    if panel == .jobs, ["boss", "browser", "web", "agentlog"].contains(subTab) {
        model.poolSource = subTab == "web" ? .portal : .boss
        model.poolBrowser = subTab != "boss"
        await model.loadGroups()
        // 预选的是网申那一栏的第一个；真界面换栏时会清掉它，这里同样不摆
        if let d = model.detail, !model.jobGroups.contains(where: { $0.jobs.contains { $0.jobId == d.jobId } }) {
            model.detail = nil
        }
    }
    // 岗位池首页（没选岗位时右边那一页）。`jobs.agent` 是它的旧名（「让助手采」以前是一张 sheet）
    if panel == .jobs, ["home", "agent"].contains(subTab) { model.detail = nil }
    // 管理模式：每行前面的勾和底下那一条。勾上前两个，看得出勾中是什么样（不删、不写库）
    if panel == .jobs, subTab == "manage" {
        model.poolManaging = true
        model.poolChecked = Set(model.jobGroups.flatMap { $0.jobs.map(\.jobId) }.prefix(2))
    }
    // 助手跑到一半时右栏的进度。真跑一轮要模型和网络，这里摆一份写死的示例（不进库、不开页）
    if panel == .jobs, subTab == "agentlog" { model.agent = AgentRunView.shotSample }
    // 对话进行中的那几屏离屏拍不到（不开麦），CV_SHOT_TALK=<listening|settling|thinking|speaking|editing|paused|idle|wrapup>
    // 把画面摆成那一刻；字是写死的示例，不进库
    if panel == .mock, let p = ProcessInfo.processInfo.environment["CV_SHOT_TALK"] {
        if p == "wrapup" {
            // 收尾清单要有答过的块才画得出来。没有就给第一题存一段示例回答 ——
            // 写操作，只对临时数据目录开（同 CV_SHOT_GENERATE）
            if !model.turns.contains(where: { $0.answer != nil }), let t = model.pendingTurn, let s = model.session {
                _ = try? await model.client.mockSaveAnswer(.init(turnId: t.id, answer: "（示例）我现在大三，做过两个后端项目，主要负责订单和库存。"))
                model.turns = (try? await model.client.ivTurns(s.id)) ?? model.turns
            }
            model.mockWrapUp = true
        } else { model.voice.stage(p) }
    }
    // 投递管线：展开第一条，时间线那块（含备战包那一行）才画得出来
    if panel == .apply, let a = model.pipeline.first { await model.openApplication(a.id) }
    // `apply.auto` 拍自动投递跑完一轮的那一块（官网和 BOSS 各几种结果，写死的示例，不进库、不开页）
    if panel == .apply, subTab == "auto" {
        let pane = AutoApplyPane(model: model, run: .shotSample)
            .padding(16).frame(width: D.column, alignment: .topLeading)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top).background(D.paper)
        return await shoot(pane, size: shotSize(), to: path, model: model)
    }
    // 经历要点的两张 sheet：`claims.create` 拍添加那张，`claims.import` 拍识别结果（写死的示例，不进库）
    if panel == .claims, subTab == "create" {
        return await shoot(NewClaimSheet(model: model) {}.background(D.paper), size: shotSize(), to: path, model: model)
    }
    if panel == .claims, subTab == "import" {
        return await shoot(ImportResumeSheet(model: model, sample: .shotSample) {}.background(D.paper),
                           size: shotSize(), to: path, model: model)
    }
    // 导入 Markdown 是 sheet：`practice.import` 把它（让模型认题那一栏）直接摆出来拍
    if panel == .practice, subTab == "sources" { await model.loadPracticeSources() }
    if panel == .practice, subTab == "import" {
        return await shoot(ImportMdSheet(model: model, byModel: true) {}.background(D.paper),
                           size: shotSize(), to: path, model: model)
    }
    // 知识库：`kb.page` 拍第一页、`kb.raw` 拍第一份原件、`kb.answer` 拍一次提问的回答、`kb.proposal` 拍最近一份待看的提案 ——
    // 提案是 sheet，离屏拍不到，直接把它的内容摆进来（同备战包）
    if panel == .kb {
        switch subTab {
        case "page":
            let want = ProcessInfo.processInfo.environment["CV_SHOT_KB_PAGE"]
            if let p = model.kb?.pages.first(where: { want == nil || $0.slug.contains(want!) }) { await model.openKbPage(p.slug) }
        // CV_SHOT_KB_RAW / CV_SHOT_KB_PAGE=<名字里的一段> 拍指定的那份（看预览渲染得对不对）
        case "raw":
            let want = ProcessInfo.processInfo.environment["CV_SHOT_KB_RAW"]
            if let r = model.kb?.raws.first(where: { want == nil || $0.file.contains(want!) }) { await model.openKbRaw(r.id) }
        // 根上的规则 / 目录 / 日志（CV_SHOT_KB_META=文件名，默认 index.md）
        case "meta": await model.openKbMeta(ProcessInfo.processInfo.environment["CV_SHOT_KB_META"] ?? "index.md")
        // 文件夹里的一张图片（CV_SHOT_KB_IMAGE=相对知识库根的路径）
        case "image": if let rel = ProcessInfo.processInfo.environment["CV_SHOT_KB_IMAGE"] { model.kbFocus = .image(rel) }
        default: break
        }
    }
    // 备战包是 sheet，没有面板入口。CV_SHOT_PREP=1 时打开第一条投递最新的一版，没有就生成一版再拍 ——
    // 生成是写操作，默认不做，只对临时数据目录开（同 CV_WRITE_CHECK）
    if ProcessInfo.processInfo.environment["CV_SHOT_PREP"] == "1", let a = model.pipeline.first {
        // 已经有就打开最新那一版（这样拍得到「材料变了」那一栏），没有才生成
        if let latest = try? await model.client.prepLatest(a.id) { await model.openPrep(latest.id) }
        else { await model.createPrep(a.id) }
        if let v = model.prepPack {
            return await shoot(PrepSheet(model: model, view: v), size: shotSize(), to: path, model: model)
        }
        print("SHOT FAIL 备战包没生成出来：\(model.failure ?? "")"); return 1
    }
    // BOSS 文案要点一下才出。同理预先点一次，否则拍到的只是一个按钮。
    // 模板缩略图也先排好 —— 不然拍到的是一排「排版中」
    if panel == .resume {
        await model.makeBossCopy()
        await model.loadTemplatePreviews()
        // `resume.template` 单独拍右边那一栏（CV_SHOT_TEMPLATE=<模板 id>，默认经典），宽度和版心里一样；
        // `resume.import` 拍导入 —— 离屏拍不到 sheet，单独摆出来拍
        let tid = ProcessInfo.processInfo.environment["CV_SHOT_TEMPLATE"] ?? "classic"
        if subTab == "template", let t = model.templates.first(where: { $0.id == tid }) {
            let pane = TemplatePreviewPane(model: model, template: t)
                .frame(width: D.column - TemplateGallery.listWidth - 1, height: TemplateGallery.height)
                .padding(16).frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top).background(D.paper)
            return await shoot(pane, size: shotSize(), to: path, model: model)
        }
        if subTab == "import" {
            return await shoot(TemplateImportSheet(model: model, open: .constant(true)), size: shotSize(), to: path, model: model)
        }
    }
    // 「这一版」那几块（没进这一版的、进了但上次没讲清的）要生成过一版才画得出来。
    // 生成是写操作 —— 会往库里落一版简历 —— 所以默认不做，只在显式开了
    // CV_SHOT_GENERATE=1 的时候做，而且应该指向一个临时数据目录（同 CV_WRITE_CHECK）
    if panel == .resume, ProcessInfo.processInfo.environment["CV_SHOT_GENERATE"] == "1" {
        await model.generateResume(
            mode: "final", rewrite: false, template: nil,
            jdText: model.detail == nil ? "负责分布式 KV 存储与读路径缓存，熟悉 Go、Raft、LRU 缓存与线性一致性测试。" : nil)
    }
    // 走真实窗口 + cacheDisplay，不用 ImageRenderer：
    // List / ScrollView 底下是 AppKit 控件，ImageRenderer 渲不出来，
    // 只会给一张「不支持」的占位图（黄底红圈，踩过）。
    // 装的是 ShotView 而不是 ContentView —— NavigationSplitView 的 detail 列
    // 是懒创建的，没被选中过就不存在，拍出来右边整块是空的。
    // `CV_SHOT_SIZE=宽x高` 改画布。长表单在 760 高里根本拍不全 ——
    // 而「一屏挤不挤」恰恰是只有看图才知道的那类问题，看不全就等于没看
    let size = shotSize()
    // 事实库还没建起来时拍的是首次启动那一屏 —— 它是真实用户看到的第一眼，
    // 而它在 ShotView 的面板清单里没有位置
    if model.needsSetup {
        return await shoot(SetupView(model: model), size: size, to: path, model: model)
    }
    let home = panel == .jobs && ["home", "agent"].contains(subTab)
    let view = paperHost(ShotView(
        model: model, selected: home ? nil : first, panel: panel, subTab: subTab))
    view.frame = NSRect(origin: .zero, size: size)
    let win = ShotWindow(contentRect: view.frame,
                         styleMask: [.titled, .resizable], backing: .buffered, defer: false)
    win.contentView = view
    // 必须真正上一次屏，AppKit 控件才会有内容。挪到屏幕外，不打扰人
    win.setFrameOrigin(NSPoint(x: -10_000, y: -10_000))
    applyAppearance(win)
    // 必须成为 key window：不然按钮、选中行、输入框全是「非活动」那套灰，
    // 照着那种图调对比度只会把真正的界面调坏
    win.makeKeyAndOrderFront(nil)
    NSApp.activate(ignoringOtherApps: true)
    // 让视图树跑完布局。拍一棵还没填上东西的树同样安安静静
    try? await Task.sleep(nanoseconds: 2_000_000_000)
    view.layoutSubtreeIfNeeded()
    view.display()
    guard let rep = view.bitmapImageRepForCachingDisplay(in: view.bounds) else {
        print("SHOT FAIL 取不到位图"); return 1
    }
    view.cacheDisplay(in: view.bounds, to: rep)
    guard let png = rep.representation(using: .png, properties: [:]) else {
        print("SHOT FAIL 编不出 PNG"); return 1
    }
    try? png.write(to: URL(fileURLWithPath: path))
    await model.client.stop()
    print("SHOT OK \(png.count) 字节 → \(path)")
    return 0
}

/// 截图用的窗口：不让 AppKit 按屏幕高度把它裁掉。
///
/// 带标题栏的窗口上屏时会过一遍 `constrainFrameRect`，被压进屏幕可见区 ——
/// 于是 `CV_SHOT_SIZE=1180x2400` 在一块 1440 高的外接屏上拍出来只有 1303 高，
/// 还不报错，底下几段就这么「拍不全」了（踩过）。挪到屏外本来就不是给人看的，
/// 不需要这层保护
final class ShotWindow: NSWindow {
    override func constrainFrameRect(_ frameRect: NSRect, to screen: NSScreen?) -> NSRect { frameRect }
}

/// 截图画布。默认 1180×760（大致是窗口打开时的样子），
/// `CV_SHOT_SIZE=1180x2200` 可以拍长表单的全貌。
func shotSize() -> NSSize {
    let def = NSSize(width: 1180, height: 760)
    guard let raw = ProcessInfo.processInfo.environment["CV_SHOT_SIZE"] else { return def }
    let parts = raw.lowercased().split(separator: "x")
    guard parts.count == 2, let w = Double(parts[0]), let h = Double(parts[1]),
          w >= 320, h >= 240, w <= 8000, h <= 12000 else { return def }
    return NSSize(width: w, height: h)
}

/// `CV_APPEARANCE=light|dark` 强制外观。
///
/// 不加这个就只能拍到当前系统那一套，而「深色也天然正确」是这套配色的声称 ——
/// 声称不算数，得能拍出来对着看
@MainActor
func applyAppearance(_ win: NSWindow) {
    switch ProcessInfo.processInfo.environment["CV_APPEARANCE"] {
    case "light": win.appearance = NSAppearance(named: .aqua)
    case "dark": win.appearance = NSAppearance(named: .darkAqua)
    default: break
    }
}

/// 单独一屏的离屏渲染（首次启动那一屏用）。
/// 和上面走的是同一条路：真窗口 + cacheDisplay，不用 ImageRenderer
@MainActor
func shoot<V: View>(_ root: V, size: NSSize, to path: String, model: AppModel) async -> Int32 {
    let view = paperHost(root)
    view.frame = NSRect(origin: .zero, size: size)
    let win = ShotWindow(contentRect: view.frame,
                         styleMask: [.titled, .resizable], backing: .buffered, defer: false)
    win.contentView = view
    win.setFrameOrigin(NSPoint(x: -10_000, y: -10_000))
    applyAppearance(win)
    win.makeKeyAndOrderFront(nil)
    NSApp.activate(ignoringOtherApps: true)
    try? await Task.sleep(nanoseconds: 1_500_000_000)
    view.layoutSubtreeIfNeeded()
    // 布局之后把 frame 钉回去：NSHostingView 会按内容自己长高，
    // 长完再 cacheDisplay 就会拍出一张两倍高、内容画了两遍的图（踩过）
    view.frame = NSRect(origin: .zero, size: size)
    view.display()
    guard let rep = view.bitmapImageRepForCachingDisplay(in: view.bounds),
          { view.cacheDisplay(in: view.bounds, to: rep); return true }(),
          let png = rep.representation(using: .png, properties: [:]) else {
        print("SHOT FAIL 取不到位图"); return 1
    }
    try? png.write(to: URL(fileURLWithPath: path))
    await model.client.stop()
    print("SHOT OK \(png.count) 字节 → \(path)")
    return 0
}

/// 菜单栏。
///
/// 手工建窗口、`app.run()` 启动的 App 没有 nib，也就没有菜单 —— 而 ⌘C / ⌘V / ⌘A / ⌘Z
/// 这些快捷键是 AppKit 顺着「编辑」菜单的 key equivalent 转给第一响应者的。
/// 没有这个菜单，整个 App 里（事实库的表单、内置浏览器的登录框）都粘不了东西，
/// 右键菜单倒是能用，所以这个坑很久没被发现（踩过）。`--gui-check` 现在会查它
@MainActor
func installMainMenu() {
    let main = NSMenu()

    let appItem = NSMenuItem()
    let appMenu = NSMenu()
    appMenu.addItem(withTitle: "关于 Chapter & Verse",
                    action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)), keyEquivalent: "")
    appMenu.addItem(.separator())
    appMenu.addItem(withTitle: "隐藏 Chapter & Verse", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
    appMenu.addItem(.separator())
    appMenu.addItem(withTitle: "退出 Chapter & Verse", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
    appItem.submenu = appMenu
    main.addItem(appItem)

    let editItem = NSMenuItem()
    let edit = NSMenu(title: "编辑")
    // undo: / redo: 不是 NSText 的方法，走 NSResponder 的动态分发
    edit.addItem(withTitle: "撤销", action: Selector(("undo:")), keyEquivalent: "z")
    let redo = NSMenuItem(title: "重做", action: Selector(("redo:")), keyEquivalent: "z")
    redo.keyEquivalentModifierMask = [.command, .shift]
    edit.addItem(redo)
    edit.addItem(.separator())
    edit.addItem(withTitle: "剪切", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
    edit.addItem(withTitle: "拷贝", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
    edit.addItem(withTitle: "粘贴", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
    edit.addItem(withTitle: "全选", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
    editItem.submenu = edit
    main.addItem(editItem)

    let windowItem = NSMenuItem()
    let window = NSMenu(title: "窗口")
    window.addItem(withTitle: "最小化", action: #selector(NSWindow.miniaturize(_:)), keyEquivalent: "m")
    window.addItem(withTitle: "关闭", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
    windowItem.submenu = window
    main.addItem(windowItem)

    NSApp.mainMenu = main
    NSApp.windowsMenu = window
}

/// 「编辑」菜单里有没有粘贴。`--gui-check` 用
@MainActor
func hasPasteMenuItem() -> Bool {
    NSApp.mainMenu?.items.contains { top in
        top.submenu?.items.contains { $0.action == #selector(NSText.paste(_:)) } == true
    } == true
}

/// 真正的那个窗口。
///
/// 单独拎出来是为了让 `--gui-check` 和双击启动走**同一段代码** ——
/// 自检要是自己另建一个窗口，它证明的就只是那个窗口
@MainActor
func openMainWindow(_ model: AppModel) -> NSWindow {
    let w = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1180, height: 760),
                     styleMask: [.titled, .closable, .miniaturizable, .resizable],
                     backing: .buffered, defer: false)
    w.title = "Chapter & Verse"
    // 标题栏透明、内容铺到顶：侧栏的灰和正文的纸各自通到窗口上沿，
    // 不再被一条灰色标题栏横着压一刀。窗口标题不显示 —— 侧栏里就是目录，
    // 正文顶上就是面板标题，第三处写名字只是占地方
    w.styleMask.insert(.fullSizeContentView)
    w.titlebarAppearsTransparent = true
    w.titleVisibility = .hidden
    // 代码里 new 出来的 NSWindow 默认关了就释放自己，而 ARC 这边还攥着一份 ——
    // 关窗那一下多释放一次，崩在 NSApplication.run 的 autorelease pool 里（踩过，SIGSEGV）
    w.isReleasedWhenClosed = false
    w.minSize = NSSize(width: 900, height: 560)
    // CV_APPEARANCE=light|dark：真窗口也认，不只 --shot 认。内置浏览器的网页是另一个进程画的，
    // 离屏截图拍不到它 —— 要看两种外观下网页和侧栏摆在一起的样子，只能拍真窗口。没设就跟系统
    applyAppearance(w)
    w.contentView = paperHost(ContentView(model: model))
    w.center()
    // 记住上次的大小和位置。没存过时 center() 的结果就是初值
    w.setFrameAutosaveName("main")
    // 单窗口应用：窗口关了就退出。不然进程和 sidecar 在后台空转，
    // 而 Dock 上点图标也不会再开出窗口（没有实现 reopen）
    NotificationCenter.default.addObserver(forName: NSWindow.willCloseNotification, object: w, queue: .main) { _ in
        NSApp.terminate(nil)
    }
    w.makeKeyAndOrderFront(nil)
    MainWindow.current = w
    return w
}

/// 主窗口的引用。内置浏览器是它里面的一个面板，sidecar 开页时要把这扇窗叫到前面来
enum MainWindow {
    @MainActor static var current: NSWindow?
}

/// `--gui-check`：**照双击那条路启动**，然后问一句「窗口里到底有没有东西」。
///
/// 它和 `--ui-check` 的区别不是检查得更细，而是**入口不同**：`--ui-check`
/// 自己调 `boot()`，所以哪怕真启动路径根本不 boot 它也全绿。这一条走的是
/// `openMainWindow` + 真实启动顺序，谁要是把 boot 挪回视图的 `.task` 里，
/// 它会当场红。
@MainActor
func runGuiCheck(_ model: AppModel) async -> Int32 {
    var out: [String] = []
    var ok = true
    func check(_ label: String, _ pass: Bool, _ detail: String) {
        out.append("  \(label)  \(pass ? "✓" : "✗")  \(detail)")
        if !pass { ok = false }
    }

    if let f = model.failure {
        print("GUI-CHECK FAIL 启动就失败了：\(f)")
        return 1
    }
    // 事实库还没建起来是**正常的首次启动**，不是失败 —— 那时该显示 SetupView
    if model.needsSetup {
        print("GUI-CHECK OK 首次启动：事实库还不存在，停在生成模板那一屏")
        return 0
    }
    check("连上 sidecar", model.context != nil, model.status)
    check("今日读回", model.today != nil,
          model.today.map { "未打分 \(Int($0.unscored))" } ?? "(空)")
    check("岗位池读回", !model.jobs.isEmpty || model.context?.claimCount == 0,
          "\(model.jobs.count) 行")
    check("事实库读回", model.facts != nil,
          model.facts.map { "档案 \($0.profile.fields.count) 字段" } ?? "(空)")
    // 窗口真的在屏幕上 —— 「起来了」和「看得见」是两回事
    check("窗口在屏上", NSApp.windows.contains { $0.isVisible },
          "\(NSApp.windows.count) 个窗口")
    // 没有「编辑」菜单，⌘V 在整个 App 里都是死的 —— 而它看起来只像「这个输入框坏了」
    check("编辑菜单", hasPasteMenuItem(), "⌘C / ⌘V / ⌘A 靠它转发")
    // 主队列活着：app.run() 之后 DispatchQueue.main / Task 仍被排空。能跑到这一行本身已经是证据
    // （这段就在 app.run() 之后的一个 Task 里），再用 asyncAfter 明确验一次
    let alive = await withCheckedContinuation { (c: CheckedContinuation<Bool, Never>) in
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.2) { c.resume(returning: true) }
    }
    check("主队列活着", alive, "app.run() 之后 Task / DispatchQueue.main 仍被排空")
    // 常驻式滚动条会在内置浏览器的页面右边、下边各画一条灰杠
    check("滚动条覆盖式", NSScroller.preferredScrollerStyle == .overlay, "只在滚动时出现，不常驻")
    let queue = await AppModel.checkRendererQueue()
    check("排版器排队", queue.ok, queue.detail)
    // 自动采集的定时器是 boot() 成功之后才排上的 —— 双击那条路没走到那一行，它就永远不会敲
    let target = try? await model.client.sourcesTarget()
    check("自动采集排上了", model.autoTask != nil && target != nil,
          target.map { $0.everyHours > 0 ? "每 \(Int($0.everyHours)) 小时" + ($0.nextAutoAt.map { "，下次 " + Words.clock($0) } ?? "") : "没开自动，只在点「采一遍」时采" } ?? "读不到采集目标")

    print((ok ? "GUI-CHECK OK" : "GUI-CHECK FAIL") + "\n" + out.joined(separator: "\n"))
    await model.client.stop()
    return ok ? 0 : 1
}

@main
struct Main {
    /// **`main()` 必须是同步的。** 之前是 `async`：Darwin 上 async main 用 `dispatch_main()` 驱动，
    /// 于是 `app.run()` 嵌在主队列的一个 block 里面 —— 嵌套的运行循环不能再次排空主队列，
    /// `app.run()` 之后 `Task { @MainActor }`、`DispatchQueue.main.async`、WebKit 的导航回调
    /// **一个都不会执行**，只有运行循环自己的事件（点击、重绘、Timer）还活着。
    /// 症状就是「窗口画着、面板有数据（boot 在 run 之前跑完的）、按钮按下去没反应、网页一片空白」。
    /// 自检模式同理：都放进 Task 里，由 `app.run()` 驱动，跑完 exit
    @MainActor
    static func main() {
        let args = CommandLine.arguments
        // 滚动条只在滚动时出现（覆盖式），不常驻。系统接着鼠标时默认是常驻式，
        // 内置浏览器里一张比视口宽的页会在右边和下边各长出一条灰杠，看着像我们加的。
        // 这是本应用自己域里的偏好，不动系统设置、不往页面里注入任何东西；
        // 必须在任何视图（含 WebKit）起来之前写，AppKit 和 WebContent 进程都是启动时读一次
        UserDefaults.standard.set("WhenScrolling", forKey: "AppleShowScrollBars")
        let app = NSApplication.shared

        if let i = args.firstIndex(of: "--shot"), i + 1 < args.count {
            app.setActivationPolicy(.accessory)
            // `--shot <图> [面板]`，面板名就是 Panel 的 rawValue，默认岗位池。
            // 底下还分栏的面板（练习、面经）写成 `practice.tracks`、`review.recordings`
            let arg = args.count > i + 2 ? args[i + 2] : ""
            let parts = arg.split(separator: ".", maxSplits: 1).map(String.init)
            let wanted = Panel(rawValue: parts.first ?? "") ?? .jobs
            Task { @MainActor in
                exit(await runShot(to: args[i + 1], panel: wanted, subTab: parts.count > 1 ? parts[1] : ""))
            }
            app.run()
            return
        }
        // `--web-check` 要一个看得见的窗口（截图用），所以是 regular，不是 accessory
        if args.contains("--web-check") {
            app.setActivationPolicy(.regular)
            installMainMenu()
            Task { @MainActor in exit(await runWebCheck()) }
            app.run()
            return
        }
        // 照真的那条路跑一轮助手（CollectAgent.swift）。WebKit 要真窗口才画，所以是 regular
        if args.contains("--agent-check") {
            app.setActivationPolicy(.regular)
            installMainMenu()
            Task { @MainActor in exit(await runAgentCheck(args)) }
            app.run()
            return
        }
        // 照「采 BOSS」那条路跑一轮采集（PoolSources.swift）。WebKit 要真窗口才画，所以是 regular
        if args.contains("--collect-check") {
            app.setActivationPolicy(.regular)
            installMainMenu()
            Task { @MainActor in exit(await runCollectCheck(args)) }
            app.run()
            return
        }
        // 招呼语：真模型写几句；CV_GREET_CHAT=1 再在你点开的已有对话里写进去、擦掉，不发（AutoApply.swift）
        if args.contains("--greet-check") {
            app.setActivationPolicy(.regular)
            installMainMenu()
            Task { @MainActor in exit(await runGreetCheck(args)) }
            app.run()
            return
        }
        // 网申助手的真路自检（FormAgent.swift）：真模型、内置浏览器、合成表单
        if args.contains("--form-check") {
            app.setActivationPolicy(.regular)
            installMainMenu()
            // live 模式填完不退出：窗口留给人核对、自己提交（返回 -1）
            Task { @MainActor in let code = await runFormCheck(args); if code >= 0 { exit(code) } }
            app.run()
            return
        }
        if args.contains("--ui-check") {
            app.setActivationPolicy(.accessory)
            Task { @MainActor in exit(await runUICheck()) }
            app.run()
            return
        }
        // 模拟面试的对话逻辑 + 本机中文声音。不开麦、不出声、不起 sidecar（VoiceCheck.swift）
        if args.contains("--voice-check") {
            app.setActivationPolicy(.accessory)
            Task { @MainActor in exit(await runVoiceCheck()) }
            app.run()
            return
        }

        let model = AppModel()
        app.setActivationPolicy(.regular)
        installMainMenu()
        _ = openMainWindow(model)
        app.activate(ignoringOtherApps: true)

        let guiCheck = args.contains("--gui-check")
        if guiCheck {
            // 看门狗走 Timer（运行循环自己的东西）：主队列要是没人排空，底下那个 Task 永远不开始，
            // 自检就会无声地挂住 —— 那正是它要抓的病，所以得有个不靠主队列的东西来报
            Timer.scheduledTimer(withTimeInterval: 25, repeats: false) { _ in
                print("GUI-CHECK FAIL\n  主队列活着  ✗  app.run() 之后 Task 一直没被排上（25 秒）")
                exit(1)
            }
        }
        Task { @MainActor in
            // 到这一行就说明主队列在 app.run() 之后仍被排空 —— 以前到不了
            await model.boot()
            if guiCheck { exit(await runGuiCheck(model)) }
            // CV_OPEN_WEB=<网址>：启动就把内置浏览器开到那一页。给「先登录好再测」和外部驱动用 ——
            // 从外面用辅助功能去点工具条上那颗按钮极不可靠，踩过。只开页，不采集、不登录
            // 走的是详情里「在官网上打开」同一条路：不换栏，右边换成浏览器、目录收起来
            if let u = ProcessInfo.processInfo.environment["CV_OPEN_WEB"], u.hasPrefix("http") {
                model.openInBrowser(u)
            }
        }
        app.run()
    }
}
