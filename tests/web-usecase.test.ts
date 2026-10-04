import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  HostBrowserBridge,
  RiskTripped,
  bossDom,
  bossMatcher,
  ingestPosting,
  listSources,
  lockState,
  openDb,
  readArtifact,
  saveSource,
  scaffold,
  ucWeb,
  type Db,
} from '@assit/core';
import { Posting } from '@assit/contract';
import { recordApp } from './helpers.js';
import { stubPage } from './dom-stub.js';
import {
  BOSS_CARDS,
  BOSS_DETAIL_URL,
  BOSS_JOB_ID,
  BOSS_RISK_HTML,
  NEW_LIST_JOB_ID,
  NEW_LIST_URL,
  bossDetailHtml,
  bossListHtml,
  bossNewListHtml,
  fakeWebHost,
} from './web-fakes.js';

/**
 * 侧栏的两件事（usecases/web.ts）：看清眼前这一页、把它收进岗位池。
 * 两件都只读你已经打开的那一页 —— 不开新页、不点任何东西。
 */

let dir: string;
let db: Db;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'assit-webuc-'));
  process.env.ASSIT_DATA_DIR = dir;
  db = openDb();
});
afterEach(() => {
  db.close();
  delete process.env.ASSIT_DATA_DIR;
  fs.rmSync(dir, { recursive: true, force: true });
});

/** 一个已经开着某一页的内置浏览器 */
async function browserOn(html: string, url: string): Promise<{ bridge: HostBrowserBridge; tabId: string; calls: string[] }> {
  const f = fakeWebHost(() => html);
  const bridge = new HostBrowserBridge(f.host);
  const tab = await bridge.open(url);
  f.calls.length = 0;
  return { bridge, tabId: tab.tabId, calls: f.calls };
}

describe('web:context', () => {
  it('不认得的站：site 是 null', () => {
    expect(ucWeb.context(db, 'https://example.com/')).toMatchObject({ site: null, platformJobId: null, job: null });
  });

  it('官网页按挂牌地址认：结尾斜杠、#片段不影响；别的地址、BOSS 挂牌的地址不冒认', () => {
    const url = 'https://careers.tencent.com/jobdesc.html?postId=123';
    const r = ingestPosting(db, Posting.parse({
      platform: 'tencent', platform_job_id: '123', url, company_name: '腾讯', title: '后台开发', city: '深圳',
      jd_text: '岗位职责\n写服务\n任职要求\n熟悉 Go', apply_channel: 'form', collected_by: 'tencent@1',
      collected_at: new Date().toISOString(),
    }));
    for (const u of [url, `${url}#apply`, `${url}/`]) {
      expect(ucWeb.context(db, u)).toMatchObject({
        site: 'tencent', siteLabel: '官网', platformJobId: '123',
        job: { jobId: r.jobId, postingId: r.postingId, company: '腾讯', hasFullJd: true },
        applied: null,
      });
    }
    expect(ucWeb.context(db, 'https://careers.tencent.com/jobdesc.html?postId=124').job).toBeNull();

    recordApp(db, { postingId: r.postingId, channel: 'form', resumePdf: Buffer.from('%PDF'), confirmedByUser: true });
    expect(ucWeb.context(db, url).applied).not.toBeNull();
  });

  it('BOSS 的列表页认得站、不是岗位详情；详情页认出 id，池里没有就是 null', () => {
    expect(ucWeb.context(db, bossMatcher.searchUrl('后端'))).toMatchObject({ site: 'boss', platformJobId: null });
    expect(ucWeb.context(db, `${BOSS_DETAIL_URL}?lid=1`)).toMatchObject({
      site: 'boss', siteLabel: 'BOSS 直聘', platformJobId: BOSS_JOB_ID, job: null, applied: null, cooldown: null,
    });
  });

  it('收进来之后：池里那条、有没有全文；投过之后：applied；同公司同类另一条：冷却', async () => {
    const { bridge, tabId } = await browserOn(bossDetailHtml(), BOSS_DETAIL_URL);
    await ucWeb.ingestCurrent(db, bridge, tabId);
    const c = ucWeb.context(db, BOSS_DETAIL_URL);
    expect(c.job).toMatchObject({ company: '某某科技', title: '后端开发工程师', hasFullJd: true });
    expect(c.applied).toBeNull();
    expect(c.cooldown?.blocked).toBe(false);

    recordApp(db, { postingId: c.job!.postingId, channel: 'chat', resumePdf: Buffer.from('%PDF'), confirmedByUser: true });
    expect(ucWeb.context(db, BOSS_DETAIL_URL).applied).not.toBeNull();

    // 同一家、同一类岗的另一条挂牌：不是「投过这一条」，是 90 天冷却
    const other = bossDom.parseListDom(stubPage(bossListHtml([BOSS_CARDS.intern]), bossMatcher.searchUrl('后端')).run(bossDom.listJs))[0]!;
    ingestPosting(db, other);
    const oc = ucWeb.context(db, 'https://www.zhipin.com/job_detail/i0n1t2e3r4n5abcd~.html');
    expect(oc.applied).toBeNull();
    expect(oc.cooldown?.blocked).toBe(true);
  });
});

describe('web:ingest-current', () => {
  it('读眼前这一页 → 入库（JD 全文进存档）→ 打分；只跑「读」，不开新页', async () => {
    scaffold(false, ['rubric']);
    const { bridge, tabId, calls } = await browserOn(bossDetailHtml(), BOSS_DETAIL_URL);
    const r = await ucWeb.ingestCurrent(db, bridge, tabId);
    expect(r).toMatchObject({ outcome: 'new_job', company: '某某科技', title: '后端开发工程师' });
    expect(typeof r.finalScore).toBe('number');
    const p = db.prepare('SELECT * FROM postings WHERE id = ?').get(r.postingId) as any;
    expect(p).toMatchObject({ platform: 'boss', platform_job_id: BOSS_JOB_ID, collected_by: 'boss-dom@1+detail' });
    expect(readArtifact(p.jd_sha256, 'jd.md').toString('utf8')).toContain('负责订单系统的设计与开发');
    expect(new Set(calls)).toEqual(new Set(['host:web-eval']));
  });

  it('没配打分规则：照样入库，分数是 null，说一句为什么', async () => {
    const { bridge, tabId } = await browserOn(bossDetailHtml(), BOSS_DETAIL_URL);
    const r = await ucWeb.ingestCurrent(db, bridge, tabId);
    expect(r.finalScore).toBeNull();
    expect(r.notes.some((n) => n.startsWith('没打上分'))).toBe(true);
  });

  it('列表页采过（城市到区）再在详情页收：还是同一个岗位，不另建一条', async () => {
    const listed = bossDom.parseListDom(stubPage(bossListHtml([BOSS_CARDS.normal]), bossMatcher.searchUrl('后端')).run(bossDom.listJs))[0]!;
    const before = ingestPosting(db, listed);
    const { bridge, tabId } = await browserOn(bossDetailHtml(), BOSS_DETAIL_URL);
    const r = await ucWeb.ingestCurrent(db, bridge, tabId);
    expect(r.jobId).toBe(before.jobId);
    expect(r.outcome).toBe('jd_changed');
    expect((db.prepare('SELECT COUNT(*) n FROM jobs').get() as { n: number }).n).toBe(1);
  });

  it('眼前这一页已经是验证页：上锁（自动采集跟着停），抛 RiskTripped', async () => {
    const { bridge, tabId } = await browserOn(BOSS_RISK_HTML, BOSS_DETAIL_URL);
    await expect(ucWeb.ingestCurrent(db, bridge, tabId)).rejects.toThrow(RiskTripped);
    expect(lockState(db, 'boss').locked).toBe(true);
  });

  it('列表页、别的站：不收，说清要去哪一页', async () => {
    const list = await browserOn(bossListHtml([BOSS_CARDS.normal]), bossMatcher.searchUrl('后端'));
    await expect(ucWeb.ingestCurrent(db, list.bridge, list.tabId)).rejects.toThrow(/没有展开的 BOSS 直聘 岗位/);
    const other = await browserOn('<html><body>hi</body></html>', 'https://example.com/');
    await expect(ucWeb.ingestCurrent(db, other.bridge, other.tabId)).rejects.toThrow(/不是认得的招聘站/);
    expect((db.prepare('SELECT COUNT(*) n FROM jobs').get() as { n: number }).n).toBe(0);
  });
});

describe('列表页右边嵌着详情（新版 BOSS，地址里没有岗位 id）', () => {
  it('按标签页问：认得出右边是哪个岗位；地址版的 web:context 认不出（所以侧栏要按标签页问）', async () => {
    const { bridge, tabId } = await browserOn(bossNewListHtml(), NEW_LIST_URL);
    expect((await ucWeb.contextForTab(db, bridge, tabId)).platformJobId).toBe(NEW_LIST_JOB_ID);
    expect(ucWeb.context(db, NEW_LIST_URL).platformJobId).toBeNull();
  });

  it('在列表页上直接收：入库的是右边那一个，只跑「读」不开新页；收完再问，池里有它', async () => {
    const { bridge, tabId, calls } = await browserOn(bossNewListHtml(), NEW_LIST_URL);
    const r = await ucWeb.ingestCurrent(db, bridge, tabId);
    expect(r).toMatchObject({ title: 'AI Agent 开发实习生（全栈）', company: '知识坐标某某' });
    expect(calls.every((c) => c === 'host:web-eval')).toBe(true);
    const c = await ucWeb.contextForTab(db, bridge, tabId);
    expect(c.job).toMatchObject({ title: 'AI Agent 开发实习生（全栈）', hasFullJd: true });
  });

  it('只有列表、右边没展开：不收，说清要先点一个岗位', async () => {
    const { bridge, tabId } = await browserOn(bossNewListHtml({ pane: false, active: false }), NEW_LIST_URL);
    expect((await ucWeb.contextForTab(db, bridge, tabId)).platformJobId).toBeNull();
    await expect(ucWeb.ingestCurrent(db, bridge, tabId)).rejects.toThrow(/在列表里点一个岗位/);
  });
});

describe('采集源「缺什么」按内置浏览器说', () => {
  it('BOSS 要先在内置浏览器里登录；没有读页面模式的平台明说现在采不了', () => {
    const file = path.join(dir, 'facts', 'sources.yaml');
    saveSource({ id: 'boss', platform: 'cdp', site: 'boss', enabled: true }, file);
    saveSource({ id: 'qc', platform: 'cdp', site: '51job', enabled: true }, file);
    const rows = listSources(db);
    expect(rows.find((r) => r.id === 'boss')!.needs).toContain('内置浏览器里登录BOSS 直聘');
    expect(rows.find((r) => r.id === 'qc')!.needs).toContain('内置浏览器还读不了前程无忧');
  });
});
