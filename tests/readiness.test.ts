import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  addTurn,
  claimDrillStats,
  claimReadiness,
  generateResume,
  loadFactsOrThrow,
  openDb,
  recordAnswer,
  startSession,
  ucClaims,
  type Db,
} from '@assit/core';
import { seedClaimFile, seedProfileFile } from './helpers.js';

let dir: string;
let db: Db;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'assit-ready-'));
  process.env.ASSIT_DATA_DIR = dir;
  db = openDb();
  seedProfileFile(dir);
});
afterEach(() => {
  db.close();
  delete process.env.ASSIT_DATA_DIR;
  fs.rmSync(dir, { recursive: true, force: true });
});

function failInRealInterview(claimId: string): string {
  const sid = startSession(db, { kind: 'real', label: '某某科技一面' });
  const t = addTurn(db, { sessionId: sid, question: '并发超卖怎么处理', claimId });
  recordAnswer(db, { turnId: t, answer: '记不清了', verdict: 'failed' });
  return t;
}

const JD = '负责订单系统，熟悉库存扣减与并发控制';
const noPdf = async () => ({ ok: false as const, reason: '测试不出 PDF' });

describe('简历：准备不足只提示，不拦', () => {
  it('准备度 failed 的已确认主张照样进最终稿，列在 readinessRisks 里，violations 里没有它', async () => {
    const { id } = seedClaimFile(db, dir, { id: 'claim-kv-001' });
    failInRealInterview(id);

    const g = await generateResume(db, loadFactsOrThrow(), {
      jdText: JD, mode: 'final', outDir: path.join(dir, 'out'), pdf: noPdf,
    });
    expect(g.bullets.map((b) => b.claimId)).toContain(id);
    expect(g.readinessRisks).toEqual([
      expect.objectContaining({ claimId: id, state: 'failed', sourceFact: expect.any(String) }),
    ]);
    expect(g.violations.filter((v) => v.claimId === id)).toEqual([]);
  });

  it('没被问过和答得住的主张不在 readinessRisks 里', async () => {
    const { id } = seedClaimFile(db, dir, { id: 'claim-kv-001' });
    const g0 = await generateResume(db, loadFactsOrThrow(), {
      jdText: JD, mode: 'final', outDir: path.join(dir, 'out'), pdf: noPdf,
    });
    expect(g0.readinessRisks).toEqual([]);

    const sid = startSession(db, { kind: 'mock', label: '练' });
    recordAnswer(db, { turnId: addTurn(db, { sessionId: sid, question: 'q', claimId: id }), answer: 'a', verdict: 'solid' });
    const g1 = await generateResume(db, loadFactsOrThrow(), {
      jdText: JD, mode: 'final', outDir: path.join(dir, 'out'), pdf: noPdf,
    });
    expect(g1.readinessRisks).toEqual([]);
  });
});

describe('追问统计和主张账本读的是同一份准备度', () => {
  it('ClaimDrillStat.readiness 和投影一致；ClaimRow 也带着它', () => {
    const a = seedClaimFile(db, dir, { id: 'claim-a-001' }).id;
    const b = seedClaimFile(db, dir, { id: 'claim-b-001' }).id;
    failInRealInterview(a);

    const stats = new Map(claimDrillStats(db).map((s) => [s.claimId, s]));
    expect(stats.get(a)!.readiness).toBe(claimReadiness(db, a).state);
    expect(stats.get(a)!.readiness).toBe('failed');
    expect(stats.get(b)!.readiness).toBe('untested');

    const rows = new Map(ucClaims.listClaims(db).map((r) => [r.id, r]));
    expect(rows.get(a)!.readiness).toEqual(claimReadiness(db, a));
    expect(rows.get(a)!.readiness.needsReview).toBe(true);
    expect(rows.get(b)!.readiness.state).toBe('untested');
  });
});
