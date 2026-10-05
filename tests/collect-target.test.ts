import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  applyTarget,
  blessFirstRun,
  BrowserUaRequired,
  bossMatcher,
  collectBytedance,
  collectTencent,
  loadSourcesFile,
  openDb,
  saveTargetAndSchedule,
  ucIngest,
  type Db,
} from '@assit/core';
import { Posting, type JobSource } from '@assit/contract';

/**
 * 采集目标与自动采集。
 *
 * 招聘类型只存在 rubric 一处，采集读它；实习和校招在腾讯、字节都是另一个站。
 * 自动采集只决定「到没到点、哪些源能跑」—— 首轮闸门和风控锁对它和对手动一样硬。
 */

interface Call { url: string; method: string; headers: Record<string, string>; body: any }

/** 按地址回 JSON，并把每次请求记下来 —— 要断言的是「问了什么」，不只是「拿回了什么」 */
function fakeJson(route: (c: Call) => unknown) {
  const calls: Call[] = [];
  const impl = (async (url: string, init: any = {}) => {
    const c: Call = {
      url: String(url), method: init.method ?? 'GET', headers: init.headers ?? {},
      body: init.body ? JSON.parse(init.body) : null,
    };
    calls.push(c);
    const body = JSON.stringify(route(c) ?? {});
    return { ok: true, status: 200, text: async () => body, headers: { get: () => null } };
  }) as unknown as typeof fetch;
  return { impl, calls };
}

describe('BOSS：招聘类型进搜索地址', () => {
  it('实习 → jobType=1902；校招 / 社招 → 1901；不给就不带', () => {
    expect(new URL(bossMatcher.searchUrl('后端', '杭州', '实习')).searchParams.get('jobType')).toBe('1902');
    expect(new URL(bossMatcher.searchUrl('后端', '杭州', '校招')).searchParams.get('jobType')).toBe('1901');
    expect(new URL(bossMatcher.searchUrl('后端', '杭州', '社招')).searchParams.get('jobType')).toBe('1901');
    expect(bossMatcher.searchUrl('后端', '杭州')).not.toContain('jobType');
  });
});

describe('腾讯：实习和校招走 join.qq.com', () => {
  const search = {
    status: 0,
    data: {
      count: 2,
      positionList: [
        { postId: '111', positionTitle: '后台开发', workCities: '深圳总部 北京 杭州 ', projectName: '应届实习' },
        { postId: '222', positionTitle: '前端开发', workCities: '深圳总部 北京 ', projectName: '应届实习' },
      ],
    },
  };
  const detail = { data: { desc: '负责后台服务', request: '熟悉 Go', internBonus: '了解 k8s', workCityList: ['深圳总部', '北京', '杭州'] } };
  const route = (c: Call) => (c.url.includes('searchPosition') ? (c.body.pageIndex === 1 ? search : { data: { positionList: [] } }) : detail);

  it('按招聘项目筛（参数名是 projectMappingIdList），城市只留你要的', async () => {
    const { impl, calls } = fakeJson(route);
    const r = await collectTencent({ hire: '实习', keywords: ['后台'], cities: ['杭州'], fetchImpl: impl, intervalMs: 0 });
    const q = calls.find((c) => c.url.includes('searchPosition'))!;
    expect(q.url).toMatch(/^https:\/\/join\.qq\.com\//);
    expect(q.method).toBe('POST');
    expect(q.body.projectMappingIdList).toEqual([2, 20]);
    expect(q.body.keyword).toBe('后台');
    expect(r.postings.map((p) => p.platform_job_id)).toEqual(['111']); // 222 不在杭州
  });

  it('多城市岗位落到你要的那个城市；招聘类型取它自己挂的项目；JD 三段都在', async () => {
    const { impl } = fakeJson(route);
    const [p] = (await collectTencent({ hire: '实习', cities: ['杭州'], fetchImpl: impl, intervalMs: 0 })).postings;
    expect(p!.city).toBe('杭州');
    expect(p!.url).toBe('https://join.qq.com/post_detail.html?postid=111');
    expect(p!.attrs.hire_type).toMatchObject({ value: '实习', confidence: 'explicit_jd' });
    expect(p!.jd_text).toContain('岗位职责');
    expect(p!.jd_text).toContain('任职要求');
    expect(p!.jd_text).toContain('加分项');
    expect(p!.collected_by).toBe('tencent-campus@1');
  });

  it('多城市岗位按你列的城市顺序落，不按站点列的顺序', async () => {
    const { impl } = fakeJson((c) => (c.url.includes('searchPosition')
      ? (c.body.pageIndex === 1 ? { data: { positionList: [{ postId: '444', positionTitle: '后台开发', workCities: '深圳总部 上海 杭州', projectName: '应届实习' }] } } : { data: { positionList: [] } })
      : { data: { desc: 'd', request: 'r', workCityList: ['深圳总部', '上海', '杭州'] } }));
    const [p] = (await collectTencent({ hire: '实习', cities: ['杭州', '上海'], fetchImpl: impl, intervalMs: 0 })).postings;
    expect(p!.city).toBe('杭州');
  });

  it('青云计划那类研究岗的正文在 topicDetail / topicRequirement，照样收', async () => {
    const research = { data: { topicDetail: '研究大模型 Agent', topicRequirement: '发过顶会', workCityList: ['杭州'] } };
    const { impl } = fakeJson((c) => (c.url.includes('searchPosition')
      ? (c.body.pageIndex === 1 ? { data: { positionList: [{ postId: '333', positionTitle: 'AI Agent研究', workCities: '杭州', projectName: '青云计划-实习生' }] } } : { data: { positionList: [] } })
      : research));
    const [p] = (await collectTencent({ hire: '实习', fetchImpl: impl, intervalMs: 0 })).postings;
    expect(p!.jd_text).toContain('研究大模型 Agent');
    expect(p!.jd_text).toContain('发过顶会');
  });

  it('校招换一组项目号；社招走原来的站', async () => {
    const a = fakeJson(route);
    await collectTencent({ hire: '校招', fetchImpl: a.impl, intervalMs: 0 });
    expect(a.calls[0]!.body.projectMappingIdList).toEqual([1, 14]);

    const b = fakeJson(() => ({ Data: { Posts: [] } }));
    await collectTencent({ hire: '社招', fetchImpl: b.impl, intervalMs: 0, pages: 1 });
    expect(b.calls[0]!.url).toMatch(/^https:\/\/careers\.tencent\.com\//);
  });
});

describe('字节：实习和校招走 /campus 那个站', () => {
  const filters = { data: { city_list: [{ code: 'CT_52', name: '杭州' }, { code: 'CT_11', name: '北京' }] } };
  const posts = {
    code: 0,
    data: {
      job_post_list: [
        { id: '9', title: '后端开发实习生', description: '做后端', requirement: '会 Go', city_info: { name: '杭州' },
          recruit_type: { name: '实习', parent: { name: '校招' } } },
        { id: '8', title: '后端开发', description: '做后端', requirement: '会 Go', city_info: { name: '北京' },
          recruit_type: { name: '实习', parent: { name: '校招' } } },
      ],
    },
  };
  const route = (c: Call) => (c.url.includes('filters') ? filters : c.body?.offset === 0 ? posts : { code: 0, data: { job_post_list: [] } });

  it('请求头带 website-path: campus、按 202 筛实习、城市传站点自己的码', async () => {
    const { impl, calls } = fakeJson(route);
    const r = await collectBytedance({ hire: '实习', cities: ['杭州'], browserUa: true, fetchImpl: impl, intervalMs: 0 });
    const q = calls.find((c) => c.url.includes('/search/job/posts'))!;
    expect(q.headers['website-path']).toBe('campus');
    expect(q.body.recruitment_id_list).toEqual(['202']);
    expect(q.body.location_code_list).toEqual(['CT_52']);
    // 站点码筛过之后本地照样按城市名再筛一遍 —— 多城市岗位会漏进来
    expect(r.postings.map((p) => p.platform_job_id)).toEqual(['9']);
    expect(r.postings[0]!.url).toBe('https://jobs.bytedance.com/campus/position/9/detail');
    expect(r.postings[0]!.attrs.hire_type).toMatchObject({ value: '实习', confidence: 'explicit_jd' });
  });

  it('社招不带这些，走原来的站', async () => {
    const { impl, calls } = fakeJson(() => ({ code: 0, data: { job_post_list: [] } }));
    await collectBytedance({ hire: '社招', browserUa: true, fetchImpl: impl, intervalMs: 0 });
    expect(calls[0]!.headers['website-path']).toBeUndefined();
    expect(calls[0]!.body.recruitment_id_list).toBeUndefined();
  });
});

describe('站点给的招聘类型能过契约', () => {
  it('attrs.hire_type 不会在 schema 这一层被静默丢掉', () => {
    const p = Posting.parse({
      platform: 'x', platform_job_id: '1', company_name: 'c', title: 't', jd_text: 'jd',
      attrs: { hire_type: { value: '实习', confidence: 'explicit_jd' } },
      collected_by: 'x@1', collected_at: new Date().toISOString(),
    });
    expect(p.attrs.hire_type?.value).toBe('实习');
  });
});

describe('采集目标', () => {
  let dir: string;
  let db: Db;
  const file = () => path.join(dir, 'facts', 'sources.yaml');
  const write = (yaml: string) => {
    fs.mkdirSync(path.dirname(file()), { recursive: true });
    fs.writeFileSync(file(), yaml);
  };

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'assit-target-'));
    process.env.ASSIT_DATA_DIR = dir;
    db = openDb();
  });
  afterEach(() => {
    db.close();
    delete process.env.ASSIT_DATA_DIR;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('源自己写了关键词 / 城市的以源为准，没写的用目标里的；ATS 不受影响', () => {
    const t = { keywords: ['后端', 'agent'], cities: ['杭州'] };
    const own = applyTarget({ platform: 'cdp', id: 'b', site: 'boss', keywords: ['Go'], cities: [], pace_ms: [1, 2], enabled: true }, t);
    expect(own).toMatchObject({ keywords: ['Go'], cities: ['杭州'] });
    const gh: JobSource = { platform: 'greenhouse', id: 'g', board: 'acme', enabled: true };
    expect(applyTarget(gh, t)).toBe(gh);
  });

  it('旧文件（没有 target / schedule 两段）照样读得出来，不自动', () => {
    write('sources: []\n');
    const f = loadSourcesFile(file());
    expect(f.target.keywords).toEqual([]);
    expect(f.schedule.every_hours).toBe(0);
  });

  it('写关键词和节奏：两段放在 sources 前面，原有注释留着', () => {
    write('# 我自己写的注释\nsources:\n  # 腾讯那条\n  - id: tencent\n    platform: api\n    adapter: tencent\n');
    saveTargetAndSchedule({ keywords: [' 后端 ', 'agent', '后端', ''], everyHours: 12 }, file());
    const text = fs.readFileSync(file(), 'utf8');
    expect(text).toContain('# 我自己写的注释');
    expect(text).toContain('# 腾讯那条');
    expect(text.indexOf('target:')).toBeLessThan(text.indexOf('sources:'));
    const f = loadSourcesFile(file());
    expect(f.target.keywords).toEqual(['后端', 'agent']);
    expect(f.schedule.every_hours).toBe(12);
  });

  describe('自动采集的一拍', () => {
    const tencent = '  - id: tx\n    platform: api\n    adapter: tencent\n    pages: 1\n';
    const boss = '  - id: boss\n    platform: cdp\n    site: boss\n    enabled: true\n';
    const empty = fakeJson(() => ({ Data: { Posts: [] } }));
    const runs = () => db.prepare('SELECT source_id, trigger FROM collector_runs ORDER BY id').all();

    it('没开自动就什么都不跑（维护照常）', async () => {
      write(`sources:\n${tencent}`);
      const r = await ucIngest.autoTick(db, { fetchImpl: empty.impl });
      expect(r.ran).toEqual([]);
      expect(r.maintenance).not.toBeNull();
      expect(runs()).toEqual([]);
    });

    it('到点的源跑一轮，记成 auto；还没到点的不跑', async () => {
      write(`schedule:\n  every_hours: 6\nsources:\n${tencent}`);
      const first = await ucIngest.autoTick(db, { fetchImpl: empty.impl });
      expect(first.ran.map((x) => x.sourceId)).toEqual(['tx']);
      expect(runs()).toEqual([{ source_id: 'tx', trigger: 'auto' }]);
      const again = await ucIngest.autoTick(db, { fetchImpl: empty.impl });
      expect(again.ran).toEqual([]);
    });

    it('手动刚跑过也算 —— 不在你点完之后马上再来一遍', async () => {
      write(`schedule:\n  every_hours: 6\nsources:\n${tencent}`);
      db.prepare(`INSERT INTO collector_runs (source_id, platform, started_at, finished_at, ok) VALUES ('tx', 'api', datetime('now'), datetime('now'), 1)`).run();
      expect((await ucIngest.autoTick(db, { fetchImpl: empty.impl })).ran).toEqual([]);
    });

    it('要登录的平台：首轮没放行不自动跑（闸门的意义是你先看一眼）', async () => {
      write(`schedule:\n  every_hours: 6\nsources:\n${boss}`);
      const r = await ucIngest.autoTick(db, { fetchImpl: empty.impl });
      expect(r.ran).toEqual([]);
      expect(r.skipped[0]).toMatchObject({ sourceId: 'boss' });
      expect(r.skipped[0]!.reason).toContain('首次采集');
    });

    it('要登录的平台：你正在用应用时让一拍，不把浏览器翻到你眼前', async () => {
      write(`schedule:\n  every_hours: 6\nsources:\n${boss}`);
      db.prepare(`INSERT INTO platform_access_events (platform, stage, action) VALUES ('boss', 'list', 'search')`).run();
      blessFirstRun(db, 'boss');
      const r = await ucIngest.autoTick(db, { userActive: true, fetchImpl: empty.impl });
      expect(r.ran).toEqual([]);
      expect(r.skipped[0]!.reason).toContain('正在用');
    });

    it('要浏览器 UA 而没开的源不自动跑：不发请求、不记失败，说清楚缺什么', async () => {
      // 2026-10-05 真出过：字节源只开了启用、没开 UA，每一拍照跑、每一拍 405，攒成「连续失败，通常是网站改版所致」
      const bd = '  - id: bd\n    platform: api\n    adapter: bytedance\n    pages: 1\n';
      const fs2 = '  - id: fs\n    platform: feishu\n    url: https://acme.jobs.feishu.cn/index\n    company: 示例\n';
      write(`schedule:\n  every_hours: 6\nsources:\n${bd}${fs2}${tencent}`);
      const r = await ucIngest.autoTick(db, { fetchImpl: empty.impl });
      expect(r.ran.map((x) => x.sourceId)).toEqual(['tx']);
      expect(r.skipped).toEqual([
        { sourceId: 'bd', reason: '需开启「使用浏览器 UA」' },
        { sourceId: 'fs', reason: '需开启「使用浏览器 UA」' },
      ]);
      expect(runs()).toEqual([{ source_id: 'tx', trigger: 'auto' }]);
      expect(empty.calls.every((c) => !String(c.url).includes('bytedance') && !String(c.url).includes('feishu'))).toBe(true);
      // 开了就照常跑
      write(`schedule:\n  every_hours: 6\nsources:\n${bd}    browser_ua: true\n`);
      const bdOk = fakeJson(() => ({ code: 0, data: { job_post_list: [], count: 0 } }));
      const r2 = await ucIngest.autoTick(db, { fetchImpl: bdOk.impl });
      expect(r2.ran.map((x) => x.sourceId)).toEqual(['bd']);
    });

    it('缺 UA 的那句不提文件、指得到界面上的地方', () => {
      const m = new BrowserUaRequired('字节跳动').message;
      expect(m).not.toMatch(/yaml|data\/|browser_ua/);
      expect(m).toContain('「使用浏览器 UA」');
    });

    it('下一次什么时候到点，给界面看', async () => {
      write(`schedule:\n  every_hours: 6\nsources:\n${tencent}`);
      await ucIngest.autoTick(db, { fetchImpl: empty.impl });
      const v = ucIngest.collectTarget(db);
      expect(v.everyHours).toBe(6);
      expect(v.lastAutoAt).toMatch(/Z$/);
      const gap = new Date(v.nextAutoAt!).getTime() - new Date(v.lastAutoAt!).getTime();
      expect(Math.round(gap / 3600_000)).toBe(6);
    });
  });
});
