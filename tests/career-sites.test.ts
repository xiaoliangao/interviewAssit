import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  BROWSER_UA,
  BrowserUaRequired,
  collectFeishu,
  detectCareerSite,
  ingestPosting,
  listSources,
  loadSources,
  openDb,
  parseFeishuUrl,
  queryJobs,
  registryToSources,
  saveSource,
  type Db,
  type SourceDraft,
} from '@assit/core';
import { Posting, type EmployerEntry } from '@assit/contract';

/**
 * 网申那一栏：订阅官网。
 *
 * 官网没有统一的订阅机制，订阅 = 认出它跑在什么招聘系统上、存成一个采集源。
 * 认不出、加密的要说清楚，不猜、不逆向；飞书招聘一个适配器覆盖所有用它建官网的公司。
 */

interface Call { url: string; method: string; headers: Record<string, string>; body: any }

function fake(route: (c: Call) => { status?: number; body: string }) {
  const calls: Call[] = [];
  const impl = (async (url: string, init: any = {}) => {
    const c: Call = {
      url: String(url), method: init.method ?? 'GET', headers: init.headers ?? {},
      body: init.body ? JSON.parse(init.body) : null,
    };
    calls.push(c);
    const r = route(c);
    const status = r.status ?? 200;
    return { ok: status < 400, status, text: async () => r.body, headers: { get: () => null } };
  }) as unknown as typeof fetch;
  return { impl, calls };
}

const json = (v: unknown) => ({ body: JSON.stringify(v) });

const REGISTRY: EmployerEntry[] = [
  { id: 'tencent', name: '腾讯', homepage: 'https://careers.tencent.com', region: 'cn', channel: 'api', adapter: 'tencent', status: 'ok' },
  { id: 'nio', name: '蔚来', homepage: 'https://nio.jobs.feishu.cn', region: 'cn', channel: 'ats', ats: { kind: 'feishu', token: 'nio' }, status: 'needs_browser_ua' },
  { id: 'ctrip', name: '携程', homepage: 'https://job.ctrip.com', region: 'cn', channel: 'unknown', ats: { kind: 'moka' }, status: 'unverified' },
  { id: 'baidu', name: '百度', homepage: 'https://talent.baidu.com/jobs/social', region: 'cn', channel: 'cdp', status: 'needs_cdp' },
  { id: 'alibaba', name: '阿里巴巴', homepage: 'https://talent.alibaba.com', region: 'cn', channel: 'unknown', status: 'unverified' },
];

describe('飞书招聘：一个适配器覆盖一整类官网', () => {
  it('只认 *.jobs.feishu.cn；站点路径取地址第一段，没有就是 index', () => {
    expect(parseFeishuUrl('https://zhipu-ai.jobs.feishu.cn/index/position')).toEqual({
      origin: 'https://zhipu-ai.jobs.feishu.cn', tenant: 'zhipu-ai', sitePath: 'index',
    });
    expect(parseFeishuUrl('https://xiaopeng.jobs.feishu.cn/campus')?.sitePath).toBe('campus');
    expect(parseFeishuUrl('https://nio.jobs.feishu.cn')?.sitePath).toBe('index');
    expect(parseFeishuUrl('https://jobs.feishu.cn.evil.com/index')).toBeNull();
    expect(parseFeishuUrl('https://jobs.bytedance.com/campus')).toBeNull();
    expect(parseFeishuUrl('不是网址')).toBeNull();
  });

  it('没开浏览器 UA 不发请求：订阅那一下才是你的选择', async () => {
    const { impl, calls } = fake(() => json({}));
    await expect(collectFeishu({ url: 'https://nio.jobs.feishu.cn/index', company: '蔚来' }, { fetchImpl: impl }))
      .rejects.toBeInstanceOf(BrowserUaRequired);
    expect(calls).toHaveLength(0);
  });

  const posts = [
    { id: '1', title: '后端开发实习生', description: '写服务', requirement: '熟悉 Go',
      city_list: [{ name: '上海' }, { name: '杭州' }], recruit_type: { name: '实习', parent: { name: '校招' } } },
    { id: '2', title: '资深后端', description: '带团队', requirement: '五年',
      city_list: [{ name: '杭州' }], recruit_type: { name: '社招全职', parent: { name: '社招' } } },
    { id: '3', title: '后端（类型没写）', description: '写服务', requirement: '',
      city_list: [{ name: '杭州' }] },
    { id: '4', title: '北京的实习', description: '写服务', requirement: '',
      city_list: [{ name: '北京' }], recruit_type: { name: '实习' } },
    { id: '5', title: '没有正文', description: '', requirement: '', city_list: [{ name: '杭州' }] },
  ];

  it('请求的形状：站点路径进 website-path 头、浏览器 UA、按 offset 翻页', async () => {
    const { impl, calls } = fake(() => json({ code: 0, data: { job_post_list: posts } }));
    await collectFeishu(
      { url: 'https://xiaopeng.jobs.feishu.cn/campus/position', company: '小鹏汽车' },
      { browserUa: true, keywords: ['后端'], pages: 1, fetchImpl: impl, intervalMs: 0 },
    );
    expect(calls).toHaveLength(1);
    const c = calls[0]!;
    expect(c.url).toBe('https://xiaopeng.jobs.feishu.cn/api/v1/search/job/posts');
    expect(c.method).toBe('POST');
    expect(c.headers['website-path']).toBe('campus');
    expect(c.headers['user-agent']).toBe(BROWSER_UA);
    expect(c.headers['referer']).toBe('https://xiaopeng.jobs.feishu.cn/campus/position');
    expect(c.body).toEqual({ keyword: '后端', limit: 50, offset: 0 });
  });

  it('招聘类型和城市在本地筛：说了且对不上才跳过，没说的留着；多城市落到你要的那个', async () => {
    const { impl } = fake(() => json({ code: 0, data: { job_post_list: posts } }));
    const r = await collectFeishu(
      { url: 'https://xiaopeng.jobs.feishu.cn/campus', company: '小鹏汽车' },
      { browserUa: true, hire: '实习', cities: ['杭州'], pages: 1, fetchImpl: impl, intervalMs: 0 },
    );
    expect(r.postings.map((p) => p.platform_job_id)).toEqual(['xiaopeng:1', 'xiaopeng:3']);
    const [p] = r.postings;
    expect(p!.city).toBe('杭州');
    expect(p!.platform).toBe('feishu');
    expect(p!.company_name).toBe('小鹏汽车');
    expect(p!.url).toBe('https://xiaopeng.jobs.feishu.cn/campus/position/1/detail');
    expect(p!.apply_channel).toBe('form');
    expect(p!.jd_text).toContain('任职要求\n熟悉 Go');
    expect(p!.attrs['hire_type']).toMatchObject({ value: '实习', confidence: 'explicit_jd' });
    expect(r.postings[1]!.attrs['hire_type']).toBeUndefined();
  });

  it('没有正文的不收，记进 rejected', async () => {
    const { impl } = fake(() => json({ code: 0, data: { job_post_list: posts } }));
    const r = await collectFeishu(
      { url: 'https://xiaopeng.jobs.feishu.cn/campus', company: '小鹏汽车' },
      { browserUa: true, pages: 1, fetchImpl: impl, intervalMs: 0 },
    );
    expect(r.postings.map((p) => p.platform_job_id)).not.toContain('xiaopeng:5');
    expect(r.rejected.some((x) => x.reason.includes('5 没有 JD 正文'))).toBe(true);
  });

  it('站点路径不对时说人话，不让人对着错误码猜', async () => {
    const { impl } = fake(() => json({ code: -9000003, message: 'site not exist' }));
    const r = await collectFeishu(
      { url: 'https://nio.jobs.feishu.cn/campus', company: '蔚来' },
      { browserUa: true, fetchImpl: impl, intervalMs: 0 },
    );
    expect(r.postings).toHaveLength(0);
    expect(r.rejected[0]!.reason).toContain('没有「campus」这个站');
  });
});

describe('认官网：域名就是证据，不发请求', () => {
  const noNet = fake(() => { throw new Error('不该联网'); });
  const d = (s: string) => detectCareerSite(s, { registry: REGISTRY, fetchImpl: noNet.impl });

  it('腾讯 → 公开接口，诚实 UA 就行', async () => {
    const r = await d('https://join.qq.com/post.html');
    expect(r.verdict).toBe('ready');
    expect(r.draft).toMatchObject({ platform: 'api', adapter: 'tencent', browserUa: false });
  });

  it('字节 → 要浏览器 UA，草稿里已经打开（订阅这一下就是那次选择）', async () => {
    const r = await d('jobs.bytedance.com/campus');
    expect(r.verdict).toBe('needs_ua');
    expect(r.draft).toMatchObject({ platform: 'api', adapter: 'bytedance', browserUa: true });
  });

  it('飞书招聘：注册表认得租户就带上公司名；认不得就留空让人填', async () => {
    const known = await d('https://nio.jobs.feishu.cn/index/position?keywords=go');
    expect(known.verdict).toBe('needs_ua');
    expect(known.company).toBe('蔚来');
    expect(known.draft).toMatchObject({
      id: 'nio', platform: 'feishu', url: 'https://nio.jobs.feishu.cn/index', company: '蔚来', browserUa: true,
    });
    expect(known.explain).toContain('campus');

    const stranger = await d('https://zhipu-ai.jobs.feishu.cn/campus/position');
    expect(stranger.company).toBeNull();
    expect(stranger.draft).toMatchObject({ id: 'zhipu-ai-campus', url: 'https://zhipu-ai.jobs.feishu.cn/campus', company: null });
  });

  it('Greenhouse / Lever / Ashby 取看板名', async () => {
    expect((await d('https://boards.greenhouse.io/acme/jobs/1')).draft).toMatchObject({ platform: 'greenhouse', board: 'acme' });
    expect((await d('https://jobs.lever.co/beta')).draft).toMatchObject({ platform: 'lever', company: 'beta' });
    expect((await d('https://jobs.ashbyhq.com/gamma')).draft).toMatchObject({ platform: 'ashby', board: 'gamma' });
  });

  it('Moka / 北森：说清楚采不了、不逆向，指去 BOSS；不给草稿', async () => {
    for (const u of ['https://app.mokahr.com/campus-recruitment/x/1', 'https://abc.zhiye.com/campus']) {
      const r = await d(u);
      expect(r.verdict).toBe('unsupported');
      expect(r.draft).toBeNull();
      expect(r.explain).toContain('无法订阅');
      expect(r.explain).toContain('BOSS');
    }
  });

  it('HotJob：认得出、说「还没接」，不说成加密；不给草稿、指去 BOSS', async () => {
    for (const u of ['https://horizon-campus.hotjob.cn/', 'https://wecruit.hotjob.cn/school/position/1']) {
      const r = await d(u);
      expect(r).toMatchObject({ verdict: 'unsupported', system: 'HotJob', draft: null });
      expect(r.explain).toContain('暂不支持订阅');
      expect(r.explain).not.toMatch(/加密|签名|逆向/);
      expect(r.explain).toContain('BOSS');
    }
  });

  it('以上一个请求都没发', () => expect(noNet.calls).toHaveLength(0));
});

describe('认官网：按公司名查内置的公司表', () => {
  const d = (s: string) => detectCareerSite(s, { registry: REGISTRY });

  it('认得的直接给草稿：腾讯走接口，蔚来走飞书招聘', async () => {
    expect((await d('腾讯')).draft).toMatchObject({ platform: 'api', adapter: 'tencent' });
    const nio = await d('蔚来');
    expect(nio.draft).toMatchObject({ platform: 'feishu', url: 'https://nio.jobs.feishu.cn/index', company: '蔚来' });
  });

  it('加密的、要登录的说采不了；没试过的给官网地址让人贴列表页', async () => {
    expect((await d('携程')).verdict).toBe('unsupported');
    expect((await d('百度')).verdict).toBe('unsupported');
    const ali = await d('阿里巴巴');
    expect(ali.verdict).toBe('unknown');
    expect(ali.homepage).toBe('https://talent.alibaba.com');
    expect(ali.explain).toContain('https://talent.alibaba.com');
  });

  it('表里没有：不猜，让人贴网址', async () => {
    const r = await d('一家不存在的公司');
    expect(r.verdict).toBe('unknown');
    expect(r.draft).toBeNull();
    expect(r.explain).toContain('招聘官网地址');
  });
});

describe('认官网：别的域名打一次页面（诚实 UA）', () => {
  const ld = `<html><script type="application/ld+json">${JSON.stringify({
    '@context': 'https://schema.org', '@type': 'JobPosting', title: '后端', description: '写服务',
    hiringOrganization: { '@type': 'Organization', name: 'Acme' },
  })}</script></html>`;

  it('页面自带 JSON-LD 岗位 → 订阅这一页', async () => {
    const { impl, calls } = fake(() => ({ body: ld }));
    const r = await detectCareerSite('https://careers.acme.cn/jobs', { registry: [], fetchImpl: impl });
    expect(r.verdict).toBe('ready');
    expect(r.draft).toMatchObject({ platform: 'jsonld', urls: ['https://careers.acme.cn/jobs'] });
    expect(calls[0]!.headers['user-agent']).not.toBe(BROWSER_UA);
  });

  it('页面里嵌着飞书招聘的地址 → 指过去，不在这一页上猜', async () => {
    const { impl } = fake(() => ({ body: '<a href="https://acme.jobs.feishu.cn/index">加入我们</a>' }));
    const r = await detectCareerSite('https://www.acme.cn/join', { registry: [], fetchImpl: impl });
    expect(r.verdict).toBe('unknown');
    expect(r.homepage).toBe('https://acme.jobs.feishu.cn/index');
    expect(r.explain).toContain('飞书招聘');
  });

  it('打不开、认不出 → unknown，说看到了什么', async () => {
    const down = fake(() => ({ status: 404, body: 'nope' }));
    expect((await detectCareerSite('https://x.cn/jobs', { registry: [], fetchImpl: down.impl })).explain).toContain('无法打开');
    const plain = fake(() => ({ body: '<div id="app"></div>' }));
    const r = await detectCareerSite('https://y.cn/jobs', { registry: [], fetchImpl: plain.impl });
    expect(r.verdict).toBe('unknown');
    expect(r.explain).toContain('BOSS');
  });
});

describe('订阅 = 存一个采集源', () => {
  let dir: string;
  let file: string;
  let db: Db;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cv-career-'));
    process.env.ASSIT_DATA_DIR = dir;
    db = openDb();
    fs.mkdirSync(path.join(dir, 'facts'), { recursive: true });
    file = path.join(dir, 'facts', 'sources.yaml');
  });
  afterEach(() => {
    db.close();
    delete process.env.ASSIT_DATA_DIR;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const feishu = (over: Partial<SourceDraft> = {}): SourceDraft => ({
    id: 'nio', platform: 'feishu', enabled: true, url: 'https://nio.jobs.feishu.cn/index', company: '蔚来',
    browserUa: true, ...over,
  });

  it('认出来的草稿原样存得进去、读得回来', async () => {
    const r = await detectCareerSite('蔚来', { registry: REGISTRY });
    saveSource(r.draft!, file);
    const [s] = loadSources(file);
    expect(s).toMatchObject({ platform: 'feishu', url: 'https://nio.jobs.feishu.cn/index', company: '蔚来', browser_ua: true });
    const [row] = listSources(db);
    expect(row).toMatchObject({ platform: 'feishu', url: 'https://nio.jobs.feishu.cn/index', company: '蔚来', browserUa: true });
    expect(row!.needs).toBe('');
  });

  it('不是飞书招聘的地址、没给公司名：存不进去', () => {
    expect(() => saveSource(feishu({ url: 'https://example.com/jobs' }), file)).toThrow(/飞书招聘/);
    expect(() => saveSource(feishu({ company: null }), file)).toThrow(/公司名/);
    expect(fs.existsSync(file)).toBe(false);
  });

  it('关掉浏览器 UA 的飞书源：列表上说清楚缺什么', () => {
    saveSource(feishu({ browserUa: false }), file);
    expect(listSources(db)[0]!.needs).toContain('浏览器 UA');
  });

  it('注册表里带租户的飞书条目展开成采集源', () => {
    const out = registryToSources(REGISTRY);
    expect(out.find((s) => s.id === 'nio')).toMatchObject({
      platform: 'feishu', url: 'https://nio.jobs.feishu.cn/index', company: '蔚来', browser_ua: true,
    });
    expect(out.find((s) => s.id === 'ctrip')).toBeUndefined();
  });
});

describe('岗位池两栏：按挂牌分网申 / BOSS', () => {
  let dir: string;
  let db: Db;
  const V = { profileVersion: 'p1', rubricVersion: 'r1' };
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cv-pool-src-'));
    process.env.ASSIT_DATA_DIR = dir;
    db = openDb();
  });
  afterEach(() => {
    db.close();
    delete process.env.ASSIT_DATA_DIR;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const add = (platform: string, company: string, title: string, id: string) =>
    ingestPosting(db, Posting.parse({
      platform, platform_job_id: id, company_name: company, title, city: '杭州',
      jd_text: `任职要求：Go（${company} ${title}）`, collected_by: `${platform}@1`, collected_at: new Date().toISOString(),
    }));
  const ids = (source: 'portal' | 'boss', includeStale = false) =>
    queryJobs(db, V, { source, includeStale }).map((j) => j.jobId).sort();

  it('BOSS 上的进 BOSS，官网 / 飞书 / 贴进来的进网申，两边都挂着的两栏都有', () => {
    const boss = add('boss', '甲', '后端', 'b1').jobId;
    const pasted = add('zhipin.com', '乙', '前端', 'z1').jobId;
    const portal = add('feishu', '丙', '算法', 'f1').jobId;
    const both = add('tencent', '丁', '后台', 't1').jobId;
    add('boss', '丁', '后台', 'b2');

    expect(ids('boss')).toEqual([boss, pasted, both].sort());
    expect(ids('portal')).toEqual([portal, both].sort());
  });

  it('下架的挂牌不算它在那一栏 —— 除非要看下架的', () => {
    const r = add('tencent', '戊', '后台', 't9');
    add('boss', '戊', '后台', 'b9');
    db.prepare(`UPDATE postings SET is_active = 0 WHERE platform = 'boss'`).run();
    expect(ids('boss')).toEqual([]);
    expect(ids('portal')).toEqual([r.jobId]);
    expect(ids('boss', true)).toEqual([r.jobId]);
  });
});
