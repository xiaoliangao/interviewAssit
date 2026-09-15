import type { Db } from '../db/index.js';
import { addQuestion, type AddQuestionResult } from '../drill/index.js';

/**
 * 把一场面经里的题吸收进练习库。
 *
 * ## 这条路以前不存在
 *
 * 你面完一场、逐题记下来、自评过一遍，然后那些题就停在那场面试里。
 * 它们进不了复习队列，下次还是忘 —— 而那恰恰是最该复习的一批：
 * 有人真的拿它筛过你，不是从哪本面经册子上抄来的。
 *
 * ## 吸收的时候什么是真的
 *
 * 真实面试的题 `credibility` 直接是 `verified`：它的证据就是你坐在那儿
 * 被问过。这是这个库里唯一一种不需要再核实的来源。
 * 模拟和自测的题降到 `unverified` —— 那些题是你自己出的或者模型出的，
 * 和真被问过不是一回事。
 *
 * `answer_mine` 带上你当时的答法。三个月后复习到这道题，
 * 「我上次是怎么答的、答成什么样」比标准答案更值得先看一眼。
 *
 * 答砸的那几轮排在最前面 —— `origin='real_interview'` 会让 SM-2 把间隔
 * 打六折，这已经在复习那一层做掉了，这里只要把 origin 传对。
 *
 * ## 标准解答不在这里编
 *
 * 吸收时可以顺手写一句，但不写也没关系。这个函数不会去问模型要一份
 * 「标准答案」—— 一道真实面试题的标准答案，取决于那家公司当时想听什么，
 * 而模型编出来的那份会以「标准」的身份进你的库，然后你照着它背。
 */

export class AlreadyAbsorbed extends Error {
  constructor(turnId: string) {
    super(`这一轮已经吸收过了（${turnId}）。改题目内容请去练习那边改。`);
    this.name = 'AlreadyAbsorbed';
  }
}

export interface AbsorbOptions {
  /** 顺手写一句标准解答。不写也行，练习那边可以再补 */
  answerStandard?: string;
  /** 这道题在哪几档招聘里会被问到。不传就是三档都问 */
  appliesTo?: ('实习' | '校招' | '社招')[] | null;
}

interface TurnRow {
  id: string;
  session_id: string;
  seq: number;
  question: string;
  answer: string | null;
  verdict: string | null;
  claim_id: string | null;
  kind: string;
  label: string;
  started_at: string;
}

function turnWithSession(db: Db, turnId: string): TurnRow {
  const r = db
    .prepare(
      `SELECT t.id, t.session_id, t.seq, t.question, t.answer, t.verdict, t.claim_id,
              s.kind, s.label, s.started_at
         FROM interview_turns t JOIN interview_sessions s ON s.id = t.session_id
        WHERE t.id = ?`,
    )
    .get(turnId) as TurnRow | undefined;
  if (!r) throw new Error(`找不到这一轮：${turnId}`);
  return r;
}

export interface AbsorbResult extends AddQuestionResult {
  turnId: string;
  /** 这道题在练习库里的来源署名 */
  sourceRef: string;
}

export function absorbTurn(db: Db, turnId: string, opts: AbsorbOptions = {}): AbsorbResult {
  const t = turnWithSession(db, turnId);

  const already = db
    .prepare('SELECT id FROM questions WHERE from_turn_id = ?')
    .get(turnId) as { id: string } | undefined;
  if (already) throw new AlreadyAbsorbed(turnId);

  const real = t.kind === 'real';
  const day = t.started_at.slice(0, 10);
  const sourceRef = `${day} ${t.label} 第 ${t.seq} 题`;

  const r = addQuestion(db, {
    content: t.question,
    kind: 'concept',
    // 真实面试的证据就是你坐在那儿被问过。这是这个库里唯一一种
    // 不需要再核实的来源
    sourceType: real ? 'real_interview' : 'manual',
    sourceRef,
    credibility: real ? 'verified' : 'unverified',
    claimId: t.claim_id,
    // 三个月后复习到这道题，「我上次怎么答的」比标准答案更该先看一眼
    answerMine: t.answer ?? undefined,
    answerStandard: opts.answerStandard,
    appliesTo: opts.appliesTo ?? null,
    fromTurnId: turnId,
  });

  return { ...r, turnId, sourceRef };
}

export interface SessionAbsorbResult {
  absorbed: { turnId: string; questionId: string; sourceRef: string }[];
  /** 已经吸收过的，跳过。重复点一次不该报错 */
  skipped: { turnId: string; why: string }[];
}

/**
 * 把一整场的题一次收进去。
 *
 * 跳过没答过的那几轮：一道你连题面都没记全的题进了库，
 * 复习时只会浪费一次翻牌。`skipped` 里逐条说清为什么。
 */
export function absorbSession(db: Db, sessionId: string, opts: AbsorbOptions = {}): SessionAbsorbResult {
  const turns = db
    .prepare('SELECT id, question FROM interview_turns WHERE session_id = ? ORDER BY seq')
    .all(sessionId) as { id: string; question: string }[];
  if (turns.length === 0) throw new Error('这一场还没记任何题。');

  const out: SessionAbsorbResult = { absorbed: [], skipped: [] };
  for (const t of turns) {
    if (t.question.trim().length < 4) {
      out.skipped.push({ turnId: t.id, why: '题面太短，记全了再吸收' });
      continue;
    }
    try {
      const r = absorbTurn(db, t.id, opts);
      if (r.created) out.absorbed.push({ turnId: t.id, questionId: r.id, sourceRef: r.sourceRef });
      else out.skipped.push({ turnId: t.id, why: '练习库里已经有一道一样的题' });
    } catch (e) {
      if (e instanceof AlreadyAbsorbed) out.skipped.push({ turnId: t.id, why: '这一轮已经吸收过' });
      else throw e;
    }
  }
  return out;
}

export interface TurnAbsorbState {
  turnId: string;
  questionId: string | null;
}

/** 这一场里哪几轮已经吸收过。界面据此把按钮变成「已吸收」 */
export function absorbedIn(db: Db, sessionId: string): TurnAbsorbState[] {
  return db
    .prepare(
      `SELECT t.id turnId, (SELECT q.id FROM questions q WHERE q.from_turn_id = t.id) questionId
         FROM interview_turns t WHERE t.session_id = ? ORDER BY t.seq`,
    )
    .all(sessionId) as TurnAbsorbState[];
}
