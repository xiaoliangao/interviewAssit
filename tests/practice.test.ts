import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  SYLLABUS,
  addQuestion,
  attemptHistory,
  openDb,
  practiceBoard,
  practiceQueue,
  recordAttempt,
  syllabusFor,
  topicOf,
  type Db,
} from '@assit/core';

let dir: string;
let db: Db;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'assit-practice-'));
  process.env.ASSIT_DATA_DIR = dir;
  db = openDb();
});
afterEach(() => {
  db.close();
  delete process.env.ASSIT_DATA_DIR;
  fs.rmSync(dir, { recursive: true, force: true });
});

const add = (over: Partial<Parameters<typeof addQuestion>[1]> = {}) =>
  addQuestion(db, {
    content: `题目 ${Math.random()}`,
    sourceType: 'manual',
    sourceRef: '2026-09-12 某某一面',
    ...over,
  });

describe('大纲', () => {
  it('八股和算法是两份，不混在一起', () => {
    expect(syllabusFor('concept').length).toBeGreaterThan(5);
    expect(syllabusFor('algorithm').length).toBeGreaterThan(5);
    expect(syllabusFor('concept').every((t) => t.kind === 'concept')).toBe(true);
  });

  it('每条都有考点 —— 空条目在界面上等于一句废话', () => {
    for (const t of SYLLABUS) expect(t.points.length).toBeGreaterThan(0);
  });

  it('按职能族过滤，通用条目对谁都留着', () => {
    const fe = syllabusFor('concept', ['frontend']).map((t) => t.topic);
    expect(fe).toContain('JavaScript 基础');
    expect(fe).toContain('计算机网络'); // roles 为空 = 所有技术岗
    expect(fe).not.toContain('Redis');
  });
});

describe('题库和大纲怎么对上', () => {
  it('人手填的 topic 认关键词包含，否则覆盖度永远是 0', () => {
    expect(topicOf('MySQL索引', 'concept')).toBe('MySQL');
    expect(topicOf('mysql', 'concept')).toBe('MySQL');
    expect(topicOf('JVM 调优', 'concept')).toBe('Java 与 JVM');
    expect(topicOf('动态规划/背包', 'algorithm')).toBe('动态规划');
  });

  it('单字条目只认全等 —— 「图片上传」不该被算进图论', () => {
    expect(topicOf('图', 'algorithm')).toBe('图');
    expect(topicOf('图片上传优化', 'algorithm')).toBeNull();
  });

  it('对不上的进「提纲外」，而不是消失', () => {
    add({ topic: '公司内部消息网关', kind: 'concept' });
    const b = practiceBoard(db, 'concept');
    expect(b.offSyllabus.map((t) => t.topic)).toContain('公司内部消息网关');
    expect(b.total).toBe(1);
  });
});

describe('覆盖看板', () => {
  it('库空时唯一有信息量的数字是「几块还一道题都没有」', () => {
    const b = practiceBoard(db, 'concept');
    expect(b.total).toBe(0);
    expect(b.emptyTopics).toBe(b.topics.length);
    expect(b.topics.every((t) => t.total === 0)).toBe(true);
  });

  it('真题单独计数 —— 这一块被真的考过几次', () => {
    add({ topic: 'Redis', kind: 'concept', sourceType: 'real_interview', sourceRef: '2026-09-01 腾讯一面' });
    add({ topic: 'Redis 缓存', kind: 'concept' });
    const redis = practiceBoard(db, 'concept').topics.find((t) => t.topic === 'Redis')!;
    expect(redis.total).toBe(2);
    expect(redis.real).toBe(1);
  });

  it('八股的看板不会把算法题算进来', () => {
    add({ topic: '动态规划', kind: 'algorithm' });
    expect(practiceBoard(db, 'concept').total).toBe(0);
    expect(practiceBoard(db, 'algorithm').total).toBe(1);
  });
});

describe('练习队列', () => {
  it('按大纲条目挑题，包含关键词匹配到的', () => {
    add({ topic: 'MySQL 索引', kind: 'concept' });
    add({ topic: 'Redis', kind: 'concept' });
    const q = practiceQueue(db, { kind: 'concept', topic: 'MySQL' });
    expect(q).toHaveLength(1);
    expect(q[0]!.topic).toBe('MySQL 索引');
  });

  it('到期的排前面，同为到期时真题优先', () => {
    const normal = add({ topic: '动态规划', kind: 'algorithm' });
    const real = add({
      topic: '动态规划',
      kind: 'algorithm',
      sourceType: 'real_interview',
      sourceRef: '2026-09-01 字节二面',
    });
    const q = practiceQueue(db, { kind: 'algorithm' });
    expect(q[0]!.id).toBe(real.id);
    expect(q[1]!.id).toBe(normal.id);
  });

  it('没到期的也能练 —— 这正是「练习」和「复习」的区别', () => {
    const q1 = add({ topic: '二分查找', kind: 'algorithm' });
    recordAttempt(db, { questionId: q1.id, grade: 5 });
    // 已经答对一次，下次复习在明天。复习清单里没有它，练习队列里有。
    const q = practiceQueue(db, { kind: 'algorithm' });
    expect(q).toHaveLength(1);
    expect(q[0]!.due).toBe(false);
  });

  it('只练没答上来过的', () => {
    const a = add({ topic: '图', kind: 'algorithm' });
    const b = add({ topic: '图', kind: 'algorithm' });
    recordAttempt(db, { questionId: a.id, grade: 1 });
    recordAttempt(db, { questionId: b.id, grade: 5 });
    const q = practiceQueue(db, { kind: 'algorithm', weakOnly: true });
    expect(q.map((x) => x.id)).toEqual([a.id]);
  });

  it('难度筛选只对算法题有意义，但不拦着你用', () => {
    add({ topic: '动态规划', kind: 'algorithm', difficulty: 'hard' });
    add({ topic: '动态规划', kind: 'algorithm', difficulty: 'easy' });
    expect(practiceQueue(db, { kind: 'algorithm', difficulty: 'hard' })).toHaveLength(1);
  });
});

describe('提前练对了不算数，提前练错了算数', () => {
  it('到期时练，正常计入复习计划', () => {
    const q = add({ topic: 'MySQL', kind: 'concept' });
    const r = recordAttempt(db, { questionId: q.id, grade: 5 });
    expect(r.counted).toBe(true);
    expect(r.dueInDays).toBe(1);
  });

  it('没到期却答对了，不延长间隔 —— 刚看过就答得出不算记住', () => {
    const q = add({ topic: 'MySQL', kind: 'concept' });
    recordAttempt(db, { questionId: q.id, grade: 5 });
    const before = db.prepare('SELECT * FROM reviews WHERE question_id = ?').get(q.id) as any;

    const again = recordAttempt(db, { questionId: q.id, grade: 5 });
    expect(again.counted).toBe(false);
    const after = db.prepare('SELECT * FROM reviews WHERE question_id = ?').get(q.id) as any;
    expect(after.next_review_at).toBe(before.next_review_at);
    expect(after.repetitions).toBe(before.repetitions);
  });

  it('没到期但没答上来，立刻拉回复习计划', () => {
    const q = add({ topic: 'MySQL', kind: 'concept' });
    recordAttempt(db, { questionId: q.id, grade: 5 });
    const r = recordAttempt(db, { questionId: q.id, grade: 1 });
    expect(r.counted).toBe(true);
    expect(r.reason).toMatch(/复习时间已提前/);
    const after = db.prepare('SELECT repetitions FROM reviews WHERE question_id = ?').get(q.id) as any;
    expect(after.repetitions).toBe(0);
  });

  it('不计入的那次照样留在历史里 —— 历史是完整的', () => {
    const q = add({ topic: 'MySQL', kind: 'concept' });
    recordAttempt(db, { questionId: q.id, grade: 5 });
    recordAttempt(db, { questionId: q.id, grade: 4, note: '想了半天' });
    const h = attemptHistory(db, q.id);
    expect(h).toHaveLength(2);
    expect(h.filter((a) => a.counted)).toHaveLength(1);
    expect(h[0]!.note).toBe('想了半天');
  });

  it('算法题记用时，八股题不记', () => {
    const q = add({ topic: '动态规划', kind: 'algorithm' });
    recordAttempt(db, { questionId: q.id, grade: 3, seconds: 1260 });
    expect(attemptHistory(db, q.id)[0]!.seconds).toBe(1260);
  });

  it('没有复习记录的题直接报错，不静默建一条', () => {
    expect(() => recordAttempt(db, { questionId: 'q_nope', grade: 5 })).toThrow(/没有复习记录/);
  });
});
