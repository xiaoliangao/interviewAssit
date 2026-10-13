import type { HostCall } from '@assit/core';
import { stubPage, type StubPage } from './dom-stub.js';

/**
 * BOSS PC 站的合成页面 + 一个照着 `host:web-*` 应答的假外壳。
 *
 * **页面是合成的**，但 2026-10-04 起照真实结构拼：用户在内置浏览器里导出的两份结构大纲
 * （新版列表页 `/web/geek/jobs` 和独立详情页）。`bossNewListHtml` 是新版列表页（右边嵌着详情），
 * `bossDetailHtml` 带上了真实详情页顶上那条吸顶小横幅 —— 它在文档里排在侧栏公司链接前面，
 * 按文档顺序取字会把职位名当成公司名。旧版列表页 `bossListHtml` 留着，列表卡片的选择器两版都认。
 * 里面的人名只有「某女士」这种占位，不含任何真实 HR 姓名。
 *
 * 假外壳不是 mock 掉桥：它把 core 给的脚本原样交给 DOM 桩去跑，
 * 所以 HostBrowserBridge、页面脚本、matcher 走的都是真代码，换掉的只有浏览器。
 */

export const BOSS_JOB_ID = 'a1b2c3d4e5f6g7h8~';
export const BOSS_DETAIL_URL = `https://www.zhipin.com/job_detail/${BOSS_JOB_ID}.html`;

const card = (o: {
  id?: string; title: string; area: string; salary: string; tags: string[]; company: string; skills: string[];
}): string => `
  <li class="job-card-wrapper">
    <div class="job-card-body clearfix">
      ${o.id ? `<a href="/job_detail/${o.id}.html?lid=8xLu&securityId=Zq9T" class="job-card-left">` : '<div class="job-card-left">'}
        <div class="job-title clearfix">
          <span class="job-name">${o.title}</span>
          <span class="job-area-wrapper"><span class="job-area">${o.area}</span></span>
        </div>
        <div class="job-info clearfix">
          <span class="salary">${o.salary}</span>
          <ul class="tag-list">${o.tags.map((t) => `<li>${t}</li>`).join('')}</ul>
          <div class="info-public">某女士<em>招聘者</em></div>
        </div>
      ${o.id ? '</a>' : '</div>'}
      <div class="job-card-right">
        <div class="company-info">
          <h3 class="company-name"><a href="/gongsi/c0ffee.html">${o.company}</a></h3>
          <ul class="company-tag-list"><li>互联网</li><li>B轮</li><li>100-499人</li></ul>
        </div>
      </div>
    </div>
    <div class="job-card-footer clearfix">
      <ul class="tag-list">${o.skills.map((t) => `<li>${t}</li>`).join('')}</ul>
      <div class="info-desc">五险一金，带薪年假</div>
    </div>
  </li>`;

export const bossListHtml = (cards: string[], extra = ''): string => `<!doctype html>
<html><head><title>「后端开发招聘」-BOSS直聘</title></head><body>
<div class="page-job-wrapper"><div class="search-job-result">
  <ul class="job-list-box">${cards.join('\n')}</ul>
</div></div>${extra}
</body></html>`;

/** 新版列表页的一张卡片（2026-10-04 对过真实结构） */
const newCard = (o: { id: string; title: string; company: string; area: string; active?: boolean }): string => `
  <div class="card-area is-seen"><div class="job-card-wrap${o.active ? ' active' : ''}">
    <li class="job-card-box">
      <div class="job-info">
        <div class="job-title clearfix">
          <a class="job-name" href="/job_detail/${o.id}.html">${o.title}</a>
          <span class="job-salary">&#xe031;&#xe034;&#xe030;-&#xe035;&#xe030;&#xe030;元/天</span>
        </div>
        <ul class="tag-list"><li>4天/周</li><li>3个月</li><li>本科</li></ul>
      </div>
      <div class="job-card-footer">
        <a class="boss-info" href="/gongsi/c0ffee.html"><div class="boss-logo"><img src="l.png"></div><span class="boss-name">${o.company}</span></a>
        <span class="company-location">${o.area}</span>
      </div>
    </li>
  </div></div>`;

export const NEW_LIST_JOB_ID = 'n3w4l5i6s7t8abcd~';
export const NEW_LIST_URL = 'https://www.zhipin.com/web/geek/jobs?city=101210100&jobType=1902&query=agent';

/**
 * 新版列表页：左边卡片，右边嵌着选中那一张的详情。地址里没有岗位 id ——
 * 右边那块是哪个岗位，看它底部「查看更多信息」的链接，退而看选中卡片。
 * 右边那块的薪资是混淆字体；城市 / 周期 / 学历是三个没有类名的 li；正文里夹着反爬的隐藏字
 */
export const bossNewListHtml = (opts: { pane?: boolean; moreLink?: boolean; active?: boolean } = {}): string => {
  const pane = opts.pane ?? true;
  const active = opts.active ?? true;
  return `<!doctype html>
<html><head><title>「杭州招聘」-2026年杭州人才招聘信息 - BOSS直聘</title></head><body>
<div class="job-recommend-result"><div class="recommend-result-inner"><div class="recommend-result-job clearfix">
  <div class="job-list-container"><ul class="rec-job-list">
    ${newCard({ id: 'o0t1h2e3r4abcdef~', title: '研发效能 Agent 工程师', company: '另一家大厂', area: '杭州·余杭区·仓前' })}
    ${newCard({ id: NEW_LIST_JOB_ID, title: 'AI Agent 开发实习生（全栈）', company: '知识坐标某某', area: '杭州·余杭区·仓前', active })}
  </ul></div>
  ${pane ? `<div class="job-detail-container"><div class="job-detail-box">
    <div class="job-detail-header has-shadow"><div class="job-header-info">
      <div class="job-detail-info"><span class="job-name">AI Agent 开发实习生（全栈）</span><span class="job-salary">&#xe031;-&#xe035;元/天</span></div>
      <ul class="tag-list"><li><a href="/c101210100/">杭州</a></li><li><span>4天/周 3个月</span></li><li><span>本科</span></li></ul>
    </div>
    <div class="job-detail-op clearfix"><a class="op-btn op-btn-like" href="javascript:;">收藏</a><a class="op-btn op-btn-chat" href="javascript:;">立即沟通</a></div></div>
    <div class="job-detail-body">
      <div class="job-detail-operate"><a class="link-report-new" href="javascript:;">举报</a></div>
      <h3 class="title">职位描述</h3>
      <p class="desc">【岗位职责】<br>1.参与 AI Agent 系统开发，包括任务规划、工具调用、RAG 检索增强。<br>【任职要求】<br>1.熟悉 Python / TypeScript，了解 LLM 应用开发。</p>
      <div class="job-boss-info"><div><h2 class="name">某女士 在线</h2><div class="boss-info-attr">知识坐标某某 · hr</div></div></div>
      <div class="job-address"><span class="job-address-title">工作地址</span><p class="job-address-desc">杭州余杭区某某广场</p></div>
      ${opts.moreLink ?? true ? `<a class="more-job-btn" href="/job_detail/${NEW_LIST_JOB_ID}.html">查看更多信息</a>` : ''}
    </div>
  </div></div>` : ''}
</div></div></div>
</body></html>`;
};

export const BOSS_CARDS = {
  normal: card({
    id: BOSS_JOB_ID, title: '后端开发工程师', area: '杭州·余杭区·仓前', salary: '25-40K·15薪',
    tags: ['3-5年', '本科'], company: '某某科技', skills: ['Go', 'MySQL', 'Redis'],
  }),
  /** 薪资走了混淆字体：读出来是私有区字形，不是数字 */
  obfuscated: card({
    id: 'z9y8x7w6v5u4t3s2~', title: 'Java 开发', area: '杭州·西湖区', salary: '&#xe031;&#xe032;-&#xe035;&#xe030;K',
    tags: ['1-3年', '大专'], company: '另一家网络', skills: ['Java'],
  }),
  intern: card({
    id: 'i0n1t2e3r4n5abcd~', title: '后端开发实习生', area: '上海·浦东新区', salary: '200-300元/天',
    tags: ['在校/应届', '本科'], company: '某某科技', skills: [],
  }),
  /** 广告位：没有岗位链接 */
  noLink: card({ title: '推广', area: '杭州', salary: '面议', tags: [], company: '推广位', skills: [] }),
};

export const bossDetailHtml = (opts: { jd?: string; salary?: string } = {}): string => `<!doctype html>
<html><head><title>「后端开发工程师招聘」_某某科技招聘-BOSS直聘</title></head><body>
<div class="job-banner"><div class="inner home-inner"><div class="job-primary detail-box">
  <div class="info-primary">
    <div class="name"><h1 title="后端开发工程师">后端开发工程师</h1><span class="salary">${opts.salary ?? '25-40K·15薪'}</span></div>
    <p><a class="text-desc text-city" href="/c101210100/">杭州</a><span class="text-desc text-experiece">3-5年</span><span class="text-desc text-degree">本科</span></p>
  </div>
  <div class="job-op"><a class="btn btn-startchat" href="javascript:;">立即沟通</a></div>
</div></div></div>
<div class="smallbanner"><div class="inner home-inner"><div class="company-info">
  <div class="name"><span class="job-title">后端开发工程师</span><span class="badge">${opts.salary ?? '25-40K·15薪'}</span></div>
</div></div></div>
<div class="job-box"><div class="inner home-inner"><div class="job-detail">
  <div class="job-detail-section">
    <h3>职位描述</h3>
    <ul class="job-keyword-list"><li>Go</li><li>Kubernetes</li></ul>
    <div class="job-sec-text">${opts.jd ?? '岗位职责：<br>1. 负责订单系统的设计与开发；<br>2. 参与用户身份验证模块的重构。<br>任职要求：<br>1. 本科及以上学历，3 年以上 Go 经验；<br>2. 熟悉 MySQL、Redis，有高并发经验优先。'}</div>
  </div>
  <div class="job-boss-info"><h2 class="name">某女士</h2><div class="boss-info-attr">某某科技 · 招聘者</div></div>
</div>
<div class="sider-company"><p>公司基本信息</p>
  <div class="company-info">
    <a href="/gongsi/c0ffee.html" ka="job-detail-company-logo_custompage"><img src="logo.png"></a>
    <a href="/gongsi/c0ffee.html" ka="job-detail-company_custompage">某某科技</a>
  </div>
</div>
</div></div></body></html>`;

export const BOSS_RISK_HTML = `<!doctype html><html><head><title>BOSS直聘</title></head><body>
<div class="error-content"><p>当前 IP 地址可能存在异常访问行为，完成验证后即可正常使用。</p><div class="btn">点击进行验证</div></div>
</body></html>`;

export const BOSS_EMPTY_HTML = `<!doctype html><html><head><title>BOSS直聘</title></head><body>
<div class="search-job-result"><div class="job-empty-wrapper">没有找到相关职位，换个关键词试试</div></div>
</body></html>`;

/**
 * 没登录时的新版列表页（2026-10-13 对着真实页面摆的）：页头「登录/注册」，结果区是空结果加「立即登录」，
 * 底部嵌着登录框，写着「发送验证码」「首次验证通过即注册」—— 拿正文碰风控关键字就是「验证」
 */
export const BOSS_LOGGED_OUT_HTML = `<!doctype html><html><head><title>「杭州招聘」-2026年杭州人才招聘信息 - BOSS直聘</title></head><body>
<div id="header"><div class="user-nav"><a class="link-sign-resume" href="https://www.zhipin.com/web/user/">我要找工作</a>
  <a class="btn btn-outline header-login-btn" href="https://www.zhipin.com/web/user/">登录/注册</a></div></div>
<div class="search-job-result"><div class="job-empty-wrapper"><div class="job-empty-box">
  <p>没有更多职位，尝试登录查看全部职位</p><a class="login-btn" href="javascript:;">立即登录</a>
</div></div></div>
<div class="login-entry"><p>APP扫码登录</p><p>登录立即与BOSS沟通</p><p>首次验证通过即注册BOSS直聘账号</p>
  <span>+86</span><a href="javascript:;">发送验证码</a><a href="javascript:;">登录/注册</a></div>
</body></html>`;

/** 登录之后的页头里还留着那颗按钮，只是藏着 */
export const bossHiddenLoginHtml = (inner: string): string =>
  inner.replace('<body>', '<body><a class="header-login-btn" style="display:none" href="https://www.zhipin.com/web/user/">登录/注册</a>');

/** 改了版的列表页：卡片换了类名，旧选择器一个都对不上 */
export const BOSS_REDESIGNED_HTML = `<!doctype html><html><head><title>BOSS直聘</title></head><body>
<div class="job-feed"><div class="feed-item"><span class="t">后端开发</span><span class="c">某某科技</span></div></div>
</body></html>`;

export const FORM_HTML = `<!doctype html><html><head><title>合成网申表</title></head><body><form>
<label for="name">姓名</label><input id="name" name="name">
<label for="degree">学历</label><select id="degree" name="degree"><option value="">请选择</option><option>本科</option><option>硕士</option></select>
<input type="file" name="resume">
</form></body></html>`;

export interface FakeHost {
  host: HostCall;
  /** 按顺序记下开过的地址（导航的那个，跳转之前） */
  opened: string[];
  /** 跳转之后落到的地址 */
  landed: string[];
  /** 当前开着的标签页 */
  pages: Map<string, StubPage & { url: string }>;
  /** 每个 host 通道被叫了几次 */
  calls: string[];
  /** 真的点下去的那几下：落点处最里面那个元素的字 */
  clicks: string[];
  /** 读页面模式下滚了几次（所有标签页加起来） */
  scrolls(): number;
}

/**
 * 照 `host:web-*` 应答的假外壳。`route(url)` 决定开一个地址时给哪张页面；
 * 返回 null 表示这个地址打不开，返回 `{ redirect }` 表示服务端跳转（Google 的 /goto）——
 * 标签页落在跳转之后的地址上，`opened` 里记的是导航的那个地址，`landed` 里记落地的
 */
export function fakeWebHost(
  route: (url: string) => string | { redirect: string } | null,
  opts: { netListen?: boolean } = {},
): FakeHost {
  const pages = new Map<string, StubPage & { url: string }>();
  const opened: string[] = [];
  const landed: string[] = [];
  const calls: string[] = [];
  const clicks: string[] = [];
  let seq = 0;
  /** 开一页：照 route 找内容、跟着跳转走。点击开新标签页、同一页跳过去也走它 */
  const load = (first: string): { url: string; html: string } => {
    let url = first;
    let html = route(url);
    for (let hops = 0; html !== null && typeof html === 'object' && hops < 5; hops++) {
      url = html.redirect;
      html = route(url);
    }
    if (html === null || typeof html === 'object') throw new Error(`打不开 ${url}`);
    return { url, html };
  };
  let closedScrolls = 0;
  const tab = (id: string): StubPage => {
    const p = pages.get(id);
    if (!p) throw new Error(`没有这个标签页：${id}`);
    return p;
  };
  const impl = async (ch: string, args: unknown[]): Promise<unknown> => {
    calls.push(ch);
    switch (ch) {
      case 'host:web-capabilities':
        return {
          netListen: opts.netListen ?? false, engine: 'DOM 桩',
          channels: ['host:web-open', 'host:web-close', 'host:web-tabs', 'host:web-eval', 'host:web-upload', 'host:web-capabilities', 'host:web-click'],
        };
      // 点一下：落点处往上找页面自己的「点击行为」—— data-open 开新标签页（腾讯的卡片），data-go 同一页跳过去，
      // data-swap 原地换成另一页的内容（翻页、筛选，地址不变）。和真的页面一样，点到空白处什么都不发生
      case 'host:web-click': {
        const [id, pt] = args as [string, { x: number; y: number; vw: number }];
        const p = pages.get(id);
        if (!p) throw new Error(`没有这个标签页：${id}`);
        const hit = (p.document as unknown as { elementFromPoint(x: number, y: number): import('./dom-stub.js').StubElement }).elementFromPoint(pt.x, pt.y);
        clicks.push(hit.innerText.slice(0, 40));
        const act = hit.closest('[data-open], [data-go], [data-swap]');
        if (!act) return { ok: true };
        const base = new URL(p.url);
        const to = (k: string): string => new URL(act.getAttribute(k)!, base).href;
        if (act.getAttribute('data-open') !== null) {
          const { url, html } = load(to('data-open'));
          const nid = `t${++seq}`;
          pages.set(nid, Object.assign(stubPage(html, url), { url }));
        } else if (act.getAttribute('data-go') !== null) {
          const { url, html } = load(to('data-go'));
          pages.set(id, Object.assign(stubPage(html, url), { url }));
        } else {
          const { html } = load(to('data-swap'));
          pages.set(id, Object.assign(stubPage(html, p.url), { url: p.url }));
        }
        return { ok: true };
      }
      case 'host:web-open': {
        opened.push(args[0] as string);
        const { url, html } = load(args[0] as string);
        landed.push(url);
        const id = `t${++seq}`;
        pages.set(id, Object.assign(stubPage(html, url), { url }));
        return { tabId: id, url, title: tab(id).document.title };
      }
      case 'host:web-close': {
        const p = pages.get(args[0] as string);
        if (p) closedScrolls += p.scrolls;
        pages.delete(args[0] as string);
        return undefined;
      }
      case 'host:web-tabs':
        return [...pages.entries()].map(([tabId, p]) => ({ tabId, url: p.url, title: p.document.title }));
      case 'host:web-eval':
        return tab(args[0] as string).run(args[1] as string) ?? null;
      case 'host:web-upload': {
        const [id, ref, file, script] = args as [string, string, { name: string; mime: string; base64: string }, string];
        const call = `((ref, name, mime, base64) => {${script}})(${[ref, file.name, file.mime, file.base64].map((x) => JSON.stringify(x)).join(', ')})`;
        return tab(id).run(call);
      }
      default:
        throw new Error(`外壳没有实现 ${ch}`);
    }
  };
  return {
    host: impl as unknown as HostCall,
    opened,
    landed,
    pages,
    calls,
    clicks,
    scrolls: () => closedScrolls + [...pages.values()].reduce((n, p) => n + p.scrolls, 0),
  };
}

// ── Google 结果页 ──────────────────────────────────────────────────────────

export interface GoogleResult {
  /** 点进去真正落到的地址 */
  target: string;
  title: string;
  /** 站名（「牛客网」「蜜雪冰城」） */
  source?: string;
  /** 面包屑；不给就照 target 拼（https://host › seg › seg） */
  cite?: string;
  /** 链接直接是明文地址（少数结果、老版页面是这样） */
  direct?: boolean;
}

/** 跳转 token → 落地地址。token 故意是一串看不出地址的字，和真的 /goto 一样不透明 */
const gotoTargets = new Map<string, string>();

export function gotoUrl(target: string): string {
  const token = `CAES${Buffer.from(target).toString('base64url').split('').reverse().join('')}`;
  gotoTargets.set(token, target);
  return `/goto?url=${token}`;
}

/** 开一条 Google 跳转时落到哪；不是跳转就回 null */
export function googleRedirect(url: string): { redirect: string } | null {
  const m = url.match(/^https:\/\/www\.google\.com\/goto\?url=([^&]+)/);
  const target = m ? gotoTargets.get(m[1]!) : undefined;
  return target ? { redirect: target } : null;
}

export const GOOGLE_SEARCH = /^https:\/\/www\.google\.com\/search\?q=/;

const citeOf = (target: string): string => {
  const u = new URL(target);
  return [`${u.protocol}//${u.host}`, ...u.pathname.split('/').filter(Boolean).slice(0, 2)].join(' › ');
};

/**
 * 照 Google 结果页拼（2026-10-04 内置浏览器同款 WebKit 实测的结构）：每条一个 .MjjYud，标题链接是不透明的
 * /goto 跳转，站名 .VuuXrf 和面包屑 cite 在链接里面、摘要在旁边。第一条带两条子链接（「站点链接」那种），
 * 末尾一条指回 Google 自己（翻页）
 */
export function googleHtml(results: GoogleResult[]): string {
  const card = (r: GoogleResult, i: number): string => {
    const href = r.direct ? r.target : gotoUrl(r.target);
    const cite = (r.cite ?? citeOf(r.target)).replace(/ › (.*)$/, '<span class="ylgVCe"> › $1</span>');
    const subs = i === 0
      ? `<div class="sub"><a href="${gotoUrl(`${r.target}#a`)}"><h3>子链接一</h3></a><a href="${gotoUrl(`${r.target}#b`)}"><h3>子链接二</h3></a></div>` : '';
    return `<div class="MjjYud"><div class="A6K0A"><div class="tF2Cxc"><div class="yuRUbf"><div class="b8lM7"><span><a class="zReHs" href="${href}"><h3 class="LC20lb">${r.title}</h3><br><div class="notranslate"><div class="CA5RN"><div><span class="VuuXrf">${r.source ?? ''}</span></div><div class="byrV5b"><cite class="qLRx3b">${cite}</cite></div></div></div></a></span></div></div><div class="VwiC3b">摘要：${r.title}</div>${subs}</div></div></div>`;
  };
  return `<html><head><title>搜索 - Google 搜索</title></head><body><div id="search"><div id="rso">
    ${results.map(card).join('\n')}
    <div class="MjjYud"><a href="/search?q=x&amp;start=10"><h3>更多结果</h3></a></div>
  </div></div></body></html>`;
}

/** Google 的人机验证页（/sorry/） */
export const GOOGLE_SORRY_HTML = `<html><head><title>https://www.google.com/search?q=x</title></head><body>
  <div>我们的系统检测到您的计算机网络中存在异常流量。</div><form id="captcha-form" action="index"><div id="recaptcha"></div></form>
</body></html>`;
