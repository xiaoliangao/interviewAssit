import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Posting } from '@assit/contract';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  PREP_MAX_QUESTIONS,
  addQuestion,
  addTurn,
  artifactPath,
  createPrepPack,
  gradeQuestion,
  ingestPosting,
  latestPrepPack,
  openDb,
  planMock,
  scheduleInterview,
  startMock,
  upcoming,
  prepPackView,
  prepPacksFor,
  prepStaleReasons,
  putArtifact,
  recordAnswer,
  setPrepNote,
  startSession,
  ucClaims,
  type Db,
} from '../packages/core/src/index.js';
import { recordApp, seedClaimFile, seedProfileFile } from './helpers.js';

let dir: string;
let db: Db;
let seq = 0;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'assit-prep-'));
  process.env.ASSIT_DATA_DIR = dir;
  db = openDb();
  seedProfileFile(dir);
});
afterEach(() => {
  db.close();
  delete process.env.ASSIT_DATA_DIR;
  fs.rmSync(dir, { recursive: true, force: true });
});

const PDF = Buffer.from('%PDF-1.4 备战包测试用');

/**
 * 一次完整的投递：岗位（JD 解析出 Go / Redis）→ 一版挂着主张的简历 → 打过分 → 投出去。
 * `opts` 用来造「缺了什么」的变体
 */
function applied(opts: { score?: boolean; claims?: string[]; resume?: boolean } = {}) {
  const p = Posting.parse({
    platform: 'test', platform_job_id: `pp${seq++}`, company_name: '某某科技', title: '后端开发实习生',
    city: '杭州', jd_text: '岗位要求：熟悉 Go 与 Redis，有分布式存储经验者优先。',
    collected_by: 'test@1', collected_at: new Date().toISOString(),
  });
  const postingId = ingestPosting(db, p).postingId;
  const jobId = (db.prepare('SELECT job_id FROM postings WHERE id = ?').get(postingId) as { job_id: string }).job_id;

  if (opts.score !== false) {
    db.prepare(
      `INSERT INTO job_scores (id, job_id, profile_version, rubric_version, final_score, trace_json)
       VALUES (?, ?, 'p1', 'r1', 72, ?)`,
    ).run(`score-${seq}`, jobId, JSON.stringify({
      hard_gaps: ['kafka'], unknown_dims: ['work_schedule'],
      components: { core_stack: { score: 30, max_score: 40, evidence: '命中 go、redis', jd_quote: null } },
    }));
  }

  let versionId: string | undefined;
  if (opts.resume !== false) {
    versionId = `rv_${seq++}`;
    db.prepare(
      `INSERT INTO resume_versions (id, label, job_id, mode, template, adopted_at, profile_version, claim_event_watermark)
       VALUES (?,?,?,'final','classic',datetime('now'),'p1', (SELECT COALESCE(MAX(id),0) FROM claim_events))`,
    ).run(versionId, '投这家的一版', jobId);
    (opts.claims ?? ['claim-kv-001']).forEach((cid, i) =>
      db.prepare(
        `INSERT INTO resume_bullets (id, resume_version_id, claim_id, section, text, sort_order)
         VALUES (?,?,?,'project',?,?)`,
      ).run(`rb_${seq++}`, versionId, cid, `bullet for ${cid}`, i));
  }

  const app = recordApp(db, { postingId, channel: 'boss', resumePdf: PDF, confirmedByUser: true, resumeVersionId: versionId });
  return { appId: app.id, postingId, jobId, versionId };
}

function seedKv() {
  return seedClaimFile(db, dir, {
    id: 'claim-kv-001',
    candidate_wording: '用 Go 实现基于 Raft 的 KV 存储',
    boundary: 'Raft 核心与快照是我写的；客户端 SDK 是队友写的',
    interview_details: { decision: '选 Raft 不选 Paxos：实现和测试都更好推理' },
    code_evidence: { repo: 'me/raft-kv', modules: ['raft', 'snapshot'], visibility: 'public' },
    visibility: 'public',
  });
}

describe('冻结：之后改 JD / 主张，旧备战包不变', () => {
  it('改措辞和状态、reparse、采到新 JD —— frozen 和生成时一字不差，current 把变化列出来', () => {
    const { id: claimId } = seedKv();
    const { appId, postingId, jobId } = applied();
    const v1 = createPrepPack(db, { applicationId: appId });
    const snapshot = structuredClone(v1.frozen);
    expect(v1.frozen.claims.map((c) => c.wording)).toEqual(['用 Go 实现基于 Raft 的 KV 存储']);
    expect(v1.frozen.jd.stack).toEqual(expect.arrayContaining(['go', 'redis']));

    ucClaims.setWording(db, claimId, '用 Go 写了一个 KV 存储');
    ucClaims.setStatus(db, claimId, '待确认', '回去翻了提交记录，快照不全是我写的');
    db.prepare(`UPDATE jobs SET attrs = '{}' WHERE id = ?`).run(jobId); // reparse 把属性改没了
    const jd2 = putArtifact(db, 'jd', 'jd.md', '岗位要求：熟悉 Java。');
    db.prepare('UPDATE postings SET jd_sha256 = ? WHERE id = ?').run(jd2.sha256, postingId);
    db.prepare('INSERT INTO posting_jd_history (posting_id, jd_sha256) VALUES (?, ?)').run(postingId, jd2.sha256);

    const after = prepPackView(db, v1.id);
    // 整个 frozen 深比较：当时的主张、JD 属性、评分、选题一样都不许变
    expect(after.frozen).toEqual(snapshot);

    expect(after.current.corrections.map((c) => c.field)).toEqual(['candidate_wording', 'verification_status']);
    expect(after.current.corrections.every((c) => c.claimId === claimId)).toBe(true);
    expect(after.current.jdChanged).toBe(true);
    expect(after.current.staleReasons.length).toBeGreaterThan(0);
    expect(prepStaleReasons(db, v1.id)).toEqual(after.current.staleReasons);
  });

  it('旧版不动：过时之后再生成是第 2 版，第 1 版的行和冻结物字节都没变', () => {
    const { id: claimId } = seedKv();
    const { appId } = applied();
    const v1 = createPrepPack(db, { applicationId: appId });
    const row1 = db.prepare('SELECT * FROM prep_packs WHERE id = ?').get(v1.id);
    const sha1 = (row1 as { artifact_sha256: string }).artifact_sha256;
    const bytes1 = fs.readFileSync(artifactPath(sha1, 'prep_pack.json'));

    ucClaims.setWording(db, claimId, '用 Go 写了一个 KV 存储');
    const v2 = createPrepPack(db, { applicationId: appId });

    expect(v2.revision).toBe(2);
    expect(v2.id).not.toBe(v1.id);
    expect(v2.frozen.claims[0]!.wording).toBe('用 Go 写了一个 KV 存储');
    expect(db.prepare('SELECT * FROM prep_packs WHERE id = ?').get(v1.id)).toEqual(row1);
    expect(fs.readFileSync(artifactPath(sha1, 'prep_pack.json')).equals(bytes1)).toBe(true);
    expect(prepPackView(db, v1.id).frozen.claims[0]!.wording).toBe('用 Go 实现基于 Raft 的 KV 存储');
    expect(prepPacksFor(db, appId).map((r) => r.revision)).toEqual([2, 1]);
    expect(latestPrepPack(db, appId)!.id).toBe(v2.id);
  });

  it('材料一点没变时不新建，返回原来那一版并说明', () => {
    seedKv();
    const { appId } = applied();
    const v1 = createPrepPack(db, { applicationId: appId });
    const again = createPrepPack(db, { applicationId: appId });
    expect(again.id).toBe(v1.id);
    expect(again.revision).toBe(1);
    expect(again.notice).toBe('材料没变，还是第 1 版');
    expect((db.prepare('SELECT COUNT(*) n FROM prep_packs').get() as { n: number }).n).toBe(1);
  });

  it('备注可改，冻结物不动', () => {
    seedKv();
    const { appId } = applied();
    const v1 = createPrepPack(db, { applicationId: appId });
    const sha = (db.prepare('SELECT artifact_sha256 s FROM prep_packs WHERE id = ?').get(v1.id) as { s: string }).s;
    setPrepNote(db, v1.id, '重点看快照那段');
    expect(prepPackView(db, v1.id).note).toBe('重点看快照那段');
    expect((db.prepare('SELECT artifact_sha256 s FROM prep_packs WHERE id = ?').get(v1.id) as { s: string }).s).toBe(sha);
    setPrepNote(db, v1.id, '  ');
    expect(prepPackView(db, v1.id).note).toBeNull();
  });
});

describe('缺了什么要看得见', () => {
  it('投的时候没打分：score 是 null，missing 说出来，不拿后来的分数补', () => {
    seedKv();
    const { appId, jobId } = applied({ score: false });
    // 投完之后才打的分 —— 不是当时的，不许进包
    db.prepare(
      `INSERT INTO job_scores (id, job_id, profile_version, rubric_version, final_score, trace_json)
       VALUES ('late', ?, 'p1', 'r1', 90, '{}')`,
    ).run(jobId);
    const v = createPrepPack(db, { applicationId: appId });
    expect(v.frozen.score).toBeNull();
    expect(v.frozen.missing.join('\n')).toContain('投递时未评分');
  });

  it('那版简历没挂主张：missing 说出来', () => {
    const { appId } = applied({ claims: [] });
    const v = createPrepPack(db, { applicationId: appId });
    expect(v.frozen.claims).toEqual([]);
    expect(v.frozen.missing.join('\n')).toContain('没有关联经历要点');
  });

  it('冻结物被删了：直接报错说「冻结物丢了」，不拼一个出来', () => {
    seedKv();
    const { appId } = applied();
    const v = createPrepPack(db, { applicationId: appId });
    const sha = (db.prepare('SELECT artifact_sha256 s FROM prep_packs WHERE id = ?').get(v.id) as { s: string }).s;
    fs.rmSync(artifactPath(sha, 'prep_pack.json'));
    expect(() => prepPackView(db, v.id)).toThrow(/存档已丢失/);
  });
});

describe('每道题都说得出为什么在包里', () => {
  it('三种来源都有 because；挂在包外主张上的题不进来；只有真实面试的错题才算 weak', () => {
    seedKv();
    seedClaimFile(db, dir, { id: 'claim-other-001', visibility: 'public' });
    const { appId } = applied();
    addQuestion(db, { content: 'Raft 的日志压缩怎么触发？', sourceType: 'manual', sourceRef: '自己出的', claimId: 'claim-kv-001' });
    addQuestion(db, { content: 'Redis 的持久化有几种？', topic: 'Redis', sourceType: 'manual', sourceRef: '笔记' });
    addQuestion(db, { content: '另一个项目的灰度怎么做的？', topic: 'Redis 运维', sourceType: 'manual', sourceRef: '笔记', claimId: 'claim-other-001' });
    const real = addQuestion(db, { content: 'MySQL 的 MVCC 讲一下', sourceType: 'real_interview', sourceRef: '某厂一面' });
    gradeQuestion(db, real.id, 1);
    const mockWrong = addQuestion(db, { content: '什么是 CAP？', sourceType: 'manual', sourceRef: '笔记' });
    gradeQuestion(db, mockWrong.id, 1); // 答错了，但不是真实面试来的

    const v = createPrepPack(db, { applicationId: appId });
    const qs = v.frozen.questions;
    for (const q of qs) {
      expect(['claim', 'stack', 'weak']).toContain(q.reason);
      expect(q.because.trim().length, q.content).toBeGreaterThan(0);
    }
    const byContent = new Map(qs.map((q) => [q.content, q]));
    expect(byContent.get('Raft 的日志压缩怎么触发？')?.reason).toBe('claim');
    expect(byContent.get('Redis 的持久化有几种？')?.reason).toBe('stack');
    expect(byContent.get('Redis 的持久化有几种？')?.because).toContain('redis');
    expect(byContent.get('MySQL 的 MVCC 讲一下')?.reason).toBe('weak');
    expect(byContent.has('另一个项目的灰度怎么做的？')).toBe(false);
    expect(byContent.has('什么是 CAP？')).toBe(false);
    // 截断顺序：真实错题 > 主张 > 技术栈
    expect(qs.map((q) => q.reason)).toEqual(['weak', 'claim', 'stack']);
  });

  it(`超过 ${PREP_MAX_QUESTIONS} 道按顺序截，截掉多少写进 missing`, () => {
    seedKv();
    const { appId } = applied();
    for (let i = 0; i < PREP_MAX_QUESTIONS + 5; i++) {
      addQuestion(db, { content: `Redis 第 ${i} 问：这个细节是怎么回事`, topic: 'Redis', sourceType: 'manual', sourceRef: '笔记' });
    }
    const v = createPrepPack(db, { applicationId: appId });
    expect(v.frozen.questions).toHaveLength(PREP_MAX_QUESTIONS);
    expect(v.frozen.missing.join('\n')).toContain('省略 5 道');
  });
});

describe('「现在」那一栏是活的', () => {
  it('生成之后在真实面试里答砸 → current.readiness 反映出来，frozen 不变', () => {
    const { id: claimId } = seedKv();
    const { appId } = applied();
    const v = createPrepPack(db, { applicationId: appId });
    expect(v.current.readiness).toEqual([expect.objectContaining({ claimId, state: 'untested' })]);

    const sid = startSession(db, { kind: 'real', label: '某某科技一面' });
    recordAnswer(db, { turnId: addTurn(db, { sessionId: sid, question: '快照怎么做的？', claimId }), answer: '记不清', verdict: 'failed' });

    const after = prepPackView(db, v.id);
    expect(after.current.readiness).toEqual([expect.objectContaining({ claimId, state: 'failed', needsReview: true })]);
    expect(after.frozen).toEqual(v.frozen);
    // 准备度变了不算「材料变了」：它本来就是现在的东西
    expect(after.current.staleReasons).toEqual([]);
  });
});

describe('按备战包出题', () => {
  it('题面用冻结的主张措辞；之后改措辞、reparse 都不影响这套题；会话记下用的是哪一版', () => {
    const { id: claimId } = seedKv();
    const { appId, jobId } = applied();
    addQuestion(db, { content: 'Redis 的持久化有几种？', topic: 'Redis', sourceType: 'manual', sourceRef: '笔记' });
    const v = createPrepPack(db, { applicationId: appId });

    ucClaims.setWording(db, claimId, '用 Go 写了一个 KV 存储');
    db.prepare(`UPDATE jobs SET attrs = '{}' WHERE id = ?`).run(jobId);

    const plan = planMock(db, { prepPackId: v.id, seeking: '实习' });
    expect(plan.basedOn).toBe('prep_pack');
    expect(plan.prepPackId).toBe(v.id);
    expect(plan.prepRevision).toBe(1);
    expect(plan.jobId).toBe(jobId);
    expect(plan.company).toBe('某某科技');
    const claimQs = plan.questions.filter((q) => q.source === 'claim');
    expect(claimQs[0]!.content).toContain('用 Go 实现基于 Raft 的 KV 存储');
    expect(plan.questions.some((q) => q.content.includes('用 Go 写了一个 KV 存储'))).toBe(false);
    // JD 属性也是冻结的那份：jobs.attrs 已经被清空，「JD 要求的技术」照样出得来
    expect(plan.questions.some((q) => q.source === 'stack' && q.why.includes('redis'))).toBe(true);
    // 投递时的硬缺口
    expect(plan.questions.some((q) => q.source === 'gap' && q.content.includes('kafka'))).toBe(true);

    const started = startMock(db, { prepPackId: v.id, seeking: '实习' });
    const row = db.prepare('SELECT prep_pack_id FROM interview_sessions WHERE id = ?').get(started.sessionId) as
      { prep_pack_id: string | null };
    expect(row.prep_pack_id).toBe(v.id);
  });

  it('不给备战包时照旧按当前岗位出题，basedOn 是 live，会话上不挂包', () => {
    seedKv();
    const { jobId } = applied();
    const plan = planMock(db, { jobId });
    expect(plan.basedOn).toBe('live');
    expect(plan.prepPackId).toBeNull();
    const started = startMock(db, { jobId });
    expect((db.prepare('SELECT prep_pack_id p FROM interview_sessions WHERE id = ?').get(started.sessionId) as { p: string | null }).p)
      .toBeNull();
  });
});

describe('今日的排期能一键进备战包', () => {
  it('upcoming 的每一行带着这次投递最新的一版备战包；还没生成时是 null', () => {
    const { id: claimId } = seedKv();
    const { appId } = applied();
    const now = new Date('2026-10-01T02:00:00Z');
    scheduleInterview(db, { applicationId: appId, round: '二面', startAt: '2026-10-02T14:00:00+08:00' }, now);
    expect(upcoming(db, { now })[0]!.latestPrepPackId).toBeNull();

    const v1 = createPrepPack(db, { applicationId: appId });
    expect(upcoming(db, { now })[0]!.latestPrepPackId).toBe(v1.id);
    ucClaims.setWording(db, claimId, '改过的措辞');
    const v2 = createPrepPack(db, { applicationId: appId });
    expect(upcoming(db, { now })[0]!.latestPrepPackId).toBe(v2.id);
  });
});
