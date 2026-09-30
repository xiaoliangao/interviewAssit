import fs from 'node:fs';
import path from 'node:path';
import type { Visibility } from '@assit/contract';
import { VIS_RANK } from '@assit/contract';
import type { Db } from '../db/index.js';
import { complete, type RouterOptions } from '../models/index.js';
import { ensureDir, paths, todayLocal } from '../util/paths.js';
import { sessionSummary, type SessionKind, type Verdict } from './session.js';

/**
 * 逐答分析 → 个人面经（DESIGN §8.6）。
 *
 * 面完当天你记得最清楚，但你记得的是「有道题答砸了」，
 * 一周后就只剩「那场不太行」。这一步把它固化成两样东西：
 *   ① 每道题的补充 —— 下次怎么讲
 *   ② 一份可读的面经 —— 你自己的，不是网上抄的
 *
 * 两条边界，都不是措辞问题：
 *
 * 模型不判你答得怎么样。 `verdict` 由人填（见 session.ts 的说明）。
 * 模型只补「漏了什么、下次怎么讲、对方接下来会追什么」。
 * 让模型判定会同时产生两种错误：把答得好的判砸（于是一条讲得清的主张被标成准备不足），
 * 和把糊弄过去的判过（于是那条主张带着「讲得清」留在简历上）。后者更贵。
 *
 * 模型不替你编经历。 它给的是讲法建议，不是你说过的话 ——
 * 所以在成稿里它永远单独成块、标着「模型建议」，绝不和你的原话混排。
 * 这是 §13.7 那条防线在这里的形态：靠版式隔离，不靠提示词自觉。
 */

export interface TurnRow {
  id: string;
  seq: number;
  question: string;
  questionBasis: string | null;
  answer: string | null;
  verdict: Verdict | null;
  modelFeedback: string | null;
  claimId: string | null;
  claimFact: string | null;
  claimBoundary: string | null;
  claimLevel: string | null;
  /**
   * 这一问是从哪一问追出来的（`null` = 计划里的题）。
   *
   * 界面靠它把「原题 → 你的回答 → 追问 → 你的回答」缩进成一串。
   * 拆开一条条看的时候，每一句听着都答得挺好 —— 塌的地方在第三轮
   */
  parentTurnId: string | null;
  /**
   * 这一轮内容的敏感级。
   *
   * 不挂主张不等于可公开（code-review R11）：一场真实面试里最容易
   * 脱口而出公司内部信息的，恰恰是那些没挂主张的自由回答。
   * 所以它是 turn 自己的一列，默认 private，并和主张的级别取最高。
   */
  visibility: Visibility;
  /** 人工审阅过、同意进公开面经的时间。没有它就不进任何 publicOnly 导出 */
  publicReviewedAt: string | null;
}

/**
 * 组合载荷取所有来源的最高敏感级。
 *
 * `VIS_RANK` 是 public < private < nda，所以「public 主张 + 私密回答」
 * 的结果是 private —— 挂了一条可公开的主张，不会把这一轮的自由回答漂白。
 */
function highest(...levels: (string | null | undefined)[]): Visibility {
  // 从 public 起算，取最高的一档。「默认 private」是写入时的事
  // （addTurn 里定），不是读的时候再兜一次底 ——
  // 在这里兜底会把一轮已经审阅通过的 public 内容又读成 private。
  let out: Visibility = 'public';
  for (const l of levels) {
    const v = l as Visibility | null | undefined;
    if (v && VIS_RANK[v] > VIS_RANK[out]) out = v;
  }
  return out;
}

export function sessionTurns(db: Db, sessionId: string): TurnRow[] {
  const rows = db
    .prepare(
      // 排序按「块」来，不是按 seq。追问是聊到一半才长出来的，
      // 它的 seq 比后面所有计划题都大 —— 直接按 seq 排的话，
      // 「第 1 题的追问」会排到整场最后去，而当前该答哪一题正是按这个顺序取第一条没答的
      `SELECT t.*, c.source_fact, c.boundary, c.responsibility_level,
              c.visibility AS claim_visibility
         FROM interview_turns t
         LEFT JOIN claims c ON c.id = t.claim_id
         LEFT JOIN interview_turns p ON p.id = t.parent_turn_id
        WHERE t.session_id = ?
        ORDER BY COALESCE(p.seq, t.seq), t.seq`,
    )
    .all(sessionId) as any[];
  return rows.map((r) => ({
    id: r.id,
    seq: r.seq,
    question: r.question,
    questionBasis: r.question_basis,
    answer: r.answer,
    verdict: r.verdict,
    modelFeedback: r.model_feedback,
    claimId: r.claim_id,
    claimFact: r.source_fact ?? null,
    claimBoundary: r.boundary ?? null,
    claimLevel: r.responsibility_level ?? null,
    parentTurnId: r.parent_turn_id ?? null,
    visibility: highest(r.visibility ?? 'private', r.claim_visibility),
    publicReviewedAt: r.public_reviewed_at ?? null,
  }));
}

// ── 逐答分析 ──────────────────────────────────────────────────────────

export interface TurnAnalysis {
  /** 这次回答漏掉的关键点 */
  missed: string[];
  /** 下次该怎么组织这个回答。是讲法建议，不是替你编经历 */
  better: string;
  /** 对方接下来大概率会追什么 —— 这几条直接能进题库 */
  followups: string[];
}

const SYSTEM = `你在帮一位工程师复盘他刚结束的面试。

**你不评判他答得好不好。** 那一栏他自己填，你看到的判定是他的结论，不是要你复核的对象。

你要做的只有三件事：
1. missed：他这次回答**漏掉的关键点**。只列面试官明显在等而他没说的，不要凑数。
2. better：下次怎么组织这个回答。**说结构和该覆盖什么，不要替他编内容** ——
   你不知道他实际做过什么，凭空补出来的经历会让他在下一轮被问穿。
   如果信息不足以给建议，就说需要他自己补哪一块。
3. followups：顺着这个问题，面试官接下来大概率会追什么。

输出 JSON：{"missed": ["..."], "better": "...", "followups": ["..."]}，不要别的。
missed 和 followups 可以是空数组；better 可以是空串。宁可少，不要凑。`;

export function parseAnalysis(text: string): TurnAnalysis {
  const raw = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/```$/, '').trim();
  let parsed: any;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(`模型没有返回合法 JSON（前 200 字）：${raw.slice(0, 200)}`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('模型返回的不是对象');
  }
  const arr = (v: unknown): string[] =>
    Array.isArray(v) ? v.map((x) => String(x).trim()).filter(Boolean) : [];
  return {
    missed: arr(parsed.missed),
    better: typeof parsed.better === 'string' ? parsed.better.trim() : '',
    followups: arr(parsed.followups),
  };
}

export class NotAnswered extends Error {
  constructor(turnId: string) {
    super(
      `这一轮（${turnId}）还没填作答，分析不了。\n` +
        '  逐答分析是对着你实际说过的话做的 —— 没有原话就只能泛泛而谈，那种东西网上有的是。',
    );
    this.name = 'NotAnswered';
  }
}

/**
 * 分析一轮作答。
 *
 * 按这一轮挂的主张的 visibility 走路由 —— private/nda 的内容只能本地模型。
 * 不挂主张的八股题算 public：它不含任何雇主信息。
 */
export async function analyzeTurn(
  db: Db,
  turnId: string,
  opts: { save?: boolean } & RouterOptions = {},
): Promise<TurnAnalysis> {
  const t = sessionTurnById(db, turnId);
  if (!t) throw new Error(`找不到这一轮：${turnId}`);
  if (!t.answer?.trim()) throw new NotAnswered(turnId);

  const prompt = [
    t.claimFact ? `这道题针对简历上这条主张：${t.claimFact}` : '这是一道不挂具体项目的题。',
    t.claimBoundary ? `他自述的边界：${t.claimBoundary}` : '',
    t.claimLevel ? `他自述的责任等级：${t.claimLevel}` : '',
    t.questionBasis ? `出题依据：${t.questionBasis}` : '',
    '',
    `面试官问：${t.question}`,
    `他答：${t.answer}`,
    t.verdict ? `\n他自己的判定：${VERDICT_LABEL[t.verdict]}（这是他的结论，不用你复核）` : '',
  ]
    .filter(Boolean)
    .join('\n');

  // registry / routes / availability 透传下去，否则隐私闸门在测试里根本走不到：
  // 「只有云端 provider 时私有载荷会被挡住」这条，如果注入的 registry 被忽略，
  // 测试会因为「环境里一个 provider 都没配」而通过 —— 通过了，但什么也没验。
  const r = await complete(
    { task: 'interview_chat', visibility: t.visibility, system: SYSTEM, prompt },
    { db, registry: opts.registry, routes: opts.routes, availability: opts.availability },
  );
  const a = parseAnalysis(r.text);
  if (opts.save !== false) {
    db.prepare('UPDATE interview_turns SET model_feedback = ? WHERE id = ?')
      .run(JSON.stringify(a), turnId);
  }
  return a;
}

function sessionTurnById(db: Db, turnId: string): TurnRow | null {
  const r = db
    .prepare(
      `SELECT t.*, c.source_fact, c.boundary, c.responsibility_level,
              c.visibility AS claim_visibility
         FROM interview_turns t LEFT JOIN claims c ON c.id = t.claim_id
        WHERE t.id = ?`,
    )
    .get(turnId) as any;
  if (!r) return null;
  return {
    id: r.id, seq: r.seq, question: r.question, questionBasis: r.question_basis,
    answer: r.answer, verdict: r.verdict, modelFeedback: r.model_feedback,
    claimId: r.claim_id, claimFact: r.source_fact ?? null, claimBoundary: r.boundary ?? null,
    claimLevel: r.responsibility_level ?? null,
    parentTurnId: r.parent_turn_id ?? null,
    visibility: highest(r.visibility ?? 'private', r.claim_visibility),
    publicReviewedAt: r.public_reviewed_at ?? null,
  };
}

export interface AnalyzeSessionResult {
  analyzed: string[];
  /** 跳过的和原因。不静默跳过 —— 「怎么少了两道」要有答案 */
  skipped: { turnId: string; reason: string }[];
}

export async function analyzeSession(
  db: Db,
  sessionId: string,
  opts: { redo?: boolean } = {},
): Promise<AnalyzeSessionResult> {
  const out: AnalyzeSessionResult = { analyzed: [], skipped: [] };
  for (const t of sessionTurns(db, sessionId)) {
    if (!t.answer?.trim()) {
      out.skipped.push({ turnId: t.id, reason: '没填作答' });
      continue;
    }
    if (t.modelFeedback && !opts.redo) {
      out.skipped.push({ turnId: t.id, reason: '已经分析过' });
      continue;
    }
    try {
      await analyzeTurn(db, t.id);
      out.analyzed.push(t.id);
    } catch (e) {
      // 一道题分析失败不该让整场停下 —— 但也不能当没发生。
      out.skipped.push({ turnId: t.id, reason: (e as Error).message.split('\n')[0] ?? '失败' });
    }
  }
  return out;
}

// ── 成稿 ──────────────────────────────────────────────────────────────

const VERDICT_LABEL: Record<Verdict, string> = {
  solid: '答住了',
  shaky: '答得不踏实',
  failed: '没答上来',
  skipped: '跳过了',
};

const KIND_LABEL: Record<SessionKind, string> = {
  real: '真实面试',
  mock: '模拟面试',
  drill: '自测',
};

export interface WriteupOptions {
  /**
   * 只保留 public 的内容。
   *
   * 这个开关存在的理由很具体：人是真的会把面经发出去的，
   * 而一份完整面经里混着你雇主的架构细节。到那一刻再去手删，一定会漏。
   */
  publicOnly?: boolean;
}

export interface Writeup {
  markdown: string;
  /** 写进去的轮次 */
  included: number;
  /** 因为 publicOnly 被挡下的轮次数。只报数，不报内容 */
  excluded: number;
  /** 稿子里出现过的最高敏感级 */
  maxVisibility: Visibility;
}

function parseFeedback(raw: string | null): TurnAnalysis | null {
  if (!raw) return null;
  try {
    const a = JSON.parse(raw);
    return {
      missed: Array.isArray(a.missed) ? a.missed : [],
      better: typeof a.better === 'string' ? a.better : '',
      followups: Array.isArray(a.followups) ? a.followups : [],
    };
  } catch {
    // 旧数据里 model_feedback 可能是一段纯文本，不该因此渲染失败
    return { missed: [], better: raw, followups: [] };
  }
}

/**
 * 生成面经。
 *
 * 问题和回答是账本里的原始记录，不是模型写的。 模型只贡献
 * 「漏了什么 / 下次怎么讲 / 对方会追什么」那三块，而且单独成块、明着标出来。
 * 混排的话，两周后你会分不清哪句是你当时真说过的。
 */
export function buildWriteup(db: Db, sessionId: string, opts: WriteupOptions = {}): Writeup {
  const s = sessionSummary(db, sessionId);
  const all = sessionTurns(db, sessionId);
  // 公开导出是单独审阅过的派生副本，不是「级别恰好是 public 的那些」。
  // 一轮问答要进公开面经，必须有人看过并明确点过同意（public_reviewed_at）；
  // 没有这个证据就不带 —— 缺主张、文本短、看起来无害，都不构成同意。
  const kept = opts.publicOnly
    ? all.filter((t) => t.visibility === 'public' && t.publicReviewedAt !== null)
    : all;

  let maxVis: Visibility = 'public';
  for (const t of kept) if (VIS_RANK[t.visibility] > VIS_RANK[maxVis]) maxVis = t.visibility;

  const L: string[] = [];
  L.push(`# ${s.label}`);
  L.push('');
  L.push(
    [
      KIND_LABEL[s.kind] ?? s.kind,
      s.startedAt.slice(0, 10),
      `${s.turns} 问 / 答了 ${s.answered}`,
      Object.entries(s.byVerdict)
        .map(([v, n]) => `${VERDICT_LABEL[v as Verdict] ?? v} ${n}`)
        .join('，'),
    ]
      .filter(Boolean)
      .join('　·　'),
  );
  L.push('');

  if (opts.publicOnly) {
    L.push(
      `> 这是**可公开版本**：只保留你逐轮审阅并同意公开的内容，挡下 ${all.length - kept.length} 轮。` +
        '发出去之前仍然自己再看一遍 —— 哪些算敏感，最终只有你知道。',
    );
  } else if (maxVis !== 'public') {
    L.push(
      `> ⚠️ 这份稿子里有 **${maxVis}** 级内容，**不要直接发到牛客/脉脉**。` +
        '要发的话生成可公开版本 —— 它会把非 public 的部分整轮挡掉。',
    );
  }
  L.push('');

  if (kept.length === 0) {
    L.push('（这一场没有可写进来的内容。）');
  }

  for (const t of kept) {
    L.push(`## ${t.seq}. ${t.question}`);
    L.push('');
    const tags = [
      t.verdict ? VERDICT_LABEL[t.verdict] : '还没填判定',
      t.claimFact ? `关联主张：${t.claimFact}` : '八股题',
      t.visibility !== 'public' ? `敏感级 ${t.visibility}` : '',
    ].filter(Boolean);
    L.push(`*${tags.join('　·　')}*`);
    L.push('');
    if (t.questionBasis) {
      L.push(`> 出题依据：${t.questionBasis}`);
      L.push('');
    }
    L.push('**我当时的回答**');
    L.push('');
    L.push(t.answer?.trim() || '（没记下来）');
    L.push('');

    const a = parseFeedback(t.modelFeedback);
    if (a && (a.missed.length || a.better || a.followups.length)) {
      // 单独成块，明着标 —— 模型的建议不是你说过的话，两周后你必须还分得清。
      L.push('**模型建议**（不是我说过的话）');
      L.push('');
      if (a.missed.length) {
        L.push('漏掉的点：');
        for (const m of a.missed) L.push(`- ${m}`);
        L.push('');
      }
      if (a.better) {
        L.push(`下次怎么讲：${a.better}`);
        L.push('');
      }
      if (a.followups.length) {
        L.push('接下来大概率会追：');
        for (const f of a.followups) L.push(`- ${f}`);
        L.push('');
      }
    }
  }

  // 公开版不带这一段：它列的是你账本里的主张原文，那是私有的，而且没有逐条审阅过
  if (s.affectedClaims.length > 0 && !opts.publicOnly) {
    L.push('## 这场讲不清的主张');
    L.push('');
    L.push(
      '答不上来会把对应主张记成「准备不足」：下一场模拟先问它，生成简历时会标出来。' +
        '**账本不会因此改动** —— 讲不清不等于没做过。真实面试答砸的会进复核清单，由你决定要不要改。',
    );
    L.push('');
    for (const e of readinessMarks(db, sessionId)) {
      L.push(`- ${e.claimId}：**${READINESS_LABEL[e.readiness] ?? e.readiness}**　${e.fact}`);
    }
    L.push('');
  }

  return { markdown: L.join('\n'), included: kept.length, excluded: all.length - kept.length, maxVisibility: maxVis };
}

const READINESS_LABEL: Record<string, string> = { failed: '没讲清', shaky: '讲得不踏实' };

/** 这一场记成准备不足的主张。读准备度事件 —— 账本（claim_events）不再被训练改动 */
function readinessMarks(
  db: Db,
  sessionId: string,
): { claimId: string; readiness: string; fact: string }[] {
  return db
    .prepare(
      `SELECT e.claim_id, e.readiness, c.source_fact
         FROM claim_readiness_events e
         JOIN interview_turns t ON t.id = e.turn_id
         JOIN claims c ON c.id = e.claim_id
        WHERE t.session_id = ? AND e.readiness IN ('failed','shaky')
        ORDER BY e.id`,
    )
    .all(sessionId)
    .map((r: any) => ({ claimId: r.claim_id, readiness: r.readiness, fact: r.source_fact }));
}

/** 文件名里不能出现的字符。中文保留 —— 「腾讯一面」比 tencent-1 好认得多。 */
function safeName(s: string): string {
  return s.replace(/[/\\:*?"<>|\n\r\t]/g, '-').replace(/\s+/g, ' ').trim().slice(0, 60) || '面试';
}

export interface SavedWriteup extends Writeup {
  file: string;
}

export function saveWriteup(db: Db, sessionId: string, opts: WriteupOptions = {}): SavedWriteup {
  const w = buildWriteup(db, sessionId, opts);
  const s = sessionSummary(db, sessionId);
  const dir = ensureDir(path.join(paths.out, 'interviews'));
  const file = path.join(
    dir,
    `${todayLocal(new Date(s.startedAt))}-${safeName(s.label)}${opts.publicOnly ? '-可公开' : ''}.md`,
  );
  fs.writeFileSync(file, `${w.markdown}\n`, 'utf8');
  return { ...w, file };
}

// ── 公开审阅 ──────────────────────────────────────────────────────────────

export class NotPubliclyShareable extends Error {
  constructor(turnId: string, vis: Visibility) {
    super(
      `这一轮挂着一条 ${vis} 级的主张，不能标成可公开（${turnId}）。\n` +
        '  先改主张的敏感级，或者把这一轮改挂到别处 —— ' +
        '公开副本是审阅出来的，不是把级别调低调出来的。',
    );
    this.name = 'NotPubliclyShareable';
  }
}

/**
 * 把一轮问答标成「我看过，可以进公开面经」。
 *
 * 这是一次明确的人工动作，而且是公开导出的唯一入口：
 * 新内容一律 private，靠这一下审阅才变成 public 并留下时间戳。
 * 你本人点这一下，就是「这段话里没有雇主内部信息」的那个判断 ——
 * 没有任何自动规则能替你做它。
 *
 * 但挂着 private/nda 主张的轮次点不动：那条主张的敏感级是
 * 独立于这次审阅的事实约束，不能被一次点击绕过。
 */
export function markTurnPublic(db: Db, turnId: string, at = new Date()): string {
  const t = sessionTurnById(db, turnId);
  if (!t) throw new Error(`找不到这一轮：${turnId}`);
  if (t.claimId) {
    const cv = (db.prepare('SELECT visibility v FROM claims WHERE id = ?').get(t.claimId) as
      | { v: Visibility }
      | undefined)?.v;
    if (cv && cv !== 'public') throw new NotPubliclyShareable(turnId, cv);
  }
  db.prepare('UPDATE interview_turns SET visibility = ?, public_reviewed_at = ? WHERE id = ?')
    .run('public', at.toISOString(), turnId);
  return at.toISOString();
}

/** 撤回公开许可。内容历史不可变，**当前授权可撤销** —— 这是两件事。 */
export function unmarkTurnPublic(db: Db, turnId: string): void {
  db.prepare('UPDATE interview_turns SET public_reviewed_at = NULL WHERE id = ?').run(turnId);
}

/**
 * 改一轮问答的敏感级。
 *
 * 调高随时可以；调低会同时撤掉公开许可 —— 级别变了，之前那次审阅
 * 是针对旧内容做的，不能顺延。
 */
export function setTurnVisibility(db: Db, turnId: string, v: Visibility): void {
  db.prepare('UPDATE interview_turns SET visibility = ?, public_reviewed_at = NULL WHERE id = ?')
    .run(v, turnId);
}
