import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  BOSS_DOM,
  GuardBlocked,
  HostBrowserBridge,
  LoginRequired,
  RiskTripped,
  UnrecognizedResponse,
  bossDom,
  bossMatcher,
  collectViaCdp,
  firstRunState,
  ingestPosting,
  lockState,
  openDb,
  reserve,
  usedToday,
  type Db,
} from '@assit/core';
import { JobSource } from '@assit/contract';
import { stubPage } from './dom-stub.js';
import {
  BOSS_CARDS,
  BOSS_DETAIL_URL,
  BOSS_EMPTY_HTML,
  BOSS_JOB_ID,
  BOSS_LOGGED_OUT_HTML,
  BOSS_REDESIGNED_HTML,
  BOSS_RISK_HTML,
  NEW_LIST_JOB_ID,
  NEW_LIST_URL,
  bossDetailHtml,
  bossHiddenLoginHtml,
  bossListHtml,
  bossNewListHtml,
  fakeWebHost,
} from './web-fakes.js';

/**
 * BOSS 读页面模式的契约（DESIGN §4.2 ⑤）。
 *
 * 夹具是合成的 —— 拿不到登录后的真实页面，也不许用自动化去碰真实账号。
 * 所以这里锁的是「matcher 顶部那张选择器表 + 页面脚本 + 解析」这一整条：
 * 合成页 → 页面脚本（在 DOM 桩里真跑）→ Posting，逐个字段断言。
 * 真实页面结构变了，改的是选择器表，这些断言照旧成立。
 */

const SEARCH = bossMatcher.searchUrl('后端', '杭州');
const listPage = (html: string, url = SEARCH): unknown => stubPage(html, url).run(bossDom.listJs);
const detailPage = (html: string, url = BOSS_DETAIL_URL): unknown => stubPage(html, url).run(bossDom.detailJs);

describe('列表页 → Posting', () => {
  it('合成列表页逐项：链接里的 id、城市到区、薪资、经验学历、技能；广告位不算', () => {
    const out = bossDom.parseListDom(listPage(bossListHtml([BOSS_CARDS.normal, BOSS_CARDS.intern, BOSS_CARDS.noLink])));
    expect(out).toHaveLength(2);
    const p = out[0]!;
    expect(p).toMatchObject({
      platform: 'boss',
      platform_job_id: BOSS_JOB_ID,
      // 查询串里的 lid / securityId 是会话令牌，不留
      url: `https://www.zhipin.com/job_detail/${BOSS_JOB_ID}.html`,
      company_name: '某某科技',
      title: '后端开发工程师',
      // 和旁听模式拼出来的「杭州 余杭区」一个样，身份键才对得上
      city: '杭州 余杭区',
      salary_raw: '25-40K·15薪',
      salary_min_yuan: 25_000,
      salary_max_yuan: 40_000,
      salary_months: 15,
      apply_channel: 'chat',
      collected_by: 'boss-dom@1',
    });
    expect(p.attrs.tech_stack).toMatchObject({ value: ['Go', 'MySQL', 'Redis'], confidence: 'explicit_jd' });
    expect(p.attrs.education).toMatchObject({ value: '本科', confidence: 'explicit_jd' });
    expect(p.attrs.exp_years_min).toMatchObject({ value: 3, confidence: 'explicit_jd' });
    // 卡片上只有摘要，不冒充 JD 全文
    expect(p.jd_text).toBe('后端开发工程师\nGo、MySQL、Redis\n3-5年\n本科');
  });

  it('HR 的名字就在卡片上，但不会进来 —— 选择器表里根本没有它', () => {
    const out = bossDom.parseListDom(listPage(bossListHtml([BOSS_CARDS.normal])));
    const all = JSON.stringify(out);
    expect(all).not.toContain('某女士');
    expect(all).not.toContain('招聘者');
    expect(all).not.toContain('securityId');
  });

  it('薪资被字体混淆：四个薪资字段全记 null，不猜', () => {
    const [p] = bossDom.parseListDom(listPage(bossListHtml([BOSS_CARDS.obfuscated])));
    expect(p).toMatchObject({ salary_raw: null, salary_min_yuan: null, salary_max_yuan: null, salary_months: null });
    expect(p!.title).toBe('Java 开发');
  });

  it('实习日薪折成月薪；「在校/应届」是 0 年经验', () => {
    const [p] = bossDom.parseListDom(listPage(bossListHtml([BOSS_CARDS.intern])));
    expect(p!.salary_min_yuan).toBe(Math.round(200 * 21.75));
    expect(p!.attrs.exp_years_min?.value).toBe(0);
    expect(p!.attrs.tech_stack).toBeUndefined();
  });

  it('明确认出来的「没有结果」是一个答案：空数组', () => {
    expect(bossDom.parseListDom(listPage(BOSS_EMPTY_HTML))).toEqual([]);
  });

  it('改了版认不出：抛 UnrecognizedResponse，说清找不到的是卡片 —— 不静默返回空数组', () => {
    expect(() => bossDom.parseListDom(listPage(BOSS_REDESIGNED_HTML))).toThrow(UnrecognizedResponse);
    expect(() => bossDom.parseListDom(listPage(BOSS_REDESIGNED_HTML))).toThrow(BOSS_DOM.list.card);
  });

  it('卡片在、但一张都认不全：说清缺的是哪一项', () => {
    expect(() => bossDom.parseListDom(listPage(bossListHtml([BOSS_CARDS.noLink]))))
      .toThrow(/有 1 张卡片，一张都认不全：缺链接 1 张/);
  });
});

describe('详情页 → Posting', () => {
  it('JD 全文、城市、经验、学历、技能；公司取侧栏里有字的那个链接', () => {
    const p = bossDom.parseDetailDom(detailPage(bossDetailHtml()));
    expect(p).toMatchObject({
      platform: 'boss',
      platform_job_id: BOSS_JOB_ID,
      url: BOSS_DETAIL_URL,
      company_name: '某某科技',
      title: '后端开发工程师',
      city: '杭州',
      salary_min_yuan: 25_000,
      collected_by: 'boss-dom@1+detail',
    });
    expect(p.jd_text).toBe(
      '岗位职责：\n1. 负责订单系统的设计与开发；\n2. 参与用户身份验证模块的重构。\n' +
        '任职要求：\n1. 本科及以上学历，3 年以上 Go 经验；\n2. 熟悉 MySQL、Redis，有高并发经验优先。',
    );
    expect(p.attrs.exp_years_min?.value).toBe(3);
    expect(p.attrs.education?.value).toBe('本科');
    expect(p.attrs.tech_stack?.value).toEqual(['Go', 'Kubernetes']);
    expect(JSON.stringify(p)).not.toContain('某女士');
  });

  it('详情页的薪资混淆了同样记 null', () => {
    const p = bossDom.parseDetailDom(detailPage(bossDetailHtml({ salary: '&#xe032;&#xe035;K' })));
    expect(p.salary_raw).toBeNull();
    expect(p.salary_min_yuan).toBeNull();
  });

  it('JD 正文读不到：抛，说清缺 JD 正文和对应的选择器', () => {
    expect(() => bossDom.parseDetailDom(detailPage(bossDetailHtml({ jd: '' })))).toThrow(/详情页缺：JD 正文/);
  });

  it('地址认 id：只认 zhipin.com 的 job_detail', () => {
    expect(bossDom.jobIdFromUrl(`${BOSS_DETAIL_URL}?lid=1&securityId=2`)).toBe(BOSS_JOB_ID);
    expect(bossDom.jobIdFromUrl(SEARCH)).toBeNull();
    expect(bossDom.jobIdFromUrl(`https://evil.example/job_detail/${BOSS_JOB_ID}.html`)).toBeNull();
  });
});

describe('新版列表页（2026-10-04 对过真实结构）', () => {
  it('左边的卡片照样读得出：链接里的 id、职位名、公司、城市到区；卡片上的薪资是混淆字体，记 null', () => {
    const ps = bossDom.parseListDom(stubPage(bossNewListHtml(), NEW_LIST_URL).run(bossDom.listJs));
    expect(ps.map((p) => p.platform_job_id)).toEqual(['o0t1h2e3r4abcdef~', NEW_LIST_JOB_ID]);
    expect(ps[1]).toMatchObject({ title: 'AI Agent 开发实习生（全栈）', company_name: '知识坐标某某', salary_min_yuan: null });
    expect(ps[1]!.city).toContain('杭州');
  });

  it('卡片上的「4天/周」「3个月」只有实习岗才有：记成实习，盖过 JD 里「2027 届」认出的校招', () => {
    const ps = bossDom.parseListDom(stubPage(bossNewListHtml(), NEW_LIST_URL).run(bossDom.listJs));
    expect(ps[1]!.attrs.hire_type).toMatchObject({ value: '实习', confidence: 'explicit_jd', source: '4天/周' });
    const detail = bossDom.parseDetailDom(stubPage(bossNewListHtml(), NEW_LIST_URL).run(bossDom.detailJs));
    expect(detail.attrs.hire_type?.value).toBe('实习');
    const r = ingestPosting(db, { ...ps[1]!, jd_text: '职位要求：2027 届本科及以上学历在读' });
    const stored = db.prepare('SELECT attrs FROM jobs WHERE id = ?').get(r.jobId) as { attrs: string };
    expect(JSON.parse(stored.attrs).hire_type.value).toBe('实习');
    // 社招卡片上是「3-5年」：不是实习
    expect(bossDom.parseListDom(listPage(bossListHtml([BOSS_CARDS.normal])))[0]!.attrs.hire_type).toBeUndefined();
  });

  it('右边嵌着的详情：id 取那一块「查看更多信息」的链接，公司取选中的卡片，城市 / 周期 / 学历按顺序', () => {
    const p = bossDom.parseDetailDom(stubPage(bossNewListHtml(), NEW_LIST_URL).run(bossDom.detailJs));
    expect(p).toMatchObject({
      platform_job_id: NEW_LIST_JOB_ID,
      url: `https://www.zhipin.com/job_detail/${NEW_LIST_JOB_ID}.html`,
      title: 'AI Agent 开发实习生（全栈）',
      company_name: '知识坐标某某',
      city: '杭州',
      salary_min_yuan: null,
      collected_by: 'boss-dom@1+detail',
    });
    expect(p.jd_text).toContain('参与 AI Agent 系统开发');
    expect(p.attrs.education?.value).toBe('本科');
    // HR 的名字就在那一块里（「某女士 在线」），但表里没有它的选择器
    expect(JSON.stringify(p)).not.toContain('某女士');
  });

  it('那一块没有「查看更多信息」时，退而取选中卡片的标题链接', () => {
    const p = bossDom.parseDetailDom(stubPage(bossNewListHtml({ moreLink: false }), NEW_LIST_URL).run(bossDom.detailJs));
    expect(p.platform_job_id).toBe(NEW_LIST_JOB_ID);
  });

  it('眼前这一页讲的是哪个岗位：详情页看地址，列表页看右边那块；只有列表、没展开的是 null；别的站是 null', () => {
    const cur = (html: string, url: string): string | null => bossDom.jobIdFromPage(stubPage(html, url).run(bossDom.currentJs));
    expect(cur(bossDetailHtml(), `${BOSS_DETAIL_URL}?securityId=x`)).toBe(BOSS_JOB_ID);
    expect(cur(bossNewListHtml(), NEW_LIST_URL)).toBe(NEW_LIST_JOB_ID);
    expect(cur(bossNewListHtml({ pane: false, active: false }), NEW_LIST_URL)).toBeNull();
    // 链接长在别的站上也不认：id 只从 zhipin.com 的页面里取
    expect(cur(bossNewListHtml(), 'https://evil.example/web/geek/jobs')).toBeNull();
  });

  it('真实详情页顶上的吸顶横幅写着「职位名 + 薪资」，排在侧栏公司前面：公司名不能取到它', () => {
    const raw = stubPage(bossDetailHtml(), BOSS_DETAIL_URL).run(bossDom.detailJs) as { job: { company: string } };
    expect(raw.job.company).toBe('某某科技');
  });

  it('搜索页用新版站的地址 /web/geek/jobs', () => {
    expect(bossMatcher.searchUrl('agent', '杭州')).toMatch(/^https:\/\/www\.zhipin\.com\/web\/geek\/jobs\?/);
  });
});

describe('页面级风控', () => {
  it('认不出岗位结构、正文写着要验证：上锁那一类', () => {
    const v = bossDom.pageRisk(listPage(BOSS_RISK_HTML));
    expect(v).toMatchObject({ blocked: true, lock: 'captcha' });
    expect(v.reason).toContain('验证');
  });

  it('跳到登录页是登录墙；停在安全校验页是验证码', () => {
    expect(bossDom.pageRisk(listPage('<html><body>请登录</body></html>', 'https://www.zhipin.com/web/user/?ka=header-login')))
      .toMatchObject({ blocked: true, lock: 'login_wall' });
    expect(bossDom.pageRisk(listPage('<html><body></body></html>', 'https://www.zhipin.com/web/common/security-check.html?seed=x')))
      .toMatchObject({ blocked: true, lock: 'captcha' });
    // 真实的安全校验页挂在 /passport/ 底下：认成登录页会让人去反复重登
    expect(bossDom.pageRisk(listPage('<html><body></body></html>', 'https://www.zhipin.com/web/passport/zp/security.html?code=37')))
      .toMatchObject({ blocked: true, lock: 'captcha' });
  });

  it('安全校验页一闪而过、自己跳回来：停在上面时不算「好了」，接着等', () => {
    const at = (url: string): unknown => stubPage('<html><body></body></html>', url).run(bossDom.listReadyJs);
    expect(at('https://www.zhipin.com/web/passport/zp/security.html?code=37')).toBe(false);
    expect(at('https://www.zhipin.com/web/user/?ka=header-login')).toBe(true);
  });

  it('没登录不是风控：登录框里写着「发送验证码」也不上锁，读的时候说要登录 —— 不按空结果静悄悄给 0 条', () => {
    const raw = listPage(BOSS_LOGGED_OUT_HTML);
    expect(bossDom.pageRisk(raw).blocked).toBe(false);
    expect(() => bossDom.parseListDom(raw)).toThrow(LoginRequired);
    // 详情页同理：认不出岗位、看得见「登录/注册」
    const d = detailPage(BOSS_LOGGED_OUT_HTML);
    expect(bossDom.pageRisk(d).blocked).toBe(false);
    expect(() => bossDom.parseDetailDom(d)).toThrow(LoginRequired);
  });

  it('「登录/注册」藏着的、或者岗位都认出来了：照常读，登录的记号不算数', () => {
    expect(() => bossDom.parseListDom(listPage(bossHiddenLoginHtml(BOSS_EMPTY_HTML)))).not.toThrow();
    expect(bossDom.parseListDom(listPage(bossHiddenLoginHtml(BOSS_EMPTY_HTML)))).toEqual([]);
    const anon = BOSS_LOGGED_OUT_HTML.replace('<div class="search-job-result">', bossListHtml([BOSS_CARDS.normal]).replace(/^[\s\S]*<body>|<\/body>[\s\S]*$/g, '') + '<div class="search-job-result">');
    expect(bossDom.parseListDom(listPage(anon))).toHaveLength(1);
    // 认不出岗位结构时，看不见登录记号的空白页照旧拿正文碰关键字
    expect(bossDom.pageRisk(listPage(bossHiddenLoginHtml(BOSS_RISK_HTML)))).toMatchObject({ blocked: true, lock: 'captcha' });
  });

  it('卡片都在，但弹层里写着访问频繁：照样停', () => {
    const html = bossListHtml([BOSS_CARDS.normal], '<div class="dialog-wrap"><p>您的访问频繁，请稍后再试</p></div>');
    expect(bossDom.pageRisk(listPage(html))).toMatchObject({ blocked: true, lock: 'rate_limited' });
  });

  it('JD 里写着「身份验证」不算 —— 认出了岗位结构，就不拿正文去碰关键字', () => {
    expect(bossDom.pageRisk(detailPage(bossDetailHtml())).blocked).toBe(false);
    expect(bossDom.pageRisk(listPage(bossListHtml([BOSS_CARDS.normal]))).blocked).toBe(false);
  });
});

// ── 内核：旁听不了网络的桥上，collectViaCdp 改走读页面 ──────────────────────

let dir: string;
let db: Db;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'assit-bossdom-'));
  process.env.ASSIT_DATA_DIR = dir;
  db = openDb();
  db.prepare(`INSERT INTO platform_safety_state (platform, first_run_cleared_at) VALUES ('boss', datetime('now'))`).run();
});
afterEach(() => {
  db.close();
  delete process.env.ASSIT_DATA_DIR;
  fs.rmSync(dir, { recursive: true, force: true });
});

const src = (over: Partial<Record<string, unknown>> = {}) =>
  JobSource.parse({ platform: 'cdp', id: 'boss', site: 'boss', keywords: ['后端'], cities: ['杭州'], enabled: true, ...over }) as any;
const noSleep = async (): Promise<void> => undefined;
const INTERN_URL = 'https://www.zhipin.com/job_detail/i0n1t2e3r4n5abcd~.html';
const accessCount = (stage: string): number =>
  (db.prepare("SELECT COUNT(*) n FROM platform_access_events WHERE platform='boss' AND stage=?").get(stage) as { n: number }).n;

/** 列表页给两张卡片，详情页各给一张 */
const site = (over: Record<string, string | null> = {}) => fakeWebHost((url) => {
  if (url in over) return over[url]!;
  if (url.includes('/web/geek/job')) return bossListHtml([BOSS_CARDS.normal, BOSS_CARDS.intern]);
  if (url === BOSS_DETAIL_URL) return bossDetailHtml();
  if (url === INTERN_URL) return bossDetailHtml({ jd: '实习职责：参与后端接口开发。' });
  return null;
});

describe('读页面模式的内核', () => {
  it('只导航、滚动、读：列表一页一个 reserve，详情一页一个 reserve，JD 换成全文', async () => {
    const f = site();
    const r = await collectViaCdp(db, src(), { bridge: new HostBrowserBridge(f.host), sleepImpl: noSleep, scrolls: 2 });
    expect(r.postings).toHaveLength(2);
    expect(r.postings[0]!.jd_text).toContain('负责订单系统的设计与开发');
    expect(r.postings[0]!.collected_by).toBe('boss-dom@1+detail');
    // 身份相关的字段以列表为准：城市还是「杭州 余杭区」，不被详情页的「杭州」盖掉
    expect(r.postings[0]!.city).toBe('杭州 余杭区');
    // 技能取两边的并集
    expect(r.postings[0]!.attrs.tech_stack?.value).toEqual(['Go', 'MySQL', 'Redis', 'Kubernetes']);
    expect(f.opened[0]).toContain('zhipin.com/web/geek/job');
    expect(f.opened.slice(1)).toEqual([BOSS_DETAIL_URL, INTERN_URL]);
    expect(f.scrolls()).toBe(2);
    expect(accessCount('list')).toBe(1);
    expect(accessCount('detail')).toBe(2);
    // 零注入：外壳只被要过「开、跑一段字、关」，没有传文件，标签页都关了
    expect(new Set(f.calls)).toEqual(new Set(['host:web-capabilities', 'host:web-open', 'host:web-eval', 'host:web-close']));
    expect(f.pages.size).toBe(0);
  });

  it('首轮闸门：只开 1 页列表、只收 1 条、不滚动，再开这一条的详情页 —— 你要确认的是采回来的全貌，不是卡片摘要', async () => {
    db.prepare("DELETE FROM platform_safety_state WHERE platform = 'boss'").run();
    const f = site();
    const r = await collectViaCdp(db, src({ keywords: ['后端', '前端'] }), {
      bridge: new HostBrowserBridge(f.host), sleepImpl: noSleep, scrolls: 3,
    });
    expect(r.postings).toHaveLength(1);
    expect(r.postings[0]!.collected_by).toBe('boss-dom@1+detail');
    expect(r.postings[0]!.jd_text).toContain('负责订单系统的设计与开发');
    expect(f.scrolls()).toBe(0);
    expect(f.opened).toEqual([expect.stringContaining('/web/geek/job'), BOSS_DETAIL_URL]);
    expect(accessCount('list')).toBe(1);
    expect(accessCount('detail')).toBe(1);
    expect(r.rejected.map((x) => x.reason)).toEqual([expect.stringContaining('首次采集')]);
    // 没确认之前，再采一次列表、再开详情都被拦下
    expect(() => reserve(db, 'boss', { stage: 'list' })).toThrow(/首次采集待确认/);
    expect(() => reserve(db, 'boss', { stage: 'detail' })).toThrow(/首次采集待确认/);
  });

  it('首次采集撞上没登录：不上锁、整轮停下；那一页照算今天的页数，但不算首次采集 —— 登录后再采还有那 1 页', async () => {
    db.prepare("DELETE FROM platform_safety_state WHERE platform = 'boss'").run();
    const out = site({ [SEARCH]: BOSS_LOGGED_OUT_HTML });
    await expect(collectViaCdp(db, src({ keywords: ['后端', '前端'] }), { bridge: new HostBrowserBridge(out.host), sleepImpl: noSleep }))
      .rejects.toThrow(LoginRequired);
    expect(lockState(db, 'boss').locked).toBe(false);
    expect(out.opened).toHaveLength(1);
    expect(out.pages.size).toBe(0);
    expect(usedToday(db, 'boss')).toBe(1);
    expect(firstRunState(db, 'boss')).toMatchObject({ pending: true, attempts: 0 });

    // 登录好了再点一次：首次采集那 1 页还在
    const f = site();
    const r = await collectViaCdp(db, src(), { bridge: new HostBrowserBridge(f.host), sleepImpl: noSleep });
    expect(r.postings).toHaveLength(1);
    expect(firstRunState(db, 'boss').attempts).toBe(2);
  });

  it('列表读得到、详情页要登录：不上锁，后面的详情页不再开，收摘要并说出来', async () => {
    const f = site({ [BOSS_DETAIL_URL]: BOSS_LOGGED_OUT_HTML });
    const r = await collectViaCdp(db, src(), { bridge: new HostBrowserBridge(f.host), sleepImpl: noSleep, scrolls: 0 });
    expect(r.postings).toHaveLength(2);
    expect(r.postings.every((p) => p.collected_by === 'boss-dom@1')).toBe(true);
    expect(f.opened).toEqual([expect.stringContaining('/web/geek/job'), BOSS_DETAIL_URL]);
    expect(r.rejected.some((x) => x.reason.startsWith('详情页停在这里') && x.reason.includes('未登录'))).toBe(true);
    expect(lockState(db, 'boss').locked).toBe(false);
  });

  it('详情页预算用完就停：后面的收摘要，并且说出来', async () => {
    const f = site();
    const r = await collectViaCdp(db, src(), {
      bridge: new HostBrowserBridge(f.host), sleepImpl: noSleep, scrolls: 0,
      budget: { dailyPages: 120, perStage: { list: 40, detail: 1 } },
    });
    expect(r.postings).toHaveLength(2);
    expect(r.postings[0]!.collected_by).toBe('boss-dom@1+detail');
    expect(r.postings[1]!.collected_by).toBe('boss-dom@1');
    expect(f.opened).toHaveLength(2);
    expect(r.rejected.some((x) => x.reason.startsWith('详情页停在这里'))).toBe(true);
  });

  it('池里已有全文的岗位不重开详情，也不拿列表摘要去盖它', async () => {
    const first = await collectViaCdp(db, src(), { bridge: new HostBrowserBridge(site().host), sleepImpl: noSleep, scrolls: 0 });
    for (const p of first.postings) ingestPosting(db, p);
    const f = site();
    const r = await collectViaCdp(db, src(), { bridge: new HostBrowserBridge(f.host), sleepImpl: noSleep, scrolls: 0 });
    expect(r.postings).toHaveLength(0);
    expect(f.opened).toHaveLength(1);
    expect(r.rejected.some((x) => x.reason.includes('2 条池里已经有 JD 全文'))).toBe(true);
  });

  it('列表页是风控页：上锁、抛 RiskTripped、不开详情、不重试', async () => {
    const f = site({ [SEARCH]: BOSS_RISK_HTML });
    await expect(collectViaCdp(db, src(), { bridge: new HostBrowserBridge(f.host), sleepImpl: noSleep }))
      .rejects.toThrow(RiskTripped);
    expect(lockState(db, 'boss')).toMatchObject({ locked: true, kind: 'captcha' });
    expect(f.opened).toHaveLength(1);
    expect(() => reserve(db, 'boss')).toThrow(GuardBlocked);
    expect(f.pages.size).toBe(0);
  });

  it('详情页跳到了登录页：上锁（登录墙）、抛', async () => {
    const f = fakeWebHost((url) => {
      if (url.includes('/web/geek/job')) return bossListHtml([BOSS_CARDS.normal]);
      return '<html><body>请先登录</body></html>';
    });
    // 假外壳开详情页时地址被「跳」到了登录页
    const host = (async (ch: string, args: unknown[]) => {
      if (ch === 'host:web-open' && String(args[0]).includes('job_detail')) {
        return (f.host as any)('host:web-open', ['https://www.zhipin.com/web/user/?ka=header-login', args[1]]);
      }
      return (f.host as any)(ch, args);
    }) as any;
    await expect(collectViaCdp(db, src(), { bridge: new HostBrowserBridge(host), sleepImpl: noSleep, scrolls: 0 }))
      .rejects.toThrow(/登录页/);
    expect(lockState(db, 'boss')).toMatchObject({ locked: true, kind: 'login_wall' });
  });

  it('列表页改了版：不上锁（改版和风控是两回事），rejected 里说清找不到卡片', async () => {
    const f = site({ [SEARCH]: BOSS_REDESIGNED_HTML });
    const r = await collectViaCdp(db, src(), { bridge: new HostBrowserBridge(f.host), sleepImpl: noSleep });
    expect(r.postings).toHaveLength(0);
    expect(r.rejected[0]!.reason).toContain('找不到岗位卡片');
    expect(lockState(db, 'boss').locked).toBe(false);
  });

  it('没有读页面模式的平台在内置浏览器上明说采不了，指向粘贴', async () => {
    const f = site();
    await expect(
      collectViaCdp(db, src({ id: '51', site: '51job' }), { bridge: new HostBrowserBridge(f.host), sleepImpl: noSleep }),
    ).rejects.toThrow(/还没有读页面模式[\s\S]*粘贴岗位/);
    expect(f.opened).toHaveLength(0);
  });
});
