import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Rubric } from '@assit/contract';
import {
  SEEKING_EASE,
  addQuestion,
  dueToday,
  gradeQuestion,
  initialState,
  nextReview,
  openDb,
  scoreJob,
  weightsFor,
  type Db,
} from '../packages/core/src/index.js';

/**
 * 实习 / 校招 / 社招 三档口径。
 *
 * 在这之前三档只差两件事：工作年限不参与打分，以及招聘类型对不上会沉底。
 * 权重、题库、复习节奏全都共用一套 —— 于是实习和校招实际上是
 * 「社招口径减掉年限」，那 15 分按比例摊给了其余维度，
 * 而不是分给在那一档真正更该看的地方。
 */

let dir: string;
let db: Db;

function rubricOf(seeking: string, tiered = true) {
  return Rubric.parse({
    profile: { seeking, stack: ['go'], cities: ['杭州'] },
    weights: { core_stack: 40, experience: 15, salary: 15, location: 10, schedule: 10, company: 10 },
    ...(tiered
      ? {
          weights_by_seeking: {
            实习: { core_stack: 25, experience: 0, salary: 10, location: 25, schedule: 25, company: 15, education: 20 },
            校招: { core_stack: 35, experience: 0, salary: 20, location: 15, schedule: 10, company: 20, education: 25 },
          },
        }
      : {}),
  });
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'assit-tier-'));
  process.env.ASSIT_DATA_DIR = dir;
  db = openDb();
});
afterEach(() => {
  db.close();
  delete process.env.ASSIT_DATA_DIR;
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('权重按招聘类型分档', () => {
  it('写了哪一档就用哪一档', () => {
    const w = weightsFor(rubricOf('实习'));
    expect(w.seeking).toBe('实习');
    expect(w.tiered).toBe(true);
    // 实习最在意的是「会不会耽误上课」，不是技术栈深度
    expect(w.weights.location).toBe(25);
    expect(w.weights.schedule).toBe(25);
    expect(w.weights.core_stack).toBe(25);
  });

  it('没写的那一档沿用扁平 weights，不会静默换成内置值', () => {
    // 你写在 weights 里的数字是你自己的判断，
    // 程序不该在你选了某个档之后悄悄换掉它
    const w = weightsFor(rubricOf('社招'));
    expect(w.tiered).toBe(false);
    expect(w.weights.core_stack).toBe(40);
    expect(w.weights.location).toBe(10);
  });

  it('整个 weights_by_seeking 都没写时，三档共用一套 —— 和以前的行为一样', () => {
    for (const s of ['实习', '校招', '社招']) {
      const w = weightsFor(rubricOf(s, false));
      expect(w.tiered).toBe(false);
      expect(w.weights.core_stack).toBe(40);
    }
  });

  const scoreWith = (seeking: string, city: string) =>
    scoreJob({
      rubric: rubricOf(seeking),
      rubricVersion: 'rv',
      profileVersion: 'pv',
      jdText: '招后端开发，要求精通 Go。地点北京，大小周。',
      attrs: {
        tech_stack: { value: ['go'], confidence: 'explicit_jd', source: '精通 Go' },
        work_schedule: { value: '大小周', confidence: 'explicit_jd', source: '大小周' },
      } as never,
      city,
      salary: { min: null, max: null, months: null, monthsConfidence: 'unknown', raw: '' },
      outsourcingLikelihood: null,
    });

  it('打分结果里记着用了哪一档 —— 否则分数变了没地方解释', () => {
    // 同一个岗位在实习档和社招档下分数不同是对的，
    // 但看到分数的人得知道这是为什么
    const t = scoreWith('实习', '杭州');
    expect(t.seeking).toBe('实习');
    expect(t.tiered_weights).toBe(true);
    // 年限在实习档下本来就不参与打分
    expect(t.na_dims).toContain('experience');
  });

  it('同一个岗位换一档，分数会不一样', () => {
    // 城市不匹配 + 作息不好：这两维在实习档下合计 50 分权重，社招档下只有 20
    const intern = scoreWith('实习', '北京');
    const senior = scoreWith('社招', '北京');
    expect(Number.isFinite(intern.final_score)).toBe(true);
    expect(Number.isFinite(senior.final_score)).toBe(true);
    expect(intern.final_score).toBeLessThan(senior.final_score);
  });
});

describe('题库按招聘类型分档', () => {
  const add = (content: string, appliesTo?: ('实习' | '校招' | '社招')[]) =>
    addQuestion(db, {
      content, topic: 'MySQL', sourceType: 'manual', sourceRef: '手录',
      appliesTo: appliesTo ?? null,
    });

  it('没标档位的题三档都出 —— 这是默认', () => {
    // 默认必须是「都适用」：绝大多数八股题确实三档都问。
    // 默认成「都不适用」会让已有的题在切换招聘类型之后集体消失。
    add('讲一下索引');
    for (const s of ['实习', '校招', '社招']) {
      expect(dueToday(db, 20, new Date(), s).length).toBe(1);
    }
  });

  it('标了档位的题只在那几档出现', () => {
    add('介绍一下你的课程设计', ['实习', '校招']);
    add('设计一个跨机房的分布式事务方案', ['社招']);

    const intern = dueToday(db, 20, new Date(), '实习').map((q) => q.content);
    expect(intern).toContain('介绍一下你的课程设计');
    expect(intern).not.toContain('设计一个跨机房的分布式事务方案');

    const senior = dueToday(db, 20, new Date(), '社招').map((q) => q.content);
    expect(senior).toContain('设计一个跨机房的分布式事务方案');
    expect(senior).not.toContain('介绍一下你的课程设计');
  });

  it('不传档位时不过滤 —— 没配 rubric 的人照样看得到全部', () => {
    add('只给社招的题', ['社招']);
    expect(dueToday(db, 20, new Date()).length).toBe(1);
  });
});

describe('复习节奏按招聘类型', () => {
  it('社招起点更低 = 间隔涨得更慢', () => {
    expect(initialState('社招').easeFactor).toBeLessThan(initialState('实习').easeFactor);
    expect(initialState(undefined).easeFactor).toBe(2.5);
    expect(SEEKING_EASE['社招']).toBeLessThan(SEEKING_EASE['实习']!);
  });

  it('同样答对，社招重复得更密', () => {
    const state = { easeFactor: 2.5, intervalDays: 10, repetitions: 3 };
    const intern = nextReview(state, 5, 'drill', '实习');
    const senior = nextReview(state, 5, 'drill', '社招');
    expect(senior.dueInDays).toBeLessThan(intern.dueInDays);
  });

  it('两个权重叠乘有下限 —— 加权是为了排序，不是为了轰炸', () => {
    // real_interview(0.6) × 社招(0.85) 再叠上短间隔，会让一道题几乎每天都来。
    // 那正是「最后你会关掉整个功能」的那个结局
    const state = { easeFactor: 2.5, intervalDays: 100, repetitions: 5 };
    const worst = nextReview(state, 5, 'real_interview', '社招');
    const plain = nextReview(state, 5, 'drill', undefined);
    expect(worst.dueInDays).toBeGreaterThanOrEqual(Math.round(plain.dueInDays * 0.5));
  });

  it('不传档位时行为和以前完全一样', () => {
    const state = { easeFactor: 2.5, intervalDays: 10, repetitions: 3 };
    expect(nextReview(state, 5, 'drill')).toEqual(nextReview(state, 5, 'drill', undefined));
  });

  it('打分时把档位带下去，落到下次复习日上', () => {
    const q = addQuestion(db, {
      content: '讲一下 MVCC', topic: 'MySQL', sourceType: 'real_interview',
      sourceRef: '2026-09-01 某某科技一面',
    });
    const senior = gradeQuestion(db, q.id, 5, new Date(), '社招');
    // 重置一下再按实习档评一次
    db.prepare("UPDATE reviews SET ease_factor=2.5, interval_days=10, repetitions=3 WHERE question_id=?").run(q.id);
    const intern = gradeQuestion(db, q.id, 5, new Date(), '实习');
    expect(intern.dueInDays).toBeGreaterThanOrEqual(senior.dueInDays);
  });
});

describe('学历成为一个打分维度，不只是硬门槛', () => {
  // 在这之前学历只回答「够不够」。那样丢掉了两个方向的信息：
  // 要大专而你是硕士拿不到任何加分，要硕士而你是本科也看不出差多少
  const scoreEdu = (需要: string, 我的: string | undefined) =>
    scoreJob({
      rubric: Rubric.parse({
        profile: { seeking: '校招', stack: ['go'], cities: ['杭州'], ...(我的 ? { degree: 我的 } : {}) },
        weights: { core_stack: 30, education: 30 },
      }),
      rubricVersion: 'rv', profileVersion: 'pv',
      jdText: `招后端，要求精通 Go，${需要}及以上学历`,
      attrs: {
        tech_stack: { value: ['go'], confidence: 'explicit_jd', source: '精通 Go' },
        education: { value: 需要, confidence: 'explicit_jd', source: `${需要}及以上学历` },
      } as never,
      city: '杭州',
      salary: { min: null, max: null, months: null, monthsConfidence: 'unknown', raw: '' },
      outsourcingLikelihood: null,
    });

  it('刚好达标给满分，高出要求也给满分', () => {
    // 多读的书不该倒扣，但也不额外加分 —— 那会让高学历的人在每个岗位上
    // 都拿同一份加分，不提供任何排序信息
    expect(scoreEdu('本科', '本科').components.education!.score).toBe(30);
    expect(scoreEdu('大专', '硕士').components.education!.score).toBe(30);
    expect(scoreEdu('大专', '硕士').components.education!.evidence).toContain('高于');
  });

  it('差一级给一半，差两级给 0', () => {
    expect(scoreEdu('硕士', '本科').components.education!.score).toBe(15);
    expect(scoreEdu('博士', '本科').components.education!.score).toBe(0);
  });

  it('JD 写「学历不限」时这一维不参与打分', () => {
    // 它对所有人一样，算进去只是把总分压低
    const t = scoreEdu('不限', '本科');
    expect(t.components.education).toBeUndefined();
    expect(t.unknown_dims).toContain('education');
  });

  it('你没填学历时也不参与 —— 不拿一个空值去比', () => {
    const t = scoreEdu('本科', undefined);
    expect(t.components.education).toBeUndefined();
  });

  it('三档权重不同：校招卡学历最狠，社招最松', () => {
    // 自带 fixture，三档都写全 —— 上面那个 rubricOf 刻意不写社招，
    // 那是给「没写的档沿用扁平 weights」那条测试用的
    const all = (seeking: string) =>
      weightsFor(
        Rubric.parse({
          profile: { seeking },
          weights_by_seeking: {
            实习: { education: 20 },
            校招: { education: 25 },
            社招: { education: 5 },
          },
        }),
      ).weights.education;
    expect(all('校招')).toBeGreaterThan(all('实习'));
    expect(all('社招')).toBeLessThan(all('校招'));
  });
});
