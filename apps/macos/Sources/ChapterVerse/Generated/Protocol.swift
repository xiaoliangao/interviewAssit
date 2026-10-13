// 由 scripts/gen-swift-protocol.mjs 从 packages/core/src/protocol/index.ts 生成。
// 不要手改 —— 改 TS 那边然后重新生成（pnpm gen:swift）。
//
// 只生成了当前 SwiftUI 外壳用到的通道；迁移到新面板时把通道名加进命令行参数。
// 这一份的意义是让 core 的类型改动在 Swift 侧变成编译错误，而不是运行时解析失败。

import Foundation

public struct AcceptQuizItem: Codable, Sendable {
    public let file: String
    public let question: String
    public let quote: String
    public let kind: AcceptQuizItem_kind
    public let difficulty: AcceptQuizItem_difficulty?

    public init(file: String, question: String, quote: String, kind: AcceptQuizItem_kind, difficulty: AcceptQuizItem_difficulty? = nil) {
        self.file = file
        self.question = question
        self.quote = quote
        self.kind = kind
        self.difficulty = difficulty
    }
}

/// 取值来自 core，改了这里就编译不过
public enum AcceptQuizItem_difficulty: String, Codable, Sendable, CaseIterable {
    case easy = "easy"
    case medium = "medium"
    case hard = "hard"
}

/// 取值来自 core，改了这里就编译不过
public enum AcceptQuizItem_kind: String, Codable, Sendable, CaseIterable {
    case concept = "concept"
    case algorithm = "algorithm"
    case coding = "coding"
}

public struct AgentGoal: Codable, Sendable {
    public let extra: String
    public let sites: [String]
    public let maxCollect: Double

    public init(extra: String, sites: [String], maxCollect: Double) {
        self.extra = extra
        self.sites = sites
        self.maxCollect = maxCollect
    }
}

public struct AgentRunView: Codable, Sendable {
    public let id: String
    public let goal: AgentGoal
    public let brief: String
    public let done: Bool
    public let stopReason: String?
    public let steps: [AgentStepView]
    public let collected: [AgentRunView_collectedItem]
    public let budget: AgentRunView_budget
    public let provider: String?

    public init(id: String, goal: AgentGoal, brief: String, done: Bool, stopReason: String? = nil, steps: [AgentStepView], collected: [AgentRunView_collectedItem], budget: AgentRunView_budget, provider: String? = nil) {
        self.id = id
        self.goal = goal
        self.brief = brief
        self.done = done
        self.stopReason = stopReason
        self.steps = steps
        self.collected = collected
        self.budget = budget
        self.provider = provider
    }
}

public struct AgentRunView_budget: Codable, Sendable {
    public let steps: Double
    public let stepsMax: Double
    public let opens: Double
    public let opensMax: Double
    public let clicks: Double
    public let clicksMax: Double
    public let collected: Double
    public let collectMax: Double

    public init(steps: Double, stepsMax: Double, opens: Double, opensMax: Double, clicks: Double, clicksMax: Double, collected: Double, collectMax: Double) {
        self.steps = steps
        self.stepsMax = stepsMax
        self.opens = opens
        self.opensMax = opensMax
        self.clicks = clicks
        self.clicksMax = clicksMax
        self.collected = collected
        self.collectMax = collectMax
    }
}

public struct AgentRunView_collectedItem: Codable, Sendable {
    public let jobId: String
    public let title: String
    public let company: String
    public let finalScore: Double?
    public let why: String

    public init(jobId: String, title: String, company: String, finalScore: Double? = nil, why: String) {
        self.jobId = jobId
        self.title = title
        self.company = company
        self.finalScore = finalScore
        self.why = why
    }
}

public struct AgentSetup: Codable, Sendable {
    public let sites: [AgentSite]
    public let defaultSites: [String]
    public let preferences: [String]

    public init(sites: [AgentSite], defaultSites: [String], preferences: [String]) {
        self.sites = sites
        self.defaultSites = defaultSites
        self.preferences = preferences
    }
}

public struct AgentSite: Codable, Sendable {
    public let id: String
    public let label: String
    public let via: AgentSite_via
    public let note: String

    public init(id: String, label: String, via: AgentSite_via, note: String) {
        self.id = id
        self.label = label
        self.via = via
        self.note = note
    }
}

/// 取值来自 core，改了这里就编译不过
public enum AgentSite_via: String, Codable, Sendable, CaseIterable {
    case api = "api"
    case browser = "browser"
}

public struct AgentStepView: Codable, Sendable {
    public let n: Double
    public let thought: String
    public let did: String
    public let result: String
    public let ok: Bool

    public init(n: Double, thought: String, did: String, result: String, ok: Bool) {
        self.n = n
        self.thought = thought
        self.did = did
        self.result = result
        self.ok = ok
    }
}

public struct AppContext: Codable, Sendable {
    public let dataDir: String
    public let dbPath: String
    public let rubricFile: String?
    public let rubricVersion: String?
    public let rubricError: String?
    public let profileVersion: String
    public let factsOk: Bool
    public let factsErrors: Double
    public let claimCount: Double
    public let sourceCount: Double

    public init(dataDir: String, dbPath: String, rubricFile: String? = nil, rubricVersion: String? = nil, rubricError: String? = nil, profileVersion: String, factsOk: Bool, factsErrors: Double, claimCount: Double, sourceCount: Double) {
        self.dataDir = dataDir
        self.dbPath = dbPath
        self.rubricFile = rubricFile
        self.rubricVersion = rubricVersion
        self.rubricError = rubricError
        self.profileVersion = profileVersion
        self.factsOk = factsOk
        self.factsErrors = factsErrors
        self.claimCount = claimCount
        self.sourceCount = sourceCount
    }
}

public struct ApplicationProvenance: Codable, Sendable {
    public let approval: ApprovalRow?
    public let materialsMatch: Bool?
    public let mismatch: [String]

    public init(approval: ApprovalRow? = nil, materialsMatch: Bool? = nil, mismatch: [String]) {
        self.approval = approval
        self.materialsMatch = materialsMatch
        self.mismatch = mismatch
    }
}

public struct ApplyAddEventArg0: Codable, Sendable {
    public let applicationId: String
    public let type: String
    public let occurredAt: String?
    public let detail: String?

    public init(applicationId: String, type: String, occurredAt: String? = nil, detail: String? = nil) {
        self.applicationId = applicationId
        self.type = type
        self.occurredAt = occurredAt
        self.detail = detail
    }
}

public struct ApplyConfirmEventResult: Codable, Sendable {
    public let applicationId: String
    public let type: String

    public init(applicationId: String, type: String) {
        self.applicationId = applicationId
        self.type = type
    }
}

/// 取值来自 core，改了这里就编译不过
public enum ApplyFunnelArg0: String, Codable, Sendable, CaseIterable {
    case score = "score"
    case channel = "channel"
    case role = "role"
    case version = "version"
}

public struct ApplyRecordArg0: Codable, Sendable {
    public let postingId: String
    public let channel: String
    public let resumePath: String
    public let greeting: String?
    public let overrideCooldown: Bool?
    public let resumeVersionId: String?

    public init(postingId: String, channel: String, resumePath: String, greeting: String? = nil, overrideCooldown: Bool? = nil, resumeVersionId: String? = nil) {
        self.postingId = postingId
        self.channel = channel
        self.resumePath = resumePath
        self.greeting = greeting
        self.overrideCooldown = overrideCooldown
        self.resumeVersionId = resumeVersionId
    }
}

public struct ApplyRecordResult: Codable, Sendable {
    public let id: String
    public let snapshots: [ApplyRecordResult_snapshotsItem]

    public init(id: String, snapshots: [ApplyRecordResult_snapshotsItem]) {
        self.id = id
        self.snapshots = snapshots
    }
}

public struct ApplyRecordResult_snapshotsItem: Codable, Sendable {
    public let kind: String
    public let sha256: String

    public init(kind: String, sha256: String) {
        self.kind = kind
        self.sha256 = sha256
    }
}

public struct ApprovalRow: Codable, Sendable {
    public let id: String
    public let actor: String
    public let gesture: String
    public let postingId: String
    public let resumeSha256: String?
    public let jdSha256: String?
    public let greetingSha256: String?
    public let resumeVersionId: String?
    public let approvedAt: String
    public let note: String?
    public let usedBy: String?

    public init(id: String, actor: String, gesture: String, postingId: String, resumeSha256: String? = nil, jdSha256: String? = nil, greetingSha256: String? = nil, resumeVersionId: String? = nil, approvedAt: String, note: String? = nil, usedBy: String? = nil) {
        self.id = id
        self.actor = actor
        self.gesture = gesture
        self.postingId = postingId
        self.resumeSha256 = resumeSha256
        self.jdSha256 = jdSha256
        self.greetingSha256 = greetingSha256
        self.resumeVersionId = resumeVersionId
        self.approvedAt = approvedAt
        self.note = note
        self.usedBy = usedBy
    }
}

public struct AppSnapshot: Codable, Sendable {
    public let hasResume: Bool
    public let resumeBytes: Double
    public let jd: String?
    public let greeting: String?
    public let forms: [AppSnapshot_formsItem]

    public init(hasResume: Bool, resumeBytes: Double, jd: String? = nil, greeting: String? = nil, forms: [AppSnapshot_formsItem]) {
        self.hasResume = hasResume
        self.resumeBytes = resumeBytes
        self.jd = jd
        self.greeting = greeting
        self.forms = forms
    }
}

public struct AppSnapshot_formsItem: Codable, Sendable {
    public let domain: String
    public let url: String?
    public let data: JSONValue?

    public init(domain: String, url: String? = nil, data: JSONValue? = nil) {
        self.domain = domain
        self.url = url
        self.data = data
    }
}

public struct AttemptResult: Codable, Sendable {
    public let counted: Bool
    public let reason: String
    public let dueInDays: Double?
    public let nextReviewAt: String?

    public init(counted: Bool, reason: String, dueInDays: Double? = nil, nextReviewAt: String? = nil) {
        self.counted = counted
        self.reason = reason
        self.dueInDays = dueInDays
        self.nextReviewAt = nextReviewAt
    }
}

public struct AutoApplyItem: Codable, Sendable {
    public let jobId: String
    public let company: String
    public let title: String
    public let channel: AutoApplyItem_channel
    public let status: AutoApplyItem_status
    public let why: String?
    public let url: String?
    public let tabId: String?
    public let form: FormAgentView?
    public let consented: [String]
    public let applicationId: String?
    public let resumeLabel: String?
    public let greeting: GreetingDraft?

    public init(jobId: String, company: String, title: String, channel: AutoApplyItem_channel, status: AutoApplyItem_status, why: String? = nil, url: String? = nil, tabId: String? = nil, form: FormAgentView? = nil, consented: [String], applicationId: String? = nil, resumeLabel: String? = nil, greeting: GreetingDraft? = nil) {
        self.jobId = jobId
        self.company = company
        self.title = title
        self.channel = channel
        self.status = status
        self.why = why
        self.url = url
        self.tabId = tabId
        self.form = form
        self.consented = consented
        self.applicationId = applicationId
        self.resumeLabel = resumeLabel
        self.greeting = greeting
    }
}

/// 取值来自 core，改了这里就编译不过
public enum AutoApplyItem_channel: String, Codable, Sendable, CaseIterable {
    case portal = "portal"
    case boss = "boss"
}

/// 取值来自 core，改了这里就编译不过
public enum AutoApplyItem_status: String, Codable, Sendable, CaseIterable {
    case failed = "failed"
    case pending = "pending"
    case skipped = "skipped"
    case review = "review"
    case opening = "opening"
    case filling = "filling"
    case submitting = "submitting"
    case submitted = "submitted"
    case unconfirmed = "unconfirmed"
}

public struct AutoApplyStartArg0: Codable, Sendable {
    public let mode: AutoApplyStartArg0_mode

    public init(mode: AutoApplyStartArg0_mode) {
        self.mode = mode
    }
}

/// 取值来自 core，改了这里就编译不过
public enum AutoApplyStartArg0_mode: String, Codable, Sendable, CaseIterable {
    case review = "review"
    case direct = "direct"
}

public struct AutoApplyView: Codable, Sendable {
    public let runId: String
    public let mode: AutoApplyView_mode
    public let items: [AutoApplyItem]
    public let cursor: Double
    public let done: Bool
    public let stop: AutoApplyView_stop?
    public let message: String?
    public let deferred: Double

    public init(runId: String, mode: AutoApplyView_mode, items: [AutoApplyItem], cursor: Double, done: Bool, stop: AutoApplyView_stop? = nil, message: String? = nil, deferred: Double) {
        self.runId = runId
        self.mode = mode
        self.items = items
        self.cursor = cursor
        self.done = done
        self.stop = stop
        self.message = message
        self.deferred = deferred
    }
}

/// 取值来自 core，改了这里就编译不过
public enum AutoApplyView_mode: String, Codable, Sendable, CaseIterable {
    case review = "review"
    case direct = "direct"
}

/// 取值来自 core，改了这里就编译不过
public enum AutoApplyView_stop: String, Codable, Sendable, CaseIterable {
    case error = "error"
    case done = "done"
    case stopped = "stopped"
    case login = "login"
    case risk = "risk"
}

public struct AutoEditRow: Codable, Sendable {
    public let eventId: Double
    public let claimId: String
    public let sourceFact: String
    public let field: AutoEditRow_field
    public let from: String?
    public let to: String?
    public let source: String
    public let occurredAt: String
    public let turnId: String?
    public let review: AutoEditRow_review?

    public init(eventId: Double, claimId: String, sourceFact: String, field: AutoEditRow_field, from: String? = nil, to: String? = nil, source: String, occurredAt: String, turnId: String? = nil, review: AutoEditRow_review? = nil) {
        self.eventId = eventId
        self.claimId = claimId
        self.sourceFact = sourceFact
        self.field = field
        self.from = from
        self.to = to
        self.source = source
        self.occurredAt = occurredAt
        self.turnId = turnId
        self.review = review
    }
}

/// 取值来自 core，改了这里就编译不过
public enum AutoEditRow_field: String, Codable, Sendable, CaseIterable {
    case responsibility_level = "responsibility_level"
    case verification_status = "verification_status"
}

public struct AutoEditRow_review: Codable, Sendable {
    public let decision: AutoEditRow_review_decision
    public let note: String?
    public let reviewedAt: String

    public init(decision: AutoEditRow_review_decision, note: String? = nil, reviewedAt: String) {
        self.decision = decision
        self.note = note
        self.reviewedAt = reviewedAt
    }
}

/// 取值来自 core，改了这里就编译不过
public enum AutoEditRow_review_decision: String, Codable, Sendable, CaseIterable {
    case kept = "kept"
    case reverted = "reverted"
}

public struct AutoTickResult: Codable, Sendable {
    public let everyHours: Double
    public let ran: [SourceRunResult]
    public let skipped: [AutoTickResult_skippedItem]
    public let scored: Double
    public let maintenance: MaintenanceReport?

    public init(everyHours: Double, ran: [SourceRunResult], skipped: [AutoTickResult_skippedItem], scored: Double, maintenance: MaintenanceReport? = nil) {
        self.everyHours = everyHours
        self.ran = ran
        self.skipped = skipped
        self.scored = scored
        self.maintenance = maintenance
    }
}

public struct AutoTickResult_skippedItem: Codable, Sendable {
    public let sourceId: String
    public let reason: String

    public init(sourceId: String, reason: String) {
        self.sourceId = sourceId
        self.reason = reason
    }
}

public struct BackupCounts: Codable, Sendable {
    public let claims: Double
    public let applications: Double
    public let questions: Double
    public let reviews: Double
    public let sessions: Double
    public let artifacts: Double
    public let jobs: Double

    public init(claims: Double, applications: Double, questions: Double, reviews: Double, sessions: Double, artifacts: Double, jobs: Double) {
        self.claims = claims
        self.applications = applications
        self.questions = questions
        self.reviews = reviews
        self.sessions = sessions
        self.artifacts = artifacts
        self.jobs = jobs
    }
}

public struct BackupCreateArg0: Codable, Sendable {
    public let withAudio: Bool?

    public init(withAudio: Bool? = nil) {
        self.withAudio = withAudio
    }
}

public struct BackupCreateResult: Codable, Sendable {
    public let dest: String
    public let fileCount: Double
    public let bytes: Double
    public let counts: BackupCounts
    public let excluded: [BackupCreateResult_excludedItem]

    public init(dest: String, fileCount: Double, bytes: Double, counts: BackupCounts, excluded: [BackupCreateResult_excludedItem]) {
        self.dest = dest
        self.fileCount = fileCount
        self.bytes = bytes
        self.counts = counts
        self.excluded = excluded
    }
}

public struct BackupCreateResult_excludedItem: Codable, Sendable {
    public let what: String
    public let why: String

    public init(what: String, why: String) {
        self.what = what
        self.why = why
    }
}

public struct BackupPickResult: Codable, Sendable {
    public let dir: String
    public let ok: Bool
    public let createdAt: String
    public let counts: BackupCounts
    public let fileCount: Double
    public let schemaHead: String?
    public let missing: [String]
    public let corrupt: [String]
    public let extra: Double

    public init(dir: String, ok: Bool, createdAt: String, counts: BackupCounts, fileCount: Double, schemaHead: String? = nil, missing: [String], corrupt: [String], extra: Double) {
        self.dir = dir
        self.ok = ok
        self.createdAt = createdAt
        self.counts = counts
        self.fileCount = fileCount
        self.schemaHead = schemaHead
        self.missing = missing
        self.corrupt = corrupt
        self.extra = extra
    }
}

public struct BackupRestoreResult: Codable, Sendable {
    public let movedAside: String?
    public let invalidated: [String]

    public init(movedAside: String? = nil, invalidated: [String]) {
        self.movedAside = movedAside
        self.invalidated = invalidated
    }
}

public struct BossCopy: Codable, Sendable {
    public let jobId: String?
    public let fields: [BossField]
    public let keywords: BossCopy_keywords
    public let excluded: [BossCopy_excludedItem]
    public let limits: BossLimits
    public let note: String?

    public init(jobId: String? = nil, fields: [BossField], keywords: BossCopy_keywords, excluded: [BossCopy_excludedItem], limits: BossLimits, note: String? = nil) {
        self.jobId = jobId
        self.fields = fields
        self.keywords = keywords
        self.excluded = excluded
        self.limits = limits
        self.note = note
    }
}

public struct BossCopy_excludedItem: Codable, Sendable {
    public let claimId: String
    public let reason: String

    public init(claimId: String, reason: String) {
        self.claimId = claimId
        self.reason = reason
    }
}

public struct BossCopy_keywords: Codable, Sendable {
    public let use: [String]
    public let skip: [String]

    public init(use: [String], skip: [String]) {
        self.use = use
        self.skip = skip
    }
}

public struct BossCopyArg0: Codable, Sendable {
    public let jobId: String?

    public init(jobId: String? = nil) {
        self.jobId = jobId
    }
}

public struct BossField: Codable, Sendable {
    public let key: BossField_key
    public let title: String
    public let text: String
    public let chars: Double
    public let max: Double
    public let min: Double?
    public let over: Bool
    public let short: Bool
    public let claimIds: [String]
    public let dropped: [String]

    public init(key: BossField_key, title: String, text: String, chars: Double, max: Double, min: Double? = nil, over: Bool, short: Bool, claimIds: [String], dropped: [String]) {
        self.key = key
        self.title = title
        self.text = text
        self.chars = chars
        self.max = max
        self.min = min
        self.over = over
        self.short = short
        self.claimIds = claimIds
        self.dropped = dropped
    }
}

/// 取值来自 core，改了这里就编译不过
public enum BossField_key: String, Codable, Sendable, CaseIterable {
    case advantage = "advantage"
    case project = "project"
}

public struct BossLimits: Codable, Sendable {
    public let advantageMax: Double
    public let advantageMin: Double
    public let projectMax: Double
    public let experienceMax: Double?
    public let source: String

    public init(advantageMax: Double, advantageMin: Double, projectMax: Double, experienceMax: Double? = nil, source: String) {
        self.advantageMax = advantageMax
        self.advantageMin = advantageMin
        self.projectMax = projectMax
        self.experienceMax = experienceMax
        self.source = source
    }
}

public struct BridgeStatus: Codable, Sendable {
    public let ok: Bool
    public let detail: String
    public let install: String

    public init(ok: Bool, detail: String, install: String) {
        self.ok = ok
        self.detail = detail
        self.install = install
    }
}

public struct ChatWriteCheck: Codable, Sendable {
    public let url: String
    public let root: Bool
    public let empty: Bool
    public let input: Bool
    public let header: String
    public let mine: Double
    public let wrote: Bool
    public let readBack: String
    public let send: Bool
    public let cleared: Bool
    public let error: String?

    public init(url: String, root: Bool, empty: Bool, input: Bool, header: String, mine: Double, wrote: Bool, readBack: String, send: Bool, cleared: Bool, error: String? = nil) {
        self.url = url
        self.root = root
        self.empty = empty
        self.input = input
        self.header = header
        self.mine = mine
        self.wrote = wrote
        self.readBack = readBack
        self.send = send
        self.cleared = cleared
        self.error = error
    }
}

public struct ChooseKbFolderResult: Codable, Sendable {
    public let folder: KbFolderInfo
    public let pages: Double
    public let raws: Double

    public init(folder: KbFolderInfo, pages: Double, raws: Double) {
        self.folder = folder
        self.pages = pages
        self.raws = raws
    }
}

public struct ClaimDetailsInput: Codable, Sendable {
    public let decision: String?
    public let difficulty: String?
    public let verification: String?
    public let result: String?

    public init(decision: String? = nil, difficulty: String? = nil, verification: String? = nil, result: String? = nil) {
        self.decision = decision
        self.difficulty = difficulty
        self.verification = verification
        self.result = result
    }
}

public struct ClaimDraftInput: Codable, Sendable {
    public let sourceFact: String
    public let wording: String?
    public let boundary: String
    public let level: ClaimDraftInput_level
    public let section: String?
    public let tags: [String]?
    public let visibility: ClaimDraftInput_visibility?

    public init(sourceFact: String, wording: String? = nil, boundary: String, level: ClaimDraftInput_level, section: String? = nil, tags: [String]? = nil, visibility: ClaimDraftInput_visibility? = nil) {
        self.sourceFact = sourceFact
        self.wording = wording
        self.boundary = boundary
        self.level = level
        self.section = section
        self.tags = tags
        self.visibility = visibility
    }
}

/// 取值来自 core，改了这里就编译不过
public enum ClaimDraftInput_level: String, Codable, Sendable, CaseIterable {
    case 参与 = "参与"
    case 负责模块 = "负责模块"
    case 主导方案或交付 = "主导方案或交付"
    case 项目负责人 = "项目负责人"
}

/// 取值来自 core，改了这里就编译不过
public enum ClaimDraftInput_visibility: String, Codable, Sendable, CaseIterable {
    case `public` = "public"
    case `private` = "private"
    case nda = "nda"
}

public struct ClaimDrillStat: Codable, Sendable {
    public let claimId: String
    public let fact: String
    public let level: ClaimDrillStat_level
    public let status: ClaimDrillStat_status
    public let asked: Double
    public let solid: Double
    public let failed: Double
    public let lastAsked: String?
    public let readiness: ClaimDrillStat_readiness

    public init(claimId: String, fact: String, level: ClaimDrillStat_level, status: ClaimDrillStat_status, asked: Double, solid: Double, failed: Double, lastAsked: String? = nil, readiness: ClaimDrillStat_readiness) {
        self.claimId = claimId
        self.fact = fact
        self.level = level
        self.status = status
        self.asked = asked
        self.solid = solid
        self.failed = failed
        self.lastAsked = lastAsked
        self.readiness = readiness
    }
}

/// 取值来自 core，改了这里就编译不过
public enum ClaimDrillStat_level: String, Codable, Sendable, CaseIterable {
    case 参与 = "参与"
    case 负责模块 = "负责模块"
    case 主导方案或交付 = "主导方案或交付"
    case 项目负责人 = "项目负责人"
}

/// 取值来自 core，改了这里就编译不过
public enum ClaimDrillStat_readiness: String, Codable, Sendable, CaseIterable {
    case untested = "untested"
    case solid = "solid"
    case shaky = "shaky"
    case failed = "failed"
}

/// 取值来自 core，改了这里就编译不过
public enum ClaimDrillStat_status: String, Codable, Sendable, CaseIterable {
    case 已确认 = "已确认"
    case 待确认 = "待确认"
    case 已过期 = "已过期"
    case 不采用 = "不采用"
}

public struct ClaimEventRow: Codable, Sendable {
    public let id: Double
    public let field: String
    public let from: String?
    public let to: String?
    public let source: String
    public let note: String?
    public let occurredAt: String

    public init(id: Double, field: String, from: String? = nil, to: String? = nil, source: String, note: String? = nil, occurredAt: String) {
        self.id = id
        self.field = field
        self.from = from
        self.to = to
        self.source = source
        self.note = note
        self.occurredAt = occurredAt
    }
}

public struct ClaimFieldChange: Codable, Sendable {
    public let claimId: String
    public let field: ClaimFieldChange_field
    public let from: String
    public let to: String
    public let file: String

    public init(claimId: String, field: ClaimFieldChange_field, from: String, to: String, file: String) {
        self.claimId = claimId
        self.field = field
        self.from = from
        self.to = to
        self.file = file
    }
}

/// 取值来自 core，改了这里就编译不过
public enum ClaimFieldChange_field: String, Codable, Sendable, CaseIterable {
    case responsibility_level = "responsibility_level"
    case verification_status = "verification_status"
    case last_verified = "last_verified"
    case candidate_wording = "candidate_wording"
    case boundary = "boundary"
    case interview_details = "interview_details"
}

public struct ClaimReadiness: Codable, Sendable {
    public let claimId: String
    public let state: ClaimReadiness_state
    public let lastTestedAt: String?
    public let lastSource: ClaimReadiness_lastSource?
    public let lastSessionLabel: String?
    public let real: ReadinessCounts
    public let mock: ReadinessCounts
    public let needsReview: Bool

    public init(claimId: String, state: ClaimReadiness_state, lastTestedAt: String? = nil, lastSource: ClaimReadiness_lastSource? = nil, lastSessionLabel: String? = nil, real: ReadinessCounts, mock: ReadinessCounts, needsReview: Bool) {
        self.claimId = claimId
        self.state = state
        self.lastTestedAt = lastTestedAt
        self.lastSource = lastSource
        self.lastSessionLabel = lastSessionLabel
        self.real = real
        self.mock = mock
        self.needsReview = needsReview
    }
}

/// 取值来自 core，改了这里就编译不过
public enum ClaimReadiness_lastSource: String, Codable, Sendable, CaseIterable {
    case real_interview = "real_interview"
    case mock_interview = "mock_interview"
    case manual = "manual"
}

/// 取值来自 core，改了这里就编译不过
public enum ClaimReadiness_state: String, Codable, Sendable, CaseIterable {
    case untested = "untested"
    case solid = "solid"
    case shaky = "shaky"
    case failed = "failed"
}

public struct ClaimRow: Codable, Sendable {
    public let id: String
    public let sourceFact: String
    public let wording: String?
    public let level: String
    public let status: String
    public let boundary: String
    public let boundaryTodo: Bool
    public let section: String?
    public let visibility: String
    public let lastVerified: String?
    public let tags: [String]
    public let riskNotes: String?
    public let evidence: ClaimRow_evidence?
    public let details: [ClaimRow_detailsItem]
    public let pendingMetrics: [String]
    public let sourcePath: String?
    public let events: [ClaimEventRow]
    public let readiness: ClaimReadiness

    public init(id: String, sourceFact: String, wording: String? = nil, level: String, status: String, boundary: String, boundaryTodo: Bool, section: String? = nil, visibility: String, lastVerified: String? = nil, tags: [String], riskNotes: String? = nil, evidence: ClaimRow_evidence? = nil, details: [ClaimRow_detailsItem], pendingMetrics: [String], sourcePath: String? = nil, events: [ClaimEventRow], readiness: ClaimReadiness) {
        self.id = id
        self.sourceFact = sourceFact
        self.wording = wording
        self.level = level
        self.status = status
        self.boundary = boundary
        self.boundaryTodo = boundaryTodo
        self.section = section
        self.visibility = visibility
        self.lastVerified = lastVerified
        self.tags = tags
        self.riskNotes = riskNotes
        self.evidence = evidence
        self.details = details
        self.pendingMetrics = pendingMetrics
        self.sourcePath = sourcePath
        self.events = events
        self.readiness = readiness
    }
}

public struct ClaimRow_detailsItem: Codable, Sendable {
    public let key: String
    public let label: String
    public let value: String?

    public init(key: String, label: String, value: String? = nil) {
        self.key = key
        self.label = label
        self.value = value
    }
}

public struct ClaimRow_evidence: Codable, Sendable {
    public let repo: String?
    public let modules: [String]
    public let prs: [String]
    public let commits: [String]
    public let filesTouched: [String]
    public let authorShare: Double?

    public init(repo: String? = nil, modules: [String], prs: [String], commits: [String], filesTouched: [String], authorShare: Double? = nil) {
        self.repo = repo
        self.modules = modules
        self.prs = prs
        self.commits = commits
        self.filesTouched = filesTouched
        self.authorShare = authorShare
    }
}

public struct ClaimsCreateResult: Codable, Sendable {
    public let id: String

    public init(id: String) {
        self.id = id
    }
}

public struct ClaimSection: Codable, Sendable {
    public let name: String
    public let kind: ClaimSection_kind

    public init(name: String, kind: ClaimSection_kind) {
        self.name = name
        self.kind = kind
    }
}

/// 取值来自 core，改了这里就编译不过
public enum ClaimSection_kind: String, Codable, Sendable, CaseIterable {
    case project = "project"
    case work = "work"
    case intern = "intern"
}

public struct ClaimsImportResumeArg0: Codable, Sendable {
    public let text: String
    public let items: [ResumeImportPick]

    public init(text: String, items: [ResumeImportPick]) {
        self.text = text
        self.items = items
    }
}

/// 取值来自 core，改了这里就编译不过
public enum ClaimsReviewAutoEditArg1: String, Codable, Sendable, CaseIterable {
    case kept = "kept"
    case reverted = "reverted"
}

/// 取值来自 core，改了这里就编译不过
public enum ClaimsReviseReadinessArg1: String, Codable, Sendable, CaseIterable {
    case solid = "solid"
    case shaky = "shaky"
    case failed = "failed"
}

/// 取值来自 core，改了这里就编译不过
public enum ClaimsSetLevelArg1: String, Codable, Sendable, CaseIterable {
    case 参与 = "参与"
    case 负责模块 = "负责模块"
    case 主导方案或交付 = "主导方案或交付"
    case 项目负责人 = "项目负责人"
}

public struct ClaimStats: Codable, Sendable {
    public let total: Double
    public let byStatus: [String: Double]
    public let usable: Double
    public let withEvidence: Double
    public let noDetails: Double

    public init(total: Double, byStatus: [String: Double], usable: Double, withEvidence: Double, noDetails: Double) {
        self.total = total
        self.byStatus = byStatus
        self.usable = usable
        self.withEvidence = withEvidence
        self.noDetails = noDetails
    }
}

public struct CollectTargetView: Codable, Sendable {
    public let seeking: CollectTargetView_seeking?
    public let cities: [String]
    public let keywords: [String]
    public let everyHours: Double
    public let lastAutoAt: String?
    public let nextAutoAt: String?

    public init(seeking: CollectTargetView_seeking? = nil, cities: [String], keywords: [String], everyHours: Double, lastAutoAt: String? = nil, nextAutoAt: String? = nil) {
        self.seeking = seeking
        self.cities = cities
        self.keywords = keywords
        self.everyHours = everyHours
        self.lastAutoAt = lastAutoAt
        self.nextAutoAt = nextAutoAt
    }
}

/// 取值来自 core，改了这里就编译不过
public enum CollectTargetView_seeking: String, Codable, Sendable, CaseIterable {
    case 实习 = "实习"
    case 校招 = "校招"
    case 社招 = "社招"
}

public struct Component: Codable, Sendable {
    public let score: Double
    public let max_score: Double
    public let evidence: String
    public let jd_quote: String?
    public let suspicious: Bool?

    public init(score: Double, max_score: Double, evidence: String, jd_quote: String? = nil, suspicious: Bool? = nil) {
        self.score = score
        self.max_score = max_score
        self.evidence = evidence
        self.jd_quote = jd_quote
        self.suspicious = suspicious
    }
}

public struct ConnectionTest: Codable, Sendable {
    public let ok: Bool
    public let latencyMs: Double
    public let detail: String
    public let model: String?

    public init(ok: Bool, latencyMs: Double, detail: String, model: String? = nil) {
        self.ok = ok
        self.latencyMs = latencyMs
        self.detail = detail
        self.model = model
    }
}

public struct CooldownHit: Codable, Sendable {
    public let blocked: Bool
    public let reason: String
    public let daysAgo: Double?

    public init(blocked: Bool, reason: String, daysAgo: Double? = nil) {
        self.blocked = blocked
        self.reason = reason
        self.daysAgo = daysAgo
    }
}

public struct DailyAcceptArg0: Codable, Sendable {
    public let items: [AcceptQuizItem]
    public let toToday: Bool?

    public init(items: [AcceptQuizItem], toToday: Bool? = nil) {
        self.items = items
        self.toToday = toToday
    }
}

public struct DailyAcceptResult: Codable, Sendable {
    public let added: Double
    public let duplicates: Double
    public let rejected: Double
    public let ids: [String]

    public init(added: Double, duplicates: Double, rejected: Double, ids: [String]) {
        self.added = added
        self.duplicates = duplicates
        self.rejected = rejected
        self.ids = ids
    }
}

public struct DailyDigest: Codable, Sendable {
    public let day: String
    public let summary: String
    public let weak: [DailyDigest_weakItem]
    public let next: [String]
    public let provider: String
    public let visibility: DailyDigest_visibility
    public let attempts: Double

    public init(day: String, summary: String, weak: [DailyDigest_weakItem], next: [String], provider: String, visibility: DailyDigest_visibility, attempts: Double) {
        self.day = day
        self.summary = summary
        self.weak = weak
        self.next = next
        self.provider = provider
        self.visibility = visibility
        self.attempts = attempts
    }
}

/// 取值来自 core，改了这里就编译不过
public enum DailyDigest_visibility: String, Codable, Sendable, CaseIterable {
    case `public` = "public"
    case `private` = "private"
    case nda = "nda"
}

public struct DailyDigest_weakItem: Codable, Sendable {
    public let topic: String
    public let why: String
    public let page: String?
    public let file: String?

    public init(topic: String, why: String, page: String? = nil, file: String? = nil) {
        self.topic = topic
        self.why = why
        self.page = page
        self.file = file
    }
}

public struct DailyItem: Codable, Sendable {
    public let questionId: String
    public let seq: Double
    public let reason: DailyItem_reason
    public let content: String
    public let topic: String?
    public let kind: DailyItem_kind
    public let kbPage: String?
    public let kbFile: String?
    public let kbTitle: String?
    public let sourceRef: String
    public let done: Bool
    public let grade: Double?

    public init(questionId: String, seq: Double, reason: DailyItem_reason, content: String, topic: String? = nil, kind: DailyItem_kind, kbPage: String? = nil, kbFile: String? = nil, kbTitle: String? = nil, sourceRef: String, done: Bool, grade: Double? = nil) {
        self.questionId = questionId
        self.seq = seq
        self.reason = reason
        self.content = content
        self.topic = topic
        self.kind = kind
        self.kbPage = kbPage
        self.kbFile = kbFile
        self.kbTitle = kbTitle
        self.sourceRef = sourceRef
        self.done = done
        self.grade = grade
    }
}

/// 取值来自 core，改了这里就编译不过
public enum DailyItem_kind: String, Codable, Sendable, CaseIterable {
    case concept = "concept"
    case algorithm = "algorithm"
    case coding = "coding"
}

/// 取值来自 core，改了这里就编译不过
public enum DailyItem_reason: String, Codable, Sendable, CaseIterable {
    case weak = "weak"
    case due = "due"
    case fresh = "fresh"
    case kb_card = "kb_card"
    case kb_new = "kb_new"
}

public struct DailyQuizArg0: Codable, Sendable {
    public let kind: DailyQuizArg0_kind
    public let count: Double
    public let files: [String]?

    public init(kind: DailyQuizArg0_kind, count: Double, files: [String]? = nil) {
        self.kind = kind
        self.count = count
        self.files = files
    }
}

/// 取值来自 core，改了这里就编译不过
public enum DailyQuizArg0_kind: String, Codable, Sendable, CaseIterable {
    case concept = "concept"
    case algorithm = "algorithm"
    case coding = "coding"
}

public struct DailySet: Codable, Sendable {
    public let day: String
    public let conceptTarget: Double
    public let algorithmTarget: Double
    public let items: [DailyItem]
    public let short: DailySet_short
    public let done: Double
    public let digest: DailyDigest?

    public init(day: String, conceptTarget: Double, algorithmTarget: Double, items: [DailyItem], short: DailySet_short, done: Double, digest: DailyDigest? = nil) {
        self.day = day
        self.conceptTarget = conceptTarget
        self.algorithmTarget = algorithmTarget
        self.items = items
        self.short = short
        self.done = done
        self.digest = digest
    }
}

public struct DailySet_short: Codable, Sendable {
    public let concept: Double
    public let algorithm: Double

    public init(concept: Double, algorithm: Double) {
        self.concept = concept
        self.algorithm = algorithm
    }
}

public struct DeleteJobsResult: Codable, Sendable {
    public let deleted: [DeleteJobsResult_deletedItem]
    public let kept: [DeleteJobsResult_keptItem]
    public let forgotten: Double

    public init(deleted: [DeleteJobsResult_deletedItem], kept: [DeleteJobsResult_keptItem], forgotten: Double) {
        self.deleted = deleted
        self.kept = kept
        self.forgotten = forgotten
    }
}

public struct DeleteJobsResult_deletedItem: Codable, Sendable {
    public let jobId: String
    public let title: String
    public let company: String

    public init(jobId: String, title: String, company: String) {
        self.jobId = jobId
        self.title = title
        self.company = company
    }
}

public struct DeleteJobsResult_keptItem: Codable, Sendable {
    public let jobId: String
    public let title: String
    public let company: String
    public let why: String

    public init(jobId: String, title: String, company: String, why: String) {
        self.jobId = jobId
        self.title = title
        self.company = company
        self.why = why
    }
}

public struct DetectResult: Codable, Sendable {
    public let verdict: DetectResult_verdict
    public let system: String?
    public let company: String?
    public let explain: String
    public let draft: SourceDraft?
    public let homepage: String?

    public init(verdict: DetectResult_verdict, system: String? = nil, company: String? = nil, explain: String, draft: SourceDraft? = nil, homepage: String? = nil) {
        self.verdict = verdict
        self.system = system
        self.company = company
        self.explain = explain
        self.draft = draft
        self.homepage = homepage
    }
}

/// 取值来自 core，改了这里就编译不过
public enum DetectResult_verdict: String, Codable, Sendable, CaseIterable {
    case unknown = "unknown"
    case ready = "ready"
    case needs_ua = "needs_ua"
    case unsupported = "unsupported"
}

public struct DomainView: Codable, Sendable {
    public let id: String
    public let name: String
    public let note: String
    public let roles: [DomainView_rolesItem]
    public let roleLabels: [String: String]
    public let skillGroups: [DomainView_skillGroupsItem]
    public let skillLabel: String
    public let evidence: DomainView_evidence
    public let questionKinds: [DomainView_questionKindsItem]

    public init(id: String, name: String, note: String, roles: [DomainView_rolesItem], roleLabels: [String: String], skillGroups: [DomainView_skillGroupsItem], skillLabel: String, evidence: DomainView_evidence, questionKinds: [DomainView_questionKindsItem]) {
        self.id = id
        self.name = name
        self.note = note
        self.roles = roles
        self.roleLabels = roleLabels
        self.skillGroups = skillGroups
        self.skillLabel = skillLabel
        self.evidence = evidence
        self.questionKinds = questionKinds
    }
}

public struct DomainView_evidence: Codable, Sendable {
    public let codeRepos: Bool
    public let portfolio: Bool
    public let publications: Bool

    public init(codeRepos: Bool, portfolio: Bool, publications: Bool) {
        self.codeRepos = codeRepos
        self.portfolio = portfolio
        self.publications = publications
    }
}

public struct DomainView_questionKindsItem: Codable, Sendable {
    public let value: String
    public let label: String
    public let note: String

    public init(value: String, label: String, note: String) {
        self.value = value
        self.label = label
        self.note = note
    }
}

public struct DomainView_rolesItem: Codable, Sendable {
    public let value: String
    public let label: String

    public init(value: String, label: String) {
        self.value = value
        self.label = label
    }
}

public struct DomainView_skillGroupsItem: Codable, Sendable {
    public let label: String
    public let items: [String]

    public init(label: String, items: [String]) {
        self.label = label
        self.items = items
    }
}

public struct DrillAcceptExpandedArg0: Codable, Sendable {
    public let content: String
    public let fromId: String
    public let seeking: DrillAcceptExpandedArg0_seeking
    public let difficulty: DrillAcceptExpandedArg0_difficulty

    public init(content: String, fromId: String, seeking: DrillAcceptExpandedArg0_seeking, difficulty: DrillAcceptExpandedArg0_difficulty) {
        self.content = content
        self.fromId = fromId
        self.seeking = seeking
        self.difficulty = difficulty
    }
}

/// 取值来自 core，改了这里就编译不过
public enum DrillAcceptExpandedArg0_difficulty: String, Codable, Sendable, CaseIterable {
    case easy = "easy"
    case medium = "medium"
    case hard = "hard"
}

/// 取值来自 core，改了这里就编译不过
public enum DrillAcceptExpandedArg0_seeking: String, Codable, Sendable, CaseIterable {
    case 实习 = "实习"
    case 校招 = "校招"
    case 社招 = "社招"
}

public struct DrillAcceptExpandedResult: Codable, Sendable {
    public let id: String
    public let created: Bool

    public init(id: String, created: Bool) {
        self.id = id
        self.created = created
    }
}

public struct DrillAddArg0: Codable, Sendable {
    public let content: String
    public let topic: String?
    public let sourceType: String
    public let sourceRef: String
    public let kind: DrillAddArg0_kind?
    public let difficulty: DrillAddArg0_difficulty?
    public let url: String?

    public init(content: String, topic: String? = nil, sourceType: String, sourceRef: String, kind: DrillAddArg0_kind? = nil, difficulty: DrillAddArg0_difficulty? = nil, url: String? = nil) {
        self.content = content
        self.topic = topic
        self.sourceType = sourceType
        self.sourceRef = sourceRef
        self.kind = kind
        self.difficulty = difficulty
        self.url = url
    }
}

/// 取值来自 core，改了这里就编译不过
public enum DrillAddArg0_difficulty: String, Codable, Sendable, CaseIterable {
    case easy = "easy"
    case medium = "medium"
    case hard = "hard"
}

/// 取值来自 core，改了这里就编译不过
public enum DrillAddArg0_kind: String, Codable, Sendable, CaseIterable {
    case concept = "concept"
    case algorithm = "algorithm"
    case coding = "coding"
}

public struct DrillAddResult: Codable, Sendable {
    public let id: String
    public let created: Bool
    public let upgraded: Bool

    public init(id: String, created: Bool, upgraded: Bool) {
        self.id = id
        self.created = created
        self.upgraded = upgraded
    }
}

public struct DrillBoard: Codable, Sendable {
    public let total: Double
    public let dueNow: Double
    public let byTopic: [DrillBoard_byTopicItem]
    public let byCredibility: [String: Double]
    public let weakest: [DrillBoard_weakestItem]
    public let todayGraded: Double

    public init(total: Double, dueNow: Double, byTopic: [DrillBoard_byTopicItem], byCredibility: [String: Double], weakest: [DrillBoard_weakestItem], todayGraded: Double) {
        self.total = total
        self.dueNow = dueNow
        self.byTopic = byTopic
        self.byCredibility = byCredibility
        self.weakest = weakest
        self.todayGraded = todayGraded
    }
}

public struct DrillBoard_byTopicItem: Codable, Sendable {
    public let topic: String
    public let total: Double
    public let due: Double

    public init(topic: String, total: Double, due: Double) {
        self.topic = topic
        self.total = total
        self.due = due
    }
}

public struct DrillBoard_weakestItem: Codable, Sendable {
    public let id: String
    public let content: String
    public let origin: String?
    public let lastGrade: Double?

    public init(id: String, content: String, origin: String? = nil, lastGrade: Double? = nil) {
        self.id = id
        self.content = content
        self.origin = origin
        self.lastGrade = lastGrade
    }
}

public struct DrillExpandArg0: Codable, Sendable {
    public let seeking: DrillExpandArg0_seeking
    public let difficulty: DrillExpandArg0_difficulty
    public let topic: String?
    public let kind: String?
    public let max: Double?

    public init(seeking: DrillExpandArg0_seeking, difficulty: DrillExpandArg0_difficulty, topic: String? = nil, kind: String? = nil, max: Double? = nil) {
        self.seeking = seeking
        self.difficulty = difficulty
        self.topic = topic
        self.kind = kind
        self.max = max
    }
}

/// 取值来自 core，改了这里就编译不过
public enum DrillExpandArg0_difficulty: String, Codable, Sendable, CaseIterable {
    case easy = "easy"
    case medium = "medium"
    case hard = "hard"
}

/// 取值来自 core，改了这里就编译不过
public enum DrillExpandArg0_seeking: String, Codable, Sendable, CaseIterable {
    case 实习 = "实习"
    case 校招 = "校招"
    case 社招 = "社招"
}

public struct DrillGradeResult: Codable, Sendable {
    public let dueInDays: Double
    public let nextReviewAt: String

    public init(dueInDays: Double, nextReviewAt: String) {
        self.dueInDays = dueInDays
        self.nextReviewAt = nextReviewAt
    }
}

public struct DrillImportMdArg0: Codable, Sendable {
    public let lines: [Double]?
    public let kind: String?
    public let fromRealInterview: Bool?

    public init(lines: [Double]? = nil, kind: String? = nil, fromRealInterview: Bool? = nil) {
        self.lines = lines
        self.kind = kind
        self.fromRealInterview = fromRealInterview
    }
}

public struct DrillImportMdLlmArg0: Codable, Sendable {
    public let items: [DrillImportMdLlmArg0_itemsItem]
    public let kind: String?
    public let fromRealInterview: Bool?

    public init(items: [DrillImportMdLlmArg0_itemsItem], kind: String? = nil, fromRealInterview: Bool? = nil) {
        self.items = items
        self.kind = kind
        self.fromRealInterview = fromRealInterview
    }
}

public struct DrillImportMdLlmArg0_itemsItem: Codable, Sendable {
    public let content: String
    public let quote: String
    public let answer: String?
    public let topic: String?

    public init(content: String, quote: String, answer: String? = nil, topic: String? = nil) {
        self.content = content
        self.quote = quote
        self.answer = answer
        self.topic = topic
    }
}

public struct DrillImportMdLlmResult: Codable, Sendable {
    public let added: Double
    public let skippedDuplicates: Double
    public let rejected: Double

    public init(added: Double, skippedDuplicates: Double, rejected: Double) {
        self.added = added
        self.skippedDuplicates = skippedDuplicates
        self.rejected = rejected
    }
}

public struct DrillImportMdResult: Codable, Sendable {
    public let added: Double
    public let skippedDuplicates: Double
    public let sourceRef: String

    public init(added: Double, skippedDuplicates: Double, sourceRef: String) {
        self.added = added
        self.skippedDuplicates = skippedDuplicates
        self.sourceRef = sourceRef
    }
}

public struct DrillParseMdLlmArg0: Codable, Sendable {
    public let `public`: Bool?
    public let pick: Bool?

    public init(`public`: Bool? = nil, pick: Bool? = nil) {
        self.`public` = `public`
        self.pick = pick
    }
}

public struct DueQuestion: Codable, Sendable {
    public let id: String
    public let content: String
    public let topic: String?
    public let sourceType: DueQuestion_sourceType
    public let sourceRef: String
    public let credibility: DueQuestion_credibility
    public let claimId: String?
    public let answerStandard: String?
    public let answerMine: String?
    public let origin: String?
    public let repetitions: Double
    public let nextReviewAt: String

    public init(id: String, content: String, topic: String? = nil, sourceType: DueQuestion_sourceType, sourceRef: String, credibility: DueQuestion_credibility, claimId: String? = nil, answerStandard: String? = nil, answerMine: String? = nil, origin: String? = nil, repetitions: Double, nextReviewAt: String) {
        self.id = id
        self.content = content
        self.topic = topic
        self.sourceType = sourceType
        self.sourceRef = sourceRef
        self.credibility = credibility
        self.claimId = claimId
        self.answerStandard = answerStandard
        self.answerMine = answerMine
        self.origin = origin
        self.repetitions = repetitions
        self.nextReviewAt = nextReviewAt
    }
}

/// 取值来自 core，改了这里就编译不过
public enum DueQuestion_credibility: String, Codable, Sendable, CaseIterable {
    case verified = "verified"
    case secondhand = "secondhand"
    case unverified = "unverified"
}

/// 取值来自 core，改了这里就编译不过
public enum DueQuestion_sourceType: String, Codable, Sendable, CaseIterable {
    case real_interview = "real_interview"
    case manual = "manual"
    case web_scrape = "web_scrape"
    case claim_derived = "claim_derived"
    case official_doc = "official_doc"
}

public struct ElementRef: Codable, Sendable {
    public let ref: String
    public let tag: String
    public let type: String?
    public let name: String?
    public let id: String?
    public let label: String?
    public let placeholder: String?
    public let nearby: String?
    public let required: Bool?
    public let readonly: Bool?
    public let maxLength: Double?
    public let value: String?
    public let options: [String]?

    public init(ref: String, tag: String, type: String? = nil, name: String? = nil, id: String? = nil, label: String? = nil, placeholder: String? = nil, nearby: String? = nil, required: Bool? = nil, readonly: Bool? = nil, maxLength: Double? = nil, value: String? = nil, options: [String]? = nil) {
        self.ref = ref
        self.tag = tag
        self.type = type
        self.name = name
        self.id = id
        self.label = label
        self.placeholder = placeholder
        self.nearby = nearby
        self.required = required
        self.readonly = readonly
        self.maxLength = maxLength
        self.value = value
        self.options = options
    }
}

public struct EngineInfo: Codable, Sendable {
    public let engine: EngineInfo_engine
    public let bin: String
    public let model: String

    public init(engine: EngineInfo_engine, bin: String, model: String) {
        self.engine = engine
        self.bin = bin
        self.model = model
    }
}

/// 取值来自 core，改了这里就编译不过
public enum EngineInfo_engine: String, Codable, Sendable, CaseIterable {
    case apple_speech = "apple-speech"
    case whisper_cpp = "whisper-cpp"
    case faster_whisper = "faster-whisper"
}

public struct EngineStatus: Codable, Sendable {
    public let engine: EngineInfo?
    public let label: String?
    public let hint: String
    public let space: String?
    public let canInstallSystemModel: Bool

    public init(engine: EngineInfo? = nil, label: String? = nil, hint: String, space: String? = nil, canInstallSystemModel: Bool) {
        self.engine = engine
        self.label = label
        self.hint = hint
        self.space = space
        self.canInstallSystemModel = canInstallSystemModel
    }
}

public struct EventProposal: Codable, Sendable {
    public let messageId: String
    public let subject: String
    public let from: String
    public let date: String
    public let category: EventProposal_category?
    public let eventType: String?
    public let applicationId: String?
    public let candidates: Double
    public let company: String?
    public let blocked: String

    public init(messageId: String, subject: String, from: String, date: String, category: EventProposal_category? = nil, eventType: String? = nil, applicationId: String? = nil, candidates: Double, company: String? = nil, blocked: String) {
        self.messageId = messageId
        self.subject = subject
        self.from = from
        self.date = date
        self.category = category
        self.eventType = eventType
        self.applicationId = applicationId
        self.candidates = candidates
        self.company = company
        self.blocked = blocked
    }
}

/// 取值来自 core，改了这里就编译不过
public enum EventProposal_category: String, Codable, Sendable, CaseIterable {
    case application_ack = "application_ack"
    case interview_invite = "interview_invite"
    case rejection = "rejection"
    case offer = "offer"
    case assessment = "assessment"
    case recruiter_outreach = "recruiter_outreach"
    case unrelated = "unrelated"
}

public struct ExpandResult: Codable, Sendable {
    public let proposals: [ProposedQuestion]
    public let basedOn: [ExpandResult_basedOnItem]
    public let dropped: [ExpandResult_droppedItem]
    public let provider: String
    public let visibility: ExpandResult_visibility

    public init(proposals: [ProposedQuestion], basedOn: [ExpandResult_basedOnItem], dropped: [ExpandResult_droppedItem], provider: String, visibility: ExpandResult_visibility) {
        self.proposals = proposals
        self.basedOn = basedOn
        self.dropped = dropped
        self.provider = provider
        self.visibility = visibility
    }
}

public struct ExpandResult_basedOnItem: Codable, Sendable {
    public let id: String
    public let content: String

    public init(id: String, content: String) {
        self.id = id
        self.content = content
    }
}

public struct ExpandResult_droppedItem: Codable, Sendable {
    public let reason: String
    public let text: String

    public init(reason: String, text: String) {
        self.reason = reason
        self.text = text
    }
}

/// 取值来自 core，改了这里就编译不过
public enum ExpandResult_visibility: String, Codable, Sendable, CaseIterable {
    case `public` = "public"
    case `private` = "private"
    case nda = "nda"
}

public struct ExtractedTurn: Codable, Sendable {
    public let question: String
    public let answer: String
    public let startSec: Double?

    public init(question: String, answer: String, startSec: Double? = nil) {
        self.question = question
        self.answer = answer
        self.startSec = startSec
    }
}

public struct ExtractedTurns: Codable, Sendable {
    public let turns: [ExtractedTurn]
    public let provider: String
    public let model: String

    public init(turns: [ExtractedTurn], provider: String, model: String) {
        self.turns = turns
        self.provider = provider
        self.model = model
    }
}

public struct Facets: Codable, Sendable {
    public let roleFamilies: [String]
    public let platforms: [String]
    public let cities: [String]

    public init(roleFamilies: [String], platforms: [String], cities: [String]) {
        self.roleFamilies = roleFamilies
        self.platforms = platforms
        self.cities = cities
    }
}

public struct FactsEnsureResult: Codable, Sendable {
    public let created: Double

    public init(created: Double) {
        self.created = created
    }
}

/// 取值来自 core，改了这里就编译不过
public enum FactsFieldStatusArg1: String, Codable, Sendable, CaseIterable {
    case pending = "pending"
    case filled = "filled"
    case ignored = "ignored"
}

public struct FactsView: Codable, Sendable {
    public let profile: ProfileDraft
    public let profileFile: String
    public let fieldRequests: [FieldRequest]
    public let rubric: RubricDraft
    public let rubricFile: String?
    public let findings: [Finding]
    public let domain: DomainView
    public let domains: [FactsView_domainsItem]
    public let stackCatalog: [FactsView_stackCatalogItem]
    public let roleChoices: [FactsView_roleChoicesItem]
    public let provinces: [FactsView_provincesItem]

    public init(profile: ProfileDraft, profileFile: String, fieldRequests: [FieldRequest], rubric: RubricDraft, rubricFile: String? = nil, findings: [Finding], domain: DomainView, domains: [FactsView_domainsItem], stackCatalog: [FactsView_stackCatalogItem], roleChoices: [FactsView_roleChoicesItem], provinces: [FactsView_provincesItem]) {
        self.profile = profile
        self.profileFile = profileFile
        self.fieldRequests = fieldRequests
        self.rubric = rubric
        self.rubricFile = rubricFile
        self.findings = findings
        self.domain = domain
        self.domains = domains
        self.stackCatalog = stackCatalog
        self.roleChoices = roleChoices
        self.provinces = provinces
    }
}

public struct FactsView_domainsItem: Codable, Sendable {
    public let id: String
    public let name: String
    public let note: String

    public init(id: String, name: String, note: String) {
        self.id = id
        self.name = name
        self.note = note
    }
}

public struct FactsView_provincesItem: Codable, Sendable {
    public let name: String
    public let cities: [String]

    public init(name: String, cities: [String]) {
        self.name = name
        self.cities = cities
    }
}

public struct FactsView_roleChoicesItem: Codable, Sendable {
    public let value: String
    public let label: String

    public init(value: String, label: String) {
        self.value = value
        self.label = label
    }
}

public struct FactsView_stackCatalogItem: Codable, Sendable {
    public let label: String
    public let items: [String]

    public init(label: String, items: [String]) {
        self.label = label
        self.items = items
    }
}

public struct FieldRequest: Codable, Sendable {
    public let key: String
    public let label: String
    public let fieldClass: String
    public let firstDomain: String?
    public let lastDomain: String?
    public let seenCount: Double
    public let example: String?
    public let status: FieldRequest_status
    public let firstSeenAt: String
    public let lastSeenAt: String

    public init(key: String, label: String, fieldClass: String, firstDomain: String? = nil, lastDomain: String? = nil, seenCount: Double, example: String? = nil, status: FieldRequest_status, firstSeenAt: String, lastSeenAt: String) {
        self.key = key
        self.label = label
        self.fieldClass = fieldClass
        self.firstDomain = firstDomain
        self.lastDomain = lastDomain
        self.seenCount = seenCount
        self.example = example
        self.status = status
        self.firstSeenAt = firstSeenAt
        self.lastSeenAt = lastSeenAt
    }
}

/// 取值来自 core，改了这里就编译不过
public enum FieldRequest_status: String, Codable, Sendable, CaseIterable {
    case pending = "pending"
    case filled = "filled"
    case ignored = "ignored"
}

public struct Finding: Codable, Sendable {
    public let severity: Finding_severity
    public let file: String
    public let `where`: String?
    public let message: String
    public let hint: String?

    public init(severity: Finding_severity, file: String, `where`: String? = nil, message: String, hint: String? = nil) {
        self.severity = severity
        self.file = file
        self.`where` = `where`
        self.message = message
        self.hint = hint
    }
}

/// 取值来自 core，改了这里就编译不过
public enum Finding_severity: String, Codable, Sendable, CaseIterable {
    case error = "error"
    case warn = "warn"
    case info = "info"
}

public struct FindSiteView: Codable, Sendable {
    public let id: String
    public let company: String
    public let done: Bool
    public let stopReason: String?
    public let steps: [AgentStepView]
    public let result: DetectResult?
    public let budget: FindSiteView_budget
    public let provider: String?

    public init(id: String, company: String, done: Bool, stopReason: String? = nil, steps: [AgentStepView], result: DetectResult? = nil, budget: FindSiteView_budget, provider: String? = nil) {
        self.id = id
        self.company = company
        self.done = done
        self.stopReason = stopReason
        self.steps = steps
        self.result = result
        self.budget = budget
        self.provider = provider
    }
}

public struct FindSiteView_budget: Codable, Sendable {
    public let steps: Double
    public let stepsMax: Double
    public let searches: Double
    public let searchesMax: Double
    public let opens: Double
    public let opensMax: Double

    public init(steps: Double, stepsMax: Double, searches: Double, searchesMax: Double, opens: Double, opensMax: Double) {
        self.steps = steps
        self.stepsMax = stepsMax
        self.searches = searches
        self.searchesMax = searchesMax
        self.opens = opens
        self.opensMax = opensMax
    }
}

public struct FixtureCheckItem: Codable, Sendable {
    public let field: String
    public let ok: Bool
    public let want: JSONValue?
    public let got: JSONValue?

    public init(field: String, ok: Bool, want: JSONValue? = nil, got: JSONValue? = nil) {
        self.field = field
        self.ok = ok
        self.want = want
        self.got = got
    }
}

public struct FollowUpResult: Codable, Sendable {
    public let turnId: String
    public let question: String
    public let basis: String
    public let round: Double

    public init(turnId: String, question: String, basis: String, round: Double) {
        self.turnId = turnId
        self.question = question
        self.basis = basis
        self.round = round
    }
}

public struct FormAgentCheckArg0: Codable, Sendable {
    public let tabId: String
    public let fixtureId: String
    public let resumePath: String

    public init(tabId: String, fixtureId: String, resumePath: String) {
        self.tabId = tabId
        self.fixtureId = fixtureId
        self.resumePath = resumePath
    }
}

public struct FormAgentFilled: Codable, Sendable {
    public let field: String
    public let key: String
    public let item: String
    public let value: String
    public let decision: Bool

    public init(field: String, key: String, item: String, value: String, decision: Bool) {
        self.field = field
        self.key = key
        self.item = item
        self.value = value
        self.decision = decision
    }
}

public struct FormAgentLine: Codable, Sendable {
    public let ok: Bool
    public let text: String

    public init(ok: Bool, text: String) {
        self.ok = ok
        self.text = text
    }
}

public struct FormAgentStartArg0: Codable, Sendable {
    public let tabId: String
    public let jobHint: String?

    public init(tabId: String, jobHint: String? = nil) {
        self.tabId = tabId
        self.jobHint = jobHint
    }
}

public struct FormAgentStepView: Codable, Sendable {
    public let n: Double
    public let thought: String
    public let lines: [FormAgentLine]

    public init(n: Double, thought: String, lines: [FormAgentLine]) {
        self.n = n
        self.thought = thought
        self.lines = lines
    }
}

public struct FormAgentView: Codable, Sendable {
    public let runId: String
    public let url: String
    public let title: String
    public let step: Double
    public let maxSteps: Double
    public let done: Bool
    public let stop: FormAgentView_stop?
    public let message: String?
    public let steps: [FormAgentStepView]
    public let filled: [FormAgentFilled]
    public let uploaded: String?
    public let resume: FormAgentView_resume?
    public let left: [FormAgentView_leftItem]
    public let failed: [FormAgentView_failedItem]
    public let requiredEmpty: [String]
    public let job: FormAgentView_job?
    public let fillId: String?
    public let submitted: Bool

    public init(runId: String, url: String, title: String, step: Double, maxSteps: Double, done: Bool, stop: FormAgentView_stop? = nil, message: String? = nil, steps: [FormAgentStepView], filled: [FormAgentFilled], uploaded: String? = nil, resume: FormAgentView_resume? = nil, left: [FormAgentView_leftItem], failed: [FormAgentView_failedItem], requiredEmpty: [String], job: FormAgentView_job? = nil, fillId: String? = nil, submitted: Bool) {
        self.runId = runId
        self.url = url
        self.title = title
        self.step = step
        self.maxSteps = maxSteps
        self.done = done
        self.stop = stop
        self.message = message
        self.steps = steps
        self.filled = filled
        self.uploaded = uploaded
        self.resume = resume
        self.left = left
        self.failed = failed
        self.requiredEmpty = requiredEmpty
        self.job = job
        self.fillId = fillId
        self.submitted = submitted
    }
}

public struct FormAgentView_failedItem: Codable, Sendable {
    public let field: String
    public let why: String

    public init(field: String, why: String) {
        self.field = field
        self.why = why
    }
}

public struct FormAgentView_job: Codable, Sendable {
    public let jobId: String
    public let company: String
    public let title: String

    public init(jobId: String, company: String, title: String) {
        self.jobId = jobId
        self.company = company
        self.title = title
    }
}

public struct FormAgentView_leftItem: Codable, Sendable {
    public let field: String
    public let why: String

    public init(field: String, why: String) {
        self.field = field
        self.why = why
    }
}

public struct FormAgentView_resume: Codable, Sendable {
    public let label: String
    public let kind: FormAgentView_resume_kind

    public init(label: String, kind: FormAgentView_resume_kind) {
        self.label = label
        self.kind = kind
    }
}

/// 取值来自 core，改了这里就编译不过
public enum FormAgentView_resume_kind: String, Codable, Sendable, CaseIterable {
    case other = "other"
    case job = "job"
    case general = "general"
    case given = "given"
}

/// 取值来自 core，改了这里就编译不过
public enum FormAgentView_stop: String, Codable, Sendable, CaseIterable {
    case error = "error"
    case done = "done"
    case stopped = "stopped"
    case budget = "budget"
    case invalid = "invalid"
    case stuck = "stuck"
}

public struct FormCheckReport: Codable, Sendable {
    public let fixture: String
    public let title: String
    public let ok: Bool
    public let items: [FixtureCheckItem]
    public let events: [String]
    public let view: FormAgentView
    public let ms: Double

    public init(fixture: String, title: String, ok: Bool, items: [FixtureCheckItem], events: [String], view: FormAgentView, ms: Double) {
        self.fixture = fixture
        self.title = title
        self.ok = ok
        self.items = items
        self.events = events
        self.view = view
        self.ms = ms
    }
}

public struct FormFillArg0: Codable, Sendable {
    public let planId: String
    public let checked: [String]
    public let texts: [String: String]

    public init(planId: String, checked: [String], texts: [String: String]) {
        self.planId = planId
        self.checked = checked
        self.texts = texts
    }
}

public struct FormFillOutcome: Codable, Sendable {
    public let fillId: String?
    public let filled: [FormFillOutcome_filledItem]
    public let uploaded: [FormFillOutcome_uploadedItem]
    public let left: [FormFillOutcome_leftItem]
    public let failed: [FormFillOutcome_failedItem]
    public let job: FormFillOutcome_job?
    public let submitted: Bool

    public init(fillId: String? = nil, filled: [FormFillOutcome_filledItem], uploaded: [FormFillOutcome_uploadedItem], left: [FormFillOutcome_leftItem], failed: [FormFillOutcome_failedItem], job: FormFillOutcome_job? = nil, submitted: Bool) {
        self.fillId = fillId
        self.filled = filled
        self.uploaded = uploaded
        self.left = left
        self.failed = failed
        self.job = job
        self.submitted = submitted
    }
}

public struct FormFillOutcome_failedItem: Codable, Sendable {
    public let ref: String
    public let label: String
    public let error: String

    public init(ref: String, label: String, error: String) {
        self.ref = ref
        self.label = label
        self.error = error
    }
}

public struct FormFillOutcome_filledItem: Codable, Sendable {
    public let ref: String
    public let label: String
    public let value: String

    public init(ref: String, label: String, value: String) {
        self.ref = ref
        self.label = label
        self.value = value
    }
}

public struct FormFillOutcome_job: Codable, Sendable {
    public let jobId: String
    public let company: String
    public let title: String
    public let from: FormFillOutcome_job_from

    public init(jobId: String, company: String, title: String, from: FormFillOutcome_job_from) {
        self.jobId = jobId
        self.company = company
        self.title = title
        self.from = from
    }
}

/// 取值来自 core，改了这里就编译不过
public enum FormFillOutcome_job_from: String, Codable, Sendable, CaseIterable {
    case page = "page"
    case selected = "selected"
}

public struct FormFillOutcome_leftItem: Codable, Sendable {
    public let ref: String
    public let label: String
    public let why: String
    public let required: Bool

    public init(ref: String, label: String, why: String, required: Bool) {
        self.ref = ref
        self.label = label
        self.why = why
        self.required = required
    }
}

public struct FormFillOutcome_uploadedItem: Codable, Sendable {
    public let ref: String
    public let fileName: String

    public init(ref: String, fileName: String) {
        self.ref = ref
        self.fileName = fileName
    }
}

public struct FormFixtureView: Codable, Sendable {
    public let html: String
    public let title: String
    public let id: String
    public let baseUrl: String

    public init(html: String, title: String, id: String, baseUrl: String) {
        self.html = html
        self.title = title
        self.id = id
        self.baseUrl = baseUrl
    }
}

public struct FormReview: Codable, Sendable {
    public let planId: String
    public let url: String
    public let domain: String
    public let title: String
    public let job: FormReview_job?
    public let resume: FormReview_resume?
    public let fields: [FormReviewField]
    public let excludedClaims: Double

    public init(planId: String, url: String, domain: String, title: String, job: FormReview_job? = nil, resume: FormReview_resume? = nil, fields: [FormReviewField], excludedClaims: Double) {
        self.planId = planId
        self.url = url
        self.domain = domain
        self.title = title
        self.job = job
        self.resume = resume
        self.fields = fields
        self.excludedClaims = excludedClaims
    }
}

public struct FormReview_job: Codable, Sendable {
    public let jobId: String
    public let company: String
    public let title: String
    public let from: FormReview_job_from

    public init(jobId: String, company: String, title: String, from: FormReview_job_from) {
        self.jobId = jobId
        self.company = company
        self.title = title
        self.from = from
    }
}

/// 取值来自 core，改了这里就编译不过
public enum FormReview_job_from: String, Codable, Sendable, CaseIterable {
    case page = "page"
    case selected = "selected"
}

public struct FormReview_resume: Codable, Sendable {
    public let label: String
    public let fileName: String
    public let bytes: Double

    public init(label: String, fileName: String, bytes: Double) {
        self.label = label
        self.fileName = fileName
        self.bytes = bytes
    }
}

public struct FormReviewField: Codable, Sendable {
    public let ref: String
    public let label: String
    public let kind: FormReviewField_kind
    public let value: String?
    public let suggestion: FormReviewField_suggestion?
    public let maxLength: Double?
    public let note: String?
    public let current: String?
    public let required: Bool
    public let checked: Bool

    public init(ref: String, label: String, kind: FormReviewField_kind, value: String? = nil, suggestion: FormReviewField_suggestion? = nil, maxLength: Double? = nil, note: String? = nil, current: String? = nil, required: Bool, checked: Bool) {
        self.ref = ref
        self.label = label
        self.kind = kind
        self.value = value
        self.suggestion = suggestion
        self.maxLength = maxLength
        self.note = note
        self.current = current
        self.required = required
        self.checked = checked
    }
}

/// 取值来自 core，改了这里就编译不过
public enum FormReviewField_kind: String, Codable, Sendable, CaseIterable {
    case unknown = "unknown"
    case copy = "copy"
    case upload = "upload"
    case write = "write"
    case yours = "yours"
}

public struct FormReviewField_suggestion: Codable, Sendable {
    public let text: String
    public let chars: Double
    public let claimIds: [String]

    public init(text: String, chars: Double, claimIds: [String]) {
        self.text = text
        self.chars = chars
        self.claimIds = claimIds
    }
}

public struct FrozenClaim: Codable, Sendable {
    public let id: String
    public let sourceFact: String
    public let wording: String?
    public let level: String
    public let status: String
    public let boundary: String
    public let visibility: String
    public let metrics: [FrozenClaim_metricsItem]
    public let details: [String: String]
    public let modules: [String]
    public let repo: String?

    public init(id: String, sourceFact: String, wording: String? = nil, level: String, status: String, boundary: String, visibility: String, metrics: [FrozenClaim_metricsItem], details: [String: String], modules: [String], repo: String? = nil) {
        self.id = id
        self.sourceFact = sourceFact
        self.wording = wording
        self.level = level
        self.status = status
        self.boundary = boundary
        self.visibility = visibility
        self.metrics = metrics
        self.details = details
        self.modules = modules
        self.repo = repo
    }
}

public struct FrozenClaim_metricsItem: Codable, Sendable {
    public let name: String
    public let before: Double?
    public let after: Double?
    public let unit: String?
    public let status: String

    public init(name: String, before: Double? = nil, after: Double? = nil, unit: String? = nil, status: String) {
        self.name = name
        self.before = before
        self.after = after
        self.unit = unit
        self.status = status
    }
}

public struct FrozenPrepPackView: Codable, Sendable {
    public let jd: FrozenPrepPackView_jd
    public let jdText: String?
    public let score: FrozenScore?
    public let schema: Double
    public let application: FrozenPrepPackView_application
    public let jdSha256: String
    public let resume: FrozenPrepPackView_resume
    public let claims: [FrozenClaim]
    public let questions: [FrozenQuestion]
    public let missing: [String]

    public init(jd: FrozenPrepPackView_jd, jdText: String? = nil, score: FrozenScore? = nil, schema: Double, application: FrozenPrepPackView_application, jdSha256: String, resume: FrozenPrepPackView_resume, claims: [FrozenClaim], questions: [FrozenQuestion], missing: [String]) {
        self.jd = jd
        self.jdText = jdText
        self.score = score
        self.schema = schema
        self.application = application
        self.jdSha256 = jdSha256
        self.resume = resume
        self.claims = claims
        self.questions = questions
        self.missing = missing
    }
}

public struct FrozenPrepPackView_application: Codable, Sendable {
    public let id: String
    public let company: String
    public let title: String
    public let channel: String
    public let sentAt: String

    public init(id: String, company: String, title: String, channel: String, sentAt: String) {
        self.id = id
        self.company = company
        self.title = title
        self.channel = channel
        self.sentAt = sentAt
    }
}

public struct FrozenPrepPackView_jd: Codable, Sendable {
    public let stack: [String]
    public let education: String?
    public let expYearsMin: Double?
    public let hireType: String?

    public init(stack: [String], education: String? = nil, expYearsMin: Double? = nil, hireType: String? = nil) {
        self.stack = stack
        self.education = education
        self.expYearsMin = expYearsMin
        self.hireType = hireType
    }
}

public struct FrozenPrepPackView_resume: Codable, Sendable {
    public let versionId: String?
    public let bullets: [FrozenPrepPackView_resume_bulletsItem]

    public init(versionId: String? = nil, bullets: [FrozenPrepPackView_resume_bulletsItem]) {
        self.versionId = versionId
        self.bullets = bullets
    }
}

public struct FrozenPrepPackView_resume_bulletsItem: Codable, Sendable {
    public let claimId: String
    public let section: String
    public let text: String

    public init(claimId: String, section: String, text: String) {
        self.claimId = claimId
        self.section = section
        self.text = text
    }
}

public struct FrozenQuestion: Codable, Sendable {
    public let questionId: String
    public let content: String
    public let topic: String?
    public let sourceType: String
    public let credibility: String
    public let claimId: String?
    public let reason: FrozenQuestion_reason
    public let because: String

    public init(questionId: String, content: String, topic: String? = nil, sourceType: String, credibility: String, claimId: String? = nil, reason: FrozenQuestion_reason, because: String) {
        self.questionId = questionId
        self.content = content
        self.topic = topic
        self.sourceType = sourceType
        self.credibility = credibility
        self.claimId = claimId
        self.reason = reason
        self.because = because
    }
}

/// 取值来自 core，改了这里就编译不过
public enum FrozenQuestion_reason: String, Codable, Sendable, CaseIterable {
    case stack = "stack"
    case claim = "claim"
    case weak = "weak"
}

public struct FrozenScore: Codable, Sendable {
    public let scoreId: String
    public let finalScore: Double
    public let hardGaps: [String]
    public let unknownDims: [String]
    public let components: [FrozenScore_componentsItem]

    public init(scoreId: String, finalScore: Double, hardGaps: [String], unknownDims: [String], components: [FrozenScore_componentsItem]) {
        self.scoreId = scoreId
        self.finalScore = finalScore
        self.hardGaps = hardGaps
        self.unknownDims = unknownDims
        self.components = components
    }
}

public struct FrozenScore_componentsItem: Codable, Sendable {
    public let dim: String
    public let score: Double
    public let max: Double
    public let evidence: String

    public init(dim: String, score: Double, max: Double, evidence: String) {
        self.dim = dim
        self.score = score
        self.max = max
        self.evidence = evidence
    }
}

public struct FunnelBucket: Codable, Sendable {
    public let key: String
    public let label: String
    public let sent: Double
    public let replied: Double
    public let interviewed: Double
    public let offered: Double
    public let replyRate: Double?

    public init(key: String, label: String, sent: Double, replied: Double, interviewed: Double, offered: Double, replyRate: Double? = nil) {
        self.key = key
        self.label = label
        self.sent = sent
        self.replied = replied
        self.interviewed = interviewed
        self.offered = offered
        self.replyRate = replyRate
    }
}

public struct GateResult: Codable, Sendable {
    public let key: String
    public let status: GateResult_status
    public let detail: String
    public let jd_quote: String?

    public init(key: String, status: GateResult_status, detail: String, jd_quote: String? = nil) {
        self.key = key
        self.status = status
        self.detail = detail
        self.jd_quote = jd_quote
    }
}

/// 取值来自 core，改了这里就编译不过
public enum GateResult_status: String, Codable, Sendable, CaseIterable {
    case pass = "pass"
    case fail = "fail"
    case unknown = "unknown"
}

public struct GenerateForJobResult: Codable, Sendable {
    public let jobId: String?
    public let company: String?
    public let title: String?
    public let resumeVersionId: String
    public let templateUsed: String
    public let templateNote: String?
    public let bullets: [GenerateForJobResult_bulletsItem]
    public let violations: [Violation]
    public let htmlPath: String
    public let pdfPath: String?
    public let mappingPath: String
    public let jdSha256: String
    public let resumeSha256: String?
    public let pdfError: String?
    public let rewriteSkipped: [GenerateForJobResult_rewriteSkippedItem]
    public let droppedMetrics: [GenerateForJobResult_droppedMetricsItem]
    public let excludedClaims: [GenerateForJobResult_excludedClaimsItem]
    public let readinessRisks: [GenerateForJobResult_readinessRisksItem]

    public init(jobId: String? = nil, company: String? = nil, title: String? = nil, resumeVersionId: String, templateUsed: String, templateNote: String? = nil, bullets: [GenerateForJobResult_bulletsItem], violations: [Violation], htmlPath: String, pdfPath: String? = nil, mappingPath: String, jdSha256: String, resumeSha256: String? = nil, pdfError: String? = nil, rewriteSkipped: [GenerateForJobResult_rewriteSkippedItem], droppedMetrics: [GenerateForJobResult_droppedMetricsItem], excludedClaims: [GenerateForJobResult_excludedClaimsItem], readinessRisks: [GenerateForJobResult_readinessRisksItem]) {
        self.jobId = jobId
        self.company = company
        self.title = title
        self.resumeVersionId = resumeVersionId
        self.templateUsed = templateUsed
        self.templateNote = templateNote
        self.bullets = bullets
        self.violations = violations
        self.htmlPath = htmlPath
        self.pdfPath = pdfPath
        self.mappingPath = mappingPath
        self.jdSha256 = jdSha256
        self.resumeSha256 = resumeSha256
        self.pdfError = pdfError
        self.rewriteSkipped = rewriteSkipped
        self.droppedMetrics = droppedMetrics
        self.excludedClaims = excludedClaims
        self.readinessRisks = readinessRisks
    }
}

public struct GenerateForJobResult_bulletsItem: Codable, Sendable {
    public let claimId: String
    public let section: String
    public let text: String
    public let score: Double
    public let matched: [String]
    public let rewritten: Bool

    public init(claimId: String, section: String, text: String, score: Double, matched: [String], rewritten: Bool) {
        self.claimId = claimId
        self.section = section
        self.text = text
        self.score = score
        self.matched = matched
        self.rewritten = rewritten
    }
}

public struct GenerateForJobResult_droppedMetricsItem: Codable, Sendable {
    public let claimId: String
    public let names: [String]

    public init(claimId: String, names: [String]) {
        self.claimId = claimId
        self.names = names
    }
}

public struct GenerateForJobResult_excludedClaimsItem: Codable, Sendable {
    public let claimId: String
    public let sourceFact: String
    public let status: String

    public init(claimId: String, sourceFact: String, status: String) {
        self.claimId = claimId
        self.sourceFact = sourceFact
        self.status = status
    }
}

public struct GenerateForJobResult_readinessRisksItem: Codable, Sendable {
    public let claimId: String
    public let sourceFact: String
    public let state: GenerateForJobResult_readinessRisksItem_state
    public let lastTestedAt: String?

    public init(claimId: String, sourceFact: String, state: GenerateForJobResult_readinessRisksItem_state, lastTestedAt: String? = nil) {
        self.claimId = claimId
        self.sourceFact = sourceFact
        self.state = state
        self.lastTestedAt = lastTestedAt
    }
}

/// 取值来自 core，改了这里就编译不过
public enum GenerateForJobResult_readinessRisksItem_state: String, Codable, Sendable, CaseIterable {
    case shaky = "shaky"
    case failed = "failed"
}

public struct GenerateForJobResult_rewriteSkippedItem: Codable, Sendable {
    public let claimId: String
    public let reason: String

    public init(claimId: String, reason: String) {
        self.claimId = claimId
        self.reason = reason
    }
}

public struct GhRepo: Codable, Sendable {
    public let fullName: String
    public let description: String?
    public let isPrivate: Bool
    public let language: String?
    public let updatedAt: String
    public let url: String
    public let imported: Bool?

    public init(fullName: String, description: String? = nil, isPrivate: Bool, language: String? = nil, updatedAt: String, url: String, imported: Bool? = nil) {
        self.fullName = fullName
        self.description = description
        self.isPrivate = isPrivate
        self.language = language
        self.updatedAt = updatedAt
        self.url = url
        self.imported = imported
    }
}

public struct GhStatus: Codable, Sendable {
    public let tier: GhStatus_tier
    public let available: Bool
    public let login: String?
    public let canSeePrivate: Bool
    public let reason: String?
    public let hasToken: Bool
    public let rateRemaining: Double?

    public init(tier: GhStatus_tier, available: Bool, login: String? = nil, canSeePrivate: Bool, reason: String? = nil, hasToken: Bool, rateRemaining: Double? = nil) {
        self.tier = tier
        self.available = available
        self.login = login
        self.canSeePrivate = canSeePrivate
        self.reason = reason
        self.hasToken = hasToken
        self.rateRemaining = rateRemaining
    }
}

/// 取值来自 core，改了这里就编译不过
public enum GhStatus_tier: String, Codable, Sendable, CaseIterable {
    case none = "none"
    case gh = "gh"
    case pat = "pat"
    case anonymous = "anonymous"
}

public struct GreetingDraft: Codable, Sendable {
    public let text: String
    public let source: GreetingDraft_source
    public let claimIds: [String]
    public let fallback: String?

    public init(text: String, source: GreetingDraft_source, claimIds: [String], fallback: String? = nil) {
        self.text = text
        self.source = source
        self.claimIds = claimIds
        self.fallback = fallback
    }
}

/// 取值来自 core，改了这里就编译不过
public enum GreetingDraft_source: String, Codable, Sendable, CaseIterable {
    case model = "model"
    case template = "template"
}

public struct GuardBlessResult: Codable, Sendable {
    public let clearedAt: String?

    public init(clearedAt: String? = nil) {
        self.clearedAt = clearedAt
    }
}

public struct GuardRow: Codable, Sendable {
    public let platform: String
    public let locked: Bool
    public let lockKind: String?
    public let lockReason: String?
    public let usedToday: Double
    public let dailyLimit: Double
    public let firstRunPending: Bool
    public let firstRunAttempts: Double
    public let firstRunClearedAt: String?

    public init(platform: String, locked: Bool, lockKind: String? = nil, lockReason: String? = nil, usedToday: Double, dailyLimit: Double, firstRunPending: Bool, firstRunAttempts: Double, firstRunClearedAt: String? = nil) {
        self.platform = platform
        self.locked = locked
        self.lockKind = lockKind
        self.lockReason = lockReason
        self.usedToday = usedToday
        self.dailyLimit = dailyLimit
        self.firstRunPending = firstRunPending
        self.firstRunAttempts = firstRunAttempts
        self.firstRunClearedAt = firstRunClearedAt
    }
}

public struct ImportedRecording: Codable, Sendable {
    public let id: String
    public let sha256: String
    public let file: String
    public let bytes: Double
    public let durationSec: Double
    public let deduped: Bool
    public let needsConversion: Bool
    public let note: String?

    public init(id: String, sha256: String, file: String, bytes: Double, durationSec: Double, deduped: Bool, needsConversion: Bool, note: String? = nil) {
        self.id = id
        self.sha256 = sha256
        self.file = file
        self.bytes = bytes
        self.durationSec = durationSec
        self.deduped = deduped
        self.needsConversion = needsConversion
        self.note = note
    }
}

public struct IvAbsorbedResultItem: Codable, Sendable {
    public let turnId: String
    public let questionId: String?

    public init(turnId: String, questionId: String? = nil) {
        self.turnId = turnId
        self.questionId = questionId
    }
}

public struct IvAbsorbSessionResult: Codable, Sendable {
    public let absorbed: [IvAbsorbSessionResult_absorbedItem]
    public let skipped: [IvAbsorbSessionResult_skippedItem]

    public init(absorbed: [IvAbsorbSessionResult_absorbedItem], skipped: [IvAbsorbSessionResult_skippedItem]) {
        self.absorbed = absorbed
        self.skipped = skipped
    }
}

public struct IvAbsorbSessionResult_absorbedItem: Codable, Sendable {
    public let turnId: String
    public let questionId: String
    public let sourceRef: String

    public init(turnId: String, questionId: String, sourceRef: String) {
        self.turnId = turnId
        self.questionId = questionId
        self.sourceRef = sourceRef
    }
}

public struct IvAbsorbSessionResult_skippedItem: Codable, Sendable {
    public let turnId: String
    public let why: String

    public init(turnId: String, why: String) {
        self.turnId = turnId
        self.why = why
    }
}

public struct IvAbsorbTurnResult: Codable, Sendable {
    public let id: String
    public let created: Bool
    public let sourceRef: String

    public init(id: String, created: Bool, sourceRef: String) {
        self.id = id
        self.created = created
        self.sourceRef = sourceRef
    }
}

public struct IvAddTurnArg0: Codable, Sendable {
    public let sessionId: String
    public let question: String
    public let claimId: String?

    public init(sessionId: String, question: String, claimId: String? = nil) {
        self.sessionId = sessionId
        self.question = question
        self.claimId = claimId
    }
}

public struct IvAnalyzeResult: Codable, Sendable {
    public let analyzed: [String]
    public let skipped: [IvAnalyzeResult_skippedItem]

    public init(analyzed: [String], skipped: [IvAnalyzeResult_skippedItem]) {
        self.analyzed = analyzed
        self.skipped = skipped
    }
}

public struct IvAnalyzeResult_skippedItem: Codable, Sendable {
    public let turnId: String
    public let reason: String

    public init(turnId: String, reason: String) {
        self.turnId = turnId
        self.reason = reason
    }
}

public struct IvAnswerArg0: Codable, Sendable {
    public let turnId: String
    public let answer: String
    public let verdict: String

    public init(turnId: String, answer: String, verdict: String) {
        self.turnId = turnId
        self.answer = answer
        self.verdict = verdict
    }
}

public struct IvStartArg0: Codable, Sendable {
    public let kind: String
    public let label: String
    public let jobId: String?
    public let recordingId: String?

    public init(kind: String, label: String, jobId: String? = nil, recordingId: String? = nil) {
        self.kind = kind
        self.label = label
        self.jobId = jobId
        self.recordingId = recordingId
    }
}

public struct JobCounts: Codable, Sendable {
    public let total: Double
    public let portal: Double
    public let boss: Double

    public init(total: Double, portal: Double, boss: Double) {
        self.total = total
        self.portal = portal
        self.boss = boss
    }
}

public struct JobDetail: Codable, Sendable {
    public let postingId: String?
    public let applyChannel: String?
    public let trace: ScoreTrace?
    public let attrs: StoredAttrs
    public let jdText: String?
    public let jdSha256: String?
    public let postings: [JobDetail_postingsItem]
    public let jobId: String
    public let company: String
    public let title: String
    public let city: String?
    public let salaryRaw: String?
    public let roleFamily: String?
    public let finalScore: Double?
    public let rawScore: Double?
    public let coverage: Double?
    public let hardGaps: [String]
    public let caps: [String]
    public let cappedBy: String?
    public let unknownDims: [String]
    public let injectionFlags: [String]
    public let platforms: [String]
    public let urls: [String]
    public let firstSeenAt: String
    public let lastSeenAt: String?
    public let jdVersions: Double
    public let ignoredReason: String?
    public let applied: Bool
    public let stale: Bool

    public init(postingId: String? = nil, applyChannel: String? = nil, trace: ScoreTrace? = nil, attrs: StoredAttrs, jdText: String? = nil, jdSha256: String? = nil, postings: [JobDetail_postingsItem], jobId: String, company: String, title: String, city: String? = nil, salaryRaw: String? = nil, roleFamily: String? = nil, finalScore: Double? = nil, rawScore: Double? = nil, coverage: Double? = nil, hardGaps: [String], caps: [String], cappedBy: String? = nil, unknownDims: [String], injectionFlags: [String], platforms: [String], urls: [String], firstSeenAt: String, lastSeenAt: String? = nil, jdVersions: Double, ignoredReason: String? = nil, applied: Bool, stale: Bool) {
        self.postingId = postingId
        self.applyChannel = applyChannel
        self.trace = trace
        self.attrs = attrs
        self.jdText = jdText
        self.jdSha256 = jdSha256
        self.postings = postings
        self.jobId = jobId
        self.company = company
        self.title = title
        self.city = city
        self.salaryRaw = salaryRaw
        self.roleFamily = roleFamily
        self.finalScore = finalScore
        self.rawScore = rawScore
        self.coverage = coverage
        self.hardGaps = hardGaps
        self.caps = caps
        self.cappedBy = cappedBy
        self.unknownDims = unknownDims
        self.injectionFlags = injectionFlags
        self.platforms = platforms
        self.urls = urls
        self.firstSeenAt = firstSeenAt
        self.lastSeenAt = lastSeenAt
        self.jdVersions = jdVersions
        self.ignoredReason = ignoredReason
        self.applied = applied
        self.stale = stale
    }
}

public struct JobDetail_postingsItem: Codable, Sendable {
    public let platform: String
    public let url: String?
    public let collectedAt: String
    public let collectedBy: String?
    public let jdVersions: Double

    public init(platform: String, url: String? = nil, collectedAt: String, collectedBy: String? = nil, jdVersions: Double) {
        self.platform = platform
        self.url = url
        self.collectedAt = collectedAt
        self.collectedBy = collectedBy
        self.jdVersions = jdVersions
    }
}

public struct JobFilter: Codable, Sendable {
    public let minScore: Double?
    public let minCoverage: Double?
    public let roleFamilies: [String]?
    public let platforms: [String]?
    public let search: String?
    public let includeIgnored: Bool?
    public let hideHardGaps: Bool?
    public let limit: Double?
    public let offset: Double?
    public let firstSeenSince: String?
    public let includeStale: Bool?
    public let source: JobFilter_source?

    public init(minScore: Double? = nil, minCoverage: Double? = nil, roleFamilies: [String]? = nil, platforms: [String]? = nil, search: String? = nil, includeIgnored: Bool? = nil, hideHardGaps: Bool? = nil, limit: Double? = nil, offset: Double? = nil, firstSeenSince: String? = nil, includeStale: Bool? = nil, source: JobFilter_source? = nil) {
        self.minScore = minScore
        self.minCoverage = minCoverage
        self.roleFamilies = roleFamilies
        self.platforms = platforms
        self.search = search
        self.includeIgnored = includeIgnored
        self.hideHardGaps = hideHardGaps
        self.limit = limit
        self.offset = offset
        self.firstSeenSince = firstSeenSince
        self.includeStale = includeStale
        self.source = source
    }
}

/// 取值来自 core，改了这里就编译不过
public enum JobFilter_source: String, Codable, Sendable, CaseIterable {
    case portal = "portal"
    case boss = "boss"
}

public struct JobGroup: Codable, Sendable {
    public let key: String
    public let label: String
    public let hint: String
    public let count: Double
    public let topScore: Double?
    public let applied: Double
    public let jobs: [JobRow]

    public init(key: String, label: String, hint: String, count: Double, topScore: Double? = nil, applied: Double, jobs: [JobRow]) {
        self.key = key
        self.label = label
        self.hint = hint
        self.count = count
        self.topScore = topScore
        self.applied = applied
        self.jobs = jobs
    }
}

public struct JobRow: Codable, Sendable {
    public let jobId: String
    public let company: String
    public let title: String
    public let city: String?
    public let salaryRaw: String?
    public let roleFamily: String?
    public let finalScore: Double?
    public let rawScore: Double?
    public let coverage: Double?
    public let hardGaps: [String]
    public let caps: [String]
    public let cappedBy: String?
    public let unknownDims: [String]
    public let injectionFlags: [String]
    public let platforms: [String]
    public let urls: [String]
    public let firstSeenAt: String
    public let lastSeenAt: String?
    public let jdVersions: Double
    public let ignoredReason: String?
    public let applied: Bool
    public let stale: Bool

    public init(jobId: String, company: String, title: String, city: String? = nil, salaryRaw: String? = nil, roleFamily: String? = nil, finalScore: Double? = nil, rawScore: Double? = nil, coverage: Double? = nil, hardGaps: [String], caps: [String], cappedBy: String? = nil, unknownDims: [String], injectionFlags: [String], platforms: [String], urls: [String], firstSeenAt: String, lastSeenAt: String? = nil, jdVersions: Double, ignoredReason: String? = nil, applied: Bool, stale: Bool) {
        self.jobId = jobId
        self.company = company
        self.title = title
        self.city = city
        self.salaryRaw = salaryRaw
        self.roleFamily = roleFamily
        self.finalScore = finalScore
        self.rawScore = rawScore
        self.coverage = coverage
        self.hardGaps = hardGaps
        self.caps = caps
        self.cappedBy = cappedBy
        self.unknownDims = unknownDims
        self.injectionFlags = injectionFlags
        self.platforms = platforms
        self.urls = urls
        self.firstSeenAt = firstSeenAt
        self.lastSeenAt = lastSeenAt
        self.jdVersions = jdVersions
        self.ignoredReason = ignoredReason
        self.applied = applied
        self.stale = stale
    }
}

/// 取值来自 core，改了这里就编译不过
public enum JobsGroupedArg1: String, Codable, Sendable, CaseIterable {
    case channel = "channel"
    case company = "company"
}

/// 取值来自 core，改了这里就编译不过
public enum JobsIgnoreArg1: String, Codable, Sendable, CaseIterable {
    case 外包或驻场 = "外包或驻场"
    case 薪资不合适 = "薪资不合适"
    case 技术栈不对口 = "技术栈不对口"
    case 城市不合适 = "城市不合适"
    case 通勤太远 = "通勤太远"
    case 作息或加班 = "作息或加班"
    case 公司本身不想去 = "公司本身不想去"
    case 这家这类岗投过了 = "这家这类岗投过了"
    case 其它 = "其它"
}

public struct JobsManualTemplateResult: Codable, Sendable {
    public let template: String
    public let example: String

    public init(template: String, example: String) {
        self.template = template
        self.example = example
    }
}

public struct JobsParseManualResult: Codable, Sendable {
    public let jobs: [ManualJob]
    public let problems: [String]

    public init(jobs: [ManualJob], problems: [String]) {
        self.jobs = jobs
        self.problems = problems
    }
}

public struct JobsPasteArg0: Codable, Sendable {
    public let jdText: String
    public let url: String?
    public let company: String?
    public let title: String?
    public let city: String?
    public let salaryRaw: String?

    public init(jdText: String, url: String? = nil, company: String? = nil, title: String? = nil, city: String? = nil, salaryRaw: String? = nil) {
        self.jdText = jdText
        self.url = url
        self.company = company
        self.title = title
        self.city = city
        self.salaryRaw = salaryRaw
    }
}

public struct JobsPasteResult: Codable, Sendable {
    public let outcome: String
    public let jobId: String
    public let postingId: String

    public init(outcome: String, jobId: String, postingId: String) {
        self.outcome = outcome
        self.jobId = jobId
        self.postingId = postingId
    }
}

public struct JobsReviewArg0: Codable, Sendable {
    public let highThreshold: Double?
    public let lowThreshold: Double?

    public init(highThreshold: Double? = nil, lowThreshold: Double? = nil) {
        self.highThreshold = highThreshold
        self.lowThreshold = lowThreshold
    }
}

public struct KbAsset: Codable, Sendable {
    public let mime: String
    public let base64: String

    public init(mime: String, base64: String) {
        self.mime = mime
        self.base64 = base64
    }
}

public struct KbBlock: Codable, Sendable {
    public let kind: KbBlock_kind
    public let level: Double?
    public let text: String?
    public let items: [String]?
    public let ordered: Bool?
    public let marks: [KbListMark]?
    public let header: [String]?
    public let rows: [[String]]?
    public let align: [KbBlock_alignItem]?
    public let src: String?

    public init(kind: KbBlock_kind, level: Double? = nil, text: String? = nil, items: [String]? = nil, ordered: Bool? = nil, marks: [KbListMark]? = nil, header: [String]? = nil, rows: [[String]]? = nil, align: [KbBlock_alignItem]? = nil, src: String? = nil) {
        self.kind = kind
        self.level = level
        self.text = text
        self.items = items
        self.ordered = ordered
        self.marks = marks
        self.header = header
        self.rows = rows
        self.align = align
        self.src = src
    }
}

/// 取值来自 core，改了这里就编译不过
public enum KbBlock_alignItem: String, Codable, Sendable, CaseIterable {
    case left = "left"
    case center = "center"
    case right = "right"
}

/// 取值来自 core，改了这里就编译不过
public enum KbBlock_kind: String, Codable, Sendable, CaseIterable {
    case code = "code"
    case image = "image"
    case heading = "heading"
    case para = "para"
    case list = "list"
    case quote = "quote"
    case rule = "rule"
    case table = "table"
}

public struct KbFolderInfo: Codable, Sendable {
    public let name: String
    public let custom: Bool
    public let missing: Bool
    public let schema: String?

    public init(name: String, custom: Bool, missing: Bool, schema: String? = nil) {
        self.name = name
        self.custom = custom
        self.missing = missing
        self.schema = schema
    }
}

public struct KbListMark: Codable, Sendable {
    public let depth: Double
    public let checked: Bool?
    public let n: Double?

    public init(depth: Double, checked: Bool? = nil, n: Double? = nil) {
        self.depth = depth
        self.checked = checked
        self.n = n
    }
}

public struct KbMetaView: Codable, Sendable {
    public let name: String
    public let text: String
    public let blocks: [KbBlock]

    public init(name: String, text: String, blocks: [KbBlock]) {
        self.name = name
        self.text = text
        self.blocks = blocks
    }
}

public struct KbNotePractice: Codable, Sendable {
    public let file: String
    public let topic: String
    public let kind: KbNotePractice_kind
    public let excluded: Bool
    public let cards: [KbNotePractice_cardsItem]

    public init(file: String, topic: String, kind: KbNotePractice_kind, excluded: Bool, cards: [KbNotePractice_cardsItem]) {
        self.file = file
        self.topic = topic
        self.kind = kind
        self.excluded = excluded
        self.cards = cards
    }
}

public struct KbNotePractice_cardsItem: Codable, Sendable {
    public let question: String
    public let kind: KbNotePractice_cardsItem_kind
    public let line: Double

    public init(question: String, kind: KbNotePractice_cardsItem_kind, line: Double) {
        self.question = question
        self.kind = kind
        self.line = line
    }
}

/// 取值来自 core，改了这里就编译不过
public enum KbNotePractice_cardsItem_kind: String, Codable, Sendable, CaseIterable {
    case concept = "concept"
    case algorithm = "algorithm"
    case coding = "coding"
}

/// 取值来自 core，改了这里就编译不过
public enum KbNotePractice_kind: String, Codable, Sendable, CaseIterable {
    case concept = "concept"
    case algorithm = "algorithm"
    case coding = "coding"
}

public struct KbOverview: Codable, Sendable {
    public let ready: Bool
    public let folder: KbFolderInfo
    public let truncated: Bool
    public let tree: [KbTreeRow]
    public let categories: [String]
    public let pages: [KbPageRow]
    public let raws: [KbRawRow]
    public let recentLog: [String]
    public let cards: KbOverview_cards

    public init(ready: Bool, folder: KbFolderInfo, truncated: Bool, tree: [KbTreeRow], categories: [String], pages: [KbPageRow], raws: [KbRawRow], recentLog: [String], cards: KbOverview_cards) {
        self.ready = ready
        self.folder = folder
        self.truncated = truncated
        self.tree = tree
        self.categories = categories
        self.pages = pages
        self.raws = raws
        self.recentLog = recentLog
        self.cards = cards
    }
}

public struct KbOverview_cards: Codable, Sendable {
    public let concept: Double
    public let algorithm: Double

    public init(concept: Double, algorithm: Double) {
        self.concept = concept
        self.algorithm = algorithm
    }
}

public struct KbPageQuestion: Codable, Sendable {
    public let id: String
    public let content: String
    public let kind: String
    public let due: Bool
    public let repetitions: Double
    public let lastGrade: Double?
    public let nextReviewAt: String

    public init(id: String, content: String, kind: String, due: Bool, repetitions: Double, lastGrade: Double? = nil, nextReviewAt: String) {
        self.id = id
        self.content = content
        self.kind = kind
        self.due = due
        self.repetitions = repetitions
        self.lastGrade = lastGrade
        self.nextReviewAt = nextReviewAt
    }
}

public struct KbPageRow: Codable, Sendable {
    public let slug: String
    public let title: String
    public let category: String?
    public let summary: String?
    public let visibility: KbPageRow_visibility
    public let sources: [String]
    public let links: [String]
    public let sha256: String
    public let updatedAt: String

    public init(slug: String, title: String, category: String? = nil, summary: String? = nil, visibility: KbPageRow_visibility, sources: [String], links: [String], sha256: String, updatedAt: String) {
        self.slug = slug
        self.title = title
        self.category = category
        self.summary = summary
        self.visibility = visibility
        self.sources = sources
        self.links = links
        self.sha256 = sha256
        self.updatedAt = updatedAt
    }
}

/// 取值来自 core，改了这里就编译不过
public enum KbPageRow_visibility: String, Codable, Sendable, CaseIterable {
    case `public` = "public"
    case `private` = "private"
    case nda = "nda"
}

public struct KbPageView: Codable, Sendable {
    public let slug: String
    public let title: String
    public let category: String?
    public let summary: String?
    public let visibility: KbPageView_visibility
    public let updated: String?
    public let blocks: [KbBlock]
    public let sources: [KbPageView_sourcesItem]
    public let backlinks: [KbPageView_backlinksItem]
    public let questions: [KbPageQuestion]
    public let interview: [KbPageView_interviewItem]
    public let practice: KbNotePractice?

    public init(slug: String, title: String, category: String? = nil, summary: String? = nil, visibility: KbPageView_visibility, updated: String? = nil, blocks: [KbBlock], sources: [KbPageView_sourcesItem], backlinks: [KbPageView_backlinksItem], questions: [KbPageQuestion], interview: [KbPageView_interviewItem], practice: KbNotePractice? = nil) {
        self.slug = slug
        self.title = title
        self.category = category
        self.summary = summary
        self.visibility = visibility
        self.updated = updated
        self.blocks = blocks
        self.sources = sources
        self.backlinks = backlinks
        self.questions = questions
        self.interview = interview
        self.practice = practice
    }
}

public struct KbPageView_backlinksItem: Codable, Sendable {
    public let slug: String
    public let title: String

    public init(slug: String, title: String) {
        self.slug = slug
        self.title = title
    }
}

public struct KbPageView_interviewItem: Codable, Sendable {
    public let session: String
    public let question: String
    public let verdict: String?

    public init(session: String, question: String, verdict: String? = nil) {
        self.session = session
        self.question = question
        self.verdict = verdict
    }
}

public struct KbPageView_sourcesItem: Codable, Sendable {
    public let file: String
    public let name: String
    public let rawId: String?
    public let quotes: [String]

    public init(file: String, name: String, rawId: String? = nil, quotes: [String]) {
        self.file = file
        self.name = name
        self.rawId = rawId
        self.quotes = quotes
    }
}

/// 取值来自 core，改了这里就编译不过
public enum KbPageView_visibility: String, Codable, Sendable, CaseIterable {
    case `public` = "public"
    case `private` = "private"
    case nda = "nda"
}

public struct KbQuizProposal: Codable, Sendable {
    public let file: String
    public let title: String
    public let question: String
    public let quote: String
    public let kind: KbQuizProposal_kind
    public let difficulty: KbQuizProposal_difficulty?
    public let duplicate: Bool

    public init(file: String, title: String, question: String, quote: String, kind: KbQuizProposal_kind, difficulty: KbQuizProposal_difficulty? = nil, duplicate: Bool) {
        self.file = file
        self.title = title
        self.question = question
        self.quote = quote
        self.kind = kind
        self.difficulty = difficulty
        self.duplicate = duplicate
    }
}

/// 取值来自 core，改了这里就编译不过
public enum KbQuizProposal_difficulty: String, Codable, Sendable, CaseIterable {
    case easy = "easy"
    case medium = "medium"
    case hard = "hard"
}

/// 取值来自 core，改了这里就编译不过
public enum KbQuizProposal_kind: String, Codable, Sendable, CaseIterable {
    case concept = "concept"
    case algorithm = "algorithm"
    case coding = "coding"
}

public struct KbQuizResult: Codable, Sendable {
    public let proposals: [KbQuizProposal]
    public let dropped: [KbQuizResult_droppedItem]
    public let notes: [KbQuizResult_notesItem]
    public let provider: String
    public let visibility: KbQuizResult_visibility

    public init(proposals: [KbQuizProposal], dropped: [KbQuizResult_droppedItem], notes: [KbQuizResult_notesItem], provider: String, visibility: KbQuizResult_visibility) {
        self.proposals = proposals
        self.dropped = dropped
        self.notes = notes
        self.provider = provider
        self.visibility = visibility
    }
}

public struct KbQuizResult_droppedItem: Codable, Sendable {
    public let reason: String
    public let text: String

    public init(reason: String, text: String) {
        self.reason = reason
        self.text = text
    }
}

public struct KbQuizResult_notesItem: Codable, Sendable {
    public let file: String
    public let title: String

    public init(file: String, title: String) {
        self.file = file
        self.title = title
    }
}

/// 取值来自 core，改了这里就编译不过
public enum KbQuizResult_visibility: String, Codable, Sendable, CaseIterable {
    case `public` = "public"
    case `private` = "private"
    case nda = "nda"
}

public struct KbRawRow: Codable, Sendable {
    public let id: String
    public let file: String
    public let name: String
    public let sha256: String
    public let bytes: Double
    public let visibility: KbRawRow_visibility
    public let addedAt: String
    public let ingestedAt: String?

    public init(id: String, file: String, name: String, sha256: String, bytes: Double, visibility: KbRawRow_visibility, addedAt: String, ingestedAt: String? = nil) {
        self.id = id
        self.file = file
        self.name = name
        self.sha256 = sha256
        self.bytes = bytes
        self.visibility = visibility
        self.addedAt = addedAt
        self.ingestedAt = ingestedAt
    }
}

/// 取值来自 core，改了这里就编译不过
public enum KbRawRow_visibility: String, Codable, Sendable, CaseIterable {
    case `public` = "public"
    case `private` = "private"
    case nda = "nda"
}

public struct KbRawView: Codable, Sendable {
    public let raw: KbRawRow
    public let text: String
    public let blocks: [KbBlock]?
    public let truncated: Bool
    public let pages: [KbRawView_pagesItem]
    public let questions: [KbPageQuestion]
    public let practice: KbNotePractice?

    public init(raw: KbRawRow, text: String, blocks: [KbBlock]? = nil, truncated: Bool, pages: [KbRawView_pagesItem], questions: [KbPageQuestion], practice: KbNotePractice? = nil) {
        self.raw = raw
        self.text = text
        self.blocks = blocks
        self.truncated = truncated
        self.pages = pages
        self.questions = questions
        self.practice = practice
    }
}

public struct KbRawView_pagesItem: Codable, Sendable {
    public let slug: String
    public let title: String

    public init(slug: String, title: String) {
        self.slug = slug
        self.title = title
    }
}

public struct KbTreeRow: Codable, Sendable {
    public let path: String
    public let name: String
    public let depth: Double
    public let kind: KbTreeRow_kind
    public let slug: String?
    public let rawId: String?
    public let count: Double?

    public init(path: String, name: String, depth: Double, kind: KbTreeRow_kind, slug: String? = nil, rawId: String? = nil, count: Double? = nil) {
        self.path = path
        self.name = name
        self.depth = depth
        self.kind = kind
        self.slug = slug
        self.rawId = rawId
        self.count = count
    }
}

/// 取值来自 core，改了这里就编译不过
public enum KbTreeRow_kind: String, Codable, Sendable, CaseIterable {
    case dir = "dir"
    case page = "page"
    case raw = "raw"
    case meta = "meta"
    case image = "image"
    case file = "file"
}

public struct LatexProbe: Codable, Sendable {
    public let engine: LatexProbe_engine?
    public let reason: String?
    public let install: [String]

    public init(engine: LatexProbe_engine? = nil, reason: String? = nil, install: [String]) {
        self.engine = engine
        self.reason = reason
        self.install = install
    }
}

public struct LatexProbe_engine: Codable, Sendable {
    public let cmd: String
    public let kind: String
    public let version: String

    public init(cmd: String, kind: String, version: String) {
        self.cmd = cmd
        self.kind = kind
        self.version = version
    }
}

public struct LocalChoice: Codable, Sendable {
    public let id: String
    public let model: String
    public let enabled: Bool
    public let missing: Bool

    public init(id: String, model: String, enabled: Bool, missing: Bool) {
        self.id = id
        self.model = model
        self.enabled = enabled
        self.missing = missing
    }
}

public struct LocalEngineView: Codable, Sendable {
    public let engine: LocalEngineView_engine
    public let label: String
    public let running: Bool
    public let models: [String]
    public let site: String
    public let chosen: LocalChoice?

    public init(engine: LocalEngineView_engine, label: String, running: Bool, models: [String], site: String, chosen: LocalChoice? = nil) {
        self.engine = engine
        self.label = label
        self.running = running
        self.models = models
        self.site = site
        self.chosen = chosen
    }
}

/// 取值来自 core，改了这里就编译不过
public enum LocalEngineView_engine: String, Codable, Sendable, CaseIterable {
    case ollama = "ollama"
    case lmstudio = "lmstudio"
}

public struct LocalInferenceView: Codable, Sendable {
    public let engines: [LocalEngineView]
    public let others: [String]
    public let configured: Bool

    public init(engines: [LocalEngineView], others: [String], configured: Bool) {
        self.engines = engines
        self.others = others
        self.configured = configured
    }
}

public struct MailAccountRow: Codable, Sendable {
    public let user: String
    public let host: String
    public let port: Double
    public let secure: Bool
    public let mailbox: String
    public let enabled: Bool
    public let lastScanAt: String?
    public let lastUid: Double?
    public let lastError: String?
    public let lastSeen: Double
    public let lastWritten: Double

    public init(user: String, host: String, port: Double, secure: Bool, mailbox: String, enabled: Bool, lastScanAt: String? = nil, lastUid: Double? = nil, lastError: String? = nil, lastSeen: Double, lastWritten: Double) {
        self.user = user
        self.host = host
        self.port = port
        self.secure = secure
        self.mailbox = mailbox
        self.enabled = enabled
        self.lastScanAt = lastScanAt
        self.lastUid = lastUid
        self.lastError = lastError
        self.lastSeen = lastSeen
        self.lastWritten = lastWritten
    }
}

public struct MailSaveArg0: Codable, Sendable {
    public let user: String
    public let host: String
    public let port: Double?
    public let secure: Bool?
    public let mailbox: String?
    public let password: String?

    public init(user: String, host: String, port: Double? = nil, secure: Bool? = nil, mailbox: String? = nil, password: String? = nil) {
        self.user = user
        self.host = host
        self.port = port
        self.secure = secure
        self.mailbox = mailbox
        self.password = password
    }
}

public struct MailScanResult: Codable, Sendable {
    public let seen: Double
    public let kept: Double
    public let written: Double
    public let ambiguous: Double
    public let unmatched: [EventProposal]
    public let skippedReasons: [String: Double]
    public let since: String

    public init(seen: Double, kept: Double, written: Double, ambiguous: Double, unmatched: [EventProposal], skippedReasons: [String: Double], since: String) {
        self.seen = seen
        self.kept = kept
        self.written = written
        self.ambiguous = ambiguous
        self.unmatched = unmatched
        self.skippedReasons = skippedReasons
        self.since = since
    }
}

public struct MailStatus: Codable, Sendable {
    public let account: MailAccountRow?
    public let hasPassword: Bool

    public init(account: MailAccountRow? = nil, hasPassword: Bool) {
        self.account = account
        self.hasPassword = hasPassword
    }
}

public struct MaintenanceReport: Codable, Sendable {
    public let ranAt: String
    public let skipped: Bool
    public let staleMarked: Double
    public let jobsDeleted: Double
    public let scoresPruned: Double
    public let jdHistoryPruned: Double
    public let logsPruned: Double
    public let artifactsDeleted: Double
    public let vacuumed: Bool

    public init(ranAt: String, skipped: Bool, staleMarked: Double, jobsDeleted: Double, scoresPruned: Double, jdHistoryPruned: Double, logsPruned: Double, artifactsDeleted: Double, vacuumed: Bool) {
        self.ranAt = ranAt
        self.skipped = skipped
        self.staleMarked = staleMarked
        self.jobsDeleted = jobsDeleted
        self.scoresPruned = scoresPruned
        self.jdHistoryPruned = jdHistoryPruned
        self.logsPruned = logsPruned
        self.artifactsDeleted = artifactsDeleted
        self.vacuumed = vacuumed
    }
}

public struct ManualAddResult: Codable, Sendable {
    public let added: [ManualAddResult_addedItem]
    public let failed: [ManualAddResult_failedItem]

    public init(added: [ManualAddResult_addedItem], failed: [ManualAddResult_failedItem]) {
        self.added = added
        self.failed = failed
    }
}

public struct ManualAddResult_addedItem: Codable, Sendable {
    public let jobId: String
    public let title: String
    public let company: String
    public let outcome: String
    public let finalScore: Double?

    public init(jobId: String, title: String, company: String, outcome: String, finalScore: Double? = nil) {
        self.jobId = jobId
        self.title = title
        self.company = company
        self.outcome = outcome
        self.finalScore = finalScore
    }
}

public struct ManualAddResult_failedItem: Codable, Sendable {
    public let title: String
    public let why: String

    public init(title: String, why: String) {
        self.title = title
        self.why = why
    }
}

public struct ManualJob: Codable, Sendable {
    public let title: String
    public let company: String
    public let city: String?
    public let salary: String?
    public let hire: ManualJob_hire?
    public let url: String?
    public let jd: String

    public init(title: String, company: String, city: String? = nil, salary: String? = nil, hire: ManualJob_hire? = nil, url: String? = nil, jd: String) {
        self.title = title
        self.company = company
        self.city = city
        self.salary = salary
        self.hire = hire
        self.url = url
        self.jd = jd
    }
}

/// 取值来自 core，改了这里就编译不过
public enum ManualJob_hire: String, Codable, Sendable, CaseIterable {
    case 实习 = "实习"
    case 校招 = "校招"
    case 社招 = "社招"
}

public struct MdLlmQuestion: Codable, Sendable {
    public let id: String
    public let content: String
    public let answer: String?
    public let topic: String?
    public let quote: String
    public let line: Double
    public let duplicate: Bool

    public init(id: String, content: String, answer: String? = nil, topic: String? = nil, quote: String, line: Double, duplicate: Bool) {
        self.id = id
        self.content = content
        self.answer = answer
        self.topic = topic
        self.quote = quote
        self.line = line
        self.duplicate = duplicate
    }
}

public struct MdLlmResult: Codable, Sendable {
    public let file: String
    public let questions: [MdLlmQuestion]
    public let dropped: [MdLlmResult_droppedItem]
    public let provider: String
    public let visibility: MdLlmResult_visibility

    public init(file: String, questions: [MdLlmQuestion], dropped: [MdLlmResult_droppedItem], provider: String, visibility: MdLlmResult_visibility) {
        self.file = file
        self.questions = questions
        self.dropped = dropped
        self.provider = provider
        self.visibility = visibility
    }
}

public struct MdLlmResult_droppedItem: Codable, Sendable {
    public let reason: String
    public let text: String

    public init(reason: String, text: String) {
        self.reason = reason
        self.text = text
    }
}

/// 取值来自 core，改了这里就编译不过
public enum MdLlmResult_visibility: String, Codable, Sendable, CaseIterable {
    case `public` = "public"
    case `private` = "private"
    case nda = "nda"
}

public struct MdParseResult: Codable, Sendable {
    public let file: String
    public let questions: [MdQuestion]
    public let skipped: [MdParseResult_skippedItem]

    public init(file: String, questions: [MdQuestion], skipped: [MdParseResult_skippedItem]) {
        self.file = file
        self.questions = questions
        self.skipped = skipped
    }
}

public struct MdParseResult_skippedItem: Codable, Sendable {
    public let reason: String
    public let count: Double

    public init(reason: String, count: Double) {
        self.reason = reason
        self.count = count
    }
}

public struct MdQuestion: Codable, Sendable {
    public let content: String
    public let topic: String?
    public let line: Double
    public let duplicate: Bool

    public init(content: String, topic: String? = nil, line: Double, duplicate: Bool) {
        self.content = content
        self.topic = topic
        self.line = line
        self.duplicate = duplicate
    }
}

public struct MockFollowupArg0: Codable, Sendable {
    public let turnId: String
    public let answer: String

    public init(turnId: String, answer: String) {
        self.turnId = turnId
        self.answer = answer
    }
}

public struct MockPlan: Codable, Sendable {
    public let jobId: String?
    public let company: String?
    public let title: String?
    public let resumeVersionId: String?
    public let seeking: String
    public let questions: [MockQuestion]
    public let prepPackId: String?
    public let basedOn: MockPlan_basedOn
    public let prepRevision: Double?
    public let shortfall: [String]

    public init(jobId: String? = nil, company: String? = nil, title: String? = nil, resumeVersionId: String? = nil, seeking: String, questions: [MockQuestion], prepPackId: String? = nil, basedOn: MockPlan_basedOn, prepRevision: Double? = nil, shortfall: [String]) {
        self.jobId = jobId
        self.company = company
        self.title = title
        self.resumeVersionId = resumeVersionId
        self.seeking = seeking
        self.questions = questions
        self.prepPackId = prepPackId
        self.basedOn = basedOn
        self.prepRevision = prepRevision
        self.shortfall = shortfall
    }
}

/// 取值来自 core，改了这里就编译不过
public enum MockPlan_basedOn: String, Codable, Sendable, CaseIterable {
    case prep_pack = "prep_pack"
    case live = "live"
}

public struct MockPlanArg0: Codable, Sendable {
    public let jobId: String?
    public let resumeVersionId: String?
    public let rounds: Double?
    public let prepPackId: String?

    public init(jobId: String? = nil, resumeVersionId: String? = nil, rounds: Double? = nil, prepPackId: String? = nil) {
        self.jobId = jobId
        self.resumeVersionId = resumeVersionId
        self.rounds = rounds
        self.prepPackId = prepPackId
    }
}

public struct MockQuestion: Codable, Sendable {
    public let source: MockQuestion_source
    public let content: String
    public let why: String
    public let claimId: String?
    public let questionId: String?
    public let difficulty: MockQuestion_difficulty?

    public init(source: MockQuestion_source, content: String, why: String, claimId: String? = nil, questionId: String? = nil, difficulty: MockQuestion_difficulty? = nil) {
        self.source = source
        self.content = content
        self.why = why
        self.claimId = claimId
        self.questionId = questionId
        self.difficulty = difficulty
    }
}

/// 取值来自 core，改了这里就编译不过
public enum MockQuestion_difficulty: String, Codable, Sendable, CaseIterable {
    case easy = "easy"
    case medium = "medium"
    case hard = "hard"
}

/// 取值来自 core，改了这里就编译不过
public enum MockQuestion_source: String, Codable, Sendable, CaseIterable {
    case stack = "stack"
    case opener = "opener"
    case claim = "claim"
    case gap = "gap"
    case weak = "weak"
    case library = "library"
    case closer = "closer"
}

public struct MockReplyArg0: Codable, Sendable {
    public let turnId: String
    public let answer: String
    public let limit: Double?

    public init(turnId: String, answer: String, limit: Double? = nil) {
        self.turnId = turnId
        self.answer = answer
        self.limit = limit
    }
}

public struct MockSaveAnswerArg0: Codable, Sendable {
    public let turnId: String
    public let answer: String

    public init(turnId: String, answer: String) {
        self.turnId = turnId
        self.answer = answer
    }
}

public struct MockStartArg0: Codable, Sendable {
    public let jobId: String?
    public let resumeVersionId: String?
    public let rounds: Double?
    public let prepPackId: String?

    public init(jobId: String? = nil, resumeVersionId: String? = nil, rounds: Double? = nil, prepPackId: String? = nil) {
        self.jobId = jobId
        self.resumeVersionId = resumeVersionId
        self.rounds = rounds
        self.prepPackId = prepPackId
    }
}

public struct MockStartResult: Codable, Sendable {
    public let sessionId: String
    public let plan: MockPlan

    public init(sessionId: String, plan: MockPlan) {
        self.sessionId = sessionId
        self.plan = plan
    }
}

public struct ModelGate: Codable, Sendable {
    public let task: ModelGate_task
    public let visibility: ModelGate_visibility
    public let ok: Bool
    public let reason: ModelGate_reason?
    public let message: String?
    public let provider: String?

    public init(task: ModelGate_task, visibility: ModelGate_visibility, ok: Bool, reason: ModelGate_reason? = nil, message: String? = nil, provider: String? = nil) {
        self.task = task
        self.visibility = visibility
        self.ok = ok
        self.reason = reason
        self.message = message
        self.provider = provider
    }
}

/// 取值来自 core，改了这里就编译不过
public enum ModelGate_reason: String, Codable, Sendable, CaseIterable {
    case privacy = "privacy"
    case none = "none"
}

/// 取值来自 core，改了这里就编译不过
public enum ModelGate_task: String, Codable, Sendable, CaseIterable {
    case code_analysis = "code_analysis"
    case code_map = "code_map"
    case resume_rewrite = "resume_rewrite"
    case interview_chat = "interview_chat"
    case question_answer = "question_answer"
    case transcript_extract = "transcript_extract"
    case kb_quiz = "kb_quiz"
    case practice_digest = "practice_digest"
    case md_extract = "md_extract"
    case collect_agent = "collect_agent"
    case site_finder = "site_finder"
    case form_fill = "form_fill"
    case claim_extract = "claim_extract"
    case greeting = "greeting"
}

/// 取值来自 core，改了这里就编译不过
public enum ModelGate_visibility: String, Codable, Sendable, CaseIterable {
    case `public` = "public"
    case `private` = "private"
    case nda = "nda"
}

public struct ModuleRow: Codable, Sendable {
    public let path: String
    public let fileCount: Double
    public let testFileCount: Double
    public let languages: [String]
    public let myCommits: Double
    public let myAdded: Double
    public let myDeleted: Double
    public let myShare: Double?
    public let totalCommits: Double
    public let otherAuthors: Double
    public let dependsOn: [String]
    public let dependedBy: [String]
    public let firstTouch: String?
    public let lastTouch: String?
    public let touchedByMe: Bool
    public let proposable: Bool
    public let topCommits: [ModuleRow_topCommitsItem]
    public let topFiles: [String]
    public let explained: Bool

    public init(path: String, fileCount: Double, testFileCount: Double, languages: [String], myCommits: Double, myAdded: Double, myDeleted: Double, myShare: Double? = nil, totalCommits: Double, otherAuthors: Double, dependsOn: [String], dependedBy: [String], firstTouch: String? = nil, lastTouch: String? = nil, touchedByMe: Bool, proposable: Bool, topCommits: [ModuleRow_topCommitsItem], topFiles: [String], explained: Bool) {
        self.path = path
        self.fileCount = fileCount
        self.testFileCount = testFileCount
        self.languages = languages
        self.myCommits = myCommits
        self.myAdded = myAdded
        self.myDeleted = myDeleted
        self.myShare = myShare
        self.totalCommits = totalCommits
        self.otherAuthors = otherAuthors
        self.dependsOn = dependsOn
        self.dependedBy = dependedBy
        self.firstTouch = firstTouch
        self.lastTouch = lastTouch
        self.touchedByMe = touchedByMe
        self.proposable = proposable
        self.topCommits = topCommits
        self.topFiles = topFiles
        self.explained = explained
    }
}

public struct ModuleRow_topCommitsItem: Codable, Sendable {
    public let sha: String
    public let date: String
    public let subject: String

    public init(sha: String, date: String, subject: String) {
        self.sha = sha
        self.date = date
        self.subject = subject
    }
}

public struct PipelineRow: Codable, Sendable {
    public let id: String
    public let company: String
    public let title: String
    public let channel: String
    public let sentAt: String
    public let status: String
    public let finalScore: Double?
    public let daysSince: Double
    public let lastEvent: PipelineRow_lastEvent?
    public let unconfirmedEvents: Double

    public init(id: String, company: String, title: String, channel: String, sentAt: String, status: String, finalScore: Double? = nil, daysSince: Double, lastEvent: PipelineRow_lastEvent? = nil, unconfirmedEvents: Double) {
        self.id = id
        self.company = company
        self.title = title
        self.channel = channel
        self.sentAt = sentAt
        self.status = status
        self.finalScore = finalScore
        self.daysSince = daysSince
        self.lastEvent = lastEvent
        self.unconfirmedEvents = unconfirmedEvents
    }
}

public struct PipelineRow_lastEvent: Codable, Sendable {
    public let type: String
    public let at: String
    public let confirmed: Bool

    public init(type: String, at: String, confirmed: Bool) {
        self.type = type
        self.at = at
        self.confirmed = confirmed
    }
}

public struct PracticeAttemptArg0: Codable, Sendable {
    public let questionId: String
    public let grade: Double
    public let seconds: Double?
    public let note: String?

    public init(questionId: String, grade: Double, seconds: Double? = nil, note: String? = nil) {
        self.questionId = questionId
        self.grade = grade
        self.seconds = seconds
        self.note = note
    }
}

public struct PracticeBoard: Codable, Sendable {
    public let kind: PracticeBoard_kind
    public let topics: [TopicCoverage]
    public let offSyllabus: [TopicCoverage]
    public let total: Double
    public let due: Double
    public let emptyTopics: Double

    public init(kind: PracticeBoard_kind, topics: [TopicCoverage], offSyllabus: [TopicCoverage], total: Double, due: Double, emptyTopics: Double) {
        self.kind = kind
        self.topics = topics
        self.offSyllabus = offSyllabus
        self.total = total
        self.due = due
        self.emptyTopics = emptyTopics
    }
}

/// 取值来自 core，改了这里就编译不过
public enum PracticeBoard_kind: String, Codable, Sendable, CaseIterable {
    case concept = "concept"
    case algorithm = "algorithm"
    case coding = "coding"
}

/// 取值来自 core，改了这里就编译不过
public enum PracticeBoardArg0: String, Codable, Sendable, CaseIterable {
    case concept = "concept"
    case algorithm = "algorithm"
    case coding = "coding"
}

public struct PracticeItem: Codable, Sendable {
    public let id: String
    public let content: String
    public let topic: String?
    public let kind: String
    public let difficulty: String?
    public let url: String?
    public let sourceType: String
    public let sourceRef: String
    public let credibility: String
    public let answerStandard: String?
    public let answerMine: String?
    public let origin: String?
    public let repetitions: Double
    public let nextReviewAt: String
    public let due: Bool
    public let attempts: Double
    public let lastGrade: Double?
    public let kbPage: String?
    public let kbFile: String?

    public init(id: String, content: String, topic: String? = nil, kind: String, difficulty: String? = nil, url: String? = nil, sourceType: String, sourceRef: String, credibility: String, answerStandard: String? = nil, answerMine: String? = nil, origin: String? = nil, repetitions: Double, nextReviewAt: String, due: Bool, attempts: Double, lastGrade: Double? = nil, kbPage: String? = nil, kbFile: String? = nil) {
        self.id = id
        self.content = content
        self.topic = topic
        self.kind = kind
        self.difficulty = difficulty
        self.url = url
        self.sourceType = sourceType
        self.sourceRef = sourceRef
        self.credibility = credibility
        self.answerStandard = answerStandard
        self.answerMine = answerMine
        self.origin = origin
        self.repetitions = repetitions
        self.nextReviewAt = nextReviewAt
        self.due = due
        self.attempts = attempts
        self.lastGrade = lastGrade
        self.kbPage = kbPage
        self.kbFile = kbFile
    }
}

public struct PracticeQuery: Codable, Sendable {
    public let kind: PracticeQuery_kind
    public let topic: String?
    public let difficulty: String?
    public let weakOnly: Bool?
    public let limit: Double?
    public let ids: [String]?

    public init(kind: PracticeQuery_kind, topic: String? = nil, difficulty: String? = nil, weakOnly: Bool? = nil, limit: Double? = nil, ids: [String]? = nil) {
        self.kind = kind
        self.topic = topic
        self.difficulty = difficulty
        self.weakOnly = weakOnly
        self.limit = limit
        self.ids = ids
    }
}

/// 取值来自 core，改了这里就编译不过
public enum PracticeQuery_kind: String, Codable, Sendable, CaseIterable {
    case concept = "concept"
    case algorithm = "algorithm"
    case coding = "coding"
}

public struct PracticeSourceDir: Codable, Sendable {
    public let path: String
    public let name: String
    public let depth: Double
    public let notes: Double
    public let concept: Double
    public let algorithm: Double
    public let topic: String?
    public let override: String?
    public let excluded: Bool
    public let ownExcluded: Bool

    public init(path: String, name: String, depth: Double, notes: Double, concept: Double, algorithm: Double, topic: String? = nil, override: String? = nil, excluded: Bool, ownExcluded: Bool) {
        self.path = path
        self.name = name
        self.depth = depth
        self.notes = notes
        self.concept = concept
        self.algorithm = algorithm
        self.topic = topic
        self.override = override
        self.excluded = excluded
        self.ownExcluded = ownExcluded
    }
}

public struct PracticeSourceRuleArg0: Codable, Sendable {
    public let path: String
    public let exclude: Bool?
    public let topic: String?
    public let resetTopic: Bool?

    public init(path: String, exclude: Bool? = nil, topic: String? = nil, resetTopic: Bool? = nil) {
        self.path = path
        self.exclude = exclude
        self.topic = topic
        self.resetTopic = resetTopic
    }
}

public struct PracticeSources: Codable, Sendable {
    public let ready: Bool
    public let notes: Double
    public let cards: PracticeSources_cards
    public let taken: Double
    public let excludedCards: Double
    public let dirs: [PracticeSourceDir]
    public let topics: [PracticeSourceTopic]
    public let topicChoices: [String]

    public init(ready: Bool, notes: Double, cards: PracticeSources_cards, taken: Double, excludedCards: Double, dirs: [PracticeSourceDir], topics: [PracticeSourceTopic], topicChoices: [String]) {
        self.ready = ready
        self.notes = notes
        self.cards = cards
        self.taken = taken
        self.excludedCards = excludedCards
        self.dirs = dirs
        self.topics = topics
        self.topicChoices = topicChoices
    }
}

public struct PracticeSources_cards: Codable, Sendable {
    public let concept: Double
    public let algorithm: Double

    public init(concept: Double, algorithm: Double) {
        self.concept = concept
        self.algorithm = algorithm
    }
}

public struct PracticeSourceTopic: Codable, Sendable {
    public let topic: String
    public let kind: PracticeSourceTopic_kind
    public let syllabus: Bool
    public let notes: Double
    public let cards: Double

    public init(topic: String, kind: PracticeSourceTopic_kind, syllabus: Bool, notes: Double, cards: Double) {
        self.topic = topic
        self.kind = kind
        self.syllabus = syllabus
        self.notes = notes
        self.cards = cards
    }
}

/// 取值来自 core，改了这里就编译不过
public enum PracticeSourceTopic_kind: String, Codable, Sendable, CaseIterable {
    case concept = "concept"
    case algorithm = "algorithm"
    case coding = "coding"
}

public struct PracticeTakeCardsArg0: Codable, Sendable {
    public let kind: PracticeTakeCardsArg0_kind?
    public let topic: String?
    public let file: String?
    public let count: Double

    public init(kind: PracticeTakeCardsArg0_kind? = nil, topic: String? = nil, file: String? = nil, count: Double) {
        self.kind = kind
        self.topic = topic
        self.file = file
        self.count = count
    }
}

/// 取值来自 core，改了这里就编译不过
public enum PracticeTakeCardsArg0_kind: String, Codable, Sendable, CaseIterable {
    case concept = "concept"
    case algorithm = "algorithm"
    case coding = "coding"
}

public struct PracticeTakeCardsResult: Codable, Sendable {
    public let added: Double
    public let ids: [String]

    public init(added: Double, ids: [String]) {
        self.added = added
        self.ids = ids
    }
}

public struct Preflight: Codable, Sendable {
    public let jobId: String
    public let postingId: String
    public let company: String
    public let companyId: String
    public let title: String
    public let roleFamily: String
    public let applicationKey: String
    public let alreadyApplied: Preflight_alreadyApplied?
    public let cooldown: CooldownHit
    public let scoreId: String?
    public let finalScore: Double?
    public let jdSha256: String?

    public init(jobId: String, postingId: String, company: String, companyId: String, title: String, roleFamily: String, applicationKey: String, alreadyApplied: Preflight_alreadyApplied? = nil, cooldown: CooldownHit, scoreId: String? = nil, finalScore: Double? = nil, jdSha256: String? = nil) {
        self.jobId = jobId
        self.postingId = postingId
        self.company = company
        self.companyId = companyId
        self.title = title
        self.roleFamily = roleFamily
        self.applicationKey = applicationKey
        self.alreadyApplied = alreadyApplied
        self.cooldown = cooldown
        self.scoreId = scoreId
        self.finalScore = finalScore
        self.jdSha256 = jdSha256
    }
}

public struct Preflight_alreadyApplied: Codable, Sendable {
    public let id: String
    public let sentAt: String

    public init(id: String, sentAt: String) {
        self.id = id
        self.sentAt = sentAt
    }
}

public struct PrepCorrection: Codable, Sendable {
    public let claimId: String
    public let field: String
    public let from: String?
    public let to: String?
    public let source: String
    public let occurredAt: String
    public let note: String?

    public init(claimId: String, field: String, from: String? = nil, to: String? = nil, source: String, occurredAt: String, note: String? = nil) {
        self.claimId = claimId
        self.field = field
        self.from = from
        self.to = to
        self.source = source
        self.occurredAt = occurredAt
        self.note = note
    }
}

public struct PrepCreateArg0: Codable, Sendable {
    public let applicationId: String
    public let scheduleId: String?

    public init(applicationId: String, scheduleId: String? = nil) {
        self.applicationId = applicationId
        self.scheduleId = scheduleId
    }
}

public struct PrepPackRow: Codable, Sendable {
    public let id: String
    public let applicationId: String
    public let scheduleId: String?
    public let revision: Double
    public let createdAt: String
    public let note: String?
    public let stale: Bool

    public init(id: String, applicationId: String, scheduleId: String? = nil, revision: Double, createdAt: String, note: String? = nil, stale: Bool) {
        self.id = id
        self.applicationId = applicationId
        self.scheduleId = scheduleId
        self.revision = revision
        self.createdAt = createdAt
        self.note = note
        self.stale = stale
    }
}

public struct PrepPackView: Codable, Sendable {
    public let id: String
    public let applicationId: String
    public let scheduleId: String?
    public let revision: Double
    public let revisions: Double
    public let createdAt: String
    public let note: String?
    public let notice: String?
    public let schedule: PrepPackView_schedule?
    public let frozen: FrozenPrepPackView
    public let current: PrepPackView_current

    public init(id: String, applicationId: String, scheduleId: String? = nil, revision: Double, revisions: Double, createdAt: String, note: String? = nil, notice: String? = nil, schedule: PrepPackView_schedule? = nil, frozen: FrozenPrepPackView, current: PrepPackView_current) {
        self.id = id
        self.applicationId = applicationId
        self.scheduleId = scheduleId
        self.revision = revision
        self.revisions = revisions
        self.createdAt = createdAt
        self.note = note
        self.notice = notice
        self.schedule = schedule
        self.frozen = frozen
        self.current = current
    }
}

public struct PrepPackView_current: Codable, Sendable {
    public let readiness: [ClaimReadiness]
    public let corrections: [PrepCorrection]
    public let weakNow: [PrepPackView_current_weakNowItem]
    public let jdChanged: Bool
    public let staleReasons: [String]

    public init(readiness: [ClaimReadiness], corrections: [PrepCorrection], weakNow: [PrepPackView_current_weakNowItem], jdChanged: Bool, staleReasons: [String]) {
        self.readiness = readiness
        self.corrections = corrections
        self.weakNow = weakNow
        self.jdChanged = jdChanged
        self.staleReasons = staleReasons
    }
}

public struct PrepPackView_current_weakNowItem: Codable, Sendable {
    public let questionId: String
    public let lastGrade: Double
    public let origin: String?

    public init(questionId: String, lastGrade: Double, origin: String? = nil) {
        self.questionId = questionId
        self.lastGrade = lastGrade
        self.origin = origin
    }
}

public struct PrepPackView_schedule: Codable, Sendable {
    public let round: String
    public let startAt: String
    public let status: String

    public init(round: String, startAt: String, status: String) {
        self.round = round
        self.startAt = startAt
        self.status = status
    }
}

public struct ProfileDraft: Codable, Sendable {
    public let fields: [String: String]
    public let records: ProfileDraft_records
    public let preferences: [String: JSONValue?]
    public let answers: [ProfileDraft_answersItem]

    public init(fields: [String: String], records: ProfileDraft_records, preferences: [String: JSONValue?], answers: [ProfileDraft_answersItem]) {
        self.fields = fields
        self.records = records
        self.preferences = preferences
        self.answers = answers
    }
}

public struct ProfileDraft_answersItem: Codable, Sendable {
    public let q: String
    public let a: String

    public init(q: String, a: String) {
        self.q = q
        self.a = a
    }
}

public struct ProfileDraft_records: Codable, Sendable {
    public let education: [[String: JSONValue?]]
    public let employment: [[String: JSONValue?]]
    public let certificate: [[String: JSONValue?]]
    public let language: [[String: JSONValue?]]
    public let award: [[String: JSONValue?]]
    public let project: [[String: JSONValue?]]

    public init(education: [[String: JSONValue?]], employment: [[String: JSONValue?]], certificate: [[String: JSONValue?]], language: [[String: JSONValue?]], award: [[String: JSONValue?]], project: [[String: JSONValue?]]) {
        self.education = education
        self.employment = employment
        self.certificate = certificate
        self.language = language
        self.award = award
        self.project = project
    }
}

public struct ProposedQuestion: Codable, Sendable {
    public let content: String
    public let fromId: String
    public let fromContent: String
    public let rationale: String
    public let duplicate: Bool

    public init(content: String, fromId: String, fromContent: String, rationale: String, duplicate: Bool) {
        self.content = content
        self.fromId = fromId
        self.fromContent = fromContent
        self.rationale = rationale
        self.duplicate = duplicate
    }
}

public struct ProposeView: Codable, Sendable {
    public let proposed: Double
    public let worksheetPath: String
    public let claimFiles: [String]
    public let skipped: [ProposeView_skippedItem]
    public let boundaryTodo: Bool

    public init(proposed: Double, worksheetPath: String, claimFiles: [String], skipped: [ProposeView_skippedItem], boundaryTodo: Bool) {
        self.proposed = proposed
        self.worksheetPath = worksheetPath
        self.claimFiles = claimFiles
        self.skipped = skipped
        self.boundaryTodo = boundaryTodo
    }
}

public struct ProposeView_skippedItem: Codable, Sendable {
    public let module: String
    public let reason: String

    public init(module: String, reason: String) {
        self.module = module
        self.reason = reason
    }
}

/// 取值来自 core，改了这里就编译不过
public enum ProvidersGateArg0: String, Codable, Sendable, CaseIterable {
    case code_analysis = "code_analysis"
    case code_map = "code_map"
    case resume_rewrite = "resume_rewrite"
    case interview_chat = "interview_chat"
    case question_answer = "question_answer"
    case transcript_extract = "transcript_extract"
    case kb_quiz = "kb_quiz"
    case practice_digest = "practice_digest"
    case md_extract = "md_extract"
    case collect_agent = "collect_agent"
    case site_finder = "site_finder"
    case form_fill = "form_fill"
    case claim_extract = "claim_extract"
    case greeting = "greeting"
}

/// 取值来自 core，改了这里就编译不过
public enum ProvidersGateArg1: String, Codable, Sendable, CaseIterable {
    case `public` = "public"
    case `private` = "private"
    case nda = "nda"
}

public struct ProvidersModelsResult: Codable, Sendable {
    public let models: [String]
    public let note: String

    public init(models: [String], note: String) {
        self.models = models
        self.note = note
    }
}

/// 取值来自 core，改了这里就编译不过
public enum ProvidersUseLocalArg0: String, Codable, Sendable, CaseIterable {
    case ollama = "ollama"
    case lmstudio = "lmstudio"
}

public struct ProvidersUseLocalResult: Codable, Sendable {
    public let id: String
    public let model: String

    public init(id: String, model: String) {
        self.id = id
        self.model = model
    }
}

public struct ProviderView: Codable, Sendable {
    public let id: String
    public let label: String
    public let `protocol`: ProviderView_protocol
    public let baseUrl: String
    public let model: String
    public let enabled: Bool
    public let routeId: String?
    public let kind: ProviderView_kind?
    public let maxVisibility: ProviderView_maxVisibility?
    public let localEngine: ProviderView_localEngine?
    public let loopback: Bool?
    public let acceptsPrivate: Bool?
    public let acceptsRecordings: Bool?
    public let audioModel: String?
    public let hasKey: Bool?
    public let keyHint: String?
    public let usedFor: [String]?

    public init(id: String, label: String, `protocol`: ProviderView_protocol, baseUrl: String, model: String, enabled: Bool, routeId: String? = nil, kind: ProviderView_kind? = nil, maxVisibility: ProviderView_maxVisibility? = nil, localEngine: ProviderView_localEngine? = nil, loopback: Bool? = nil, acceptsPrivate: Bool? = nil, acceptsRecordings: Bool? = nil, audioModel: String? = nil, hasKey: Bool? = nil, keyHint: String? = nil, usedFor: [String]? = nil) {
        self.id = id
        self.label = label
        self.`protocol` = `protocol`
        self.baseUrl = baseUrl
        self.model = model
        self.enabled = enabled
        self.routeId = routeId
        self.kind = kind
        self.maxVisibility = maxVisibility
        self.localEngine = localEngine
        self.loopback = loopback
        self.acceptsPrivate = acceptsPrivate
        self.acceptsRecordings = acceptsRecordings
        self.audioModel = audioModel
        self.hasKey = hasKey
        self.keyHint = keyHint
        self.usedFor = usedFor
    }
}

/// 取值来自 core，改了这里就编译不过
public enum ProviderView_kind: String, Codable, Sendable, CaseIterable {
    case api = "api"
    case local = "local"
}

/// 取值来自 core，改了这里就编译不过
public enum ProviderView_localEngine: String, Codable, Sendable, CaseIterable {
    case ollama = "ollama"
    case lmstudio = "lmstudio"
    case vllm = "vllm"
    case llamacpp = "llamacpp"
    case other = "other"
}

/// 取值来自 core，改了这里就编译不过
public enum ProviderView_maxVisibility: String, Codable, Sendable, CaseIterable {
    case `public` = "public"
    case `private` = "private"
    case nda = "nda"
}

/// 取值来自 core，改了这里就编译不过
public enum ProviderView_protocol: String, Codable, Sendable, CaseIterable {
    case openai = "openai"
    case anthropic = "anthropic"
}

public struct QueuedJob: Codable, Sendable {
    public let jobId: String
    public let company: String
    public let title: String
    public let city: String?
    public let score: Double?
    public let note: String?
    public let queuedAt: String
    public let applied: Bool

    public init(jobId: String, company: String, title: String, city: String? = nil, score: Double? = nil, note: String? = nil, queuedAt: String, applied: Bool) {
        self.jobId = jobId
        self.company = company
        self.title = title
        self.city = city
        self.score = score
        self.note = note
        self.queuedAt = queuedAt
        self.applied = applied
    }
}

public struct ReadinessCounts: Codable, Sendable {
    public let solid: Double
    public let shaky: Double
    public let failed: Double

    public init(solid: Double, shaky: Double, failed: Double) {
        self.solid = solid
        self.shaky = shaky
        self.failed = failed
    }
}

public struct ReadingRef: Codable, Sendable {
    public let site: String
    public let title: String
    public let url: String

    public init(site: String, title: String, url: String) {
        self.site = site
        self.title = title
        self.url = url
    }
}

public struct RecExtractTurnsArg0: Codable, Sendable {
    public let recordingId: String
    public let redactedText: String

    public init(recordingId: String, redactedText: String) {
        self.recordingId = recordingId
        self.redactedText = redactedText
    }
}

public struct RecImportArg0: Codable, Sendable {
    public let label: String?
    public let jobId: String?
    public let recordedAt: String?

    public init(label: String? = nil, jobId: String? = nil, recordedAt: String? = nil) {
        self.label = label
        self.jobId = jobId
        self.recordedAt = recordedAt
    }
}

public struct RecImportTurnsArg0: Codable, Sendable {
    public let recordingId: String
    public let label: String
    public let turns: [RecImportTurnsArg0_turnsItem]

    public init(recordingId: String, label: String, turns: [RecImportTurnsArg0_turnsItem]) {
        self.recordingId = recordingId
        self.label = label
        self.turns = turns
    }
}

public struct RecImportTurnsArg0_turnsItem: Codable, Sendable {
    public let question: String
    public let answer: String

    public init(question: String, answer: String) {
        self.question = question
        self.answer = answer
    }
}

public struct RecImportTurnsResult: Codable, Sendable {
    public let sessionId: String
    public let count: Double

    public init(sessionId: String, count: Double) {
        self.sessionId = sessionId
        self.count = count
    }
}

public struct RecordingRow: Codable, Sendable {
    public let id: String
    public let jobId: String?
    public let label: String
    public let status: String
    public let sources: String
    public let consentConfirmedAt: String
    public let startedAt: String
    public let stoppedAt: String?
    public let durationSec: Double
    public let bytes: Double
    public let sha256: String?
    public let file: String?
    public let purgeAfter: String?
    public let keep: Bool
    public let hasTranscript: Bool
    public let note: String?
    public let error: String?
    public let fileExists: Bool
    public let needsConversion: Bool
    public let transcribedVia: String?

    public init(id: String, jobId: String? = nil, label: String, status: String, sources: String, consentConfirmedAt: String, startedAt: String, stoppedAt: String? = nil, durationSec: Double, bytes: Double, sha256: String? = nil, file: String? = nil, purgeAfter: String? = nil, keep: Bool, hasTranscript: Bool, note: String? = nil, error: String? = nil, fileExists: Bool, needsConversion: Bool, transcribedVia: String? = nil) {
        self.id = id
        self.jobId = jobId
        self.label = label
        self.status = status
        self.sources = sources
        self.consentConfirmedAt = consentConfirmedAt
        self.startedAt = startedAt
        self.stoppedAt = stoppedAt
        self.durationSec = durationSec
        self.bytes = bytes
        self.sha256 = sha256
        self.file = file
        self.purgeAfter = purgeAfter
        self.keep = keep
        self.hasTranscript = hasTranscript
        self.note = note
        self.error = error
        self.fileExists = fileExists
        self.needsConversion = needsConversion
        self.transcribedVia = transcribedVia
    }
}

public struct RecTranscribeArg1: Codable, Sendable {
    public let cloud: String

    public init(cloud: String) {
        self.cloud = cloud
    }
}

public struct RedactedTranscript: Codable, Sendable {
    public let text: String
    public let removed: [String]
    public let note: String

    public init(text: String, removed: [String], note: String) {
        self.text = text
        self.removed = removed
        self.note = note
    }
}

public struct RepomapScanArg1: Codable, Sendable {
    public let minShare: Double?
    public let minCommits: Double?
    public let maxCommits: Double?

    public init(minShare: Double? = nil, minCommits: Double? = nil, maxCommits: Double? = nil) {
        self.minShare = minShare
        self.minCommits = minCommits
        self.maxCommits = maxCommits
    }
}

public struct ReposAddLocalArg0: Codable, Sendable {
    public let localPath: String
    public let visibility: String?
    public let authors: [String]?

    public init(localPath: String, visibility: String? = nil, authors: [String]? = nil) {
        self.localPath = localPath
        self.visibility = visibility
        self.authors = authors
    }
}

public struct ReposAddLocalResult: Codable, Sendable {
    public let full_name: String

    public init(full_name: String) {
        self.full_name = full_name
    }
}

public struct ReposCloneArg0: Codable, Sendable {
    public let ref: String
    public let visibility: String?
    public let authors: [String]?

    public init(ref: String, visibility: String? = nil, authors: [String]? = nil) {
        self.ref = ref
        self.visibility = visibility
        self.authors = authors
    }
}

public struct ReposCloneResult: Codable, Sendable {
    public let fullName: String
    public let localPath: String
    public let via: String
    public let alreadyThere: Bool

    public init(fullName: String, localPath: String, via: String, alreadyThere: Bool) {
        self.fullName = fullName
        self.localPath = localPath
        self.via = via
        self.alreadyThere = alreadyThere
    }
}

public struct RepoSession: Codable, Sendable {
    public let fullName: String
    public let explained: [String]
    public let scannedAt: String

    public init(fullName: String, explained: [String], scannedAt: String) {
        self.fullName = fullName
        self.explained = explained
        self.scannedAt = scannedAt
    }
}

public struct ReposGhSaveTokenResult: Codable, Sendable {
    public let login: String

    public init(login: String) {
        self.login = login
    }
}

public struct ReposImportArchiveArg0: Codable, Sendable {
    public let file: String
    public let name: String?
    public let visibility: String?

    public init(file: String, name: String? = nil, visibility: String? = nil) {
        self.file = file
        self.name = name
        self.visibility = visibility
    }
}

public struct ReposImportArchiveResult: Codable, Sendable {
    public let fullName: String
    public let files: Double
    public let bytes: Double

    public init(fullName: String, files: Double, bytes: Double) {
        self.fullName = fullName
        self.files = files
        self.bytes = bytes
    }
}

/// 取值来自 core，改了这里就编译不过
public enum ReposSetVisibilityArg1: String, Codable, Sendable, CaseIterable {
    case `public` = "public"
    case `private` = "private"
    case nda = "nda"
}

public struct RepoStatus: Codable, Sendable {
    public let full_name: String
    public let local_path: String
    public let visibility: RepoStatus_visibility
    public let source: RepoStatus_source
    public let authors: [String]
    public let since: String?
    public let exists: Bool
    public let isGit: Bool
    public let head: String?
    public let identities: [RepoStatus_identitiesItem]
    public let myCommits: Double
    public let totalCommits: Double

    public init(full_name: String, local_path: String, visibility: RepoStatus_visibility, source: RepoStatus_source, authors: [String], since: String? = nil, exists: Bool, isGit: Bool, head: String? = nil, identities: [RepoStatus_identitiesItem], myCommits: Double, totalCommits: Double) {
        self.full_name = full_name
        self.local_path = local_path
        self.visibility = visibility
        self.source = source
        self.authors = authors
        self.since = since
        self.exists = exists
        self.isGit = isGit
        self.head = head
        self.identities = identities
        self.myCommits = myCommits
        self.totalCommits = totalCommits
    }
}

public struct RepoStatus_identitiesItem: Codable, Sendable {
    public let identity: String
    public let commits: Double

    public init(identity: String, commits: Double) {
        self.identity = identity
        self.commits = commits
    }
}

/// 取值来自 core，改了这里就编译不过
public enum RepoStatus_source: String, Codable, Sendable, CaseIterable {
    case git = "git"
    case archive = "archive"
}

/// 取值来自 core，改了这里就编译不过
public enum RepoStatus_visibility: String, Codable, Sendable, CaseIterable {
    case `public` = "public"
    case `private` = "private"
    case nda = "nda"
}

public struct ResumeExtract: Codable, Sendable {
    public let items: [ResumeItem]
    public let dropped: [ResumeExtract_droppedItem]
    public let removed: [String]
    public let provider: String

    public init(items: [ResumeItem], dropped: [ResumeExtract_droppedItem], removed: [String], provider: String) {
        self.items = items
        self.dropped = dropped
        self.removed = removed
        self.provider = provider
    }
}

public struct ResumeExtract_droppedItem: Codable, Sendable {
    public let reason: String
    public let text: String

    public init(reason: String, text: String) {
        self.reason = reason
        self.text = text
    }
}

public struct ResumeGenerateArg0: Codable, Sendable {
    public let jobId: String?
    public let jdText: String?
    public let targetRole: String?
    public let mode: ResumeGenerateArg0_mode?
    public let rewrite: Bool?
    public let max: Double?
    public let template: String?

    public init(jobId: String? = nil, jdText: String? = nil, targetRole: String? = nil, mode: ResumeGenerateArg0_mode? = nil, rewrite: Bool? = nil, max: Double? = nil, template: String? = nil) {
        self.jobId = jobId
        self.jdText = jdText
        self.targetRole = targetRole
        self.mode = mode
        self.rewrite = rewrite
        self.max = max
        self.template = template
    }
}

/// 取值来自 core，改了这里就编译不过
public enum ResumeGenerateArg0_mode: String, Codable, Sendable, CaseIterable {
    case draft = "draft"
    case final = "final"
}

public struct ResumeImportPick: Codable, Sendable {
    public let quote: String
    public let section: String?
    public let tags: [String]?
    public let level: ResumeImportPick_level

    public init(quote: String, section: String? = nil, tags: [String]? = nil, level: ResumeImportPick_level) {
        self.quote = quote
        self.section = section
        self.tags = tags
        self.level = level
    }
}

/// 取值来自 core，改了这里就编译不过
public enum ResumeImportPick_level: String, Codable, Sendable, CaseIterable {
    case 参与 = "参与"
    case 负责模块 = "负责模块"
    case 主导方案或交付 = "主导方案或交付"
    case 项目负责人 = "项目负责人"
}

public struct ResumeImportResult: Codable, Sendable {
    public let created: [String]
    public let rejected: Double
    public let skipped: Double

    public init(created: [String], rejected: Double, skipped: Double) {
        self.created = created
        self.rejected = rejected
        self.skipped = skipped
    }
}

public struct ResumeItem: Codable, Sendable {
    public let id: String
    public let quote: String
    public let section: String?
    public let sectionInProfile: Bool
    public let tags: [String]
    public let level: ResumeItem_level
    public let levelWord: String?
    public let duplicate: Bool

    public init(id: String, quote: String, section: String? = nil, sectionInProfile: Bool, tags: [String], level: ResumeItem_level, levelWord: String? = nil, duplicate: Bool) {
        self.id = id
        self.quote = quote
        self.section = section
        self.sectionInProfile = sectionInProfile
        self.tags = tags
        self.level = level
        self.levelWord = levelWord
        self.duplicate = duplicate
    }
}

/// 取值来自 core，改了这里就编译不过
public enum ResumeItem_level: String, Codable, Sendable, CaseIterable {
    case 参与 = "参与"
    case 负责模块 = "负责模块"
    case 主导方案或交付 = "主导方案或交付"
    case 项目负责人 = "项目负责人"
}

public struct ResumeTemplate: Codable, Sendable {
    public let id: String
    public let name: String
    public let note: String
    public let engine: ResumeTemplate_engine
    public let credit: TemplateCredit?
    public let custom: Bool?

    public init(id: String, name: String, note: String, engine: ResumeTemplate_engine, credit: TemplateCredit? = nil, custom: Bool? = nil) {
        self.id = id
        self.name = name
        self.note = note
        self.engine = engine
        self.credit = credit
        self.custom = custom
    }
}

/// 取值来自 core，改了这里就编译不过
public enum ResumeTemplate_engine: String, Codable, Sendable, CaseIterable {
    case html = "html"
    case latex = "latex"
}

public struct ResumeVersionRow: Codable, Sendable {
    public let id: String
    public let label: String
    public let jobId: String?
    public let company: String?
    public let jobTitle: String?
    public let targetRole: String?
    public let mode: String?
    public let template: String?
    public let jdSha256: String?
    public let renderedSha256: String?
    public let createdAt: String
    public let adoptedAt: String?
    public let bulletCount: Double
    public let sentCount: Double
    public let staleReasons: [String]

    public init(id: String, label: String, jobId: String? = nil, company: String? = nil, jobTitle: String? = nil, targetRole: String? = nil, mode: String? = nil, template: String? = nil, jdSha256: String? = nil, renderedSha256: String? = nil, createdAt: String, adoptedAt: String? = nil, bulletCount: Double, sentCount: Double, staleReasons: [String]) {
        self.id = id
        self.label = label
        self.jobId = jobId
        self.company = company
        self.jobTitle = jobTitle
        self.targetRole = targetRole
        self.mode = mode
        self.template = template
        self.jdSha256 = jdSha256
        self.renderedSha256 = renderedSha256
        self.createdAt = createdAt
        self.adoptedAt = adoptedAt
        self.bulletCount = bulletCount
        self.sentCount = sentCount
        self.staleReasons = staleReasons
    }
}

public struct ReverseEdgeEffect: Codable, Sendable {
    public let claimId: String
    public let field: String
    public let from: String
    public let to: String
    public let reason: String

    public init(claimId: String, field: String, from: String, to: String, reason: String) {
        self.claimId = claimId
        self.field = field
        self.from = from
        self.to = to
        self.reason = reason
    }
}

public struct ReviewRow: Codable, Sendable {
    public let jobId: String
    public let company: String
    public let title: String
    public let score: Double?
    public let reason: String?
    public let note: String?
    public let at: String

    public init(jobId: String, company: String, title: String, score: Double? = nil, reason: String? = nil, note: String? = nil, at: String) {
        self.jobId = jobId
        self.company = company
        self.title = title
        self.score = score
        self.reason = reason
        self.note = note
        self.at = at
    }
}

public struct RoutePreview: Codable, Sendable {
    public let ok: Bool
    public let provider: String?
    public let model: String?
    public let kind: String?
    public let reason: String?
    public let privacy: Bool

    public init(ok: Bool, provider: String? = nil, model: String? = nil, kind: String? = nil, reason: String? = nil, privacy: Bool) {
        self.ok = ok
        self.provider = provider
        self.model = model
        self.kind = kind
        self.reason = reason
        self.privacy = privacy
    }
}

public struct RubricDraft: Codable, Sendable {
    public let domain: String?
    public let seeking: RubricDraft_seeking?
    public let cities: [String]?
    public let accept_remote: Bool?
    public let stack: [String]?
    public let target_roles: [String]?
    public let acceptable_schedules: [String]?
    public let degree: RubricDraft_degree?
    public let exp_years: Double?
    public let salary_floor_yuan: Double?
    public let salary_target_yuan: Double?

    public init(domain: String? = nil, seeking: RubricDraft_seeking? = nil, cities: [String]? = nil, accept_remote: Bool? = nil, stack: [String]? = nil, target_roles: [String]? = nil, acceptable_schedules: [String]? = nil, degree: RubricDraft_degree? = nil, exp_years: Double? = nil, salary_floor_yuan: Double? = nil, salary_target_yuan: Double? = nil) {
        self.domain = domain
        self.seeking = seeking
        self.cities = cities
        self.accept_remote = accept_remote
        self.stack = stack
        self.target_roles = target_roles
        self.acceptable_schedules = acceptable_schedules
        self.degree = degree
        self.exp_years = exp_years
        self.salary_floor_yuan = salary_floor_yuan
        self.salary_target_yuan = salary_target_yuan
    }
}

/// 取值来自 core，改了这里就编译不过
public enum RubricDraft_degree: String, Codable, Sendable, CaseIterable {
    case 大专 = "大专"
    case 本科 = "本科"
    case 硕士 = "硕士"
    case 博士 = "博士"
}

/// 取值来自 core，改了这里就编译不过
public enum RubricDraft_seeking: String, Codable, Sendable, CaseIterable {
    case 实习 = "实习"
    case 校招 = "校招"
    case 社招 = "社招"
}

public struct RubricReview: Codable, Sendable {
    public let highScoreIgnored: [ReviewRow]
    public let lowScoreApplied: [ReviewRow]
    public let reasonClusters: [RubricReview_reasonClustersItem]
    public let profileVersion: String
    public let rubricVersion: String

    public init(highScoreIgnored: [ReviewRow], lowScoreApplied: [ReviewRow], reasonClusters: [RubricReview_reasonClustersItem], profileVersion: String, rubricVersion: String) {
        self.highScoreIgnored = highScoreIgnored
        self.lowScoreApplied = lowScoreApplied
        self.reasonClusters = reasonClusters
        self.profileVersion = profileVersion
        self.rubricVersion = rubricVersion
    }
}

public struct RubricReview_reasonClustersItem: Codable, Sendable {
    public let reason: String
    public let count: Double
    public let avgScore: Double?

    public init(reason: String, count: Double, avgScore: Double? = nil) {
        self.reason = reason
        self.count = count
        self.avgScore = avgScore
    }
}

public struct SavedTranscript: Codable, Sendable {
    public let recordingId: String
    public let sha256: String
    public let text: String
    public let segments: [TranscriptSegment]
    public let via: String?

    public init(recordingId: String, sha256: String, text: String, segments: [TranscriptSegment], via: String? = nil) {
        self.recordingId = recordingId
        self.sha256 = sha256
        self.text = text
        self.segments = segments
        self.via = via
    }
}

public struct SavedWriteup: Codable, Sendable {
    public let file: String
    public let markdown: String
    public let included: Double
    public let excluded: Double
    public let maxVisibility: SavedWriteup_maxVisibility

    public init(file: String, markdown: String, included: Double, excluded: Double, maxVisibility: SavedWriteup_maxVisibility) {
        self.file = file
        self.markdown = markdown
        self.included = included
        self.excluded = excluded
        self.maxVisibility = maxVisibility
    }
}

/// 取值来自 core，改了这里就编译不过
public enum SavedWriteup_maxVisibility: String, Codable, Sendable, CaseIterable {
    case `public` = "public"
    case `private` = "private"
    case nda = "nda"
}

public struct SaveResult: Codable, Sendable {
    public let file: String
    public let issues: [SaveResult_issuesItem]

    public init(file: String, issues: [SaveResult_issuesItem]) {
        self.file = file
        self.issues = issues
    }
}

public struct SaveResult_issuesItem: Codable, Sendable {
    public let path: String
    public let message: String

    public init(path: String, message: String) {
        self.path = path
        self.message = message
    }
}

public struct ScanView: Codable, Sendable {
    public let fullName: String
    public let localPath: String
    public let visibility: String
    public let source: String
    public let attribution: ScanView_attribution
    public let files: Double
    public let moduleCount: Double
    public let myCommits: Double
    public let totalCommits: Double
    public let headSha: String?
    public let diagnostics: [String]
    public let modules: [ModuleRow]
    public let route: RoutePreview
    public let scannedAt: String

    public init(fullName: String, localPath: String, visibility: String, source: String, attribution: ScanView_attribution, files: Double, moduleCount: Double, myCommits: Double, totalCommits: Double, headSha: String? = nil, diagnostics: [String], modules: [ModuleRow], route: RoutePreview, scannedAt: String) {
        self.fullName = fullName
        self.localPath = localPath
        self.visibility = visibility
        self.source = source
        self.attribution = attribution
        self.files = files
        self.moduleCount = moduleCount
        self.myCommits = myCommits
        self.totalCommits = totalCommits
        self.headSha = headSha
        self.diagnostics = diagnostics
        self.modules = modules
        self.route = route
        self.scannedAt = scannedAt
    }
}

/// 取值来自 core，改了这里就编译不过
public enum ScanView_attribution: String, Codable, Sendable, CaseIterable {
    case git = "git"
    case unavailable = "unavailable"
}

public struct SchedAddArg0: Codable, Sendable {
    public let applicationId: String
    public let round: String
    public let startAt: String
    public let durationMin: Double?
    public let location: String?
    public let note: String?
    public let sourceEventId: Double?

    public init(applicationId: String, round: String, startAt: String, durationMin: Double? = nil, location: String? = nil, note: String? = nil, sourceEventId: Double? = nil) {
        self.applicationId = applicationId
        self.round = round
        self.startAt = startAt
        self.durationMin = durationMin
        self.location = location
        self.note = note
        self.sourceEventId = sourceEventId
    }
}

public struct SchedIcsResult: Codable, Sendable {
    public let file: String
    public let opened: Bool

    public init(file: String, opened: Bool) {
        self.file = file
        self.opened = opened
    }
}

public struct ScheduleRow: Codable, Sendable {
    public let id: String
    public let applicationId: String
    public let company: String
    public let title: String
    public let round: String
    public let startAt: String
    public let tz: String
    public let durationMin: Double
    public let location: String?
    public let status: ScheduleRow_status
    public let icsUid: String
    public let icsSequence: Double
    public let sourceEventId: Double?
    public let note: String?
    public let hoursAway: Double
    public let latestPrepPackId: String?

    public init(id: String, applicationId: String, company: String, title: String, round: String, startAt: String, tz: String, durationMin: Double, location: String? = nil, status: ScheduleRow_status, icsUid: String, icsSequence: Double, sourceEventId: Double? = nil, note: String? = nil, hoursAway: Double, latestPrepPackId: String? = nil) {
        self.id = id
        self.applicationId = applicationId
        self.company = company
        self.title = title
        self.round = round
        self.startAt = startAt
        self.tz = tz
        self.durationMin = durationMin
        self.location = location
        self.status = status
        self.icsUid = icsUid
        self.icsSequence = icsSequence
        self.sourceEventId = sourceEventId
        self.note = note
        self.hoursAway = hoursAway
        self.latestPrepPackId = latestPrepPackId
    }
}

/// 取值来自 core，改了这里就编译不过
public enum ScheduleRow_status: String, Codable, Sendable, CaseIterable {
    case confirmed = "confirmed"
    case cancelled = "cancelled"
}

public struct ScoreRunResult: Codable, Sendable {
    public let count: Double
    public let rubricVersion: String

    public init(count: Double, rubricVersion: String) {
        self.count = count
        self.rubricVersion = rubricVersion
    }
}

public struct ScoreTrace: Codable, Sendable {
    public let schema_version: Double
    public let rubric_version: String
    public let profile_version: String
    public let components: [String: Component]
    public let unknown_dims: [ScoreTrace_unknown_dimsItem]
    public let na_dims: [ScoreTrace_na_dimsItem]?
    public let seeking: String?
    public let tiered_weights: Bool?
    public let gates: [GateResult]
    public let hard_gaps: [String]
    public let caps: [String]
    public let capped_by: String?
    public let raw_score: Double
    public let final_score: Double
    public let coverage: Double
    public let injection_flags: [String]

    public init(schema_version: Double, rubric_version: String, profile_version: String, components: [String: Component], unknown_dims: [ScoreTrace_unknown_dimsItem], na_dims: [ScoreTrace_na_dimsItem]? = nil, seeking: String? = nil, tiered_weights: Bool? = nil, gates: [GateResult], hard_gaps: [String], caps: [String], capped_by: String? = nil, raw_score: Double, final_score: Double, coverage: Double, injection_flags: [String]) {
        self.schema_version = schema_version
        self.rubric_version = rubric_version
        self.profile_version = profile_version
        self.components = components
        self.unknown_dims = unknown_dims
        self.na_dims = na_dims
        self.seeking = seeking
        self.tiered_weights = tiered_weights
        self.gates = gates
        self.hard_gaps = hard_gaps
        self.caps = caps
        self.capped_by = capped_by
        self.raw_score = raw_score
        self.final_score = final_score
        self.coverage = coverage
        self.injection_flags = injection_flags
    }
}

/// 取值来自 core，改了这里就编译不过
public enum ScoreTrace_na_dimsItem: String, Codable, Sendable, CaseIterable {
    case core_stack = "core_stack"
    case experience = "experience"
    case salary = "salary"
    case location = "location"
    case schedule = "schedule"
    case company = "company"
    case education = "education"
}

/// 取值来自 core，改了这里就编译不过
public enum ScoreTrace_unknown_dimsItem: String, Codable, Sendable, CaseIterable {
    case core_stack = "core_stack"
    case experience = "experience"
    case salary = "salary"
    case location = "location"
    case schedule = "schedule"
    case company = "company"
    case education = "education"
}

public struct SessionRow: Codable, Sendable {
    public let id: String
    public let kind: SessionRow_kind
    public let label: String
    public let jobId: String?
    public let recordingId: String?
    public let startedAt: String
    public let endedAt: String?
    public let turns: Double
    public let answered: Double
    public let failed: Double
    public let readinessChanges: Double

    public init(id: String, kind: SessionRow_kind, label: String, jobId: String? = nil, recordingId: String? = nil, startedAt: String, endedAt: String? = nil, turns: Double, answered: Double, failed: Double, readinessChanges: Double) {
        self.id = id
        self.kind = kind
        self.label = label
        self.jobId = jobId
        self.recordingId = recordingId
        self.startedAt = startedAt
        self.endedAt = endedAt
        self.turns = turns
        self.answered = answered
        self.failed = failed
        self.readinessChanges = readinessChanges
    }
}

/// 取值来自 core，改了这里就编译不过
public enum SessionRow_kind: String, Codable, Sendable, CaseIterable {
    case mock = "mock"
    case real = "real"
    case drill = "drill"
}

public struct SettingsView: Codable, Sendable {
    public let providers: [ProviderView]
    public let local: LocalInferenceView
    public let configError: String?
    public let dbPath: String

    public init(providers: [ProviderView], local: LocalInferenceView, configError: String? = nil, dbPath: String) {
        self.providers = providers
        self.local = local
        self.configError = configError
        self.dbPath = dbPath
    }
}

public struct SourceDraft: Codable, Sendable {
    public let id: String
    public let platform: SourceDraft_platform
    public let enabled: Bool
    public let note: String?
    public let board: String?
    public let company: String?
    public let adapter: String?
    public let site: String?
    public let keywords: [String]?
    public let cities: [String]?
    public let pages: Double?
    public let browserUa: Bool?
    public let urls: [String]?
    public let url: String?

    public init(id: String, platform: SourceDraft_platform, enabled: Bool, note: String? = nil, board: String? = nil, company: String? = nil, adapter: String? = nil, site: String? = nil, keywords: [String]? = nil, cities: [String]? = nil, pages: Double? = nil, browserUa: Bool? = nil, urls: [String]? = nil, url: String? = nil) {
        self.id = id
        self.platform = platform
        self.enabled = enabled
        self.note = note
        self.board = board
        self.company = company
        self.adapter = adapter
        self.site = site
        self.keywords = keywords
        self.cities = cities
        self.pages = pages
        self.browserUa = browserUa
        self.urls = urls
        self.url = url
    }
}

/// 取值来自 core，改了这里就编译不过
public enum SourceDraft_platform: String, Codable, Sendable, CaseIterable {
    case api = "api"
    case greenhouse = "greenhouse"
    case lever = "lever"
    case ashby = "ashby"
    case cdp = "cdp"
    case jsonld = "jsonld"
    case feishu = "feishu"
}

public struct SourceHealth: Codable, Sendable {
    public let sourceId: String
    public let platform: String
    public let lastRunAt: String?
    public let lastOkAt: String?
    public let consecutiveFailures: Double
    public let lastError: String?
    public let totalJobs: Double

    public init(sourceId: String, platform: String, lastRunAt: String? = nil, lastOkAt: String? = nil, consecutiveFailures: Double, lastError: String? = nil, totalJobs: Double) {
        self.sourceId = sourceId
        self.platform = platform
        self.lastRunAt = lastRunAt
        self.lastOkAt = lastOkAt
        self.consecutiveFailures = consecutiveFailures
        self.lastError = lastError
        self.totalJobs = totalJobs
    }
}

public struct SourceRow: Codable, Sendable {
    public let health: SourceHealth
    public let needs: String
    public let id: String
    public let platform: SourceRow_platform
    public let enabled: Bool
    public let note: String?
    public let board: String?
    public let company: String?
    public let adapter: String?
    public let site: String?
    public let keywords: [String]?
    public let cities: [String]?
    public let pages: Double?
    public let browserUa: Bool?
    public let urls: [String]?
    public let url: String?

    public init(health: SourceHealth, needs: String, id: String, platform: SourceRow_platform, enabled: Bool, note: String? = nil, board: String? = nil, company: String? = nil, adapter: String? = nil, site: String? = nil, keywords: [String]? = nil, cities: [String]? = nil, pages: Double? = nil, browserUa: Bool? = nil, urls: [String]? = nil, url: String? = nil) {
        self.health = health
        self.needs = needs
        self.id = id
        self.platform = platform
        self.enabled = enabled
        self.note = note
        self.board = board
        self.company = company
        self.adapter = adapter
        self.site = site
        self.keywords = keywords
        self.cities = cities
        self.pages = pages
        self.browserUa = browserUa
        self.urls = urls
        self.url = url
    }
}

/// 取值来自 core，改了这里就编译不过
public enum SourceRow_platform: String, Codable, Sendable, CaseIterable {
    case api = "api"
    case greenhouse = "greenhouse"
    case lever = "lever"
    case ashby = "ashby"
    case cdp = "cdp"
    case jsonld = "jsonld"
    case feishu = "feishu"
}

public struct SourceRunResult: Codable, Sendable {
    public let sourceId: String
    public let platform: String
    public let ok: Bool
    public let fetched: Double
    public let ingested: Double
    public let newJobs: Double
    public let rejected: [SourceRunResult_rejectedItem]
    public let error: String?
    public let durationMs: Double

    public init(sourceId: String, platform: String, ok: Bool, fetched: Double, ingested: Double, newJobs: Double, rejected: [SourceRunResult_rejectedItem], error: String? = nil, durationMs: Double) {
        self.sourceId = sourceId
        self.platform = platform
        self.ok = ok
        self.fetched = fetched
        self.ingested = ingested
        self.newJobs = newJobs
        self.rejected = rejected
        self.error = error
        self.durationMs = durationMs
    }
}

public struct SourceRunResult_rejectedItem: Codable, Sendable {
    public let reason: String
    public let sample: String?

    public init(reason: String, sample: String? = nil) {
        self.reason = reason
        self.sample = sample
    }
}

public struct SourcesAutoTickArg0: Codable, Sendable {
    public let userActive: Bool

    public init(userActive: Bool) {
        self.userActive = userActive
    }
}

public struct SourcesSaveTargetArg0: Codable, Sendable {
    public let seeking: SourcesSaveTargetArg0_seeking
    public let cities: [String]
    public let keywords: [String]
    public let everyHours: Double

    public init(seeking: SourcesSaveTargetArg0_seeking, cities: [String], keywords: [String], everyHours: Double) {
        self.seeking = seeking
        self.cities = cities
        self.keywords = keywords
        self.everyHours = everyHours
    }
}

/// 取值来自 core，改了这里就编译不过
public enum SourcesSaveTargetArg0_seeking: String, Codable, Sendable, CaseIterable {
    case 实习 = "实习"
    case 校招 = "校招"
    case 社招 = "社招"
}

public struct StaleFileWarning: Codable, Sendable {
    public let claimId: String
    public let field: String
    public let fileValue: String
    public let dbValue: String
    public let source: String
    public let occurredAt: String
    public let note: String?

    public init(claimId: String, field: String, fileValue: String, dbValue: String, source: String, occurredAt: String, note: String? = nil) {
        self.claimId = claimId
        self.field = field
        self.fileValue = fileValue
        self.dbValue = dbValue
        self.source = source
        self.occurredAt = occurredAt
        self.note = note
    }
}

public struct StoredAttrs: Codable, Sendable {
    public let salary_months_confidence: StoredAttrs_salary_months_confidence?
    public let salary_conflict: Bool?
    public let education: TristateOfString?
    public let exp_years_min: TristateOfDouble?
    public let hire_type: TristateOfTristateArg?
    public let work_schedule: TristateOfString?
    public let tech_stack: TristateOfArrayOfString?
    public let tech_requirements: TristateOfTechRequirements?
    public let remote: TristateOfString?
    public let outsourcing: TristateOfDouble?

    public init(salary_months_confidence: StoredAttrs_salary_months_confidence? = nil, salary_conflict: Bool? = nil, education: TristateOfString? = nil, exp_years_min: TristateOfDouble? = nil, hire_type: TristateOfTristateArg? = nil, work_schedule: TristateOfString? = nil, tech_stack: TristateOfArrayOfString? = nil, tech_requirements: TristateOfTechRequirements? = nil, remote: TristateOfString? = nil, outsourcing: TristateOfDouble? = nil) {
        self.salary_months_confidence = salary_months_confidence
        self.salary_conflict = salary_conflict
        self.education = education
        self.exp_years_min = exp_years_min
        self.hire_type = hire_type
        self.work_schedule = work_schedule
        self.tech_stack = tech_stack
        self.tech_requirements = tech_requirements
        self.remote = remote
        self.outsourcing = outsourcing
    }
}

/// 取值来自 core，改了这里就编译不过
public enum StoredAttrs_salary_months_confidence: String, Codable, Sendable, CaseIterable {
    case unknown = "unknown"
    case explicit_jd = "explicit_jd"
    case inferred = "inferred"
    case user_provided = "user_provided"
}

public struct SyncReport: Codable, Sendable {
    public let profileFields: Double
    public let profileRecords: Double
    public let claimsInserted: Double
    public let claimsUpdated: Double
    public let claimsUnchanged: Double
    public let events: Double
    public let repos: Double
    public let staleFiles: [StaleFileWarning]

    public init(profileFields: Double, profileRecords: Double, claimsInserted: Double, claimsUpdated: Double, claimsUnchanged: Double, events: Double, repos: Double, staleFiles: [StaleFileWarning]) {
        self.profileFields = profileFields
        self.profileRecords = profileRecords
        self.claimsInserted = claimsInserted
        self.claimsUpdated = claimsUpdated
        self.claimsUnchanged = claimsUnchanged
        self.events = events
        self.repos = repos
        self.staleFiles = staleFiles
    }
}

public struct TalkStep: Codable, Sendable {
    public let followUp: FollowUpResult?
    public let stopKind: TalkStep_stopKind?
    public let stopReason: String?

    public init(followUp: FollowUpResult? = nil, stopKind: TalkStep_stopKind? = nil, stopReason: String? = nil) {
        self.followUp = followUp
        self.stopKind = stopKind
        self.stopReason = stopReason
    }
}

/// 取值来自 core，改了这里就编译不过
public enum TalkStep_stopKind: String, Codable, Sendable, CaseIterable {
    case failed = "failed"
    case closer = "closer"
    case limit = "limit"
    case nothing = "nothing"
    case no_route = "no-route"
}

public struct TechRequirements: Codable, Sendable {
    public let all: [String]
    public let anyOf: [[String]]
    public let nice: [String]

    public init(all: [String], anyOf: [[String]], nice: [String]) {
        self.all = all
        self.anyOf = anyOf
        self.nice = nice
    }
}

public struct TemplateCredit: Codable, Sendable {
    public let source: String
    public let url: String
    public let license: String

    public init(source: String, url: String, license: String) {
        self.source = source
        self.url = url
        self.license = license
    }
}

public struct TemplateImportResult: Codable, Sendable {
    public let template: ResumeTemplate
    public let warnings: [String]
    public let preview: TemplatePreview

    public init(template: ResumeTemplate, warnings: [String], preview: TemplatePreview) {
        self.template = template
        self.warnings = warnings
        self.preview = preview
    }
}

public struct TemplatePreview: Codable, Sendable {
    public let templateId: String
    public let source: TemplatePreview_source
    public let ok: Bool
    public let pdfPath: String?
    public let needs: String?
    public let error: String?
    public let cached: Bool
    public let note: String?

    public init(templateId: String, source: TemplatePreview_source, ok: Bool, pdfPath: String? = nil, needs: String? = nil, error: String? = nil, cached: Bool, note: String? = nil) {
        self.templateId = templateId
        self.source = source
        self.ok = ok
        self.pdfPath = pdfPath
        self.needs = needs
        self.error = error
        self.cached = cached
        self.note = note
    }
}

/// 取值来自 core，改了这里就编译不过
public enum TemplatePreview_source: String, Codable, Sendable, CaseIterable {
    case sample = "sample"
    case mine = "mine"
}

/// 取值来自 core，改了这里就编译不过
public enum TemplatesImportFileArg0: String, Codable, Sendable, CaseIterable {
    case html = "html"
    case latex = "latex"
}

public struct TemplatesImportFileArg1: Codable, Sendable {
    public let name: String?
    public let source: String?
    public let license: String?

    public init(name: String? = nil, source: String? = nil, license: String? = nil) {
        self.name = name
        self.source = source
        self.license = license
    }
}

/// 取值来自 core，改了这里就编译不过
public enum TemplatesPreviewArg1: String, Codable, Sendable, CaseIterable {
    case sample = "sample"
    case mine = "mine"
}

public struct TimelineEntry: Codable, Sendable {
    public let id: Double
    public let type: String
    public let source: String
    public let sourceLabel: String
    public let externalEvidence: Bool
    public let confirmed: Bool
    public let rejectedAt: String?
    public let occurredAt: String
    public let recordedAt: String
    public let detail: String?
    public let evidenceRef: String?
    public let isCurrent: Bool

    public init(id: Double, type: String, source: String, sourceLabel: String, externalEvidence: Bool, confirmed: Bool, rejectedAt: String? = nil, occurredAt: String, recordedAt: String, detail: String? = nil, evidenceRef: String? = nil, isCurrent: Bool) {
        self.id = id
        self.type = type
        self.source = source
        self.sourceLabel = sourceLabel
        self.externalEvidence = externalEvidence
        self.confirmed = confirmed
        self.rejectedAt = rejectedAt
        self.occurredAt = occurredAt
        self.recordedAt = recordedAt
        self.detail = detail
        self.evidenceRef = evidenceRef
        self.isCurrent = isCurrent
    }
}

public struct TodaySummary: Codable, Sendable {
    public let newToday: Double
    public let newHighScore: Double
    public let highScoreThreshold: Double
    public let unscored: Double
    public let brokenSources: [TodaySummary_brokenSourcesItem]
    public let pendingAliases: Double
    public let topNew: [JobRow]

    public init(newToday: Double, newHighScore: Double, highScoreThreshold: Double, unscored: Double, brokenSources: [TodaySummary_brokenSourcesItem], pendingAliases: Double, topNew: [JobRow]) {
        self.newToday = newToday
        self.newHighScore = newHighScore
        self.highScoreThreshold = highScoreThreshold
        self.unscored = unscored
        self.brokenSources = brokenSources
        self.pendingAliases = pendingAliases
        self.topNew = topNew
    }
}

public struct TodaySummary_brokenSourcesItem: Codable, Sendable {
    public let sourceId: String
    public let consecutiveFailures: Double
    public let lastError: String?

    public init(sourceId: String, consecutiveFailures: Double, lastError: String? = nil) {
        self.sourceId = sourceId
        self.consecutiveFailures = consecutiveFailures
        self.lastError = lastError
    }
}

public struct TopicCoverage: Codable, Sendable {
    public let topic: String
    public let points: [String]
    public let total: Double
    public let due: Double
    public let solid: Double
    public let weak: Double
    public let real: Double
    public let lastPracticedAt: String?
    public let kbNotes: Double
    public let kbCards: Double

    public init(topic: String, points: [String], total: Double, due: Double, solid: Double, weak: Double, real: Double, lastPracticedAt: String? = nil, kbNotes: Double, kbCards: Double) {
        self.topic = topic
        self.points = points
        self.total = total
        self.due = due
        self.solid = solid
        self.weak = weak
        self.real = real
        self.lastPracticedAt = lastPracticedAt
        self.kbNotes = kbNotes
        self.kbCards = kbCards
    }
}

public struct TrackExercise: Codable, Sendable {
    public let id: String
    public let task: String
    public let checks: [String]
    public let difficulty: TrackExercise_difficulty

    public init(id: String, task: String, checks: [String], difficulty: TrackExercise_difficulty) {
        self.id = id
        self.task = task
        self.checks = checks
        self.difficulty = difficulty
    }
}

/// 取值来自 core，改了这里就编译不过
public enum TrackExercise_difficulty: String, Codable, Sendable, CaseIterable {
    case easy = "easy"
    case medium = "medium"
    case hard = "hard"
}

public struct TracksAddExerciseResult: Codable, Sendable {
    public let id: String
    public let created: Bool

    public init(id: String, created: Bool) {
        self.id = id
        self.created = created
    }
}

public struct TracksAddPointResult: Codable, Sendable {
    public let id: String
    public let created: Bool

    public init(id: String, created: Bool) {
        self.id = id
        self.created = created
    }
}

public struct TracksDesignMdArg0: Codable, Sendable {
    public let id: String
    public let label: String
    public let stackTerms: [String]?

    public init(id: String, label: String, stackTerms: [String]? = nil) {
        self.id = id
        self.label = label
        self.stackTerms = stackTerms
    }
}

public struct TracksDesignMdResult: Codable, Sendable {
    public let id: String
    public let label: String
    public let stages: Double
    public let file: String
    public let provider: String
    public let readings: Double
    public let dropped: [TracksDesignMdResult_droppedItem]

    public init(id: String, label: String, stages: Double, file: String, provider: String, readings: Double, dropped: [TracksDesignMdResult_droppedItem]) {
        self.id = id
        self.label = label
        self.stages = stages
        self.file = file
        self.provider = provider
        self.readings = readings
        self.dropped = dropped
    }
}

public struct TracksDesignMdResult_droppedItem: Codable, Sendable {
    public let reason: String
    public let text: String

    public init(reason: String, text: String) {
        self.reason = reason
        self.text = text
    }
}

public struct TrackView: Codable, Sendable {
    public let id: String
    public let label: String
    public let note: String
    public let mine: Bool
    public let custom: Bool
    public let inLibrary: Double
    public let due: Double
    public let stages: [TrackView_stagesItem]

    public init(id: String, label: String, note: String, mine: Bool, custom: Bool, inLibrary: Double, due: Double, stages: [TrackView_stagesItem]) {
        self.id = id
        self.label = label
        self.note = note
        self.mine = mine
        self.custom = custom
        self.inLibrary = inLibrary
        self.due = due
        self.stages = stages
    }
}

public struct TrackView_stagesItem: Codable, Sendable {
    public let coding: Double
    public let weak: Double
    public let stageId: String
    public let title: String
    public let topic: String
    public let exercises: Double
    public let inLibrary: Double
    public let due: Double
    public let addedExercises: [String]
    public let pointList: [String]
    public let reading: [ReadingRef]
    public let exerciseList: [TrackExercise]
    public let points: Double

    public init(coding: Double, weak: Double, stageId: String, title: String, topic: String, exercises: Double, inLibrary: Double, due: Double, addedExercises: [String], pointList: [String], reading: [ReadingRef], exerciseList: [TrackExercise], points: Double) {
        self.coding = coding
        self.weak = weak
        self.stageId = stageId
        self.title = title
        self.topic = topic
        self.exercises = exercises
        self.inLibrary = inLibrary
        self.due = due
        self.addedExercises = addedExercises
        self.pointList = pointList
        self.reading = reading
        self.exerciseList = exerciseList
        self.points = points
    }
}

public struct TranscribeRecordingResult: Codable, Sendable {
    public let recordingId: String
    public let sha256: String
    public let chars: Double
    public let segments: Double
    public let engine: TranscribeRecordingResult_engine
    public let via: String

    public init(recordingId: String, sha256: String, chars: Double, segments: Double, engine: TranscribeRecordingResult_engine, via: String) {
        self.recordingId = recordingId
        self.sha256 = sha256
        self.chars = chars
        self.segments = segments
        self.engine = engine
        self.via = via
    }
}

/// 取值来自 core，改了这里就编译不过
public enum TranscribeRecordingResult_engine: String, Codable, Sendable, CaseIterable {
    case apple_speech = "apple-speech"
    case whisper_cpp = "whisper-cpp"
    case faster_whisper = "faster-whisper"
    case cloud = "cloud"
}

public struct TranscriptSegment: Codable, Sendable {
    public let startSec: Double
    public let endSec: Double
    public let text: String

    public init(startSec: Double, endSec: Double, text: String) {
        self.startSec = startSec
        self.endSec = endSec
        self.text = text
    }
}

/// 取值来自 core，改了这里就编译不过
public enum TristateArg: String, Codable, Sendable, CaseIterable {
    case 实习 = "实习"
    case 校招 = "校招"
    case 社招 = "社招"
}

public struct TristateOfArrayOfString: Codable, Sendable {
    public let value: [String]?
    public let confidence: TristateOfArrayOfString_confidence
    public let source: String?

    public init(value: [String]? = nil, confidence: TristateOfArrayOfString_confidence, source: String? = nil) {
        self.value = value
        self.confidence = confidence
        self.source = source
    }
}

/// 取值来自 core，改了这里就编译不过
public enum TristateOfArrayOfString_confidence: String, Codable, Sendable, CaseIterable {
    case unknown = "unknown"
    case explicit_jd = "explicit_jd"
    case inferred = "inferred"
    case user_provided = "user_provided"
}

public struct TristateOfDouble: Codable, Sendable {
    public let value: Double?
    public let confidence: TristateOfDouble_confidence
    public let source: String?

    public init(value: Double? = nil, confidence: TristateOfDouble_confidence, source: String? = nil) {
        self.value = value
        self.confidence = confidence
        self.source = source
    }
}

/// 取值来自 core，改了这里就编译不过
public enum TristateOfDouble_confidence: String, Codable, Sendable, CaseIterable {
    case unknown = "unknown"
    case explicit_jd = "explicit_jd"
    case inferred = "inferred"
    case user_provided = "user_provided"
}

public struct TristateOfString: Codable, Sendable {
    public let value: String?
    public let confidence: TristateOfString_confidence
    public let source: String?

    public init(value: String? = nil, confidence: TristateOfString_confidence, source: String? = nil) {
        self.value = value
        self.confidence = confidence
        self.source = source
    }
}

/// 取值来自 core，改了这里就编译不过
public enum TristateOfString_confidence: String, Codable, Sendable, CaseIterable {
    case unknown = "unknown"
    case explicit_jd = "explicit_jd"
    case inferred = "inferred"
    case user_provided = "user_provided"
}

public struct TristateOfTechRequirements: Codable, Sendable {
    public let value: TechRequirements?
    public let confidence: TristateOfTechRequirements_confidence
    public let source: String?

    public init(value: TechRequirements? = nil, confidence: TristateOfTechRequirements_confidence, source: String? = nil) {
        self.value = value
        self.confidence = confidence
        self.source = source
    }
}

/// 取值来自 core，改了这里就编译不过
public enum TristateOfTechRequirements_confidence: String, Codable, Sendable, CaseIterable {
    case unknown = "unknown"
    case explicit_jd = "explicit_jd"
    case inferred = "inferred"
    case user_provided = "user_provided"
}

public struct TristateOfTristateArg: Codable, Sendable {
    public let value: TristateOfTristateArg_value?
    public let confidence: TristateOfTristateArg_confidence
    public let source: String?

    public init(value: TristateOfTristateArg_value? = nil, confidence: TristateOfTristateArg_confidence, source: String? = nil) {
        self.value = value
        self.confidence = confidence
        self.source = source
    }
}

/// 取值来自 core，改了这里就编译不过
public enum TristateOfTristateArg_confidence: String, Codable, Sendable, CaseIterable {
    case unknown = "unknown"
    case explicit_jd = "explicit_jd"
    case inferred = "inferred"
    case user_provided = "user_provided"
}

/// 取值来自 core，改了这里就编译不过
public enum TristateOfTristateArg_value: String, Codable, Sendable, CaseIterable {
    case 实习 = "实习"
    case 校招 = "校招"
    case 社招 = "社招"
}

public struct TtsVoicesResult: Codable, Sendable {
    public let available: Bool
    public let voices: [TtsVoicesResult_voicesItem]

    public init(available: Bool, voices: [TtsVoicesResult_voicesItem]) {
        self.available = available
        self.voices = voices
    }
}

public struct TtsVoicesResult_voicesItem: Codable, Sendable {
    public let id: String
    public let label: String

    public init(id: String, label: String) {
        self.id = id
        self.label = label
    }
}

public struct TurnRow: Codable, Sendable {
    public let id: String
    public let seq: Double
    public let question: String
    public let questionBasis: String?
    public let answer: String?
    public let verdict: TurnRow_verdict?
    public let modelFeedback: String?
    public let claimId: String?
    public let claimFact: String?
    public let claimBoundary: String?
    public let claimLevel: String?
    public let parentTurnId: String?
    public let visibility: TurnRow_visibility
    public let publicReviewedAt: String?

    public init(id: String, seq: Double, question: String, questionBasis: String? = nil, answer: String? = nil, verdict: TurnRow_verdict? = nil, modelFeedback: String? = nil, claimId: String? = nil, claimFact: String? = nil, claimBoundary: String? = nil, claimLevel: String? = nil, parentTurnId: String? = nil, visibility: TurnRow_visibility, publicReviewedAt: String? = nil) {
        self.id = id
        self.seq = seq
        self.question = question
        self.questionBasis = questionBasis
        self.answer = answer
        self.verdict = verdict
        self.modelFeedback = modelFeedback
        self.claimId = claimId
        self.claimFact = claimFact
        self.claimBoundary = claimBoundary
        self.claimLevel = claimLevel
        self.parentTurnId = parentTurnId
        self.visibility = visibility
        self.publicReviewedAt = publicReviewedAt
    }
}

/// 取值来自 core，改了这里就编译不过
public enum TurnRow_verdict: String, Codable, Sendable, CaseIterable {
    case solid = "solid"
    case shaky = "shaky"
    case failed = "failed"
    case skipped = "skipped"
}

/// 取值来自 core，改了这里就编译不过
public enum TurnRow_visibility: String, Codable, Sendable, CaseIterable {
    case `public` = "public"
    case `private` = "private"
    case nda = "nda"
}

public struct UploadResume: Codable, Sendable {
    public let path: String
    public let label: String
    public let versionId: String?
    public let kind: UploadResume_kind

    public init(path: String, label: String, versionId: String? = nil, kind: UploadResume_kind) {
        self.path = path
        self.label = label
        self.versionId = versionId
        self.kind = kind
    }
}

/// 取值来自 core，改了这里就编译不过
public enum UploadResume_kind: String, Codable, Sendable, CaseIterable {
    case other = "other"
    case job = "job"
    case general = "general"
}

public struct VersionBullet: Codable, Sendable {
    public let claimId: String
    public let section: String
    public let text: String
    public let sortOrder: Double
    public let claimNow: VersionBullet_claimNow?

    public init(claimId: String, section: String, text: String, sortOrder: Double, claimNow: VersionBullet_claimNow? = nil) {
        self.claimId = claimId
        self.section = section
        self.text = text
        self.sortOrder = sortOrder
        self.claimNow = claimNow
    }
}

public struct VersionBullet_claimNow: Codable, Sendable {
    public let wording: String?
    public let level: String
    public let status: String

    public init(wording: String? = nil, level: String, status: String) {
        self.wording = wording
        self.level = level
        self.status = status
    }
}

public struct Violation: Codable, Sendable {
    public let kind: Violation_kind
    public let claimId: String?
    public let message: String
    public let detail: String?

    public init(kind: Violation_kind, claimId: String? = nil, message: String, detail: String? = nil) {
        self.kind = kind
        self.claimId = claimId
        self.message = message
        self.detail = detail
    }
}

/// 取值来自 core，改了这里就编译不过
public enum Violation_kind: String, Codable, Sendable, CaseIterable {
    case unconfirmed_claim = "unconfirmed_claim"
    case expired_claim = "expired_claim"
    case dropped_claim = "dropped_claim"
    case level_overreach = "level_overreach"
    case unfilled_metric = "unfilled_metric"
    case unsupported_number = "unsupported_number"
    case unwritten_boundary = "unwritten_boundary"
    case expired_certificate = "expired_certificate"
}

public struct WebCapabilities: Codable, Sendable {
    public let netListen: Bool
    public let engine: String
    public let channels: [String]

    public init(netListen: Bool, engine: String, channels: [String]) {
        self.netListen = netListen
        self.engine = engine
        self.channels = channels
    }
}

public struct WebCheckArg1: Codable, Sendable {
    public let file: String
    public let probeUrl: String?

    public init(file: String, probeUrl: String? = nil) {
        self.file = file
        self.probeUrl = probeUrl
    }
}

public struct WebCheckFill: Codable, Sendable {
    public let ref: String
    public let label: String
    public let wrote: String
    public let readBack: String?
    public let ok: Bool
    public let error: String?

    public init(ref: String, label: String, wrote: String, readBack: String? = nil, ok: Bool, error: String? = nil) {
        self.ref = ref
        self.label = label
        self.wrote = wrote
        self.readBack = readBack
        self.ok = ok
        self.error = error
    }
}

public struct WebCheckReport: Codable, Sendable {
    public let capabilities: WebCapabilities
    public let elements: [ElementRef]
    public let filled: [WebCheckFill]
    public let selected: WebCheckFill?
    public let uploaded: WebCheckReport_uploaded?
    public let pageText: String
    public let probe: WebCheckReport_probe?
    public let errors: [String]

    public init(capabilities: WebCapabilities, elements: [ElementRef], filled: [WebCheckFill], selected: WebCheckFill? = nil, uploaded: WebCheckReport_uploaded? = nil, pageText: String, probe: WebCheckReport_probe? = nil, errors: [String]) {
        self.capabilities = capabilities
        self.elements = elements
        self.filled = filled
        self.selected = selected
        self.uploaded = uploaded
        self.pageText = pageText
        self.probe = probe
        self.errors = errors
    }
}

public struct WebCheckReport_probe: Codable, Sendable {
    public let url: String
    public let title: String
    public let chars: Double
    public let error: String?

    public init(url: String, title: String, chars: Double, error: String? = nil) {
        self.url = url
        self.title = title
        self.chars = chars
        self.error = error
    }
}

public struct WebCheckReport_uploaded: Codable, Sendable {
    public let ref: String
    public let name: String?
    public let size: Double?
    public let expectedSize: Double
    public let ok: Bool
    public let error: String?

    public init(ref: String, name: String? = nil, size: Double? = nil, expectedSize: Double, ok: Bool, error: String? = nil) {
        self.ref = ref
        self.name = name
        self.size = size
        self.expectedSize = expectedSize
        self.ok = ok
        self.error = error
    }
}

public struct WebClickCheck: Codable, Sendable {
    public let listed: [String]
    public let hidden: [String]
    public let clicked: String?
    public let vetoed: String?
    public let opened: Double
    public let openedUrls: [String]
    public let errors: [String]
    public let pageText: String

    public init(listed: [String], hidden: [String], clicked: String? = nil, vetoed: String? = nil, opened: Double, openedUrls: [String], errors: [String], pageText: String) {
        self.listed = listed
        self.hidden = hidden
        self.clicked = clicked
        self.vetoed = vetoed
        self.opened = opened
        self.openedUrls = openedUrls
        self.errors = errors
        self.pageText = pageText
    }
}

public struct WebIngestResult: Codable, Sendable {
    public let jobId: String
    public let postingId: String
    public let outcome: String
    public let company: String
    public let title: String
    public let finalScore: Double?
    public let jdChars: Double
    public let notes: [String]

    public init(jobId: String, postingId: String, outcome: String, company: String, title: String, finalScore: Double? = nil, jdChars: Double, notes: [String]) {
        self.jobId = jobId
        self.postingId = postingId
        self.outcome = outcome
        self.company = company
        self.title = title
        self.finalScore = finalScore
        self.jdChars = jdChars
        self.notes = notes
    }
}

public struct WebOutlineResult: Codable, Sendable {
    public let path: String
    public let lines: Double
    public let title: String

    public init(path: String, lines: Double, title: String) {
        self.path = path
        self.lines = lines
        self.title = title
    }
}

public struct WebPageContext: Codable, Sendable {
    public let url: String
    public let site: String?
    public let siteLabel: String?
    public let platformJobId: String?
    public let job: WebPageContext_job?
    public let applied: WebPageContext_applied?
    public let cooldown: WebPageContext_cooldown?
    public let resume: UploadResume?
    public let forms: Double

    public init(url: String, site: String? = nil, siteLabel: String? = nil, platformJobId: String? = nil, job: WebPageContext_job? = nil, applied: WebPageContext_applied? = nil, cooldown: WebPageContext_cooldown? = nil, resume: UploadResume? = nil, forms: Double) {
        self.url = url
        self.site = site
        self.siteLabel = siteLabel
        self.platformJobId = platformJobId
        self.job = job
        self.applied = applied
        self.cooldown = cooldown
        self.resume = resume
        self.forms = forms
    }
}

public struct WebPageContext_applied: Codable, Sendable {
    public let id: String
    public let sentAt: String

    public init(id: String, sentAt: String) {
        self.id = id
        self.sentAt = sentAt
    }
}

public struct WebPageContext_cooldown: Codable, Sendable {
    public let blocked: Bool
    public let reason: String
    public let daysAgo: Double?

    public init(blocked: Bool, reason: String, daysAgo: Double? = nil) {
        self.blocked = blocked
        self.reason = reason
        self.daysAgo = daysAgo
    }
}

public struct WebPageContext_job: Codable, Sendable {
    public let jobId: String
    public let postingId: String
    public let company: String
    public let title: String
    public let finalScore: Double?
    public let cappedBy: String?
    public let unknownDims: [String]
    public let hasFullJd: Bool

    public init(jobId: String, postingId: String, company: String, title: String, finalScore: Double? = nil, cappedBy: String? = nil, unknownDims: [String], hasFullJd: Bool) {
        self.jobId = jobId
        self.postingId = postingId
        self.company = company
        self.title = title
        self.finalScore = finalScore
        self.cappedBy = cappedBy
        self.unknownDims = unknownDims
        self.hasFullJd = hasFullJd
    }
}

public struct NoResult: Codable, Sendable {}

public extension SidecarClient {
    /// `agent:find-site-start`
    public func agentFindSiteStart(_ a0: String) async throws -> FindSiteView {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("agent:find-site-start", args)
    }

    /// `agent:find-site-step`
    public func agentFindSiteStep(_ a0: String) async throws -> FindSiteView {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("agent:find-site-step", args)
    }

    /// `agent:find-site-stop`
    public func agentFindSiteStop(_ a0: String) async throws -> FindSiteView {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("agent:find-site-stop", args)
    }

    /// `agent:setup`
    public func agentSetup() async throws -> AgentSetup {
        let args: [JSONValue] = []
        return try await call("agent:setup", args)
    }

    /// `agent:start`
    public func agentStart(_ a0: AgentGoal) async throws -> AgentRunView {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("agent:start", args)
    }

    /// `agent:step`
    public func agentStep(_ a0: String) async throws -> AgentRunView {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("agent:step", args)
    }

    /// `agent:stop`
    public func agentStop(_ a0: String) async throws -> AgentRunView {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("agent:stop", args)
    }

    /// `app:context`
    public func appContext() async throws -> AppContext {
        let args: [JSONValue] = []
        return try await call("app:context", args)
    }

    /// `apply:add-event`
    public func applyAddEvent(_ a0: ApplyAddEventArg0) async throws -> Bool {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("apply:add-event", args)
    }

    /// `apply:confirm-event`
    public func applyConfirmEvent(_ a0: Double) async throws -> ApplyConfirmEventResult {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("apply:confirm-event", args)
    }

    /// `apply:event-types`
    public func applyEventTypes() async throws -> [String] {
        let args: [JSONValue] = []
        return try await call("apply:event-types", args)
    }

    /// `apply:events`
    public func applyEvents(_ a0: String) async throws -> [TimelineEntry] {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("apply:events", args)
    }

    /// `apply:funnel`
    public func applyFunnel(_ a0: ApplyFunnelArg0) async throws -> [FunnelBucket] {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("apply:funnel", args)
    }

    /// `apply:pipeline`
    public func applyPipeline() async throws -> [PipelineRow] {
        let args: [JSONValue] = []
        return try await call("apply:pipeline", args)
    }

    /// `apply:preflight`
    public func applyPreflight(_ a0: String) async throws -> Preflight {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("apply:preflight", args)
    }

    /// `apply:provenance`
    public func applyProvenance(_ a0: String) async throws -> ApplicationProvenance {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("apply:provenance", args)
    }

    /// `apply:record`
    public func applyRecord(_ a0: ApplyRecordArg0) async throws -> ApplyRecordResult {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("apply:record", args)
    }

    /// `apply:reject-event`
    public func applyRejectEvent(_ a0: Double) async throws -> Bool {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("apply:reject-event", args)
    }

    /// `apply:snapshot`
    public func applySnapshot(_ a0: String) async throws -> AppSnapshot {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("apply:snapshot", args)
    }

    /// `auto-apply:confirm`
    public func autoApplyConfirm(_ a0: String, _ a1: String, _ a2: String?) async throws -> AutoApplyView {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        args.append(try JSONValue(a1))
        args.append(try JSONValue(a2))
        return try await call("auto-apply:confirm", args)
    }

    /// `auto-apply:current`
    public func autoApplyCurrent() async throws -> AutoApplyView? {
        let args: [JSONValue] = []
        return try await call("auto-apply:current", args)
    }

    /// `auto-apply:mark-sent`
    public func autoApplyMarkSent(_ a0: String, _ a1: String) async throws -> AutoApplyView {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        args.append(try JSONValue(a1))
        return try await call("auto-apply:mark-sent", args)
    }

    /// `auto-apply:resume`
    public func autoApplyResume(_ a0: String) async throws -> AutoApplyView {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("auto-apply:resume", args)
    }

    /// `auto-apply:skip`
    public func autoApplySkip(_ a0: String, _ a1: String) async throws -> AutoApplyView {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        args.append(try JSONValue(a1))
        return try await call("auto-apply:skip", args)
    }

    /// `auto-apply:start`
    public func autoApplyStart(_ a0: AutoApplyStartArg0) async throws -> AutoApplyView {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("auto-apply:start", args)
    }

    /// `auto-apply:step`
    public func autoApplyStep(_ a0: String) async throws -> AutoApplyView {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("auto-apply:step", args)
    }

    /// `auto-apply:stop`
    public func autoApplyStop(_ a0: String) async throws -> AutoApplyView {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("auto-apply:stop", args)
    }

    /// `backup:create`
    public func backupCreate(_ a0: BackupCreateArg0?) async throws -> BackupCreateResult? {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("backup:create", args)
    }

    /// `backup:pick`
    public func backupPick() async throws -> BackupPickResult? {
        let args: [JSONValue] = []
        return try await call("backup:pick", args)
    }

    /// `backup:restore`
    public func backupRestore() async throws -> BackupRestoreResult? {
        let args: [JSONValue] = []
        return try await call("backup:restore", args)
    }

    /// `boss:copy`
    public func bossCopy(_ a0: BossCopyArg0) async throws -> BossCopy {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("boss:copy", args)
    }

    /// `claims:auto-edits`
    public func claimsAutoEdits() async throws -> [AutoEditRow] {
        let args: [JSONValue] = []
        return try await call("claims:auto-edits", args)
    }

    /// `claims:create`
    public func claimsCreate(_ a0: ClaimDraftInput) async throws -> ClaimsCreateResult {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("claims:create", args)
    }

    /// `claims:extract-resume`
    public func claimsExtractResume(_ a0: String) async throws -> ResumeExtract {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("claims:extract-resume", args)
    }

    /// `claims:import-resume`
    public func claimsImportResume(_ a0: ClaimsImportResumeArg0) async throws -> ResumeImportResult {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("claims:import-resume", args)
    }

    /// `claims:list`
    public func claimsList() async throws -> [ClaimRow] {
        let args: [JSONValue] = []
        return try await call("claims:list", args)
    }

    /// `claims:review-auto-edit`
    public func claimsReviewAutoEdit(_ a0: Double, _ a1: ClaimsReviewAutoEditArg1, _ a2: String) async throws -> Bool {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        args.append(try JSONValue(a1))
        args.append(try JSONValue(a2))
        return try await call("claims:review-auto-edit", args)
    }

    /// `claims:revise-readiness`
    public func claimsReviseReadiness(_ a0: String, _ a1: ClaimsReviseReadinessArg1, _ a2: String) async throws -> Double {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        args.append(try JSONValue(a1))
        args.append(try JSONValue(a2))
        return try await call("claims:revise-readiness", args)
    }

    /// `claims:sections`
    public func claimsSections() async throws -> [ClaimSection] {
        let args: [JSONValue] = []
        return try await call("claims:sections", args)
    }

    /// `claims:set-boundary`
    public func claimsSetBoundary(_ a0: String, _ a1: String) async throws -> ClaimFieldChange? {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        args.append(try JSONValue(a1))
        return try await call("claims:set-boundary", args)
    }

    /// `claims:set-details`
    public func claimsSetDetails(_ a0: String, _ a1: ClaimDetailsInput) async throws -> ClaimFieldChange? {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        args.append(try JSONValue(a1))
        return try await call("claims:set-details", args)
    }

    /// `claims:set-level`
    public func claimsSetLevel(_ a0: String, _ a1: ClaimsSetLevelArg1, _ a2: String) async throws -> ClaimFieldChange? {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        args.append(try JSONValue(a1))
        args.append(try JSONValue(a2))
        return try await call("claims:set-level", args)
    }

    /// `claims:set-status`
    public func claimsSetStatus(_ a0: String, _ a1: String, _ a2: String?) async throws -> ClaimFieldChange? {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        args.append(try JSONValue(a1))
        args.append(try JSONValue(a2))
        return try await call("claims:set-status", args)
    }

    /// `claims:set-wording`
    public func claimsSetWording(_ a0: String, _ a1: String) async throws -> ClaimFieldChange? {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        args.append(try JSONValue(a1))
        return try await call("claims:set-wording", args)
    }

    /// `claims:stats`
    public func claimsStats() async throws -> ClaimStats {
        let args: [JSONValue] = []
        return try await call("claims:stats", args)
    }

    /// `claims:undo`
    public func claimsUndo(_ a0: Double, _ a1: String?) async throws -> ClaimFieldChange? {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        args.append(try JSONValue(a1))
        return try await call("claims:undo", args)
    }

    /// `daily:accept`
    public func dailyAccept(_ a0: DailyAcceptArg0) async throws -> DailyAcceptResult {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("daily:accept", args)
    }

    /// `daily:digest`
    public func dailyDigest() async throws -> DailyDigest {
        let args: [JSONValue] = []
        return try await call("daily:digest", args)
    }

    /// `daily:get`
    public func dailyGet() async throws -> DailySet {
        let args: [JSONValue] = []
        return try await call("daily:get", args)
    }

    /// `daily:quiz`
    public func dailyQuiz(_ a0: DailyQuizArg0) async throws -> KbQuizResult {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("daily:quiz", args)
    }

    /// `daily:save-digest`
    public func dailySaveDigest(_ a0: DailyDigest) async throws -> DailyDigest {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("daily:save-digest", args)
    }

    /// `drill:accept-expanded`
    public func drillAcceptExpanded(_ a0: DrillAcceptExpandedArg0) async throws -> DrillAcceptExpandedResult {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("drill:accept-expanded", args)
    }

    /// `drill:add`
    public func drillAdd(_ a0: DrillAddArg0) async throws -> DrillAddResult {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("drill:add", args)
    }

    /// `drill:board`
    public func drillBoard() async throws -> DrillBoard {
        let args: [JSONValue] = []
        return try await call("drill:board", args)
    }

    /// `drill:claims`
    public func drillClaims() async throws -> [ClaimDrillStat] {
        let args: [JSONValue] = []
        return try await call("drill:claims", args)
    }

    /// `drill:due`
    public func drillDue(_ a0: Double?) async throws -> [DueQuestion] {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("drill:due", args)
    }

    /// `drill:expand`
    public func drillExpand(_ a0: DrillExpandArg0) async throws -> ExpandResult {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("drill:expand", args)
    }

    /// `drill:grade`
    public func drillGrade(_ a0: String, _ a1: Double) async throws -> DrillGradeResult {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        args.append(try JSONValue(a1))
        return try await call("drill:grade", args)
    }

    /// `drill:import-md`
    public func drillImportMd(_ a0: DrillImportMdArg0) async throws -> DrillImportMdResult {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("drill:import-md", args)
    }

    /// `drill:import-md-llm`
    public func drillImportMdLlm(_ a0: DrillImportMdLlmArg0) async throws -> DrillImportMdLlmResult {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("drill:import-md-llm", args)
    }

    /// `drill:parse-md-llm`
    public func drillParseMdLlm(_ a0: DrillParseMdLlmArg0) async throws -> MdLlmResult? {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("drill:parse-md-llm", args)
    }

    /// `drill:pick-md`
    public func drillPickMd() async throws -> MdParseResult? {
        let args: [JSONValue] = []
        return try await call("drill:pick-md", args)
    }

    /// `facts:ensure`
    public func factsEnsure(_ a0: [String]) async throws -> FactsEnsureResult {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("facts:ensure", args)
    }

    /// `facts:field-status`
    public func factsFieldStatus(_ a0: String, _ a1: FactsFieldStatusArg1) async throws -> Bool {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        args.append(try JSONValue(a1))
        return try await call("facts:field-status", args)
    }

    /// `facts:read`
    public func factsRead() async throws -> FactsView {
        let args: [JSONValue] = []
        return try await call("facts:read", args)
    }

    /// `facts:save-profile`
    public func factsSaveProfile(_ a0: ProfileDraft) async throws -> SaveResult {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("facts:save-profile", args)
    }

    /// `facts:save-rubric`
    public func factsSaveRubric(_ a0: RubricDraft) async throws -> SaveResult {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("facts:save-rubric", args)
    }

    /// `facts:sync`
    public func factsSync() async throws -> SyncReport {
        let args: [JSONValue] = []
        return try await call("facts:sync", args)
    }

    /// `form-agent:check`
    public func formAgentCheck(_ a0: FormAgentCheckArg0) async throws -> FormCheckReport {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("form-agent:check", args)
    }

    /// `form-agent:fixtures`
    public func formAgentFixtures() async throws -> [FormFixtureView] {
        let args: [JSONValue] = []
        return try await call("form-agent:fixtures", args)
    }

    /// `form-agent:start`
    public func formAgentStart(_ a0: FormAgentStartArg0) async throws -> FormAgentView {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("form-agent:start", args)
    }

    /// `form-agent:step`
    public func formAgentStep(_ a0: String) async throws -> FormAgentView {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("form-agent:step", args)
    }

    /// `form-agent:stop`
    public func formAgentStop(_ a0: String) async throws -> FormAgentView {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("form-agent:stop", args)
    }

    /// `form:fill`
    public func formFill(_ a0: FormFillArg0) async throws -> FormFillOutcome {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("form:fill", args)
    }

    /// `form:plan`
    public func formPlan(_ a0: String, _ a1: String?) async throws -> FormReview {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        args.append(try JSONValue(a1))
        return try await call("form:plan", args)
    }

    /// `greeting:draft`
    public func greetingDraft(_ a0: String) async throws -> GreetingDraft {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("greeting:draft", args)
    }

    /// `guard:bless`
    public func guardBless(_ a0: String, _ a1: String) async throws -> GuardBlessResult {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        args.append(try JSONValue(a1))
        return try await call("guard:bless", args)
    }

    /// `guard:list`
    public func guardList() async throws -> [GuardRow] {
        let args: [JSONValue] = []
        return try await call("guard:list", args)
    }

    /// `guard:unlock`
    public func guardUnlock(_ a0: String) async throws -> Bool {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("guard:unlock", args)
    }

    /// `iv:absorb-session`
    public func ivAbsorbSession(_ a0: String) async throws -> IvAbsorbSessionResult {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("iv:absorb-session", args)
    }

    /// `iv:absorb-turn`
    public func ivAbsorbTurn(_ a0: String, _ a1: String?) async throws -> IvAbsorbTurnResult {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        args.append(try JSONValue(a1))
        return try await call("iv:absorb-turn", args)
    }

    /// `iv:absorbed`
    public func ivAbsorbed(_ a0: String) async throws -> [IvAbsorbedResultItem] {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("iv:absorbed", args)
    }

    /// `iv:add-turn`
    public func ivAddTurn(_ a0: IvAddTurnArg0) async throws -> String {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("iv:add-turn", args)
    }

    /// `iv:analyze`
    public func ivAnalyze(_ a0: String, _ a1: Bool) async throws -> IvAnalyzeResult {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        args.append(try JSONValue(a1))
        return try await call("iv:analyze", args)
    }

    /// `iv:answer`
    public func ivAnswer(_ a0: IvAnswerArg0) async throws -> [ReverseEdgeEffect] {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("iv:answer", args)
    }

    /// `iv:mark-public`
    public func ivMarkPublic(_ a0: String) async throws -> String {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("iv:mark-public", args)
    }

    /// `iv:sessions`
    public func ivSessions() async throws -> [SessionRow] {
        let args: [JSONValue] = []
        return try await call("iv:sessions", args)
    }

    /// `iv:start`
    public func ivStart(_ a0: IvStartArg0) async throws -> String {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("iv:start", args)
    }

    /// `iv:turns`
    public func ivTurns(_ a0: String) async throws -> [TurnRow] {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("iv:turns", args)
    }

    /// `iv:unmark-public`
    public func ivUnmarkPublic(_ a0: String) async throws -> Bool {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("iv:unmark-public", args)
    }

    /// `iv:writeup`
    public func ivWriteup(_ a0: String, _ a1: Bool) async throws -> SavedWriteup {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        args.append(try JSONValue(a1))
        return try await call("iv:writeup", args)
    }

    /// `jobs:add-manual`
    public func jobsAddManual(_ a0: [ManualJob]) async throws -> ManualAddResult {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("jobs:add-manual", args)
    }

    /// `jobs:counts`
    public func jobsCounts() async throws -> JobCounts {
        let args: [JSONValue] = []
        return try await call("jobs:counts", args)
    }

    /// `jobs:delete`
    public func jobsDelete(_ a0: [String], _ a1: Bool) async throws -> DeleteJobsResult {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        args.append(try JSONValue(a1))
        return try await call("jobs:delete", args)
    }

    /// `jobs:detail`
    public func jobsDetail(_ a0: String) async throws -> JobDetail? {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("jobs:detail", args)
    }

    /// `jobs:facets`
    public func jobsFacets() async throws -> Facets {
        let args: [JSONValue] = []
        return try await call("jobs:facets", args)
    }

    /// `jobs:grouped`
    public func jobsGrouped(_ a0: JobFilter, _ a1: JobsGroupedArg1?) async throws -> [JobGroup] {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        args.append(try JSONValue(a1))
        return try await call("jobs:grouped", args)
    }

    /// `jobs:ignore`
    public func jobsIgnore(_ a0: String, _ a1: JobsIgnoreArg1, _ a2: Double?, _ a3: String?) async throws -> Bool {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        args.append(try JSONValue(a1))
        args.append(try JSONValue(a2))
        args.append(try JSONValue(a3))
        return try await call("jobs:ignore", args)
    }

    /// `jobs:manual-template`
    public func jobsManualTemplate() async throws -> JobsManualTemplateResult {
        let args: [JSONValue] = []
        return try await call("jobs:manual-template", args)
    }

    /// `jobs:parse-manual`
    public func jobsParseManual(_ a0: String) async throws -> JobsParseManualResult {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("jobs:parse-manual", args)
    }

    /// `jobs:paste`
    public func jobsPaste(_ a0: JobsPasteArg0) async throws -> JobsPasteResult {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("jobs:paste", args)
    }

    /// `jobs:query`
    public func jobsQuery(_ a0: JobFilter) async throws -> [JobRow] {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("jobs:query", args)
    }

    /// `jobs:review`
    public func jobsReview(_ a0: JobsReviewArg0) async throws -> RubricReview {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("jobs:review", args)
    }

    /// `jobs:unignore`
    public func jobsUnignore(_ a0: String) async throws -> Bool {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("jobs:unignore", args)
    }

    /// `kb:asset`
    public func kbAsset(_ a0: String) async throws -> KbAsset? {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("kb:asset", args)
    }

    /// `kb:choose-folder`
    public func kbChooseFolder() async throws -> ChooseKbFolderResult? {
        let args: [JSONValue] = []
        return try await call("kb:choose-folder", args)
    }

    /// `kb:meta`
    public func kbMeta(_ a0: String) async throws -> KbMetaView {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("kb:meta", args)
    }

    /// `kb:open-file`
    public func kbOpenFile(_ a0: String) async throws -> Bool {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("kb:open-file", args)
    }

    /// `kb:overview`
    public func kbOverview() async throws -> KbOverview {
        let args: [JSONValue] = []
        return try await call("kb:overview", args)
    }

    /// `kb:page`
    public func kbPage(_ a0: String) async throws -> KbPageView {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("kb:page", args)
    }

    /// `kb:raw`
    public func kbRaw(_ a0: String) async throws -> KbRawView {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("kb:raw", args)
    }

    /// `kb:reveal-folder`
    public func kbRevealFolder() async throws -> Bool {
        let args: [JSONValue] = []
        return try await call("kb:reveal-folder", args)
    }

    /// `mail:forget`
    public func mailForget() async throws -> Bool {
        let args: [JSONValue] = []
        return try await call("mail:forget", args)
    }

    /// `mail:save`
    public func mailSave(_ a0: MailSaveArg0) async throws -> MailAccountRow {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("mail:save", args)
    }

    /// `mail:scan`
    public func mailScan(_ a0: Double?) async throws -> MailScanResult {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("mail:scan", args)
    }

    /// `mail:status`
    public func mailStatus() async throws -> MailStatus {
        let args: [JSONValue] = []
        return try await call("mail:status", args)
    }

    /// `mock:followup`
    public func mockFollowup(_ a0: MockFollowupArg0) async throws -> FollowUpResult {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("mock:followup", args)
    }

    /// `mock:plan`
    public func mockPlan(_ a0: MockPlanArg0) async throws -> MockPlan {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("mock:plan", args)
    }

    /// `mock:reply`
    public func mockReply(_ a0: MockReplyArg0) async throws -> TalkStep {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("mock:reply", args)
    }

    /// `mock:save-answer`
    public func mockSaveAnswer(_ a0: MockSaveAnswerArg0) async throws -> Bool {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("mock:save-answer", args)
    }

    /// `mock:start`
    public func mockStart(_ a0: MockStartArg0) async throws -> MockStartResult {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("mock:start", args)
    }

    /// `mock:warmup`
    public func mockWarmup() async throws -> Bool {
        let args: [JSONValue] = []
        return try await call("mock:warmup", args)
    }

    /// `practice:attempt`
    public func practiceAttempt(_ a0: PracticeAttemptArg0) async throws -> AttemptResult {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("practice:attempt", args)
    }

    /// `practice:board`
    public func practiceBoard(_ a0: PracticeBoardArg0) async throws -> PracticeBoard {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("practice:board", args)
    }

    /// `practice:queue`
    public func practiceQueue(_ a0: PracticeQuery) async throws -> [PracticeItem] {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("practice:queue", args)
    }

    /// `practice:source-rule`
    public func practiceSourceRule(_ a0: PracticeSourceRuleArg0) async throws -> PracticeSources {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("practice:source-rule", args)
    }

    /// `practice:sources`
    public func practiceSources() async throws -> PracticeSources {
        let args: [JSONValue] = []
        return try await call("practice:sources", args)
    }

    /// `practice:take-cards`
    public func practiceTakeCards(_ a0: PracticeTakeCardsArg0) async throws -> PracticeTakeCardsResult {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("practice:take-cards", args)
    }

    /// `prep:create`
    public func prepCreate(_ a0: PrepCreateArg0) async throws -> PrepPackView {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("prep:create", args)
    }

    /// `prep:for-job`
    public func prepForJob(_ a0: String) async throws -> PrepPackRow? {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("prep:for-job", args)
    }

    /// `prep:get`
    public func prepGet(_ a0: String) async throws -> PrepPackView {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("prep:get", args)
    }

    /// `prep:latest`
    public func prepLatest(_ a0: String) async throws -> PrepPackView? {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("prep:latest", args)
    }

    /// `prep:list`
    public func prepList(_ a0: String) async throws -> [PrepPackRow] {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("prep:list", args)
    }

    /// `prep:note`
    public func prepNote(_ a0: String, _ a1: String?) async throws -> Bool {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        args.append(try JSONValue(a1))
        return try await call("prep:note", args)
    }

    /// `providers:gate`
    public func providersGate(_ a0: ProvidersGateArg0, _ a1: ProvidersGateArg1) async throws -> ModelGate {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        args.append(try JSONValue(a1))
        return try await call("providers:gate", args)
    }

    /// `providers:models`
    public func providersModels(_ a0: ProviderView) async throws -> ProvidersModelsResult {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("providers:models", args)
    }

    /// `providers:remove`
    public func providersRemove(_ a0: String) async throws -> Bool {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("providers:remove", args)
    }

    /// `providers:save`
    public func providersSave(_ a0: ProviderView, _ a1: String?) async throws -> Bool {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        args.append(try JSONValue(a1))
        return try await call("providers:save", args)
    }

    /// `providers:test`
    public func providersTest(_ a0: ProviderView) async throws -> ConnectionTest {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("providers:test", args)
    }

    /// `providers:use-local`
    public func providersUseLocal(_ a0: ProvidersUseLocalArg0, _ a1: String) async throws -> ProvidersUseLocalResult {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        args.append(try JSONValue(a1))
        return try await call("providers:use-local", args)
    }

    /// `queue:add`
    public func queueAdd(_ a0: String, _ a1: String?) async throws -> Bool {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        args.append(try JSONValue(a1))
        return try await call("queue:add", args)
    }

    /// `queue:list`
    public func queueList() async throws -> [QueuedJob] {
        let args: [JSONValue] = []
        return try await call("queue:list", args)
    }

    /// `queue:remove`
    public func queueRemove(_ a0: String) async throws -> Bool {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("queue:remove", args)
    }

    /// `rec:delete-audio`
    public func recDeleteAudio(_ a0: String) async throws -> Bool {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("rec:delete-audio", args)
    }

    /// `rec:engine`
    public func recEngine() async throws -> EngineStatus {
        let args: [JSONValue] = []
        return try await call("rec:engine", args)
    }

    /// `rec:extract-turns`
    public func recExtractTurns(_ a0: RecExtractTurnsArg0) async throws -> ExtractedTurns {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("rec:extract-turns", args)
    }

    /// `rec:import`
    public func recImport(_ a0: RecImportArg0) async throws -> ImportedRecording? {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("rec:import", args)
    }

    /// `rec:import-turns`
    public func recImportTurns(_ a0: RecImportTurnsArg0) async throws -> RecImportTurnsResult {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("rec:import-turns", args)
    }

    /// `rec:install-engine`
    public func recInstallEngine() async throws -> EngineStatus {
        let args: [JSONValue] = []
        return try await call("rec:install-engine", args)
    }

    /// `rec:keep`
    public func recKeep(_ a0: String, _ a1: Bool) async throws -> Bool {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        args.append(try JSONValue(a1))
        return try await call("rec:keep", args)
    }

    /// `rec:link-job`
    public func recLinkJob(_ a0: String, _ a1: String?) async throws -> Bool {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        args.append(try JSONValue(a1))
        return try await call("rec:link-job", args)
    }

    /// `rec:list`
    public func recList() async throws -> [RecordingRow] {
        let args: [JSONValue] = []
        return try await call("rec:list", args)
    }

    /// `rec:redact`
    public func recRedact(_ a0: String) async throws -> RedactedTranscript {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("rec:redact", args)
    }

    /// `rec:transcribe`
    public func recTranscribe(_ a0: String, _ a1: RecTranscribeArg1?) async throws -> TranscribeRecordingResult {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        args.append(try JSONValue(a1))
        return try await call("rec:transcribe", args)
    }

    /// `rec:transcript`
    public func recTranscript(_ a0: String) async throws -> SavedTranscript? {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("rec:transcript", args)
    }

    /// `repomap:propose`
    public func repomapPropose(_ a0: String, _ a1: Bool?) async throws -> ProposeView {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        args.append(try JSONValue(a1))
        return try await call("repomap:propose", args)
    }

    /// `repomap:scan`
    public func repomapScan(_ a0: String, _ a1: RepomapScanArg1?) async throws -> ScanView {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        args.append(try JSONValue(a1))
        return try await call("repomap:scan", args)
    }

    /// `repomap:session`
    public func repomapSession(_ a0: String) async throws -> RepoSession? {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("repomap:session", args)
    }

    /// `repos:add-local`
    public func reposAddLocal(_ a0: ReposAddLocalArg0) async throws -> ReposAddLocalResult {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("repos:add-local", args)
    }

    /// `repos:clone`
    public func reposClone(_ a0: ReposCloneArg0) async throws -> ReposCloneResult {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("repos:clone", args)
    }

    /// `repos:gh-forget-token`
    public func reposGhForgetToken() async throws -> Bool {
        let args: [JSONValue] = []
        return try await call("repos:gh-forget-token", args)
    }

    /// `repos:gh-list`
    public func reposGhList() async throws -> [GhRepo] {
        let args: [JSONValue] = []
        return try await call("repos:gh-list", args)
    }

    /// `repos:gh-save-token`
    public func reposGhSaveToken(_ a0: String) async throws -> ReposGhSaveTokenResult {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("repos:gh-save-token", args)
    }

    /// `repos:gh-status`
    public func reposGhStatus() async throws -> GhStatus {
        let args: [JSONValue] = []
        return try await call("repos:gh-status", args)
    }

    /// `repos:import-archive`
    public func reposImportArchive(_ a0: ReposImportArchiveArg0) async throws -> ReposImportArchiveResult {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("repos:import-archive", args)
    }

    /// `repos:list`
    public func reposList() async throws -> [RepoStatus] {
        let args: [JSONValue] = []
        return try await call("repos:list", args)
    }

    /// `repos:remove`
    public func reposRemove(_ a0: String) async throws -> Bool {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("repos:remove", args)
    }

    /// `repos:set-visibility`
    public func reposSetVisibility(_ a0: String, _ a1: ReposSetVisibilityArg1) async throws -> Bool {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        args.append(try JSONValue(a1))
        return try await call("repos:set-visibility", args)
    }

    /// `resume:adopt`
    public func resumeAdopt(_ a0: String) async throws -> ResumeVersionRow {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("resume:adopt", args)
    }

    /// `resume:adopted-for`
    public func resumeAdoptedFor(_ a0: String) async throws -> ResumeVersionRow? {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("resume:adopted-for", args)
    }

    /// `resume:generate`
    public func resumeGenerate(_ a0: ResumeGenerateArg0) async throws -> GenerateForJobResult {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("resume:generate", args)
    }

    /// `resume:preview`
    public func resumePreview(_ a0: String) async throws -> String {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("resume:preview", args)
    }

    /// `resume:unadopt`
    public func resumeUnadopt(_ a0: String) async throws -> ResumeVersionRow {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("resume:unadopt", args)
    }

    /// `resume:version-bullets`
    public func resumeVersionBullets(_ a0: String) async throws -> [VersionBullet] {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("resume:version-bullets", args)
    }

    /// `resume:versions`
    public func resumeVersions(_ a0: String?) async throws -> [ResumeVersionRow] {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("resume:versions", args)
    }

    /// `sched:add`
    public func schedAdd(_ a0: SchedAddArg0) async throws -> ScheduleRow {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("sched:add", args)
    }

    /// `sched:cancel`
    public func schedCancel(_ a0: String, _ a1: String?) async throws -> ScheduleRow {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        args.append(try JSONValue(a1))
        return try await call("sched:cancel", args)
    }

    /// `sched:for`
    public func schedFor(_ a0: String) async throws -> [ScheduleRow] {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("sched:for", args)
    }

    /// `sched:ics`
    public func schedIcs(_ a0: String) async throws -> SchedIcsResult {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("sched:ics", args)
    }

    /// `sched:move`
    public func schedMove(_ a0: String, _ a1: String, _ a2: String?) async throws -> ScheduleRow {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        args.append(try JSONValue(a1))
        args.append(try JSONValue(a2))
        return try await call("sched:move", args)
    }

    /// `sched:upcoming`
    public func schedUpcoming(_ a0: Double?) async throws -> [ScheduleRow] {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("sched:upcoming", args)
    }

    /// `score:run`
    public func scoreRun(_ a0: Bool?) async throws -> ScoreRunResult {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("score:run", args)
    }

    /// `settings:read`
    public func settingsRead() async throws -> SettingsView {
        let args: [JSONValue] = []
        return try await call("settings:read", args)
    }

    /// `sources:auto-tick`
    public func sourcesAutoTick(_ a0: SourcesAutoTickArg0) async throws -> AutoTickResult {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("sources:auto-tick", args)
    }

    /// `sources:bridge`
    public func sourcesBridge() async throws -> BridgeStatus {
        let args: [JSONValue] = []
        return try await call("sources:bridge", args)
    }

    /// `sources:collect`
    public func sourcesCollect(_ a0: String?) async throws -> [SourceRunResult] {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("sources:collect", args)
    }

    /// `sources:detect`
    public func sourcesDetect(_ a0: String) async throws -> DetectResult {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("sources:detect", args)
    }

    /// `sources:enable`
    public func sourcesEnable(_ a0: String, _ a1: Bool) async throws -> [SourceRow] {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        args.append(try JSONValue(a1))
        return try await call("sources:enable", args)
    }

    /// `sources:list`
    public func sourcesList() async throws -> [SourceRow] {
        let args: [JSONValue] = []
        return try await call("sources:list", args)
    }

    /// `sources:remove`
    public func sourcesRemove(_ a0: String) async throws -> [SourceRow] {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("sources:remove", args)
    }

    /// `sources:save`
    public func sourcesSave(_ a0: SourceDraft) async throws -> [SourceRow] {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("sources:save", args)
    }

    /// `sources:save-target`
    public func sourcesSaveTarget(_ a0: SourcesSaveTargetArg0) async throws -> CollectTargetView {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("sources:save-target", args)
    }

    /// `sources:target`
    public func sourcesTarget() async throws -> CollectTargetView {
        let args: [JSONValue] = []
        return try await call("sources:target", args)
    }

    /// `tasks:cancel`
    public func tasksCancel(_ a0: String) async throws -> Bool {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("tasks:cancel", args)
    }

    /// `templates:import-file`
    public func templatesImportFile(_ a0: TemplatesImportFileArg0, _ a1: TemplatesImportFileArg1?) async throws -> TemplateImportResult? {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        args.append(try JSONValue(a1))
        return try await call("templates:import-file", args)
    }

    /// `templates:latex-probe`
    public func templatesLatexProbe() async throws -> LatexProbe {
        let args: [JSONValue] = []
        return try await call("templates:latex-probe", args)
    }

    /// `templates:list`
    public func templatesList() async throws -> [ResumeTemplate] {
        let args: [JSONValue] = []
        return try await call("templates:list", args)
    }

    /// `templates:preview`
    public func templatesPreview(_ a0: String, _ a1: TemplatesPreviewArg1?) async throws -> TemplatePreview {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        args.append(try JSONValue(a1))
        return try await call("templates:preview", args)
    }

    /// `templates:remove`
    public func templatesRemove(_ a0: String) async throws -> Bool {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("templates:remove", args)
    }

    /// `today:get`
    public func todayGet(_ a0: Double?) async throws -> TodaySummary {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("today:get", args)
    }

    /// `tracks:add-exercise`
    public func tracksAddExercise(_ a0: String, _ a1: String, _ a2: String) async throws -> TracksAddExerciseResult {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        args.append(try JSONValue(a1))
        args.append(try JSONValue(a2))
        return try await call("tracks:add-exercise", args)
    }

    /// `tracks:add-point`
    public func tracksAddPoint(_ a0: String, _ a1: String, _ a2: Double) async throws -> TracksAddPointResult {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        args.append(try JSONValue(a1))
        args.append(try JSONValue(a2))
        return try await call("tracks:add-point", args)
    }

    /// `tracks:board`
    public func tracksBoard() async throws -> [TrackView] {
        let args: [JSONValue] = []
        return try await call("tracks:board", args)
    }

    /// `tracks:design-md`
    public func tracksDesignMd(_ a0: TracksDesignMdArg0) async throws -> TracksDesignMdResult {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("tracks:design-md", args)
    }

    /// `tracks:remove-custom`
    public func tracksRemoveCustom(_ a0: String) async throws -> Bool {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("tracks:remove-custom", args)
    }

    /// `tts:speak`
    public func ttsSpeak(_ a0: String, _ a1: String?) async throws -> Bool {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        args.append(try JSONValue(a1))
        return try await call("tts:speak", args)
    }

    /// `tts:stop`
    public func ttsStop() async throws -> Bool {
        let args: [JSONValue] = []
        return try await call("tts:stop", args)
    }

    /// `tts:voices`
    public func ttsVoices() async throws -> TtsVoicesResult {
        let args: [JSONValue] = []
        return try await call("tts:voices", args)
    }

    /// `web:capabilities`
    public func webCapabilities() async throws -> WebCapabilities {
        let args: [JSONValue] = []
        return try await call("web:capabilities", args)
    }

    /// `web:chat-check`
    public func webChatCheck(_ a0: String, _ a1: String) async throws -> ChatWriteCheck {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        args.append(try JSONValue(a1))
        return try await call("web:chat-check", args)
    }

    /// `web:check`
    public func webCheck(_ a0: String, _ a1: WebCheckArg1) async throws -> WebCheckReport {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        args.append(try JSONValue(a1))
        return try await call("web:check", args)
    }

    /// `web:click-check`
    public func webClickCheck(_ a0: String, _ a1: String?) async throws -> WebClickCheck {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        args.append(try JSONValue(a1))
        return try await call("web:click-check", args)
    }

    /// `web:context`
    public func webContext(_ a0: String) async throws -> WebPageContext {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("web:context", args)
    }

    /// `web:context-tab`
    public func webContextTab(_ a0: String) async throws -> WebPageContext {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("web:context-tab", args)
    }

    /// `web:ingest-current`
    public func webIngestCurrent(_ a0: String) async throws -> WebIngestResult {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("web:ingest-current", args)
    }

    /// `web:outline`
    public func webOutline(_ a0: String) async throws -> WebOutlineResult {
        var args: [JSONValue] = []
        args.append(try JSONValue(a0))
        return try await call("web:outline", args)
    }
}
