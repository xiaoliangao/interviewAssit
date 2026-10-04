import type { EmployerEntry } from '@assit/contract';
import { fetchText, type FetchOptions } from './_shared/http.js';
import { parseJobPostingHtml } from './_shared/jsonld.js';
import { parseFeishuUrl } from './cn-portals.js';
import { loadRegistry } from './registry.js';
import type { SourceDraft } from './sources-edit.js';

/**
 * 「订阅一家公司的官网」的第一步：看它的招聘页跑在什么上面、我们采不采得了。
 *
 * 官网没有统一的订阅机制 —— 没有 RSS，没有邮件提醒能接进来。所谓订阅，就是认出它用的
 * 招聘系统、把它存成一个采集源，以后跟着自动采集一起跑。所以这里回答的是三选一：
 *
 *   ready        公开接口，诚实 UA 就能采
 *   needs_ua     公开接口，但对非浏览器 UA 返回 405 —— 订阅这一下就是你的显式选择
 *   unsupported  加密或要登录（Moka、北森、百度那一类）。**不逆向**，说清楚然后指去 BOSS。
 *                还没接的系统（HotJob）也落这里，但话说成「还没接」—— 没核过的不说成加密
 *   unknown      认不出来。不猜：说出看到了什么，让人贴一个更具体的网址
 *
 * 判断先看域名（域名本身就是证据，不用发请求），再看注册表，最后才去打一次那张页面
 * 找 JSON-LD。那一次用的是诚实 UA —— 还没订阅，谈不上「你选了要伪装」。
 */

export type DetectVerdict = 'ready' | 'needs_ua' | 'unsupported' | 'unknown';

export interface DetectResult {
  verdict: DetectVerdict;
  /** 它跑在什么上面，人话：「飞书招聘」「腾讯自建站」「Moka」… */
  system: string | null;
  /** 认出来的公司名。飞书招聘的接口不返回公司名，注册表里也没有时就是 null，要人填 */
  company: string | null;
  explain: string;
  /** verdict 为 ready / needs_ua 时给，界面原样交给 sources:save（company 可能要补） */
  draft: SourceDraft | null;
  /** 招聘页地址，给「去官网看看」用 */
  homepage: string | null;
}

export interface CareerDetectDeps {
  registry?: EmployerEntry[];
  fetchImpl?: typeof fetch;
}

const UA_EXPLAIN =
  '这个接口对非浏览器 UA 直接返回 405。订阅它就是在这一家上打开「用浏览器 UA」—— ' +
  '只对它，别的源照旧如实声明自己是什么。';

const SPLIT_SITES =
  '社招和校招常是两个站（地址里的 /index 和 /campus），找实习、校招的话订阅 campus 那个。';

export async function detectCareerSite(input: string, deps: CareerDetectDeps = {}): Promise<DetectResult> {
  const text = input.trim();
  if (!text) return unknown('先填一个公司名，或者它的招聘页网址。');
  const registry = deps.registry ?? safeRegistry();
  const url = asUrl(text);

  if (!url) {
    const hit = findByName(registry, text);
    if (!hit) {
      return unknown(`没在内置的公司表里找到「${text}」。打开它的招聘官网，把地址栏里的网址贴进来。`);
    }
    return fromRegistry(hit);
  }

  const byHost = fromHost(url, registry);
  if (byHost) return byHost;

  const entry = registry.find((e) => sameHost(e.homepage, url));
  if (entry) {
    const r = fromRegistry(entry);
    if (r.verdict !== 'unknown') return r;
  }
  return probePage(url, entry?.name ?? null, deps);
}

/**
 * 内置浏览器里开着的一页 → 它跑在什么招聘系统上（2026-10-04，「给公司名，让助手去找官网」用）。
 *
 * 和 `detectCareerSite` 的区别是**不发请求**：用的是浏览器已经渲染出来的东西 —— 跳转之后的最终地址、
 * 页面上的链接、页面里 JobPosting 结构化数据的条数。很多官网首页是进页面之后才拼出来的，
 * 诚实 UA 打一次只拿到一个空壳；在浏览器里看到的才是人看到的那一页。
 *
 * 公司名：飞书招聘和 JSON-LD 的草稿里常是空的（接口不报公司名），这时用人给的那个 —— 人说了「找某某的官网」
 */
export function detectFromPage(
  page: { url: string; links: string[]; jobPostings: number; company?: string | null },
  deps: { registry?: EmployerEntry[] } = {},
): DetectResult {
  const registry = deps.registry ?? safeRegistry();
  const company = page.company?.trim() || null;
  const url = asUrl(page.url);
  if (!url) return unknown('这一页的地址认不出。');

  const own = fromHost(url, registry);
  if (own) return named(own, company);
  // 页面上链出去的招聘系统：先找能采的；采不了的也要说清是哪家系统，但排在后面 ——
  // 一个首页同时链着「社招（飞书招聘）」和「校招（北森）」时，先给能用的那个
  const found = page.links
    .map((l) => asUrl(l))
    .filter((u): u is URL => u !== null)
    .map((u) => fromHost(u, registry))
    .filter((r): r is DetectResult => r !== null);
  const usable = found.find((r) => r.verdict === 'ready' || r.verdict === 'needs_ua');
  if (usable) return named(usable, company);

  const entry = registry.find((e) => sameHost(e.homepage, url));
  if (entry) {
    const r = fromRegistry(entry);
    if (r.verdict !== 'unknown') return r;
  }
  if (page.jobPostings > 0) {
    return ready('网页里的结构化岗位（JSON-LD）', company, url.href, {
      ...blank(slug(url.hostname), 'jsonld'), urls: [url.href], company,
    }, `这一页自己标了 ${page.jobPostings} 个岗位的结构化数据。订阅就是以后每次再读一遍这一页。`);
  }
  const closedOne = found.find((r) => r.verdict === 'unsupported');
  if (closedOne) return named(closedOne, company);
  return {
    ...unknown('这一页上看不出用的是哪家招聘系统，也没有结构化的岗位数据。'),
    company,
    homepage: url.href,
  };
}

/** 草稿里缺公司名、而人给过的，补上。Lever 的 company 是看板名，不碰 */
function named(r: DetectResult, company: string | null): DetectResult {
  if (!company) return r;
  const draft = r.draft && !r.draft.company && r.draft.platform !== 'lever' ? { ...r.draft, company } : r.draft;
  return { ...r, company: r.company ?? company, draft };
}

// ── 域名就是证据 ─────────────────────────────────────────────────────────

function fromHost(url: URL, registry: EmployerEntry[]): DetectResult | null {
  const host = url.hostname.toLowerCase();
  const home = url.origin;

  if (host === 'careers.tencent.com' || host === 'join.qq.com') {
    return ready('腾讯自建站', '腾讯', home, {
      ...blank('tencent', 'api'), adapter: 'tencent',
    }, '公开接口，零凭据。社招、实习、校招按你的招聘类型自动切。');
  }
  if (host === 'jobs.bytedance.com') {
    return needsUa('字节自建站（飞书招聘）', '字节跳动', home, {
      ...blank('bytedance', 'api'), adapter: 'bytedance', browserUa: true,
    }, UA_EXPLAIN);
  }

  const feishu = parseFeishuUrl(url.href);
  if (feishu) {
    const known = registry.find((e) => e.ats?.kind === 'feishu' && e.ats.token?.toLowerCase() === feishu.tenant);
    const id = `${known?.id ?? feishu.tenant}${feishu.sitePath === 'index' ? '' : `-${feishu.sitePath}`}`;
    return needsUa('飞书招聘', known?.name ?? null, `${feishu.origin}/${feishu.sitePath}`, {
      ...blank(slug(id), 'feishu'),
      url: `${feishu.origin}/${feishu.sitePath}`,
      company: known?.name ?? null,
      browserUa: true,
    }, `${UA_EXPLAIN}${feishu.sitePath === 'index' ? SPLIT_SITES : ''}`);
  }

  const seg = url.pathname.split('/').filter(Boolean)[0] ?? '';
  if ((host === 'boards.greenhouse.io' || host === 'job-boards.greenhouse.io') && seg) {
    return ready('Greenhouse', null, url.href, { ...blank(slug(seg), 'greenhouse'), board: seg },
      '公开的 Greenhouse 看板，这家全部岗位都能拿到。');
  }
  if (host === 'jobs.lever.co' && seg) {
    return ready('Lever', null, url.href, { ...blank(slug(seg), 'lever'), company: seg },
      '公开的 Lever 看板，这家全部岗位都能拿到。');
  }
  if (host === 'jobs.ashbyhq.com' && seg) {
    return ready('Ashby', null, url.href, { ...blank(slug(seg), 'ashby'), board: seg },
      '公开的 Ashby 看板，这家全部岗位都能拿到。');
  }

  if (host.endsWith('mokahr.com')) return closed('Moka', url.href, 'Moka 的列表接口是加密的');
  if (host.endsWith('zhiye.com')) return closed('北森', url.href, '北森的列表接口要签名');
  // 2026-10-04 找地平线时撞上的（horizon-campus.hotjob.cn / wecruit.hotjob.cn）。认不出的话模型会一页页开下去、
  // 每页都是「认不出」，最后连人都不知道卡在哪 —— 认得出它、说清楚还没接，比「认不出」诚实
  if (host === 'hotjob.cn' || host.endsWith('.hotjob.cn')) return notYet('HotJob', url.href);
  return null;
}

// ── 注册表 ───────────────────────────────────────────────────────────────

function fromRegistry(e: EmployerEntry): DetectResult {
  if (e.channel === 'api' && e.adapter) {
    const draft: SourceDraft = { ...blank(e.id, 'api'), adapter: e.adapter, note: e.name };
    if (e.status === 'needs_browser_ua') {
      return needsUa(e.adapter === 'bytedance' ? '字节自建站（飞书招聘）' : '自建站', e.name, e.homepage,
        { ...draft, browserUa: true }, UA_EXPLAIN);
    }
    return ready(e.adapter === 'tencent' ? '腾讯自建站' : '自建站', e.name, e.homepage, draft,
      '公开接口，零凭据。');
  }
  if (e.ats?.kind === 'feishu' && e.ats.token) {
    const site = `https://${e.ats.token}.jobs.feishu.cn/index`;
    return needsUa('飞书招聘', e.name, site, {
      ...blank(e.id, 'feishu'), url: site, company: e.name, browserUa: true, note: e.name,
    }, `${UA_EXPLAIN}${SPLIT_SITES}`);
  }
  if (e.ats?.kind === 'moka') return closed('Moka', e.homepage, 'Moka 的列表接口是加密的', e.name);
  if (e.ats?.kind === 'beisen') return closed('北森', e.homepage, '北森的列表接口要签名', e.name);
  if (e.channel === 'cdp' || e.status === 'needs_cdp') {
    return closed('自建站', e.homepage, '它的列表接口要登录或签名', e.name);
  }
  return {
    ...unknown(`${e.name}的官网还没人试过走哪条路。打开 ${e.homepage}，进到岗位列表那一页，把那一页的网址贴进来。`),
    company: e.name,
    homepage: e.homepage,
  };
}

function findByName(registry: EmployerEntry[], name: string): EmployerEntry | null {
  const n = name.toLowerCase();
  return registry.find((e) => e.name.toLowerCase() === n || e.id === n)
    ?? registry.find((e) => e.name.toLowerCase().includes(n) || n.includes(e.name.toLowerCase()))
    ?? null;
}

// ── 最后一招：打一次那张页面 ─────────────────────────────────────────────

async function probePage(url: URL, company: string | null, deps: CareerDetectDeps): Promise<DetectResult> {
  let html: string;
  try {
    const opts: FetchOptions = { retries: 0, timeoutMs: 10_000, fetchImpl: deps.fetchImpl };
    html = (await fetchText(url.href, opts)).body;
  } catch (e) {
    return { ...unknown(`打不开这个网址：${(e as Error).message}`), company, homepage: url.href };
  }

  // 页面里嵌着别家系统的地址，说明岗位列表在那边 —— 让人去那边拿网址，而不是在这一页上猜
  const feishu = html.match(/https?:\/\/([a-z0-9-]+)\.jobs\.feishu\.cn(\/[a-z0-9_-]+)?/i);
  if (feishu) {
    return {
      ...unknown(`这一页的岗位列表在飞书招聘上（${feishu[0]}）。把那个网址贴进来就能订阅。`),
      system: '飞书招聘', company, homepage: feishu[0],
    };
  }
  if (/mokahr\.com/i.test(html)) return closed('Moka', url.href, 'Moka 的列表接口是加密的', company ?? undefined);

  const lds = parseJobPostingHtml(html);
  if (lds.length > 0) {
    return ready('网页里的结构化岗位（JSON-LD）', company, url.href, {
      ...blank(slug(url.hostname), 'jsonld'), urls: [url.href], company,
    }, `这一页自己标了 ${lds.length} 个岗位的结构化数据。订阅就是以后每次再读一遍这一页。`);
  }
  return {
    ...unknown(
      '认不出这一页用的招聘系统，页面里也没有结构化的岗位数据。很多官网的列表是进页面之后才拼出来的 —— ' +
      '这种只能在 BOSS 上找这家，或者把列表页里某个岗位的详情页网址贴进来再试一次。',
    ),
    company,
    homepage: url.href,
  };
}

// ── 小件 ─────────────────────────────────────────────────────────────────

function blank(id: string, platform: SourceDraft['platform']): SourceDraft {
  return {
    id, platform, enabled: true, note: null, board: null, company: null, adapter: null,
    site: null, keywords: [], cities: [], pages: 3, browserUa: false, urls: [], url: null,
  };
}

function ready(system: string, company: string | null, homepage: string, draft: SourceDraft, explain: string): DetectResult {
  return { verdict: 'ready', system, company, homepage, explain, draft: { ...draft, company: draft.company ?? company } };
}

function needsUa(system: string, company: string | null, homepage: string, draft: SourceDraft, explain: string): DetectResult {
  return { verdict: 'needs_ua', system, company, homepage, explain, draft };
}

function closed(system: string, homepage: string, why: string, company?: string): DetectResult {
  return {
    verdict: 'unsupported', system, company: company ?? null, homepage, draft: null,
    explain: `${why}，我们不逆向。这家的岗位去 BOSS 那一栏找，投递时再回它的官网填。`,
  };
}

/** 认得出、但工作台还没接这家系统的采集。没核过它的接口，所以不说它加密 */
function notYet(system: string, homepage: string): DetectResult {
  return {
    verdict: 'unsupported', system, company: null, homepage, draft: null,
    explain: `这家用的是 ${system} 招聘系统，工作台还没接它的采集。这家的岗位先去 BOSS 那一栏找，投递时再回它的官网填。`,
  };
}

function unknown(explain: string): DetectResult {
  return { verdict: 'unknown', system: null, company: null, homepage: null, explain, draft: null };
}

function asUrl(text: string): URL | null {
  const withScheme = /^https?:\/\//i.test(text) ? text : /^[\w-]+(\.[\w-]+)+(\/|$)/.test(text) ? `https://${text}` : null;
  if (!withScheme) return null;
  try { return new URL(withScheme); } catch { return null; }
}

function sameHost(homepage: string, url: URL): boolean {
  try { return new URL(homepage).hostname.toLowerCase() === url.hostname.toLowerCase(); } catch { return false; }
}

function slug(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'site';
}

function safeRegistry(): EmployerEntry[] {
  // 注册表坏了不该挡住「贴一个网址订阅」—— 域名规则不靠它
  try { return loadRegistry(); } catch { return []; }
}
