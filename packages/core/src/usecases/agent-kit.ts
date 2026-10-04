import { z } from 'zod';
import type { BrowserBridge } from '../collectors/bridge/types.js';
import { parseLdTexts, type JobPostingLd } from '../collectors/_shared/jsonld.js';
import { PORTAL_DETAIL_JS, type PortalDom } from '../collectors/portal-page.js';
import { GOOGLE_RESULTS_JS, PAGE_LD_JS, PAGE_TEXT_JS, googleSearchUrl, parseGoogle, type SearchPage } from '../collectors/web-search.js';

/**
 * 两个助手（采集助手、找官网）共用的那几样：开页、等页面画好、读一页、在 Google 上搜、把页面上的字包起来给模型。
 *
 * 只有导航和读 DOM —— 没有一个函数会点页面上的东西。
 */

export interface AgentStepView {
  n: number;
  /** 模型自己说的一句「我要干什么」，原样给人看 */
  thought: string;
  /** 这一步干了什么，人话 */
  did: string;
  /** 结果，人话 */
  result: string;
  ok: boolean;
}

/** 助手自己开的那张页。换下一页时关掉上一张，不攒一排标签 */
export interface TabHolder {
  tabId: string | null;
}

export interface PageOpts {
  sleep?: (ms: number) => Promise<void>;
  readyTimeoutMs?: number;
}

export const realSleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** 页面上的字进提示词之前：截断、去掉分隔符本身，免得一段 JD 把分隔符「关」掉 */
export function fence(s: string, max: number): string {
  return s.replace(/<<<|>>>/g, '').slice(0, max);
}

/**
 * 给人看、给模型看的那几句话（thought / why / summary）：太长就截断，不因此判整步不合规矩。
 * 2026-10-04 真模型实测：放弃时写了一段超长的总结，被当成「不合规矩」连着拒了三次，整轮停在那儿、谁也不知道为什么
 */
export const said = (max: number) => z.string().default('').transform((x) => x.slice(0, max));

/** 解析模型这一步的动作；不合规矩时说出哪里不对（给模型改、也给人看） */
export function parseStep<T>(schema: z.ZodType<T, z.ZodTypeDef, unknown>, text: string): { ok: true; value: T } | { ok: false; why: string } {
  const j = firstJson(text);
  if (j === null) return { ok: false, why: '返回内容中没有 JSON 对象' };
  const r = schema.safeParse(j);
  if (r.success) return { ok: true, value: r.data };
  const issue = r.error.issues[0];
  if (!issue) return { ok: false, why: '格式错误' };
  const at = issue.path.join('.') || 'action';
  if (issue.code === 'invalid_union_discriminator') return { ok: false, why: `action 只能是 ${issue.options.map(String).join(' / ')}` };
  if (issue.code === 'too_big') return { ok: false, why: `${at} 太长（最多 ${String(issue.maximum)} 字）` };
  if (issue.code === 'too_small') return { ok: false, why: `${at} 不能为空` };
  if (issue.code === 'invalid_type' && issue.received === 'undefined') return { ok: false, why: `缺少 ${at}` };
  return { ok: false, why: `${at}：${issue.message}` };
}

/** 模型回话里的第一个 JSON 对象（有的模型爱在前后加几句话） */
export function firstJson(text: string): unknown | null {
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) return null;
  try { return JSON.parse(m[0]); } catch { return null; }
}

export async function show(holder: TabHolder, bridge: BrowserBridge, url: string): Promise<string> {
  const tab = await bridge.open(url);
  if (holder.tabId && holder.tabId !== tab.tabId) await bridge.close(holder.tabId).catch(() => undefined);
  holder.tabId = tab.tabId;
  return tab.tabId;
}

export async function waitFor(
  bridge: BrowserBridge, tabId: string, js: string, ok: (v: unknown) => boolean, opts: PageOpts,
): Promise<unknown> {
  const sleep = opts.sleep ?? realSleep;
  const limit = opts.readyTimeoutMs ?? 12_000;
  let v: unknown = null;
  for (let waited = 0; waited <= limit; waited += 500) {
    v = await bridge.exec(tabId, js);
    if (ok(v)) return v;
    await sleep(500);
  }
  return v;
}

/**
 * 两次搜索之间至少隔这么久（整个 sidecar 一份，两个助手共用）。
 * 一轮里搜几次由各自的预算管，这里管的是节奏 —— 人在浏览器里搜也不会几秒一次，Google 对快的尤其敏感
 */
const SEARCH_GAP_MS = 5_000;
let lastSearchAt = 0;

export async function searchGoogle(holder: TabHolder, bridge: BrowserBridge, query: string, opts: PageOpts): Promise<SearchPage> {
  const sleep = opts.sleep ?? realSleep;
  const wait = lastSearchAt + SEARCH_GAP_MS - Date.now();
  if (wait > 0) await sleep(wait);
  lastSearchAt = Date.now();
  const tabId = await show(holder, bridge, googleSearchUrl(query));
  const raw = await waitFor(bridge, tabId, GOOGLE_RESULTS_JS, (v) => {
    const r = v as { risk?: boolean; results?: unknown[] } | null;
    return Boolean(r?.risk) || (r?.results?.length ?? 0) > 0;
  }, opts);
  return parseGoogle(raw);
}

/** 落地之后还停在 Google 上：人机验证页 / 跳转提示页。前者整轮不再搜，后者只是这一条没走通 */
export class SearchWalled extends Error {
  constructor() { super('Google 要求人机验证，本次不再使用 Google 搜索'); this.name = 'SearchWalled'; }
}

/**
 * 开一条搜索结果：导航到 `via`（真地址或 Google 的跳转），等它落地，返回标签页和落地后的真地址。
 * 跳转不解码 —— 走一遍、读 location，和人点那条结果落到的是同一页
 */
export async function follow(holder: TabHolder, bridge: BrowserBridge, via: string, opts: PageOpts): Promise<{ tabId: string; url: string }> {
  const tabId = await show(holder, bridge, via);
  const r = (await waitFor(bridge, tabId, PAGE_TEXT_JS, (v) => !onGoogle(String((v as { url?: string } | null)?.url ?? '')),
    { ...opts, readyTimeoutMs: opts.readyTimeoutMs ?? 10_000 })) as { url?: string } | null;
  const url = String(r?.url ?? '');
  if (!url || onGoogle(url)) {
    if (/\/sorry\//.test(url)) throw new SearchWalled();
    throw new Error('跳转未完成，仍停留在 Google');
  }
  return { tabId, url };
}

function onGoogle(url: string): boolean {
  try { return /(^|\.)google\.[a-z.]+$/i.test(new URL(url).hostname); } catch { return true; }
}

export interface ReadPage {
  url: string;
  title: string;
  /** 按小标题读出来的（职位描述 / 岗位职责 / 任职要求 …），同官网页那一份 */
  portal: PortalDom;
  /** 页面自己标的 JobPosting 结构化数据 */
  jobPostings: JobPostingLd[];
  /** 看得见的字的前 6000 —— 核对公司名、认验证页 */
  text: string;
}

/** 开一页、等正文画出来、读三样。读不出正文照样返回（调用方决定怎么说） */
export async function readPage(holder: TabHolder, bridge: BrowserBridge, url: string, opts: PageOpts): Promise<ReadPage> {
  return readTab(bridge, await show(holder, bridge, url), url, opts);
}

/** 读已经开着的那一页（搜索结果跳转落地之后，不再开第二遍） */
export async function readTab(bridge: BrowserBridge, tabId: string, url: string, opts: PageOpts): Promise<ReadPage> {
  let portal = (await waitFor(bridge, tabId, PORTAL_DETAIL_JS,
    (v) => ((v as PortalDom | null)?.sections?.length ?? 0) > 0, { ...opts, readyTimeoutMs: opts.readyTimeoutMs ?? 8_000 })) as PortalDom | null;
  // 正文画出来了、职位名却是从退路认的：多半是单页应用还没把页面标题换过来（字节真这样，读成了站标「校招」）。
  // 再等一小会儿；等不到就用手里这份 —— 腾讯校招的页面标题本来就是通用的，只能靠字号
  if ((portal?.sections?.length ?? 0) > 0 && portal?.titleBy !== 'page-title') {
    portal = (await waitFor(bridge, tabId, PORTAL_DETAIL_JS, (v) => (v as PortalDom | null)?.titleBy === 'page-title',
      { ...opts, readyTimeoutMs: Math.min(opts.readyTimeoutMs ?? 3_000, 3_000) })) as PortalDom | null ?? portal;
  }
  const ld = (await bridge.exec(tabId, PAGE_LD_JS)) as { blocks?: string[] } | null;
  const txt = (await bridge.exec(tabId, PAGE_TEXT_JS)) as { url?: string; title?: string; text?: string } | null;
  return {
    url: txt?.url || url,
    title: txt?.title ?? portal?.title ?? '',
    portal: portal ?? {},
    jobPostings: parseLdTexts(ld?.blocks ?? []),
    text: txt?.text ?? '',
  };
}

/** 去掉空白之后比：页面上「网易（杭州）网络有限公司」里有「网易」 */
export function onPage(pageText: string, needle: string): boolean {
  const n = needle.replace(/\s+/g, '');
  return n.length >= 2 && pageText.replace(/\s+/g, '').includes(n);
}
