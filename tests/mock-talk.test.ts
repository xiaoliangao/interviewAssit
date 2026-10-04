import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  addTurn, continueTalk, followUp, NothingToFollowUp, openDb, recordAnswer, saveAnswerText,
  sessionTurns, startSession, type Db,
} from '@assit/core';
import type { Provider, ProviderSpec } from '@assit/core';
import { seedClaimFile } from './helpers.js';

/**
 * 对话模式（DESIGN §8.5.1 · 2026-10-04）：说完 → 倒计时 → 交给面试官 → 追问或往下走。
 *
 * 和打字模式只差一件事：追不出来的时候这一轮也落库，因为自评挪到了一场结束后逐块给。
 * 所以这里盯三件事：
 * 1. 不管追没追出来，这句话都在库里，而且下一条「还没答的」是下一道计划题 —— 对话接得下去
 * 2. 落库的只有文字：没有自评、没有准备度事件。反向边只在收尾时你亲手给自评的那一下走一次
 * 3. 不该问模型的时候一次都不问（反问、追满、设成不追问）
 */

let dir: string;
let db: Db;

/**
 * 用户选过的本机模型。路由表要显式给：已经没有内置的 local:ollama 替你垫底了
 * （本机推理那一刀，2026-10-04）—— 和 followup.test.ts 同一个写法
 */
const VIA_LOCAL = { interview_chat: { provider: 'local:ollama', fallback: [] } };

const GOOD = JSON.stringify({ question: '基线是哪一周的数据？', basis: '他说降到 0 但没说从哪天算起' });

/** 返回固定文本的假 provider，并数它被问了几次。这里不连任何真模型 */
function counting(text: string, max: 'public' | 'private' | 'nda' = 'nda', id = 'local:ollama') {
  const box = { calls: 0 };
  const spec = {
    id, kind: id.startsWith('local:') ? 'local' : 'api', model: 'fake', max_visibility: max,
  } as ProviderSpec;
  const registry = new Map<string, Provider>([[id, {
    spec,
    isAvailable: () => true,
    async complete() { box.calls += 1; return { text }; },
  }]]);
  return { registry, box };
}

/** 一场像 startMock 出的那样的模拟：开场 → 一道主张题 → 反问（反问永远在最后） */
function seedMock(claimVisibility: 'private' | 'nda' = 'private') {
  const c = seedClaimFile(db, dir, { id: 'c-oversell', visibility: claimVisibility });
  const sessionId = startSession(db, { kind: 'mock', label: '模拟' });
  const opener = addTurn(db, { sessionId, question: '先做个自我介绍吧。' });
  const claim = addTurn(db, {
    sessionId, question: '这个数是怎么测出来的？', claimId: c.id, questionBasis: '带数字的主张会被追口径',
  });
  const closer = addTurn(db, { sessionId, question: '你有什么想问我的吗？' });
  return { sessionId, opener, claim, closer, claimId: c.id };
}

const pending = (sessionId: string) => sessionTurns(db, sessionId).find((t) => t.answer === null)?.id;
const readinessEvents = () =>
  (db.prepare('SELECT COUNT(*) n FROM claim_readiness_events').get() as { n: number }).n;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cv-talk-'));
  process.env.ASSIT_DATA_DIR = dir;
  db = openDb();
});

afterEach(() => {
  db.close();
  delete process.env.ASSIT_DATA_DIR;
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('追得出来：和打字模式一样', () => {
  it('追问挂到这一块上，下一条要答的是这句追问', async () => {
    const s = seedMock();
    saveAnswerText(db, s.opener, '我叫小李');
    const { registry } = counting(GOOD);
    const r = await continueTalk(db, { turnId: s.claim, answer: '对比了上线前后一周的工单数' }, { registry, routes: VIA_LOCAL });
    expect(r.followUp?.question).toBe('基线是哪一周的数据？');
    expect(r.stopKind).toBeNull();
    expect(pending(s.sessionId)).toBe(r.followUp!.turnId);
  });
});

describe('追不出来：这句话照样落库，对话往下走', () => {
  it('模型返回没法用的东西 —— 打字模式不落库，对话模式落库并指向下一道计划题', async () => {
    const s = seedMock();
    // 对照：打字模式在同样的输入下不落库，好让这一块留在眼前等当场自评
    await expect(followUp(db, { turnId: s.opener, answer: '我叫小李' }, { registry: counting('抱歉').registry, routes: VIA_LOCAL }))
      .rejects.toThrow(NothingToFollowUp);
    expect(pending(s.sessionId)).toBe(s.opener);

    const r = await continueTalk(db, { turnId: s.opener, answer: '我叫小李' }, { registry: counting('抱歉').registry, routes: VIA_LOCAL });
    expect(r.followUp).toBeNull();
    expect(r.stopKind).toBe('nothing');
    const t = db.prepare('SELECT answer, verdict FROM interview_turns WHERE id = ?')
      .get(s.opener) as { answer: string; verdict: string | null };
    expect(t.answer).toBe('我叫小李');
    // 自评留到收尾那张清单上 —— 这里一个字都不替你判
    expect(t.verdict).toBeNull();
    expect(pending(s.sessionId)).toBe(s.claim);
  });

  it('什么模型都没配：说成「这一场都追不了」，原文就是出路', async () => {
    const s = seedMock();
    const r = await continueTalk(db, { turnId: s.opener, answer: '我叫小李' }, { registry: new Map() });
    expect(r.stopKind).toBe('no-route');
    expect(r.stopReason).toContain('设置');
    expect(pending(s.sessionId)).toBe(s.claim);
  });

  it('保密级的主张走不了云端：同样往下走，而且不会被指去开「允许处理私有内容」', async () => {
    const s = seedMock('nda');
    saveAnswerText(db, s.opener, '我叫小李');
    const r = await continueTalk(db, { turnId: s.claim, answer: '这块我负责读路径' },
      { registry: counting(GOOD, 'private', 'api:mine').registry,
        routes: { interview_chat: { provider: 'api:mine', fallback: [] } } });
    expect(r.stopKind).toBe('no-route');
    expect(r.stopReason).toContain('不能发送到云端');
    expect(pending(s.sessionId)).toBe(s.closer);
  });

  it('接入点自己出错（断网、超时）只算这一轮，说清楚原因', async () => {
    const s = seedMock();
    const spec = { id: 'local:ollama', kind: 'local', model: 'fake', max_visibility: 'nda' } as ProviderSpec;
    const registry = new Map<string, Provider>([['local:ollama', {
      spec, isAvailable: () => true,
      async complete() { throw new Error('连接被重置'); },
    }]]);
    const r = await continueTalk(db, { turnId: s.opener, answer: '我叫小李' }, { registry, routes: VIA_LOCAL });
    expect(r.stopKind).toBe('failed');
    expect(r.stopReason).toContain('连接被重置');
    expect(pending(s.sessionId)).toBe(s.claim);
  });
});

describe('不该问模型的时候一次都不问', () => {
  it('反问那一题不追问 —— 那是你在问他', async () => {
    const s = seedMock();
    saveAnswerText(db, s.opener, '我叫小李');
    saveAnswerText(db, s.claim, '一周');
    const { registry, box } = counting(GOOD);
    const r = await continueTalk(db, { turnId: s.closer, answer: '团队现在多大？' }, { registry, routes: VIA_LOCAL });
    expect(r.stopKind).toBe('closer');
    expect(box.calls).toBe(0);
    // 反问答完，这一场就没有还没答的了 —— 外壳据此说「今天就到这儿」
    expect(pending(s.sessionId)).toBeUndefined();
  });

  it('设成不追问（limit 0）：只存，不问', async () => {
    const s = seedMock();
    saveAnswerText(db, s.opener, '我叫小李');
    const { registry, box } = counting(GOOD);
    const r = await continueTalk(db, { turnId: s.claim, answer: '一周', limit: 0 }, { registry, routes: VIA_LOCAL });
    expect(r.stopKind).toBe('limit');
    // 说成「这一场设成了不追问」，而不是「追了 0 轮，够了」—— 后者读起来像是出了岔子
    expect(r.stopReason).toContain('只问计划里的题');
    expect(box.calls).toBe(0);
    expect(pending(s.sessionId)).toBe(s.closer);
  });

  it('追满了就停在第 N 轮；外壳传的上限超过 3 也按 3 算', async () => {
    const s = seedMock();
    const { registry, box } = counting(GOOD);
    let cur = s.claim;
    for (let i = 0; i < 3; i++) {
      const r = await continueTalk(db, { turnId: cur, answer: `答${i}`, limit: 9 }, { registry, routes: VIA_LOCAL });
      expect(r.followUp).not.toBeNull();
      cur = r.followUp!.turnId;
    }
    const r = await continueTalk(db, { turnId: cur, answer: '还想聊', limit: 9 }, { registry, routes: VIA_LOCAL });
    expect(r.stopKind).toBe('limit');
    expect(box.calls).toBe(3);
    // 第四轮的回答也存下了 —— 它过了倒计时，是你确认过的
    expect(db.prepare('SELECT answer FROM interview_turns WHERE id = ?').get(cur)).toEqual({ answer: '还想聊' });
  });

  it('空回答直接拒绝，什么都不落', async () => {
    const s = seedMock();
    await expect(continueTalk(db, { turnId: s.opener, answer: '   ' }, { registry: counting(GOOD).registry, routes: VIA_LOCAL }))
      .rejects.toThrow(NothingToFollowUp);
    expect(pending(s.sessionId)).toBe(s.opener);
  });
});

describe('落库的只有文字，反向边只走收尾那一下', () => {
  it('整块聊下来没有一条准备度事件；收尾给自评才有，而且只有一条', async () => {
    const s = seedMock();
    const { registry } = counting(GOOD);
    const a = await continueTalk(db, { turnId: s.claim, answer: '对比了上线前后一周' }, { registry, routes: VIA_LOCAL });
    await continueTalk(db, { turnId: a.followUp!.turnId, answer: '上线前那一周', limit: 1 }, { registry, routes: VIA_LOCAL });
    expect(readinessEvents()).toBe(0);

    // 收尾时改一处转写的错字：仍然不碰自评和准备度
    saveAnswerText(db, s.claim, '对比了上线前后各一周');
    expect(readinessEvents()).toBe(0);

    // 你亲手给这一块一个自评，落在最后一条有回答的那一轮上
    const effects = recordAnswer(db, { turnId: a.followUp!.turnId, answer: '上线前那一周', verdict: 'shaky' });
    expect(effects).toHaveLength(1);
    expect(effects[0]!.claimId).toBe(s.claimId);
    expect(readinessEvents()).toBe(1);
  });
});
