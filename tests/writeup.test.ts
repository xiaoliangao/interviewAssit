import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  addTurn,
  buildWriteup,
  openDb,
  parseAnalysis,
  recordAnswer,
  saveWriteup,
  sessionTurns,
  startSession,
  type Db,
} from '@assit/core';

let dir: string;
let db: Db;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'assit-wu-'));
  process.env.ASSIT_DATA_DIR = dir;
  db = openDb();
});
afterEach(() => {
  db.close();
  delete process.env.ASSIT_DATA_DIR;
  fs.rmSync(dir, { recursive: true, force: true });
});

function seedClaim(id: string, visibility = 'private'): string {
  db.prepare(
    `INSERT INTO claims (id, source_fact, responsibility_level, verification_status, boundary, visibility)
     VALUES (?,?,?,?,?,?)`,
  ).run(id, '主导库存扣减重构，超卖工单归零', '主导方案或交付', '已确认', '扣减与对账是我', visibility);
  return id;
}

/** 一场真实面试：一道挂 private 主张的项目题 + 一道八股题。 */
function seedSession(): { sid: string; t1: string; t2: string } {
  const sid = startSession(db, { kind: 'real', label: '某某科技 · 后端一面' });
  seedClaim('c1');
  const t1 = addTurn(db, {
    sessionId: sid,
    question: '扣减这块你怎么处理并发超卖？',
    claimId: 'c1',
    questionBasis: 'commit a1b2c3 改了 deduct.go 的加锁顺序',
  });
  const t2 = addTurn(db, { sessionId: sid, question: 'MySQL 的 MVCC 讲一下' });
  recordAnswer(db, { turnId: t1, answer: '用了 Redis 分布式锁，后来换成数据库乐观锁', verdict: 'shaky' });
  recordAnswer(db, { turnId: t2, answer: '就是多版本并发控制……后面记不清了', verdict: 'failed' });
  return { sid, t1, t2 };
}

describe('逐答分析的输出解析', () => {
  it('三块都认，空的允许', () => {
    const a = parseAnalysis('{"missed":["没说清锁粒度"],"better":"先讲现象再讲方案","followups":["死锁怎么办"]}');
    expect(a.missed).toEqual(['没说清锁粒度']);
    expect(a.better).toContain('先讲现象');
    expect(a.followups).toHaveLength(1);
    const empty = parseAnalysis('{"missed":[],"better":"","followups":[]}');
    expect(empty.missed).toEqual([]);
  });

  it('带 ``` 包裹也能解', () => {
    expect(parseAnalysis('```json\n{"missed":["a"],"better":"b","followups":[]}\n```').missed).toEqual(['a']);
  });

  it('不是 JSON 或不是对象要抛，不许猜', () => {
    expect(() => parseAnalysis('我觉得你答得还行')).toThrow(/合法 JSON/);
    expect(() => parseAnalysis('["a","b"]')).toThrow(/不是对象/);
  });

  it('数组里的空串被丢掉 —— 模型凑数是常态', () => {
    expect(parseAnalysis('{"missed":["a","","  "],"better":"","followups":[]}').missed).toEqual(['a']);
  });

  it('解析结果里**没有 verdict 这一栏** —— 判定由人填', () => {
    const a = parseAnalysis('{"missed":[],"better":"","followups":[],"verdict":"failed","score":3}');
    expect(a).not.toHaveProperty('verdict');
    expect(a).not.toHaveProperty('score');
  });
});

describe('轮次读取', () => {
  it('挂主张的跟主张的敏感级走，八股题算 public', () => {
    const { sid } = seedSession();
    const turns = sessionTurns(db, sid);
    expect(turns[0]!.visibility).toBe('private');
    expect(turns[0]!.claimFact).toContain('库存扣减');
    expect(turns[1]!.visibility).toBe('public');
    expect(turns[1]!.claimId).toBeNull();
  });
});

describe('成稿', () => {
  it('问题和回答是账本原文，不是模型写的', () => {
    const { sid } = seedSession();
    const w = buildWriteup(db, sid);
    expect(w.markdown).toContain('扣减这块你怎么处理并发超卖？');
    expect(w.markdown).toContain('后来换成数据库乐观锁');
    expect(w.markdown).toContain('我当时的回答');
    expect(w.included).toBe(2);
  });

  it('模型建议单独成块，明着标出来不是我说的', () => {
    const { sid, t1 } = seedSession();
    db.prepare('UPDATE interview_turns SET model_feedback = ? WHERE id = ?').run(
      JSON.stringify({ missed: ['没说锁粒度'], better: '先讲现象', followups: ['死锁怎么办'] }),
      t1,
    );
    const md = buildWriteup(db, sid).markdown;
    expect(md).toContain('**模型建议**（不是我说过的话）');
    const mine = md.indexOf('我当时的回答');
    const theirs = md.indexOf('模型建议');
    expect(mine).toBeLessThan(theirs); // 我的原话在前，建议在后，永不混排
  });

  it('自评判定照抄，稿子里不出现任何模型给的分', () => {
    const { sid } = seedSession();
    const md = buildWriteup(db, sid).markdown;
    expect(md).toContain('答得不踏实');
    expect(md).toContain('没答上来');
  });

  it('含 private 内容时给出不要外发的警告', () => {
    const { sid } = seedSession();
    const w = buildWriteup(db, sid);
    expect(w.maxVisibility).toBe('private');
    expect(w.markdown).toMatch(/不要直接发/);
  });

  it('可公开版本整轮挡掉非 public，并报出挡了几轮', () => {
    const { sid } = seedSession();
    const w = buildWriteup(db, sid, { publicOnly: true });
    expect(w.included).toBe(1);
    expect(w.excluded).toBe(1);
    // 挡掉就是一个字都不能漏
    expect(w.markdown).not.toContain('库存扣减');
    expect(w.markdown).not.toContain('乐观锁');
    expect(w.markdown).not.toContain('deduct.go');
    // 但要说明白挡了多少，否则你会以为那就是全部
    expect(w.markdown).toContain('挡下 1 轮');
    expect(w.markdown).toContain('MVCC');
  });

  it('全是私有内容时，可公开版本是空的而不是假装有东西', () => {
    const sid = startSession(db, { kind: 'real', label: '全私有' });
    seedClaim('c9');
    const t = addTurn(db, { sessionId: sid, question: '内部架构怎么分层', claimId: 'c9' });
    recordAnswer(db, { turnId: t, answer: '三层', verdict: 'solid' });
    const w = buildWriteup(db, sid, { publicOnly: true });
    expect(w.included).toBe(0);
    expect(w.markdown).toContain('没有可写进来的内容');
  });

  it('真实面试答砸引发的账本改动写进稿子 —— 那是这一场真正的产出', () => {
    const { sid } = seedSession();
    const md = buildWriteup(db, sid).markdown;
    expect(md).toContain('这场改动了账本');
    expect(md).toContain('verification_status');
  });

  it('旧的纯文本 model_feedback 不会让渲染炸掉', () => {
    const { sid, t1 } = seedSession();
    db.prepare('UPDATE interview_turns SET model_feedback = ? WHERE id = ?').run('随手写的一段话', t1);
    expect(buildWriteup(db, sid).markdown).toContain('随手写的一段话');
  });

  it('落盘到 out/interviews，文件名保留中文', () => {
    const { sid } = seedSession();
    const r = saveWriteup(db, sid);
    expect(fs.existsSync(r.file)).toBe(true);
    expect(path.basename(r.file)).toContain('某某科技');
    expect(fs.readFileSync(r.file, 'utf8')).toContain('后端一面');
  });

  it('可公开版本存成另一个文件，不覆盖原稿', () => {
    const { sid } = seedSession();
    const full = saveWriteup(db, sid);
    const pub = saveWriteup(db, sid, { publicOnly: true });
    expect(pub.file).not.toBe(full.file);
    expect(fs.readFileSync(full.file, 'utf8')).toContain('库存扣减');
    expect(fs.readFileSync(pub.file, 'utf8')).not.toContain('库存扣减');
  });

  it('文件名里的路径分隔符被清掉 —— 公司名里出现 / 不该写到别处去', () => {
    const sid = startSession(db, { kind: 'mock', label: 'A/B 公司 · 一面' });
    const r = saveWriteup(db, sid);
    expect(path.basename(r.file)).not.toContain('/');
    expect(path.dirname(r.file).endsWith(path.join('out', 'interviews'))).toBe(true);
  });
});
