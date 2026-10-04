import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Posting } from '@assit/contract';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  addQuestion,
  chineseVoices,
  gradeQuestion,
  hasLocalVoice,
  ingestPosting,
  openDb,
  planMock,
  startMock,
  type Db,
} from '../packages/core/src/index.js';
import { seedClaimFile, seedProfileFile } from './helpers.js';

/**
 * 模拟面试的出题。
 *
 * 这一层最该守住的一条：**每道题都能说出它为什么被问到**。
 * 一个会随机造题的模拟面试和一套八股册子没有区别 —— 它的全部价值
 * 在于问到你简历的软肋和这个岗位的要求上。
 */

let dir: string;
let db: Db;
let seq = 0;

function addJob(title: string, jd: string): string {
  const p = Posting.parse({
    platform: 'test',
    platform_job_id: `m${seq++}`,
    company_name: '某某科技',
    title,
    city: '杭州',
    jd_text: jd,
    collected_by: 'test@1',
    collected_at: new Date().toISOString(),
  });
  const r = ingestPosting(db, p);
  return (db.prepare('SELECT job_id FROM postings WHERE id = ?').get(r.postingId) as { job_id: string }).job_id;
}

/** 造一版已采用的简历，并把一条主张挂上去 */
function adoptResume(jobId: string, claimId: string): string {
  const vid = `rv_${seq++}`;
  db.prepare(
    `INSERT INTO resume_versions (id, label, job_id, mode, template, adopted_at, profile_version)
     VALUES (?,?,?,?,?,datetime('now'),'p1')`,
  ).run(vid, `针对 ${jobId} 的一版`, jobId, 'final', 'classic');
  db.prepare(
    `INSERT INTO resume_bullets (id, resume_version_id, claim_id, section, text, sort_order)
     VALUES (?,?,?,?,?,0)`,
  ).run(`rb_${seq++}`, vid, claimId, 'experience', '重构订单服务库存扣减链路');
  return vid;
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'assit-mock-'));
  process.env.ASSIT_DATA_DIR = dir;
  db = openDb();
  seedProfileFile(dir);
});
afterEach(() => {
  db.close();
  delete process.env.ASSIT_DATA_DIR;
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('每道题都说得出为什么问你', () => {
  it('没有一道题的 why 是空的', () => {
    addQuestion(db, { content: '讲一下 MySQL 间隙锁', sourceType: 'manual', sourceRef: '笔记' });
    const plan = planMock(db, {});
    expect(plan.questions.length).toBeGreaterThan(0);
    for (const q of plan.questions) expect(q.why.trim().length).toBeGreaterThan(0);
  });

  it('开场在最前，反问在最后 —— 顺序照着真实面试来', () => {
    const plan = planMock(db, {});
    expect(plan.questions[0]!.source).toBe('opener');
    expect(plan.questions[plan.questions.length - 1]!.source).toBe('closer');
  });
});

describe('岗位不同，问的内容不同', () => {
  it('开场白带上这个岗位的职位名', () => {
    // 「介绍一下自己」和「我们招的是 X，你介绍一下自己」，你会准备的东西不一样
    const jobId = addJob('高级 Go 工程师', '任职要求：精通 Go 与 MySQL。');
    const plan = planMock(db, { jobId });
    expect(plan.questions[0]!.content).toContain('高级 Go 工程师');
    expect(plan.title).toBe('高级 Go 工程师');
  });

  it('JD 里要求的技术，会从题库里挑对应的题，并注明是 JD 要求的', () => {
    const jobId = addJob('后端工程师', '任职要求：精通 Redis，熟悉分布式缓存。');
    addQuestion(db, { content: 'Redis 的持久化有哪几种', topic: 'Redis', sourceType: 'manual', sourceRef: '笔记', difficulty: 'medium' });
    addQuestion(db, { content: '前端路由的两种模式', topic: '前端', sourceType: 'manual', sourceRef: '笔记', difficulty: 'medium' });

    const plan = planMock(db, { jobId });
    const stack = plan.questions.filter((q) => q.source === 'stack');
    expect(stack.some((q) => q.content.includes('Redis'))).toBe(true);
    expect(stack.some((q) => q.why.toLowerCase().includes('redis'))).toBe(true);
  });

  it('两个不同岗位问出来的不是同一套题', () => {
    const a = addJob('Go 工程师', '任职要求：精通 Go。');
    const b = addJob('前端工程师', '任职要求：精通 React。');
    addQuestion(db, { content: 'Go 的 GMP 调度讲一下', topic: 'Go', sourceType: 'manual', sourceRef: '笔记', difficulty: 'medium' });
    addQuestion(db, { content: 'React 的 fiber 架构解决了什么', topic: 'React', sourceType: 'manual', sourceRef: '笔记', difficulty: 'medium' });

    const qa = planMock(db, { jobId: a }).questions.filter((q) => q.source === 'stack').map((q) => q.content);
    const qb = planMock(db, { jobId: b }).questions.filter((q) => q.source === 'stack').map((q) => q.content);
    expect(qa).not.toEqual(qb);
  });
});

describe('简历不同，问的内容不同', () => {
  it('问的是这一版简历上真的写了的主张', () => {
    // 问一条你没写进简历的经历，那不是模拟，是抽查
    const { id } = seedClaimFile(db, dir, { id: 'c-inv' });
    const jobId = addJob('后端工程师', '任职要求：精通 Go。');
    adoptResume(jobId, id);

    const plan = planMock(db, { jobId });
    const claimQ = plan.questions.filter((q) => q.source === 'claim');
    expect(claimQ.length).toBeGreaterThan(0);
    expect(claimQ.every((q) => q.claimId === 'c-inv')).toBe(true);
    expect(claimQ[0]!.content).toContain('库存扣减');
  });

  it('带数字的主张会被追问口径', () => {
    const { id } = seedClaimFile(db, dir, { id: 'c-metric' });
    // 库里这一列是 sync 写的 JSON 数组，夹具要长得和真数据一样 —— 以前这里塞的是一句话，
    // 于是「原文当题面」的毛病在测试里永远看不见
    db.prepare('UPDATE claims SET metrics = ? WHERE id = ?').run(
      JSON.stringify([{ name: '超卖工单', before: '每周 12', after: '0', unit: '单', status: '已确认' }]), id);
    const jobId = addJob('后端工程师', '任职要求：精通 Go。');
    adoptResume(jobId, id);

    const plan = planMock(db, { jobId });
    const metric = plan.questions.find((q) => q.content.includes('怎么测出来的'));
    expect(metric).toBeTruthy();
    expect(metric!.content).toContain('超卖工单');
    expect(metric!.content).not.toContain('[');
  });

  it('没有指标、或指标还是「待补」的主张，不出「这个数怎么测的」那道题', () => {
    const { id } = seedClaimFile(db, dir, { id: 'c-nometric' });
    const jobId = addJob('后端工程师', '任职要求：精通 Go。');
    adoptResume(jobId, id);

    // 空数组：以前会被问「你提到「[]」…」
    db.prepare('UPDATE claims SET metrics = ? WHERE id = ?').run('[]', id);
    expect(planMock(db, { jobId }).questions.some((q) => q.content.includes('怎么测出来的'))).toBe(false);

    // 只有待补的：那个数还没核实，简历上也不会出现，追问它的口径没有意义
    db.prepare('UPDATE claims SET metrics = ? WHERE id = ?').run(
      JSON.stringify([{ name: '延迟', before: null, after: null, status: '待补' }]), id);
    expect(planMock(db, { jobId }).questions.some((q) => q.content.includes('怎么测出来的'))).toBe(false);
  });

  it('没采用任何一版简历时说清为什么不问简历', () => {
    const jobId = addJob('后端工程师', '任职要求：精通 Go。');
    const plan = planMock(db, { jobId });
    expect(plan.questions.some((q) => q.source === 'claim')).toBe(false);
    expect(plan.shortfall.join(' ')).toContain('尚未采用简历');
  });
});

describe('招聘类型分档', () => {
  it('社招不问基础题，实习不问深入题', () => {
    addQuestion(db, { content: '什么是索引', sourceType: 'manual', sourceRef: '笔记', difficulty: 'easy' });
    addQuestion(db, { content: '怎么设计分库分表', sourceType: 'manual', sourceRef: '笔记', difficulty: 'hard' });

    const she = planMock(db, { seeking: '社招' }).questions.map((q) => q.content);
    const shi = planMock(db, { seeking: '实习' }).questions.map((q) => q.content);
    expect(she).toContain('怎么设计分库分表');
    expect(she).not.toContain('什么是索引');
    expect(shi).toContain('什么是索引');
    expect(shi).not.toContain('怎么设计分库分表');
  });

  it('题量按档走：实习比社招短', () => {
    for (let i = 0; i < 30; i += 1) {
      addQuestion(db, { content: `第 ${i} 道题问什么`, sourceType: 'manual', sourceRef: '笔记', difficulty: 'medium' });
    }
    expect(planMock(db, { seeking: '实习' }).questions.length)
      .toBeLessThan(planMock(db, { seeking: '社招' }).questions.length);
  });
});

describe('答错过的题会在模拟里再问一次', () => {
  it('错题排进来，并且说明是错题', () => {
    // 在模拟里再栽一次，比在真实面试里第一次被问到好
    const q = addQuestion(db, { content: '讲一下 MVCC', sourceType: 'manual', sourceRef: '笔记', difficulty: 'medium' });
    gradeQuestion(db, q.id, 1);
    const plan = planMock(db, {});
    const weak = plan.questions.find((x) => x.questionId === q.id);
    expect(weak?.source).toBe('weak');
    expect(weak?.why).toContain('之前答得不好');
  });
});

describe('凑不够题时说清缺什么', () => {
  it('题库空的时候不假装出了一整场', () => {
    // 「一场只有两道题的模拟」必须有解释，否则你会以为功能坏了
    const plan = planMock(db, { seeking: '社招' });
    expect(plan.shortfall.some((s) => s.includes('只生成了'))).toBe(true);
  });

  it('岗位没打分时点名说「JD 缺口」那一类出不来', () => {
    const jobId = addJob('后端工程师', '任职要求：精通 Go。');
    db.prepare('DELETE FROM job_scores WHERE job_id = ?').run(jobId);
    const plan = planMock(db, { jobId });
    expect(plan.shortfall.some((s) => s.includes('尚未评分'))).toBe(true);
  });
});

describe('开一场模拟用的是同一张会话表', () => {
  it('kind=mock，挂上岗位，复盘和收进练习那几条路直接可用', () => {
    const jobId = addJob('后端工程师', '任职要求：精通 Go。');
    const { sessionId, plan } = startMock(db, { jobId });
    const s = db.prepare('SELECT kind, job_id, label FROM interview_sessions WHERE id = ?').get(sessionId) as
      { kind: string; job_id: string; label: string };
    expect(s.kind).toBe('mock');
    expect(s.job_id).toBe(jobId);
    expect(s.label).toContain('某某科技');
    expect(plan.questions.length).toBeGreaterThan(0);
  });

  it('计划里的题当场落库', () => {
    // 这条以前是漏的：上面那条只断言了会话行和「计划里有题」，
    // 而计划只是个返回值。题没进 interview_turns 的后果是界面上
    // 「进行中　第 1 / 0 题」下面紧跟着「这一场答完了」—— 一场开不了的面试。
    // 答题、复盘、错题回流读的全是 interview_turns，没有一条读 plan
    const jobId = addJob('后端工程师', '任职要求：精通 Go。');
    const { sessionId, plan } = startMock(db, { jobId });
    const rows = db
      .prepare('SELECT question, question_basis FROM interview_turns WHERE session_id = ? ORDER BY seq')
      .all(sessionId) as { question: string; question_basis: string | null }[];
    expect(rows.length).toBe(plan.questions.length);
    expect(rows.map((r) => r.question)).toEqual(plan.questions.map((q) => q.content));
    // 「为什么问你这道」得跟着题一起存。它只在出题的那一刻算得出来，
    // 事后再想解释「这题哪来的」就没有依据了
    expect(rows[0]!.question_basis).toBe(plan.questions[0]!.why);
  });
});

describe('本机语音', () => {
  it('查得到有没有，没有也不报错', () => {
    // 没有本机语音不是错误，是一种状态：文字模式照样能跑完一场
    expect(typeof hasLocalVoice()).toBe('boolean');
    const vs = chineseVoices();
    expect(Array.isArray(vs)).toBe(true);
    if (hasLocalVoice()) {
      // 名字里可能有空格和括号（Grandma (中文（中国大陆）)），不能按空格切
      for (const v of vs) expect(v.id.length).toBeGreaterThan(0);
    }
  });

  it('同一个音色不在下拉里出现两次', () => {
    // 每个音色在 zh_CN / zh_TW / zh_HK 下各列一次，去掉括号后重名 ——
    // 下拉里两个「Eddy」，选哪个都一样，纯粹是噪音
    const vs = chineseVoices();
    expect(new Set(vs.map((v) => v.label)).size).toBe(vs.length);
  });
});
