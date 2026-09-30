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
  setClaimField,
  startSession,
  syncFacts,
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

describe('改责任等级只有一条路，而且要说理由', () => {
  it('空理由直接拒绝，账本和文件都不动', () => {
    const { id, file } = seedClaimFile(db, dir, { id: 'claim-kv-001' });
    const before = fs.readFileSync(file, 'utf8');
    for (const note of ['', '   ']) {
      expect(() => ucClaims.setLevel(db, id, '负责模块', note)).toThrow(/写清楚为什么改/);
    }
    expect(fs.readFileSync(file, 'utf8')).toBe(before);
    expect((db.prepare('SELECT COUNT(*) n FROM claim_events').get() as { n: number }).n).toBe(0);
  });

  it('有理由时库、文件、事件三处一起落，来源是 manual，理由原样记下', () => {
    const { id, file } = seedClaimFile(db, dir, { id: 'claim-kv-001' });
    failInRealInterview(id);
    const ch = ucClaims.setLevel(db, id, '负责模块', '复核提交记录：方案是组长定的，我只做了扣减模块');
    expect(ch).toMatchObject({ field: 'responsibility_level', from: '主导方案或交付', to: '负责模块' });

    expect(JSON.parse(fs.readFileSync(file, 'utf8')).responsibility_level).toBe('负责模块');
    const ev = db.prepare('SELECT source, note, evidence_ref FROM claim_events WHERE claim_id = ?').all(id);
    expect(ev).toEqual([{ source: 'manual', note: '复核提交记录：方案是组长定的，我只做了扣减模块', evidence_ref: null }]);
    // 改账本和改准备度是两件事：setLevel 只动账本。复核清单里那个按钮
    // 会另记一条准备度的 manual 事件把「待复核」清掉（外壳里做），这里不替它做
    expect(claimReadiness(db, id).needsReview).toBe(true);
    expect(claimReadiness(db, id).state).toBe('failed');
  });

  it('等级只能是那四档', () => {
    const { id } = seedClaimFile(db, dir, { id: 'claim-kv-001' });
    expect(() => ucClaims.setLevel(db, id, '核心骨干' as never, '随便')).toThrow(/只能是/);
  });

  it('人改的责任等级再跑一次 sync 不会被冲掉', () => {
    const { id } = seedClaimFile(db, dir, { id: 'claim-kv-001' });
    ucClaims.setLevel(db, id, '负责模块', '复核后改');
    // 这就是以前那条会抹掉账本改动的日常命令
    syncFacts(db, loadFactsOrThrow());
    const row = db.prepare('SELECT responsibility_level lvl FROM claims WHERE id = ?').get(id) as { lvl: string };
    expect(row.lvl).toBe('负责模块');
  });
});

describe('训练过去自动改过的记录：逐条复核，不批量回滚', () => {
  /** 造一条 09-30 之前的 recordAnswer 会留下的那种事件 */
  function oldAutoDowngrade(id: string): number {
    setClaimField(db, id, 'responsibility_level', '负责模块', {
      source: 'real_interview', evidenceRef: 'ivt_old', note: '真实面试里答不上来',
    });
    return (db.prepare('SELECT MAX(id) m FROM claim_events').get() as { m: number }).m;
  }

  it('列出来的只有训练写的那两栏；人改的、sync 补的不在里面', () => {
    const { id } = seedClaimFile(db, dir, { id: 'claim-kv-001' });
    const ev = oldAutoDowngrade(id);
    ucClaims.setStatus(db, id, '待确认', '我自己退回的');
    const rows = ucClaims.autoEdits(db);
    expect(rows).toEqual([expect.objectContaining({
      eventId: ev, claimId: id, field: 'responsibility_level', from: '主导方案或交付', to: '负责模块',
      source: 'real_interview', turnId: 'ivt_old', review: null,
    })]);
  });

  it('撤销 = 追加一条补偿事件把值改回去，旧事件还在；再复核一次报错', () => {
    const { id, file } = seedClaimFile(db, dir, { id: 'claim-kv-001' });
    const ev = oldAutoDowngrade(id);
    ucClaims.reviewAutoEdit(db, ev, 'reverted', '讲不清不等于没做过，方案确实是我定的');

    expect(JSON.parse(fs.readFileSync(file, 'utf8')).responsibility_level).toBe('主导方案或交付');
    const all = db.prepare('SELECT id, source FROM claim_events WHERE claim_id = ? ORDER BY id').all(id) as
      { id: number; source: string }[];
    expect(all.map((e) => e.source)).toEqual(['real_interview', 'manual']);
    expect(all[0]!.id).toBe(ev);
    expect(ucClaims.autoEdits(db)[0]!.review).toMatchObject({ decision: 'reverted', note: '讲不清不等于没做过，方案确实是我定的' });

    expect(() => ucClaims.reviewAutoEdit(db, ev, 'kept', '再看一遍')).toThrow(/已经复核过/);
  });

  it('维持只记处置，账本一个字不动', () => {
    const { id, file } = seedClaimFile(db, dir, { id: 'claim-kv-001' });
    const ev = oldAutoDowngrade(id);
    const before = fs.readFileSync(file, 'utf8');
    const events0 = (db.prepare('SELECT COUNT(*) n FROM claim_events').get() as { n: number }).n;

    ucClaims.reviewAutoEdit(db, ev, 'kept', '那次降级是对的');
    expect(fs.readFileSync(file, 'utf8')).toBe(before);
    expect((db.prepare('SELECT COUNT(*) n FROM claim_events').get() as { n: number }).n).toBe(events0);
    expect(ucClaims.autoEdits(db)[0]!.review).toMatchObject({ decision: 'kept' });
  });

  it('不是训练写的事件不在这里处置', () => {
    const { id } = seedClaimFile(db, dir, { id: 'claim-kv-001' });
    ucClaims.setStatus(db, id, '待确认', '我自己退回的');
    const ev = (db.prepare('SELECT MAX(id) m FROM claim_events').get() as { m: number }).m;
    expect(() => ucClaims.reviewAutoEdit(db, ev, 'reverted', '这条不该在这')).toThrow(/不是训练自动改过的记录/);
  });

  it('处置也要写理由 —— 维持也是一个判断，和 set-level / 补偿准备度同一条规矩', () => {
    const { id, file } = seedClaimFile(db, dir, { id: 'claim-kv-001' });
    const ev = oldAutoDowngrade(id);
    const before = fs.readFileSync(file, 'utf8');
    expect(() => ucClaims.reviewAutoEdit(db, ev, 'kept', '   ')).toThrow(/理由/);
    expect(() => ucClaims.reviewAutoEdit(db, ev, 'reverted', '')).toThrow(/理由/);
    // 被拒的处置什么都没留下：文件没动，也没有一条「已复核」
    expect(fs.readFileSync(file, 'utf8')).toBe(before);
    expect(ucClaims.autoEdits(db)[0]!.review).toBeNull();
  });
});
