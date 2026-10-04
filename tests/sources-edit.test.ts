import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Posting } from '@assit/contract';
import {
  BadSource,
  groupJobs,
  ingestPosting,
  listSources,
  loadSources,
  openDb,
  removeSource,
  saveSource,
  setSourceEnabled,
  type Db,
  type SourceDraft,
} from '@assit/core';

let dir: string;
let file: string;
let db: Db;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cv-src-'));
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

const draft = (over: Partial<SourceDraft> = {}): SourceDraft => ({
  id: 'gh', platform: 'greenhouse', enabled: true, board: 'acme', ...over,
});

describe('采集源增删改', () => {
  it('从零建一份文件，读得回来', () => {
    saveSource(draft(), file);
    const all = loadSources(file);
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ id: 'gh', platform: 'greenhouse', board: 'acme', enabled: true });
  });

  it('同 id 是覆盖，不是加第二条', () => {
    saveSource(draft(), file);
    saveSource(draft({ board: 'beta' }), file);
    const all = loadSources(file);
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ board: 'beta' });
  });

  it('**手写的注释要留住** —— 改一条源不该把整个文件的注释清空', () => {
    fs.writeFileSync(file, [
      '# 这份文件是我手写的，顶上这段话必须还在',
      '',
      'sources:',
      '  # 字节：不开 browser_ua 采不到，这个决定是我做的',
      '  - id: bytedance',
      '    platform: api',
      '    adapter: bytedance',
      '    enabled: false',
      '  - id: gh',
      '    platform: greenhouse',
      '    board: acme',
      '    enabled: true',
    ].join('\n'), 'utf8');

    saveSource(draft({ board: 'changed' }), file);
    const text = fs.readFileSync(file, 'utf8');
    expect(text).toContain('# 这份文件是我手写的，顶上这段话必须还在');
    // 没被这次编辑碰到的那一条，它自己的注释也要在
    expect(text).toContain('# 字节：不开 browser_ua 采不到，这个决定是我做的');
    expect(loadSources(file).find((s) => s.id === 'gh')).toMatchObject({ board: 'changed' });
  });

  it('被改的那一条，它自己挂的注释也留着', () => {
    fs.writeFileSync(file, [
      'sources:',
      '  # 这家改过版两次了，留神',
      '  - id: gh',
      '    platform: greenhouse',
      '    board: acme',
      '    enabled: true',
    ].join('\n'), 'utf8');
    saveSource(draft({ board: 'beta' }), file);
    expect(fs.readFileSync(file, 'utf8')).toContain('# 这家改过版两次了，留神');
  });

  it('开关只动 enabled，别的字段一个不碰', () => {
    saveSource(draft({ platform: 'api', adapter: 'tencent', keywords: ['后端'], pages: 5,
                       board: null, id: 'tx' }), file);
    setSourceEnabled('tx', false, file);
    expect(loadSources(file)[0]).toMatchObject({
      id: 'tx', enabled: false, keywords: ['后端'], pages: 5,
    });
  });

  it('删掉的是指名那一条', () => {
    saveSource(draft(), file);
    saveSource(draft({ id: 'lv', platform: 'lever', company: 'acme', board: null }), file);
    removeSource('gh', file);
    expect(loadSources(file).map((s) => s.id)).toEqual(['lv']);
    expect(() => removeSource('gh', file)).toThrow(BadSource);
  });

  it('填错了当场说清哪儿错，不写一个下次读不回来的文件', () => {
    expect(() => saveSource(draft({ board: null }), file)).toThrow(/board/);
    expect(() => saveSource(draft({ platform: 'lever', board: null }), file)).toThrow(/company/);
    expect(() => saveSource(draft({ platform: 'api', adapter: '某某', board: null }), file))
      .toThrow(/适配器/);
    expect(() => saveSource(draft({ platform: 'jsonld', urls: ['不是网址'], board: null }), file))
      .toThrow(/网址格式不正确/);
    expect(() => saveSource(draft({ id: '带 空格', board: 'a' }), file)).toThrow(/ID 只能包含/);
    // 一次都没写成功，文件就不该存在
    expect(fs.existsSync(file)).toBe(false);
  });

  it('文件里**别处**已经坏了的时候，不把它原样写回去', () => {
    // 落盘前会按契约校验整份文件。这一关不是重复劳动：坏的那条可能是
    // 手编时写错的、也可能是别的版本留下的，而这次编辑只碰了另一条 ——
    // 照写回去的结果是文件从此读不回来，而你以为自己只是改了个 board
    fs.writeFileSync(file, [
      'sources:',
      '  - id: broken',
      '    platform: greenhouse',      // 少了必填的 board
      '    enabled: true',
    ].join('\n').replace(/ *\/\/.*/g, ''), 'utf8');
    expect(() => saveSource(draft(), file)).toThrow(/board/);
    // 原文件一个字节都没动
    expect(fs.readFileSync(file, 'utf8')).not.toContain('acme');
  });

  it('空值不落盘 —— 一个 board: null 会让下次读文件直接失败', () => {
    saveSource(draft({ note: '', keywords: [] }), file);
    const text = fs.readFileSync(file, 'utf8');
    expect(text).not.toContain('null');
    expect(text).not.toContain('note:');
    expect(() => loadSources(file)).not.toThrow();
  });

  it('列表带上「这条路缺什么」—— 这句话要在点采集之前说', () => {
    saveSource(draft({ id: 'boss', platform: 'cdp', site: 'boss', enabled: false, board: null }), file);
    saveSource(draft({ id: 'bd', platform: 'api', adapter: 'bytedance', board: null }), file);
    saveSource(draft(), file);
    const rows = listSources(db);
    expect(rows.find((r) => r.id === 'boss')?.needs).toContain('内置浏览器');
    expect(rows.find((r) => r.id === 'bd')?.needs).toContain('使用浏览器 UA');
    expect(rows.find((r) => r.id === 'gh')?.needs).toBe('');
  });

  it('**带进来多少个岗位取自跑过的账，不是拿 platform 去猜**', () => {
    // 这两个 platform 不是一回事：sources.yaml 里的是「哪种采集器」（api），
    // postings 里的是「哪个站」（tencent）。按前者去 LIKE 后者永远匹配不上，
    // 于是一个正常工作的源在健康度里写着 0 —— 而池子里躺着它带回来的岗位
    saveSource(draft({ id: 'tencent', platform: 'api', adapter: 'tencent', board: null }), file);
    db.prepare(
      `INSERT INTO collector_runs (source_id, platform, started_at, ok, fetched, ingested, new_jobs)
       VALUES ('tencent','api',datetime('now'),1,30,30,30)`,
    ).run();
    db.prepare(
      `INSERT INTO collector_runs (source_id, platform, started_at, ok, fetched, ingested, new_jobs)
       VALUES ('tencent','api',datetime('now'),1,30,30,4)`,
    ).run();
    expect(listSources(db)[0]!.health.totalJobs).toBe(34);
  });

  it('从没跑过的源也有一行健康度，不是 undefined', () => {
    saveSource(draft(), file);
    const h = listSources(db)[0]!.health;
    expect(h).toMatchObject({ sourceId: 'gh', lastOkAt: null, consecutiveFailures: 0 });
  });
});

describe('岗位分组', () => {
  const posting = (over: Partial<Posting> = {}): Posting => ({
    platform: 'paste', platform_job_id: `p-${Math.random().toString(36).slice(2)}`,
    company_name: '杭州云枢科技有限公司', title: '后端开发工程师', city: '杭州',
    salary_raw: '40-60K', salary_min_yuan: null, salary_max_yuan: null, salary_months: null,
    jd_text: '任职要求：精通 Go。', apply_channel: 'unknown', attrs: {},
    collected_by: 'test@1', collected_at: new Date().toISOString(),
    ...over,
  } as Posting);
  const V = { profileVersion: 'p1', rubricVersion: 'r1' };

  it('没有岗位时是空数组，不是一个空分组', () => {
    expect(groupJobs(db, V, {}, 'company')).toEqual([]);
  });

  it('按公司分：一家一堆，堆里带城市和渠道摘要', () => {
    ingestPosting(db, posting({ title: '后端开发工程师', apply_channel: 'form' }));
    ingestPosting(db, posting({ title: 'Go 研发工程师', city: '上海', apply_channel: 'form' }));
    ingestPosting(db, posting({ company_name: '北京星尘科技有限公司', title: '平台工程师' }));

    const gs = groupJobs(db, V, {}, 'company');
    expect(gs).toHaveLength(2);
    const yun = gs.find((g) => g.label.includes('云枢'))!;
    expect(yun.count).toBe(2);
    expect(yun.hint).toContain('杭州');
    expect(yun.hint).toContain('上海');
    expect(yun.hint).toContain('网申表单');
  });

  it('按渠道分：同一家公司的岗位会落到不同堆里', () => {
    ingestPosting(db, posting({ title: '后端开发工程师', apply_channel: 'form' }));
    ingestPosting(db, posting({ title: 'Go 研发工程师', apply_channel: 'chat' }));
    const gs = groupJobs(db, V, {}, 'channel');
    expect(gs.map((g) => g.key).sort()).toEqual(['chat', 'form']);
    expect(gs.find((g) => g.key === 'chat')!.hint).toContain('30 秒');
  });

  it('**一个岗位挂在两条渠道上时取最省事的那条，不是字母序最大的。**', () => {
    // 这就是旧实现的 bug：MAX(apply_channel) 取字母序，'form' > 'chat'，
    // 于是一个能直接打招呼的岗位被归进「要填一张 15 分钟的表」
    ingestPosting(db, posting({ platform: 'boss', platform_job_id: 'b1', apply_channel: 'chat' }));
    ingestPosting(db, posting({ platform: 'job51', platform_job_id: 'j1', apply_channel: 'form' }));
    expect((db.prepare('SELECT COUNT(*) n FROM jobs').get() as { n: number }).n).toBe(1);

    const gs = groupJobs(db, V, {}, 'channel');
    expect(gs.map((g) => g.key)).toEqual(['chat']);
  });

  it('没打过分的公司不被当成低分沉底，按岗位数排', () => {
    ingestPosting(db, posting({ company_name: '甲公司', title: '后端开发工程师' }));
    ingestPosting(db, posting({ company_name: '乙公司', title: '后端开发工程师' }));
    ingestPosting(db, posting({ company_name: '乙公司', title: 'Go 研发工程师' }));
    const gs = groupJobs(db, V, {}, 'company');
    expect(gs.every((g) => g.topScore === null)).toBe(true);
    expect(gs[0]!.label).toBe('乙公司');
  });
});
