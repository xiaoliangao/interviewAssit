import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  addTurn, followUp, FollowUpExhausted, NothingToFollowUp, openDb,
  parseFollowUp, saveAnswerText, sessionTurns, startSession, turnThread, warmUpInterviewModel, type Db,
} from '@assit/core';
import type { Provider, ProviderSpec } from '@assit/core';
import { seedClaimFile } from './helpers.js';

/**
 * 追问：听完回答再决定下一句问什么。
 *
 * 这条链路真正容易写错的不是提示词，是**顺序** —— 先把回答落库再去调模型的话，
 * 模型没起来时这一轮已经变成「已答」了，而界面按「还没答的那一条」定位当前题，
 * 于是这一块当场从眼前消失，你还没来得及给它一个自评。下面第三组就是盯这个的。
 */

let dir: string;
let db: Db;

/** 返回固定文本的假 provider。这里不连任何真模型 */
function saying(
  text: string,
  max: 'public' | 'private' | 'nda' = 'nda',
  id = 'local:ollama',
): Map<string, Provider> {
  const spec: ProviderSpec = {
    id, kind: id.startsWith('local:') ? 'local' : 'api', model: 'fake', max_visibility: max,
  } as ProviderSpec;
  return new Map([[id, {
    spec,
    isAvailable: () => true,
    async complete() { return { text }; },
  }]]);
}

/** 用户自己配的那个云端接入点。`accepts_private` 打开之后上限就是 private */
const VIA_API = { interview_chat: { provider: 'api:mine', fallback: [] } };
/**
 * 用户选过的本机模型。要显式给路由表：已经没有一个叫 local:ollama 的内置接入点替你垫底了，
 * 不给的话路由读的是（空的）真实配置，报的是「一个接入点都没配」
 */
const VIA_LOCAL = { interview_chat: { provider: 'local:ollama', fallback: [] } };

const GOOD = JSON.stringify({ question: '基线是哪一周的数据？', basis: '他说降到 0 但没说从哪天算起' });

function seedTurn(): { sessionId: string; turnId: string; claimId: string } {
  const c = seedClaimFile(db, dir, { id: 'c-oversell', visibility: 'private' });
  const sessionId = startSession(db, { kind: 'mock', label: '模拟' });
  const turnId = addTurn(db, {
    sessionId, question: '这个数是怎么测出来的？', claimId: c.id, questionBasis: '带数字的主张会被追口径',
  });
  return { sessionId, turnId, claimId: c.id };
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cv-followup-'));
  process.env.ASSIT_DATA_DIR = dir;
  db = openDb();
});

afterEach(() => {
  db.close();
  delete process.env.ASSIT_DATA_DIR;
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('模型返回的东西怎么收', () => {
  it('没有 basis 的追问直接丢掉', () => {
    // 一个指不回「你哪句话引出的」的问题，和网上抄来的八股题没有区别 ——
    // 而那正是这整条链路要避免的
    expect(parseFollowUp(JSON.stringify({ question: '讲讲 MySQL 索引？' }))).toBeNull();
    expect(parseFollowUp(JSON.stringify({ question: '讲讲？', basis: '   ' }))).toBeNull();
  });

  it('不是 JSON 就当没问出来，而不是把整段话当成问题念出去', () => {
    expect(parseFollowUp('好的，我来追问一下：你当时是怎么做的？')).toBeNull();
  });

  it('带 ``` 包裹的照样收', () => {
    const r = parseFollowUp('```json\n' + GOOD + '\n```');
    expect(r?.question).toBe('基线是哪一周的数据？');
  });
});

describe('追问会串起来', () => {
  it('追问挂在根问题下，整串按顺序取得回来', async () => {
    const { turnId } = seedTurn();
    const r = await followUp(db, { turnId, answer: '我们对比了上线前后一周的工单数' },
      { registry: saying(GOOD), routes: VIA_LOCAL });

    expect(r.round).toBe(1);
    expect(r.question).toBe('基线是哪一周的数据？');

    const thread = turnThread(db, turnId);
    expect(thread.map((t) => t.question)).toEqual([
      '这个数是怎么测出来的？', '基线是哪一周的数据？',
    ]);
    // 回答跟着落了，而且落在被追的那一轮上
    expect(thread[0]!.answer).toBe('我们对比了上线前后一周的工单数');
    expect(thread[1]!.answer).toBeNull();
  });

  it('追问排在它那一题后面，而不是整场的最后', async () => {
    // seq 是全局递增的，所以第 1 题的追问 seq 比第 2 题还大。
    // 按 seq 直接排的话，「你刚说的那句话的追问」会排到收尾题后面 ——
    // 而「当前该答哪一题」正是按这个顺序取第一条没答的
    const { sessionId, turnId } = seedTurn();
    const closer = addTurn(db, { sessionId, question: '你有什么想问我的吗？' });
    const f = await followUp(db, { turnId, answer: '答一' }, { registry: saying(GOOD), routes: VIA_LOCAL });

    const order = sessionTurns(db, sessionId).map((t) => t.id);
    expect(order).toEqual([turnId, f.turnId, closer]);
    // 于是「还没答的第一条」是追问，不是收尾题
    expect(sessionTurns(db, sessionId).find((t) => t.answer === null)?.id).toBe(f.turnId);
  });

  it('追问指向根问题而不是上一问', async () => {
    const { turnId } = seedTurn();
    const a = await followUp(db, { turnId, answer: '答一' }, { registry: saying(GOOD), routes: VIA_LOCAL });
    const b = await followUp(db, { turnId: a.turnId, answer: '答二' }, { registry: saying(GOOD), routes: VIA_LOCAL });
    const parents = db
      .prepare('SELECT parent_turn_id p FROM interview_turns WHERE id IN (?,?)')
      .all(a.turnId, b.turnId) as { p: string }[];
    // 两条都挂在根上 —— 一条链表每次都得从头走一遍才知道自己属于哪一块
    expect(parents.map((x) => x.p)).toEqual([turnId, turnId]);
  });

  it('追到上限就停，并且不再改动账本', async () => {
    const { turnId } = seedTurn();
    let cur = turnId;
    for (let i = 0; i < 3; i++) {
      cur = (await followUp(db, { turnId: cur, answer: `答${i}` }, { registry: saying(GOOD), routes: VIA_LOCAL })).turnId;
    }
    const before = turnThread(db, turnId).length;
    await expect(followUp(db, { turnId: cur, answer: '还想聊' }, { registry: saying(GOOD), routes: VIA_LOCAL }))
      .rejects.toThrow(FollowUpExhausted);
    // 到上限时那一轮的回答也不该被偷偷存进去 —— 它还等着你自评
    expect(turnThread(db, turnId).length).toBe(before);
    expect(turnThread(db, turnId).at(-1)!.answer).toBeNull();
  });
});

describe('问不出来的时候，这一轮不能变成「已答」', () => {
  it('模型返回没法用的东西时，回答不落库', async () => {
    const { turnId } = seedTurn();
    await expect(followUp(db, { turnId, answer: '我答了一段' }, { registry: saying('抱歉我不知道'), routes: VIA_LOCAL }))
      .rejects.toThrow(NothingToFollowUp);
    // 这是关键：answer 仍然是空的，所以界面还停在这一题上，
    // 你还能给它一个自评。存了的话这一块会当场从眼前消失
    const t = db.prepare('SELECT answer FROM interview_turns WHERE id = ?').get(turnId) as { answer: string | null };
    expect(t.answer).toBeNull();
  });

  it('本机模型没起来时同样不落库，错误原样抛上去', async () => {
    const { turnId } = seedTurn();
    // 没有任何 provider = NoProviderAvailable。这是正确行为不是故障：
    // 面试回答至少是 private，够不着云端接入点
    await expect(followUp(db, { turnId, answer: '我答了一段' }, { registry: new Map() }))
      .rejects.toThrow();
    const t = db.prepare('SELECT answer FROM interview_turns WHERE id = ?').get(turnId) as { answer: string | null };
    expect(t.answer).toBeNull();
  });
});

describe('自己接 API key 也能追问', () => {
  it('云端接入点打开「允许处理私有内容」之后，追问走得通', async () => {
    // 这是预期的主用法：不装本机模型，用户在设置里填自己的 key。
    // 私有是你自己的东西，你有权决定它去哪 —— 打开那个开关就是在行使这个权利
    const { turnId } = seedTurn(); // 主张是 private，所以这一轮也是 private
    const r = await followUp(db, { turnId, answer: '我们对比了上线前后一周' },
      { registry: saying(GOOD, 'private', 'api:mine'), routes: VIA_API });
    expect(r.question).toBe('基线是哪一周的数据？');
  });

  it('没打开那个开关就走不通，而且报错说得出该去打开它', async () => {
    const { turnId } = seedTurn();
    // accepts_private 关着 = 这个接入点上限只有 public
    await expect(
      followUp(db, { turnId, answer: '答一' },
        { registry: saying(GOOD, 'public', 'api:mine'), routes: VIA_API }),
    ).rejects.toThrow('允许处理私有内容');
  });

  it('保密级的主张仍然到不了云端，而且不会被指去开那个开关', async () => {
    // nda 是你对别人的承诺，不是你一个人能免除的 —— 这条没有开关。
    // 报错也不能顺口让人去「打开允许处理私有内容」，那是把人往错的方向指
    const c = seedClaimFile(db, dir, { id: 'c-secret', visibility: 'nda' });
    const sessionId = startSession(db, { kind: 'mock', label: '模拟' });
    const turnId = addTurn(db, { sessionId, question: '这块怎么做的？', claimId: c.id });
    await expect(
      followUp(db, { turnId, answer: '答一' },
        { registry: saying(GOOD, 'private', 'api:mine'), routes: VIA_API }),
    ).rejects.toThrow('不能发送到云端');
  });
});

describe('预热只对本机模型做', () => {
  it('接的是云端 key 时不发探针 —— 那会是一次真实计费调用', async () => {
    let calls = 0;
    const spec = { id: 'api:mine', kind: 'api', model: 'fake', max_visibility: 'private' } as ProviderSpec;
    const registry = new Map<string, Provider>([['api:mine', {
      spec,
      isAvailable: () => true,
      async complete() { calls += 1; return { text: 'ok' }; },
    }]]);
    // 云端根本没有「把权重装回内存」这件事，预热一点用没有，却要花钱
    expect(await warmUpInterviewModel(db, { registry, routes: VIA_API })).toBe(false);
    expect(calls).toBe(0);
  });

  it('本机模型才真的去叫醒它', async () => {
    const r = await warmUpInterviewModel(db, {
      registry: saying('好'),
      routes: { interview_chat: { provider: 'local:ollama', fallback: [] } },
    });
    expect(r).toBe(true);
  });

  it('什么都没配的时候安静地返回 false，不抛错', async () => {
    // 没配模型是一种正常状态，不该在开场弹一个错
    expect(await warmUpInterviewModel(db, { registry: new Map() })).toBe(false);
  });
});

describe('存回答和自评是两件事', () => {
  it('saveAnswerText 只写文字，不写自评、不碰账本', () => {
    const { turnId, claimId } = seedTurn();
    const before = db.prepare('SELECT verification_status v FROM claims WHERE id = ?')
      .get(claimId) as { v: string };
    saveAnswerText(db, turnId, '我当时是这么做的');
    const t = db.prepare('SELECT answer, verdict FROM interview_turns WHERE id = ?')
      .get(turnId) as { answer: string; verdict: string | null };
    expect(t.answer).toBe('我当时是这么做的');
    // 自评是一整块聊完之后的一次判断。把它塞进每一轮会让这个判断变得廉价，
    // 而它是这个系统唯一的反向边 —— 廉价的判断会顺着它一路改到账本里去
    expect(t.verdict).toBeNull();
    const after = db.prepare('SELECT verification_status v FROM claims WHERE id = ?')
      .get(claimId) as { v: string };
    expect(after.v).toBe(before.v);
  });
});
