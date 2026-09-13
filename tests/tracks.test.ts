import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  TRACKS,
  addExerciseToLibrary,
  addPointToLibrary,
  openDb,
  practiceQueue,
  recordAttempt,
  trackBoard,
  trackProgress,
  tracksFor,
  type Db,
} from '@assit/core';

let dir: string;
let db: Db;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'assit-track-'));
  process.env.ASSIT_DATA_DIR = dir;
  db = openDb();
});
afterEach(() => {
  db.close();
  delete process.env.ASSIT_DATA_DIR;
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('路线数据本身要站得住', () => {
  it('id 唯一，段 id 唯一，练习 id 全局唯一', () => {
    const ids = TRACKS.map((t) => t.id);
    expect(new Set(ids).size).toBe(ids.length);
    const exIds: string[] = [];
    for (const t of TRACKS) {
      const stageIds = t.stages.map((s) => s.id);
      expect(new Set(stageIds).size, t.id).toBe(stageIds.length);
      for (const s of t.stages) exIds.push(...s.exercises.map((e) => e.id));
    }
    // 练习 id 进 source_ref，重了就会张冠李戴
    expect(new Set(exIds).size).toBe(exIds.length);
  });

  it('每一段都有要点、阅读和至少一条练习', () => {
    for (const t of TRACKS) {
      for (const s of t.stages) {
        expect(s.points.length, `${t.id}/${s.id}`).toBeGreaterThan(2);
        expect(s.reading.length, `${t.id}/${s.id}`).toBeGreaterThan(0);
        expect(s.exercises.length, `${t.id}/${s.id}`).toBeGreaterThan(0);
      }
    }
  });

  it('**每条练习都带追问** —— 练习的目的不是写出来，是答得上', () => {
    for (const t of TRACKS) {
      for (const s of t.stages) {
        for (const e of s.exercises) {
          expect(e.checks.length, `${t.id}/${e.id}`).toBeGreaterThan(1);
          expect(e.task.length).toBeGreaterThan(10);
        }
      }
    }
  });

  it('推荐阅读全是 https 链接，**没有把别人的正文抄进来**', () => {
    // 这些站的内容都有版权（多数写明非商业 / 禁止转载）。
    // 这条测试锁的是「只存指针」这个边界。
    for (const t of TRACKS) {
      for (const s of t.stages) {
        for (const r of s.reading) {
          expect(r.url.startsWith('https://'), `${t.id} ${r.title}`).toBe(true);
          expect(r.site.length).toBeGreaterThan(0);
        }
      }
    }
  });

  it('每段的 topic 唯一 —— 它是路线和题库对上的那个字符串', () => {
    const topics = TRACKS.flatMap((t) => t.stages.map((s) => s.topic));
    expect(new Set(topics).size).toBe(topics.length);
  });
});

describe('按技术栈排序，但不隐藏', () => {
  it('勾过的排前面', () => {
    expect(tracksFor(['java', 'mysql'])[0]!.id).toBe('java');
    expect(tracksFor(['redis'])[0]!.id).toBe('redis');
  });

  it('**没勾的照样列出来**', () => {
    // 「我该不该学 Go」本身常常就是你打开这一页的原因
    const ids = tracksFor(['python']).map((t) => t.id);
    expect(ids).toContain('go');
    expect(ids.length).toBe(TRACKS.length);
  });

  it('一个都没勾时顺序稳定，不报错', () => {
    expect(tracksFor([]).length).toBe(TRACKS.length);
  });
});

describe('加进题库', () => {
  it('练习进库是 coding，来源指回路线', () => {
    const r = addExerciseToLibrary(db, 'go', 'go-concurrency', 'go-conc-1');
    expect(r.created).toBe(true);
    const q = db.prepare('SELECT * FROM questions WHERE id=?').get(r.id) as any;
    expect(q.kind).toBe('coding');
    expect(q.topic).toBe('Go · 并发');
    expect(q.source_ref).toBe('track:go/go-concurrency#go-conc-1');
    // 不是面经真题，可信度不能是 verified
    expect(q.credibility).toBe('unverified');
    // 追问写进标准答案 —— 没有它这道练习做完就散了
    expect(q.answer_standard).toContain('做完要能答上来');
    expect(q.answer_standard).toContain('channel 由谁关闭');
  });

  it('要点进库是 concept，而且**标明它只是提纲条目**', () => {
    const r = addPointToLibrary(db, 'redis', 'redis-cache', 0);
    const q = db.prepare('SELECT * FROM questions WHERE id=?').get(r.id) as any;
    expect(q.kind).toBe('concept');
    expect(q.credibility).toBe('unverified');
    expect(q.source_ref).toMatch(/^track:redis\/redis-cache#p0$/);
  });

  it('加第二次不会重复入库', () => {
    addExerciseToLibrary(db, 'go', 'go-concurrency', 'go-conc-1');
    const again = addExerciseToLibrary(db, 'go', 'go-concurrency', 'go-conc-1');
    expect(again.created).toBe(false);
    expect((db.prepare('SELECT COUNT(*) n FROM questions').get() as any).n).toBe(1);
  });

  it('不存在的路线 / 段 / 练习都报错，不静默跳过', () => {
    expect(() => addExerciseToLibrary(db, 'rust', 'x', 'y')).toThrow(/没有这条路线/);
    expect(() => addExerciseToLibrary(db, 'go', 'nope', 'y')).toThrow(/没有这一段/);
    expect(() => addExerciseToLibrary(db, 'go', 'go-concurrency', 'nope')).toThrow(/没有练习/);
    expect(() => addPointToLibrary(db, 'go', 'go-concurrency', 99)).toThrow(/第 99 个/);
  });
});

describe('进度：空的那一段要看得见', () => {
  it('一道题都没有时 inLibrary 是 0，段照样列出来', () => {
    const p = trackProgress(db, 'go');
    expect(p.stages.length).toBeGreaterThan(3);
    expect(p.stages.every((s) => s.inLibrary === 0)).toBe(true);
    expect(p.inLibrary).toBe(0);
  });

  it('加过的练习会被标成已加入', () => {
    addExerciseToLibrary(db, 'go', 'go-concurrency', 'go-conc-1');
    const st = trackProgress(db, 'go').stages.find((s) => s.stageId === 'go-concurrency')!;
    expect(st.inLibrary).toBe(1);
    expect(st.coding).toBe(1);
    expect(st.addedExercises).toEqual(['go-conc-1']);
  });

  it('答砸了会显示在 weak 上', () => {
    const r = addExerciseToLibrary(db, 'go', 'go-concurrency', 'go-conc-1');
    recordAttempt(db, { questionId: r.id, grade: 2, note: '写挂了' });
    const st = trackProgress(db, 'go').stages.find((s) => s.stageId === 'go-concurrency')!;
    expect(st.weak).toBe(1);
  });

  it('trackBoard 一次给全，勾过的排前面', () => {
    const board = trackBoard(db, ['java']);
    expect(board[0]!.id).toBe('java');
    expect(board[0]!.mine).toBe(true);
    expect(board[0]!.stages[0]!.pointList.length).toBeGreaterThan(0);
    expect(board[0]!.stages[0]!.reading.length).toBeGreaterThan(0);
  });
});

describe('代码练习进得了练习队列', () => {
  it('按 topic 能把这一段挑出来练', () => {
    addExerciseToLibrary(db, 'mysql', 'db-index', 'db-idx-1');
    addExerciseToLibrary(db, 'mysql', 'db-txn', 'db-txn-1');
    const q = practiceQueue(db, { kind: 'coding', topic: 'MySQL · 索引' });
    expect(q).toHaveLength(1);
    expect(q[0]!.content).toContain('联合索引');
    expect(q[0]!.difficulty).toBe('medium');
  });

  it('coding 和八股 / 算法互不串台', () => {
    addPointToLibrary(db, 'go', 'go-basics', 0);
    addExerciseToLibrary(db, 'go', 'go-basics', 'go-basics-1');
    expect(practiceQueue(db, { kind: 'coding' })).toHaveLength(1);
    expect(practiceQueue(db, { kind: 'concept' })).toHaveLength(1);
    expect(practiceQueue(db, { kind: 'algorithm' })).toHaveLength(0);
  });
});
