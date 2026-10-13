import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDb, scaffold, ucGreeting, ucJobs, type Db, type Provider } from '@assit/core';
import { makeClaim, makeProfile } from './helpers.js';

/**
 * 按岗位写的招呼语（2026-10-13）。和简历改写同一套闸门：越级用词、没有出处的数字、指不回材料的要点，
 * 任何一条不过就用模板那一句并说为什么。材料里没有联系方式、没有 nda 的要点、没有待确认的要点；
 * JD 里的数字不算出处。逐条变异验过。
 */

let dir: string;
let db: Db;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cv-greeting-'));
  process.env.ASSIT_DATA_DIR = dir;
  scaffold(false);
  db = openDb();
});
afterEach(() => {
  db.close();
  delete process.env.ASSIT_DATA_DIR;
  fs.rmSync(dir, { recursive: true, force: true });
});

const JD = '岗位职责：订单服务的库存扣减与并发控制，Go 或 Java；每周到岗 4 天，实习 6 个月以上。';

function job(): string {
  const r = ucJobs.addManualJobs(db, [{ title: '【27届可转正】后端开发实习生', company: '丙公司', city: '杭州', url: 'https://www.zhipin.com/job_detail/x1.html', jd: JD, hire: '实习' }]);
  expect(r.failed).toEqual([]);
  return r.added[0]!.jobId;
}

const profile = makeProfile({
  records: {
    education: [{ school: '示例大学', degree: '硕士', major: '计算机技术', start_at: '2025-09', end_at: '2028-06' }],
  },
  preferences: { available_from: '2026-11-01', intern_days_per_week: 5 },
});

/** 照着给定的回话答；记下提示词 */
function model(reply: (prompt: string) => string) {
  const prompts: string[] = [];
  const provider: Provider = {
    spec: { id: 'api:mine', kind: 'api', max_visibility: 'private', model: 'm' },
    isAvailable: () => true,
    async complete(req) { prompts.push(`${req.system}\n${req.prompt}`); return { text: reply(req.prompt) }; },
  };
  return { prompts, opts: { registry: new Map([['api:mine', provider]]), routes: { greeting: { provider: 'api:mine', fallback: [] } }, availability: () => true } };
}

const ANY_DATE = new Date('2026-10-13T10:00:00+08:00');
const draft = (claims: ReturnType<typeof makeClaim>[], m: ReturnType<typeof model>) =>
  ucGreeting.draftGreeting(db, job(), { ...m.opts, facts: { profile, claims }, today: ANY_DATE, noCache: true } as ucGreeting.DraftGreetingOptions);

const claim = makeClaim({ id: 'claim-order-001', responsibility_level: '参与', source_fact: '参与订单服务库存扣减改造', candidate_wording: '参与订单服务库存扣减改造，处理并发超卖' });

describe('招呼语：模型只管措辞，闸门不过就用模板', () => {
  it('模型写的过了闸门就用它：材料里的学校、届别、到岗、要点；用到的要点记下来', async () => {
    const text = '您好，我是示例大学计算机技术专业的硕士（28届），2026年11月起可到岗、每周5天，参与过订单服务库存扣减改造，想和您聊聊这个岗位。';
    const m = model(() => JSON.stringify({ text, claim_ids: ['claim-order-001'] }));
    const g = await draft([claim], m);
    expect(g).toEqual({ text, source: 'model', claimIds: ['claim-order-001'], fallback: null });
    // 提示词里有学校和要点，没有联系方式；JD 当资料放在 <jd> 里
    expect(m.prompts[0]).toContain('学校：示例大学');
    expect(m.prompts[0]).toContain('[claim-order-001]（参与）');
    expect(m.prompts[0]).not.toContain('13900001111');
    expect(m.prompts[0]).not.toContain('a@b.com');
    expect(m.prompts[0]).toMatch(/<jd>[\s\S]*每周到岗 4 天[\s\S]*<\/jd>/);
  });

  it('「参与」的要点写成「负责」「主导」：用模板，说出是哪个词', async () => {
    for (const word of ['负责', '主导']) {
      const m = model(() => JSON.stringify({ text: `您好，我在示例大学读硕士，${word}过订单服务库存扣减改造。`, claim_ids: ['claim-order-001'] }));
      const g = await draft([claim], m);
      expect(g.source).toBe('template');
      expect(g.fallback).toContain(`「${word}」超出了经历要点的参与程度`);
      expect(g.text).not.toContain(word);
    }
  });

  it('一条要点都没用也不许说自己负责过什么（按「参与」查）', async () => {
    const m = model(() => JSON.stringify({ text: '您好，我负责过多个后端项目。', claim_ids: [] }));
    const g = await draft([claim], m);
    expect(g.source).toBe('template');
    expect(g.fallback).toContain('「负责」');
  });

  it('没有出处的数字不行 —— JD 里的「4 天」「6 个月」也不算你的', async () => {
    for (const bad of ['您好，我每周可到岗 4 天，对这个岗位很感兴趣。', '您好，我可以实习 6 个月。', '您好，我做的改造让延迟降低了 80%。']) {
      const m = model(() => JSON.stringify({ text: bad, claim_ids: [] }));
      const g = await draft([claim], m);
      expect(g.source, bad).toBe('template');
      expect(g.fallback).toContain('没有出处的数字');
    }
  });

  it('引用了材料里没有的要点、超长、不是 JSON、模型不可用：都用模板，说为什么', async () => {
    const cases: [string, string][] = [
      [JSON.stringify({ text: '您好。', claim_ids: ['claim-made-up'] }), '材料里没有的经历要点'],
      [JSON.stringify({ text: `您好，${'很'.repeat(ucGreeting.GREETING_MAX)}感兴趣。`, claim_ids: [] }), `超过 ${ucGreeting.GREETING_MAX} 字`],
      ['好的，招呼语如下：您好', '没有按格式返回'],
    ];
    for (const [reply, why] of cases) {
      const g = await draft([claim], model(() => reply));
      expect(g.source).toBe('template');
      expect(g.fallback).toContain(why);
    }
    const none = await ucGreeting.draftGreeting(db, job(), { registry: new Map(), routes: {}, facts: { profile, claims: [claim] }, today: ANY_DATE });
    expect(none.source).toBe('template');
    expect(none.fallback).toContain('模型不可用');
  });

  it('材料只收已确认、不是 nda 的要点；模板只用材料里的字，自己也过得了闸门', async () => {
    const pending = makeClaim({ id: 'claim-order-002', verification_status: '待确认', source_fact: '订单服务库存扣减压测', candidate_wording: '订单服务库存扣减压测' });
    const secret = makeClaim({ id: 'claim-order-003', visibility: 'nda', responsibility_level: '参与', source_fact: '参与某客户订单库存扣减项目', candidate_wording: '参与某客户订单库存扣减项目' });
    const m = model(() => 'x');
    const g = await draft([claim, pending, secret], m);
    expect(m.prompts[0]).toContain('claim-order-001');
    expect(m.prompts[0]).not.toContain('claim-order-002');
    expect(m.prompts[0]).not.toContain('claim-order-003');
    expect(g.source).toBe('template');
    expect(g.text).toContain('示例大学计算机技术专业的硕士研究生（28届）');
    expect(g.text).toContain('每周可实习 5 天');
    expect(g.text).toContain('2026 年 11 月起可到岗');
    expect(g.text).toContain('参与订单服务库存扣减改造');
    // 岗位名去掉了招聘方的标语
    expect(g.text).toContain('「后端开发实习生」');
    expect(ucGreeting.greetingViolation(g.text, g.claimIds, { claims: [claim], numberSources: ['届别：28届', '最早到岗：2026-11-01', '每周可实习：5 天'] })).toBeNull();
  });

  it('你改过的那一句只查长短（那是你自己的话）', () => {
    expect(ucGreeting.editedGreetingProblem('')).toBe('招呼语是空的');
    expect(ucGreeting.editedGreetingProblem('我主导过整个项目')).toBeNull();
    expect(ucGreeting.editedGreetingProblem('字'.repeat(ucGreeting.GREETING_EDIT_MAX + 1))).toContain('超过');
  });
});
