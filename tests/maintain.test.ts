import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  EXPIRE_DAYS,
  JD_HISTORY_KEEP,
  JOB_REFERENCES,
  STALE_DAYS,
  artifactPath,
  blessFirstRun,
  ingestPosting,
  maintainPool,
  markStale,
  openDb,
  queryJobs,
  type Db,
} from '@assit/core';
import { Posting } from '@assit/contract';
import { recordApp } from './helpers.js';

/**
 * 岗位池生命周期守门。
 *
 * 每条规则都回答「什么东西可以放手」，前提是投递和它冻结的一切永远不动。
 * 删多了是丢数据，删少了是越用越差 —— 两头都要有断言。
 */

let dir: string;
let db: Db;
const V = { profileVersion: 'p1', rubricVersion: 'r1' };

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'assit-maintain-'));
  process.env.ASSIT_DATA_DIR = dir;
  db = openDb();
});
afterEach(() => {
  db.close();
  delete process.env.ASSIT_DATA_DIR;
  fs.rmSync(dir, { recursive: true, force: true });
});

let seq = 0;
function add(opts: { platform?: string; by?: string; title?: string; jd?: string; id?: string } = {}) {
  const n = seq++;
  const p = Posting.parse({
    platform: opts.platform ?? 'boss',
    platform_job_id: opts.id ?? `j${n}`,
    company_name: `公司${n}`,
    title: opts.title ?? `后端工程师${n}`,
    city: '杭州',
    jd_text: opts.jd ?? `任职要求：Go，编号 ${n}`,
    collected_by: opts.by ?? 'boss-dom@1',
    collected_at: new Date().toISOString(),
  });
  return ingestPosting(db, p);
}

/** 把一个挂牌「上次见到」挪到 N 天前 */
function age(postingId: string, days: number): void {
  db.prepare(`UPDATE postings SET collected_at = datetime('now', ?) WHERE id = ?`).run(`-${days} days`, postingId);
}
const active = (postingId: string) =>
  (db.prepare('SELECT is_active a FROM postings WHERE id = ?').get(postingId) as { a: number }).a;
const jobExists = (jobId: string) => Boolean(db.prepare('SELECT 1 FROM jobs WHERE id = ?').get(jobId));

describe('下架：按站算「多久没再见到」', () => {
  it(`这个站最近一次采集之前 ${STALE_DAYS} 天就没再见过的，标成下架`, () => {
    const fresh = add();
    const old = add();
    age(old.postingId, STALE_DAYS + 5);
    expect(markStale(db)).toBe(1);
    expect(active(old.postingId)).toBe(0);
    expect(active(fresh.postingId)).toBe(1);
  });

  it('参照点是这个站最近一次采到东西，不是今天 —— 一个月没开采集，池子不会自己变旧', () => {
    const a = add();
    const b = add();
    age(a.postingId, 40);
    age(b.postingId, 50);
    markStale(db);
    expect(active(a.postingId)).toBe(1);
    expect(active(b.postingId)).toBe(1);
  });

  it('一个站停了不拿另一个站的节奏去判它', () => {
    const boss = add({ platform: 'boss' });
    add({ platform: 'tencent', by: 'tencent@1' });
    age(boss.postingId, 60);
    markStale(db);
    expect(active(boss.postingId)).toBe(1);
  });

  it('手动粘贴的永远不算下架 —— 它们本来就不会被「再见到」', () => {
    const pasted = add({ by: 'paste@1' });
    add(); // 同一个站上有新采集的，参照点是现在
    age(pasted.postingId, 200);
    markStale(db);
    expect(active(pasted.postingId)).toBe(1);
  });

  it('再采到就回来', () => {
    const r = add({ id: 'same' });
    add();
    age(r.postingId, 30);
    markStale(db);
    expect(active(r.postingId)).toBe(0);
    add({ id: 'same' });
    expect(active(r.postingId)).toBe(1);
  });

  it('岗位池默认不显示下架的，要看可以要', () => {
    const gone = add();
    add();
    age(gone.postingId, 30);
    markStale(db);
    expect(queryJobs(db, V).map((r) => r.jobId)).not.toContain(gone.jobId);
    const all = queryJobs(db, V, { includeStale: true });
    expect(all.find((r) => r.jobId === gone.jobId)?.stale).toBe(true);
  });
});

describe('到期删除：保护名单里的永远不动', () => {
  function expired() {
    const r = add();
    age(r.postingId, EXPIRE_DAYS + 10);
    return r;
  }
  beforeEach(() => {
    add(); // 这个站「最近一次采集」= 现在
  });

  it(`${EXPIRE_DAYS} 天没再见到、又不在保护名单里的，连同挂牌、评分、JD 历史一起删`, () => {
    const r = expired();
    db.prepare(
      `INSERT INTO job_scores (id, job_id, profile_version, rubric_version, final_score, trace_json)
       VALUES ('s-x', ?, 'p1', 'r1', 50, '{}')`,
    ).run(r.jobId);
    const rep = maintainPool(db, { force: true });
    expect(rep.jobsDeleted).toBe(1);
    expect(jobExists(r.jobId)).toBe(false);
    expect(db.prepare('SELECT 1 FROM postings WHERE id = ?').get(r.postingId)).toBeUndefined();
    expect(db.prepare("SELECT 1 FROM job_scores WHERE id = 's-x'").get()).toBeUndefined();
    expect(db.prepare('SELECT 1 FROM posting_jd_history WHERE posting_id = ?').get(r.postingId)).toBeUndefined();
  });

  it('还没到期的不删', () => {
    const r = add();
    age(r.postingId, EXPIRE_DAYS - 10);
    maintainPool(db, { force: true });
    expect(jobExists(r.jobId)).toBe(true);
  });

  it('投过的不删（单独验，不靠批准记录顺带罩着）', () => {
    const r = expired();
    recordApp(db, { postingId: r.postingId, channel: 'chat', resumePdf: Buffer.from('%PDF-1.4'), confirmedByUser: true });
    db.pragma('foreign_keys = OFF');
    db.prepare('DELETE FROM application_approvals').run();
    db.pragma('foreign_keys = ON');
    maintainPool(db, { force: true });
    expect(jobExists(r.jobId)).toBe(true);
  });

  it('批准过但还没记投递的不删', () => {
    const r = expired();
    recordApp(db, { postingId: r.postingId, channel: 'chat', resumePdf: Buffer.from('%PDF-1.4'), confirmedByUser: true });
    db.pragma('foreign_keys = OFF');
    db.prepare('DELETE FROM applications').run();
    db.pragma('foreign_keys = ON');
    maintainPool(db, { force: true });
    expect(jobExists(r.jobId)).toBe(true);
  });

  it('待投队列里的不删', () => {
    const r = expired();
    db.prepare('INSERT INTO job_queue (job_id) VALUES (?)').run(r.jobId);
    maintainPool(db, { force: true });
    expect(jobExists(r.jobId)).toBe(true);
  });

  it('忽略过的不删 —— 删了再采回来，你还得再忽略一次', () => {
    const r = expired();
    db.prepare("INSERT INTO jobs_ignored (job_id, reason) VALUES (?, 'not_my_role')").run(r.jobId);
    maintainPool(db, { force: true });
    expect(jobExists(r.jobId)).toBe(true);
  });

  it.each([
    ['生成过定制简历的', `INSERT INTO resume_versions (id, label, job_id) VALUES ('rv1', '定制', ?)`],
    ['挂着面试记录的', `INSERT INTO interview_sessions (id, kind, label, started_at, job_id) VALUES ('se1', 'mock', '一面', '2026-01-01', ?)`],
    ['挂着录音的', `INSERT INTO interview_recordings (id, label, consent_confirmed_at, started_at, sample_rate, job_id)
                   VALUES ('rec1', '一面', '2026-01-01', '2026-01-01', 16000, ?)`],
    // 网申填过的表：字已经交给了网站，快照是「我在那家表里写了什么」唯一的记录
    ['填过网申表的', `INSERT INTO form_fills (id, domain, snapshot_sha256, job_id) VALUES ('ff1', 'jobs.example.cn', 'x', ?)`],
  ])('%s不删', (_what, sql) => {
    const r = expired();
    db.prepare(sql).run(r.jobId);
    maintainPool(db, { force: true });
    expect(jobExists(r.jobId)).toBe(true);
  });

  it('手动粘贴的永不过期', () => {
    const r = add({ by: 'paste@1' });
    age(r.postingId, 400);
    maintainPool(db, { force: true });
    expect(jobExists(r.jobId)).toBe(true);
  });

  it('每一条指向岗位的外键都在 JOB_REFERENCES 里表了态', () => {
    const tables = db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).all() as { name: string }[];
    const found: string[] = [];
    for (const { name } of tables) {
      for (const fk of db.prepare(`PRAGMA foreign_key_list("${name}")`).all() as any[]) {
        if (fk.table === 'jobs' || fk.table === 'postings') found.push(`${name}.${fk.from}`);
      }
    }
    // 新加一张指向 jobs / postings 的表，先在 maintain.ts 里决定它是保护还是跟着删
    expect(found.sort()).toEqual(Object.keys(JOB_REFERENCES).sort());
  });
});

describe('裁掉没人要的历史', () => {
  function score(jobId: string, id: string, rubric: string, daysAgo: number) {
    db.prepare(
      `INSERT INTO job_scores (id, job_id, profile_version, rubric_version, final_score, trace_json, created_at)
       VALUES (?, ?, 'p1', ?, 60, '{}', datetime('now', ?))`,
    ).run(id, jobId, rubric, `-${daysAgo} days`);
  }

  it('评分：留最新一行、30 天内每个版本最新一行、被投递引用的；其余删', () => {
    const r = add();
    score(r.jobId, 'old-r1', 'r1', 50);
    score(r.jobId, 'mid-r2', 'r2', 40);
    score(r.jobId, 'recent-r1', 'r1', 10);
    score(r.jobId, 'older-r3', 'r3', 20);
    score(r.jobId, 'latest-r3', 'r3', 1);
    maintainPool(db, { force: true });
    const left = (db.prepare('SELECT id FROM job_scores WHERE job_id = ? ORDER BY id').all(r.jobId) as any[]).map((x) => x.id);
    // old-r1：r1 有更新的；mid-r2：r2 最新但超过 30 天；older-r3：r3 有更新的
    expect(left).toEqual(['latest-r3', 'recent-r1']);
  });

  it('被投递引用的评分永远不删，哪怕它又老又不是最新', () => {
    const r = add();
    score(r.jobId, 'frozen', 'r0', 100);
    recordApp(db, { postingId: r.postingId, channel: 'chat', resumePdf: Buffer.from('%PDF-1.4'), confirmedByUser: true });
    db.prepare("UPDATE applications SET score_id = 'frozen'").run();
    score(r.jobId, 'now', 'r1', 0);
    maintainPool(db, { force: true });
    expect(db.prepare("SELECT 1 FROM job_scores WHERE id = 'frozen'").get()).toBeTruthy();
  });

  it(`JD 历史每个挂牌只留最近 ${JD_HISTORY_KEEP} 版`, () => {
    const r = add();
    for (let i = 0; i < JD_HISTORY_KEEP + 5; i++) {
      db.prepare(`INSERT INTO posting_jd_history (posting_id, jd_sha256, seen_at) VALUES (?, ?, datetime('now', ?))`)
        .run(r.postingId, `h${i}`, `-${100 - i} minutes`);
    }
    maintainPool(db, { force: true });
    const n = (db.prepare('SELECT COUNT(*) n FROM posting_jd_history WHERE posting_id = ?').get(r.postingId) as any).n;
    expect(n).toBe(JD_HISTORY_KEEP);
  });

  it('访问记账：放行过的平台删 30 天前的；首轮还没放行的一条都不删（删了就等于又给一次首轮）', () => {
    const ins = db.prepare(
      `INSERT INTO platform_access_events (platform, stage, action, occurred_at) VALUES (?, 'list', 'search', datetime('now', '-40 days'))`,
    );
    ins.run('boss');
    ins.run('liepin');
    blessFirstRun(db, 'boss');
    maintainPool(db, { force: true });
    const left = (db.prepare('SELECT platform FROM platform_access_events').all() as any[]).map((x) => x.platform);
    expect(left).toEqual(['liepin']);
  });
});

describe('回收 JD 文件', () => {
  const ageArtifacts = () => db.prepare(`UPDATE artifacts SET created_at = datetime('now', '-30 days')`).run();

  it('挂牌换了新 JD，旧那份没人指着了 → 删库里那一行和磁盘上的文件', () => {
    const a = add({ id: 'x', jd: '第一版 JD' });
    const oldSha = (db.prepare('SELECT jd_sha256 s FROM postings WHERE id = ?').get(a.postingId) as any).s;
    add({ id: 'x', jd: '第二版 JD' });
    // JD 历史也指着它；历史被裁掉之前它不算没人要
    db.prepare('DELETE FROM posting_jd_history WHERE jd_sha256 = ?').run(oldSha);
    ageArtifacts();
    const rep = maintainPool(db, { force: true });
    expect(rep.artifactsDeleted).toBe(1);
    expect(fs.existsSync(artifactPath(oldSha, 'jd.md'))).toBe(false);
  });

  it('投递冻结的 JD 一直留着，哪怕挂牌早就换了新的', () => {
    const a = add({ id: 'y', jd: '投的时候是这份' });
    recordApp(db, { postingId: a.postingId, channel: 'chat', resumePdf: Buffer.from('%PDF-1.4'), confirmedByUser: true });
    const frozen = (db.prepare('SELECT jd_sha256 s FROM applications').get() as any).s;
    add({ id: 'y', jd: '后来改成了这份' });
    db.prepare('DELETE FROM posting_jd_history').run();
    ageArtifacts();
    maintainPool(db, { force: true });
    expect(fs.existsSync(artifactPath(frozen, 'jd.md'))).toBe(true);
  });

  it('刚写进去的不碰（7 天宽限）', () => {
    const a = add({ id: 'z', jd: '新的' });
    const sha = (db.prepare('SELECT jd_sha256 s FROM postings WHERE id = ?').get(a.postingId) as any).s;
    db.prepare("UPDATE postings SET jd_sha256 = 'other' WHERE id = ?").run(a.postingId);
    db.prepare('DELETE FROM posting_jd_history').run();
    maintainPool(db, { force: true });
    expect(fs.existsSync(artifactPath(sha, 'jd.md'))).toBe(true);
  });
});

describe('节奏', () => {
  it('20 小时内只做下架标记；force 跳过这个间隔', () => {
    add();
    const first = maintainPool(db);
    expect(first.skipped).toBe(false);
    const again = maintainPool(db);
    expect(again.skipped).toBe(true);
    expect(maintainPool(db, { force: true }).skipped).toBe(false);
  });

  it('维护记录自己不会越长越大', () => {
    for (let i = 0; i < 40; i++) maintainPool(db, { force: true });
    expect((db.prepare('SELECT COUNT(*) n FROM maintenance_runs').get() as any).n).toBe(30);
  });
});
