import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  MANUAL_EXAMPLE,
  MANUAL_TEMPLATE,
  deleteJobs,
  ignoreJob,
  ingestPosting,
  isDropped,
  openDb,
  parseManualJobs,
  queryJobs,
  queueJob,
  runSource,
  scaffold,
  ucJobs,
  ucWeb,
  type Db,
} from '@assit/core';
import { Posting, type JobSource } from '@assit/contract';
import { recordApp } from './helpers.js';

/**
 * 岗位池的手动管理（2026-10-04 用户要求「岗位池也要支持管理，可删除，可手动录入，需要一个手动录入的模版」）。
 *
 * 删：投过的、批准过的、生成过简历的、挂着面试的删不掉，并说清楚为什么；选了「以后别再收」的，
 * 下一轮采集、采集助手都不再把它收回来，只有你亲手收才算数。
 * 录：模板认得出几条、哪条缺什么；录进来当场打分；招聘类型记成「人写明的」。
 */

let dir: string;
let db: Db;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cv-pool-manage-'));
  process.env.ASSIT_DATA_DIR = dir;
  scaffold(false);
  db = openDb();
});
afterEach(() => {
  db.close();
  delete process.env.ASSIT_DATA_DIR;
  fs.rmSync(dir, { recursive: true, force: true });
});

let seq = 0;
function add(opts: { platform?: string; id?: string; by?: string } = {}) {
  const n = seq++;
  return ingestPosting(db, Posting.parse({
    platform: opts.platform ?? 'boss',
    platform_job_id: opts.id ?? `j${n}`,
    company_name: `公司${n}`,
    title: `后端工程师${n}`,
    city: '杭州',
    jd_text: `任职要求：熟悉 Go，有分布式系统经验，编号 ${n}`,
    collected_by: opts.by ?? 'boss-dom@1',
    collected_at: new Date().toISOString(),
  }));
}
const exists = (jobId: string) => Boolean(db.prepare('SELECT 1 FROM jobs WHERE id = ?').get(jobId));
const count = (table: string, where: string, ...args: unknown[]) =>
  (db.prepare(`SELECT COUNT(*) n FROM ${table} WHERE ${where}`).get(...args) as { n: number }).n;

describe('删岗位', () => {
  it('挂牌、评分、JD 历史跟着删；待投队列里那一条也删掉', () => {
    const a = add();
    queueJob(db, a.jobId);
    const r = deleteJobs(db, [a.jobId], { forget: false });
    expect(r.deleted.map((x) => x.jobId)).toEqual([a.jobId]);
    expect(r.deleted[0]!.title).toBe(`后端工程师${seq - 1}`);
    expect(exists(a.jobId)).toBe(false);
    expect(count('postings', 'job_id = ?', a.jobId)).toBe(0);
    expect(count('job_queue', 'job_id = ?', a.jobId)).toBe(0);
  });

  it('投过的、批准过的、生成过简历的、挂着面试的、忽略过的删不掉，每条说清楚为什么；别的照删', () => {
    const applied = add();
    recordApp(db, { postingId: applied.postingId, channel: 'chat', resumePdf: Buffer.from('%PDF-1.4'), confirmedByUser: true });
    const approvedOnly = add();
    recordApp(db, { postingId: approvedOnly.postingId, channel: 'chat', resumePdf: Buffer.from('%PDF-1.4'), confirmedByUser: true });
    db.pragma('foreign_keys = OFF');
    db.prepare('DELETE FROM applications WHERE posting_id = ?').run(approvedOnly.postingId);
    db.pragma('foreign_keys = ON');
    const resumed = add();
    db.prepare(`INSERT INTO resume_versions (id, label, job_id) VALUES ('rv1', '给这个岗位的', ?)`).run(resumed.jobId);
    const interviewed = add();
    db.prepare(`INSERT INTO interview_sessions (id, job_id, kind, label, started_at) VALUES ('s1', ?, 'mock', '模拟', datetime('now'))`).run(interviewed.jobId);
    const ignored = add();
    ignoreJob(db, ignored.jobId, '技术栈不对口', null);
    const plain = add();

    const r = deleteJobs(db, [applied, approvedOnly, resumed, interviewed, ignored, plain].map((x) => x.jobId), { forget: true });
    expect(r.deleted.map((x) => x.jobId)).toEqual([plain.jobId]);
    expect(Object.fromEntries(r.kept.map((k) => [k.jobId, k.why]))).toEqual({
      [applied.jobId]: '投过，投递记录要留着',
      [approvedOnly.jobId]: '批准过投递',
      [resumed.jobId]: '生成过定制简历',
      [interviewed.jobId]: '挂着面试练习',
      [ignored.jobId]: '已经点过「不投这个」，池子里本来就不显示',
    });
    for (const k of r.kept) expect(exists(k.jobId)).toBe(true);
    // 批准记录还在（外键是 CASCADE，不拦的话删岗位会顺手把它删掉）
    expect(count('application_approvals', 'target_posting_id = ?', approvedOnly.postingId)).toBe(1);
    // 没删掉的也不记「别再收」
    expect(isDropped(db, 'boss', `j${seq - 6}`)).toBe(false);
  });

  it('不存在的 id、重复的 id 不报错也不重复算', () => {
    const a = add();
    const r = deleteJobs(db, [a.jobId, a.jobId, 'nope'], { forget: false });
    expect(r.deleted).toHaveLength(1);
    expect(r.kept).toEqual([]);
  });
});

describe('删的时候说了「以后别再收」', () => {
  const tencent: JobSource = { platform: 'api', id: 'tx', adapter: 'tencent', pages: 1, keywords: [], cities: [], enabled: true } as never;
  const fetchImpl = (async (input: string | URL) => {
    const url = String(input);
    if (url.includes('/Query?')) {
      return new Response(JSON.stringify({ Code: 200, Data: { Count: 2, Posts: [
        { PostId: '1888', RecruitPostName: '后台开发工程师', LocationName: '杭州', PostURL: 'http://careers.tencent.com/jobdesc.html?postId=1888', Responsibility: '负责微信支付后台服务的设计与开发' },
        { PostId: '1999', RecruitPostName: '前端开发工程师', LocationName: '杭州', PostURL: 'http://careers.tencent.com/jobdesc.html?postId=1999', Responsibility: '负责微信支付前端页面的设计与开发' },
      ] } }), { status: 200 });
    }
    return new Response(JSON.stringify({ Data: { Responsibility: '负责后台服务的设计与开发，保障高并发下的稳定性。', Requirement: '熟悉 Go 或 C++。' } }), { status: 200 });
  }) as typeof fetch;
  const tencentJob = (id: string) => (db.prepare(`SELECT job_id FROM postings WHERE platform = 'tencent' AND platform_job_id = ?`).get(id) as { job_id: string } | undefined)?.job_id;

  it('下一轮采集不再收回来，并且说少了哪条、为什么；没说的照常回来', async () => {
    await runSource(db, tencent, { fetchImpl, intervalMs: 0 } as never);
    const a = tencentJob('1888')!;
    const b = tencentJob('1999')!;
    expect(deleteJobs(db, [a], { forget: true }).forgotten).toBe(1);
    deleteJobs(db, [b], { forget: false });
    const again = await runSource(db, tencent, { fetchImpl, intervalMs: 0 } as never);
    expect(tencentJob('1888')).toBeUndefined();
    expect(tencentJob('1999')).toBeDefined();
    expect(again.rejected).toEqual([{ reason: '你删过、说过不再收', sample: '后台开发工程师' }]);
  });

  it('手动录入的不记「别再收」—— 它本来就不会被采回来，下次再录就是想要它', () => {
    const r = ucJobs.addManualJobs(db, [{ title: '后端实习生', company: '某某科技', jd: '负责后端服务开发，熟悉 Go 或 Python，了解 MySQL。' }]);
    expect(deleteJobs(db, [r.added[0]!.jobId], { forget: true }).forgotten).toBe(0);
    expect(count('postings_dropped', '1 = 1')).toBe(0);
  });

  it('采集助手碰到删过的不收；你亲手收（侧栏、手动录入）就作废那句「别再收」', () => {
    const p = Posting.parse({
      platform: 'bytedance', platform_job_id: '7000000000000000001', company_name: '字节跳动', title: 'Agent 后端实习生', city: '杭州',
      jd_text: '负责 Agent 平台的后端服务开发，使用 Go 与 Kubernetes 构建调度系统。', collected_by: 'portal-page@1', collected_at: new Date().toISOString(),
    });
    const first = ucWeb.landPosting(db, { ...p });
    deleteJobs(db, [first.jobId], { forget: true });
    expect(() => ucWeb.landPosting(db, { ...p })).toThrow(/你删过/);
    const back = ucWeb.landPosting(db, { ...p }, { revive: true });
    expect(exists(back.jobId)).toBe(true);
    expect(isDropped(db, 'bytedance', '7000000000000000001')).toBe(false);
  });
});

describe('手动录入的模板', () => {
  it('模板和填好的样子都给人看；样子本身照着模板认得出（两条，--- 隔开）', () => {
    expect(MANUAL_TEMPLATE).toMatch(/职位：[\s\S]*公司：[\s\S]*薪资：[\s\S]*链接：[\s\S]*JD：/);
    const r = parseManualJobs(MANUAL_EXAMPLE);
    expect(r.problems).toEqual([]);
    expect(r.jobs).toHaveLength(2);
    expect(r.jobs[0]).toMatchObject({ title: '后端开发实习生', company: '某某科技', city: '杭州', salary: '200-300元/天', hire: '实习', url: 'https://example.com/jobs/123' });
    expect(r.jobs[0]!.jd).toContain('任职要求');
    // 空模板贴回来：每个字段都是空的，报缺什么，不进库
    expect(parseManualJobs(MANUAL_TEMPLATE)).toMatchObject({ jobs: [], problems: ['第 1 条：缺职位名称'] });
  });

  it('几条用 --- 隔开；JD 放最后，正文里的「岗位职责：」「工作地点：」照样算正文；没删的提示语当没填', () => {
    const text = `${MANUAL_TEMPLATE.replace('职位：', '职位：数据开发实习生').replace('公司：', '公司：甲公司').replace('JD：', 'JD：负责离线数仓建设')}
岗位职责：
1. 维护数据管道
工作地点：上海
任职要求：熟悉 SQL 与 Spark
---
名称: 后端工程师
公司名称: 乙公司
薪资: 20-30K·14薪
类型: 社招
网址: https://jobs.example.com/p/9
职位描述:
负责交易系统后端开发，参与高并发服务设计。`;
    const r = parseManualJobs(text);
    expect(r.problems).toEqual([]);
    expect(r.jobs).toHaveLength(2);
    expect(r.jobs[0]).toMatchObject({ title: '数据开发实习生', company: '甲公司' });
    expect(r.jobs[0]!.city).toBeUndefined();
    expect(r.jobs[0]!.hire).toBeUndefined();
    expect(r.jobs[0]!.jd).toContain('工作地点：上海');
    expect(r.jobs[0]!.jd).toContain('熟悉 SQL 与 Spark');
    expect(r.jobs[0]!.jd).not.toContain('（把职位描述');
    expect(r.jobs[1]).toMatchObject({ title: '后端工程师', company: '乙公司', salary: '20-30K·14薪', hire: '社招', url: 'https://jobs.example.com/p/9' });
  });

  it('每条毛病单独报：缺职位、缺公司、JD 太短、链接不是网址、招聘类型不认得；好的那条照样认', () => {
    const r = parseManualJobs(`公司：甲\nJD：负责后端服务的设计与开发工作，要求熟悉 Go 语言。
---
职位：乙岗位\nJD：负责后端服务的设计与开发工作，要求熟悉 Go 语言。
---
职位：丙岗位\n公司：丙\nJD：太短
---
职位：丁岗位\n公司：丁\n链接：www.example.com\nJD：负责后端服务的设计与开发工作，要求熟悉 Go 语言。
---
职位：戊岗位\n公司：戊\n招聘类型：兼职\nJD：负责后端服务的设计与开发工作，要求熟悉 Go 语言。`);
    expect(r.jobs.map((j) => j.title)).toEqual(['戊岗位']);
    expect(r.jobs[0]!.hire).toBeUndefined();
    expect(r.problems).toEqual([
      '第 1 条：缺职位名称',
      expect.stringMatching(/^乙岗位：缺公司/),
      expect.stringMatching(/^丙岗位：JD 太短/),
      '丁岗位：链接要以 http:// 或 https:// 开头',
      '戊岗位：招聘类型只认 实习 / 校招 / 社招，「兼职」没记',
    ]);
  });
});

describe('手动录入', () => {
  it('录进来当场打分；薪资照样解析；招聘类型记成「人写明的」；没链接进网申那一栏，BOSS 链接进 BOSS 那一栏', () => {
    const r = ucJobs.addManualJobs(db, [
      { title: '后端开发实习生', company: '某某科技', city: '杭州', salary: '20-30K·14薪', hire: '实习', jd: '岗位职责：负责后端服务开发。任职要求：熟悉 Go 或 Python，了解 MySQL 与 Redis。' },
      { title: 'Agent 开发', company: '丙公司', url: 'https://www.zhipin.com/job_detail/abc123.html', jd: '负责 Agent 平台开发，熟悉 Python 与大模型应用。' },
    ]);
    expect(r.failed).toEqual([]);
    expect(r.added).toHaveLength(2);
    expect(r.added[0]!.finalScore).not.toBeNull();
    const job = db.prepare('SELECT salary_min_yuan, salary_max_yuan, salary_months, attrs FROM jobs WHERE id = ?').get(r.added[0]!.jobId) as { salary_min_yuan: number; salary_max_yuan: number; salary_months: number; attrs: string };
    expect(job).toMatchObject({ salary_min_yuan: 20000, salary_max_yuan: 30000, salary_months: 14 });
    expect(JSON.parse(job.attrs).hire_type).toMatchObject({ value: '实习', confidence: 'user_provided' });
    const v = { profileVersion: 'x', rubricVersion: 'y' };
    expect(queryJobs(db, v, { source: 'portal' } as never).map((j) => j.jobId)).toContain(r.added[0]!.jobId);
    expect(queryJobs(db, v, { source: 'boss' } as never).map((j) => j.jobId)).toEqual([r.added[1]!.jobId]);
  });

  it('坏的那条不连累别的；同一条录两次是同一个岗位', () => {
    const job = { title: '后端开发实习生', company: '某某科技', jd: '负责后端服务开发，熟悉 Go 或 Python，了解 MySQL。' };
    const r = ucJobs.addManualJobs(db, [job, { title: '', company: 'x', jd: 'y' }, job]);
    expect(r.failed).toEqual([{ title: '（没有职位名）', why: '缺职位名称' }]);
    expect(r.added).toHaveLength(2);
    expect(r.added[0]!.jobId).toBe(r.added[1]!.jobId);
    expect(count('jobs', '1 = 1')).toBe(1);
  });
});
