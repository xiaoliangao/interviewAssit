import { Posting, type SeekingKind } from '@assit/contract';
import { parseFeishuUrl } from './cn-portals.js';
import { citiesInText } from './matchers.js';

/**
 * 在内置浏览器里看着的官网岗位详情页 → 收进岗位池（2026-10-04）。
 *
 * 用户在内置浏览器里逛到字节的一个岗位，侧栏却说「池里没有」——因为那家没订阅、或者订阅关着。
 * 这一页就在眼前，所以收它不必再发任何请求：和 BOSS 的读页面模式一样，只读页面上已经显示出来的字。
 *
 * 认哪一页按地址（域名 + 路径里的岗位 id），**不按页面长得像不像**：认错一页会把别家的 JD
 * 记到这家名下。id 和这几家接口采集用的一致（字节、腾讯是站上的 id，飞书招聘带租户前缀），
 * 所以手收的和订阅采到的是同一条挂牌，不会在池里成两条。
 *
 * 正文按小标题认（职位描述 / 岗位职责 / 任职要求 …），取标题后面那几块的字。小标题的写法是
 * 对着字节、腾讯校招、飞书招聘的详情页列的；认不出就报错，不拿整页正文凑一份 JD ——
 * 那样「相关职位」「热门岗位」全会混进来，打分就打在别的岗位上。
 */

export interface PortalPage {
  platform: 'bytedance' | 'tencent' | 'feishu' | ClickPortal['platform'];
  platformJobId: string;
  /** 存进挂牌的地址：和接口采集写的同一种写法 */
  url: string;
  /** 站名里就带着公司的（字节、腾讯）直接给；飞书招聘要另查（注册表、订阅） */
  company: string | null;
  label: string;
  tenant?: string;
}

/**
 * 自建招聘站、岗位卡片没有链接、要点开看的那几家（2026-10-05，用户：「先完成公司的岗位采集」）。
 * 助手能点之后才收得进来：卡片一点开新标签页，详情页地址里有岗位 id，正文按小标题读（同上）。
 *
 * 每一家都在真实页面上走过一遍（列表 → 点卡片 → 详情页的地址和小标题）。`keyword`：搜索词放进地址
 * 页面认不认 —— 美团认；快手、B 站不认（地址里带上了，列表照旧是全部），只能点「技术类」「工程类」这类筛选。
 * 没进这张表的：阿里（集团官网只是各业务站的入口，每个业务一个站）、网易（职位列表藏在悬停菜单后面）、
 * 京东（社招列表不认搜索词、校招是另一个站）、百度（测试浏览器里打不开），各自另说
 */
export interface ClickPortal {
  platform: 'meituan' | 'kuaishou' | 'bilibili';
  company: string;
  label: string;
  host: string;
  keyword: boolean;
  search(keyword: string, hire?: SeekingKind): string;
  detail(u: URL): { id: string; url: string } | null;
}

export const CLICK_PORTALS: readonly ClickPortal[] = [
  {
    platform: 'meituan', company: '美团', label: '美团招聘', host: 'zhaopin.meituan.com', keyword: true,
    // 实习、校招、社招在同一个列表里，卡片上写着「日常实习」「应届」「社招」
    search: (kw) => `https://zhaopin.meituan.com/web/position?keyword=${encodeURIComponent(kw)}`,
    detail: (u) => {
      if (!/^\/web\/position\/detail\/?$/i.test(u.pathname)) return null;
      const id = u.searchParams.get('jobUnionId');
      return id && /^\d+$/.test(id) ? { id, url: `https://zhaopin.meituan.com/web/position/detail?jobUnionId=${id}` } : null;
    },
  },
  {
    platform: 'kuaishou', company: '快手', label: '快手招聘', host: 'zhaopin.kuaishou.cn', keyword: false,
    // 社招、日常实习、校招是三个栏目；路由在 # 后面
    search: (_kw, hire) => `https://zhaopin.kuaishou.cn/#/official/${hire === '实习' ? 'trainee' : hire === '校招' ? 'campus' : 'social'}/`,
    detail: (u) => {
      const m = u.hash.match(/^#\/official\/(social|trainee|campus)\/job-info\/(\d+)/i);
      return m ? { id: `${m[1]!.toLowerCase()}:${m[2]}`, url: `https://zhaopin.kuaishou.cn/#/official/${m[1]!.toLowerCase()}/job-info/${m[2]}` } : null;
    },
  },
  {
    platform: 'bilibili', company: '哔哩哔哩', label: 'B 站招聘', host: 'jobs.bilibili.com', keyword: false,
    search: (_kw, hire) => `https://jobs.bilibili.com/${hire === '实习' || hire === '校招' ? 'campus' : 'social'}/positions`,
    detail: (u) => {
      const m = u.pathname.match(/^\/(social|campus)\/positions\/(\d+)\/?$/i);
      return m ? { id: m[2]!, url: `https://jobs.bilibili.com/${m[1]!.toLowerCase()}/positions/${m[2]}` } : null;
    },
  },
];

export function portalPageOf(url: string): PortalPage | null {
  let u: URL;
  try { u = new URL(url); } catch { return null; }
  const host = u.hostname.toLowerCase();

  const cp = CLICK_PORTALS.find((x) => x.host === host);
  if (cp) {
    const d = cp.detail(u);
    return d ? { platform: cp.platform, platformJobId: d.id, url: d.url, company: cp.company, label: cp.label } : null;
  }

  if (host === 'jobs.bytedance.com') {
    const m = u.pathname.match(/^\/([a-z-]+)\/position\/(\d+)\/detail\/?$/i);
    if (!m) return null;
    return {
      platform: 'bytedance', platformJobId: m[2]!, company: '字节跳动', label: '字节跳动招聘',
      url: `https://jobs.bytedance.com/${m[1]}/position/${m[2]}/detail`,
    };
  }
  if (host === 'join.qq.com' && /^\/post_detail\.html$/i.test(u.pathname)) {
    const id = u.searchParams.get('postid') ?? u.searchParams.get('postId');
    if (!id) return null;
    return { platform: 'tencent', platformJobId: id, company: '腾讯', label: '腾讯校招', url: `https://join.qq.com/post_detail.html?postid=${id}` };
  }
  if (host === 'careers.tencent.com' && /^\/jobdesc\.html$/i.test(u.pathname)) {
    const id = u.searchParams.get('postId') ?? u.searchParams.get('postid');
    if (!id) return null;
    return { platform: 'tencent', platformJobId: id, company: '腾讯', label: '腾讯招聘', url: `https://careers.tencent.com/jobdesc.html?postId=${id}` };
  }
  const f = parseFeishuUrl(url);
  if (f) {
    const m = u.pathname.match(/^\/[^/]+\/position\/([\w-]+)\/detail\/?$/i);
    if (!m) return null;
    return {
      platform: 'feishu', platformJobId: `${f.tenant}:${m[1]}`, company: null, label: '飞书招聘', tenant: f.tenant,
      url: `${f.origin}/${f.sitePath}/position/${m[1]}/detail`,
    };
  }
  return null;
}

/**
 * 申请页（填表的那一页）是哪个岗位的：字节和飞书招聘建的官网，申请页地址里带着和详情页同一个岗位 id
 * （`/experienced/resume/<id>/apply` ↔ `/experienced/position/<id>/detail`，2026-10-05 对过用户池里的岗位）。
 * 只用来认「这张表是哪个岗位的」—— 好上传为这个岗位定制的简历、把填表记录挂对岗位；不当详情页读，这一页上没有 JD
 */
export function applyPageOf(url: string): { platform: string; platformJobId: string } | null {
  let u: URL;
  try { u = new URL(url); } catch { return null; }
  if (u.hostname.toLowerCase() === 'jobs.bytedance.com') {
    const m = u.pathname.match(/^\/[a-z-]+\/resume\/(\d+)\/apply\/?$/i);
    return m ? { platform: 'bytedance', platformJobId: m[1]! } : null;
  }
  const f = parseFeishuUrl(url);
  if (f) {
    const m = u.pathname.match(/^\/[^/]+\/resume\/([\w-]+)\/apply\/?$/i);
    return m ? { platform: 'feishu', platformJobId: `${f.tenant}:${m[1]}` } : null;
  }
  return null;
}

/** 认得的小标题。只认整块字就是这几个词的元素，「职位描述如下」这种正文句子不算 */
const HEADINGS = [
  '职位描述', '岗位描述', '职位详情', '岗位职责', '工作职责', '职位职责', '工作内容', '课题描述', '课题背景',
  '职位要求', '岗位要求', '任职要求', '任职资格', '课题要求', '加分项', '加分项或注意事项',
  // 美团（2026-10-05 对过真实详情页）
  '岗位基本要求', '岗位亮点',
];

/**
 * 页面里跑的那一段：只读 DOM，不点、不滚、不发请求。
 * 只用 children / childNodes / parentElement 往下找 —— 内置浏览器和测试的 DOM 桩都有这几样
 */
export const PORTAL_DETAIL_JS = `(() => {
  const HEAD = new RegExp('^(' + ${JSON.stringify(HEADINGS.join('|'))} + ')$');
  const clean = (s) => String(s || '').replace(/\\u00a0/g, ' ').replace(/[ \\t]+/g, ' ')
    .replace(/ *\\n */g, '\\n').replace(/\\n{3,}/g, '\\n\\n').trim();
  const text = (el) => clean(el ? (el.innerText != null ? el.innerText : el.textContent) : '');
  const own = (el) => {
    let s = '';
    for (const n of el.childNodes) if (n.nodeType === 3) s += n.nodeValue;
    return s.replace(/\\s+/g, '').replace(/[:：]$/, '');
  };
  const skip = (el) => el.localName === 'script' || el.localName === 'style' || el.localName === 'noscript';
  // 小标题那一块的字就是那个词（容得下一个图标、一个星号）。B 站把「工作职责:」直接写在正文那一段的开头，
  // 只看自己的字会把整段正文当成小标题，正文一个字都取不到（2026-10-05 真跑）
  const isHead = (c) => { const o = own(c); return HEAD.test(o) && text(c).replace(/\\s+/g, '').replace(/[:：]$/, '').length <= o.length + 4; };
  const heads = [];
  const walk = (el) => { for (const c of el.children) { if (skip(c)) continue; if (isHead(c)) heads.push(c); walk(c); } };
  walk(document.body || document);
  const nextSib = (el) => {
    const p = el.parentElement;
    if (!p) return null;
    const k = Array.from(p.children);
    return k[k.indexOf(el) + 1] || null;
  };
  const within = (a, b) => { for (let e = b; e; e = e.parentElement) if (e === a) return true; return false; };
  // 标题常被包了几层（<div class="title"><span>岗位描述</span></div>）：往上提到有兄弟的那一层，
  // 但只提「只装着标题」的那几层 —— 提过头就把正文也当成标题了
  const lift = (el) => {
    const n = own(el).length;
    let cur = el;
    while (!nextSib(cur) && cur.parentElement && text(cur.parentElement).replace(/\\s+/g, '').length <= n + 2) cur = cur.parentElement;
    return cur;
  };
  const sections = [];
  const seen = new Set();
  // 已经整块取进正文的元素：里面再出现的小标题不另起一段（B 站「职位描述」下面那一块里还套着「工作职责:」）
  const taken = [];
  for (const h of heads) {
    const name = own(h);
    if (seen.has(name) || taken.some((t) => within(t, h))) continue;
    let body = '';
    const first = nextSib(lift(h));
    let n = first;
    while (n && !heads.some((x) => within(n, x))) { body += text(n) + '\\n'; taken.push(n); n = nextSib(n); }
    // 紧跟着的那一块里自己套着小标题：整块就是这个标题的正文，不是下一节（2026-10-05 真跑 B 站实习岗）
    if (!body.trim() && first && !heads.includes(first)) { body = text(first); taken.push(first); }
    // 正文后面常紧跟着页面上的按钮（「投递」「分享」）：末尾这种短行去掉
    body = clean(body).replace(/(\\n(立即)?(投递|申请)(简历|职位)?|\\n分享|\\n收藏)+$/, '');
    if (!body) continue;
    seen.add(name);
    sections.push({ heading: name, text: body.slice(0, 8000) });
  }
  // 职位名：<h1> 靠不住（字节的 h1 是站标「校招」）。拿页面标题去掉末尾的「- 字节跳动」「| 腾讯校招」，
  // 在页面上找字一样的那个元素（横线、空格不计）；「岗位详情」这类通用标题不算，找不到才退回 h1
  const norm = (s) => String(s || '').replace(/[–—－-]/g, '-').replace(/\\s+/g, '');
  // 「校招」是字节详情页 h1 里的站标：页面标题还没换过来时（SPA 后补标题）按字号找会撞上它
  const GENERIC = /^(岗位详情|职位详情|职位|岗位|首页|校招|社招|实习|社会招聘|校园招聘|加入.*|.*招聘)$/;
  // 「_」也是分隔：牛客这类站的标题是「职位_公司实习_牛客网」
  const segs = String(document.title || '').split(/\\s[-–—|｜]\\s|_/).map((x) => x.trim()).filter(Boolean);
  let titleEl = null;
  // 职位名是怎么认出来的：page-title 最可靠；font / h1 是退路 —— 读的一方据此决定要不要再等一会儿
  let titleBy = '';
  for (let k = segs.length; k >= 1 && !titleEl; k--) {
    const cand = norm(segs.slice(0, k).join(' - '));
    if (cand.length < 2 || GENERIC.test(cand)) continue;
    const find = (el) => {
      for (const c of el.children) {
        if (skip(c)) continue;
        if (norm(own(c)) === cand || (c.children.length <= 3 && norm(text(c)) === cand)) return c;
        const hit = find(c);
        if (hit) return hit;
      }
      return null;
    };
    titleEl = find(document.body || document);
    if (titleEl) titleBy = 'page-title';
  }
  // 页面标题是通用的（腾讯校招是「岗位详情 | 腾讯校招」）：取第一个小标题之前、看得见的字里字号最大的那个。
  // 这一步只在真浏览器里有（要量字号），测试的 DOM 桩没有 getComputedStyle 就跳过
  if (!titleEl && typeof getComputedStyle === 'function') {
    let size = 0;
    let stop = false;
    const scan = (el) => {
      for (const c of el.children) {
        if (stop) return;
        if (skip(c)) continue;
        if (heads.includes(c)) { stop = true; return; }
        const t = own(c);
        if (t.length >= 2 && t.length <= 60 && !GENERIC.test(t)) {
          const st = getComputedStyle(c);
          const r = c.getBoundingClientRect();
          const fs = parseFloat(st.fontSize) || 0;
          if (r.width > 0 && r.height > 0 && r.right > 0 && st.visibility !== 'hidden' && fs > size) { size = fs; titleEl = c; titleBy = 'font'; }
        }
        scan(c);
      }
    };
    scan(document.body || document);
  }
  if (!titleEl) { titleEl = document.querySelector('h1'); titleBy = titleEl ? 'h1' : ''; }
  // 职位名下面那一行（「北京 | 正式 | 研发 - 客户端 | 2027届校园招聘」）：城市和招聘类型从这里认
  let meta = '';
  if (titleEl) {
    const top = lift(titleEl);
    for (let n = nextSib(top), i = 0; n && i < 3; n = nextSib(n), i++) {
      const t = text(n);
      if (t) { meta = t.slice(0, 300); break; }
    }
  }
  // 职位名和第一个小标题之间那几行：通用详情页的城市、招聘类型常散在这里（牛客是薪资 / 城市 / 学历各占一行），
  // meta 只取紧挨着的那一行，不够用。只给「全网」那条路认城市用 —— 官网三家照旧只看 meta
  // 再往上找装着职位名、但还没装进任何小标题的最大那一块（不超过 500 字）：牛客的城市、学历在隔壁那一行里，
  // 只看兄弟节点够不着
  let head = '';
  if (titleEl) {
    const top = lift(titleEl);
    for (let n = nextSib(top), i = 0; n && i < 6 && head.length < 400; n = nextSib(n), i++) {
      if (heads.some((x) => within(n, x))) break;
      const t = text(n);
      if (t) head += t + '\\n';
    }
    let box = top;
    while (box.parentElement && box.parentElement !== document.body && !heads.some((x) => within(box.parentElement, x))
      && text(box.parentElement).length <= 500) box = box.parentElement;
    if (box !== top) head += text(box).replace(text(titleEl), '');
  }
  return { url: location.href, title: document.title, h1: text(titleEl), titleBy, meta, head: head.slice(0, 400), sections };
})()`;

export interface PortalDom {
  url?: string;
  title?: string;
  h1?: string;
  /** 职位名怎么认出来的：page-title（页面标题在页面上找得到）/ font（字号最大）/ h1（退路） */
  titleBy?: 'page-title' | 'font' | 'h1' | '';
  meta?: string;
  head?: string;
  sections?: { heading: string; text: string }[];
}

export class PortalPageUnreadable extends Error {
  constructor(label: string, what: string) {
    super(`${label}页面上未读取到${what}，网站可能已改版。可点「导出页面结构」反馈。`);
    this.name = 'PortalPageUnreadable';
  }
}

/** 页面上写的招聘类型。实习 > 校招 > 社招：「2027届校园招聘 · 实习」是实习 */
export function hireOf(s: string): SeekingKind | null {
  if (/实习/.test(s)) return '实习';
  if (/校园招聘|校招|应届/.test(s)) return '校招';
  if (/社会招聘|社招/.test(s)) return '社招';
  return null;
}

/**
 * 站标、栏目名，不是职位名。2026-10-04 真出过：字节详情页还没换好页面标题就被读了，职位名退到 h1，
 * 一条叫「校招」的岗位收进了池子、打了 25 分
 */
export function isSiteWord(title: string): boolean {
  return /^(岗位详情|职位详情|职位|岗位|首页|校招|社招|实习|社会招聘|校园招聘|加入.*|.*招聘)$/.test(title.replace(/\s+/g, ''));
}

export function parsePortalDetail(raw: unknown, page: PortalPage, company: string): Posting {
  const d = (raw ?? {}) as PortalDom;
  const title = (d.h1 || (d.title ?? '').split(/\s[-–|｜_]\s/)[0] || '').trim();
  if (!title || isSiteWord(title)) throw new PortalPageUnreadable(page.label, '职位名');
  const sections = (d.sections ?? []).filter((s) => s.text?.trim());
  const jd = sections.map((s) => `${s.heading}\n${s.text.trim()}`).join('\n\n');
  if (jd.length < 30) throw new PortalPageUnreadable(page.label, '职位描述');

  const meta = d.meta ?? '';
  // 城市取标题下面那一行里最先出现的那个（「北京 | 正式 | 研发」），那一行没有就不猜
  const city = citiesInText(meta)[0] ?? null;
  const hire = hireOf(`${meta} ${title}`);
  return Posting.parse({
    platform: page.platform,
    platform_job_id: page.platformJobId,
    url: page.url,
    company_name: company,
    title,
    city,
    salary_raw: null, salary_min_yuan: null, salary_max_yuan: null, salary_months: null,
    jd_text: jd,
    apply_channel: 'form',
    attrs: hire ? { hire_type: { value: hire, confidence: 'explicit_jd' } } : {},
    collected_by: 'portal-page@1',
    collected_at: new Date().toISOString(),
  });
}
