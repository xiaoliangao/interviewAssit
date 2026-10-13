import type { JobSource, SeekingKind } from '@assit/contract';
import type { Db } from '../db/index.js';
import type { BrowserBridge } from '../collectors/bridge/types.js';
import {
  applyTarget,
  loadSourcesFile,
  runSource,
  type SourceRunResult,
} from '../collectors/run.js';
import { saveTargetAndSchedule } from '../collectors/sources-edit.js';
import { uaMissing } from '../collectors/cn-portals.js';
import { ingestPosting, pastedPosting, reparseJobs } from '../jobs/ingest.js';
import { maintainPool, markStale, type MaintenanceReport } from '../jobs/maintain.js';
import { scoreAllJobs, type ScoredJob } from '../scoring/run.js';
import { currentProfileVersion } from '../facts/version.js';
import { readRubricDraft, saveRubricDraft } from '../facts/edit.js';
import { firstRunState, lockState } from '../guard/index.js';
import { loadRubric } from '../scoring/rubric.js';
import { extraTech } from './context.js';

/** 入库与打分：四个壳都要走的同一条路。 */

export interface PasteInput {
  jdText: string;
  url?: string;
  company?: string;
  title?: string;
  city?: string;
  salaryRaw?: string;
}

export interface PasteResult {
  outcome: string;
  jobId: string;
  postingId: string;
}

/**
 * 通道 0：粘贴一份 JD 入库。
 *
 * 零风险、覆盖一切平台，而且走的下游处理和采集器完全一样 ——
 * 这一点很重要：它意味着「手动粘的岗位」不是二等公民，打分、去重、
 * 简历生成对它一视同仁。
 */
export function pasteJob(db: Db, input: PasteInput): PasteResult {
  if (!input.jdText?.trim()) throw new Error('JD 正文不能为空');
  const r = ingestPosting(db, pastedPosting(input), { extraTech: extraTech() });
  return { outcome: r.outcome, jobId: r.jobId, postingId: r.postingId };
}

export interface CollectOptions {
  sourceId?: string;
  limit?: number;
  /**
   * 要登录的平台用哪座浏览器桥。CLI 不传（扩展桥）；图形外壳传内置浏览器 ——
   * 同一个「采一遍」，两个壳各自的浏览器
   */
  bridge?: BrowserBridge;
  trigger?: 'manual' | 'auto';
  /** 测试用：公开接口那几家走它，不碰网络 */
  fetchImpl?: typeof fetch;
}

/**
 * 采集目标合成之后的样子：招聘类型和城市来自 rubric（打分也看它们），关键词来自 sources.yaml。
 * rubric 读不了的时候不猜 —— 不带招聘类型，城市只用源自己写的。
 */
export function resolveTarget(): { hire?: SeekingKind; cities: string[]; keywords: string[]; everyHours: number } {
  const file = loadSourcesFile();
  let hire: SeekingKind | undefined;
  let cities: string[] = [];
  try {
    const profile = loadRubric().rubric.profile;
    hire = profile.seeking;
    cities = profile.cities;
  } catch {
    // 还没有 rubric：首次启动、模板没生成。采集照跑，只是不按类型筛
  }
  return { hire, cities, keywords: file.target.keywords, everyHours: file.schedule.every_hours };
}

async function runAll(db: Db, sources: JobSource[], opts: CollectOptions): Promise<SourceRunResult[]> {
  const t = resolveTarget();
  const tech = extraTech();
  const out: SourceRunResult[] = [];
  for (const s of sources) {
    out.push(await runSource(db, applyTarget(s, t), {
      limit: opts.limit ?? 200, extraTech: tech, bridge: opts.bridge, hire: t.hire, trigger: opts.trigger,
      fetchImpl: opts.fetchImpl,
    }));
  }
  // 下架标记很便宜，每轮采集之后都跑：刚采完正是「谁没再出现」最准的时候
  markStale(db);
  return out;
}

/**
 * 跑采集源。
 *
 * 单源失败不中断其他源 —— 采集器坏掉是常态不是意外：一个站改版了，
 * 不该让今天别的源一条都采不到。
 */
export async function collect(db: Db, opts: CollectOptions = {}): Promise<SourceRunResult[]> {
  const all = loadSourcesFile().sources.filter((s) => s.enabled && (!opts.sourceId || s.id === opts.sourceId));
  if (all.length === 0) {
    throw new Error('没有启用的岗位来源。请在「找岗位」→「岗位来源」中添加。');
  }
  const ran = await runAll(db, all, opts);
  // 和自动采集一样，收进来就评分。以前手动采完详情页写着「尚未按当前规则评分」，要再去点一次评分
  if (ran.some((r) => r.ingested > 0)) {
    try {
      scoreAll(db);
    } catch {
      // rubric 读不了就不打分 —— 岗位已经进池子了，打分在你下次手动点的时候补
    }
  }
  return ran;
}

// ── 采集目标与自动采集 ────────────────────────────────────────────────────

export interface CollectTargetView {
  /** rubric 读不了时是 null —— 那时采集不按类型筛 */
  seeking: SeekingKind | null;
  cities: string[];
  keywords: string[];
  /** 0 = 不自动 */
  everyHours: number;
  /** ISO 时间（带 Z）。从没自动跑过是 null */
  lastAutoAt: string | null;
  /** 下一次最早什么时候到点。没开自动、或者没有能自动跑的源是 null */
  nextAutoAt: string | null;
}

/** collector_runs 里的 datetime('now') 是不带时区的 UTC，转成 ISO 给外壳按本地时间显示 */
const isoOf = (sql: string): string => new Date(sql.replace(' ', 'T') + 'Z').toISOString();

function lastRunAt(db: Db, sourceId: string): string | null {
  const r = db.prepare('SELECT MAX(finished_at) t FROM collector_runs WHERE source_id = ?').get(sourceId) as
    | { t: string | null }
    | undefined;
  return r?.t ?? null;
}

export function collectTarget(db: Db, now = new Date()): CollectTargetView {
  const t = resolveTarget();
  const last = db.prepare("SELECT MAX(finished_at) t FROM collector_runs WHERE trigger = 'auto'").get() as {
    t: string | null;
  };
  let next: number | null = null;
  if (t.everyHours > 0) {
    for (const s of loadSourcesFile().sources) {
      if (!s.enabled || autoBlocker(db, s)) continue;
      const l = lastRunAt(db, s.id);
      const due = l ? new Date(isoOf(l)).getTime() + t.everyHours * 3600_000 : now.getTime();
      next = next === null ? due : Math.min(next, due);
    }
  }
  return {
    seeking: t.hire ?? null,
    cities: t.cities,
    keywords: t.keywords,
    everyHours: t.everyHours,
    lastAutoAt: last.t ? isoOf(last.t) : null,
    nextAutoAt: next === null ? null : new Date(Math.max(next, now.getTime())).toISOString(),
  };
}

/**
 * 改采集目标。招聘类型和城市写回 rubric 的 profile（打分口径跟着变，这正是要的），
 * 关键词和节奏写回 sources.yaml。
 *
 * 先把两边都校验好再写：写了一半的目标比没改更糟 ——
 * 界面上看着是新的，下一轮采集按的却是一半新一半旧。
 */
export function saveCollectTarget(
  db: Db,
  input: { seeking: SeekingKind; cities: string[]; keywords: string[]; everyHours: number },
): CollectTargetView {
  const { file, profile } = readRubricDraft();
  if (!file) throw new Error('还没有 rubric 文件，先在事实库里把「你要找什么」填一遍。');
  const cities = [...new Set(input.cities.map((c) => c.trim()).filter(Boolean))];
  saveRubricDraft({ ...profile, seeking: input.seeking, cities });
  saveTargetAndSchedule({ keywords: input.keywords, everyHours: input.everyHours });
  return collectTarget(db);
}

/**
 * 这个源为什么不能自动跑。能跑返回 null。
 *
 * 要登录的平台有两条额外的线：首轮必须由人点一次、看过放行（闸门的意义就是
 * 「开大水龙头之前你看了一眼」，自动跑首轮等于没有闸门）；风控锁着就不碰。
 */
function autoBlocker(db: Db, s: JobSource): string | null {
  if (s.platform !== 'cdp') return null;
  if (firstRunState(db, s.site).pending) return '需先手动完成首次采集，并在「今日」确认';
  if (lockState(db, s.site).locked) return '遇到风控验证，采集已暂停';
  return null;
}

export interface AutoTickResult {
  everyHours: number;
  ran: SourceRunResult[];
  skipped: { sourceId: string; reason: string }[];
  /** 这一轮有新东西进来时顺手打的分。0 = 没打（没新东西，或者 rubric 读不了） */
  scored: number;
  /** 这一拍让过去了（别的采集正在跑）就是 null */
  maintenance: MaintenanceReport | null;
}

/**
 * 自动采集的一拍。外壳每隔几分钟敲一次，到没到点、哪些源能跑都在这里判断 ——
 * 外壳只负责「敲」（DESIGN：外壳保留短操作与调度），不知道任何一条规则。
 *
 * userActive：你此刻正在用这个应用。要登录的平台采集时会把内置浏览器翻到前面，
 * 你正打着字的时候不做这件事，等下一拍。公开接口那几家没有界面，照跑。
 *
 * 维护也挂在这一拍上（它自己限 20 小时一次）：应用开着就会被照顾到，
 * 不用另起一个定时器。
 */
export async function autoTick(
  db: Db,
  opts: { bridge?: BrowserBridge; userActive?: boolean; now?: Date; fetchImpl?: typeof fetch } = {},
): Promise<AutoTickResult> {
  const now = opts.now ?? new Date();
  const { everyHours } = resolveTarget();
  const skipped: AutoTickResult['skipped'] = [];
  const due: JobSource[] = [];

  if (everyHours > 0) {
    for (const s of loadSourcesFile().sources) {
      if (!s.enabled) continue;
      const l = lastRunAt(db, s.id);
      if (l && new Date(isoOf(l)).getTime() + everyHours * 3600_000 > now.getTime()) continue;
      if (uaMissing(s)) { skipped.push({ sourceId: s.id, reason: '需开启「使用浏览器 UA」' }); continue; }
      const blocked = autoBlocker(db, s);
      if (blocked) { skipped.push({ sourceId: s.id, reason: blocked }); continue; }
      if (s.platform === 'cdp' && opts.userActive) {
        skipped.push({ sourceId: s.id, reason: '你正在用应用，等你停下来再开浏览器' });
        continue;
      }
      if (s.platform === 'cdp' && !opts.bridge) {
        skipped.push({ sourceId: s.id, reason: '没有浏览器可借' });
        continue;
      }
      due.push(s);
    }
  }

  const ran = due.length
    ? await runAll(db, due, { bridge: opts.bridge, trigger: 'auto', fetchImpl: opts.fetchImpl })
    : [];
  let scored = 0;
  if (ran.some((r) => r.ingested > 0)) {
    try {
      scored = scoreAll(db).count;
    } catch {
      // rubric 读不了就不打分 —— 岗位已经进池子了，打分在你下次手动点的时候补
    }
  }
  return { everyHours, ran, skipped, scored, maintenance: maintainPool(db, { now }) };
}

export interface ScoreAllResult {
  count: number;
  rubricVersion: string;
  rubricFile: string;
  profileVersion: string;
  scored: ScoredJob[];
}

/** 全量打分。rubric 加载不了就抛 —— 没有规则时「打了分」才是最坏的结果。 */
export function scoreAll(
  db: Db,
  opts: { force?: boolean; jobId?: string; rubricName?: string } = {},
): ScoreAllResult {
  const loaded = loadRubric(opts.rubricName);
  const profileVersion = currentProfileVersion();
  const scored = scoreAllJobs(db, loaded, {
    profileVersion,
    force: Boolean(opts.force),
    jobId: opts.jobId,
  });
  return {
    count: scored.length,
    rubricVersion: loaded.version,
    rubricFile: loaded.file,
    profileVersion,
    scored,
  };
}

/** 用当前词表重新解析已入库的 JD（改了技术词表或解析规则之后要跑）。 */
export function reparse(db: Db, opts: { jobId?: string } = {}): ReturnType<typeof reparseJobs> {
  return reparseJobs(db, { extraTech: extraTech(), jobId: opts.jobId });
}
