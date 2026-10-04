import { bossDom } from './matchers.js';
import { portalPageOf, type PortalPage } from './portal-page.js';

/**
 * 在内置浏览器里用 Google 搜（2026-10-04 用户要求从百度换成 Google；采集助手「全网」和「给公司名找官网」共用）。
 *
 * 和别的页面一样只读 DOM —— 搜索是导航到一个拼好的搜索地址，不往搜索框里打字、不点按钮。
 *
 * Google 的结果链接多半是不透明的跳转（`/goto?url=CAES…`，WebKit 和 Chromium 里实测都是），真地址不在页面上。
 * **不解它**（那是逆向它的编码，同「不逆向签名」那条）：分类先按结果下面那行面包屑
 * （`https://careers.mxbc.com › campus`）认站和路径，要开的时候导航到那条跳转、落地后读真地址再认一遍。
 * 链接本身就是明文地址的（`https://…` 或老式的 `/url?q=https://…`）直接用。
 *
 * 一轮里搜几次由调用方的预算管；撞上 Google 的人机验证（`/sorry/`、验证码、同意页）就整轮不再用它搜，不绕
 */

export function googleSearchUrl(query: string): string {
  return `https://www.google.com/search?q=${encodeURIComponent(query)}&hl=zh-CN`;
}

/**
 * 结果：链接原样（明文地址或跳转）、标题、面包屑、站名（「蜜雪冰城」「牛客网」）、一小段摘要。
 * 一条结果的范围按「只装着这一个标题链接的最大祖先」划，不认 Google 的 class 名 —— 那些名字隔几个月就换
 */
export const GOOGLE_RESULTS_JS = `(() => {
  const clean = (s) => String(s || '').replace(/\\u00a0/g, ' ').replace(/\\s+/g, ' ').trim();
  const body = String((document.body && (document.body.innerText || document.body.textContent)) || '');
  const risk = /\\/sorry\\//.test(String(location.pathname || '')) || /consent\\.google\\./.test(String(location.href))
    || !!document.querySelector('#captcha-form, form[action*="sorry"], iframe[src*="recaptcha"]')
    || /异常流量|unusual traffic/i.test(body.slice(0, 800));
  const out = [];
  const seen = new Set();
  for (const h3 of Array.from(document.querySelectorAll('#rso a h3, #search a h3'))) {
    let a = h3.parentElement;
    while (a && a.localName !== 'a') a = a.parentElement;
    if (!a) continue;
    const href = String(a.getAttribute('href') || '');
    if (!href || seen.has(href)) continue;
    seen.add(href);
    let box = a;
    while (box.parentElement && box.parentElement.id !== 'rso' && box.parentElement.localName !== 'body'
      && box.parentElement.querySelectorAll('a h3').length <= 1) box = box.parentElement;
    const cite = a.querySelector('cite') || box.querySelector('cite');
    const name = a.querySelector('.VuuXrf') || box.querySelector('.VuuXrf');
    out.push({
      href,
      title: clean(h3.innerText || h3.textContent),
      cite: cite ? clean(cite.innerText || cite.textContent) : '',
      source: name ? clean(name.innerText || name.textContent) : '',
      text: clean(box.innerText || box.textContent).slice(0, 240),
    });
    if (out.length >= 15) break;
  }
  return { url: location.href, title: document.title, risk, results: out };
})()`;

export interface SearchHit {
  /** 结果的真地址：链接本身是明文地址时才有；Google 给的是跳转时为空，开过去落地了才知道 */
  url: string;
  /** 要开它时导航到哪：真地址本身，或者 Google 的跳转（绝对地址） */
  via: string;
  /** 面包屑拼回来的近似地址（站是真的，路径可能被截断）：分类、给模型看，不当真地址用 */
  shown: string;
  title: string;
  source: string;
  text: string;
}

export interface SearchPage {
  risk: boolean;
  hits: SearchHit[];
}

const GOOGLE_HOST = /(^|\.)google\.[a-z.]+$/i;

/** 面包屑「https://careers.mxbc.com › campus › …」→ https://careers.mxbc.com/campus。截断的那一截（…）不要 */
export function shownUrl(cite: string): string {
  const parts = cite.split('›').map((x) => x.trim()).filter(Boolean);
  const head = (parts[0] ?? '').split(/\s+/)[0] ?? '';
  if (!head) return '';
  try {
    const u = new URL(/^https?:\/\//i.test(head) ? head : `https://${head}`);
    if (!u.hostname.includes('.')) return '';
    const segs = parts.slice(1).map((x) => x.replace(/\s+/g, '')).filter((x) => x && !/^(\.\.\.|…)/.test(x));
    const base = u.pathname.replace(/\/$/, '');
    return `${u.protocol}//${u.host}${base}${segs.length ? `/${segs.join('/')}` : ''}`;
  } catch {
    return '';
  }
}

/** 链接 → 明文真地址（有的话）和要导航的地址。指回 Google 自己的（「更多结果」、翻译）不要 */
function linkOf(href: string): { url: string; via: string } | null {
  let u: URL;
  try { u = new URL(href, 'https://www.google.com/'); } catch { return null; }
  if (!/^https?:$/.test(u.protocol)) return null;
  if (!GOOGLE_HOST.test(u.hostname)) return { url: u.href, via: u.href };
  if (u.pathname === '/url') {
    const plain = u.searchParams.get('q') ?? u.searchParams.get('url') ?? '';
    if (/^https?:\/\//i.test(plain)) return { url: plain, via: plain };
    return { url: '', via: u.href };
  }
  if (u.pathname === '/goto') return { url: '', via: u.href };
  return null;
}

export function parseGoogle(raw: unknown): SearchPage {
  const r = (raw ?? {}) as { risk?: boolean; results?: { href?: string; title?: string; cite?: string; source?: string; text?: string }[] };
  const hits: SearchHit[] = [];
  for (const x of r.results ?? []) {
    const link = linkOf(String(x.href ?? ''));
    if (!link) continue;
    const shown = shownUrl(String(x.cite ?? '')) || link.url;
    // 跳转链接又没有面包屑：连是哪个站都不知道，不进来
    if (!link.url && !shown) continue;
    hits.push({ url: link.url, via: link.via, shown, title: String(x.title ?? ''), source: String(x.source ?? ''), text: String(x.text ?? '') });
  }
  return { risk: Boolean(r.risk), hits };
}

/**
 * 要登录的招聘站：它们有自己的风控和首轮闸门（采集源里走 cdp），助手从搜索结果里撞见也不开。
 * BOSS 单列 —— 它的详情页走 BOSS 自己那套闸门
 */
const LOGIN_BOARDS = /(^|\.)(liepin\.com|zhaopin\.com|51job\.com|lagou\.com|maimai\.cn|kanzhun\.com)$/i;
/** 搜索结果里常见、但不是岗位详情页的：搜索引擎自家页面、公众号文章、问答、薪资聚合页 */
const NOT_JOB_PAGES = /(^|\.)(google\.com|baidu\.com|weixin\.qq\.com|zhihu\.com|jobui\.com|douyin\.com|bilibili\.com|sohu\.com|163\.com|csdn\.net|aiqicha\.baidu\.com|qcc\.com|tianyancha\.com)$/i;

export type HitKind =
  | { kind: 'portal'; page: PortalPage }
  /** jobId 为 null：Google 只给了跳转，岗位 id 要落地了才读得到 */
  | { kind: 'boss'; jobId: string | null }
  | { kind: 'web' }
  | { kind: 'skip'; why: string };

/** 一条结果算哪一类。按地址认，不按标题像不像 */
export function classifyHit(url: string): HitKind {
  let host: string;
  try { host = new URL(url).hostname.toLowerCase(); } catch { return { kind: 'skip', why: '地址认不出' }; }
  const page = portalPageOf(url);
  if (page) return { kind: 'portal', page };
  if (/(^|\.)zhipin\.com$/.test(host)) {
    const id = bossDom.jobIdFromUrl(url);
    return id ? { kind: 'boss', jobId: id } : { kind: 'skip', why: 'BOSS 的列表页' };
  }
  if (LOGIN_BOARDS.test(host)) return { kind: 'skip', why: '要登录的招聘站，助手不碰' };
  if (NOT_JOB_PAGES.test(host)) return { kind: 'skip', why: '不是岗位详情页' };
  return { kind: 'web' };
}

/**
 * 一条搜索结果算哪一类。有真地址按真地址认；只有跳转的按面包屑上的站和路径先认 —— 站是真的，
 * 所以「要登录的招聘站」「不是岗位详情页」照样不用开过去就挡住。BOSS 的详情页必须在开之前认出来：
 * 开之前要先过 BOSS 的闸门、记一次访问，而跳转落地的那一下就已经是一次 BOSS 的请求了
 */
export function classifySearchHit(h: SearchHit): HitKind {
  if (h.url) return classifyHit(h.url);
  const k = classifyHit(h.shown);
  if (k.kind === 'skip') {
    try {
      const u = new URL(h.shown);
      if (/(^|\.)zhipin\.com$/i.test(u.hostname) && /^\/job_detail(\/|$)/.test(u.pathname)) return { kind: 'boss', jobId: null };
    } catch { /* 面包屑认不出就按 skip */ }
  }
  return k;
}

/** 页面里 `<script type="application/ld+json">` 的原文。只读文本，解析在 core 里做 */
export const PAGE_LD_JS = `(() => {
  const blocks = Array.from(document.querySelectorAll('script[type="application/ld+json"]'))
    .map((s) => String(s.textContent || '').slice(0, 20000)).slice(0, 8);
  return { url: location.href, title: document.title, blocks };
})()`;

/** 页面上看得见的字的前一段 —— 给「公司名是不是页面上出现过的」核对用，也用来认验证页 */
export const PAGE_TEXT_JS = `(() => ({
  url: location.href,
  title: document.title,
  text: String((document.body && (document.body.innerText || document.body.textContent)) || '').replace(/\\s+/g, ' ').slice(0, 6000),
}))()`;

/** 验证页 / 登录墙的字样。认出了岗位正文就不拿它判（JD 里写着「身份验证」的多的是，同 BOSS） */
export function looksBlocked(title: string, text: string): boolean {
  return /安全验证|人机验证|滑动验证|验证码|访问过于频繁|请登录后查看|登录后查看/.test(`${title} ${text.slice(0, 400)}`);
}

/**
 * 一页上和招聘有关的链接：链到已知招聘系统的（飞书招聘、Moka、北森…），或者字面上就是「校园招聘」「加入我们」的。
 * 「给公司名找官网」用：首页上「校园招聘」那颗链接常常就是通往飞书招聘的那一跳
 */
export const PAGE_LINKS_JS = `(() => {
  const origin = (String(location.href).match(/^https?:\\/\\/[^/]+/) || [''])[0];
  const abs = (h) => {
    if (typeof URL === 'function') { try { return new URL(h, location.href).href; } catch (e) { return ''; } }
    return /^https?:/i.test(h) ? h : h.startsWith('//') ? 'https:' + h : h.startsWith('/') ? origin + h : '';
  };
  const clean = (s) => String(s || '').replace(/\\s+/g, ' ').trim();
  const ATS = /jobs\\.feishu\\.cn|mokahr\\.com|zhiye\\.com|greenhouse\\.io|lever\\.co|ashbyhq\\.com|jobs\\.bytedance\\.com|careers\\.tencent\\.com|join\\.qq\\.com|hotjob\\.cn|dayee\\.com/i;
  const WORDS = /招聘|校招|社招|校园|实习|加入我们|职位|岗位|careers?|jobs?|join\\s*us/i;
  const out = [];
  const seen = new Set();
  for (const a of Array.from(document.querySelectorAll('a[href]'))) {
    const href = abs(String(a.getAttribute('href') || ''));
    if (!/^https?:/i.test(href) || seen.has(href)) continue;
    const text = clean(a.innerText || a.textContent).slice(0, 40);
    if (!ATS.test(href) && !WORDS.test(text) && !WORDS.test(href.replace(/^https?:\\/\\/[^/]+/, ''))) continue;
    seen.add(href);
    out.push({ href, text });
    if (out.length >= 25) break;
  }
  return { url: location.href, title: document.title, links: out };
})()`;
