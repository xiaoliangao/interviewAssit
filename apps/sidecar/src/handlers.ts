import { existsSync, readFileSync, statSync } from 'node:fs';
import pathMod from 'node:path';
import {
  bossCopy,
  screenResume,
  screensFor,
  createBackup,
  restoreBackup,
  verifyBackup,
  ucApply,
  ucClaims,
  type ResumeImportPick,
  ucRepomap,
  ucResume,
  ucWeb,
  ucForm,
  ucAgent,
  ucFindSite,
  ucFormAgent, ucAutoApply, ucGreeting,
  FORM_FIXTURES,
  HostBrowserBridge,
  webClickCheck,
  webSelfCheck,
  allTemplates,
  dropPreviews,
  freeTemplateId,
  importTemplateChecked,
  previewTemplate,
  removeTemplate,
  probeLatex,
  ucGuard,
  ucIngest,
  ucJobs,
  versions as ucVersions,
  PROVINCES,
  domainOf,
  allDomains,
  addExerciseToLibrary,
  addPointToLibrary,
  trackBoard,
  addLocalRepo,
  ghStatus,
  saveToken as ghSaveToken,
  forgetToken as ghForgetToken,
  importArchiveRepo,
  listMyRepos,
  cloneRepo,
  removeRepo,
  repoStatuses,
  updateRepo,
  applicationSnapshot,
  claimDrillStats,
  addQuestion,
  absorbTurn,
  absorbSession,
  absorbedIn,
  planMock,
  startMock,
  followUp,
  continueTalk,
  saveAnswerText,
  warmUpInterviewModel,
  chineseVoices,
  hasLocalVoice,
  speak,
  type SpeakHandle,
  expandQuestions,
  acceptProposal,
  parseMarkdownQuestions,
  importMarkdownQuestions,
  ucKb,
  chooseKbFolder,
  readKbAsset,
  kbFileForOpen,
  kbPaths,
  dailySet,
  practiceSources,
  setSourceRule,
  takeCardsFor,
  proposeKbQuiz,
  acceptKbQuiz,
  proposeDigest,
  saveDigest,
  parseMarkdownWithModel,
  importMarkdownLlm,
  modelGate,
  todayLocal,
  type AcceptQuizItem,
  type DailyDigest,
  type Task,
  designTrackFromMarkdown,
  removeCustomTrack,
  currentProfileVersion,
  drillBoard,
  dueToday,
  localInferenceStatus,
  useLocalModel,
  countJobs,
  facets,
  funnel,
  groupJobs,
  gradeQuestion,
  jobDetail,
  rubricInfo as ucRubricInfo,
  extraTech as ucExtraTech,
  targetRoles as ucTargetRoles,
  seeking,
  listRecordings,
  loadFactsOrThrow,
  loadSources,
  markTurnPublic,
  unmarkTurnPublic,
  openDb,
  listFieldRequests,
  pipeline,
  timeline,
  provenance,
  scheduleInterview,
  reschedule,
  cancelSchedule,
  schedulesFor,
  scheduleHistory,
  upcoming as upcomingSchedules,
  writeScheduleIcs,
  openIcs,
  mailStatus,
  saveMailAccount,
  forgetMailAccount,
  scanMail,
  attachProposal,
  type EventProposal,
  queueJob,
  unqueueJob,
  listQueue,
  APPLICATION_EVENT_TYPES,
  readProfileDraft,
  readRubricDraft,
  preflight,
  paths,
  pruneRecordings,
  importRecording,
  readTranscript,
  transcribeRecording,
  reviseReadiness,
  createPrepPack,
  prepPackView,
  latestPrepPack,
  prepPacksFor,
  latestPrepPackForJob,
  setPrepNote,
  engineStatus,
  installSystemModel,
  redactTranscript,
  extractTurns,
  importTurns,
  queryJobs,
  recordApplication,
  reconcileFieldRequests,
  routesWithConfig,
  saveProfileDraft,
  saveRubricDraft,
  scaffold,
  setFieldRequestStatus,
  setRecordingJob,
  setRecordingKeep,
  sourceHealth,
  listSources,
  saveSource,
  removeSource,
  setSourceEnabled,
  probeBridge,
  detectCareerSite,
  syncFacts,
  addTurn,
  analyzeSession,
  attemptHistory,
  blessFirstRun,
  clearLock,
  forgetProvider,
  guardStatus,
  keyHint,
  listModels,
  listSessions,
  recordAnswer,
  saveWriteup,
  sessionTurns,
  startSession,
  practiceBoard,
  practiceQueue,
  probeProvider,
  deleteJobs,
  MANUAL_TEMPLATE,
  MANUAL_EXAMPLE,
  parseManualJobs,
  type ManualJob,
  readProviderConfig,
  readProviderKey,
  normalizeBaseUrl,
  visibilityForEndpoint,
  recordAttempt,
  saveProviderConfig,
  saveProviderKey,
  providerSpecOf,
  type ProviderEntry,
  type QuestionKind,
  todaySummary,
  deleteRecordingAudio,
  validateFacts,
  type Db,
  type JobFilter,
} from '@assit/core';
import type { ResponsibilityLevel, Visibility } from '@assit/contract';
import type { Channel, ParamsOf, ResultOf } from '@assit/core';
import { host } from './host.js';
import { on } from './registry.js';

/**
 * 137 个通道的实现。**这个进程是唯一碰数据库的那一个。**
 *
 * 它不认识任何外壳，所以换外壳时这里一行都不用改。需要外壳能力的地方
 * （弹对话框、出 PDF、重启）走 `host()` 反向调用，见 core 的 HostProtocol。
 *
 * 领域逻辑写到这里同样是错的 —— 它属于 core，否则 CLI 和 UI 会开始分叉。
 */

/** 正在念的那一句。开口下一句之前先把上一句掐掉 */
let speaking: SpeakHandle | null = null;

/** 内置浏览器那座桥。每次新建：它只是 `host()` 外面薄薄一层，能力探测按次缓存 */
const webBridge = (): HostBrowserBridge => new HostBrowserBridge(host);

/** 采集助手的那一轮（最多一轮） */
const agentRuns = new Map<string, ucAgent.AgentRun>();
function agentRunOf(id: string): ucAgent.AgentRun {
  const r = agentRuns.get(id);
  if (!r) throw new Error('本轮已结束（应用已重启），请重新开始');
  return r;
}

/** 找招聘官网的那一轮（最多一轮） */
const findRuns = new Map<string, ucFindSite.FindSiteRun>();
function findRunOf(id: string): ucFindSite.FindSiteRun {
  const r = findRuns.get(id);
  if (!r) throw new Error('本轮已结束（应用已重启），请重新开始');
  return r;
}

let db: Db | null = null;
function getDb(): Db {
  if (!db) db = openDb();
  return db;
}

interface Versions {
  profileVersion: string;
  rubricVersion: string;
}

function versions(): Versions {
  return ucVersions();
}

/**
 * 同一类长任务同时只跑一个，并且随时可以取消。
 *
 * 不做通用任务队列：这里只有克隆和解压两种长操作，
 * 一个 Map<kind, AbortController> 就够，多余的抽象只会让取消语义变模糊。
 */
const tasks = new Map<string, AbortController>();

/**
 * 采集的互斥。sidecar 里 handler 是并发的，而 AccessGuard 的「先记账再开页」只防得住
 * 一轮之内的超额，防不住两轮交错 —— 两轮各自翻页，节奏就成了别人眼里的双倍
 */
let busy: string | null = null;
async function exclusive<T>(what: string, fn: () => Promise<T>): Promise<T> {
  if (busy) throw new Error(`正在${busy}，请等待完成后再试`);
  busy = what;
  try {
    return await fn();
  } finally {
    busy = null;
  }
}

/**
 * 助手一步一调（采集助手、找官网、网申助手、自动投递）：锁被别人占着就等一会儿再进，最多五分钟。
 * 直接报错的话外壳那一圈就停了 —— 一轮自动投递跑到一半，被刚好开跑的一次采集打断
 */
async function exclusiveWait<T>(what: string, fn: () => Promise<T>, maxMs = 5 * 60_000): Promise<T> {
  browserRunAt = Date.now();
  const until = Date.now() + maxMs;
  while (busy && Date.now() < until) await new Promise((r) => setTimeout(r, 500));
  return exclusive(what, fn);
}

/** 内置浏览器最近一次被一轮助手用的时间。自动采集看它让一拍：两边都要翻那个浏览器 */
let browserRunAt = 0;

/** 任务名会进报错原样上屏 */
const TASK_WORD: Record<string, string> = {
  '扫邮箱': '检查邮件', 'import-archive': '导入压缩包', clone: '导入仓库', 'repo-scan': '扫描', 'repo-map': '生成结构图',
};

async function runTask<T>(kind: string, fn: (signal: AbortSignal) => Promise<T>): Promise<T> {
  if (tasks.has(kind)) throw new Error(`${TASK_WORD[kind] ?? kind}正在进行中，请等待完成或取消。`);
  const c = new AbortController();
  tasks.set(kind, c);
  try {
    return await fn(c.signal);
  } finally {
    tasks.delete(kind);
  }
}

export function registerHandlers(): void {
  // 启动先做过期清理。放在这里而不是懒加载，是因为「N 天后删掉音频」
  // 是对你自己的一个承诺，不该等到你点进某个面板才兑现。
  try {
    const p = pruneRecordings(getDb());
    // stderr，不是 stdout：stdout 是帧流，插一行不是 JSON 的字宿主的解析器就此错位
    if (p.purged.length) console.error(`[rec] 过期清理 ${p.purged.length} 份音频`);
  } catch (e) {
    console.error('[rec] 启动清理失败：', (e as Error).message);
  }

  // 文件是真源、库是索引。手改过文件、库是新的、示例要点从没同步过，经历要点面板读到的就和文件对不上
  // （2026-10-13 真实数据：文件里有一条，面板一条都没有，生成简历报外键错误）。启动时对一次账；
  // 个人资料有错就跳过 —— 那些错打开个人资料、生成简历时会原样报给人看，不该挡住启动
  try {
    const r = syncFacts(getDb(), loadFactsOrThrow());
    if (r.claimsInserted || r.claimsUpdated) console.error(`[facts] 启动同步：经历要点新增 ${r.claimsInserted}，更新 ${r.claimsUpdated}`);
  } catch (e) {
    console.error('[facts] 启动同步跳过：', (e as Error).message.split('\n')[0]);
  }

  // 主题。渲染层负责自己的配色，这里只管窗口边框 / 原生滚动条 / 右键菜单 ——
  // 它们归 Chromium 管，不设的话深色界面会配一圈白边。
  
  on('app:context', () => {
    const facts = validateFacts();
    // rubric 坏了不该让整个应用打不开 —— 但错误要原样带到界面上，
    // 因为它的后果是「所有岗位静默地没有分数」
    const { file: rubricFile, version: rubricVersion, error: rubricError } = ucRubricInfo();
    return {
      dataDir: paths.data,
      dbPath: paths.db,
      rubricFile,
      rubricVersion,
      rubricError,
      profileVersion: currentProfileVersion(),
      factsOk: facts.ok,
      factsErrors: facts.findings.filter((f) => f.severity === 'error').length,
      claimCount: facts.facts?.claims.length ?? 0,
      sourceCount: (() => {
        try {
          return loadSources().length;
        } catch {
          return 0;
        }
      })(),
    };
  });

  on('today:get', (threshold?: number) =>
    todaySummary(getDb(), versions(), { threshold: threshold ?? 70 }),
  );

  on('jobs:query', (filter: JobFilter) => queryJobs(getDb(), versions(), filter ?? {}));
  on('jobs:detail', (jobId: string) => jobDetail(getDb(), versions(), jobId));
  on('jobs:facets', () => facets(getDb()));
  on('jobs:counts', () => countJobs(getDb()));
  on('jobs:grouped', (filter: JobFilter, by?: 'company' | 'channel') =>
    groupJobs(getDb(), versions(), filter ?? {}, by ?? 'company'));

  on('jobs:ignore', (jobId: string, reason: string, score: number | null, note: string | null) => {
    ucJobs.ignore(getDb(), { jobId, reason, score, note });
    return true;
  });
  on('jobs:unignore', (jobId: string) => {
    ucJobs.unignore(getDb(), jobId);
    return true;
  });

  on('jobs:delete', (jobIds: string[], forget: boolean) => deleteJobs(getDb(), jobIds, { forget }));
  on('jobs:manual-template', () => ({ template: MANUAL_TEMPLATE, example: MANUAL_EXAMPLE }));
  on('jobs:parse-manual', (text: string) => parseManualJobs(text));
  on('jobs:add-manual', (jobs: ManualJob[]) => ucJobs.addManualJobs(getDb(), jobs));
  on('jobs:review', (opts: { highThreshold?: number; lowThreshold?: number }) =>
    ucJobs.review(getDb(), opts ?? {}));

  on('sources:health', () => sourceHealth(getDb(), loadSources()));

  // 要登录的平台走外壳的内置浏览器（DESIGN §4.2 ⑤）。CLI 那边不传桥，用的是扩展桥
  // 手动和自动共用一把锁：同一个平台两轮叠着跑，节奏和预算就都不算数了
  on('sources:collect', (sourceId?: string) =>
    exclusive('采集', () => ucIngest.collect(getDb(), { sourceId, bridge: webBridge() })));
  on('sources:target', () => ucIngest.collectTarget(getDb()));
  on('sources:save-target', (input: Parameters<typeof ucIngest.saveCollectTarget>[1]) =>
    ucIngest.saveCollectTarget(getDb(), input));
  // 到点时手动的那一轮还没跑完：这一拍让过去，不报错 —— 下一拍还会来
  on('sources:auto-tick', async (opts: { userActive: boolean }) => {
    const browserInUse = Date.now() - browserRunAt < 3 * 60_000 || ucAutoApply.autoApplyBusy();
    if (busy || browserInUse) {
      return { everyHours: 0, ran: [], skipped: [{ sourceId: '*', reason: busy ? `正在${busy}` : '内置浏览器正在使用' }], scored: 0,
               maintenance: null };
    }
    return exclusive('自动采集', () =>
      ucIngest.autoTick(getDb(), { bridge: webBridge(), userActive: Boolean(opts?.userActive) }));
  });

  // 采集源的增删改。三个写通道都回列表 —— 界面不用自己拼一份新状态，
  // 也就不会出现「界面上关掉了、文件里还开着」
  on('sources:list', () => listSources(getDb()));
  on('sources:save', (draft: Parameters<typeof saveSource>[0]) => {
    saveSource(draft);
    return listSources(getDb());
  });
  on('sources:remove', (id: string) => { removeSource(id); return listSources(getDb()); });
  on('sources:enable', (id: string, on_: boolean) => {
    setSourceEnabled(id, on_);
    return listSources(getDb());
  });
  on('sources:bridge', () => probeBridge());
  on('sources:detect', (input: string) => detectCareerSite(input));

  // ── 内置浏览器（DESIGN §4.2 ⑤）────────────────────────────────────────
  //
  // 浏览器在外壳里，这里经 `host:web-*` 反过来用它。这几条都不点页面上的任何按钮：
  // 收录读的是你眼前这一页，投递仍由你在页面里点完、回来记一笔
  on('web:capabilities', () => webBridge().capabilities());
  on('web:context', (url: string) => ucWeb.context(getDb(), url));
  on('web:context-tab', (tabId: string) => ucWeb.contextForTab(getDb(), webBridge(), tabId));
  on('web:ingest-current', (tabId: string) => ucWeb.ingestCurrent(getDb(), webBridge(), tabId));
  on('web:outline', (tabId: string) => ucWeb.outline(webBridge(), tabId));
  on('form:plan', (tabId: string, jobHint: string | null) => ucForm.formPlan(getDb(), webBridge(), tabId, { jobHint }));
  on('form:fill', (input: { planId: string; checked: string[]; texts: Record<string, string> }) =>
    ucForm.formFill(getDb(), webBridge(), input));
  // 自检：不碰库，只在外壳给的那张合成表单页上把桥走一遍
  on('web:check', (tabId: string, opts: { file: string; probeUrl?: string | null }) =>
    webSelfCheck(webBridge(), tabId, opts));
  on('web:click-check', (tabId: string, target: string | null) => webClickCheck(webBridge(), tabId, target ?? undefined));

  // ── 采集助手（plan S5.6）────────────────────────────────────────────
  //
  // 一轮只活在内存里：它就是人盯着的那几分钟，应用重启了就重开一轮。一步一调 ——
  // 外壳每次只让它走一步、画出来再要下一步，这里没有自己往下跑的循环
  on('agent:setup', () => ucAgent.agentSetup(getDb()));
  on('agent:start', (goal: ucAgent.AgentGoal) => {
    for (const r of agentRuns.values()) ucAgent.stopAgentRun(r, '已开始新一轮');
    agentRuns.clear();
    const r = ucAgent.startAgentRun(goal);
    agentRuns.set(r.id, r);
    return ucAgent.agentView(r);
  });
  on('agent:step', (runId: string) =>
    exclusiveWait('助手搜索', async () =>
      ucAgent.agentView(await ucAgent.stepAgentRun(getDb(), agentRunOf(runId), { bridge: webBridge() }))));
  // 不进锁：停下要在一步跑到一半的时候也能按（那一步会在下一个检查点自己收手）
  on('agent:stop', (runId: string) => ucAgent.agentView(ucAgent.stopAgentRun(agentRunOf(runId))));
  // 给公司名找招聘官网。同上：一轮在内存里、一步一调、和采集共用锁；找到了不替人订阅
  on('agent:find-site-start', (company: string) => {
    for (const r of findRuns.values()) ucFindSite.stopFindSite(r, '已开始新一轮');
    findRuns.clear();
    const r = ucFindSite.startFindSite(company);
    findRuns.set(r.id, r);
    return ucFindSite.findSiteView(r);
  });
  on('agent:find-site-step', (runId: string) =>
    exclusiveWait('查找官网', async () =>
      ucFindSite.findSiteView(await ucFindSite.stepFindSite(getDb(), findRunOf(runId), { bridge: webBridge() }))));
  on('agent:find-site-stop', (runId: string) => ucFindSite.findSiteView(ucFindSite.stopFindSite(findRunOf(runId))));
  // 网申助手。同上：一轮在内存里、一步一调、和采集共用锁。模型只挑「这一格填哪条资料」，值由程序照原样写；不提交、不保存
  on('form-agent:start', (input: { tabId: string; jobHint: string | null }) =>
    ucFormAgent.startFormAgent(getDb(), webBridge(), input));
  on('form-agent:step', (runId: string) =>
    exclusiveWait('网申填写', () => ucFormAgent.stepFormAgent(getDb(), runId, { bridge: webBridge() })));
  on('form-agent:stop', (runId: string) => ucFormAgent.stopFormAgent(getDb(), runId));
  on('form-agent:fixtures', () => FORM_FIXTURES.map(({ id, title, baseUrl, html }) => ({ id, title, baseUrl, html })));
  on('form-agent:check', (input: { tabId: string; fixtureId: string; resumePath: string }) =>
    exclusive('网申自检', () => ucFormAgent.runFormCheck(getDb(), input, { bridge: webBridge() })));

  // 自动投递：待投队列逐个跑。同上：一轮在内存里、一步一调、和采集共用锁；提交只走 ucAutoApply 里那条窄路
  on('auto-apply:start', (input: { mode: 'review' | 'direct' }) => ucAutoApply.startAutoApply(getDb(), { mode: input.mode }));
  on('auto-apply:step', (runId: string) =>
    exclusiveWait('自动投递', () => ucAutoApply.stepAutoApply(getDb(), runId, { bridge: webBridge() })));
  on('auto-apply:confirm', (runId: string, jobId: string, greeting?: string) =>
    exclusiveWait('自动投递', () => ucAutoApply.confirmAutoApplyItem(getDb(), runId, jobId, { bridge: webBridge() }, greeting)));
  on('auto-apply:skip', (runId: string, jobId: string) => ucAutoApply.skipAutoApplyItem(runId, jobId));
  on('auto-apply:mark-sent', (runId: string, jobId: string) => ucAutoApply.markAutoApplySent(getDb(), runId, jobId));
  on('auto-apply:resume', (runId: string) => ucAutoApply.resumeAutoApply(runId));
  on('auto-apply:stop', (runId: string) => ucAutoApply.stopAutoApply(runId));
  on('auto-apply:current', () => ucAutoApply.currentAutoApply());
  on('greeting:draft', (jobId: string) => ucGreeting.draftGreeting(getDb(), jobId, { db: getDb() }));
  on('web:chat-check', (tabId: string, text: string) => ucAutoApply.chatWriteCheck(webBridge(), tabId, text));

  on('score:run', (force?: boolean) => ucIngest.scoreAll(getDb(), { force: Boolean(force) }));

  // ── 面试录音：导入与转写（DESIGN §8.5）────────────────────────────────
  //
  // 这个工具不录音。录音是你自己的录音笔/手机的事，这里只做之后的那一半：
  // 存档、转写、复盘。转写默认本机；云端要逐接入点声明、逐次确认，不做兜底。

  on('rec:import', async (input: { label?: string; jobId?: string | null; recordedAt?: string }) => {
    const file = await host('host:pick-file', [
      { title: '选一份面试录音', extensions: ['wav', 'm4a', 'mp3', 'aac', 'flac', 'ogg', 'mp4'] },
    ]);
    if (!file) return null;
    // 确认时间戳在这边盖章，不接受界面传进来的值 —— 它是一条将来可能要
    // 拿出来说事的记录，不能由被它约束的那一方自己填。
    return importRecording(getDb(), { ...input, file, consentConfirmedAt: new Date().toISOString() });
  });

  // via 省略 = 本机。云端只在界面上逐次选、逐次确认之后才会传进来 ——
  // 这里不替任何人挑一个「声明过的」接入点
  on('rec:transcribe', (id: string, via?: { cloud: string }) =>
    transcribeRecording(getDb(), id, { via: via?.cloud ? { cloud: via.cloud } : 'local' }));
  on('rec:engine', () => engineStatus());
  // 下的是 Apple 的模型，不碰录音；可能要几分钟，期间别的调用照常走（子进程是异步的）
  on('rec:install-engine', async () => {
    await installSystemModel();
    return engineStatus();
  });
  // 录音 → 面经。两处人审在外壳里；这里的每一步都只做它那一件事
  on('rec:redact', (id: string) => redactTranscript(getDb(), id));
  on('rec:extract-turns', (input: { recordingId: string; redactedText: string }) =>
    extractTurns(getDb(), input));
  on('rec:import-turns', (input: { recordingId: string; label: string; turns: { question: string; answer: string }[] }) => {
    const r = importTurns(getDb(), input);
    return { sessionId: r.sessionId, count: r.turnIds.length };
  });
  on('rec:transcript', (id: string) => readTranscript(getDb(), id));
  on('rec:list', () => listRecordings(getDb()));
  on('rec:keep', (id: string, keep: boolean) => {
    setRecordingKeep(getDb(), id, keep);
    return true;
  });
  on('rec:link-job', (id: string, jobId: string | null) => {
    setRecordingJob(getDb(), id, jobId);
    return true;
  });
  on('rec:delete-audio', (id: string) => deleteRecordingAudio(getDb(), id));

  // ── 投递管线（DESIGN §7.1）────────────────────────────────────────────
  on('apply:preflight', (postingId: string) => preflight(getDb(), { jobId: '', postingId }));
  on('apply:pipeline', () => pipeline(getDb()));
  on('apply:funnel', (dim: 'score' | 'channel' | 'role' | 'version') => funnel(getDb(), dim));
  on('apply:snapshot', (id: string) => {
    const s = applicationSnapshot(getDb(), id);
    // 简历是二进制，不往渲染层送 —— 那一屏要的是「当时写了什么」，不是 PDF 字节
    return { hasResume: s.resume !== null, resumeBytes: s.resume?.length ?? 0,
      jd: s.jd, greeting: s.greeting, forms: s.forms };
  });
  on('apply:record', (input: {
    postingId: string; channel: string; resumePath: string;
    greeting?: string; overrideCooldown?: boolean; resumeVersionId?: string;
  }) => {
    const fs2 = require('node:fs') as typeof import('node:fs');
    return recordApplication(getDb(), {
      postingId: input.postingId,
      channel: input.channel,
      resumePdf: fs2.readFileSync(input.resumePath),
      greeting: input.greeting,
      overrideCooldown: input.overrideCooldown,
      // 指回用的是哪一版：PDF 的字节已经冻住了，但要回答
      // 「简历里这一句是从哪条主张来的」得走到 resume_bullets
      resumeVersionId: input.resumeVersionId,
      // 到这一步的唯一路径是用户在确认对话框里点过了 —— 见 Apply.tsx
      confirmedByUser: true,
      // 授权主体由主进程填，渲染层传不了 —— 一个能自己声明「我是人点的」
      // 的字段等于没有这个字段（plan S1.3）
      approval: { actor: 'desktop', gesture: '在岗位抽屉里点了「确认已投递」' },
    });
  });

  // ── 投递之后：事件、时间线、授权凭据（plan S1.3 下半）──────────────────
  //
  // 在这之前，投出去的那一刻就是终点：界面能记下「我投了」，却没有任何地方
  // 能记「对方回了」。管线页上那个「N 条待确认」的标签尤其糟 ——
  // 它明示有东西等你处理，而屏幕上没有可点的东西。
  on('apply:events', (id: string) => timeline(getDb(), id));
  on('apply:event-types', () => [...APPLICATION_EVENT_TYPES]);
  // source 恒为 user，不接受渲染层传值。「我记得他说下周面」和「系统里躺着
  // 一封约面信」在可信度上差一个量级，一个能自己声明「我是平台回执」的接口
  // 等于没有这个区分（apply/pipeline.ts 开头那段）。
  on('apply:add-event', (input: {
    applicationId: string; type: string; occurredAt?: string; detail?: string;
  }) => {
    ucApply.addEvent(getDb(), {
      applicationId: input.applicationId,
      type: input.type,
      source: 'user',
      occurredAt: input.occurredAt,
      detail: input.detail,
      // 人在界面上敲下这一条，敲下去本身就是那次确认
      confirmed: true,
    });
    return true;
  });
  on('apply:confirm-event', (eventId: number) => ucApply.confirmEvent(getDb(), eventId));
  on('apply:reject-event', (eventId: number) => ucApply.rejectEvent(getDb(), eventId));
  on('apply:provenance', (id: string) => provenance(getDb(), id));

  // ── 面试排期（DESIGN §7.4）────────────────────────────────────────────
  //
  // 本地排期是真源，.ics 只是导出物。不回读系统日历 —— 那要自动化权限，
  // 而且一个悄悄往你工作日历里塞条目的工具，第一次塞错地方你就再也不会信它。
  on('sched:for', (applicationId: string) => schedulesFor(getDb(), applicationId));
  on('sched:upcoming', (days?: number) => upcomingSchedules(getDb(), { days: days ?? 14 }));
  on('sched:history', (id: string) => scheduleHistory(getDb(), id));
  on('sched:add', (input: {
    applicationId: string; round: string; startAt: string;
    durationMin?: number; location?: string; note?: string; sourceEventId?: number | null;
  }) => scheduleInterview(getDb(), input));
  on('sched:move', (id: string, startAt: string, reason?: string) =>
    reschedule(getDb(), id, startAt, reason),
  );
  on('sched:cancel', (id: string, reason?: string) => cancelSchedule(getDb(), id, reason));
  // 导出并交给系统日历接管导入。写哪个日历由你在那边选，我们不替你决定
  on('sched:ics', (id: string) => {
    const file = writeScheduleIcs(getDb(), id);
    return { file, opened: openIcs(file) };
  });

  // ── 邮箱（DESIGN §7.3）────────────────────────────────────────────────
  //
  // 只读：不标已读、不移动、不删除。这是你自己也在用的邮箱。
  // 密码只进密钥文件，这一层不回传 —— `mail:status` 只回答
  // 「有没有」，不回答「是什么」。
  on('mail:status', () => mailStatus(getDb()));
  on('mail:save', (input: {
    user: string; host: string; port?: number; secure?: boolean; mailbox?: string; password?: string;
  }) => saveMailAccount(getDb(), input));
  on('mail:forget', () => forgetMailAccount(getDb()));
  // 扫描要连网，可能卡住。走受控任务，界面上能取消
  on('mail:scan', (days?: number) =>
    runTask('扫邮箱', () => scanMail(getDb(), { days: days ?? 7 })),
  );
  on('mail:attach', (proposal: EventProposal, applicationId: string) =>
    attachProposal(getDb(), proposal, applicationId),
  );

  // ── 待投队列 ──────────────────────────────────────────────────────────
  //
  // 「我今天要投这几个」和「池子里有这些岗位」是两件事。前者是你已经做过
  // 一次判断的短名单，后者是原料。没有这层的后果是每天早上重新筛一遍。
  on('queue:list', () => listQueue(getDb()));
  on('queue:add', (jobId: string, note?: string) => {
    queueJob(getDb(), jobId, note);
    return true;
  });
  on('queue:remove', (jobId: string) => {
    unqueueJob(getDb(), jobId);
    return true;
  });

  // ── 模拟面试（DESIGN §2.2 / plan S3.2）────────────────────────────────
  //
  // 出题是确定性的：题目全都来自库里已经存在的东西（你采用的那版简历上的
  // 主张、这个岗位 JD 里的技术要求、你答错过的题、你自己录的题库）。
  // 让模型「生成一套面试题」的坏处不是它做不到，是你没法回答
  // 「它为什么问我这道」—— 而那恰恰是模拟面试唯一的价值。
  on('mock:plan', (input: { jobId?: string | null; resumeVersionId?: string | null; rounds?: number; prepPackId?: string | null }) =>
    planMock(getDb(), { ...input, seeking: seeking() }),
  );
  on('mock:start', (input: { jobId?: string | null; resumeVersionId?: string | null; rounds?: number; prepPackId?: string | null }) =>
    startMock(getDb(), { ...input, seeking: seeking() }),
  );
  // ── 备战包（plan S2.3）────────────────────────────────────────────────
  //
  // 按投递当时的材料拍一版：主张、JD 属性、选题一起冻住；准备度和事实更正另列一栏。
  // 生成只在人点了之后发生 —— 排期建好不会自动生成
  on('prep:create', (input: { applicationId: string; scheduleId?: string | null }) =>
    createPrepPack(getDb(), input));
  on('prep:get', (id: string) => prepPackView(getDb(), id));
  on('prep:for-job', (jobId: string) => latestPrepPackForJob(getDb(), jobId));
  on('prep:latest', (applicationId: string) => latestPrepPack(getDb(), applicationId));
  on('prep:list', (applicationId: string) => prepPacksFor(getDb(), applicationId));
  on('prep:note', (id: string, note: string | null) => {
    setPrepNote(getDb(), id, note);
    return true;
  });
  // 追问。**不在这一侧念了**（2026-10-04）：回声消除只认和麦克风同一台音频引擎
  // 放出来的声音，这个进程里的 `say` 对它来说是「房间里另一个人」——
  // 外放时边念边听，每念一句就把自己当成你在插话。面试官的声音因此挪到外壳
  on('mock:followup', (input: { turnId: string; answer: string }) => followUp(getDb(), input));
  // 对话模式说完一轮。追不出来也存下这句话往下走 —— 自评挪到了一场结束后逐块给
  on('mock:reply', (input: { turnId: string; answer: string; limit?: number }) =>
    continueTalk(getDb(), input));
  on('mock:save-answer', (input: { turnId: string; answer: string }) => {
    saveAnswerText(getDb(), input.turnId, input.answer);
    return true;
  });
  // 预热。外壳开场调一次，不等结果
  on('mock:warmup', () => warmUpInterviewModel(getDb()));

  // 面试官把题念出来。只有本机语音 ——
  // 题面里带着你简历上的内容（「你提到把超卖工单从每周 12 单降到 0」），
  // 发给云端 TTS 等于把账本里那条主张发出去（§10.3）。
  on('tts:voices', () => ({ available: hasLocalVoice(), voices: chineseVoices() }));
  // **念完了才回执。** 外壳要知道这一句什么时候结束 ——
  // 模拟面试里念完题如果你一直没出声，麦克风就该关掉，而「念完了」
  // 只有这一侧知道。被打断时 `done` 同样 resolve：打断不是错误
  on('tts:speak', async (text: string, voice?: string | null) => {
    speaking?.stop();
    const handle = speak(text, { voice, rate: 180 });
    speaking = handle;
    await handle.done;
    // 已经被下一句顶掉了就别把别人的句柄清掉
    if (speaking === handle) speaking = null;
    return true;
  });
  on('tts:stop', () => {
    speaking?.stop();
    speaking = null;
    return true;
  });

  // ── 题库与复习（DESIGN §9）────────────────────────────────────────────
  // 复习队列按当前招聘类型过滤：实习面两轮问八股、社招面四轮问架构，
  // 共用一个队列的结果是两头都不对（plan：三档口径）
  on('drill:due', (limit?: number) => dueToday(getDb(), limit ?? 20, new Date(), seeking()));
  on('drill:board', () => drillBoard(getDb()));
  // 题库扩展：按招聘类型 + 难度从已有的题往下长（drill/expand.ts）。
  // 产出是提案，不入库 —— 库里每道题都必须有来源，而模型生成的题
  // 来源就是模型。人点过「收进来」才写进去，那时来源才是真话。
  on('drill:expand', (input: {
    seeking: '实习' | '校招' | '社招';
    difficulty: 'easy' | 'medium' | 'hard';
    topic?: string;
    kind?: string;
    max?: number;
  }) => expandQuestions(getDb(), {
    seeking: input.seeking,
    difficulty: input.difficulty,
    topic: input.topic,
    kind: input.kind as never,
    max: input.max,
  }));
  // Markdown 导入。选文件、读、解析，一步在主进程里做完 ——
  // 不给渲染层开一个「读任意本地文件」的通道（同 plan S0.6）。
  on('drill:pick-md', async () => {
    const file = await host('host:pick-file', [
      { title: '选一份 Markdown 笔记', extensions: ['md', 'markdown', 'txt'] },
    ]);
    if (!file) return null;
    pickedMd = file;
    return parseMarkdownQuestions(getDb(), pickedMd);
  });
  on('drill:import-md', (input: {
    lines?: number[]; kind?: string; fromRealInterview?: boolean;
  }) => {
    if (!pickedMd) throw new Error('请先选择文件');
    return importMarkdownQuestions(getDb(), {
      file: pickedMd,
      lines: input?.lines,
      kind: input?.kind as never,
      fromRealInterview: input?.fromRealInterview,
    });
  });

  // 同一份文件让模型认题。确定性那条（drill:import-md）照旧是默认、不调模型；
  // 这条给「题藏在段落里」的笔记用，每道题必须带一句原文依据
  on('drill:parse-md-llm', async (input: { public?: boolean; pick?: boolean }) => {
    if (input?.pick || !pickedMd) {
      const file = await host('host:pick-file', [
        { title: '选一份 Markdown 笔记（让模型认题）', extensions: ['md', 'markdown', 'txt'] },
      ]);
      if (!file) return null;
      pickedMd = file;
    }
    return parseMarkdownWithModel(getDb(), pickedMd, { visibility: input?.public ? 'public' : 'private' });
  });
  on('drill:import-md-llm', (input: {
    items: { content: string; quote: string; answer?: string | null; topic?: string | null }[];
    kind?: string; fromRealInterview?: boolean;
  }) => {
    if (!pickedMd) throw new Error('请先选择文件');
    return importMarkdownLlm(getDb(), {
      file: pickedMd, items: input.items, kind: input.kind as never, fromRealInterview: input.fromRealInterview,
    });
  });

  // 从同一份文件设计一条学习路线。这一步要调模型 ——
  // 「该按什么顺序学」没写在文件里，要有人读完之后想。
  on('tracks:design-md', async (input: { id: string; label: string; stackTerms?: string[] }) => {
    if (!pickedMd) throw new Error('请先选择文件');
    const r = await designTrackFromMarkdown({
      file: pickedMd, id: input.id, label: input.label, stackTerms: input.stackTerms,
    });
    return {
      id: r.track.id, label: r.track.label, stages: r.track.stages.length,
      file: r.file, provider: r.provider, readings: r.readings, dropped: r.dropped,
    };
  });
  on('tracks:remove-custom', (id: string) => removeCustomTrack(id));

  // ── 知识库（DESIGN §9.7）────────────────────────────────────────────
  //
  // 改过四次方向，现在是：知识库是你在本地自己维护的文件夹，App 只读（2026-10-07）。
  // 这一组没有一条会往那个文件夹里写 —— 整理、上传、提问那几条通道已经删了
  on('kb:overview', () => ucKb.overview(getDb()));
  on('kb:page', (slug: string) => ucKb.page(getDb(), slug));
  on('kb:raw', (rawId: string) => ucKb.raw(getDb(), rawId));
  on('kb:asset', (rel: string) => readKbAsset(rel));
  on('kb:meta', (name: string) => ucKb.metaFile(getDb(), name));
  on('kb:open-file', async (rel: string) => {
    const abs = kbFileForOpen(rel);
    return abs !== null && (await host('host:open-path', [abs])) === '';
  });
  on('kb:choose-folder', async () => {
    const dir = await host('host:pick-dir', [{ title: '选择存放笔记的文件夹' }]);
    if (!dir) return null;
    return chooseKbFolder(getDb(), dir);
  });
  on('kb:reveal-folder', async () => (await host('host:open-path', [kbPaths.root])) === '');

  // ── 每日练习 ─────────────────────────────────────────────────────────
  // 按当前招聘类型挑题 —— 实习和社招问的不是一套（同 drill:due）
  on('daily:get', () => dailySet(getDb(), { seeking: seeking() }));
  on('daily:quiz', (input: { kind: QuestionKind; count: number; files?: string[] | null }) =>
    proposeKbQuiz(getDb(), { kind: input.kind, count: input.count, files: input.files ?? undefined }));
  on('daily:accept', (input: { items: AcceptQuizItem[]; toToday?: boolean }) =>
    acceptKbQuiz(getDb(), { items: input.items, day: input.toToday ? todayLocal() : undefined }));
  on('daily:digest', () => proposeDigest(getDb(), todayLocal()));
  on('daily:save-digest', (d: DailyDigest) => saveDigest(getDb(), d));

  // 「这一步现在走不走得通」：按真实路由判，不发生成请求。按钮在点之前就能说缺什么
  on('providers:gate', (task: Task, visibility: Visibility) => modelGate(task, visibility));

  on('drill:accept-expanded', (input: {
    content: string;
    fromId: string;
    seeking: '实习' | '校招' | '社招';
    difficulty: 'easy' | 'medium' | 'hard';
  }) => acceptProposal(getDb(), input));

  on('drill:grade', (id: string, grade: number) =>
    gradeQuestion(getDb(), id, grade as 0 | 1 | 2 | 3 | 4 | 5, new Date(), seeking()),
  );
  on('drill:claims', () => claimDrillStats(getDb()));

  // ── 事实库（DESIGN §5）───────────────────────────────────────────────
  //
  // 写的是 data/facts/*.yaml，不是 SQLite。文件是真源 ——
  // 一旦分叉你就有两份档案，而且永远说不清哪份是对的。
  on('facts:read', () => {
    const validation = validateFacts();
    const rubric = readRubricDraft();
    // 主张不在这里读：工作台有自己的通道（claims:list），而且它读的是索引表 ——
    // 档案没填完时 loadFactsOrThrow 会拒绝，而那正是这一屏要解决的问题，
    // 不该因此连主张都看不见。
    const dom = domainOf(rubric.profile?.domain);
    return {
      profile: readProfileDraft(),
      profileFile: paths.profile,
      fieldRequests: listFieldRequests(getDb()),
      rubric: rubric.profile,
      rubricFile: rubric.file,
      findings: validation.findings,
      // 职能族、技能清单、有哪些证据来源，一律从职业域取，不再写死 ——
      // 写死的后果是加一个非计算机职业要去十几个地方各加一个分支，
      // 而漏掉的那一处不报错，只会让会计看到一个「后端开发」的选项。
      domain: { ...dom, skillGroups: dom.skillGroups },
      domains: allDomains().map((d) => ({ id: d.id, name: d.name, note: d.note })),
      // 技能给勾的，不给手打的：手打的「Golang」和 JD 解析认的 `go`
      // 对不上，而界面上完全看不出来
      stackCatalog: dom.skillGroups,
      // 职能族显示中文，存英文（它是 jobs.role_family 的取值）
      roleChoices: dom.roles,
      provinces: PROVINCES,
    };
  });
  on('facts:save-profile', (draft: any) => {
    const r = saveProfileDraft(draft);
    // 存完对一次账：填上的标成已填，被清空的变回待填。
    // 「待填写」的真源是档案文件里有没有值，不是那张提醒表。
    reconcileFieldRequests(getDb(), draft.fields ?? {});
    return r;
  });
  on('facts:field-status', (key: string, status: 'pending' | 'filled' | 'ignored') => {
    setFieldRequestStatus(getDb(), key, status);
    return true;
  });
  on('facts:save-rubric', (draft: any) => saveRubricDraft(draft));
  // 同步是「文件 → SQLite」。档案不合法时 loadFactsOrThrow 会拒绝，
  // 错误信息直接回到界面上 —— 那正是你要修的东西。
  on('facts:sync', () => syncFacts(getDb(), loadFactsOrThrow()));

  // ── 生成简历（DESIGN §5.6 / plan-v2 A2）────────────────────────────────
  //
  // PDF 由外壳排版（host:pdf），不拉系统 Chrome：
  // 打包成 .app 发给一台没装 Chrome 的机器，拼路径那条路就断了，
  // 而这是整条主链路的最后一步。
  on('resume:generate', (input: {
    jobId?: string; jdText?: string; targetRole?: string;
    mode?: 'draft' | 'final'; rewrite?: boolean; max?: number; template?: string;
  }) => ucResume.generateForJob(getDb(), {
    ...input,
    // 排版成 PDF 是外壳的本行（macOS 外壳用 WKWebView 按页截 + 自建断点）。
    // core 只要一个「给我 HTML、还我 PDF」的函数，不关心谁实现
    pdf: (html: string, outPdf: string) => host('host:pdf', [html, outPdf]),
  }));
  // ── BOSS 在线文案（plan S1.5）──────────────────────────────────────────
  //
  // 不按岗位出：BOSS 上的在线简历是所有 HR 看到的同一份。
  // 传 jobId 只拿它的存档 JD 给关键词排序，不改变选哪些主张
  on('boss:copy', (input: { jobId?: string }) => bossCopy(getDb(), loadFactsOrThrow(), input));
  // ── 简历模板 ──────────────────────────────────────────────────────────
  //
  // 十套内置（HTML 五、LaTeX 五）+ 自己导入的。
  // LaTeX 需要本机有 tectonic / xelatex，没装不是失败 ——
  // 界面据此说明白该装什么，生成时会退回 HTML 排版而不是报错。
  on('templates:list', () => allTemplates());
  on('templates:latex-probe', () => probeLatex());
  // 预览和生成走同一条排版路径：网页模板由外壳排（host:pdf），LaTeX 由本机 TeX 排。
  // 预览长什么样，生成出来就长什么样 —— 换一个「只为预览」的渲染器，两者迟早对不上
  const hostPdf = (html: string, outPdf: string) => host('host:pdf', [html, outPdf]);
  on('templates:preview', (id: string, source?: 'sample' | 'mine') =>
    previewTemplate(getDb(), id, { source: source ?? 'sample', pdf: hostPdf, renderer: 'webkit' }));
  // 选文件、读、校验、试排、导入，一步在 sidecar 里做完。
  // 不开一个「读任意文本文件」的通道给外壳 —— 那是 plan S0.6 明确要挡的
  // 「拒绝任意本地路径」。路径从对话框来，到这里结束，外壳碰不到。
  on('templates:import-file', async (engine: 'html' | 'latex', meta?: { name?: string; source?: string; license?: string }) => {
    const latex = engine === 'latex';
    const file = await host('host:pick-file', [
      { title: latex ? '选择一个 .tex 模板' : '选择一段 CSS', extensions: [latex ? 'tex' : 'css'] },
    ]);
    if (!file) return null;
    const st = statSync(file);
    // 一份简历模板不该有兆字节。超了多半是选错了文件
    if (st.size > 512 * 1024) throw new Error(`文件过大（${(st.size / 1024).toFixed(0)} KB）。模板文件通常只有几 KB，请确认选择的文件。`);
    const base = (file.split(/[/\\]/).pop() ?? 'tpl').replace(/\.(tex|css)$/i, '');
    return importTemplateChecked(
      {
        id: freeTemplateId(base),
        name: meta?.name?.trim() || base,
        engine: latex ? 'latex' : 'html',
        content: readFileSync(file, 'utf8'),
        source: meta?.source,
        license: meta?.license,
      },
      { pdf: hostPdf, renderer: 'webkit' },
    );
  });
  on('templates:remove', (id: string) => {
    const gone = removeTemplate(id);
    if (gone) dropPreviews(id);
    return gone;
  });

  // ── 简历版本与采用（plan S1.2）─────────────────────────────────────────
  //
  // 「采用」是一个明确的人工动作：生成很便宜，所以一个岗位下会躺着好几版，
  // 文件名还长得差不多。采用把其中一版钉死成「要发给这家的那一份」，
  // 于是记录投递时不用再去文件夹里认一次。
  on('resume:versions', (jobId?: string) =>
    ucResume.listVersions(getDb(), jobId ? { jobId } : {}));
  on('resume:version-bullets', (id: string) => ucResume.versionBullets(getDb(), id));
  on('resume:adopted-for', (jobId: string) => ucResume.adoptedFor(getDb(), jobId));
  on('resume:adopt', (id: string) => ucResume.adoptVersion(getDb(), id));
  on('resume:unadopt', (id: string) => ucResume.unadoptVersion(getDb(), id));
  on('resume:diff', (a: string, b: string) => ucResume.diffVersions(getDb(), a, b));

  // 简历初筛：这一版简历投这个岗，第一印象几分。
  // 和岗位打分是两个问题 —— 前者问「他们会不会给我面试机会」，
  // 后者问「我该不该投」。合成一个分数就再也分不清是岗位不合适
  // 还是简历没讲清楚。
  on('resume:screen', (versionId: string, skeletonOnly?: boolean) =>
    screenResume(getDb(), { resumeVersionId: versionId, extraTech: ucExtraTech(), skeletonOnly }));
  on('resume:screens', (versionId: string) => screensFor(getDb(), versionId));
  
  /**
   * 生成好的简历 HTML，给界面内预览用。
   *
   * 以前只能「打开 HTML」跳去浏览器，于是改一版就要切一次窗口 ——
   * 而看简历这件事本来就是边看边改。
   *
   * 路径必须落在 out/ 里面。这个通道会把文件内容原样送进渲染层，
   * 不限制的话它就成了一个「读任意本地文件」的接口（plan S0.6 明确要挡的）。
   */
  on('resume:preview', (file: string) => {
    const abs = pathMod.resolve(file);
    const root = pathMod.resolve(paths.out);
    if (abs !== root && !abs.startsWith(root + pathMod.sep)) {
      throw new Error('只能预览生成的文件');
    }
    if (!abs.endsWith('.html')) throw new Error('只能预览 HTML 文件');
    return readFileSync(abs, 'utf8');
  });

  // ── 主张确认工作台（plan-v2 A1）────────────────────────────────────────
  //
  // 改状态一律走 setClaimField：库、事件、文件三者同生共死（§11.4）。
  // 责任等级不在这里改 —— 它只能由真实面试的结果改，或者在复盘页撤销。
  on('claims:list', () => ucClaims.listClaims(getDb()));
  on('claims:stats', () => ucClaims.claimStats(getDb()));
  on('claims:set-status', (id: string, status: string, note?: string) =>
    ucClaims.setStatus(getDb(), id, status as never, note),
  );
  on('claims:set-wording', (id: string, wording: string) =>
    ucClaims.setWording(getDb(), id, wording),
  );
  on('claims:set-boundary', (id: string, text: string) => ucClaims.setBoundary(getDb(), id, text));
  on('claims:set-details', (id: string, details: ucClaims.ClaimDetailsInput) =>
    ucClaims.setDetails(getDb(), id, details));
  // 要点的另外两个来源（2026-10-13）：手写一条、从旧简历导入。都只建「待确认」
  on('claims:sections', () => ucClaims.claimSections());
  on('claims:create', (draft: ucClaims.ClaimDraftInput) => ucClaims.createClaim(getDb(), draft));
  on('claims:extract-resume', (text: string) => ucClaims.extractResume(getDb(), text));
  on('claims:import-resume', (input: { text: string; items: ResumeImportPick[] }) =>
    ucClaims.importResume(getDb(), input));
  on('claims:undo', (eventId: number, note?: string) => ucClaims.undo(getDb(), eventId, note));
  // 改责任等级只有这一条路。空理由由 setLevel 自己挡 —— 挡在 core 里，换外壳也绕不开
  on('claims:set-level', (id: string, level: ResponsibilityLevel, note: string) =>
    ucClaims.setLevel(getDb(), id, level, note));
  on('claims:auto-edits', () => ucClaims.autoEdits(getDb()));
  on('claims:review-auto-edit', (eventId: number, decision: 'kept' | 'reverted', note: string) => {
    ucClaims.reviewAutoEdit(getDb(), eventId, decision, note);
    return true;
  });
  // 准备度的补偿事件。理由必填由 reviseReadiness 自己挡，这里不再抄一遍
  on('claims:revise-readiness', (id: string, readiness: 'solid' | 'shaky' | 'failed', note: string) =>
    reviseReadiness(getDb(), { claimId: id, readiness, note }));

  // ── 长任务：可取消、可查（code-review R10）────────────────────────────
  //
  // 克隆一个大仓库要几分钟，中途改主意是常态。注册表存的是 AbortController，
  // 取消之后底层进程收 SIGTERM，写了一半的目录由各自的实现清掉。
  on('tasks:list', () => [...tasks.keys()]);
  on('tasks:cancel', (kind: string) => {
    const c = tasks.get(kind);
    if (!c) return false;
    c.abort();
    return true;
  });

  // ── 代码仓库（DESIGN §5.5）─────────────────────────────────────────────
  //
  // 单独一条通道，不塞进 facts:read：算归因要读整部 git log，
  // 一个大仓库能读上几秒。放进 facts:read 的后果是整个事实库页面跟着卡住。
  //
  // 这里不做 GitHub OAuth：私有仓库靠你本机已有的凭据（gh / git credential helper），
  // 我们不碰、不存、也不转发 token。
  on('repos:list', () => repoStatuses({ maxCommits: 3000 }));
  // 从你自己的 GitHub 里挑，而不是手打地址。借的是本机 gh 已经登录的身份 ——
  // 我们一行凭据都不经手。没装 gh 不是错误，是一种状态，所以返回原因给界面写提示。
  // 三档：gh（凭据不经我们的手）→ PAT（存密钥文件）→ 匿名（只列公开仓库）。
  // 匿名档的用户名从档案里已有的 GitHub 地址取，不再单独要一遍。
  const profileGithub = (): string | null => {
    try {
      return readProfileDraft().fields?.github ?? null;
    } catch {
      return null;
    }
  };
  on('repos:gh-status', () => ghStatus({ profileGithub: profileGithub() }));
  on('repos:gh-list', async () => {
    const mine = new Set((await repoStatuses()).map((r) => r.full_name));
    const rows = await listMyRepos(100, { profileGithub: profileGithub() });
    return rows.map((r) => ({ ...r, imported: mine.has(r.fullName) }));
  });
  // token 只进密钥文件。这个通道只收不发 —— 没有任何一条 IPC 能把它读回来。
  on('repos:gh-save-token', (t: string) => ghSaveToken(t));
  on('repos:gh-forget-token', () => ghForgetToken());
  // 压缩包：没有提交历史 → 做不了归因，只能出结构和解读。
  on('repos:import-archive', async (input: { file: string; name?: string; visibility?: string }) => {
    const r = await runTask('import-archive', (signal) =>
      importArchiveRepo(input.file, {
        name: input.name,
        visibility: (input.visibility ?? 'private') as 'public' | 'private' | 'nda',
        signal,
      }),
    );
    return { fullName: r.entry.full_name, files: r.files, bytes: r.bytes };
  });
  on('repos:add-local', (input: { localPath: string; visibility?: string; authors?: string[] }) =>
    addLocalRepo({
      localPath: input.localPath,
      visibility: (input.visibility ?? 'private') as 'public' | 'private' | 'nda',
      authors: input.authors,
    }),
  );
  // 克隆要跑很久（完整历史，归因要用）。它必须真的是异步的：
  // 原来写的是 `Promise.resolve(cloneRepo(...))`，而同步函数在 Promise
  // 被创建之前就跑完了 —— 主进程照样卡住，界面上那句「克隆中」
  // 只是渲染进程还在动（code-review R10）。
  on('repos:clone', (input: { ref: string; visibility?: string; authors?: string[] }) =>
    runTask('clone', async (signal) => {
      const r = await cloneRepo(input.ref, {
        visibility: (input.visibility ?? 'private') as 'public' | 'private' | 'nda',
        authors: input.authors,
        signal,
      });
      return { fullName: r.entry.full_name, localPath: r.localPath, via: r.via, alreadyThere: r.alreadyThere };
    }),
  );
  on('repos:set', (fullName: string, patch: Record<string, unknown>) =>
    updateRepo(fullName, patch as never),
  );
  on('repos:set-visibility', (fullName: string, visibility: 'public' | 'private' | 'nda') => {
    updateRepo(fullName, { visibility } as never);
    return true;
  });
  on('repos:remove', (fullName: string) => {
    // 扫描结果绑在仓库上，仓库没了它也就没有意义了
    ucRepomap.dropScan(fullName);
    return removeRepo(fullName);
  });

  // ── 项目解析：扫描 → 逐模块解读 → 候选主张（plan S1.1）──────────────────
  //
  // 三个通道而不是一个「一键解析」，因为中间那步要调模型：六个模块可能跑几分钟，
  // 做成黑盒就既看不到进度也喊不了停。渲染层驱动循环，每个模块一次往返。
  //
  // 取消的语义要说准：它在下一个模块开始前生效，杀不掉已经发出去的那次请求。
  // 界面上就是这么写的，不写成「立即停止」。
  on('repomap:scan', (fullName: string, opts?: { minShare?: number; minCommits?: number; maxCommits?: number }) =>
    runTask('repo-scan', () => ucRepomap.scan(getDb(), fullName, opts ?? {})),
  );
  on('repomap:session', (fullName: string) => ucRepomap.sessionOf(fullName));
  on('repomap:explain', (fullName: string, modulePath: string, maxFiles?: number) =>
    ucRepomap.explain(getDb(), fullName, modulePath, { maxFiles }),
  );
  on('repomap:propose', (fullName: string, force?: boolean) =>
    ucRepomap.propose(getDb(), fullName, { force: Boolean(force) }),
  );

  // ── 代码地图 ──────────────────────────────────────────────────────────
  //
  // 地图的载荷是结构摘要（路径、模块名、import 边），不含一行文件内容 ——
  // 所以它有自己的敏感级 `map_visibility`，可以单独放宽而不动 code_analysis。
  //
  // `repomap:map-preview` 存在的唯一理由是：放宽之前得让人看见要发什么。
  // 「相信我，只有结构」和「这就是全文，你自己看」是两回事。
  on('repomap:map-preview', (fullName: string) => ucRepomap.mapPreview(fullName));
  on('repomap:map', (fullName: string, skeletonOnly?: boolean) =>
    runTask('repo-map', (signal) =>
      ucRepomap.buildMap(getDb(), fullName, { skeletonOnly: Boolean(skeletonOnly), signal }),
    ),
  );
  // 只收仓库名，路径在这里算 —— 于是这个通道天然打不开别的文件。
  on('repomap:open-map', async (fullName: string) => {
    const file = ucRepomap.mapFileOf(fullName);
    if (!existsSync(file)) throw new Error('尚未生成该仓库的结构图。');
    const err = await host('host:open-path', [file]);
    if (err) throw new Error(err);
    return true;
  });

  // 目录选择框。仓库接入要的是一个目录，不是一个文件。
  
  // ── 备份与恢复（plan S0.1）─────────────────────────────────────────────
  //
  // 打包后的应用没有命令行，而「我的数据还在吗」恰恰是最不该只能在终端里
  // 回答的问题。所以这三条通道要能独立走完整个流程。
  //
  // 路径不经过渲染层：目录从原生对话框来，主进程记住它，恢复时再用。
  // 渲染层既不传路径也拿不到路径（同 plan S0.6 的「拒绝任意本地路径」）。
  let pickedBackup: string | null = null;
  /** 上一次选中的 Markdown。路径留在主进程，渲染层拿不到也传不了 */
  let pickedMd: string | null = null;

  on('backup:create', async (opts?: { withAudio?: boolean }) => {
    const dest = await host('host:pick-dir', [{ title: '选一个空目录放备份', createDirectory: true }]);
    if (!dest) return null;
    const out = await createBackup(dest, { db: getDb(), withAudio: opts?.withAudio });
    return {
      dest: out.dest,
      fileCount: out.fileCount,
      bytes: out.bytes,
      counts: out.manifest.counts,
      excluded: out.manifest.excluded,
    };
  });

  on('backup:pick', async () => {
    const dir = await host('host:pick-dir', [{ title: '选择一份备份' }]);
    if (!dir) return null;
    // 先核对再记住：记住一份核不过的备份，等于把问题推到点「恢复」那一刻
    const v = verifyBackup(dir);
    pickedBackup = v.ok ? dir : null;
    return {
      dir,
      ok: v.ok,
      createdAt: v.manifest.createdAt,
      counts: v.manifest.counts,
      fileCount: Object.keys(v.manifest.files).length,
      schemaHead: v.manifest.schemaHead,
      missing: v.missing.slice(0, 5),
      corrupt: v.corrupt.slice(0, 5),
      extra: v.extra.length,
    };
  });

  /**
   * 恢复，然后重启。
   *
   * 重启不是偷懒：这个进程手里攥着一个指向 `data/assit.sqlite` 的打开句柄，
   * 而恢复会把整个目录挪走再放一个新的进来。不重启的话，之后每一次写入
   * 都写到一个已经被挪走的文件里 —— 界面一切正常，改动全部落在孤儿文件上。
   */
  on('backup:restore', async () => {
    if (!pickedBackup) throw new Error('请先选择备份');
    const pressed = await host('host:confirm', [{
      title: '确认恢复',
      message: '用这份备份替换当前数据？',
      detail:
        `当前的 ${paths.data} 会被整个挪到旁边（不会删），然后应用重启。\n\n` +
        'API key 和 GitHub token 不在备份里，恢复后要重新填一次。',
      confirmLabel: '恢复并重启',
    }]);
    if (pressed !== 1) return null;

    // 先关库再动目录：句柄还开着的时候挪走文件，后果见上面那段
    db?.close();
    db = null;
    const r = restoreBackup(pickedBackup, paths.data, { force: true });
    // 重启由外壳做。sidecar 自己退不掉宿主，也不该知道宿主怎么重启
    await host('host:relaunch', []);
    return { movedAside: r.movedAside, invalidated: r.invalidated };
  });

  // ── 设置（DESIGN §10）─────────────────────────────────────────────────
  // 打包后的应用没有命令行，所以「缺了就补一份」必须能在界面里发生。
  // 只补缺的，绝不覆盖已有文件。
  on('facts:ensure', (which: string[]) => {
    const r = scaffold(false, which);
    return { created: r.created.length, backedUp: r.backedUp.length };
  });

  // 通道 0：粘贴入库。零风险、覆盖一切平台，而且是桌面端唯一
  // 不依赖采集器就能往池子里加岗位的路径。
  on('jobs:paste', (input: {
    jdText: string; url?: string; company?: string; title?: string; city?: string; salaryRaw?: string;
  }) => ucIngest.pasteJob(getDb(), input));

  // 原生文件选择框。渲染进程拿不到真实路径（浏览器的 File 只给文件名），
  // 而记录一次投递需要读那个 PDF 的字节。
  
  on('drill:add', (input: {
    content: string; topic?: string; sourceType: string; sourceRef: string;
    kind?: QuestionKind; difficulty?: 'easy' | 'medium' | 'hard' | null; url?: string | null;
    answerStandard?: string; answerMine?: string;
  }) => addQuestion(getDb(), { ...input, sourceType: input.sourceType as never }));

  // ── 设置：模型接入点 ───────────────────────────────────────────────────
  //
  // 这一页只做一件事：把 API 配起来。只能看不能改的东西（路由表、隐私约束、
  // 版本号）不往这里堆，否则唯一需要操作的那件事会淹在解释文字中间。
  on('settings:read', async () => {
    let entries: ProviderEntry[] = [];
    let configError: string | null = null;
    try {
      entries = readProviderConfig().providers;
    } catch (e) {
      configError = (e as Error).message;
    }

    // 每个接入点会被哪些任务用到。配了却没人用的接入点是个摆设，
    // 而这一列就是「它真的接上了」的凭证。
    const routes: Record<string, { provider: string; fallback: string[] }> =
      configError ? {} : routesWithConfig();
    const usedBy = (id: string): string[] =>
      Object.entries(routes)
        .filter(([, r]) => r.provider === id)
        .map(([task]) => task);

    const providers = entries.map((e) => {
      const spec = providerSpecOf(e);
      let hasKey = false;
      let hint: string | null = null;
      try {
        const k = readProviderKey(e.id);
        hasKey = Boolean(k);
        hint = keyHint(k);
      } catch {
        /* 读不到就是没配，不该让整页打不开 */
      }
      return {
        id: e.id,
        label: e.label,
        protocol: e.protocol,
        baseUrl: e.base_url,
        model: e.model,
        enabled: e.enabled,
        routeId: spec.id,
        kind: spec.kind,
        maxVisibility: spec.max_visibility,
        localEngine: e.local_engine ?? null,
        acceptsPrivate: e.accepts_private,
        acceptsRecordings: e.accepts_recordings,
        audioModel: e.audio_model ?? null,
        // 地址是不是回环，和「够不够 nda」分开给。界面要能说清
        // 「地址够了，但你没说明这上面跑的是什么」这个中间状态
        loopback: visibilityForEndpoint(normalizeBaseUrl(e.base_url)).kind === 'local',
        hasKey,
        keyHint: hint,
        usedFor: usedBy(spec.id),
      };
    });

    // 配置读不了时照样探：「这台机器上有没有 Ollama」和那个 YAML 坏没坏是两件事
    const local = await localInferenceStatus({ version: 1, providers: entries });

    return {
      providers,
      local,
      configError,
      // 只回 dbPath，而且只给「在访达中显示」用。
      // 打包后的应用不该把文件系统路径印在界面上 —— 那是开发者视角。
      dbPath: paths.db,
    };
  });

  function toEntry(p: any): ProviderEntry {
    return {
      id: String(p.id ?? '').trim(),
      label: String(p.label ?? '').trim(),
      protocol: p.protocol === 'anthropic' ? 'anthropic' : 'openai',
      base_url: String(p.baseUrl ?? '').trim(),
      model: String(p.model ?? '').trim(),
      enabled: p.enabled !== false,
      // 只有回环地址才收这一项。非回环地址填了也不该给 nda ——
      // 存下来会变成一句看着像生效、其实不生效的配置
      local_engine:
        visibilityForEndpoint(normalizeBaseUrl(String(p.baseUrl ?? '').trim())).kind === 'local'
          ? (ENGINES.includes(p.localEngine) ? p.localEngine : undefined)
          : undefined,
      accepts_private: p.acceptsPrivate === true,
      // Anthropic 协议没有转写接口：存下来会变成一句看着像生效、其实不生效的配置
      accepts_recordings: p.protocol !== 'anthropic' && p.acceptsRecordings === true,
      audio_model:
        p.protocol !== 'anthropic' && String(p.audioModel ?? '').trim()
          ? String(p.audioModel).trim()
          : undefined,
    };
  }

  const ENGINES = ['ollama', 'lmstudio', 'vllm', 'llamacpp', 'other'];

  /**
   * 存一个接入点。key 在这一跳里走完最后一段路进密钥文件，之后再也不出现 ——
   * 读回来的永远只有「配了没有」和尾四位。
   */
  on('providers:save', (p: any, key: string | null) => {
    const e = toEntry(p);
    if (!e.id) throw new Error('请填写名称');
    if (!e.base_url) throw new Error('请填写地址');
    const cfg = readProviderConfig();
    const i = cfg.providers.findIndex((x) => x.id === e.id);
    if (i >= 0) cfg.providers[i] = e;
    else cfg.providers.push(e);
    saveProviderConfig(cfg);
    // null = 没动过这一栏，保留已存的；空串 = 明确要求删掉。
    if (key !== null) saveProviderKey(e.id, key);
    return true;
  });

  on('providers:remove', (id: string) => {
    const cfg = readProviderConfig();
    cfg.providers = cfg.providers.filter((x) => x.id !== id);
    saveProviderConfig(cfg);
    forgetProvider(id); // 删了接入点还留着 key，是把一个秘密忘在了密钥文件里
    return true;
  });

  on('providers:test', (p: any) => {
    const e = toEntry(p);
    return probeProvider(e, readProviderKey(e.id));
  });

  on('providers:models', (p: any) => {
    const e = toEntry(p);
    return listModels(e, readProviderKey(e.id));
  });

  // 本机推理只有这一个写入口：人在「Ollama」那一行亲手挑了一个模型。
  // 探测（settings:read）从不写配置 —— 探到了也不替人挑
  on('providers:use-local', (engine, model) => useLocalModel(engine, model));

  // ── 专项练习（DESIGN §9.4）──────────────────────────────────────────────
  // 职能族从 rubric 的 target_roles 来：你投后端，就先看后端那几块，
  // 而不是把前端工程化也摊在你面前。读不到就不过滤 —— 少了个排序，不是坏了。
  const myRoles = (): string[] => ucTargetRoles();

  // ── 技术学习路线（DESIGN §9.6）─────────────────────────────────────────
  //
  // 路线里只有指针和我自己写的练习题面，没有任何第三方站点的内容：
  // JavaGuide / 卡码笔记 / 廖雪峰都是有版权的，抄进来既违规又会立刻过时。
  on('tracks:board', () => trackBoard(getDb(), ucExtraTech()));
  on('tracks:add-exercise', (trackId: string, stageId: string, exerciseId: string) =>
    addExerciseToLibrary(getDb(), trackId, stageId, exerciseId),
  );
  on('tracks:add-point', (trackId: string, stageId: string, index: number) =>
    addPointToLibrary(getDb(), trackId, stageId, index),
  );

  // ── 面试复盘（DESIGN §8.6）────────────────────────────────────────────
  // 面完当天你记得最清楚，一周后就只剩「那场不太行」，所以入口要好按。
  on('iv:sessions', () => listSessions(getDb()));
  // 面经 → 练习。这条路以前不存在：面完一场记下来的题进不了复习队列，
  // 而那恰恰是最该复习的一批 —— 有人真的拿它筛过你。
  on('iv:absorb-turn', (turnId: string, answerStandard?: string) =>
    absorbTurn(getDb(), turnId, { answerStandard }));
  on('iv:absorb-session', (sessionId: string) => absorbSession(getDb(), sessionId));
  on('iv:absorbed', (sessionId: string) => absorbedIn(getDb(), sessionId));
  on('iv:start', (input: { kind: string; label: string; jobId?: string | null; recordingId?: string | null }) => {
    if (!input.label?.trim()) throw new Error('请填写面试名称，例如「某某科技 · 后端一面」');
    return startSession(getDb(), { ...input, kind: input.kind as never, label: input.label.trim() });
  });
  on('iv:turns', (sessionId: string) => sessionTurns(getDb(), sessionId));
  on('iv:add-turn', (input: { sessionId: string; question: string; claimId?: string | null }) => {
    if (!input.question?.trim()) throw new Error('请填写题目');
    return addTurn(getDb(), { ...input, question: input.question.trim() });
  });
  on('iv:answer', (input: { turnId: string; answer: string; verdict: string }) =>
    recordAnswer(getDb(), { ...input, verdict: input.verdict as never }),
  );
  on('iv:analyze', (sessionId: string, redo: boolean) =>
    analyzeSession(getDb(), sessionId, { redo }),
  );
  // 公开导出的唯一入口：逐轮审阅。新内容一律 private —— 不挂主张
  // 也不等于可公开，那正是最容易脱口而出内部信息的一类回答（R11）。
  on('iv:mark-public', (turnId: string) => markTurnPublic(getDb(), turnId));
  on('iv:unmark-public', (turnId: string) => { unmarkTurnPublic(getDb(), turnId); return true; });
  on('iv:writeup', (sessionId: string, publicOnly: boolean) =>
    saveWriteup(getDb(), sessionId, { publicOnly }),
  );

  // ── 平台闸门 ──────────────────────────────────────────────────────────
  // 首轮闸门是需要人动手的事，所以它必须出现在「今日」里，
  // 而不是只活在一条命令行输出里。
  on('guard:list', () =>
    ucGuard.board(getDb()).map((st) => ({
      platform: st.platform,
      locked: st.locked,
      lockKind: st.kind,
      lockReason: st.reason,
      usedToday: st.usedToday,
      dailyLimit: st.dailyLimit,
      firstRunPending: st.firstRun.pending,
      firstRunAttempts: st.firstRun.attempts,
      firstRunClearedAt: st.firstRun.clearedAt,
    })),
  );

  on('guard:bless', (platform: string, note: string) => {
    const st = blessFirstRun(getDb(), platform, note ?? '');
    return { clearedAt: st.clearedAt };
  });

  on('guard:unlock', (platform: string) => {
    clearLock(getDb(), platform);
    return true;
  });

  on('practice:board', (kind: QuestionKind) => practiceBoard(getDb(), kind, myRoles()));
  on('practice:queue', (q: any) => practiceQueue(getDb(), q));
  on('practice:sources', () => practiceSources(getDb()));
  on('practice:source-rule', (rule) => setSourceRule(getDb(), rule));
  on('practice:take-cards', (input) => takeCardsFor(getDb(), input));
  on('practice:attempt', (input: any) => recordAttempt(getDb(), input));
  on('practice:history', (questionId: string) => attemptHistory(getDb(), questionId));

  
  }

export function closeDb(): void {
  db?.close();
  db = null;
}
