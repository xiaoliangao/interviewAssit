import { contextBridge, ipcRenderer } from 'electron';
import type {
  BulletDiff, EventProposal, ExpandResult, MailAccountRow, MailScanResult, MailStatus,
  MdParseResult, MockPlan, ResumeVersionRow, ScheduleRevision, ScheduleRow, ScreenResult,
  ScreenRow, ScreenTrace, VersionBullet, VersionDiff,
} from '@assit/core';

// 渲染层只能 import type，拿不到实现。出题的形状由 core 定义，
// 这里原样透出去 —— 再抄一份迟早会和 core 分叉
export type {
  MockPlan, MockQuestion, ScheduleRow, ScheduleRevision,
  MailStatus, MailAccountRow, MailScanResult, EventProposal,
} from '@assit/core';

/**
 * 白名单式暴露。渲染进程拿不到 ipcRenderer 本身，只能调下面这几个方法。
 *
 * 这不是形式主义：岗位池里显示的 JD 是第三方写的文本，
 * 而其中一部分是针对 AI 的注入尝试（打分层已经见过）。
 * 把 Node 能力开给渲染进程没有任何收益。
 */
const invoke = async <T>(channel: string, ...args: unknown[]): Promise<T> => {
  const res = (await ipcRenderer.invoke(channel, ...args)) as
    | { ok: true; data: T }
    | { ok: false; error: string };
  if (!res.ok) throw new Error(res.error);
  return res.data;
};

const api = {
  context: () => invoke<AppContext>('app:context'),
  today: (threshold?: number) => invoke<TodaySummary>('today:get', threshold),
  jobs: (filter: JobFilter) => invoke<JobRow[]>('jobs:query', filter),
  jobDetail: (jobId: string) => invoke<JobDetail | null>('jobs:detail', jobId),
  facets: () => invoke<Facets>('jobs:facets'),
  jobsGrouped: (filter: JobFilter) => invoke<ChannelGroup[]>('jobs:grouped', filter),
  ignore: (jobId: string, reason: string, score: number | null) =>
    invoke<boolean>('jobs:ignore', jobId, reason, score),
  unignore: (jobId: string) => invoke<boolean>('jobs:unignore', jobId),
  sources: () => invoke<SourceHealth[]>('sources:health'),
  collect: (sourceId?: string) => invoke<SourceRunResult[]>('sources:collect', sourceId),
  score: (force?: boolean) => invoke<{ count: number; rubricVersion: string }>('score:run', force),
  // 面试录音。chunk 用 send 不用 invoke —— 每 100ms 一帧，不需要往返确认
  recStart: (input: { label: string; jobId?: string | null; sources?: string }) =>
    invoke<RecordingHandle>('rec:start', input),
  recChunk: (id: string, pcm: ArrayBuffer) => ipcRenderer.send('rec:chunk', id, pcm),
  recStop: (id: string) => invoke<StoppedRecording>('rec:stop', id),
  recLive: () => invoke<RecordingHandle[]>('rec:live'),
  recList: () => invoke<RecordingRow[]>('rec:list'),
  recKeep: (id: string, keep: boolean) => invoke<boolean>('rec:keep', id, keep),
  recLinkJob: (id: string, jobId: string | null) => invoke<boolean>('rec:link-job', id, jobId),
  recDeleteAudio: (id: string) => invoke<boolean>('rec:delete-audio', id),

  // 投递管线
  applyPreflight: (postingId: string) => invoke<Preflight>('apply:preflight', postingId),
  applyPipeline: () => invoke<PipelineRow[]>('apply:pipeline'),
  applyFunnel: (dim: 'score' | 'channel' | 'role' | 'version') => invoke<FunnelBucket[]>('apply:funnel', dim),
  applySnapshot: (id: string) => invoke<AppSnapshot>('apply:snapshot', id),
  applyRecord: (input: { postingId: string; channel: string; resumePath: string; greeting?: string; overrideCooldown?: boolean; resumeVersionId?: string }) =>
    invoke<{ id: string; snapshots: { kind: string; sha256: string }[] }>('apply:record', input),

  // 投递之后：时间线、手工补事件、确认／驳回提议。
  // 注意 addEvent 没有 source 参数 —— 来源由主进程按代码路径决定（见 ipc.ts）
  applyEvents: (id: string) => invoke<TimelineEntry[]>('apply:events', id),
  applyEventTypes: () => invoke<string[]>('apply:event-types'),
  applyAddEvent: (input: { applicationId: string; type: string; occurredAt?: string; detail?: string }) =>
    invoke<boolean>('apply:add-event', input),
  applyConfirmEvent: (eventId: number) =>
    invoke<{ applicationId: string; type: string }>('apply:confirm-event', eventId),
  applyRejectEvent: (eventId: number) => invoke<boolean>('apply:reject-event', eventId),
  applyProvenance: (id: string) => invoke<ApplicationProvenance>('apply:provenance', id),

  // 面试排期。本地排期是真源，.ics 是导出物
  schedFor: (applicationId: string) => invoke<ScheduleRow[]>('sched:for', applicationId),
  schedUpcoming: (days?: number) => invoke<ScheduleRow[]>('sched:upcoming', days),
  schedHistory: (id: string) => invoke<ScheduleRevision[]>('sched:history', id),
  schedAdd: (input: {
    applicationId: string; round: string; startAt: string;
    durationMin?: number; location?: string; note?: string; sourceEventId?: number | null;
  }) => invoke<ScheduleRow>('sched:add', input),
  schedMove: (id: string, startAt: string, reason?: string) =>
    invoke<ScheduleRow>('sched:move', id, startAt, reason),
  schedCancel: (id: string, reason?: string) => invoke<ScheduleRow>('sched:cancel', id, reason),
  schedIcs: (id: string) => invoke<{ file: string; opened: boolean }>('sched:ics', id),

  // 邮箱。只读扫信，密码只进钥匙串 —— 这一层拿不到也不回传
  mailStatus: () => invoke<MailStatus>('mail:status'),
  mailSave: (input: {
    user: string; host: string; port?: number; secure?: boolean; mailbox?: string; password?: string;
  }) => invoke<MailAccountRow>('mail:save', input),
  mailForget: () => invoke<boolean>('mail:forget'),
  mailScan: (days?: number) => invoke<MailScanResult>('mail:scan', days),
  mailAttach: (proposal: EventProposal, applicationId: string) =>
    invoke<boolean>('mail:attach', proposal, applicationId),

  // 待投队列
  queueList: () => invoke<QueuedJob[]>('queue:list'),
  queueAdd: (jobId: string, note?: string) => invoke<boolean>('queue:add', jobId, note),
  queueRemove: (jobId: string) => invoke<boolean>('queue:remove', jobId),

  // 模拟面试。出题是确定性的 —— 每道题都能说出它为什么被问到
  mockPlan: (input: { jobId?: string | null; resumeVersionId?: string | null; rounds?: number }) =>
    invoke<MockPlan>('mock:plan', input),
  mockStart: (input: { jobId?: string | null; resumeVersionId?: string | null; rounds?: number }) =>
    invoke<{ sessionId: string; plan: MockPlan }>('mock:start', input),
  // 面试官念题。只有本机语音：题面里带着你简历上的内容
  ttsVoices: () => invoke<{ available: boolean; voices: { id: string; label: string }[] }>('tts:voices'),
  ttsSpeak: (text: string, voice?: string | null) => invoke<boolean>('tts:speak', text, voice),
  ttsStop: () => invoke<boolean>('tts:stop'),

  // 题库与复习
  drillDue: (limit?: number) => invoke<DueQuestion[]>('drill:due', limit),
  drillBoard: () => invoke<DrillBoard>('drill:board'),
  drillGrade: (id: string, grade: number) =>
    invoke<{ dueInDays: number; nextReviewAt: string }>('drill:grade', id, grade),
  drillClaims: () => invoke<ClaimDrillStat[]>('drill:claims'),
  // 题库扩展。产出是提案，要点「收进来」才入库
  drillExpand: (input: {
    seeking: '实习' | '校招' | '社招';
    difficulty: 'easy' | 'medium' | 'hard';
    topic?: string;
    kind?: string;
    max?: number;
  }) => invoke<ExpandResult>('drill:expand', input),
  // Markdown 导入。路径不经过这一层：文件从主进程的原生对话框选，也留在那边
  drillPickMd: () => invoke<MdParseResult | null>('drill:pick-md'),
  drillImportMd: (input: { lines?: number[]; kind?: string; fromRealInterview?: boolean }) =>
    invoke<{ added: number; skippedDuplicates: number; sourceRef: string }>('drill:import-md', input),
  tracksDesignMd: (input: { id: string; label: string; stackTerms?: string[] }) =>
    invoke<{
      id: string; label: string; stages: number; file: string;
      provider: string; readings: number; dropped: { reason: string; text: string }[];
    }>('tracks:design-md', input),
  tracksRemoveCustom: (id: string) => invoke<boolean>('tracks:remove-custom', id),
  drillAcceptExpanded: (input: {
    content: string;
    fromId: string;
    seeking: '实习' | '校招' | '社招';
    difficulty: 'easy' | 'medium' | 'hard';
  }) => invoke<{ id: string; created: boolean }>('drill:accept-expanded', input),

  // 面试复盘
  ivSessions: () => invoke<SessionRow[]>('iv:sessions'),
  // 面经 → 练习：把这一场的题收进复习队列
  ivAbsorbTurn: (turnId: string, answerStandard?: string) =>
    invoke<{ id: string; created: boolean; sourceRef: string }>('iv:absorb-turn', turnId, answerStandard),
  ivAbsorbSession: (sessionId: string) =>
    invoke<{
      absorbed: { turnId: string; questionId: string; sourceRef: string }[];
      skipped: { turnId: string; why: string }[];
    }>('iv:absorb-session', sessionId),
  ivAbsorbed: (sessionId: string) =>
    invoke<{ turnId: string; questionId: string | null }[]>('iv:absorbed', sessionId),
  ivStart: (input: { kind: string; label: string; jobId?: string | null; recordingId?: string | null }) =>
    invoke<string>('iv:start', input),
  ivTurns: (sessionId: string) => invoke<TurnRow[]>('iv:turns', sessionId),
  ivAddTurn: (input: { sessionId: string; question: string; claimId?: string | null }) =>
    invoke<string>('iv:add-turn', input),
  ivAnswer: (input: { turnId: string; answer: string; verdict: string }) =>
    invoke<ReverseEdgeEffect[]>('iv:answer', input),
  ivAnalyze: (sessionId: string, redo: boolean) =>
    invoke<{ analyzed: string[]; skipped: { turnId: string; reason: string }[] }>('iv:analyze', sessionId, redo),
  ivMarkPublic: (turnId: string) => invoke<string>('iv:mark-public', turnId),
  ivUnmarkPublic: (turnId: string) => invoke<boolean>('iv:unmark-public', turnId),
  ivWriteup: (sessionId: string, publicOnly: boolean) =>
    invoke<SavedWriteup>('iv:writeup', sessionId, publicOnly),

  // 平台闸门
  guardList: () => invoke<GuardRow[]>('guard:list'),
  guardBless: (platform: string, note: string) =>
    invoke<{ clearedAt: string | null }>('guard:bless', platform, note),
  guardUnlock: (platform: string) => invoke<boolean>('guard:unlock', platform),

  // 专项练习（八股 / 算法）
  practiceBoard: (kind: QuestionKind) => invoke<PracticeBoard>('practice:board', kind),
  practiceQueue: (q: PracticeQuery) => invoke<PracticeItem[]>('practice:queue', q),
  practiceAttempt: (input: { questionId: string; grade: number; seconds?: number | null; note?: string }) =>
    invoke<AttemptResult>('practice:attempt', input),
  practiceHistory: (questionId: string) => invoke<AttemptRow[]>('practice:history', questionId),

  // 事实库
  factsRead: () => invoke<FactsView>('facts:read'),
  factsSaveProfile: (d: ProfileDraft) => invoke<SaveResult>('facts:save-profile', d),
  factsSaveRubric: (d: RubricDraft) => invoke<SaveResult>('facts:save-rubric', d),
  factsSync: () => invoke<SyncReport>('facts:sync'),
  factsFieldStatus: (key: string, status: 'pending' | 'filled' | 'ignored') =>
    invoke<boolean>('facts:field-status', key, status),
  settings: () => invoke<SettingsView>('settings:read'),
  // key 只往里走不往外走：save 传进去，读回来的永远只有 hasKey / keyHint。
  providerSave: (p: ProviderView, key: string | null) => invoke<boolean>('providers:save', p, key),
  providerRemove: (id: string) => invoke<boolean>('providers:remove', id),
  providerTest: (p: ProviderView) => invoke<ConnectionTest>('providers:test', p),
  providerModels: (p: ProviderView) => invoke<{ models: string[]; note: string }>('providers:models', p),
  factsEnsure: (which: string[]) => invoke<{ created: number }>('facts:ensure', which),
  // 深浅主题。窗口边框和原生滚动条归 Chromium 管，不告诉它的话深色界面配一圈白边。
  setTheme: (choice: 'system' | 'light' | 'dark') => invoke<boolean>('app:theme', choice),
  // 生成简历。PDF 由主进程用 Electron 自带的 Chromium 出，不依赖系统 Chrome。
  resumeGenerate: (input: {
    jobId?: string; jdText?: string; targetRole?: string;
    mode?: 'draft' | 'final'; rewrite?: boolean; max?: number; template?: string;
  }) => invoke<ResumeResult>('resume:generate', input),
  // 简历模板：十套内置 + 自己导入的
  templatesList: () => invoke<ResumeTemplate[]>('templates:list'),
  templatesLatexProbe: () => invoke<LatexProbe>('templates:latex-probe'),
  // 选文件 + 读 + 导入一步完成。渲染层不经手路径，也就没有「读任意文件」这条通道
  templatesImportFile: (engine: 'html' | 'latex') =>
    invoke<ResumeTemplate | null>('templates:import-file', engine),
  templatesRemove: (id: string) => invoke<boolean>('templates:remove', id),
  resumeVersions: (jobId?: string) => invoke<ResumeVersionRow[]>('resume:versions', jobId),
  resumeVersionBullets: (id: string) => invoke<VersionBullet[]>('resume:version-bullets', id),
  resumeAdoptedFor: (jobId: string) => invoke<ResumeVersionRow | null>('resume:adopted-for', jobId),
  resumeAdopt: (id: string) => invoke<ResumeVersionRow>('resume:adopt', id),
  resumeUnadopt: (id: string) => invoke<ResumeVersionRow>('resume:unadopt', id),
  resumeDiff: (a: string, b: string) => invoke<VersionDiff>('resume:diff', a, b),
  // 简历初筛：这一版简历 × 这份 JD。和岗位分数是两个问题
  resumeScreen: (versionId: string, skeletonOnly?: boolean) =>
    invoke<ScreenResult>('resume:screen', versionId, skeletonOnly),
  resumeScreens: (versionId: string) => invoke<ScreenRow[]>('resume:screens', versionId),
  /** 生成好的简历 HTML，界面内预览用。只读得到生成目录里的文件 */
  resumePreview: (htmlPath: string) => invoke<string>('resume:preview', htmlPath),
  resumeOpen: (file: string) => invoke<boolean>('resume:open', file),
  // 主张确认工作台。没有改责任等级的通道 —— 那条边只能由面试结果走。
  claimsList: () => invoke<ClaimRow[]>('claims:list'),
  claimsStats: () => invoke<ClaimStats>('claims:stats'),
  claimsSetStatus: (id: string, status: string, note?: string) =>
    invoke<ClaimFieldChange | null>('claims:set-status', id, status, note),
  claimsSetWording: (id: string, wording: string) =>
    invoke<ClaimFieldChange | null>('claims:set-wording', id, wording),
  claimsUndo: (eventId: number, note?: string) =>
    invoke<ClaimFieldChange | null>('claims:undo', eventId, note),
  // 代码仓库。单独一条通道 —— 算归因要读整部 git log，不能挂在 facts:read 上。
  reposList: () => invoke<RepoStatus[]>('repos:list'),
  tasksCancel: (kind: string) => invoke<boolean>('tasks:cancel', kind),
  reposGhStatus: () => invoke<GhStatus>('repos:gh-status'),
  // 只收不发：没有任何一条通道能把 token 读回渲染层
  reposGhSaveToken: (token: string) => invoke<{ login: string }>('repos:gh-save-token', token),
  reposGhForgetToken: () => invoke<boolean>('repos:gh-forget-token'),
  reposGhList: () => invoke<GhRepo[]>('repos:gh-list'),
  reposImportArchive: (input: { file: string; name?: string; visibility?: string }) =>
    invoke<{ fullName: string; files: number; bytes: number }>('repos:import-archive', input),
  reposAddLocal: (input: { localPath: string; visibility?: string; authors?: string[] }) =>
    invoke<{ full_name: string }>('repos:add-local', input),
  reposClone: (input: { ref: string; visibility?: string; authors?: string[] }) =>
    invoke<{ fullName: string; localPath: string; via: string; alreadyThere: boolean }>('repos:clone', input),
  reposSet: (fullName: string, patch: Record<string, unknown>) =>
    invoke<{ full_name: string }>('repos:set', fullName, patch),
  reposRemove: (fullName: string) => invoke<boolean>('repos:remove', fullName),
  // 项目解析。三步分开：扫描不调模型，解读一次一个模块（界面要看得见进度），
  // 最后才落成候选主张 —— 中途取消过，已经解读完的那些照样能用。
  repomapScan: (fullName: string, opts?: { minShare?: number; minCommits?: number; maxCommits?: number }) =>
    invoke<ScanView>('repomap:scan', fullName, opts),
  repomapSession: (fullName: string) => invoke<RepoSession | null>('repomap:session', fullName),
  repomapExplain: (fullName: string, modulePath: string, maxFiles?: number) =>
    invoke<ExplainRow>('repomap:explain', fullName, modulePath, maxFiles),
  repomapPropose: (fullName: string, force?: boolean) =>
    invoke<ProposeView>('repomap:propose', fullName, force),
  // 代码地图。先 preview 看清要发什么，再决定发不发。
  repomapMapPreview: (fullName: string) => invoke<MapPreview>('repomap:map-preview', fullName),
  repomapMap: (fullName: string, skeletonOnly?: boolean) =>
    invoke<MapView>('repomap:map', fullName, skeletonOnly),
  // 只传仓库名，不传路径 —— 这个通道打不开别的文件
  repomapOpenMap: (fullName: string) => invoke<boolean>('repomap:open-map', fullName),
  pickDir: (opts?: { title?: string }) => invoke<string | null>('dialog:pick-dir', opts ?? {}),

  // 备份与恢复（plan S0.1）。路径一律不经过这一层：目录从主进程的原生
  // 对话框来，也留在主进程里。
  backupCreate: (opts?: { withAudio?: boolean }) =>
    invoke<{
      dest: string;
      fileCount: number;
      bytes: number;
      counts: Record<string, number>;
      excluded: { what: string; why: string }[];
    } | null>('backup:create', opts ?? {}),
  backupPick: () =>
    invoke<{
      dir: string;
      ok: boolean;
      createdAt: string;
      counts: Record<string, number>;
      fileCount: number;
      schemaHead: string | null;
      missing: string[];
      corrupt: string[];
      extra: number;
    } | null>('backup:pick'),
  backupRestore: () =>
    invoke<{ movedAside: string | null; invalidated: string[] } | null>('backup:restore'),
  // 技术学习路线
  tracksBoard: () => invoke<TrackView[]>('tracks:board'),
  tracksAddExercise: (trackId: string, stageId: string, exerciseId: string) =>
    invoke<{ id: string; created: boolean }>('tracks:add-exercise', trackId, stageId, exerciseId),
  tracksAddPoint: (trackId: string, stageId: string, index: number) =>
    invoke<{ id: string; created: boolean }>('tracks:add-point', trackId, stageId, index),
  pasteJob: (input: { jdText: string; url?: string; company?: string; title?: string; city?: string; salaryRaw?: string }) =>
    invoke<{ outcome: string; jobId: string; postingId: string }>('jobs:paste', input),
  pickFile: (opts?: { title?: string; extensions?: string[] }) =>
    invoke<string | null>('dialog:pick-file', opts ?? {}),
  drillAdd: (input: {
    content: string; topic?: string; sourceType: string; sourceRef: string;
    kind?: QuestionKind; difficulty?: 'easy' | 'medium' | 'hard' | null; url?: string | null;
  }) => invoke<{ id: string; created: boolean; upgraded: boolean }>('drill:add', input),

  openExternal: (url: string) => invoke<boolean>('shell:open', url),
  reveal: (p: string) => invoke<boolean>('shell:reveal', p),
};

contextBridge.exposeInMainWorld('assit', api);

export type AssitApi = typeof api;

// ── 渲染进程要用的类型。刻意在这里重声明而不是 import @assit/core：
//    preload 打包进的是渲染侧，不该把领域包整个拖进来。
export interface AppContext {
  dataDir: string;
  dbPath: string;
  rubricFile: string | null;
  rubricVersion: string | null;
  rubricError: string | null;
  profileVersion: string;
  factsOk: boolean;
  factsErrors: number;
  claimCount: number;
  sourceCount: number;
}

export interface JobRow {
  jobId: string;
  company: string;
  title: string;
  city: string | null;
  salaryRaw: string | null;
  roleFamily: string | null;
  finalScore: number | null;
  rawScore: number | null;
  coverage: number | null;
  hardGaps: string[];
  caps: string[];
  cappedBy: string | null;
  unknownDims: string[];
  injectionFlags: string[];
  platforms: string[];
  urls: string[];
  firstSeenAt: string;
  lastSeenAt: string | null;
  jdVersions: number;
  ignoredReason: string | null;
  applied: boolean;
}

export interface Component {
  score: number;
  max_score: number;
  evidence: string;
  jd_quote: string | null;
  suspicious?: boolean;
}

export interface ScoreTrace {
  rubric_version: string;
  profile_version: string;
  components: Record<string, Component>;
  unknown_dims: string[];
  /** 「对你不适用」的维度，和「岗位没披露」分开显示。老的分数没有这一栏 */
  na_dims?: string[];
  /** 这次用的招聘类型档，以及权重是不是分档的 */
  seeking?: string;
  tiered_weights?: boolean;
  gates: { key: string; status: 'pass' | 'fail' | 'unknown'; detail: string; jd_quote: string | null }[];
  hard_gaps: string[];
  caps: string[];
  capped_by: string | null;
  raw_score: number;
  final_score: number;
  coverage: number;
  injection_flags: string[];
}

export interface JobDetail extends JobRow {
  postingId: string | null;
  applyChannel: string | null;
  trace: ScoreTrace | null;
  attrs: Record<string, { value: unknown; confidence: string; source: string | null } | unknown>;
  jdText: string | null;
  jdSha256: string | null;
  postings: {
    platform: string;
    url: string | null;
    collectedAt: string;
    collectedBy: string | null;
    jdVersions: number;
  }[];
}

export interface JobFilter {
  minScore?: number;
  minCoverage?: number;
  roleFamilies?: string[];
  platforms?: string[];
  search?: string;
  includeIgnored?: boolean;
  hideHardGaps?: boolean;
  limit?: number;
  offset?: number;
}

export interface Facets {
  roleFamilies: string[];
  platforms: string[];
  cities: string[];
}

export interface SourceHealth {
  sourceId: string;
  platform: string;
  lastRunAt: string | null;
  lastOkAt: string | null;
  consecutiveFailures: number;
  lastError: string | null;
  totalJobs: number;
}

export interface SourceRunResult {
  sourceId: string;
  platform: string;
  ok: boolean;
  fetched: number;
  ingested: number;
  newJobs: number;
  rejected: { reason: string; sample?: string }[];
  error?: string;
  durationMs: number;
}

export interface RecordingHandle {
  id: string;
  file: string;
  startedAt: string;
  format: { sampleRate: number; channels: number; bitsPerSample: number };
}

export interface StoppedRecording {
  id: string;
  sha256: string;
  file: string;
  bytes: number;
  durationSec: number;
  deduped: boolean;
}

export interface RecordingRow {
  id: string;
  jobId: string | null;
  label: string;
  status: string;
  sources: string;
  consentConfirmedAt: string;
  startedAt: string;
  stoppedAt: string | null;
  durationSec: number;
  bytes: number;
  sha256: string | null;
  file: string | null;
  purgeAfter: string | null;
  keep: boolean;
  hasTranscript: boolean;
  note: string | null;
  error: string | null;
  fileExists: boolean;
}

export interface Preflight {
  jobId: string;
  postingId: string;
  company: string;
  companyId: string;
  title: string;
  roleFamily: string;
  applicationKey: string;
  alreadyApplied: { id: string; sentAt: string } | null;
  cooldown: { blocked: boolean; reason: string; daysAgo?: number };
  scoreId: string | null;
  finalScore: number | null;
  jdSha256: string | null;
}

export interface PipelineRow {
  id: string;
  company: string;
  title: string;
  channel: string;
  sentAt: string;
  status: string;
  finalScore: number | null;
  daysSince: number;
  lastEvent: { type: string; at: string; confirmed: boolean } | null;
  unconfirmedEvents: number;
}

export interface FunnelBucket {
  key: string;
  label: string;
  sent: number;
  replied: number;
  interviewed: number;
  offered: number;
  replyRate: number | null;
}

export interface TimelineEntry {
  id: number;
  type: string;
  source: string;
  sourceLabel: string;
  /** 有外部旁证（邮件／平台回执），还是你自己记的 */
  externalEvidence: boolean;
  confirmed: boolean;
  rejectedAt: string | null;
  occurredAt: string;
  recordedAt: string;
  detail: string | null;
  evidenceRef: string | null;
  /** 归约之后这条是不是当前状态的那一条 */
  isCurrent: boolean;
}

export interface ApplicationProvenance {
  approval: {
    id: string;
    actor: string;
    gesture: string;
    postingId: string;
    resumeSha256: string | null;
    jdSha256: string | null;
    greetingSha256: string | null;
    resumeVersionId: string | null;
    approvedAt: string;
    note: string | null;
    usedBy: string | null;
  } | null;
  materialsMatch: boolean | null;
  mismatch: string[];
}

export interface QueuedJob {
  jobId: string;
  company: string;
  title: string;
  city: string | null;
  score: number | null;
  note: string | null;
  queuedAt: string;
  applied: boolean;
}

export interface AppSnapshot {
  hasResume: boolean;
  resumeBytes: number;
  jd: string | null;
  greeting: string | null;
  forms: { domain: string; url: string | null; data: unknown }[];
}

export interface DueQuestion {
  id: string;
  content: string;
  topic: string | null;
  sourceType: string;
  sourceRef: string;
  credibility: 'verified' | 'secondhand' | 'unverified';
  claimId: string | null;
  answerStandard: string | null;
  answerMine: string | null;
  origin: string | null;
  repetitions: number;
  nextReviewAt: string;
}

export interface DrillBoard {
  total: number;
  dueNow: number;
  byTopic: { topic: string; total: number; due: number }[];
  byCredibility: Record<string, number>;
  weakest: { id: string; content: string; origin: string | null; lastGrade: number | null }[];
  todayGraded: number;
}

export interface ClaimDrillStat {
  claimId: string;
  fact: string;
  level: string;
  status: string;
  asked: number;
  solid: number;
  failed: number;
  lastAsked: string | null;
}

export interface ProfileDraft {
  fields: Record<string, string>;
  records: {
    education: Record<string, any>[];
    employment: Record<string, any>[];
    certificate: Record<string, any>[];
    language: Record<string, any>[];
    award: Record<string, any>[];
  };
  preferences: Record<string, any>;
}

export interface RubricDraft {
  /** 职业方向。决定职能选项、技能清单、证据来源。当前只实现了 'swe' */
  domain?: string;
  /** 实习 / 校招 / 社招。改的是打分口径，不是标签 */
  seeking?: '实习' | '校招' | '社招';
  degree?: string;
  exp_years?: number;
  cities?: string[];
  accept_remote?: boolean;
  salary_floor_yuan?: number;
  salary_target_yuan?: number;
  stack?: string[];
  target_roles?: string[];
  acceptable_schedules?: string[];
}

export interface SaveResult {
  file: string;
  issues: { path: string; message: string }[];
}

export interface Finding {
  severity: 'error' | 'warn' | 'info';
  file: string;
  where?: string;
  message: string;
  hint?: string;
}

export interface SyncReport {
  profileFields: number;
  profileRecords: number;
  claimsInserted: number;
  claimsUpdated: number;
  claimsUnchanged: number;
  events: number;
  repos: number;
}

export interface FactsView {
  profile: ProfileDraft;
  profileFile: string;
  fieldRequests: FieldRequest[];
  rubric: RubricDraft;
  rubricFile: string | null;
  findings: Finding[];
  /** 当前职业域。职能、技能清单、有哪些证据来源都从它来 */
  domain: DomainView;
  /** 已实现的职业域。当前只有计算机一个 */
  domains: { id: string; name: string; note: string }[];
  /** 可勾选的技能清单。和 JD 解析用的是同一份词表 */
  stackCatalog: { label: string; items: string[] }[];
  /** 职能：显示中文，存英文 */
  roleChoices: { value: string; label: string }[];
  provinces: { name: string; cities: string[] }[];
}

export interface DomainView {
  id: string;
  name: string;
  note: string;
  roles: { value: string; label: string }[];
  roleLabels: Record<string, string>;
  skillGroups: { label: string; items: string[] }[];
  /** 技能那一栏在界面上叫什么。「技术栈」对设计师说不通 */
  skillLabel: string;
  /** 这个域能拿出什么样的证据。codeRepos=false 时整个仓库入口不出现 */
  evidence: { codeRepos: boolean; portfolio: boolean; publications: boolean };
  questionKinds: { value: string; label: string; note: string }[];
}

export interface ResumeBullet {
  claimId: string;
  section: string;
  text: string;
  score: number;
  matched: string[];
  rewritten: boolean;
}

export interface ResumeResult {
  resumeVersionId: string;
  /** 实际用上的模板。可能和请求的不同 —— LaTeX 引擎缺失时会退回 HTML 排版 */
  templateUsed: string;
  /** 退回了为什么。选了 LaTeX 却拿到 HTML 排版，人得知道原因 */
  templateNote?: string;
  bullets: ResumeBullet[];
  violations: { kind: string; claimId?: string; message: string; detail?: string }[];
  htmlPath: string;
  pdfPath?: string;
  mappingPath: string;
  jdSha256: string;
  resumeSha256?: string;
  pdfError?: string;
  rewriteSkipped: { claimId: string; reason: string }[];
  droppedMetrics: { claimId: string; names: string[] }[];
  jobId: string | null;
  company: string | null;
  title: string | null;
}

export interface ResumeTemplate {
  id: string;
  name: string;
  /** 一句话说清它适合谁 */
  note: string;
  engine: 'html' | 'latex';
  /** 参考了谁的版式。没参考别人就是 null */
  credit: { source: string; url: string; license: string } | null;
  custom?: boolean;
}

/** 本机有没有 LaTeX 引擎。没有不是错误 —— HTML 那五套照常能用 */
export interface LatexProbe {
  engine: { cmd: string; kind: string; version: string } | null;
  reason: string | null;
  /** 照着做就能装上的命令 */
  install: string[];
}

/**
 * 版本相关的三个类型直接从 core 引进来，不在这里再抄一份。
 *
 * 这一层其余的接口是手抄的结构，那是历史。抄一份的代价很具体：
 * core 那边给版本加了「失效理由」，抄出来的这份不会报错，只会让界面
 * 永远显示不出那一栏。`import type` 编译后整个消失，渲染层依旧只看得到类型。
 */
export type {
  ResumeVersionRow, VersionBullet, VersionDiff, BulletDiff, ExpandResult,
  ScreenResult, ScreenRow, ScreenTrace, MdParseResult,
};

export interface ClaimEventRow {
  id: number;
  field: string;
  from: string | null;
  to: string | null;
  source: string;
  note: string | null;
  occurredAt: string;
}

export interface ClaimRow {
  id: string;
  sourceFact: string;
  wording: string | null;
  level: string;
  status: string;
  boundary: string;
  visibility: string;
  lastVerified: string | null;
  tags: string[];
  riskNotes: string | null;
  evidence: {
    repo: string | null;
    modules: string[];
    prs: string[];
    commits: string[];
    filesTouched: string[];
    authorShare: number | null;
  } | null;
  details: { key: string; label: string; value: string | null }[];
  pendingMetrics: string[];
  sourcePath: string | null;
  events: ClaimEventRow[];
}

export interface ClaimStats {
  total: number;
  byStatus: Record<string, number>;
  usable: number;
  withEvidence: number;
  noDetails: number;
}

export interface ClaimFieldChange {
  claimId: string;
  field: string;
  from: string;
  to: string;
  file: string;
}

export interface ReadingRef {
  site: string;
  title: string;
  url: string;
}

export interface TrackExercise {
  id: string;
  task: string;
  /** 做完之后该能答上来的追问。这才是练习的目的 */
  checks: string[];
  difficulty: 'easy' | 'medium' | 'hard';
}

export interface TrackStageView {
  stageId: string;
  title: string;
  topic: string;
  points: number;
  pointList: string[];
  reading: ReadingRef[];
  exercises: number;
  exerciseList: TrackExercise[];
  inLibrary: number;
  coding: number;
  due: number;
  weak: number;
  addedExercises: string[];
}

export interface TrackView {
  id: string;
  label: string;
  note: string;
  /** 是不是你在求职意向里勾过的技术栈 */
  mine: boolean;
  /** 自定义路线（从你的 md 设计出来的），内置的删不掉 */
  custom: boolean;
  inLibrary: number;
  due: number;
  stages: TrackStageView[];
}

export interface GhRepo {
  fullName: string;
  description: string | null;
  isPrivate: boolean;
  language: string | null;
  updatedAt: string;
  url: string;
  imported?: boolean;
}

/** GitHub 接入的现状。不含 token 本身，只说有没有 */
export interface GhStatus {
  /** gh（凭据不经我们的手）/ pat（存钥匙串）/ anonymous（只列公开）/ none */
  tier: 'gh' | 'pat' | 'anonymous' | 'none';
  available: boolean;
  login: string | null;
  /** 这一档看得到私有仓库吗。界面必须说出来 */
  canSeePrivate: boolean;
  reason: string | null;
  keychain: 'macos-security' | 'libsecret' | 'none';
  hasToken: boolean;
  /** 匿名档剩余调用次数（GitHub 匿名限 60/小时） */
  rateRemaining: number | null;
}

export interface RepoStatus {
  full_name: string;
  local_path: string;
  visibility: 'public' | 'private' | 'nda';
  /** git（能归因）还是 archive（上传的压缩包，只能出结构） */
  source: 'git' | 'archive';
  authors: string[];
  since: string | null;
  exists: boolean;
  isGit: boolean;
  head: string | null;
  identities: { identity: string; commits: number }[];
  /** 按当前 authors 命中多少提交。0 是最重要的那个信号 */
  myCommits: number;
  totalCommits: number;
}

/** 解读走哪条路。在人点下去之前就要知道 —— 私有代码被挡下不是故障，但也不该是个惊喜。 */
export interface RoutePreview {
  ok: boolean;
  provider: string | null;
  model: string | null;
  kind: string | null;
  reason: string | null;
  /** 被隐私规则挡的。决定提示该说「装个本地模型」还是「去填 key」 */
  privacy: boolean;
}

export interface ModuleRow {
  path: string;
  fileCount: number;
  testFileCount: number;
  languages: string[];
  myCommits: number;
  myAdded: number;
  myDeleted: number;
  /** 归因不可用时是 null，不是 0：0 的意思是「你一行都没写」 */
  myShare: number | null;
  totalCommits: number;
  otherAuthors: number;
  dependsOn: string[];
  dependedBy: string[];
  firstTouch: string | null;
  lastTouch: string | null;
  touchedByMe: boolean;
  proposable: boolean;
  topCommits: { sha: string; date: string; subject: string }[];
  topFiles: string[];
  explained: boolean;
}

export interface ScanView {
  fullName: string;
  localPath: string;
  visibility: string;
  source: string;
  attribution: 'git' | 'unavailable';
  files: number;
  moduleCount: number;
  myCommits: number;
  totalCommits: number;
  headSha: string | null;
  diagnostics: string[];
  modules: ModuleRow[];
  route: RoutePreview;
  scannedAt: string;
}

export interface ExplainRow {
  modulePath: string;
  role: string | null;
  dataFlow: string | null;
  tech: { name: string; why: string; evidence: string[] }[];
  claims: number;
  questions: number;
  /** 指不回具体文件、因此被丢掉的结论 */
  discarded: string[];
  provider: string;
  cacheHit: boolean;
}

export interface ProposeView {
  proposed: number;
  worksheetPath: string;
  claimFiles: string[];
  skipped: { module: string; reason: string }[];
  boundaryTodo: boolean;
}

export interface RepoSession {
  fullName: string;
  explained: string[];
  scannedAt: string;
}

/** 地图这一层会发出去的东西。payload 是原文，界面要整段摆出来。 */
export interface MapPreview {
  fullName: string;
  visibility: string;
  mapVisibility: string;
  /** 地图被单独放宽过吗 —— 不能让它悄悄生效 */
  relaxed: boolean;
  moduleCount: number;
  edgeCount: number;
  payload: string;
  payloadBytes: number;
  route: RoutePreview;
}

export interface MapView {
  fullName: string;
  title: string;
  file: string;
  nodes: number;
  edges: number;
  /** false = 只有骨架图（没跑模型），模块/依赖/归因照样是全的 */
  explained: boolean;
  repaired: boolean;
  provider: string | null;
  cacheHit: boolean;
  unidentified: string[];
  /** 被校验器丢掉的：模型想说但拿不出证据的那些 */
  dropped: { nodes: string[]; edges: string[]; sources: string[] };
  diagnostics: { code: string; message: string; subject: string }[];
  attribution: 'git' | 'unavailable';
  revision: string | null;
}

export interface CompanyGroup {
  companyId: string;
  company: string;
  count: number;
  topScore: number | null;
  applied: number;
  jobs: JobRow[];
}

export interface ChannelGroup {
  channel: string;
  label: string;
  hint: string;
  count: number;
  companies: CompanyGroup[];
}

export interface FieldRequest {
  key: string;
  label: string;
  fieldClass: string;
  firstDomain: string | null;
  lastDomain: string | null;
  seenCount: number;
  example: string | null;
  status: 'pending' | 'filled' | 'ignored';
  firstSeenAt: string;
  lastSeenAt: string;
}

export interface ProviderView {
  id: string;
  label: string;
  protocol: 'openai' | 'anthropic';
  baseUrl: string;
  model: string;
  enabled: boolean;
  /** 路由表里的 id（api:xxx / local:xxx），由 base_url 推导 */
  routeId?: string;
  kind?: 'api' | 'local';
  maxVisibility?: 'public' | 'private' | 'nda';
  hasKey?: boolean;
  /** 尾四位。完整 key 永远不回渲染进程 */
  keyHint?: string | null;
  /** 哪些任务会首选它。空 = 配了但没人用 */
  usedFor?: string[];
}

export interface ConnectionTest {
  ok: boolean;
  latencyMs: number;
  detail: string;
  model?: string;
}

export interface SettingsView {
  providers: ProviderView[];
  builtins: { id: string; kind: string; model: string; available: boolean }[];
  configError: string | null;
  keychain: 'macos-security' | 'libsecret' | 'none';
  /** 只用来给「在访达中显示」这个按钮用，不往界面上印 */
  dbPath: string;
}

export interface SessionRow {
  id: string;
  kind: 'mock' | 'real' | 'drill';
  label: string;
  jobId: string | null;
  recordingId: string | null;
  startedAt: string;
  endedAt: string | null;
  turns: number;
  answered: number;
  failed: number;
  claimChanges: number;
}

export interface TurnRow {
  id: string;
  seq: number;
  question: string;
  questionBasis: string | null;
  answer: string | null;
  verdict: 'solid' | 'shaky' | 'failed' | 'skipped' | null;
  modelFeedback: string | null;
  claimId: string | null;
  claimFact: string | null;
  claimBoundary: string | null;
  claimLevel: string | null;
  visibility: 'public' | 'private' | 'nda';
  /** 人工审阅并同意公开的时间。没有它就不进任何公开导出 */
  publicReviewedAt: string | null;
}

export interface ReverseEdgeEffect {
  claimId: string;
  field: string;
  from: string;
  to: string;
  reason: string;
}

export interface SavedWriteup {
  file: string;
  markdown: string;
  included: number;
  excluded: number;
  maxVisibility: 'public' | 'private' | 'nda';
}

export interface GuardRow {
  platform: string;
  locked: boolean;
  lockKind: string | null;
  lockReason: string | null;
  usedToday: number;
  dailyLimit: number;
  /** 还在首轮闸门里：这个平台只跑过 1 页、只收了 1 条 */
  firstRunPending: boolean;
  firstRunAttempts: number;
  firstRunClearedAt: string | null;
}

// ── 专项练习 ──
export interface TopicCoverage {
  topic: string;
  points: string[];
  total: number;
  due: number;
  solid: number;
  weak: number;
  real: number;
  lastPracticedAt: string | null;
}

/** concept = 八股，algorithm = 算法，coding = 学习路线里的代码练习 */
export type QuestionKind = 'concept' | 'algorithm' | 'coding';

export interface PracticeBoard {
  kind: QuestionKind;
  topics: TopicCoverage[];
  offSyllabus: TopicCoverage[];
  total: number;
  due: number;
  emptyTopics: number;
}

export interface PracticeQuery {
  kind: QuestionKind;
  topic?: string | null;
  difficulty?: string | null;
  weakOnly?: boolean;
  limit?: number;
}

export interface PracticeItem {
  id: string;
  content: string;
  topic: string | null;
  kind: string;
  difficulty: string | null;
  url: string | null;
  sourceType: string;
  sourceRef: string;
  credibility: string;
  answerStandard: string | null;
  answerMine: string | null;
  origin: string | null;
  repetitions: number;
  nextReviewAt: string;
  due: boolean;
  attempts: number;
  lastGrade: number | null;
}

export interface AttemptResult {
  counted: boolean;
  reason: string;
  dueInDays?: number;
  nextReviewAt?: string;
}

export interface AttemptRow {
  id: string;
  grade: number;
  seconds: number | null;
  note: string | null;
  counted: boolean;
  createdAt: string;
}

export interface TodaySummary {
  newToday: number;
  newHighScore: number;
  highScoreThreshold: number;
  unscored: number;
  brokenSources: { sourceId: string; consecutiveFailures: number; lastError: string | null }[];
  pendingAliases: number;
  topNew: JobRow[];
}
