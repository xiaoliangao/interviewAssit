import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  NoBaseQuestions,
  PrivacyBlocked,
  acceptProposal,
  addQuestion,
  dueToday,
  expandQuestions,
  openDb,
  type Db,
} from '../packages/core/src/index.js';
import { seedClaimFile, seedProfileFile } from './helpers.js';

/**
 * 按招聘类型 + 难度扩展题库（drill/expand.ts）。
 *
 * 这一组盯着两件事：
 *
 *   1. 产出是提案，不是入库。库里每道题都必须有来源，而模型生成的题
 *      来源就是模型 —— 让它自己写进去等于凭空造一个来源出来。
 *   2. 模型只能从已有的题往下长。指不回任何一道基础题的产出直接丢掉，
 *      口径和代码地图的校验器一样。
 */

let dir: string;
let db: Db;

/** 假模型：按脚本返回文本，一次网络都不打 */
function modelSaying(text: string) {
  const spec = { id: 'local:fake', kind: 'local' as const, max_visibility: 'nda' as const, model: 'm' };
  const provider = {
    spec,
    isAvailable: () => true,
    async complete() { return { text }; },
  };
  return {
    registry: new Map([['local:fake', provider]]),
    routes: { question_answer: { provider: 'local:fake', fallback: [] } },
    availability: () => true,
  };
}

/** 只有云端接入点时用它，验私有载荷发不出去 */
function cloudOnly() {
  const spec = { id: 'api:fake', kind: 'api' as const, max_visibility: 'public' as const, model: 'm' };
  return {
    registry: new Map([['api:fake', {
      spec,
      isAvailable: () => true,
      async complete() { throw new Error('不该被调用到'); },
    }]]),
    routes: { question_answer: { provider: 'api:fake', fallback: [] } },
    availability: () => true,
  };
}

const seedQuestion = (content: string, over: Record<string, unknown> = {}) =>
  addQuestion(db, {
    content, topic: 'MySQL', sourceType: 'real_interview',
    sourceRef: '2026-09-01 某某科技一面', ...over,
  });

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'assit-exp-'));
  process.env.ASSIT_DATA_DIR = dir;
  db = openDb();
  seedProfileFile(dir);
});
afterEach(() => {
  db.close();
  delete process.env.ASSIT_DATA_DIR;
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('扩展从已有的题往下长', () => {
  it('题库是空的时候说清楚为什么不能凭空生成', () => {
    // 凭空生成一套题库，你没法判断它会不会真被问到 ——
    // 那种题进了库只会稀释真题
    return expect(
      expandQuestions(db, { seeking: '社招', difficulty: 'hard', model: modelSaying('') as never }),
    ).rejects.toThrow(NoBaseQuestions);
  });

  it('产出指回基础题，并带上「这一档为什么这么问」', async () => {
    seedQuestion('讲一下 MySQL 的索引');
    const r = await expandQuestions(db, {
      seeking: '社招', difficulty: 'hard',
      model: modelSaying(
        'FROM 1 | 你们线上那张大表为什么选这个索引，换成联合索引会怎样 | 社招假定你有线上经验，会追问取舍',
      ) as never,
    });

    expect(r.proposals.length).toBe(1);
    expect(r.proposals[0]!.fromContent).toBe('讲一下 MySQL 的索引');
    expect(r.proposals[0]!.rationale).toContain('追问');
    expect(r.basedOn.length).toBe(1);
  });

  it('指不回任何基础题的产出直接丢掉，并说明丢了什么', async () => {
    // 指向一道不存在的基础题 = 它其实是凭空造的
    seedQuestion('讲一下 MySQL 的索引');
    const r = await expandQuestions(db, {
      seeking: '社招', difficulty: 'hard',
      model: modelSaying(
        [
          'FROM 1 | 联合索引的最左前缀在什么时候失效 | 进阶追问',
          'FROM 9 | 讲一下 Kubernetes 的调度器 | 凭空造的',
          '这里随便说了一句不是题的话，长度也够',
        ].join('\n'),
      ) as never,
    });

    expect(r.proposals.length).toBe(1);
    expect(r.dropped.length).toBe(2);
    expect(r.dropped.map((d) => d.reason).join(' ')).toContain('不存在的基础题');
    expect(r.dropped.map((d) => d.reason).join(' ')).toContain('格式');
  });

  it('和库里已有的题重了会标出来，但仍然给你看', async () => {
    seedQuestion('讲一下 MySQL 的索引');
    const r = await expandQuestions(db, {
      seeking: '校招', difficulty: 'medium',
      model: modelSaying('FROM 1 | 讲一下 MySQL 的索引？ | 同一道题，只是多了个问号') as never,
    });
    expect(r.proposals[0]!.duplicate).toBe(true);
  });

  it('产出数量守住上限 —— 一次给二十道没人会逐条看', async () => {
    seedQuestion('讲一下 MySQL 的索引');
    const many = Array.from({ length: 12 }, (_, i) => `FROM 1 | 第 ${i} 个追问是什么 | 理由`).join('\n');
    const r = await expandQuestions(db, {
      seeking: '社招', difficulty: 'hard', max: 3, model: modelSaying(many) as never,
    });
    expect(r.proposals.length).toBe(3);
  });
});

describe('提案不入库，收进去要人点一下', () => {
  it('生成完题库里一道新题都没多', async () => {
    seedQuestion('讲一下 MySQL 的索引');
    const before = (db.prepare('SELECT COUNT(*) c FROM questions').get() as { c: number }).c;

    await expandQuestions(db, {
      seeking: '社招', difficulty: 'hard',
      model: modelSaying('FROM 1 | 一道新题，还没人确认过 | 理由') as never,
    });

    expect((db.prepare('SELECT COUNT(*) c FROM questions').get() as { c: number }).c).toBe(before);
  });

  it('收进去之后，来源记着它是怎么来的、以及是你确认的', async () => {
    const base = seedQuestion('讲一下 MySQL 的索引');
    const r = await acceptProposal(db, {
      content: '你们线上那张大表为什么选这个索引',
      fromId: base.id, seeking: '社招', difficulty: 'hard',
    });

    const q = db.prepare('SELECT * FROM questions WHERE id = ?').get(r.id) as Record<string, unknown>;
    expect(q.source_ref as string).toContain('模型扩展自');
    expect(q.source_ref as string).toContain('社招');
    expect(q.source_ref as string).toContain('我已确认');
    expect(q.derived_from).toBe(base.id);
    expect(q.difficulty).toBe('hard');
    // 没被任何一场真实面试验证过，可信度恒为 unverified
    expect(q.credibility).toBe('unverified');
    // 只在生成它的那一档出现
    expect(JSON.parse(q.applies_to as string)).toEqual(['社招']);
  });

  it('收进去的题只在对应档位的复习队列里出现', async () => {
    const base = seedQuestion('讲一下 MySQL 的索引', { appliesTo: ['社招'] });
    await acceptProposal(db, {
      content: '大表为什么选这个索引', fromId: base.id, seeking: '社招', difficulty: 'hard',
    });
    expect(dueToday(db, 20, new Date(), '社招').length).toBe(2);
    expect(dueToday(db, 20, new Date(), '实习').length).toBe(0);
  });

  it('基础题不在库里的提案收不进去 —— 它没有来处', () => {
    expect(() =>
      acceptProposal(db, { content: 'x', fromId: '不存在', seeking: '社招', difficulty: 'hard' }),
    ).toThrow(NoBaseQuestions);
  });
});

describe('敏感级跟着基础题走', () => {
  it('基础题挂着私有主张时，载荷不走云端', async () => {
    // 一道挂着 private 主张的题，题面里可能就带着内部系统名
    seedClaimFile(db, dir, { id: 'claim-proj-001', visibility: 'private' });
    seedQuestion('你们那个内部调度平台怎么分片', { claimId: 'claim-proj-001' });

    await expect(
      expandQuestions(db, {
        seeking: '社招', difficulty: 'hard', model: cloudOnly() as never,
      }),
    ).rejects.toBeInstanceOf(PrivacyBlocked);
  });

  it('都是公开的八股题时，走得通并标明敏感级', async () => {
    seedQuestion('讲一下 MySQL 的索引');
    const r = await expandQuestions(db, {
      seeking: '校招', difficulty: 'easy',
      model: modelSaying('FROM 1 | 索引为什么能加快查询 | 校招问基础') as never,
    });
    expect(r.visibility).toBe('public');
    expect(r.provider).toBe('local:fake');
  });
});
