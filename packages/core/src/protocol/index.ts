import type {
  ApplicationProvenance, AttemptResult, BackupCounts, AttemptRow, BossCopy, ClaimDrillStat, ClaimFieldChange,
  EngineStatus, ExtractedTurns, ImportedRecording, RedactedTranscript, SavedTranscript, TranscribeRecordingResult,
  ConnectionTest, DetectableEngine, DrillBoard, DueQuestion, EventProposal, ExpandResult,
  FollowUpResult, FunnelBucket, GhRepo, GhStatus, GroupBy, JobDetail, JobFilter, JobGroup, JobRow, MailAccountRow,
  MailScanResult, MailStatus, MdParseResult, MockPlan, PipelineRow,
  PracticeBoard, PracticeItem, PracticeQuery, Preflight, ProfileDraft, QuestionKind,
  QueuedJob, RecordingRow, RepoStatus, ResumeTemplate, ResumeVersionRow, TemplateImportResult, TemplatePreview,
  ReverseEdgeEffect, RubricDraft, SaveResult, SavedWriteup, ScheduleRevision, ScheduleRow,
  BridgeStatus, ScreenResult, ScreenRow, SessionRow, SourceDraft, SourceHealth,
  SourceRow, SourceRunResult, SyncReport,
  PdfResult, PrepPackRow, PrepPackView, TimelineEntry, TodaySummary, TrackView, TurnRow,
  VersionBullet, VersionDiff,
  AcceptQuizItem, ChooseKbFolderResult, DailyDigest, DailySet, KbAsset, KbQuizResult,
  MdLlmResult, ModelGate, PracticeSources, Task,
} from '../index.js';
import type { KbMetaView, KbOverview, KbPageView, KbRawView } from '../usecases/kb.js';
import type {
  AppContext, AppSnapshot, DomainView, Facets, FactsView, GuardRow, LatexProbe, ProviderView,
  RepoSession, SettingsView, TrackStageView,
} from './types.js';
import type { BridgeTab } from '../collectors/bridge/types.js';
import type { WebCapabilities, WebClickPoint, WebClickResult, WebUploadFile, WebUploadReadBack } from '../web/types.js';
import type { WebCheckReport, WebClickCheck } from '../web/selfcheck.js';
import type { WebIngestResult, WebOutlineResult, WebPageContext } from '../usecases/web.js';
import type { FormFillOutcome, FormReview } from '../usecases/form.js';
import type { AutoTickResult, CollectTargetView } from '../usecases/ingest.js';
import type { DetectResult } from '../collectors/detect.js';
import type { AgentGoal, AgentRunView, AgentSetup } from '../usecases/collect-agent.js';
import type { FindSiteView } from '../usecases/find-site.js';
import type { FormAgentView, FormCheckReport } from '../usecases/form-agent.js';
import type { AutoApplyView, ChatWriteCheck } from '../usecases/auto-apply.js';
import type { GreetingDraft } from '../usecases/greeting.js';
import type { FormFixtureView } from '../forms/fixtures.js';
import type { DeleteJobsResult } from '../jobs/manage.js';
import type { JobCounts } from '../jobs/query.js';
import type { ManualJob } from '../jobs/manual.js';
import type { ManualAddResult } from '../usecases/jobs.js';
// usecases/index.ts 用的是 `export * as ucClaims` 命名空间导出，
// 裸名字在 core 根上取不到 —— 直接连源模块，省掉一层限定名噪音。
import type { IgnoreReason, ResponsibilityLevel, Visibility } from '@assit/contract';
import type { RubricReview } from '../scoring/review.js';
import type {
  AutoEditRow, ClaimDetailsInput, ClaimDraftInput, ClaimRow, ClaimSection, ClaimStats,
} from '../usecases/claims.js';
import type { ResumeExtract, ResumeImportPick, ResumeImportResult } from '../facts/resume-import.js';
import type { ExplainRow, MapPreview, MapView, ProposeView, ScanView } from '../usecases/repomap.js';
// 简历生成的返回形状就是 usecase 的返回形状 —— preload 曾手抄一份叫 ResumeResult，
// 里面的 bullet 又和 core 的 ResumeBullet 同名不同义。不再留第二份。
import type { GenerateForJobResult } from '../usecases/resume.js';
import type { TalkStep } from '../interview/followup.js';

/**
 * 外壳 ⟷ core 的调用契约。**这是唯一真源**：main 的 `handle()` 和 preload 的
 * `invoke()` 都对着它做类型检查，两边对不上就编译不过。
 *
 * 为什么放在 core 而不是 desktop：这张表描述的是 core 对外暴露的调用面，
 * 不是 Electron 的实现细节。桌面端之外还会有第二个消费者（sidecar → SwiftUI），
 * 那时它们读的是同一张表，而不是各自手抄一份。
 *
 * 在这之前，`handle(channel: string, fn: (...args: any[]) => T)` 里 channel 是裸
 * string、参数是 any[] —— preload 和 main 之间没有任何类型关系。preload 因此手抄了
 * 69 个 interface，其中 19 个已经和 core 漂移（`ResumeBullet` 丢了 placeholders、
 * `SyncReport` 丢了 staleFiles、`JobFilter` 丢了 firstSeenSince）。
 * 漂移不报错，只是让渲染层看不见那些字段。
 */
export interface IpcProtocol {
  // ── app ─────────────────────────────────────────────────────
  'app:context': { params: []; result: AppContext };
  'app:theme': { params: [choice: 'system' | 'light' | 'dark']; result: boolean };

  // ── apply ───────────────────────────────────────────────────
  'apply:add-event': { params: [input: { applicationId: string; type: string; occurredAt?: string; detail?: string }]; result: boolean };
  'apply:confirm-event': { params: [eventId: number]; result: { applicationId: string; type: string } };
  'apply:event-types': { params: []; result: string[] };
  'apply:events': { params: [id: string]; result: TimelineEntry[] };
  'apply:funnel': { params: [dim: 'score' | 'channel' | 'role' | 'version']; result: FunnelBucket[] };
  'apply:pipeline': { params: []; result: PipelineRow[] };
  'apply:preflight': { params: [postingId: string]; result: Preflight };
  'apply:provenance': { params: [id: string]; result: ApplicationProvenance };
  'apply:record': { params: [input: { postingId: string; channel: string; resumePath: string; greeting?: string; overrideCooldown?: boolean; resumeVersionId?: string }]; result: { id: string; snapshots: { kind: string; sha256: string }[] } };
  'apply:reject-event': { params: [eventId: number]; result: boolean };
  'apply:snapshot': { params: [id: string]; result: AppSnapshot };

  // ── backup ──────────────────────────────────────────────────
  'backup:create': { params: [opts?: { withAudio?: boolean }]; result: {
      dest: string;
      fileCount: number;
      bytes: number;
      counts: BackupCounts;
      excluded: { what: string; why: string }[];
    } | null };
  'backup:pick': { params: []; result: {
      dir: string;
      ok: boolean;
      createdAt: string;
      counts: BackupCounts;
      fileCount: number;
      schemaHead: string | null;
      missing: string[];
      corrupt: string[];
      extra: number;
    } | null };
  'backup:restore': { params: []; result: { movedAside: string | null; invalidated: string[] } | null };

  // ── boss ────────────────────────────────────────────────────
  /** BOSS 在线简历文案。不按岗位出；传 jobId 只用它的存档 JD 给关键词和主张排序 */
  'boss:copy': { params: [input: { jobId?: string }]; result: BossCopy };

  // ── claims ──────────────────────────────────────────────────
  /** 训练在 2026-09-30 之前自动改过的账本记录，逐条等人复核。没有「全部撤销」 */
  'claims:auto-edits': { params: []; result: AutoEditRow[] };
  /** 手写一条要点。新建的一律待确认；措辞越级当场拦 */
  'claims:create': { params: [draft: ClaimDraftInput]; result: { id: string } };
  /** 让模型把粘贴的旧简历切成一条条。只读不落盘；每条必须是原文子串，参与程度由原文用词推出 */
  'claims:extract-resume': { params: [text: string]; result: ResumeExtract };
  /** 把勾中的写成要点（待确认、个人贡献待填）。逐条重新对原文，参与程度只能沿用或调低 */
  'claims:import-resume': { params: [input: { text: string; items: ResumeImportPick[] }]; result: ResumeImportResult };
  'claims:list': { params: []; result: ClaimRow[] };
  /** 归属的候选：个人资料里的工作、实习、项目 */
  'claims:sections': { params: []; result: ClaimSection[] };
  /** 改个人贡献。propose 和旧简历导入写的是待填模板，这是补上它的唯一一条路 */
  'claims:set-boundary': { params: [id: string, text: string]; result: ClaimFieldChange | null };
  /** 改核对清单（决策 / 难点 / 验证 / 结果），空的不写 */
  'claims:set-details': { params: [id: string, details: ClaimDetailsInput]; result: ClaimFieldChange | null };
  /**
   * 人对准备度的补偿事件：「事实没错，只是没讲好」「我复习过了」。理由必填。
   * 只动准备度（claim_readiness_events），不碰账本 —— 所以它不在「主张的写通道」里
   */
  'claims:revise-readiness': { params: [id: string, readiness: 'solid' | 'shaky' | 'failed', note: string]; result: number };
  /**
   * 改责任等级。**唯一的写路径，理由必填** —— 空理由在 core 里直接抛错。
   * 训练不改它；这是人看过证据之后的修订，写进账本并留一条 manual 事件
   */
  'claims:set-level': { params: [id: string, level: ResponsibilityLevel, note: string]; result: ClaimFieldChange | null };
  /** 复核一条训练自动改过的记录：维持只记处置；撤销追加补偿事件，不删旧的。同一条只复核一次 */
  'claims:review-auto-edit': { params: [eventId: number, decision: 'kept' | 'reverted', note: string]; result: boolean };
  'claims:set-status': { params: [id: string, status: string, note?: string]; result: ClaimFieldChange | null };
  'claims:set-wording': { params: [id: string, wording: string]; result: ClaimFieldChange | null };
  'claims:stats': { params: []; result: ClaimStats };
  'claims:undo': { params: [eventId: number, note?: string]; result: ClaimFieldChange | null };

  // ── dialog ──────────────────────────────────────────────────
  'dialog:pick-dir': { params: [opts?: { title?: string }]; result: string | null };
  'dialog:pick-file': { params: [opts?: { title?: string; extensions?: string[] }]; result: string | null };

  // ── drill ───────────────────────────────────────────────────
  'drill:accept-expanded': { params: [input: { content: string; fromId: string; seeking: '实习' | '校招' | '社招'; difficulty: 'easy' | 'medium' | 'hard'; }]; result: { id: string; created: boolean } };
  'drill:add': { params: [input: { content: string; topic?: string; sourceType: string; sourceRef: string; kind?: QuestionKind; difficulty?: 'easy' | 'medium' | 'hard' | null; url?: string | null; }]; result: { id: string; created: boolean; upgraded: boolean } };
  'drill:board': { params: []; result: DrillBoard };
  'drill:claims': { params: []; result: ClaimDrillStat[] };
  'drill:due': { params: [limit?: number]; result: DueQuestion[] };
  'drill:expand': { params: [input: { seeking: '实习' | '校招' | '社招'; difficulty: 'easy' | 'medium' | 'hard'; topic?: string; kind?: string; max?: number; }]; result: ExpandResult };
  'drill:grade': { params: [id: string, grade: number]; result: { dueInDays: number; nextReviewAt: string } };
  'drill:import-md': { params: [input: { lines?: number[]; kind?: string; fromRealInterview?: boolean }]; result: { added: number; skippedDuplicates: number; sourceRef: string } };
  'drill:pick-md': { params: []; result: MdParseResult | null };
  /**
   * 让模型认题。每道题必须带原文依据。`pick` 时先弹选文件 —— 走这条路的往往正是
   * 确定性解析一条都认不出的那种笔记，drill:pick-md 会在那一步就报「没认出任何题目」。
   * 选文件时取消返回 null
   */
  'drill:parse-md-llm': { params: [input: { public?: boolean; pick?: boolean }]; result: MdLlmResult | null };
  'drill:import-md-llm': { params: [input: { items: { content: string; quote: string; answer?: string | null; topic?: string | null }[]; kind?: string; fromRealInterview?: boolean }]; result: { added: number; skippedDuplicates: number; rejected: number } };

  // ── facts ───────────────────────────────────────────────────
  'facts:ensure': { params: [which: string[]]; result: { created: number } };
  'facts:field-status': { params: [key: string, status: 'pending' | 'filled' | 'ignored']; result: boolean };
  'facts:read': { params: []; result: FactsView };
  'facts:save-profile': { params: [d: ProfileDraft]; result: SaveResult };
  'facts:save-rubric': { params: [d: RubricDraft]; result: SaveResult };
  'facts:sync': { params: []; result: SyncReport };

  // ── guard ───────────────────────────────────────────────────
  'guard:bless': { params: [platform: string, note: string]; result: { clearedAt: string | null } };
  'guard:list': { params: []; result: GuardRow[] };
  'guard:unlock': { params: [platform: string]; result: boolean };

  // ── iv ──────────────────────────────────────────────────────
  'iv:absorb-session': { params: [sessionId: string]; result: {
      absorbed: { turnId: string; questionId: string; sourceRef: string }[];
      skipped: { turnId: string; why: string }[];
    } };
  'iv:absorb-turn': { params: [turnId: string, answerStandard?: string]; result: { id: string; created: boolean; sourceRef: string } };
  'iv:absorbed': { params: [sessionId: string]; result: { turnId: string; questionId: string | null }[] };
  'iv:add-turn': { params: [input: { sessionId: string; question: string; claimId?: string | null }]; result: string };
  'iv:analyze': { params: [sessionId: string, redo: boolean]; result: { analyzed: string[]; skipped: { turnId: string; reason: string }[] } };
  'iv:answer': { params: [input: { turnId: string; answer: string; verdict: string }]; result: ReverseEdgeEffect[] };
  'iv:mark-public': { params: [turnId: string]; result: string };
  'iv:sessions': { params: []; result: SessionRow[] };
  'iv:start': { params: [input: { kind: string; label: string; jobId?: string | null; recordingId?: string | null }]; result: string };
  'iv:turns': { params: [sessionId: string]; result: TurnRow[] };
  'iv:unmark-public': { params: [turnId: string]; result: boolean };
  'iv:writeup': { params: [sessionId: string, publicOnly: boolean]; result: SavedWriteup };

  // ── jobs ────────────────────────────────────────────────────
  /** 岗位池和两栏上的数，按全库数（列表只取前 200 个） */
  'jobs:counts': { params: []; result: JobCounts };
  'jobs:detail': { params: [jobId: string]; result: JobDetail | null };
  'jobs:facets': { params: []; result: Facets };
  'jobs:grouped': { params: [filter: JobFilter, by?: GroupBy]; result: JobGroup[] };
  /** reason 是枚举不是自由文本 —— 见 contract 的 IgnoreReason。外壳手抄一份枚举就会漂移，所以这里把类型带过去，让生成器产出 Swift 枚举 */
  'jobs:ignore': { params: [jobId: string, reason: IgnoreReason, score: number | null, note: string | null]; result: boolean };
  'jobs:paste': { params: [input: { jdText: string; url?: string; company?: string; title?: string; city?: string; salaryRaw?: string }]; result: { outcome: string; jobId: string; postingId: string } };
  'jobs:query': { params: [filter: JobFilter]; result: JobRow[] };
  /** 每周复盘：你的 rubric 和真实偏好差在哪。高分却被忽略 / 低分却投了 / 忽略原因分布 */
  'jobs:review': { params: [opts: { highThreshold?: number; lowThreshold?: number }]; result: RubricReview };
  'jobs:unignore': { params: [jobId: string]; result: boolean };
  // 岗位池的管理（2026-10-04）：删（可选「以后别再收」）、按模板手动录入
  'jobs:delete': { params: [jobIds: string[], forget: boolean]; result: DeleteJobsResult };
  'jobs:manual-template': { params: []; result: { template: string; example: string } };
  'jobs:parse-manual': { params: [text: string]; result: { jobs: ManualJob[]; problems: string[] } };
  'jobs:add-manual': { params: [jobs: ManualJob[]]; result: ManualAddResult };

  // ── mail ────────────────────────────────────────────────────
  'mail:attach': { params: [proposal: EventProposal, applicationId: string]; result: boolean };
  'mail:forget': { params: []; result: boolean };
  'mail:save': { params: [input: { user: string; host: string; port?: number; secure?: boolean; mailbox?: string; password?: string; }]; result: MailAccountRow };
  'mail:scan': { params: [days?: number]; result: MailScanResult };
  'mail:status': { params: []; result: MailStatus };

  // ── mock ────────────────────────────────────────────────────
  'mock:plan': { params: [input: { jobId?: string | null; resumeVersionId?: string | null; rounds?: number; prepPackId?: string | null }]; result: MockPlan };
  'mock:start': { params: [input: { jobId?: string | null; resumeVersionId?: string | null; rounds?: number; prepPackId?: string | null }]; result: { sessionId: string; plan: MockPlan } };
  /**
   * 打字模式：存下这一轮的回答，然后追问一句。追不出来就抛，这一轮不落库（等你当场自评）。
   *
   * 2026-10-04 起**不在这一侧念**：面试官的声音挪到了外壳（AVSpeechSynthesizer），
   * 因为回声消除只认和麦克风同一台音频引擎放出来的声音 —— 另一个进程里的 `say`
   * 对它来说是「房间里有人在说话」，边念边听会自己打断自己（DESIGN §8.5.1）
   */
  'mock:followup': { params: [input: { turnId: string; answer: string }]; result: FollowUpResult };
  /**
   * 对话模式：你说完一轮（过了外壳那道倒计时）。能追就追一句，追不了就存下这句话往下走 ——
   * 和上面那条只差「追不出来时落不落库」，见 core 的 continueTalk
   */
  'mock:reply': { params: [input: { turnId: string; answer: string; limit?: number }]; result: TalkStep };
  /** 只改一轮的回答文字。不写自评、不走反向边 —— 收尾时逐条改转写的错字用 */
  'mock:save-answer': { params: [input: { turnId: string; answer: string }]; result: boolean };
  /**
   * 把本机模型叫醒。**不等结果，失败也不报错** ——
   * 没配本机模型是一种正常状态，而冷启动那十几秒不该落在第一次追问上
   */
  'mock:warmup': { params: []; result: boolean };

  // ── practice ────────────────────────────────────────────────
  'practice:attempt': { params: [input: { questionId: string; grade: number; seconds?: number | null; note?: string }]; result: AttemptResult };
  'practice:board': { params: [kind: QuestionKind]; result: PracticeBoard };
  'practice:history': { params: [questionId: string]; result: AttemptRow[] };
  'practice:queue': { params: [q: PracticeQuery]; result: PracticeItem[] };
  /** 题源：知识库里哪些文件夹出题、各归哪一块、写好的题有多少（drill/sources.ts） */
  'practice:sources': { params: []; result: PracticeSources };
  /**
   * 按文件夹设：exclude 打开 / 取消「不出题」，topic 改主题，resetTopic 改回自动认的。
   * 记在 App 自己的配置里，不写进知识库文件夹
   */
  'practice:source-rule': { params: [rule: { path: string; exclude?: boolean | null; topic?: string | null; resetTopic?: boolean | null }]; result: PracticeSources };
  /** 知识库里写好的题收进题库：给 file 收那一份的，给 kind（+ topic）按那一块挑 count 道 */
  'practice:take-cards': { params: [input: { kind?: QuestionKind | null; topic?: string | null; file?: string | null; count: number }]; result: { added: number; ids: string[] } };

  // ── providers ───────────────────────────────────────────────
  /** 这一步现在走不走得通（按真实路由判，不发生成请求）。按钮在点之前就说缺什么 */
  'providers:gate': { params: [task: Task, visibility: Visibility]; result: ModelGate };
  'providers:models': { params: [p: ProviderView]; result: { models: string[]; note: string } };
  'providers:remove': { params: [id: string]; result: boolean };
  'providers:save': { params: [p: ProviderView, key: string | null]; result: boolean };
  'providers:test': { params: [p: ProviderView]; result: ConnectionTest };
  /** 用本机这一家的这个模型。只收现探到的模型名；写进 providers.yaml 并带上引擎声明 */
  'providers:use-local': { params: [engine: DetectableEngine, model: string]; result: { id: string; model: string } };

  // ── prep ────────────────────────────────────────────────────
  /**
   * 备战包（plan S2.3）。生成是人的动作；材料没变时不新建，返回那一版并在 notice 里说。
   * 返回的 view 分两栏：frozen 只从冻结物读，current 现算
   */
  'prep:create': { params: [input: { applicationId: string; scheduleId?: string | null }]; result: PrepPackView };
  /** 这个岗位任一次投递最新的一版备战包。模拟面试页选中的是岗位，不是投递 */
  'prep:for-job': { params: [jobId: string]; result: PrepPackRow | null };
  'prep:get': { params: [id: string]; result: PrepPackView };
  'prep:latest': { params: [applicationId: string]; result: PrepPackView | null };
  'prep:list': { params: [applicationId: string]; result: PrepPackRow[] };
  /** 只改备注，冻结物不动 */
  'prep:note': { params: [id: string, note: string | null]; result: boolean };

  // ── queue ───────────────────────────────────────────────────
  'queue:add': { params: [jobId: string, note?: string]; result: boolean };
  'queue:list': { params: []; result: QueuedJob[] };
  'queue:remove': { params: [jobId: string]; result: boolean };

  // ── rec ─────────────────────────────────────────────────────
  'rec:delete-audio': { params: [id: string]; result: boolean };
  /** 本机转写引擎的状态。没装时 hint 是安装指引 —— 不提云端，云端不是本机的替代品 */
  'rec:engine': { params: []; result: EngineStatus };
  /**
   * 录音 → 面经三步（interview/from-transcript.ts）。两处「人看一眼」在外壳里：
   * 脱敏稿人审之后才切，切出来的问答人审之后才存
   */
  'rec:extract-turns': { params: [input: { recordingId: string; redactedText: string }]; result: ExtractedTurns };
  /** 入库不带自评，所以不走反向边。同一份录音导第二次会被拒 */
  'rec:import-turns': {
    params: [input: { recordingId: string; label: string; turns: { question: string; answer: string }[] }];
    result: { sessionId: string; count: number };
  };
  /** 选一份你自己录好的音频导进来。返回 null 表示选文件那一步被取消了 */
  'rec:import': {
    params: [input: { label?: string; jobId?: string | null; recordedAt?: string }];
    result: ImportedRecording | null;
  };
  /**
   * 让系统下载那个为长录音做的中文识别模型（macOS 26+，由系统管理、不占应用空间）。
   * 只在用户点了之后才调 —— 转写本身从不触发下载。返回下完之后的引擎状态
   */
  'rec:install-engine': { params: []; result: EngineStatus };
  'rec:keep': { params: [id: string, keep: boolean]; result: boolean };
  'rec:link-job': { params: [id: string, jobId: string | null]; result: boolean };
  'rec:list': { params: []; result: RecordingRow[] };
  /** 确定性脱敏，不调模型。产出是给人审的稿子 */
  'rec:redact': { params: [id: string]; result: RedactedTranscript };
  /**
   * 转写。省略 via = 本机；本机引擎不在时硬失败，**不会**自己换成云端。
   * 传 via.cloud 是用户这一次显式选了某个接入点并确认过（见 audio/transcribe.ts）
   */
  'rec:transcribe': { params: [id: string, via?: { cloud: string }]; result: TranscribeRecordingResult };
  'rec:transcript': { params: [id: string]; result: SavedTranscript | null };

  // ── repomap ─────────────────────────────────────────────────
  'repomap:explain': { params: [fullName: string, modulePath: string, maxFiles?: number]; result: ExplainRow };
  'repomap:map': { params: [fullName: string, skeletonOnly?: boolean]; result: MapView };
  'repomap:map-preview': { params: [fullName: string]; result: MapPreview };
  'repomap:open-map': { params: [fullName: string]; result: boolean };
  'repomap:propose': { params: [fullName: string, force?: boolean]; result: ProposeView };
  'repomap:scan': { params: [fullName: string, opts?: { minShare?: number; minCommits?: number; maxCommits?: number }]; result: ScanView };
  'repomap:session': { params: [fullName: string]; result: RepoSession | null };

  // ── repos ───────────────────────────────────────────────────
  'repos:add-local': { params: [input: { localPath: string; visibility?: string; authors?: string[] }]; result: { full_name: string } };
  'repos:clone': { params: [input: { ref: string; visibility?: string; authors?: string[] }]; result: { fullName: string; localPath: string; via: string; alreadyThere: boolean } };
  'repos:gh-forget-token': { params: []; result: boolean };
  'repos:gh-list': { params: []; result: GhRepo[] };
  'repos:gh-save-token': { params: [token: string]; result: { login: string } };
  'repos:gh-status': { params: []; result: GhStatus };
  'repos:import-archive': { params: [input: { file: string; name?: string; visibility?: string }]; result: { fullName: string; files: number; bytes: number } };
  'repos:list': { params: []; result: RepoStatus[] };
  'repos:remove': { params: [fullName: string]; result: boolean };
  'repos:set': { params: [fullName: string, patch: Record<string, unknown>]; result: { full_name: string } };
  /**
   * 改一个仓库的可见级。**这直接决定解析它时能用哪些模型** ——
   * `public` 走云端接入点，`private` / `nda` 只走本机推理服务。
   * 单开一条而不是复用 `repos:set` 的无类型 patch：可见级是枚举，
   * 让生成器产出 Swift 枚举，外壳就不用手抄一份。
   */
  'repos:set-visibility': { params: [fullName: string, visibility: 'public' | 'private' | 'nda']; result: boolean };

  // ── resume ──────────────────────────────────────────────────
  'resume:adopt': { params: [id: string]; result: ResumeVersionRow };
  'resume:adopted-for': { params: [jobId: string]; result: ResumeVersionRow | null };
  'resume:diff': { params: [a: string, b: string]; result: VersionDiff };
  'resume:generate': { params: [input: { jobId?: string; jdText?: string; targetRole?: string; mode?: 'draft' | 'final'; rewrite?: boolean; max?: number; template?: string; }]; result: GenerateForJobResult };
  'resume:open': { params: [file: string]; result: boolean };
  'resume:preview': { params: [htmlPath: string]; result: string };
  'resume:screen': { params: [versionId: string, skeletonOnly?: boolean]; result: ScreenResult };
  'resume:screens': { params: [versionId: string]; result: ScreenRow[] };
  'resume:unadopt': { params: [id: string]; result: ResumeVersionRow };
  'resume:version-bullets': { params: [id: string]; result: VersionBullet[] };
  'resume:versions': { params: [jobId?: string]; result: ResumeVersionRow[] };

  // ── sched ───────────────────────────────────────────────────
  'sched:add': { params: [input: { applicationId: string; round: string; startAt: string; durationMin?: number; location?: string; note?: string; sourceEventId?: number | null; }]; result: ScheduleRow };
  'sched:cancel': { params: [id: string, reason?: string]; result: ScheduleRow };
  'sched:for': { params: [applicationId: string]; result: ScheduleRow[] };
  'sched:history': { params: [id: string]; result: ScheduleRevision[] };
  'sched:ics': { params: [id: string]; result: { file: string; opened: boolean } };
  'sched:move': { params: [id: string, startAt: string, reason?: string]; result: ScheduleRow };
  'sched:upcoming': { params: [days?: number]; result: ScheduleRow[] };

  // ── score ───────────────────────────────────────────────────
  'score:run': { params: [force?: boolean]; result: { count: number; rubricVersion: string } };

  // ── settings ────────────────────────────────────────────────
  'settings:read': { params: []; result: SettingsView };

  // ── shell ───────────────────────────────────────────────────
  'shell:open': { params: [url: string]; result: boolean };
  'shell:reveal': { params: [p: string]; result: boolean };

  // ── sources ─────────────────────────────────────────────────
  'sources:collect': { params: [sourceId?: string]; result: SourceRunResult[] };
  'sources:health': { params: []; result: SourceHealth[] };
  // 采集源的增删改。改的是 facts/sources.yaml —— 那个文件是真源，
  // 界面只是它的另一个编辑器，所以手写的注释会留着
  'sources:list': { params: []; result: SourceRow[] };
  'sources:save': { params: [draft: SourceDraft]; result: SourceRow[] };
  'sources:remove': { params: [id: string]; result: SourceRow[] };
  'sources:enable': { params: [id: string, on: boolean]; result: SourceRow[] };
  /** 要登录的那几个平台走浏览器桥。桥不在是常态不是故障，所以单独问一次 */
  'sources:bridge': { params: []; result: BridgeStatus };
  /**
   * 订阅官网的第一步：公司名或招聘页网址 → 它跑在什么上面、采不采得了、存成什么样的源。
   * 只读，不写 sources.yaml —— 订阅那一下仍走 sources:save
   */
  'sources:detect': { params: [input: string]; result: DetectResult };
  // 采集目标：招聘类型和城市在 rubric 里（打分也看它们），关键词和节奏在 sources.yaml
  'sources:target': { params: []; result: CollectTargetView };
  'sources:save-target': {
    params: [input: { seeking: '实习' | '校招' | '社招'; cities: string[]; keywords: string[]; everyHours: number }];
    result: CollectTargetView;
  };
  /** 自动采集的一拍。外壳定时敲，到没到点、哪些源能跑由 core 判断 */
  'sources:auto-tick': { params: [opts: { userActive: boolean }]; result: AutoTickResult };

  // ── tasks ───────────────────────────────────────────────────
  'tasks:cancel': { params: [kind: string]; result: boolean };
  'tasks:list': { params: []; result: string[] };   // 目前没有调用方

  // ── templates ───────────────────────────────────────────────
  // 选文件、校验、试排、落盘一步做完；meta 是你声明的名字、来源、许可。取消选文件回 null
  'templates:import-file': { params: [engine: 'html' | 'latex', meta?: { name?: string; source?: string; license?: string }]; result: TemplateImportResult | null };
  'templates:latex-probe': { params: []; result: LatexProbe };
  'templates:list': { params: []; result: ResumeTemplate[] };
  // 排一张预览。sample = 编出来的示例档案；mine = 你的档案 + 最近一版正文（只落临时目录）
  'templates:preview': { params: [id: string, source?: 'sample' | 'mine']; result: TemplatePreview };
  'templates:remove': { params: [id: string]; result: boolean };

  // ── today ───────────────────────────────────────────────────
  'today:get': { params: [threshold?: number]; result: TodaySummary };

  // ── tracks ──────────────────────────────────────────────────
  'tracks:add-exercise': { params: [trackId: string, stageId: string, exerciseId: string]; result: { id: string; created: boolean } };
  'tracks:add-point': { params: [trackId: string, stageId: string, index: number]; result: { id: string; created: boolean } };
  'tracks:board': { params: []; result: TrackView[] };
  'tracks:design-md': { params: [input: { id: string; label: string; stackTerms?: string[] }]; result: {
      id: string; label: string; stages: number; file: string;
      provider: string; readings: number; dropped: { reason: string; text: string }[];
    } };
  'tracks:remove-custom': { params: [id: string]; result: boolean };

  // ── tts ─────────────────────────────────────────────────────
  'tts:speak': { params: [text: string, voice?: string | null]; result: boolean };
  'tts:stop': { params: []; result: boolean };
  'tts:voices': { params: []; result: { available: boolean; voices: { id: string; label: string }[] } };

  // ── kb ──────────────────────────────────────────────────────
  // 知识库（DESIGN §9.7）：你在本地自己维护的一个文件夹（llm-wiki 那种排法）。App 只读 —— 看页面、看资料、按它出题，
  // 不往那个文件夹里写任何东西（2026-10-07）
  'kb:overview': { params: []; result: KbOverview };
  'kb:page': { params: [slug: string]; result: KbPageView };
  'kb:raw': { params: [rawId: string]; result: KbRawView };
  /** 资料、页面里的一张本地图片（cvkb://file/<路径>）。只给知识库文件夹里的图片文件，拿不到是 null */
  'kb:asset': { params: [rel: string]; result: KbAsset | null };
  /** 根上的规则、目录、日志文件（文件树上点开），只读 */
  'kb:meta': { params: [name: string]; result: KbMetaView };
  /** 文件树上 App 不显示的文件（drawio、日志…）交给系统默认的程序打开。只认知识库文件夹里的；打不开回 false */
  'kb:open-file': { params: [rel: string]; result: boolean };
  /** 选一个文件夹作为知识库（选文件夹在这一侧弹）。只记下、读它，不往里写；null = 取消了 */
  'kb:choose-folder': { params: []; result: ChooseKbFolderResult | null };
  /** 在访达里打开知识库文件夹。界面上不出现路径，要看在哪就点这个 */
  'kb:reveal-folder': { params: []; result: boolean };

  // ── daily ───────────────────────────────────────────────────
  // 每日练习：一份定量的清单。排期仍是那一张 reviews
  'daily:get': { params: []; result: DailySet };
  /** 按知识库笔记出题（页面、资料都行；不给 files 就自己挑）。产出是提案，不入库 */
  'daily:quiz': { params: [input: { kind: QuestionKind; count: number; files?: string[] | null }]; result: KbQuizResult };
  /** 收下勾中的题；toToday 时同时放进今天这一组 */
  'daily:accept': { params: [input: { items: AcceptQuizItem[]; toToday?: boolean }]; result: { added: number; duplicates: number; rejected: number; ids: string[] } };
  /** 模型的当日小结。只给人看，不存 */
  'daily:digest': { params: []; result: DailyDigest };
  /** 人点了「存下」才写，只写 App 自己的库（daily_sets） */
  'daily:save-digest': { params: [digest: DailyDigest]; result: DailyDigest };

  // ── web ─────────────────────────────────────────────────────
  // 内置浏览器（DESIGN §4.2 ⑤）。sidecar 经 `host:web-*` 反过来用外壳的浏览器 ——
  // 这里没有任何一条会去点页面上的按钮：收录读的是你眼前这一页，投递仍由你在页面里点（助手的点击走 agent:*，只用来浏览）
  /** 外壳的内置浏览器能做什么。经 sidecar 问一圈，证明反向调用这条路是通的 */
  'web:capabilities': { params: []; result: WebCapabilities };
  /** 自检用：在给定标签页上走一遍 snapshot / 填写读回 / 下拉选中 / 文件读回 */
  'web:check': { params: [tabId: string, opts: { file: string; probeUrl?: string | null }]; result: WebCheckReport };
  /** 自检用：在给定标签页上列可点元素、点一张合成卡片（或 target 指定的那个）、硬点一颗「立即沟通」看它被拦下 */
  'web:click-check': { params: [tabId: string, target: string | null]; result: WebClickCheck };
  /** 这一页是不是认得的岗位页；是的话池里有没有、投过没、冷却、当前分 */
  'web:context': { params: [url: string]; result: WebPageContext };
  /** 同上，但按标签页问：列表页右边嵌着详情时，地址里没有岗位 id，得读那一块自己的链接 */
  'web:context-tab': { params: [tabId: string]; result: WebPageContext };
  /** 读你眼前这一页的岗位详情 → 入库 → 打分。只读页面，不开新页，不点任何东西 */
  'web:ingest-current': { params: [tabId: string]; result: WebIngestResult };
  /** 把眼前这一页的结构存成文本（标签 / class / 短文本，不带正文），给开发者对着写选择器 */
  'web:outline': { params: [tabId: string]; result: WebOutlineResult };
  /**
   * 网申（plan S4.5）：读当前页上的表单，出一份给人看的计划 —— 照档案填的、要你确认的文字、留给你的。
   * 不写页面。jobHint 是左边选中的岗位：申请表那一页常认不出是哪个岗位
   */
  'form:plan': { params: [tabId: string, jobHint: string | null]; result: FormReview };
  /** 只填勾了的那几格；文字要你确认过的。表单变了就不填。不提交、不点任何按钮 */
  'form:fill': { params: [input: { planId: string; checked: string[]; texts: Record<string, string> }]; result: FormFillOutcome };

  // ── 采集助手（plan S5.6）：模型每一步从固定动作表里挑一个，外壳一步一调、画出来 ──
  /** 能用哪些站、默认的目标说明（由采集目标和打分口径拼出来） */
  'agent:setup': { params: []; result: AgentSetup };
  /** 开一轮。只建状态，不调模型、不开页 */
  'agent:start': { params: [goal: AgentGoal]; result: AgentRunView };
  /** 走一步：问模型挑一个动作、执行、记下来。和采集共用一把锁 */
  'agent:step': { params: [runId: string]; result: AgentRunView };
  /** 停下。已经收进来的留着 */
  'agent:stop': { params: [runId: string]; result: AgentRunView };
  /** 给公司名找招聘官网：开一轮（只建状态）。找到了不替人订阅，结果和「认一下」同一个形状 */
  'agent:find-site-start': { params: [company: string]; result: FindSiteView };
  /** 走一步。和采集共用一把锁 */
  'agent:find-site-step': { params: [runId: string]; result: FindSiteView };
  'agent:find-site-stop': { params: [runId: string]; result: FindSiteView };

  // ── 网申助手（2026-10-05）：按事先写好的资料填当前页的网申表。模型只说「这一格填哪条」，值由程序照原样写 ──
  /** 开一轮（只读一下页面、拼资料库，不调模型、不写页面）。jobHint 同 form:plan */
  'form-agent:start': { params: [input: { tabId: string; jobHint: string | null }]; result: FormAgentView };
  /** 走一步：问模型这一屏怎么填、执行、读回核对。不提交、不保存、不点下一步。和采集共用一把锁 */
  'form-agent:step': { params: [runId: string]; result: FormAgentView };
  /** 停下。填进去的照样存快照 */
  'form-agent:stop': { params: [runId: string]; result: FormAgentView };
  /** 自检用的合成表单（外壳装进内置浏览器） */
  'form-agent:fixtures': { params: []; result: FormFixtureView[] };
  /** 自检：拿合成资料在合成表单上跑完、和预期逐项比。真模型、真点击，不落快照 */
  'form-agent:check': { params: [input: { tabId: string; fixtureId: string; resumePath: string }]; result: FormCheckReport };

  // ── 自动投递（2026-10-05）：待投队列逐个进申请表、填写，按模式提交或等你审核；2026-10-13 起只挂在 BOSS 上的点「立即沟通」 ──
  /** 开一轮（不开页、不调模型）。review = 填完等你点提交；direct = 填完整了直接提交，有缺项退回审核 */
  'auto-apply:start': { params: [input: { mode: 'review' | 'direct' }]; result: AutoApplyView };
  /** 走一步：开详情页 / 点进申请表 / 填一屏 / 提交（BOSS 上是点「立即沟通」），一次一件。和采集共用一把锁 */
  'auto-apply:step': { params: [runId: string]; result: AutoApplyView };
  /**
   * 审核过的那一份：替你点提交。BOSS 上是点「立即沟通」、在聊天页写进你确认过的那句招呼语（greeting：侧栏里改过的；
   * 不传就是草稿原样）—— 审核后提交写进去就停、由你按「发送」，直接提交替你点「发送」
   */
  'auto-apply:confirm': { params: [runId: string, jobId: string, greeting?: string]; result: AutoApplyView };
  'auto-apply:skip': { params: [runId: string, jobId: string]; result: AutoApplyView };
  /** 「未确认」的那一份你在页面上看过、确实发出去了：按当时传的那一版记投递 */
  'auto-apply:mark-sent': { params: [runId: string, jobId: string]; result: AutoApplyView };
  /** 登录好了 / 看过验证页了，接着跑 */
  'auto-apply:resume': { params: [runId: string]; result: AutoApplyView };
  'auto-apply:stop': { params: [runId: string]; result: AutoApplyView };
  /** 最近一轮（外壳重画时取回） */
  'auto-apply:current': { params: []; result: AutoApplyView | null };
  /** 给一个岗位写一句招呼语（模型写、过闸门，没过用模板）。不开页、不发 */
  'greeting:draft': { params: [jobId: string]; result: GreetingDraft };
  /** 自检用（`--greet-check`）：在你点开的已有对话里写一句、读回、擦掉，不点「发送」 */
  'web:chat-check': { params: [tabId: string, text: string]; result: ChatWriteCheck };
}


/**
 * 反向契约：**sidecar 向宿主要的能力**。
 *
 * 领域逻辑跑在 sidecar 里，但有几件事它做不了 —— 弹一个文件对话框、把 HTML 排成
 * PDF、重启应用。这些是外壳的本行，不是 core 的。所以调用方向在这里反过来：
 * sidecar 发起，宿主实现。
 *
 * 这组能力是外壳可替换性的分界线。Electron 用 dialog / BrowserWindow.printToPDF
 * 实现过前六条，SwiftUI 外壳用 NSOpenPanel / WKWebView 实现同样这些，
 * 而 sidecar 里的 handler 一行都不用改。后六条是内置浏览器（2026-10-03）。
 */
export interface HostProtocol {
  /** 把 HTML 排成 PDF。Electron 用自带 Chromium，Swift 用 WKWebView 的分页打印 */
  'host:pdf': { params: [html: string, outPdf: string]; result: PdfResult };
  'host:pick-file': {
    params: [opts: { title?: string; extensions?: string[] }];
    result: string | null;
  };
  'host:pick-dir': { params: [opts: { title?: string; createDirectory?: boolean }]; result: string | null };
  /** 用系统默认程序打开。返回空串表示成功，非空是错误信息（照搬 shell.openPath 的约定） */
  'host:open-path': { params: [path: string]; result: string };
  /** 模态确认。返回按下的是第几个按钮，0 永远是取消 */
  'host:confirm': {
    params: [opts: { title: string; message: string; detail?: string; confirmLabel: string }];
    result: number;
  };
  /** 恢复备份之后重启。宿主自己决定怎么重启 */
  'host:relaunch': { params: []; result: void };

  // ── 内置浏览器（DESIGN §4.2 ⑤）──────────────────────────────
  //
  // 七条，平台中立：macOS 用 WKWebView，将来 Windows 用 WebView2。外壳只开页、
  // 跑 core 给的那段字、把结果交回来 —— 选择器、风控、入库全在 core。
  // 旁听网络不在这六条里：WebKit 没有那条通道，`web-capabilities` 如实报 netListen: false。

  /** 开一个标签页，等首屏加载完。background = 不抢焦点 */
  'host:web-open': { params: [url: string, opts: { background?: boolean; timeoutMs?: number }]; result: BridgeTab };
  'host:web-close': { params: [tabId: string]; result: void };
  'host:web-tabs': { params: []; result: BridgeTab[] };
  /**
   * 在**隔离世界**里执行一段 JS（macOS 是 `WKContentWorld.defaultClient`），返回可 JSON 化的值。
   * 隔离世界和页面共享 DOM、不共享 JS 全局 —— 页面看不见我们的变量，我们也不碰它的脚本
   */
  'host:web-eval': { params: [tabId: string, js: string]; result: unknown };
  /**
   * 把字节递给页面的文件框。`script` 是 core 的 `UPLOAD_BODY`（同一份 JS，两个平台共用），
   * 以 `ref, name, mime, base64` 为参数执行；返回文件框读回来的名字和大小
   */
  'host:web-upload': { params: [tabId: string, ref: string, file: WebUploadFile, script: string]; result: WebUploadReadBack };
  'host:web-capabilities': { params: []; result: WebCapabilities };
  /**
   * 在视口的这个点上点一下：往网页视图发真的鼠标事件（移入、按下、抬起），页面收到的是 `isTrusted` 的点击。
   * 点哪、能不能点全由 core 定（`web/click.ts`）—— 外壳不知道哪些字不能点，也不该知道。
   * 标签页必须正摆在窗口里：没摆出来的网页视图收不到鼠标事件
   */
  'host:web-click': { params: [tabId: string, point: WebClickPoint]; result: WebClickResult };
}

export type HostChannel = keyof HostProtocol;
export type HostParamsOf<C extends HostChannel> = HostProtocol[C]['params'];
export type HostResultOf<C extends HostChannel> = HostProtocol[C]['result'];

export const HOST_CHANNELS = [
  'host:pdf',
  'host:pick-file',
  'host:pick-dir',
  'host:open-path',
  'host:confirm',
  'host:relaunch',
  'host:web-open',
  'host:web-close',
  'host:web-tabs',
  'host:web-eval',
  'host:web-upload',
  'host:web-capabilities',
  'host:web-click',
] as const satisfies readonly HostChannel[];

/**
 * 只有外壳能接、sidecar 里没有的通道。
 *
 * 它们零领域逻辑：换主题、开外部链接、在访达里显示。搬进 sidecar 只会让它
 * 反手把每一次调用都转回来，白绕一圈。
 */
export type ShellOnlyChannel = (typeof SHELL_ONLY)[number];
/** sidecar 能实现的通道 —— 也就是除了纯外壳那几个之外的全部 */
export type SidecarChannel = Exclude<Channel, ShellOnlyChannel>;

export const SHELL_ONLY = [
  'app:theme',
  'shell:open',
  'shell:reveal',
  'dialog:pick-dir',
  'dialog:pick-file',
  'resume:open',
] as const satisfies readonly Channel[];

export type Channel = keyof IpcProtocol;
export type ParamsOf<C extends Channel> = IpcProtocol[C]['params'];
export type ResultOf<C extends Channel> = IpcProtocol[C]['result'];

/**
 * 不等回执的单向通道。它们由 `ipcMain.on` 接，不走 `handle()` ——
 * 录音每 100ms 一帧，往返确认只会白白增加延迟。
 */
/**
 * 不等回执的单向通道。
 *
 * 现在是空的：唯一用过它的是录音的 PCM 分片（每 100ms 一帧，逐帧等 ack
 * 毫无意义），而应用内录制已经去掉了（DESIGN §8.5）。表和两端的分支都留着 ——
 * 这条语义是传输层的一部分，不该因为暂时没人用就被拆掉再重写一遍。
 */
export const ONE_WAY = [] as const satisfies readonly Channel[];

/** 运行时要用的通道名清单（sidecar 注册、纪律测试都读它）。 */
export const CHANNELS = [
  'app:context',
  'app:theme',
  'apply:add-event',
  'apply:confirm-event',
  'apply:event-types',
  'apply:events',
  'apply:funnel',
  'apply:pipeline',
  'apply:preflight',
  'apply:provenance',
  'apply:record',
  'apply:reject-event',
  'apply:snapshot',
  'backup:create',
  'backup:pick',
  'backup:restore',
  'boss:copy',
  'claims:auto-edits',
  'claims:create',
  'claims:extract-resume',
  'claims:import-resume',
  'claims:list',
  'claims:review-auto-edit',
  'claims:revise-readiness',
  'claims:sections',
  'claims:set-boundary',
  'claims:set-details',
  'claims:set-level',
  'claims:set-status',
  'claims:set-wording',
  'claims:stats',
  'claims:undo',
  'dialog:pick-dir',
  'dialog:pick-file',
  'daily:accept',
  'daily:digest',
  'daily:get',
  'daily:quiz',
  'daily:save-digest',
  'drill:accept-expanded',
  'drill:add',
  'drill:board',
  'drill:claims',
  'drill:due',
  'drill:expand',
  'drill:grade',
  'drill:import-md',
  'drill:import-md-llm',
  'drill:parse-md-llm',
  'drill:pick-md',
  'facts:ensure',
  'facts:field-status',
  'facts:read',
  'facts:save-profile',
  'facts:save-rubric',
  'facts:sync',
  'guard:bless',
  'guard:list',
  'guard:unlock',
  'iv:absorb-session',
  'iv:absorb-turn',
  'iv:absorbed',
  'iv:add-turn',
  'iv:analyze',
  'iv:answer',
  'iv:mark-public',
  'iv:sessions',
  'iv:start',
  'iv:turns',
  'iv:unmark-public',
  'iv:writeup',
  'jobs:counts',
  'jobs:detail',
  'jobs:facets',
  'jobs:grouped',
  'jobs:ignore',
  'jobs:paste',
  'jobs:query',
  'jobs:review',
  'jobs:unignore',
  'jobs:delete',
  'jobs:manual-template',
  'jobs:parse-manual',
  'jobs:add-manual',
  'kb:asset',
  'kb:choose-folder',
  'kb:meta',
  'kb:open-file',
  'kb:overview',
  'kb:page',
  'kb:raw',
  'kb:reveal-folder',
  'mail:attach',
  'mail:forget',
  'mail:save',
  'mail:scan',
  'mail:status',
  'mock:plan',
  'mock:start',
  'mock:followup',
  'mock:reply',
  'mock:save-answer',
  'mock:warmup',
  'practice:attempt',
  'practice:board',
  'practice:history',
  'practice:queue',
  'practice:sources',
  'practice:source-rule',
  'practice:take-cards',
  'providers:gate',
  'providers:models',
  'providers:remove',
  'providers:save',
  'providers:test',
  'providers:use-local',
  'prep:create',
  'prep:for-job',
  'prep:get',
  'prep:latest',
  'prep:list',
  'prep:note',
  'queue:add',
  'queue:list',
  'queue:remove',
  'rec:delete-audio',
  'rec:engine',
  'rec:extract-turns',
  'rec:import-turns',
  'rec:import',
  'rec:install-engine',
  'rec:keep',
  'rec:link-job',
  'rec:list',
  'rec:redact',
  'rec:transcribe',
  'rec:transcript',
  'repomap:explain',
  'repomap:map',
  'repomap:map-preview',
  'repomap:open-map',
  'repomap:propose',
  'repomap:scan',
  'repomap:session',
  'repos:add-local',
  'repos:clone',
  'repos:gh-forget-token',
  'repos:gh-list',
  'repos:gh-save-token',
  'repos:gh-status',
  'repos:import-archive',
  'repos:list',
  'repos:remove',
  'repos:set',
  'repos:set-visibility',
  'resume:adopt',
  'resume:adopted-for',
  'resume:diff',
  'resume:generate',
  'resume:open',
  'resume:preview',
  'resume:screen',
  'resume:screens',
  'resume:unadopt',
  'resume:version-bullets',
  'resume:versions',
  'sched:add',
  'sched:cancel',
  'sched:for',
  'sched:history',
  'sched:ics',
  'sched:move',
  'sched:upcoming',
  'score:run',
  'settings:read',
  'shell:open',
  'shell:reveal',
  'sources:auto-tick',
  'sources:bridge',
  'sources:detect',
  'sources:collect',
  'sources:enable',
  'sources:health',
  'sources:list',
  'sources:remove',
  'sources:save',
  'sources:save-target',
  'sources:target',
  'tasks:cancel',
  'tasks:list',
  'templates:import-file',
  'templates:latex-probe',
  'templates:list',
  'templates:preview',
  'templates:remove',
  'today:get',
  'tracks:add-exercise',
  'tracks:add-point',
  'tracks:board',
  'tracks:design-md',
  'tracks:remove-custom',
  'tts:speak',
  'tts:stop',
  'tts:voices',
  'web:capabilities',
  'web:check',
  'web:click-check',
  'web:context',
  'web:context-tab',
  'web:ingest-current',
  'web:outline',
  'form:plan',
  'form:fill',
  'agent:setup',
  'agent:start',
  'agent:step',
  'agent:stop',
  'agent:find-site-start',
  'agent:find-site-step',
  'agent:find-site-stop',
  'form-agent:start',
  'form-agent:step',
  'form-agent:stop',
  'form-agent:fixtures',
  'form-agent:check',
  'auto-apply:start',
  'auto-apply:step',
  'auto-apply:confirm',
  'auto-apply:skip',
  'auto-apply:mark-sent',
  'auto-apply:resume',
  'auto-apply:stop',
  'auto-apply:current',
  'greeting:draft',
  'web:chat-check',
] as const satisfies readonly Channel[];
