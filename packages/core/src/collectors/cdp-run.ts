import type { JobSource, Posting, SeekingKind } from '@assit/contract';
import {
  FIRST_RUN_POSTINGS,
  GuardBlocked,
  firstRunState,
  reserve,
  record,
  trip,
  type Budget,
} from '../guard/index.js';
import type { Db } from '../db/index.js';
import { SCROLL_JS } from '../web/scripts.js';
import { AgentBrowserCliBridge, type BrowserBridge } from './bridge/index.js';
import {
  CdpNotImplemented,
  DETAIL_SUFFIX,
  DomModeUnsupported,
  LoginRequired,
  type CapturedResponse,
  type CdpSite,
  type DomMatcher,
  type RiskVerdict,
  type SiteMatcher,
} from './cdp.js';
import { bossMatcher, job51Matcher } from './matchers.js';
import type { CollectResult } from './platforms.js';

/**
 * 通道 B 的内核（DESIGN §4.2）—— 平台无关。
 *
 * 一份内核 + 每平台一个 matcher。BOSS 和 51job 的区别只在
 * 「旁听哪个 URL、JSON 怎么翻」，其余全在这里：
 *
 *   导航真实搜索页 → 滚动加载 → 旁听页面自己的响应 → 节奏 → 风控 → 归一化
 *
 * 零注入。 工具不发任何请求。原因是 boss-zhipin-scraper issue #53 的教训：
 * 程序注入的 XHR 与页面自身请求特征不同，会被识别为异常环境（code 37）。
 * 顺带解决了另外两件事 —— BOSS 的字体混淆是渲染层的，接口返回本来就是明文；
 * 51job 的 acw_sc__v2 / 瑞数参数 / HMAC 签名由页面 JS 自己算好。
 */

export const SITE_MATCHERS: Partial<Record<CdpSite, SiteMatcher>> = {
  boss: bossMatcher,
  '51job': job51Matcher,
};

export interface CdpRunOptions {
  bridge?: BrowserBridge;
  /** 招聘类型（rubric 的 profile.seeking），进搜索地址 */
  hire?: SeekingKind;
  budget?: Budget;
  /** 列表页之间的随机停顿。节奏是防线的一部分，但不能替代「停」 */
  paceMs?: [number, number];
  /** 每个关键词滚几屏 */
  scrolls?: number;
  limit?: number;
  onProgress?: (msg: string) => void;
  /** 测试用：跳过真实等待 */
  sleepImpl?: (ms: number) => Promise<void>;
  /**
   * 读页面模式下详情页之间的停顿。DESIGN §4.4：列表页之间 5–10 秒、详情页之间 10–25 秒 ——
   * 详情页是一页一页点开的，比翻列表更像「一个人在看」，节奏要更慢
   */
  detailPaceMs?: [number, number];
  /**
   * 读页面模式下这一轮最多开几个详情页。每日上限另由 AccessGuard 的 perStage.detail 管；
   * 这一条管的是「一次采集别跑上半小时」—— 界面上那个「采集中…」是挡着按钮的
   */
  detailLimit?: number;
  /** 读页面模式下等页面渲染好的上限。到点还没好就照读 —— 认不出的结构会显式报出来 */
  readyTimeoutMs?: number;
}

const realSleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

function pace([lo, hi]: [number, number]): number {
  return lo + Math.random() * Math.max(0, hi - lo);
}

export class RiskTripped extends Error {
  constructor(readonly site: string, readonly reason: string) {
    super(
      `${site} 命中风控，已停止采集：${reason}\n` +
        '采集已暂停，需手动恢复。',
    );
    this.name = 'RiskTripped';
  }
}

export async function collectViaCdp(
  db: Db,
  source: Extract<JobSource, { platform: 'cdp' }>,
  opts: CdpRunOptions = {},
): Promise<CollectResult> {
  const m = SITE_MATCHERS[source.site];
  if (!m) throw new CdpNotImplemented(source.site);

  const bridge = opts.bridge ?? new AgentBrowserCliBridge();
  const sleep = opts.sleepImpl ?? realSleep;
  const paceRange = opts.paceMs ?? source.pace_ms ?? [5000, 10_000];
  // 首轮闸门：这个平台第一次跑，只开一页、只收一条，不滚动。
  // 「少一点」不是闸门，1 才是 —— 你要看的是「这条流水线通不通、
  // 拿回来的到底长什么样」，那一条就够了，而多的每一条都是多余的暴露。
  const firstRun = firstRunState(db, source.site).pending;
  const scrolls = firstRun ? 0 : (opts.scrolls ?? 3);
  const limit = firstRun ? FIRST_RUN_POSTINGS : (opts.limit ?? 200);
  if (firstRun) {
    opts.onProgress?.(
      `${source.site} 首次采集：只打开 1 页列表、收录 ${FIRST_RUN_POSTINGS} 条。确认结果后恢复正常采集。`,
    );
  }

  const health = await bridge.health();
  if (!health.ok) throw new Error(`浏览器桥不可用：${health.detail}`);

  // 旁听不了网络的桥（内置浏览器的 WebKit）改走读页面模式。没实现能力探测的桥
  // （扩展桥）按能旁听算 —— 下面那条旁听路径对它一字不变
  const caps = bridge.capabilities ? await bridge.capabilities() : null;
  if (caps && !caps.netListen) {
    if (!m.dom) throw new DomModeUnsupported(m.label, caps.engine);
    return collectViaDom(db, source, m, m.dom, bridge, {
      opts, sleep, paceRange, firstRun, scrolls, limit,
    });
  }

  const keywords = source.keywords.length > 0 ? source.keywords : [''];
  const cities = source.cities.length > 0 ? source.cities : [undefined];
  const postings: Posting[] = [];
  const rejected: CollectResult['rejected'] = [];
  const seen = new Set<string>();
  let fetched = 0;

  outer: for (const kw of keywords) {
    for (const city of cities) {
      // 先记账再开页。 反过来的话，崩在半路那次不算数，
      // 于是「崩溃 → 重试」循环能完整绕开预算。
      try {
        reserve(db, source.site, { stage: 'list', action: 'search', budget: opts.budget });
      } catch (e) {
        if (e instanceof GuardBlocked) {
          rejected.push({ reason: `闸门拦下：${e.message.split('\n')[0] ?? ''}` });
          break outer;
        }
        throw e;
      }

      const url = m.searchUrl(kw, city, opts.hire);
      opts.onProgress?.(`打开 ${url}`);
      const tab = await bridge.open(url);
      try {
        await bridge.startCapture(tab.tabId);
        for (let i = 0; i < scrolls; i++) {
          await sleep(pace(paceRange));
          // 滚动触发页面自己去加载下一页 —— 我们不发请求，只让页面发。
          await bridge.exec(tab.tabId, 'window.scrollTo(0, document.body.scrollHeight); true');
        }
        await sleep(pace(paceRange));

        const responses = await bridge.capturedResponses(tab.tabId, matchHint(m));
        for (const res of responses) {
          if (!m.matches(res.url)) continue;
          fetched += 1;

          const verdict = m.risk(res);
          if (verdict.blocked) {
            // 命中即停并上锁。绝不尝试绕过。
            trip(db, source.site, verdict.code ? 'code_37' : 'rate_limited', verdict.reason ?? '未知');
            throw new RiskTripped(m.label, verdict.reason ?? '未知');
          }

          try {
            const parsed = m.parse(res);
            for (const p of parsed) {
              if (seen.has(p.platform_job_id)) continue;
              seen.add(p.platform_job_id);
              postings.push(p);
              if (postings.length >= limit) break;
            }
            // 首轮丢掉的那些要说出来，而不是静悄悄只入库一条 ——
            // 「怎么只采到 1 个」会让人以为采集器坏了，然后去改配置。
            if (firstRun && parsed.length > postings.length) {
              rejected.push({
                reason:
                  `首次采集：本页共 ${parsed.length} 条，仅收录 ${postings.length} 条。` +
                  '确认结果后，下次将全部收录。',
              });
            }
          } catch (e) {
            // 结构不认识不硬猜，但也不因此上锁 —— 改版和风控是两回事，
            // 混在一起会让「平台改版」误触发一个只能手动解的锁。
            rejected.push({ reason: (e as Error).message.split('\n')[0] ?? '解析失败' });
          }
        }
        record(db, source.site, 'ok', `${postings.length} 条`);
      } finally {
        await bridge.stopCapture(tab.tabId);
        await bridge.close(tab.tabId);
      }
      if (postings.length >= limit) break outer;
    }
  }

  return { postings, rejected, fetched };
}

/** 给桥的 URL 过滤词。取 matcher 认的那个路径里最有辨识度的一段。 */
function matchHint(m: SiteMatcher): string {
  return m.site === 'boss' ? 'joblist.json' : 'search-pc';
}

// ── 读页面模式（DESIGN §4.2 ⑤）──────────────────────────────────────────────
//
// 内置浏览器的 WebKit 没有旁听通道，于是让真实页面自己翻列表、工具读渲染结果。
// 闸门一条不少：先记账再开页、首轮只开 1 页列表收 1 条不滚动（再开这一条的详情页）、命中风控立刻上锁不重试。
// 和旁听模式不同的只有「结果从哪儿读」—— 一个读响应，一个读 DOM。

interface DomRunContext {
  opts: CdpRunOptions;
  sleep: (ms: number) => Promise<void>;
  paceRange: [number, number];
  firstRun: boolean;
  scrolls: number;
  limit: number;
}

/** 命中风控：上锁、抛错。绝不尝试绕过 */
function stopOnRisk(db: Db, site: string, label: string, v: RiskVerdict): void {
  if (!v.blocked) return;
  trip(db, site, v.lock ?? 'rate_limited', v.reason ?? '未知');
  throw new RiskTripped(label, v.reason ?? '未知');
}

/** 等页面渲染好。SPA 的「加载完」只是壳子到了，卡片是之后才画出来的 */
async function waitReady(
  bridge: BrowserBridge, tabId: string, js: string,
  sleep: (ms: number) => Promise<void>, timeoutMs: number,
): Promise<void> {
  const step = 500;
  for (let waited = 0; waited < timeoutMs; waited += step) {
    if (await bridge.exec(tabId, js)) return;
    await sleep(step);
  }
}

async function collectViaDom(
  db: Db,
  source: Extract<JobSource, { platform: 'cdp' }>,
  m: SiteMatcher,
  dom: DomMatcher,
  bridge: BrowserBridge,
  ctx: DomRunContext,
): Promise<CollectResult> {
  const { opts, sleep, paceRange, firstRun, scrolls, limit } = ctx;
  const readyMs = opts.readyTimeoutMs ?? 15_000;
  const keywords = source.keywords.length > 0 ? source.keywords : [''];
  const cities = source.cities.length > 0 ? source.cities : [undefined];
  const postings: Posting[] = [];
  const rejected: CollectResult['rejected'] = [];
  const seen = new Set<string>();
  let fetched = 0;

  outer: for (const kw of keywords) {
    for (const city of cities) {
      // 先记账再开页 —— 同旁听模式，崩在半路那次也算数
      try {
        reserve(db, source.site, { stage: 'list', action: 'search', budget: opts.budget });
      } catch (e) {
        if (e instanceof GuardBlocked) {
          rejected.push({ reason: `闸门拦下：${e.message.split('\n')[0] ?? ''}` });
          break outer;
        }
        throw e;
      }

      const url = m.searchUrl(kw, city, opts.hire);
      opts.onProgress?.(`打开 ${url}`);
      const tab = await bridge.open(url);
      try {
        await waitReady(bridge, tab.tabId, dom.listReadyJs, sleep, readyMs);
        for (let i = 0; i < scrolls; i++) {
          await sleep(pace(paceRange));
          // 滚动让页面自己去加载下一页 —— 我们不发请求，只让页面发
          await bridge.exec(tab.tabId, SCROLL_JS);
        }
        await sleep(pace(paceRange));

        const raw = await bridge.exec(tab.tabId, dom.listJs);
        stopOnRisk(db, source.site, m.label, dom.pageRisk(raw));
        try {
          const parsed = dom.parseListDom(raw);
          fetched += parsed.length;
          for (const p of parsed) {
            if (seen.has(p.platform_job_id)) continue;
            seen.add(p.platform_job_id);
            postings.push(p);
            if (postings.length >= limit) break;
          }
          if (firstRun && parsed.length > postings.length) {
            rejected.push({
              reason:
                `首次采集：本页共 ${parsed.length} 条，仅收录 ${postings.length} 条。` +
                '确认结果后，下次将全部收录。',
            });
          }
        } catch (e) {
          // 没登录：整轮停下（别的关键词也是登录页），不上锁。记成 login，这一页就不算首次采集
          if (e instanceof LoginRequired) {
            record(db, source.site, 'login', '未登录');
            throw e;
          }
          // 结构认不出不上锁：改版和风控是两回事，混在一起会让改版误触发一个只能手动解的锁
          rejected.push({ reason: (e as Error).message.split('\n')[0] ?? '解析失败' });
        }
        record(db, source.site, 'ok', `${postings.length} 条`);
      } finally {
        await bridge.close(tab.tabId);
      }
      if (postings.length >= limit) break outer;
    }
  }

  // 首轮也开那一条的详情页：你要确认的是采回来的东西长什么样，只有卡片摘要等于没看到 JD 那一段
  if (postings.length === 0) return { postings, rejected, fetched };
  return { postings: await fillDetails(db, source, m, dom, bridge, ctx, postings, rejected), rejected, fetched };
}

/**
 * 逐个开详情页拿 JD 全文。开一页 reserve 一次；预算用完、或者这一轮开够了就停。
 *
 * 已经有全文的岗位不重开 —— 浪费预算。也不拿列表摘要去盖它：
 * 入库会把摘要当成「JD 改了」存一版新的，于是一条岗位的 JD 从全文退回成三行摘要。
 */
async function fillDetails(
  db: Db,
  source: Extract<JobSource, { platform: 'cdp' }>,
  m: SiteMatcher,
  dom: DomMatcher,
  bridge: BrowserBridge,
  ctx: DomRunContext,
  list: Posting[],
  rejected: CollectResult['rejected'],
): Promise<Posting[]> {
  const { opts, sleep } = ctx;
  const detailPace = opts.detailPaceMs ?? [10_000, 25_000];
  const cap = opts.detailLimit ?? 20;
  const readyMs = opts.readyTimeoutMs ?? 15_000;
  const known = new Map(
    (db.prepare('SELECT platform_job_id id, collected_by by FROM postings WHERE platform = ?')
      .all(list[0]!.platform) as { id: string; by: string | null }[]).map((r) => [r.id, r.by ?? '']),
  );

  const out: Posting[] = [];
  let opened = 0;
  let stopped = false;
  let hadFull = 0;

  for (const p of list) {
    if (known.get(p.platform_job_id)?.endsWith(DETAIL_SUFFIX)) {
      hadFull += 1;
      continue;
    }
    // 拿不到全文的收摘要。池里那份要是也只有摘要，再收一次只是刷新「最近见到」
    if (stopped || opened >= cap || !p.url) {
      out.push(p);
      continue;
    }
    await sleep(pace(detailPace));
    try {
      reserve(db, source.site, { stage: 'detail', action: 'view', budget: opts.budget });
    } catch (e) {
      if (!(e instanceof GuardBlocked)) throw e;
      rejected.push({ reason: `详情页停在这里：${e.message.split('\n')[0] ?? ''}` });
      stopped = true;
      out.push(p);
      continue;
    }
    opened += 1;
    opts.onProgress?.(`打开详情 ${p.title}`);
    const tab = await bridge.open(p.url);
    try {
      await waitReady(bridge, tab.tabId, dom.detailReadyJs, sleep, readyMs);
      const raw = await bridge.exec(tab.tabId, dom.detailJs);
      stopOnRisk(db, source.site, m.label, dom.pageRisk(raw));
      try {
        out.push(withDetail(p, dom.parseDetailDom(raw)));
        record(db, source.site, 'ok', p.platform_job_id);
      } catch (e) {
        if (e instanceof LoginRequired) {
          // 列表读得到、详情要登录：后面的详情页也一样，不再开
          record(db, source.site, 'login', p.platform_job_id);
          rejected.push({ reason: `详情页停在这里：${e.message}` });
          stopped = true;
          out.push(p);
          continue;
        }
        rejected.push({ reason: `详情页「${p.title}」：${(e as Error).message.split('\n')[0] ?? '解析失败'}` });
        record(db, source.site, 'unrecognized', p.platform_job_id);
        out.push(p);
      }
    } finally {
      await bridge.close(tab.tabId);
    }
  }

  if (hadFull > 0) rejected.push({ reason: `${hadFull} 条池里已经有 JD 全文，没有重开详情页` });
  return out;
}

/** 列表那条 + 详情页读到的。身份相关的字段（公司、职位、城市）以列表为准，身份键才稳定 */
function withDetail(list: Posting, d: Posting): Posting {
  const tech = [...new Set([
    ...((list.attrs.tech_stack?.value as string[] | null) ?? []),
    ...((d.attrs.tech_stack?.value as string[] | null) ?? []),
  ])];
  return {
    ...list,
    city: list.city ?? d.city,
    salary_raw: list.salary_raw ?? d.salary_raw,
    salary_min_yuan: list.salary_min_yuan ?? d.salary_min_yuan,
    salary_max_yuan: list.salary_max_yuan ?? d.salary_max_yuan,
    salary_months: list.salary_months ?? d.salary_months,
    jd_text: d.jd_text,
    attrs: {
      ...list.attrs,
      ...d.attrs,
      ...(tech.length > 0 ? { tech_stack: { value: tech, confidence: 'explicit_jd' as const, source: null } } : {}),
    },
    collected_by: d.collected_by,
  };
}
