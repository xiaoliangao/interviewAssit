import fs from 'node:fs';
import path from 'node:path';
import { Posting } from '@assit/contract';
import type { CapturedResponse, DomMatcher, RiskVerdict, SiteMatcher } from './cdp.js';
import { DETAIL_SUFFIX, LoginRequired, RISK_MESSAGE_KEYWORDS, riskFromMessage } from './cdp.js';
import { paths } from '../util/paths.js';
import { parseEducation, parseExperience, perMonthFactor } from '../jobs/parse.js';

/**
 * 每个平台的 matcher（DESIGN §4.2 / §4.3）。
 *
 * 内核是平台无关的，这里只放「这个平台长什么样」：
 * 旁听哪个 URL、响应 JSON 怎么翻成 Posting、风控码是哪些。
 *
 * 一条硬规矩：认不出来要抛异常，不许返回空数组。
 * 静默产出半截数据比显式失败难查得多 —— 你要等到某天发现
 * 「这批岗位怎么都没有薪资」才会想起来。
 */

const now = (): string => new Date().toISOString();

export class UnrecognizedResponse extends Error {
  constructor(site: string, url: string, detail: string) {
    super(
      `${site} 的响应结构不认识：${detail}\n  ${url}\n` +
        '  平台大概率改了接口。**不要硬猜字段** —— 去看一眼真实响应再改 matcher。',
    );
    this.name = 'UnrecognizedResponse';
  }
}

function pushPosting(raw: unknown, out: Posting[], site: string, url: string): void {
  const r = Posting.safeParse(raw);
  if (r.success) out.push(r.data);
  else throw new UnrecognizedResponse(site, url, r.error.issues.map((i) => `${i.path.join('.')} ${i.message}`).join('; '));
}

// ── BOSS 直聘 ──────────────────────────────────────────────────────────────
//
// 旁听 /wapi/zpgeek/search/joblist.json —— 页面自己发的那一个。
// 薪资在接口返回里是明文：字体混淆是渲染层的防护，
// 读响应既不用解字体，也不算破解什么（数据早就送到用户自己的浏览器里了）。

interface BossJob {
  encryptJobId?: string;
  jobName?: string;
  salaryDesc?: string;
  cityName?: string;
  areaDistrict?: string;
  brandName?: string;
  jobLabels?: string[];
  skills?: string[];
  jobExperience?: string;
  jobDegree?: string;
  jobValidStatus?: number;
  encryptBossId?: string;
}

/**
 * 「25-40K·15薪」→ 月薪区间 + 薪资月数。认不出就全 null，不猜。
 *
 * 实习岗写的是「200-300元/天」：按天的折成月薪（见 `perMonthFactor`）。
 * 以前这里把 200 原样当月薪，一个日薪 300 的实习在打分里成了「月薪 300 元」
 */
export function parseBossSalary(desc: string | undefined): {
  min: number | null;
  max: number | null;
  months: number | null;
} {
  if (!desc) return { min: null, max: null, months: null };
  const months = Number(desc.match(/·\s*(\d{2})\s*薪/)?.[1] ?? '') || null;
  const m = desc.match(/(\d+(?:\.\d+)?)\s*-\s*(\d+(?:\.\d+)?)\s*([KkWw千万元])/);
  if (!m) return { min: null, max: null, months };
  const unit = m[3]!.toLowerCase();
  const mul = (unit === 'k' || unit === '千' ? 1000 : unit === 'w' || unit === '万' ? 10_000 : 1)
    * perMonthFactor(desc);
  return { min: Math.round(Number(m[1]) * mul), max: Math.round(Number(m[2]) * mul), months };
}

export const BOSS_RISK_CODES = [31, 37] as const;

/**
 * 城市名 → BOSS 城市码（vendor/boss-city-codes/，取自 boss-zhipin-scraper，MIT）。
 *
 * 搜索 URL 要的是 `101210100` 不是「杭州」。自己整不难，但没必要重造 ——
 * 而且这张表会随平台变，vendor 一份带出处的比散落在代码里的字面量强。
 */
let cityCodes: Record<string, string> | null = null;
function loadCityCodes(): Record<string, string> {
  if (!cityCodes) {
    const file = path.join(paths.registry, '..', 'boss-city-codes', 'city_codes.json');
    try {
      cityCodes = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, string>;
    } catch {
      cityCodes = {};
    }
  }
  return cityCodes;
}

/** 城市名单（BOSS 那张城市码表的键，去掉「全国」）。从官网详情页那一行字里认城市用 */
export function knownCities(): string[] {
  return Object.keys(loadCityCodes()).filter((c) => c !== '全国');
}

const CJK = /[\u4e00-\u9fff]/;

/**
 * 一段字里出现的已知城市，按出现先后、不重复。
 *
 * 两个字的城市名前面不能紧挨着别的汉字（「位于、在」除外）：「稳定安全」里有「定安」、「用大理石」里有「大理」——
 * 2026-10-04 真跑：一个上海的岗位因为职位描述里一句「稳定安全」被认成「定安」，模型两次按城市不符跳过了它。
 * 后面挨着汉字照收（深圳南山、杭州余杭、北京总部）。三个字以上的城市名不会这样撞，照旧按出现就算
 */
export function citiesInText(text: string): string[] {
  const hits: { c: string; at: number }[] = [];
  for (const c of knownCities()) {
    let from = 0;
    for (;;) {
      const i = text.indexOf(c, from);
      if (i < 0) break;
      from = i + 1;
      if (c.length <= 2) {
        const before = text[i - 1] ?? '';
        if (CJK.test(before) && !/[于在]/.test(before)) continue;
      }
      hits.push({ c, at: i });
      break;
    }
  }
  return hits
    .sort((a, b) => a.at - b.at)
    .map((h) => h.c)
    .filter((c, i, all) => !all.some((o, j) => j < i && o.includes(c)));
}

export function bossCityCode(city: string | undefined): string | undefined {
  if (!city) return undefined;
  if (/^\d{6,}$/.test(city)) return city; // 已经是码就原样用
  cityCodes = loadCityCodes();
  // 「杭州市」也要能查到
  return cityCodes[city] ?? cityCodes[city.replace(/[市省]$/, '')];
}

// ── BOSS · 读页面模式（内置浏览器，DESIGN §4.2 ⑤）──────────────────────────
//
// macOS 的 WebKit 没有旁听通道，所以内置浏览器上读的是渲染结果。代价写在这里：
//   - 选择器跟着前端改版走（旁听模式免疫这件事）—— 所以它们全在下面这一张表里，改版只改这一处
//   - 薪资在渲染层被字体混淆，读到的是私有区字形 → 记 null。不猜，也不解字体
//   - HR 姓名就在页面上，但表里没有它的选择器：读不到的东西就存不进去（DESIGN §13.2）
//
// **2026-10-04 对过真实页面**：用户在内置浏览器里导出的两份结构大纲（`web:outline`）——
// 新版列表页 `/web/geek/jobs`（左卡片、右边嵌一块详情）和独立详情页 `/job_detail/<id>.html`。
// 每一项是逗号分隔的候选，**按列出的先后取**，不按文档顺序：真实详情页顶上有一条吸顶小横幅
// `.smallbanner .company-info .name`，写的是「职位名 + 薪资」，文档里排在侧栏公司链接前面 ——
// 按文档顺序取，公司名就成了职位名（合成页上没有这条横幅，测试一直绿着，踩过）。
// 认不出时抛 UnrecognizedResponse 并说清缺哪一项，不静默返回空数组。

export const BOSS_DOM = {
  list: {
    card: 'li.job-card-wrapper, li.job-card-box',
    link: 'a.job-card-left, a.job-name, a[href*="/job_detail/"]',
    title: '.job-name',
    salary: '.salary, .job-salary',
    area: '.job-area, .company-location',
    /** 经验 / 学历那一排。只取第一排 —— 卡片底部那一排是技能 */
    tags: '.job-info .tag-list, .job-card-body .tag-list',
    skills: '.job-card-footer .tag-list li',
    company: '.company-name, .boss-name',
    /** 明确认出来的「没有结果」。只有它出现时，零张卡片才不算结构认不出 */
    empty: '.job-empty-wrapper, .job-empty, .search-job-result .empty',
  },
  detail: {
    /** 独立详情页是 job-banner；列表页右边嵌的那块是 job-detail-box */
    root: '.job-banner, .job-detail-box',
    title: '.job-banner h1, .job-detail-info .job-name, .job-detail-info h1',
    /** 独立详情页上薪资是明文；列表页（卡片和右边那块）是字体混淆的 */
    salary: '.job-banner .salary, .job-detail-info .job-salary, .job-detail-info .salary',
    city: '.text-city',
    /** 不是笔误：BOSS 自己的类名就拼成 experiece */
    experience: '.text-experiece, .text-experience',
    degree: '.text-degree',
    /** 列表页右边那块的城市 / 周期 / 学历没有类名，只有顺序（城市、作息与周期、学历） */
    tags: '.job-detail-header .tag-list li',
    jd: '.job-sec-text, .job-detail-body .desc, .job-detail-section .desc',
    skills: '.job-keyword-list li',
    /** 列表页右边那块里没有公司名（只有「公司 · HR」那一行），公司取左边选中的那张卡片 */
    company: '.sider-company .company-info a, .job-company .company-name, .job-card-wrap.active .boss-name, .company-info .name',
    /**
     * 这一块详情是哪个岗位。独立详情页看地址；列表页的地址里没有 id，
     * 取右边那块底部「查看更多信息」的链接，退而取选中卡片的标题链接
     */
    link: '.job-detail-box .more-job-btn, .job-card-wrap.active a.job-name',
  },
  /** 弹层。风控的滑块、验证提示常常是盖在正常页面上的一层 */
  overlay: '.dialog-wrap, .boss-popup__wrapper, .geetest_panel, .geetest_holder, .verify-wrap, .page-verify',
  /**
   * 点「立即沟通」之后说结果的地方：「已向 BOSS 发送消息」的弹层、「今日沟通已达上限」的提示条。
   * 没对过真实页面，按类名里的词放宽着认（自动投递拿点之前那一份比，页面上本来就有的不算）
   */
  notice: '.dialog-wrap, .boss-popup__wrapper, [class*="dialog"], [class*="popup"], [class*="toast"], [class*="tip"], [role=dialog], [role=alert]',
  /**
   * 没登录的记号。2026-10-13 对过真实页面（没登录时的列表页）：页头是「登录/注册」，结果区只有
   * 「没有更多职位，尝试登录查看全部职位」和「立即登录」，页面底部还嵌着登录框，写着「发送验证码」——
   * 拿正文去碰风控关键字就成了「验证」，没登录被当成风控锁上（真踩过）
   */
  login: '.header-login-btn, .job-empty-box .login-btn',
  /**
   * 聊天页（`/web/geek/chat`），自动投递在这里写招呼语（2026-10-13 用户要「App 按岗位写一句」）。
   * 2026-10-13 对过没选中对话时的那一页：左边 `.user-list` 里一条条对话（没读的带 `.notice-badge`），
   * 右边 `.chat-conversation`，没选中时里面只有 `.chat-no-data`。
   * 选中对话之后的输入框、对话顶上那一条、自己发的消息没对过真实页面 —— 按类名里的词放宽着认，
   * 都只在 `.chat-conversation` 里面找；认不出就不写，招呼语留给你自己发（usecases/auto-apply.ts 的 chatSend）
   */
  chat: {
    root: '.chat-conversation',
    empty: '.chat-no-data',
    input: '#chat-input, .chat-input, [contenteditable="true"], textarea',
    /** 对话顶上：对方、公司、岗位。写之前拿它核对开着的是不是这个岗位的对话 */
    header: '.top-info, .chat-header, .conversation-header, [class*="top-info"], [class*="header"]',
    /** 自己发出去的消息。有一条就说明 BOSS 已经替你发过招呼语 */
    mine: '.item-myself, [class*="myself"], [class*="item-self"], .message-item.self',
  },
} as const;

/** 页面里跑的公共几行：容错的选择、取字、弹层的字、认不出结构时的正文 */
const DOM_HELPERS = `
  const q = (root, sel) => { try { return root.querySelector(sel); } catch (e) { return null; } };
  const qa = (root, sel) => { try { return Array.from(root.querySelectorAll(sel)); } catch (e) { return []; } };
  const text = (el) => el ? String(el.innerText || el.textContent || '').replace(/\\s+/g, ' ').trim() : '';
  // 候选按列出的先后试，不按文档顺序 —— 见 BOSS_DOM 顶上那段（吸顶横幅抢了公司名）
  const cands = (sel) => String(sel).split(',').map((s) => s.trim()).filter(Boolean);
  const first = (root, sel) => {
    for (const c of cands(sel)) { const t = qa(root, c).map(text).find(Boolean); if (t) return t; }
    return '';
  };
  const pick = (root, sel) => {
    for (const c of cands(sel)) { const el = q(root, c); if (el) return el; }
    return null;
  };
  const hrefOf = (root, sel) => {
    for (const c of cands(sel)) {
      const a = q(root, c);
      const h = a ? String(a.getAttribute('href') || '') : '';
      if (h) return h;
    }
    return '';
  };
  const block = (el) => el ? String(el.innerText || el.textContent || '')
    .replace(/[ \\t\\u00a0]+/g, ' ').replace(/ *\\n */g, '\\n').replace(/\\n{3,}/g, '\\n\\n').trim() : '';
  const overlayText = qa(document, S.overlay).map(text).filter(Boolean).join(' ').slice(0, 500);
  const seen = (el) => {
    const st = typeof getComputedStyle === 'function' ? getComputedStyle(el) : null;
    if (st && (st.display === 'none' || st.visibility === 'hidden')) return false;
    const r = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
    return !r || (r.width > 1 && r.height > 1);
  };
  // 只认看得见的：登录后页头里未必没有这颗按钮，只是藏着
  const loginShown = qa(document, S.login).some(seen);
  // 认出了岗位结构就不带正文：JD 里写着「身份验证」「芯片验证」的岗位多的是，
  // 拿整页正文去碰风控关键字，会把这类岗位全当成验证页锁上
  const bodyIf = (found) => found ? '' : text(document.body).slice(0, 2000);
`;

const bossListJs = `(() => {
  const S = ${JSON.stringify(BOSS_DOM)};
  ${DOM_HELPERS}
  const cards = qa(document, S.list.card).map((c) => {
    const a = q(c, S.list.link);
    const info = q(c, S.list.tags);
    return {
      href: a ? String(a.getAttribute('href') || '') : '',
      title: first(c, S.list.title),
      salary: first(c, S.list.salary),
      area: first(c, S.list.area),
      company: first(c, S.list.company),
      tags: info ? qa(info, 'li').map(text).filter(Boolean) : [],
      skills: qa(c, S.list.skills).map(text).filter(Boolean),
    };
  });
  const found = cards.length > 0;
  return { url: location.href, title: document.title, root: found, login: loginShown,
    empty: !found && !!q(document, S.list.empty), overlayText, bodyText: bodyIf(found), cards };
})()`;

const bossDetailJs = `(() => {
  const S = ${JSON.stringify(BOSS_DOM)};
  ${DOM_HELPERS}
  const found = !!q(document, S.detail.root);
  const tags = qa(document, S.detail.tags).map(text);
  const job = found ? {
    title: first(document, S.detail.title),
    salary: first(document, S.detail.salary),
    city: first(document, S.detail.city) || tags[0] || '',
    experience: first(document, S.detail.experience) || tags[1] || '',
    degree: first(document, S.detail.degree) || tags[2] || '',
    jd: block(pick(document, S.detail.jd)),
    skills: qa(document, S.detail.skills).map(text).filter(Boolean),
    company: first(document, S.detail.company),
    href: hrefOf(document, S.detail.link),
  } : null;
  return { url: location.href, title: document.title, root: found, login: loginShown, overlayText, bodyText: bodyIf(found), job };
})()`;

/** 眼前这一页在讲哪个岗位：只读地址和一条链接。侧栏两秒问一次，所以不搬正文 */
const bossCurrentJs = `(() => {
  const S = ${JSON.stringify(BOSS_DOM)};
  ${DOM_HELPERS}
  return { url: location.href, href: hrefOf(document, S.detail.link) };
})()`;

/**
 * 自动投递在 BOSS 上打招呼前后各看一眼（2026-10-13）：弹层、提示条里说了什么。
 * 只收看得见的：发送成功的那个弹层常常一开始就在文档里、只是藏着，不按看得见比，点之前和点之后的字一样，就认不出「刚弹出来」。
 * 风控照旧交给 bossPageRisk，所以 url / title / root / overlayText / bodyText 和读详情同一个口径
 */
export const BOSS_CHAT_STATE_JS = `(() => {
  const S = ${JSON.stringify(BOSS_DOM)};
  ${DOM_HELPERS}
  const found = !!q(document, S.detail.root);
  const notes = [];
  for (const el of qa(document, S.notice)) {
    if (!seen(el)) continue;
    const t = text(el);
    if (t && t.length <= 120 && !notes.includes(t)) notes.push(t);
    if (notes.length >= 16) break;
  }
  return { url: location.href, title: document.title, root: found, login: loginShown, overlayText, bodyText: bodyIf(found), notes };
})()`;

/**
 * 聊天页上现在是什么样：开着哪个对话、输入框在不在、里面有什么、自己发过几条。
 * 不读对方说了什么 —— 只收自己发的那几条（核对招呼语发没发出去要用），别人的话不出页面
 */
export const BOSS_CHAT_PAGE_JS = `(() => {
  const S = ${JSON.stringify(BOSS_DOM)};
  ${DOM_HELPERS}
  const root = q(document, S.chat.root);
  const inRoot = (sel) => root ? cands(sel).flatMap((c) => qa(root, c)).filter(seen) : [];
  const input = inRoot(S.chat.input)[0] || null;
  const field = input && /^(textarea|input)$/i.test(input.tagName);
  const inputText = input ? String(field ? input.value : (input.innerText || input.textContent || '')).trim() : '';
  const mine = inRoot(S.chat.mine).map(text).filter(Boolean).slice(-20);
  return { url: location.href, title: document.title, root: !!root, empty: !!(root && q(root, S.chat.empty)),
    login: loginShown, input: !!input, inputText, header: root ? first(root, S.chat.header).slice(0, 200) : '', mine, overlayText };
})()`;

/**
 * 往聊天页的输入框里写一句，**返回读回来的字**。只写值、派 input / change ——
 * 不派回车（BOSS 的输入框上回车就是发送），发送是外壳送的鼠标事件、过 `intentVeto(…, 'send')`。
 * 写空串就是清掉（自检写完要擦干净）
 */
export function bossChatWriteJs(value: string): string {
  return `(() => {
  const S = ${JSON.stringify(BOSS_DOM)};
  const v = ${JSON.stringify(value)};
  ${DOM_HELPERS}
  const root = q(document, S.chat.root);
  if (!root) return { ok: false, error: '不在聊天页上' };
  const el = cands(S.chat.input).flatMap((c) => qa(root, c)).find(seen);
  if (!el) return { ok: false, error: '找不到输入框' };
  const field = /^(textarea|input)$/i.test(el.tagName);
  // 页面限的字数：写进去也会被截掉，发出去的就不是你确认的那一句
  const max = parseInt(el.getAttribute('maxlength') || '', 10);
  if (max > 0 && v.length > max) return { ok: false, error: '超过输入框的字数上限 ' + max };
  if (field) {
    const proto = /^textarea$/i.test(el.tagName) ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, v);
  } else {
    if (typeof el.focus === 'function') el.focus();
    el.textContent = v;
  }
  el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: v }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
  const back = String(field ? el.value : (el.innerText || el.textContent || '')).trim();
  return { ok: back === v.trim(), value: back };
})()`;
}

const readyJs = (what: string): string => `(() => {
  const S = ${JSON.stringify(BOSS_DOM)};
  const has = (sel) => { try { return !!document.querySelector(sel); } catch (e) { return false; } };
  // 安全校验页（security-check）通常是一闪而过、算完令牌自己跳回来的 —— 那不算好了，接着等。
  // 等到超时还停在那儿，pageRisk 会按地址认出来
  // 它的地址也在 /passport/ 底下（/web/passport/zp/security.html），所以登录页那条要把它排除在外
  return ${what} || has(S.overlay) || /\\/web\\/user\\/|\\/passport\\/(?!zp\\/security)/i.test(location.pathname);
})()`;

interface DomPage {
  url: string;
  title: string;
  root: boolean;
  empty?: boolean;
  /** 看得见平台自己的「登录/注册」。只在认不出岗位结构时才说明「要登录」 */
  login?: boolean;
  overlayText: string;
  bodyText: string;
  cards?: { href: string; title: string; salary: string; area: string; company: string; tags: string[]; skills: string[] }[];
  job?: {
    title: string; salary: string; city: string; experience: string; degree: string;
    jd: string; skills: string[]; company: string; href?: string;
  } | null;
}

function asPage(raw: unknown): DomPage {
  let v = raw;
  if (typeof v === 'string') {
    try {
      v = JSON.parse(v);
    } catch {
      throw new UnrecognizedResponse('BOSS', '(页面)', '读页面脚本返回的不是 JSON');
    }
  }
  const o = v as Partial<DomPage> | null;
  if (!o || typeof o !== 'object' || typeof o.url !== 'string') {
    throw new UnrecognizedResponse('BOSS', '(页面)', '读页面脚本没有返回记录（外壳没跑起来，或页面还没开）');
  }
  return {
    url: o.url, title: String(o.title ?? ''), root: Boolean(o.root), empty: Boolean(o.empty), login: Boolean(o.login),
    overlayText: String(o.overlayText ?? ''), bodyText: String(o.bodyText ?? ''),
    cards: Array.isArray(o.cards) ? o.cards : undefined, job: o.job ?? null,
  };
}

/** `/job_detail/<encryptJobId>.html` 里的那个 id。查询串（lid / securityId）是会话令牌，不留 */
export function bossJobIdFromHref(href: string): string | null {
  return href.match(/\/job_detail\/([^/?#.]+)\.html/)?.[1] ?? null;
}

function isBossUrl(url: string): boolean {
  try {
    const h = new URL(url).hostname;
    return h === 'zhipin.com' || h.endsWith('.zhipin.com');
  } catch {
    return false;
  }
}

/**
 * 薪资文本 → 结构化。**字体混淆时记 null，不猜。**
 *
 * 判据：不含阿拉伯数字，或者混着私有区字形（U+E000–U+F8FF，BOSS 的混淆字体就落在这里）。
 * 后一条比工单写的严一点：一半数字一半字形的串，解析器会认出半截数字，那比 null 更糟。
 * 「面议」也会落到 null —— 和接口模式里 parseBossSalary 给的结构化结果一样，都是未知。
 */
export function bossDomSalary(text: string | undefined | null): {
  raw: string | null; min: number | null; max: number | null; months: number | null;
} {
  const t = (text ?? '').trim();
  if (!/[0-9]/.test(t) || /[\uE000-\uF8FF]/.test(t)) return { raw: null, min: null, max: null, months: null };
  return { raw: t, ...parseBossSalary(t) };
}

/** 「杭州·余杭区·仓前」→「杭州 余杭区」。和接口模式拼出来的城市一个样，身份键才对得上 */
function bossCity(area: string | null | undefined): string | null {
  const parts = (area ?? '').split(/[·•\s]+/).map((x) => x.trim()).filter(Boolean);
  return parts.length ? parts.slice(0, 2).join(' ') : null;
}

function bossAttrs(tags: string, skills: string[]): Posting['attrs'] {
  const exp = parseExperience(tags);
  const edu = parseEducation(tags);
  // 「4天/周」「4个月」只挂在实习岗上。JD 里多半写着「2027 届」，光看 JD 会认成校招，
  // 你要实习时就被「招聘类型不对」封到 20 分（2026-10-13 真实页面上踩过：「27届可转正」的实习岗）
  const intern = tags.match(/\d+\s*天\s*\/\s*周|(?:^|\s)\d+\s*个月(?=\s|$)/);
  return {
    ...(skills.length > 0 ? { tech_stack: { value: skills, confidence: 'explicit_jd' as const, source: null } } : {}),
    ...(edu.value !== null ? { education: edu } : {}),
    ...(exp.value !== null ? { exp_years_min: exp } : {}),
    ...(intern ? { hire_type: { value: '实习', confidence: 'explicit_jd' as const, source: intern[0].trim() } } : {}),
  };
}

/** 列表页读出来的只有摘要；开过详情页的带这个后缀。再采到同一条时据此不重开详情 */
export const BOSS_DOM_LIST = 'boss-dom@1';
export const BOSS_DOM_DETAIL = `${BOSS_DOM_LIST}${DETAIL_SUFFIX}`;

/** 关键字落在哪类锁上。滑块 / 验证是验证码那一类，频繁是限流那一类 */
function keywordLock(reason: string): RiskVerdict['lock'] {
  return /频繁/.test(reason) ? 'rate_limited' : 'captcha';
}

/** 认不出岗位结构，又看得见「登录/注册」。认出了岗位就照读 —— 没登录也看得到的岗位，读的是你眼前那一页 */
const needsLogin = (page: DomPage): boolean => !page.root && page.login === true;

export function bossPageRisk(raw: unknown): RiskVerdict {
  const page = asPage(raw);
  let pathname = '';
  try {
    pathname = new URL(page.url).pathname;
  } catch {
    pathname = '';
  }
  // 安全校验页先认：它的地址也在 /passport/ 底下（/web/passport/zp/security.html），按登录页认会让人去反复重登
  if (/\/passport\/zp\/security|security-check|verify|captcha|slider/i.test(pathname)) {
    return { blocked: true, lock: 'captcha', reason: `停在了安全校验页（${pathname}）` };
  }
  if (/\/web\/user\/|\/passport\//i.test(pathname)) {
    return { blocked: true, lock: 'login_wall', reason: `跳到了登录页（${pathname}）：登录态没了，或者平台要你重新登录` };
  }
  // 没登录不是风控：登录框里写着「发送验证码」，再往下拿关键字去碰就锁上了。由 parse 抛 LoginRequired
  if (needsLogin(page)) return { blocked: false };
  for (const [where, text] of [['标题', page.title], ['弹层', page.overlayText]] as const) {
    const v = riskFromMessage(text);
    if (v.blocked) return { blocked: true, lock: keywordLock(v.reason!), reason: `${where}${v.reason!.replace('响应 message', '')}` };
  }
  // 正文只在认不出岗位结构时才带回来（见 DOM_HELPERS 的 bodyIf）
  if (!page.root) {
    const hit = RISK_MESSAGE_KEYWORDS.find((k) => page.bodyText.includes(k));
    if (hit) return { blocked: true, lock: keywordLock(hit), reason: `页面认不出岗位结构，正文里有「${hit}」` };
  }
  return { blocked: false };
}

export const bossDom: DomMatcher = {
  isSite: isBossUrl,
  jobIdFromUrl(url) {
    if (!isBossUrl(url)) return null;
    try {
      return bossJobIdFromHref(new URL(url).pathname);
    } catch {
      return null;
    }
  },
  listReadyJs: readyJs('has(S.list.card) || has(S.list.empty)'),
  listJs: bossListJs,
  detailReadyJs: readyJs('has(S.detail.root)'),
  detailJs: bossDetailJs,
  currentJs: bossCurrentJs,
  jobIdFromPage(raw) {
    const o = (typeof raw === 'object' && raw ? raw : {}) as { url?: unknown; href?: unknown };
    const url = typeof o.url === 'string' ? o.url : '';
    if (!isBossUrl(url)) return null;
    return bossDom.jobIdFromUrl(url) ?? bossJobIdFromHref(typeof o.href === 'string' ? o.href : '');
  },
  pageRisk: bossPageRisk,

  parseListDom(raw) {
    const page = asPage(raw);
    // 排在「没有结果」前面：没登录的列表页也挂着那块空结果，按空结果认就成了静悄悄的 0 条
    if (needsLogin(page)) throw new LoginRequired('BOSS 直聘');
    if (!page.root || !page.cards) {
      // 明确认出来的空结果是一个答案；零张卡片又认不出空结果，是结构变了
      if (page.empty) return [];
      throw new UnrecognizedResponse('BOSS', page.url, `列表页找不到岗位卡片（${BOSS_DOM.list.card}）`);
    }
    const out: Posting[] = [];
    const missing = { link: 0, title: 0, company: 0 };
    for (const c of page.cards) {
      const id = bossJobIdFromHref(c.href ?? '');
      if (!id) missing.link += 1;
      if (!c.title) missing.title += 1;
      if (!c.company) missing.company += 1;
      if (!id || !c.title || !c.company) continue;
      const sal = bossDomSalary(c.salary);
      const skills = (c.skills ?? []).filter(Boolean);
      const tags = (c.tags ?? []).filter(Boolean);
      pushPosting(
        {
          platform: 'boss',
          platform_job_id: id,
          url: `https://www.zhipin.com/job_detail/${id}.html`,
          company_name: c.company,
          title: c.title,
          city: bossCity(c.area),
          salary_raw: sal.raw,
          salary_min_yuan: sal.min,
          salary_max_yuan: sal.max,
          salary_months: sal.months,
          // 卡片上只有摘要。JD 全文要开详情页 —— 那是另一次 reserve，由内核按预算决定
          jd_text: [c.title, skills.join('、'), ...tags].filter(Boolean).join('\n'),
          apply_channel: 'chat',
          attrs: bossAttrs(tags.join(' '), skills),
          collected_by: BOSS_DOM_LIST,
          collected_at: now(),
        },
        out, 'BOSS', page.url,
      );
    }
    if (out.length === 0) {
      const lacks = Object.entries({ 链接: missing.link, 职位名: missing.title, 公司: missing.company })
        .filter(([, n]) => n > 0).map(([k, n]) => `缺${k} ${n} 张`).join('、');
      throw new UnrecognizedResponse('BOSS', page.url, `有 ${page.cards.length} 张卡片，一张都认不全：${lacks}`);
    }
    return out;
  },

  parseDetailDom(raw) {
    const page = asPage(raw);
    const j = page.job;
    if (needsLogin(page)) throw new LoginRequired('BOSS 直聘');
    if (!page.root || !j) {
      throw new UnrecognizedResponse('BOSS', page.url, `详情页找不到岗位区（${BOSS_DOM.detail.root}）`);
    }
    // 独立详情页看地址；列表页右边那块的地址里没有 id，看那一块自己的链接
    const id = bossDom.jobIdFromUrl(page.url) ?? bossJobIdFromHref(j.href ?? '');
    const lacks = [
      !id && `岗位 id（地址里没有，${BOSS_DOM.detail.link} 也没有）`,
      !j.title && `职位名（${BOSS_DOM.detail.title}）`,
      !j.company && `公司（${BOSS_DOM.detail.company}）`,
      !j.jd && `JD 正文（${BOSS_DOM.detail.jd}）`,
    ].filter(Boolean);
    if (lacks.length > 0) {
      throw new UnrecognizedResponse('BOSS', page.url, `详情页缺：${lacks.join('、')}`);
    }
    const sal = bossDomSalary(j.salary);
    const out: Posting[] = [];
    pushPosting(
      {
        platform: 'boss',
        platform_job_id: id!,
        url: `https://www.zhipin.com/job_detail/${id}.html`,
        company_name: j.company,
        title: j.title,
        city: bossCity(j.city),
        salary_raw: sal.raw,
        salary_min_yuan: sal.min,
        salary_max_yuan: sal.max,
        salary_months: sal.months,
        jd_text: j.jd,
        apply_channel: 'chat',
        attrs: bossAttrs([j.experience, j.degree].filter(Boolean).join(' '), (j.skills ?? []).filter(Boolean)),
        collected_by: BOSS_DOM_DETAIL,
        collected_at: now(),
      },
      out, 'BOSS', page.url,
    );
    return out[0]!;
  },
};

export const bossMatcher: SiteMatcher = {
  site: 'boss',
  label: 'BOSS 直聘',
  searchUrl(keyword, city, hire) {
    const p = new URLSearchParams({ query: keyword });
    // 城市要码不要名。查不到就不带这个参数 —— 把「杭州」原样塞进去
    // 会得到一个静默的全国结果，那比报错难发现得多。
    const code = bossCityCode(city);
    if (code) p.set('city', code);
    // 求职类型：1902 实习（对着用户实际的筛选地址认的），1901 全职。
    // BOSS 没有单独的「校招」档，校招岗挂在全职里
    if (hire) p.set('jobType', hire === '实习' ? '1902' : '1901');
    // 新版站的列表页是 /web/geek/jobs（2026-10-04 用户实际用的那一页）
    return `https://www.zhipin.com/web/geek/jobs?${p.toString()}`;
  },
  matches(url) {
    return url.includes('/wapi/zpgeek/search/joblist.json');
  },
  riskCodes: BOSS_RISK_CODES,
  risk(res) {
    let body: any;
    try {
      body = JSON.parse(res.bodyText);
    } catch {
      return { blocked: false };
    }
    if (BOSS_RISK_CODES.includes(body?.code)) {
      return { blocked: true, code: body.code, reason: `响应 code=${body.code}：${body.message ?? ''}` };
    }
    // 码表永远追不上平台。message 关键字兜底，否则新码会被当成
    // 「登录失败」而不是「被限流」，然后你会去反复重登 —— 最糟的反应。
    return riskFromMessage(body?.message);
  },
  parse(res: CapturedResponse) {
    let body: any;
    try {
      body = JSON.parse(res.bodyText);
    } catch {
      throw new UnrecognizedResponse('BOSS', res.url, '不是合法 JSON');
    }
    const list: BossJob[] | undefined = body?.zpData?.jobList;
    if (!Array.isArray(list)) {
      throw new UnrecognizedResponse('BOSS', res.url, 'zpData.jobList 不是数组');
    }
    const out: Posting[] = [];
    for (const j of list) {
      if (!j.encryptJobId || !j.jobName || !j.brandName) continue;
      if (j.jobValidStatus === 0) continue;
      const sal = parseBossSalary(j.salaryDesc);
      const tech = [...(j.skills ?? []), ...(j.jobLabels ?? [])].filter(Boolean);
      pushPosting(
        {
          platform: 'boss',
          platform_job_id: j.encryptJobId,
          url: `https://www.zhipin.com/job_detail/${j.encryptJobId}.html`,
          company_name: j.brandName,
          title: j.jobName,
          city: [j.cityName, j.areaDistrict].filter(Boolean).join(' ') || null,
          salary_raw: j.salaryDesc ?? null,
          salary_min_yuan: sal.min,
          salary_max_yuan: sal.max,
          salary_months: sal.months,
          // 列表接口只有摘要。JD 全文要开详情页 —— 那是另一次 reserve，
          // 由内核按预算决定开不开，matcher 不替它决定。
          jd_text: [j.jobName, tech.join('、'), j.jobExperience, j.jobDegree]
            .filter(Boolean).join('\n') || j.jobName,
          apply_channel: 'chat',
          attrs: {
            ...(tech.length > 0 ? { tech_stack: { value: tech, confidence: 'explicit_jd' } } : {}),
            ...(j.jobDegree ? { education: { value: j.jobDegree, confidence: 'explicit_jd' } } : {}),
          },
          collected_by: 'boss-cdp@1',
          collected_at: now(),
        },
        out, 'BOSS', res.url,
      );
    }
    return out;
  },
  dom: bossDom,
};

// ── 51job（前程无忧）──────────────────────────────────────────────────────
//
// 它的接口要 acw_sc__v2（阿里云 WAF 的 JS cookie）+ 瑞数系动态参数 +
// HMAC 签名头，全部由页面混淆 JS 现算。被动捕获根本不需要面对这个：
// 浏览器自己执行了那段 JS，我只读已经回到页面里的响应。

interface JobItem {
  jobId?: string;
  jobName?: string;
  companyName?: string;
  provideSalaryString?: string;
  jobAreaString?: string;
  workYearString?: string;
  degreeString?: string;
  jobTags?: string[];
  jobDescribe?: string;
}

/** 「2.5-4万/月」「15-25K·13薪」都要认。认不出全 null。 */
export function parse51Salary(s: string | undefined): {
  min: number | null;
  max: number | null;
  months: number | null;
} {
  if (!s) return { min: null, max: null, months: null };
  const months = Number(s.match(/·?\s*(\d{2})\s*薪/)?.[1] ?? '') || null;
  const m = s.match(/(\d+(?:\.\d+)?)\s*-\s*(\d+(?:\.\d+)?)\s*([千万KkWw])/);
  if (!m) return { min: null, max: null, months };
  const u = m[3]!.toLowerCase();
  const mul = u === '千' || u === 'k' ? 1000 : 10_000;
  const perYear = /\/\s*年/.test(s);
  const f = (n: number): number => Math.round((n * mul) / (perYear ? 12 : 1));
  return { min: f(Number(m[1])), max: f(Number(m[2])), months };
}

export const job51Matcher: SiteMatcher = {
  site: '51job',
  label: '前程无忧',
  searchUrl(keyword, city) {
    const p = new URLSearchParams({ keyword, searchType: '2' });
    if (city) p.set('jobArea', city);
    return `https://we.51job.com/pc/search?${p.toString()}`;
  },
  matches(url) {
    return url.includes('/api/job/search-pc') || url.includes('/open/noauth/search-pc');
  },
  riskCodes: [],
  risk(res) {
    let body: any;
    try {
      body = JSON.parse(res.bodyText);
    } catch {
      return { blocked: false };
    }
    // 51job 没有公开的风控码表，全靠 message 关键字。
    // 这正是「码表 + 关键字兜底」里兜底那一半存在的理由。
    return riskFromMessage(body?.message ?? body?.msg);
  },
  parse(res) {
    let body: any;
    try {
      body = JSON.parse(res.bodyText);
    } catch {
      throw new UnrecognizedResponse('51job', res.url, '不是合法 JSON');
    }
    const list: JobItem[] | undefined = body?.resultbody?.job?.items ?? body?.resultbody?.items;
    if (!Array.isArray(list)) {
      throw new UnrecognizedResponse('51job', res.url, 'resultbody.job.items 不是数组');
    }
    const out: Posting[] = [];
    for (const j of list) {
      if (!j.jobId || !j.jobName || !j.companyName) continue;
      const sal = parse51Salary(j.provideSalaryString);
      const tags = (j.jobTags ?? []).filter(Boolean);
      pushPosting(
        {
          platform: '51job',
          platform_job_id: j.jobId,
          url: `https://jobs.51job.com/${j.jobId}.html`,
          company_name: j.companyName,
          title: j.jobName,
          city: j.jobAreaString ?? null,
          salary_raw: j.provideSalaryString ?? null,
          salary_min_yuan: sal.min,
          salary_max_yuan: sal.max,
          salary_months: sal.months,
          jd_text: j.jobDescribe?.trim()
            ? j.jobDescribe
            : [j.jobName, tags.join('、'), j.workYearString, j.degreeString].filter(Boolean).join('\n'),
          apply_channel: 'form',
          attrs: {
            ...(tags.length > 0 ? { tech_stack: { value: tags, confidence: 'inferred' } } : {}),
            ...(j.degreeString ? { education: { value: j.degreeString, confidence: 'explicit_jd' } } : {}),
          },
          collected_by: '51job-cdp@1',
          collected_at: now(),
        },
        out, '51job', res.url,
      );
    }
    return out;
  },
};

export function riskOf(m: SiteMatcher, res: CapturedResponse): RiskVerdict {
  return m.risk(res);
}
