import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  ClaimFileUnwritable,
  ClaimNotFound,
  NestedTransactionNotAllowed,
  openFileOps,
  recoverFileOps,
  sha256File,
  stageFile,
  addTurn,
  loadFactsOrThrow,
  openDb,
  recordAnswer,
  replaceTopLevelString,
  setClaimField,
  startSession,
  syncFacts,
  undoClaimEvent,
  type Db,
} from '@assit/core';
import { seedClaimFile, seedProfileFile } from './helpers.js';

let dir: string;
let db: Db;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'assit-cw-'));
  process.env.ASSIT_DATA_DIR = dir;
  db = openDb();
  // loadFactsOrThrow 要求档案存在、主张 id 合法、且**不能是模板值**
  // （模板值本身就是校验错误）。这组测试跑的是真实的「文件 ↔ 库」往返，
  // 所以造一个真能通过校验的事实库，而不是绕过校验。
  seedProfileFile(dir);
});
afterEach(() => {
  db.close();
  delete process.env.ASSIT_DATA_DIR;
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('顶层字段精确替换', () => {
  const doc = `{
  "id": "c1",

  "verification_status": "已确认",

  "code_evidence": {
    "visibility": "private",
    "verification_status": "这是嵌套的，不该被动"
  },

  "visibility": "private"
}
`;

  it('只动顶层那一个字段，其余字节不变', () => {
    const out = replaceTopLevelString(doc, 'verification_status', '待确认')!;
    expect(JSON.parse(out).verification_status).toBe('待确认');
    // 嵌套的同名键必须原样 —— 靠括号深度判定，不是正则匹配键名
    expect(JSON.parse(out).code_evidence.verification_status).toBe('这是嵌套的，不该被动');
    // 排版保留：字段之间的空行还在
    expect(out).toContain('"id": "c1",\n\n');
    expect(out.split('\n').length).toBe(doc.split('\n').length);
  });

  it('找不到顶层字段返回 null，而不是瞎猜一个位置', () => {
    expect(replaceTopLevelString(doc, 'boundary', 'x')).toBeNull();
    // 只在顶层找：嵌套里有但顶层没有的，也算没有
    expect(replaceTopLevelString('{"a":{"b":"1"}}', 'b', '2')).toBeNull();
  });

  it('值不是字符串就不碰', () => {
    expect(replaceTopLevelString('{"n": 1}', 'n', '2')).toBeNull();
  });
});

describe('setClaimField：库、事件、文件三者同生共死', () => {
  it('三样都写了', () => {
    const { id, file } = seedClaimFile(db, dir, { id: 'claim-inv-001' });
    const r = setClaimField(db, id, 'verification_status', '待确认', {
      source: 'real_interview', evidenceRef: 't1', note: '真实面试没答上来',
    })!;
    expect(r.from).toBe('已确认');

    expect((db.prepare('SELECT verification_status v FROM claims WHERE id=?').get(id) as any).v)
      .toBe('待确认');
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).verification_status).toBe('待确认');
    const ev = db.prepare('SELECT * FROM claim_events WHERE claim_id=?').all(id) as any[];
    expect(ev).toHaveLength(1);
    expect(ev[0].source).toBe('real_interview');
  });

  it('值没变就什么都不做 —— 「从 A 改到 A」的事件只是噪音', () => {
    const { id } = seedClaimFile(db, dir, { id: 'claim-inv-001' });
    expect(setClaimField(db, id, 'verification_status', '已确认', { source: 'manual', note: 'x' }))
      .toBeNull();
    expect(db.prepare('SELECT COUNT(*) n FROM claim_events').get()).toMatchObject({ n: 0 });
  });

  it('文件写不进去就整体回滚 —— 写不进真源就不算发生', () => {
    const { id, file } = seedClaimFile(db, dir, { id: 'claim-inv-001' });
    fs.writeFileSync(file, '{ 这不是合法 JSON', 'utf8');
    expect(() =>
      setClaimField(db, id, 'verification_status', '待确认', { source: 'real_interview', note: 'x' }),
    ).toThrow(ClaimFileUnwritable);
    // 库里必须还是旧值，事件也不能留下
    expect((db.prepare('SELECT verification_status v FROM claims WHERE id=?').get(id) as any).v)
      .toBe('已确认');
    expect(db.prepare('SELECT COUNT(*) n FROM claim_events').get()).toMatchObject({ n: 0 });
  });

  it('没有真源文件的主张直接拒绝', () => {
    db.prepare(
      `INSERT INTO claims (id, source_fact, responsibility_level, verification_status, boundary, visibility)
       VALUES ('claim-orphan-001','x','参与','已确认','y','public')`,
    ).run();
    expect(() =>
      setClaimField(db, 'claim-orphan-001', 'verification_status', '待确认', { source: 'manual', note: 'x' }),
    ).toThrow(ClaimFileUnwritable);
  });

  it('主张不存在报 ClaimNotFound，不是默默无事', () => {
    expect(() =>
      setClaimField(db, 'nope', 'verification_status', '待确认', { source: 'manual', note: 'x' }),
    ).toThrow(ClaimNotFound);
  });
});

describe('反向边现在扛得住 sync（P0 回归）', () => {
  function failInRealInterview(): string {
    const { id } = seedClaimFile(db, dir, { id: 'claim-inv-001' });
    const sid = startSession(db, { kind: 'real', label: '某某科技一面' });
    const t = addTurn(db, { sessionId: sid, question: '并发超卖怎么处理', claimId: id });
    recordAnswer(db, { turnId: t, answer: '记不清了', verdict: 'failed' });
    return id;
  }

  it('真实面试答砸 → 降级同时落到文件', () => {
    const id = failInRealInterview();
    const onDisk = JSON.parse(fs.readFileSync(path.join(dir, 'facts', 'claims', `${id}.json`), 'utf8'));
    expect(onDisk.responsibility_level).toBe('负责模块');
    expect(onDisk.verification_status).toBe('待确认');
  });

  it('**再跑一次 sync，降级不会被冲掉**', () => {
    const id = failInRealInterview();
    // 这就是以前那条会抹掉降级的日常命令
    syncFacts(db, loadFactsOrThrow());
    const row = db
      .prepare('SELECT responsibility_level lvl, verification_status st FROM claims WHERE id=?')
      .get(id) as any;
    expect(row.lvl).toBe('负责模块');
    expect(row.st).toBe('待确认');
  });

  it('答得住会更新 last_verified，也写进文件', () => {
    const { id } = seedClaimFile(db, dir, { id: 'claim-inv-001' });
    const sid = startSession(db, { kind: 'real', label: 'x' });
    const t = addTurn(db, { sessionId: sid, question: 'q', claimId: id });
    recordAnswer(db, { turnId: t, answer: '讲清楚了', verdict: 'solid' });
    const onDisk = JSON.parse(fs.readFileSync(path.join(dir, 'facts', 'claims', `${id}.json`), 'utf8'));
    expect(onDisk.last_verified).not.toBe('2026-08-01');
  });
});

describe('sync 的安全网：文件落后于面试结果', () => {
  it('绕开 setClaimField 直接写库时，sync 报出来而不是覆盖', () => {
    const { id } = seedClaimFile(db, dir, { id: 'claim-inv-001' });
    // 模拟「有人绕开了收口」：只改库 + 只写事件，文件不动
    db.prepare("UPDATE claims SET verification_status='待确认' WHERE id=?").run(id);
    db.prepare(
      `INSERT INTO claim_events (claim_id, field, old_value, new_value, source, note, occurred_at)
       VALUES (?,'verification_status','已确认','待确认','real_interview','答砸了', datetime('now','+1 day'))`,
    ).run(id);

    const rep = syncFacts(db, loadFactsOrThrow());
    expect(rep.staleFiles).toHaveLength(1);
    expect(rep.staleFiles[0]).toMatchObject({ claimId: id, field: 'verification_status', dbValue: '待确认' });
    // 没有被文件里的「已确认」盖回去
    expect((db.prepare('SELECT verification_status v FROM claims WHERE id=?').get(id) as any).v)
      .toBe('待确认');
  });

  it('人手改文件仍然生效 —— 安全网只认系统写入的事件', () => {
    const { id, file } = seedClaimFile(db, dir, { id: 'claim-inv-001' });
    const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
    doc.verification_status = '不采用';
    fs.writeFileSync(file, JSON.stringify(doc, null, 2), 'utf8');

    const rep = syncFacts(db, loadFactsOrThrow());
    expect(rep.staleFiles).toHaveLength(0);
    expect((db.prepare('SELECT verification_status v FROM claims WHERE id=?').get(id) as any).v)
      .toBe('不采用');
  });
});

describe('撤销 = 新增反向事件，不是删掉旧的', () => {
  it('撤销之后值回去了，两条事件都还在', () => {
    const { id, file } = seedClaimFile(db, dir, { id: 'claim-inv-001' });
    setClaimField(db, id, 'responsibility_level', '负责模块', {
      source: 'real_interview', note: '答砸了',
    });
    const evId = (db.prepare('SELECT id FROM claim_events ORDER BY id DESC LIMIT 1').get() as any).id;

    const back = undoClaimEvent(db, evId, '复核后认为是没准备好，不是没做过')!;
    expect(back.to).toBe('主导方案或交付');
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).responsibility_level).toBe('主导方案或交付');

    const all = db.prepare('SELECT * FROM claim_events WHERE claim_id=? ORDER BY id').all(id) as any[];
    expect(all).toHaveLength(2);
    expect(all[1].note).toContain('撤销事件');
  });
});

describe('文件与数据库的提交协议（code-review R08）', () => {
  it('**外层事务里改主张直接拒绝**，而不是只回滚一半', () => {
    const { id, file } = seedClaimFile(db, dir, { id: 'claim-inv-001' });
    const before = JSON.parse(fs.readFileSync(file, 'utf8')).verification_status;

    expect(() =>
      db.transaction(() => {
        setClaimField(db, id, 'verification_status', '待确认', { source: 'manual', note: 'x' });
        throw new Error('外层失败');
      })(),
    ).toThrow(NestedTransactionNotAllowed);

    // 以前这里：DB 回滚成「已确认」，文件已经是「待确认」——
    // 下一次 sync 会把这个分歧当成「人手改过文件」
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).verification_status).toBe(before);
    expect((db.prepare('SELECT verification_status v FROM claims WHERE id=?').get(id) as any).v)
      .toBe(before);
  });

  it('正常路径留下一条 completed 的操作记录', () => {
    const { id } = seedClaimFile(db, dir, { id: 'claim-inv-001' });
    setClaimField(db, id, 'verification_status', '待确认', { source: 'manual', note: 'x' });
    const ops = db.prepare('SELECT status, file FROM file_ops').all() as any[];
    expect(ops).toHaveLength(1);
    expect(ops[0].status).toBe('completed');
    expect(openFileOps(db)).toHaveLength(0);
  });

  it('提交后没发布出去：重启时补完发布', () => {
    const { id, file } = seedClaimFile(db, dir, { id: 'claim-inv-001' });
    // 造一次「DB 提交了、rename 还没跑」的中断
    const staged = stageFile(file, fs.readFileSync(file, 'utf8').replace('已确认', '待确认'));
    db.prepare(
      `INSERT INTO file_ops (op_id, file, before_sha, after_sha, staged_path)
       VALUES ('op-x', ?, ?, ?, ?)`,
    ).run(file, sha256File(file), sha256File(staged), staged);
    db.prepare("UPDATE claims SET verification_status='待确认' WHERE id=?").run(id);

    const r = recoverFileOps(db);
    expect(r).toEqual([{ opId: 'op-x', file, action: 'published' }]);
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).verification_status).toBe('待确认');
  });

  it('已经发布过、只是没标记：补标记，不重写', () => {
    const { id, file } = seedClaimFile(db, dir, { id: 'claim-inv-001' });
    setClaimField(db, id, 'verification_status', '待确认', { source: 'manual', note: 'x' });
    const sha = sha256File(file);
    db.prepare("UPDATE file_ops SET status='prepared', settled_at=NULL").run();

    expect(recoverFileOps(db)[0]!.action).toBe('already-published');
    expect(sha256File(file)).toBe(sha);
    expect(openFileOps(db)).toHaveLength(0);
  });

  it('**外面有人手改过：保留冲突，不覆盖**', () => {
    const { file } = seedClaimFile(db, dir, { id: 'claim-inv-001' });
    const staged = stageFile(file, '{"id":"claim-inv-001"}');
    db.prepare(
      `INSERT INTO file_ops (op_id, file, before_sha, after_sha, staged_path)
       VALUES ('op-y', ?, 'sha-of-something-else', ?, ?)`,
    ).run(file, sha256File(staged), staged);
    const keep = fs.readFileSync(file, 'utf8');

    expect(recoverFileOps(db)[0]!.action).toBe('conflict');
    expect(fs.readFileSync(file, 'utf8')).toBe(keep);
    expect(openFileOps(db)[0]!.status).toBe('conflict');
  });

  it('原子写：临时文件和目标在同一个目录，发布后不留垃圾', () => {
    const { id, file } = seedClaimFile(db, dir, { id: 'claim-inv-001' });
    setClaimField(db, id, 'verification_status', '待确认', { source: 'manual', note: 'x' });
    const leftovers = fs.readdirSync(path.dirname(file)).filter((f) => f.includes('staged'));
    expect(leftovers).toEqual([]);
  });
});
