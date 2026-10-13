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
  '该站点只响应浏览器请求。订阅后，仅对该站点使用浏览器 UA。';

const SPLIT_SITES =
  '社招和校招通常是两个站点（/index 和 /campus），找实习或校招请订阅 /campus。';

export async function detectCareerSite(input: string, deps: CareerDetectDeps = {}): Promise<DetectResult> {
  const text = input.trim();
  if (!text) return unknown('请输入公司名或招聘官网地址。');
  const registry = deps.registry ?? safeRegistry();
  const url = asUrl(text);

  if (!url) {
    const hit = findByName(registry, text);
    if (!hit) {
      return unknown(`未找到「${text}」的招聘官网。请输入其招聘官网地址，或使用「助手查找」。`);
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
  if (!url) return unknown('无法识别该页面地址。');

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
    return ready('结构化岗位数据（JSON-LD）', company, url.href, {
      ...blank(slug(url.hostname), 'jsonld'), urls: [url.href], company,
    }, `该页面标注了 ${page.jobPostings} 个岗位的结构化数据。订阅后，每次采集都会重新读取该页面。`);
  }
  const closedOne = found.find((r) => r.verdict === 'unsupported');
  if (closedOne) return named(closedOne, company);
  return {
    ...unknown('无法识别该页面的招聘系统，页面中也没有结构化岗位数据。'),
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
    return ready('腾讯招聘', '腾讯', home, {
      ...blank('tencent', 'api'), adapter: 'tencent',
    }, '公开接口，无需登录。按「采集条件」中的招聘类型采集社招、实习或校招。');
  }
  if (host === 'jobs.bytedance.com') {
    return needsUa('字节跳动招聘（飞书招聘）', '字节跳动', home, {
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
      '公开的 Greenhouse 招聘页，可获取该公司全部岗位。');
  }
  if (host === 'jobs.lever.co' && seg) {
    return ready('Lever', null, url.href, { ...blank(slug(seg), 'lever'), company: seg },
      '公开的 Lever 招聘页，可获取该公司全部岗位。');
  }
  if (host === 'jobs.ashbyhq.com' && seg) {
    return ready('Ashby', null, url.href, { ...blank(slug(seg), 'ashby'), board: seg },
      '公开的 Ashby 招聘页，可获取该公司全部岗位。');
  }

  if (host.endsWith('mokahr.com')) return closed('Moka', url.href, 'Moka 的岗位接口已加密');
  if (host.endsWith('zhiye.com')) return closed('北森', url.href, '北森的岗位接口需要签名');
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
      return needsUa(e.adapter === 'bytedance' ? '字节跳动招聘（飞书招聘）' : '自建系统', e.name, e.homepage,
        { ...draft, browserUa: true }, UA_EXPLAIN);
    }
    return ready(e.adapter === 'tencent' ? '腾讯招聘' : '自建系统', e.name, e.homepage, draft,
      '公开接口，无需登录。');
  }
  if (e.ats?.kind === 'feishu' && e.ats.token) {
    const site = `https://${e.ats.token}.jobs.feishu.cn/index`;
    return needsUa('飞书招聘', e.name, site, {
      ...blank(e.id, 'feishu'), url: site, company: e.name, browserUa: true, note: e.name,
    }, `${UA_EXPLAIN}${(e.ats.sites ?? ['campus']).includes('campus') ? SPLIT_SITES : ''}`);
  }
  if (e.ats?.kind === 'moka') return closed('Moka', e.homepage, 'Moka 的岗位接口已加密', e.name);
  if (e.ats?.kind === 'beisen') return closed('北森', e.homepage, '北森的岗位接口需要签名', e.name);
  if (e.channel === 'cdp' || e.status === 'needs_cdp') {
    return closed('自建系统', e.homepage, '该站点的岗位接口需要登录或签名', e.name);
  }
  return {
    ...unknown(`尚未识别${e.name}的招聘官网。请打开 ${e.homepage}，进入岗位列表页，再输入该页地址。`),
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
    return { ...unknown(`无法打开该网址：${(e as Error).message}`), company, homepage: url.href };
  }

  // 页面里嵌着别家系统的地址，说明岗位列表在那边 —— 让人去那边拿网址，而不是在这一页上猜
  const feishu = html.match(/https?:\/\/([a-z0-9-]+)\.jobs\.feishu\.cn(\/[a-z0-9_-]+)?/i);
  if (feishu) {
    return {
      ...unknown(`该页面的岗位列表位于飞书招聘（${feishu[0]}），输入该地址即可订阅。`),
      system: '飞书招聘', company, homepage: feishu[0],
    };
  }
  if (/mokahr\.com/i.test(html)) return closed('Moka', url.href, 'Moka 的岗位接口已加密', company ?? undefined);

  const lds = parseJobPostingHtml(html);
  if (lds.length > 0) {
    return ready('结构化岗位数据（JSON-LD）', company, url.href, {
      ...blank(slug(url.hostname), 'jsonld'), urls: [url.href], company,
    }, `该页面标注了 ${lds.length} 个岗位的结构化数据。订阅后，每次采集都会重新读取该页面。`);
  }
  return {
    ...unknown(
      '无法识别该页面的招聘系统，页面中也没有结构化岗位数据。可在 BOSS 直聘上查找该公司，或输入某个岗位详情页的地址再试。',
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
    explain: `${why}，无法订阅。可在 BOSS 直聘上查找该公司的岗位，投递时再到官网填写。`,
  };
}

/**
 * 认得出、但工作台还没接这家系统的采集。没核过它的接口，所以不说它加密。
 * 界面上不写「暂不支持」（DESIGN §12.3）：那句话许了一个没排期的将来，说眼下订阅不了就够了
 */
function notYet(system: string, homepage: string): DetectResult {
  return {
    verdict: 'unsupported', system, company: null, homepage, draft: null,
    explain: `该公司使用 ${system} 招聘系统，无法订阅。可在 BOSS 直聘上查找该公司的岗位，投递时再到官网填写。`,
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
