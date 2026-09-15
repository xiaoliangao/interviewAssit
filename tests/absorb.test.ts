import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  AlreadyAbsorbed,
  absorbSession,
  absorbTurn,
  absorbedIn,
  addTurn,
  dueToday,
  openDb,
  recordAnswer,
  startSession,
  type Db,
} from '../packages/core/src/index.js';
import { seedClaimFile, seedProfileFile } from './helpers.js';

/**
 * 面经 → 练习：把一场面试里的题吸收进复习库。
 *
 * 这条路以前不存在 —— `interview/` 里一次 addQuestion 都没有。
 * 你面完一场、逐题记下来、自评过一遍，那些题就停在那场面试里，
 * 进不了复习队列。而那恰恰是最该复习的一批：有人真的拿它筛过你。
 */

let dir: string;
let db: Db;

function realSession(label = '某某科技一面'): string {
  return startSession(db, { kind: 'real', label });
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'assit-ab-'));
  process.env.ASSIT_DATA_DIR = dir;
  db = openDb();
  seedProfileFile(dir);
  seedClaimFile(db, dir, { id: 'claim-proj-001' });
});
afterEach(() => {
  db.close();
  delete process.env.ASSIT_DATA_DIR;
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('真实面试的题吸收进来就是已核实', () => {
  it('来源写清哪一场哪一题，可信度直接是已核实', () => {
    // 它的证据就是你坐在那儿被问过。这是库里唯一一种不需要再核实的来源
    const sid = realSession();
    const t = addTurn(db, { sessionId: sid, question: '讲一下 MySQL 的间隙锁' });
    const r = absorbTurn(db, t);

    const q = db.prepare('SELECT * FROM questions WHERE id = ?').get(r.id) as Record<string, unknown>;
    expect(q.source_type).toBe('real_interview');
    expect(q.credibility).toBe('verified');
    expect(q.source_ref as string).toContain('某某科技一面');
    expect(q.source_ref as string).toContain('第 1 题');
    expect(q.from_turn_id).toBe(t);
  });

  it('带上我当时的答法', () => {
    // 三个月后复习到这道题，「我上次怎么答的」比标准答案更该先看一眼
    const sid = realSession();
    const t = addTurn(db, { sessionId: sid, question: '讲一下间隙锁' });
    recordAnswer(db, { turnId: t, answer: '只记得和 RR 隔离级别有关', verdict: 'shaky' });
    absorbTurn(db, t);

    const q = db.prepare("SELECT answer_mine FROM questions WHERE from_turn_id = ?").get(t) as
      { answer_mine: string };
    expect(q.answer_mine).toContain('RR 隔离级别');
  });

  it('挂着的主张跟着过来', () => {
    const sid = realSession();
    const t = addTurn(db, { sessionId: sid, question: '这个项目你具体做了什么', claimId: 'claim-proj-001' });
    absorbTurn(db, t);
    const q = db.prepare('SELECT claim_id FROM questions WHERE from_turn_id = ?').get(t) as
      { claim_id: string };
    expect(q.claim_id).toBe('claim-proj-001');
  });

  it('模拟和自测降到未核实 —— 那些题是你自己出的', () => {
    const sid = startSession(db, { kind: 'mock', label: '自己模拟的一场' });
    const t = addTurn(db, { sessionId: sid, question: '模拟里问的一道题' });
    absorbTurn(db, t);
    const q = db.prepare('SELECT credibility, source_type FROM questions WHERE from_turn_id = ?').get(t) as
      { credibility: string; source_type: string };
    expect(q.credibility).toBe('unverified');
    expect(q.source_type).toBe('manual');
  });

  it('吸收完就进了复习队列', () => {
    const sid = realSession();
    const t = addTurn(db, { sessionId: sid, question: '讲一下 MySQL 的间隙锁' });
    expect(dueToday(db).length).toBe(0);
    absorbTurn(db, t);
    expect(dueToday(db).map((q) => q.content)).toContain('讲一下 MySQL 的间隙锁');
  });

  it('顺手写的标准解答会落进去，不写也行', () => {
    const sid = realSession();
    const a = addTurn(db, { sessionId: sid, question: '第一道题问什么' });
    const b = addTurn(db, { sessionId: sid, question: '第二道题问什么' });
    absorbTurn(db, a, { answerStandard: '要点一、要点二' });
    absorbTurn(db, b);

    const qa = db.prepare('SELECT answer_standard FROM questions WHERE from_turn_id = ?').get(a) as
      { answer_standard: string | null };
    const qb = db.prepare('SELECT answer_standard FROM questions WHERE from_turn_id = ?').get(b) as
      { answer_standard: string | null };
    expect(qa.answer_standard).toBe('要点一、要点二');
    expect(qb.answer_standard).toBeNull();
  });
});

describe('一轮最多吸收一次', () => {
  it('重复吸收报错，而不是长出两道一样的题', () => {
    // 内容去重能挡住大部分，但你要是改过措辞它就挡不住了
    const sid = realSession();
    const t = addTurn(db, { sessionId: sid, question: '讲一下间隙锁' });
    absorbTurn(db, t);
    expect(() => absorbTurn(db, t)).toThrow(AlreadyAbsorbed);
    expect((db.prepare('SELECT COUNT(*) c FROM questions').get() as { c: number }).c).toBe(1);
  });

  it('界面能查到哪几轮已经吸收过', () => {
    const sid = realSession();
    const a = addTurn(db, { sessionId: sid, question: '第一道题问什么' });
    addTurn(db, { sessionId: sid, question: '第二道题问什么' });
    absorbTurn(db, a);

    const state = absorbedIn(db, sid);
    expect(state.length).toBe(2);
    expect(state[0]!.questionId).toBeTruthy();
    expect(state[1]!.questionId).toBeNull();
  });
});

describe('整场一次收进去', () => {
  it('逐轮吸收，已经收过的跳过而不是报错', () => {
    const sid = realSession();
    const a = addTurn(db, { sessionId: sid, question: '第一道题问什么' });
    addTurn(db, { sessionId: sid, question: '第二道题问什么' });
    absorbTurn(db, a);

    const r = absorbSession(db, sid);
    expect(r.absorbed.length).toBe(1);
    expect(r.skipped.length).toBe(1);
    expect(r.skipped[0]!.why).toContain('已经吸收过');
  });

  it('题面太短的跳过，并说清为什么', () => {
    // 一道你连题面都没记全的题进了库，复习时只会浪费一次翻牌
    const sid = realSession();
    addTurn(db, { sessionId: sid, question: '嗯' });
    addTurn(db, { sessionId: sid, question: '正经记下来的一道题' });

    const r = absorbSession(db, sid);
    expect(r.absorbed.length).toBe(1);
    expect(r.skipped[0]!.why).toContain('太短');
  });

  it('一道题都没记时直接说，而不是静默返回空', () => {
    const sid = realSession();
    expect(() => absorbSession(db, sid)).toThrow(/还没记任何题/);
  });
});

describe('吸收不改面经本身', () => {
  it('那一轮的自评和答案原样留着', () => {
    // 面经记的是「那场发生了什么」，练习记的是「我还要不要再练」。
    // 吸收是复制一份过去，不是把它搬走
    const sid = realSession();
    const t = addTurn(db, { sessionId: sid, question: '讲一下间隙锁' });
    recordAnswer(db, { turnId: t, answer: '答得不好', verdict: 'failed' });
    const before = db.prepare('SELECT * FROM interview_turns WHERE id = ?').get(t);

    absorbTurn(db, t);
    expect(db.prepare('SELECT * FROM interview_turns WHERE id = ?').get(t)).toEqual(before);
  });
});
