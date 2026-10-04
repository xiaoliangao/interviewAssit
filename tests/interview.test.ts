import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  NoCodeEvidence,
  addTurn,
  allReadiness,
  claimDrillStats,
  claimReadiness,
  endSession,
  gatherProbeContext,
  openDb,
  parseProbes,
  generateResume,
  loadFactsOrThrow,
  recordAnswer,
  reviseReadiness,
  sessionSummary,
  staleReasons,
  startSession,
  type Db,
} from '@assit/core';
import { Claim } from '@assit/contract';
import { seedClaimFile, seedProfileFile } from './helpers.js';

let dir: string;
let db: Db;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'assit-iv-'));
  process.env.ASSIT_DATA_DIR = dir;
  db = openDb();
});
afterEach(() => {
  db.close();
  delete process.env.ASSIT_DATA_DIR;
  fs.rmSync(dir, { recursive: true, force: true });
});

function seedClaim(id = 'c1', level = '主导方案或交付', status = '已确认'): string {
  // 带真源文件 —— 没有文件的主张改不了状态（DESIGN §11.4），
  // 那正是 setClaimField 要挡的情况。
  seedClaimFile(db, dir, {
    id, responsibility_level: level, verification_status: status,
    boundary: '团队做了整体链路，我负责扣减与对账',
  });
  return id;
}

const claimWith = (commits: string[]) =>
  Claim.parse({
    id: 'claim-inv-001',
    source_fact: '主导库存扣减重构',
    responsibility_level: '主导方案或交付',
    verification_status: '已确认',
    boundary: '团队做整体，我做扣减',
    visibility: 'private',
    code_evidence: { repo: 'org/x', commits, prs: [], files_touched: [], modules: ['inventory'], visibility: 'private' },
  });

describe('项目深挖：没有证据就不硬问', () => {
  it('没有 commit 直接拒绝，并指出该怎么补', () => {
    expect(() => gatherProbeContext(claimWith([]), '/tmp')).toThrow(NoCodeEvidence);
  });

  it('commit 全都取不到（仓库换了/rebase 过）也拒绝，而不是产出空上下文', () => {
    expect(() =>
      gatherProbeContext(claimWith(['deadbeef']), '/tmp', {
        runGit: () => { throw new Error('bad object'); },
      }),
    ).toThrow(NoCodeEvidence);
  });

  it('取到的 diff 带上 --stat —— patch 被截断时它还在', () => {
    const seen: string[][] = [];
    const ctx = gatherProbeContext(claimWith(['abc123']), '/tmp', {
      runGit: (args) => { seen.push(args); return 'stat+patch'; },
    });
    expect(seen[0]).toContain('--stat');
    expect(seen[0]).toContain('--patch');
    expect(ctx.diffs).toHaveLength(1);
    expect(ctx.visibility).toBe('private'); // 会被路由层用来挡云端模型
  });

  it('没有 basis 的追问被丢掉 —— 指不回改动的问题就是八股题', () => {
    const out = parseProbes(JSON.stringify([
      { question: '并发下怎么防超卖？', basis: 'commit abc123 改了 deduct.go' },
      { question: '什么是 MVCC？' },
      { question: '  ', basis: 'x' },
    ]));
    expect(out).toHaveLength(1);
    expect(out[0]!.question).toContain('超卖');
  });

  it('模型乱返回时显式失败，不吞', () => {
    expect(() => parseProbes('抱歉，我无法完成')).toThrow(/合法 JSON/);
    expect(() => parseProbes('{"a":1}')).toThrow(/不是数组/);
  });

  it('带 ```json 围栏也能解出来', () => {
    expect(parseProbes('```json\n[{"question":"q","basis":"b"}]\n```')).toHaveLength(1);
  });
});

describe('反向边：自评只改准备度，账本一字不动', () => {
  /** 主张在库里的四个事实栏 + 文件原文。「一字未变」要两边都比 */
  function ledger(id = 'c1') {
    const row = db
      .prepare('SELECT responsibility_level, verification_status, last_verified FROM claims WHERE id = ?')
      .get(id) as { responsibility_level: string; verification_status: string; last_verified: string | null };
    const file = fs.readFileSync(path.join(dir, 'facts', 'claims', `${id}.json`), 'utf8');
    return { row, file };
  }
  const events = (id = 'c1') =>
    db.prepare('SELECT readiness, source, turn_id FROM claim_readiness_events WHERE claim_id = ? ORDER BY id').all(id) as
      { readiness: string; source: string; turn_id: string | null }[];
  const factEvents = () => (db.prepare('SELECT COUNT(*) n FROM claim_events').get() as { n: number }).n;

  it('真实面试答不上来 → 准备度 failed、进复核清单；责任等级和核实状态一字未变，文件也没动', () => {
    seedClaim();
    const before = ledger();
    const s = startSession(db, { kind: 'real', label: '某某科技一面' });
    const t = addTurn(db, { sessionId: s, question: '怎么防超卖？', claimId: 'c1' });
    const fx = recordAnswer(db, { turnId: t, answer: '记不清了', verdict: 'failed' });

    expect(events()).toEqual([{ readiness: 'failed', source: 'real_interview', turn_id: t }]);
    const r = claimReadiness(db, 'c1');
    expect(r.state).toBe('failed');
    expect(r.needsReview).toBe(true);
    expect(fx).toEqual([{
      claimId: 'c1', field: 'readiness', from: 'untested', to: 'failed',
      reason: '已记为未掌握，请在「经历要点」中确认是否需要修改',
    }]);

    const after = ledger();
    expect(after.row).toEqual(before.row);
    expect(after.row.responsibility_level).toBe('主导方案或交付');
    expect(after.row.verification_status).toBe('已确认');
    // 读回 JSON 原文比对：库对了而文件被改，sync 之后就不对了
    expect(after.file).toBe(before.file);
    expect(factEvents()).toBe(0);
  });

  it('模拟面试答砸 / 不踏实 → 对应的准备度事件，核实状态不变（以前会转待确认）', () => {
    seedClaim();
    const s = startSession(db, { kind: 'mock', label: '自己练' });
    const t1 = addTurn(db, { sessionId: s, question: 'q1', claimId: 'c1' });
    const t2 = addTurn(db, { sessionId: s, question: 'q2', claimId: 'c1' });
    recordAnswer(db, { turnId: t1, answer: '嗯…', verdict: 'failed' });
    recordAnswer(db, { turnId: t2, answer: '大概是…', verdict: 'shaky' });

    expect(events().map((e) => [e.readiness, e.source])).toEqual([
      ['failed', 'mock_interview'], ['shaky', 'mock_interview'],
    ]);
    expect(ledger().row.verification_status).toBe('已确认');
    // 模拟里答砸不进复核清单：没有关于「当年」的证据，只是没准备
    expect(claimReadiness(db, 'c1').needsReview).toBe(false);
  });

  it('答得住只记准备度 solid，不刷 last_verified —— 答得住不等于核验过', () => {
    seedClaim();
    const before = ledger();
    const s = startSession(db, { kind: 'real', label: 'x' });
    const t = addTurn(db, { sessionId: s, question: 'q', claimId: 'c1' });
    recordAnswer(db, { turnId: t, answer: '用 Redis 原子扣减 + 对账补偿', verdict: 'solid' });

    expect(events().map((e) => e.readiness)).toEqual(['solid']);
    expect(ledger().row.last_verified).toBe(before.row.last_verified);
    expect(ledger().file).toBe(before.file);
  });

  it('跳过和不挂主张的问答一条事件都没有', () => {
    seedClaim();
    const s = startSession(db, { kind: 'real', label: 'x' });
    const t = addTurn(db, { sessionId: s, question: 'q', claimId: 'c1' });
    expect(recordAnswer(db, { turnId: t, answer: '', verdict: 'skipped' })).toEqual([]);
    const d = startSession(db, { kind: 'drill', label: '刷题' });
    const t2 = addTurn(db, { sessionId: d, question: '什么是 MVCC？' });
    expect(recordAnswer(db, { turnId: t2, answer: '不知道', verdict: 'failed' })).toEqual([]);
    expect((db.prepare('SELECT COUNT(*) n FROM claim_readiness_events').get() as { n: number }).n).toBe(0);
    expect(claimReadiness(db, 'c1').state).toBe('untested');
  });

  it('最近一条事件决定当前状态；真实与模拟分开计数', () => {
    seedClaim();
    const real = startSession(db, { kind: 'real', label: '一面' });
    const mock = startSession(db, { kind: 'mock', label: '练' });
    const answer = (sid: string, verdict: 'solid' | 'shaky' | 'failed') =>
      recordAnswer(db, { turnId: addTurn(db, { sessionId: sid, question: 'q', claimId: 'c1' }), answer: 'a', verdict });
    answer(mock, 'failed');
    answer(mock, 'solid');
    answer(real, 'shaky');
    answer(mock, 'solid');

    const r = claimReadiness(db, 'c1');
    expect(r.state).toBe('solid');
    expect(r.lastSource).toBe('mock_interview');
    expect(r.lastSessionLabel).toBe('练');
    expect(r.real).toEqual({ solid: 0, shaky: 1, failed: 0 });
    expect(r.mock).toEqual({ solid: 2, shaky: 0, failed: 1 });
    // 列表页那条一次算完的路和单条查的结果一致
    expect(allReadiness(db).get('c1')).toEqual(r);
  });

  it('待复核被任意一条人的补偿事件清掉；下一次模拟答住不清 —— 人还没做决定', () => {
    seedClaim();
    const real = startSession(db, { kind: 'real', label: '一面' });
    recordAnswer(db, { turnId: addTurn(db, { sessionId: real, question: 'q', claimId: 'c1' }), answer: '', verdict: 'failed' });
    const mock = startSession(db, { kind: 'mock', label: '练' });
    recordAnswer(db, { turnId: addTurn(db, { sessionId: mock, question: 'q', claimId: 'c1' }), answer: 'a', verdict: 'solid' });

    expect(claimReadiness(db, 'c1').state).toBe('solid');
    expect(claimReadiness(db, 'c1').needsReview).toBe(true);

    expect(() => reviseReadiness(db, { claimId: 'c1', readiness: 'failed', note: '  ' })).toThrow(/修改原因/);
    reviseReadiness(db, { claimId: 'c1', readiness: 'failed', note: '事实没错，只是那天没讲好' });
    const r = claimReadiness(db, 'c1');
    expect(r.needsReview).toBe(false);
    expect(r.state).toBe('failed');
    expect(r.lastSource).toBe('manual');
    expect(ledger().row.responsibility_level).toBe('主导方案或交付');
  });

  it('自评之后已有的简历版本不报过时 —— 准备度事件不进事实账本', async () => {
    seedProfileFile(dir);
    seedClaim('claim-kv-001');
    const facts = loadFactsOrThrow();
    const g = await generateResume(db, facts, {
      jdText: '负责订单系统，熟悉库存扣减与并发控制', mode: 'final', outDir: path.join(dir, 'out'),
      pdf: async () => ({ ok: false, reason: '测试不出 PDF' }),
    });
    expect(g.bullets.map((b) => b.claimId)).toContain('claim-kv-001');
    expect(staleReasons(db, g.resumeVersionId)).toEqual([]);

    const s = startSession(db, { kind: 'real', label: '一面' });
    const t = addTurn(db, { sessionId: s, question: 'q', claimId: 'claim-kv-001' });
    recordAnswer(db, { turnId: t, answer: '', verdict: 'failed' });
    recordAnswer(db, { turnId: addTurn(db, { sessionId: s, question: 'q2', claimId: 'claim-kv-001' }), answer: 'a', verdict: 'solid' });

    expect(staleReasons(db, g.resumeVersionId)).toEqual([]);
  });
});

describe('会话汇总与主张统计', () => {
  it('汇总能说清这一场动了哪些主张', () => {
    seedClaim('c1');
    seedClaim('c2');
    const s = startSession(db, { kind: 'real', label: '某某一面' });
    const t1 = addTurn(db, { sessionId: s, question: 'q1', claimId: 'c1' });
    const t2 = addTurn(db, { sessionId: s, question: 'q2', claimId: 'c2' });
    recordAnswer(db, { turnId: t1, answer: 'a', verdict: 'failed' });
    recordAnswer(db, { turnId: t2, answer: 'a', verdict: 'solid' });
    endSession(db, s, '紧张');

    const sum = sessionSummary(db, s);
    expect(sum.turns).toBe(2);
    expect(sum.byVerdict).toEqual({ failed: 1, solid: 1 });
    expect(sum.affectedClaims).toEqual(['c1']);
    expect(sum.endedAt).toBeTruthy();
  });

  it('答砸最多的主张排最前 —— 那正是下一场最该准备的', () => {
    seedClaim('c1');
    seedClaim('c2');
    const s = startSession(db, { kind: 'mock', label: 'x' });
    for (let i = 0; i < 2; i++) {
      const t = addTurn(db, { sessionId: s, question: 'q', claimId: 'c1' });
      recordAnswer(db, { turnId: t, answer: '', verdict: 'failed' });
    }
    const t = addTurn(db, { sessionId: s, question: 'q', claimId: 'c2' });
    recordAnswer(db, { turnId: t, answer: '', verdict: 'solid' });

    const stats = claimDrillStats(db);
    expect(stats[0]!.claimId).toBe('c1');
    expect(stats[0]!.failed).toBe(2);
  });
});
