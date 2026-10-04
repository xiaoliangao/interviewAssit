import { bossDom } from './matchers.js';
import { portalPageOf, type PortalPage } from './portal-page.js';

/**
 * 在内置浏览器里用百度搜（2026-10-04，采集助手「全网」和「给公司名找官网」共用）。
 *
 * 为什么是百度：必应对自动化浏览器直接回「没有结果」（实测）；百度的结果卡片自己带着
 * 目标地址（`mu` 属性），不用去解跳转链接。和别的页面一样只读 DOM —— 搜索是导航到一个
 * 拼好的搜索地址，不往搜索框里打字、不点「百度一下」。
 *
 * 一轮里搜几次由调用方的预算管；撞上百度的安全验证页就整轮不再用它搜，不绕
 */

export function baiduSearchUrl(query: string): string {
  return `https://www.baidu.com/s?wd=${encodeURIComponent(query)}`;
}

/** 结果卡片：目标地址、标题、来源（「蜜雪冰城」「北森」「牛客网」）、一小段摘要 */
export const BAIDU_RESULTS_JS = `(() => {
  const clean = (s) => String(s || '').replace(/\\u00a0/g, ' ').replace(/\\s+/g, ' ').trim();
  const risk = /wappass\\.baidu\\.com|captcha/i.test(location.href) || /百度安全验证|安全验证/.test(document.title);
  const out = [];
  for (const d of Array.from(document.querySelectorAll('#content_left > div[mu]'))) {
    const mu = String(d.getAttribute('mu') || '');
    const a = d.querySelector('h3 a');
    if (!a || !/^https?:\\/\\//i.test(mu)) continue;
    const title = clean(a.innerText || a.textContent);
    const src = d.querySelector('.cosc-source-text, .c-color-gray, [class*="source"]');
    const all = clean(d.innerText || d.textContent);
    out.push({ url: mu, title, source: src ? clean(src.innerText || src.textContent) : '', text: all.slice(0, 220) });
    if (out.length >= 15) break;
  }
  return { url: location.href, title: document.title, risk, results: out };
})()`;

export interface SearchHit {
  url: string;
  title: string;
  source: string;
  text: string;
}

export interface SearchPage {
  risk: boolean;
  hits: SearchHit[];
}

export function parseBaidu(raw: unknown): SearchPage {
  const r = (raw ?? {}) as { risk?: boolean; results?: SearchHit[] };
  return {
    risk: Boolean(r.risk),
    hits: (r.results ?? []).filter((h) => typeof h?.url === 'string' && /^https?:\/\//i.test(h.url)),
  };
}

/**
 * 要登录的招聘站：它们有自己的风控和首轮闸门（采集源里走 cdp），助手从搜索结果里撞见也不开。
 * BOSS 单列 —— 它的详情页走 BOSS 自己那套闸门
 */
const LOGIN_BOARDS = /(^|\.)(liepin\.com|zhaopin\.com|51job\.com|lagou\.com|maimai\.cn|kanzhun\.com)$/i;
/** 搜索结果里常见、但不是岗位详情页的：百度自家卡片、公众号文章、问答、薪资聚合页 */
const NOT_JOB_PAGES = /(^|\.)(baidu\.com|weixin\.qq\.com|zhihu\.com|jobui\.com|douyin\.com|bilibili\.com|sohu\.com|163\.com|csdn\.net|aiqicha\.baidu\.com|qcc\.com|tianyancha\.com)$/i;

export type HitKind =
  | { kind: 'portal'; page: PortalPage }
  | { kind: 'boss'; jobId: string }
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
