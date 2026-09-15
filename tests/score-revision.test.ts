import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Rubric } from '@assit/contract';
import {
  ingestPosting,
  openDb,
  pastedPosting,
  pipeline,
  queryJobs,
  reparseJobs,
  scoreAllJobs,
  type Db,
} from '@assit/core';
import { recordApp } from './helpers.js';

/**
 * 评分是不可变记录（code-review R02 / R03 的回归）。
 */

let dir: string;
let db: Db;
const loaded = {
  rubric: Rubric.parse({ profile: { stack: ['go'] }, weights: { core_stack: 100 } }),
  version: 'v-test',
  file: '(fixture)',
};
const V = { profileVersion: 'p-test', rubricVersion: loaded.version };

const posting = (jd: string) => ({
  ...pastedPosting({
    jdText: jd, company: '某某科技', title: '后端工程师',
    city: '杭州', url: 'https://jobs.example.com/1',
  }),
  platform: 'boss' as const,
  platform_job_id: 'job-1',
});

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'assit-score-'));
  process.env.ASSIT_DATA_DIR = dir;
  db = openDb();
});
afterEach(() => {
  db.close();
  delete process.env.ASSIT_DATA_DIR;
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('JD 变了，分数必须跟着变（R02）', () => {
  it('普通 score 就会重算，不需要 --force', () => {
    const job = ingestPosting(db, posting('熟悉 Go'));
    const before = scoreAllJobs(db, loaded, V)[0]!.trace.final_score;
    expect(before).toBe(100);

    // 同一个挂牌把要求换成 Java，重新解析
    ingestPosting(db, { ...posting('熟悉 Java'), jd_text: '熟悉 Java' });
    reparseJobs(db, { jobId: job.jobId });

    const after = scoreAllJobs(db, loaded, V)[0]!.trace.final_score;
    // 以前这里还是 100：缓存键只有 job + profile + rubric
    expect(after).toBe(0);
  });

  it('输入没变时不重算 —— 指纹相同就直接复用', () => {
    ingestPosting(db, posting('熟悉 Go'));
    scoreAllJobs(db, loaded, V);
    const n1 = (db.prepare('SELECT COUNT(*) n FROM job_scores').get() as any).n;
    scoreAllJobs(db, loaded, V);
    scoreAllJobs(db, loaded, V);
    expect((db.prepare('SELECT COUNT(*) n FROM job_scores').get() as any).n).toBe(n1);
  });

  it('--force 同样不会堆出一串一模一样的 revision', () => {
    ingestPosting(db, posting('熟悉 Go'));
    scoreAllJobs(db, loaded, V);
    scoreAllJobs(db, loaded, { ...V, force: true });
    scoreAllJobs(db, loaded, { ...V, force: true });
    expect((db.prepare('SELECT COUNT(*) n FROM job_scores').get() as any).n).toBe(1);
  });

  it('每一行都带指纹，且输入不同时指纹不同', () => {
    const job = ingestPosting(db, posting('熟悉 Go'));
    scoreAllJobs(db, loaded, V);
    ingestPosting(db, { ...posting('熟悉 Java'), jd_text: '熟悉 Java' });
    reparseJobs(db, { jobId: job.jobId });
    scoreAllJobs(db, loaded, V);

    const rows = db.prepare('SELECT input_sha256 FROM job_scores ORDER BY created_at').all() as any[];
    expect(rows).toHaveLength(2);
    expect(rows[0].input_sha256).toBeTruthy();
    expect(rows[0].input_sha256).not.toBe(rows[1].input_sha256);
  });
});

describe('重算不动已经投递的历史分数（R03）', () => {
  it('投递管线里那条记录的分数不变', () => {
    const job = ingestPosting(db, posting('熟悉 Go'));
    const before = scoreAllJobs(db, loaded, V)[0]!.trace.final_score;
    const app = recordApp(db, {
      postingId: job.postingId, channel: 'form',
      resumePdf: Buffer.from('%PDF-1.4 fixture'), confirmedByUser: true,
      now: new Date('2026-09-01T00:00:00Z'),
    });

    ingestPosting(db, { ...posting('熟悉 Java'), jd_text: '熟悉 Java' });
    reparseJobs(db, { jobId: job.jobId });
    const now = scoreAllJobs(db, loaded, { ...V, force: true })[0]!.trace.final_score;

    expect(now).toBe(0);
    // 三个月后回看这条投递，它当时确实是 100 分 —— 历史不该被现在的规则改写
    expect(pipeline(db).find((a) => a.id === app.id)!.finalScore).toBe(before);
  });

  it('岗位池显示的是最新一版，不会因为多版本重复列出同一个岗位', () => {
    const job = ingestPosting(db, posting('熟悉 Go'));
    scoreAllJobs(db, loaded, V);
    ingestPosting(db, { ...posting('熟悉 Java'), jd_text: '熟悉 Java' });
    reparseJobs(db, { jobId: job.jobId });
    scoreAllJobs(db, loaded, V);

    const rows = scoreAllJobs(db, loaded, V);
    expect(rows).toHaveLength(1);
    expect((db.prepare('SELECT COUNT(*) n FROM job_scores').get() as any).n).toBe(2);
  });
});

describe('岗位池的读取路径', () => {
  it('一个岗位多版本评分时，列表只出现一次并取最新', () => {
    const job = ingestPosting(db, posting('熟悉 Go'));
    scoreAllJobs(db, loaded, V);
    ingestPosting(db, { ...posting('熟悉 Java'), jd_text: '熟悉 Java' });
    reparseJobs(db, { jobId: job.jobId });
    scoreAllJobs(db, loaded, V);

    const rows = queryJobs(db, V, {});
    expect(rows).toHaveLength(1);
    expect(rows[0]!.finalScore).toBe(0);
  });
});
