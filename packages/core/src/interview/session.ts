import type { ResponsibilityLevel, VerificationStatus } from '@assit/contract';
import type { Db } from '../db/index.js';
import { setClaimField, type ClaimEventSource } from '../facts/claims-write.js';
import { newId } from '../util/hash.js';
import { todayLocal } from '../util/paths.js';

/**
 * 面试会话与那条反向边（DESIGN §8.2 / §2.3）。
 *
 * 这是整个系统唯一的闭环：简历里的一条主张 → 被追问 → 答不上来 →
 * 账本里它降级 → 下一份简历不再那样写。
 *
 * 没有这条边，前面所有东西只是一个花哨的岗位筛选器。
 */

export type SessionKind = 'mock' | 'real' | 'drill';

/**
 * 自评四档。由人填，不是模型判的。
 *
 * 模型可以给意见，但「我到底答上来没有」只有你知道 ——
 * 让模型判定会同时产生两种错误：把你答得好的判砸（于是降级了一条真主张），
 * 和把你糊弄过去的判过（于是那条主张继续留在简历上）。后者更贵。
 */
export type Verdict = 'solid' | 'shaky' | 'failed' | 'skipped';

export interface StartSessionInput {
  kind: SessionKind;
  label: string;
  jobId?: string | null;
  recordingId?: string | null;
}

export function startSession(db: Db, input: StartSessionInput): string {
  const id = newId('ivs_');
  db.prepare(
    `INSERT INTO interview_sessions (id, kind, job_id, recording_id, label, started_at)
     VALUES (?,?,?,?,?,datetime('now'))`,
  ).run(id, input.kind, input.jobId ?? null, input.recordingId ?? null, input.label);
  return id;
}

export function endSession(db: Db, sessionId: string, note?: string): void {
  db.prepare("UPDATE interview_sessions SET ended_at = datetime('now'), note = ? WHERE id = ?")
    .run(note ?? null, sessionId);
}

export interface AddTurnInput {
  sessionId: string;
  question: string;
  claimId?: string | null;
  questionBasis?: string | null;
  /**
   * 这一问是从哪一问追出来的。计划里的题没有父，追问指向**根问题**而不是上一问 ——
   * 复盘要看的是「这一块聊了几轮」，一条链表每次都得从头走一遍才知道自己属于哪块
   */
  parentTurnId?: string | null;
  /** 显式抬高这一轮的敏感级（只升不降：最终取所有来源的最高） */
  visibility?: 'public' | 'private' | 'nda';
}

export function addTurn(db: Db, input: AddTurnInput): string {
  const seq =
    ((db.prepare('SELECT MAX(seq) m FROM interview_turns WHERE session_id = ?').get(input.sessionId) as
      | { m: number | null }
      | undefined)?.m ?? 0) + 1;
  const id = newId('ivt_');
  // 敏感级取「会话 × 主张 × 默认 private」三者最高（code-review R11）。
  // 不挂主张不等于可公开 —— 一场真实面试里最容易脱口而出内部信息的，
  // 恰恰是那些没挂主张的自由回答。要公开得逐轮审阅，见 markTurnPublic。
  const sessionVis = (db
    .prepare('SELECT visibility v FROM interview_sessions WHERE id = ?')
    .get(input.sessionId) as { v?: string } | undefined)?.v;
  const claimVis = input.claimId
    ? (db.prepare('SELECT visibility v FROM claims WHERE id = ?').get(input.claimId) as { v?: string } | undefined)?.v
    : undefined;
  const rank: Record<string, number> = { public: 0, private: 1, nda: 2 };
  const visibility = [sessionVis, claimVis, input.visibility, 'private']
    .filter((x): x is string => Boolean(x))
    .reduce((a, b) => ((rank[b] ?? 1) > (rank[a] ?? 1) ? b : a), 'private');

  db.prepare(
    `INSERT INTO interview_turns
       (id, session_id, seq, claim_id, question, question_basis, visibility, parent_turn_id)
     VALUES (?,?,?,?,?,?,?,?)`,
  ).run(
    id, input.sessionId, seq, input.claimId ?? null, input.question,
    input.questionBasis ?? null, visibility, input.parentTurnId ?? null,
  );
  return id;
}

/** 降级路径：主导方案或交付 → 负责模块 → 参与。已经是「参与」就不再往下降。 */
const LEVEL_ORDER: ResponsibilityLevel[] = ['参与', '负责模块', '主导方案或交付', '项目负责人'];

export function downgradeLevel(level: ResponsibilityLevel): ResponsibilityLevel | null {
  const i = LEVEL_ORDER.indexOf(level);
  return i > 0 ? LEVEL_ORDER[i - 1]! : null;
}

export interface AnswerInput {
  turnId: string;
  answer: string;
  verdict: Verdict;
  modelFeedback?: string;
  /** real 的证据权重高于 mock —— 见 applyReverseEdge */
  sessionKind?: SessionKind;
}

export interface ReverseEdgeEffect {
  claimId: string;
  field: 'verification_status' | 'responsibility_level';
  from: string;
  to: string;
  reason: string;
}

/**
 * 记录一次作答，并在需要时走反向边。
 *
 * 分档的理由：
 * - `failed` + 真实面试 → 直接降责任等级。真实面试里答不上来，
 *   是关于这条主张最强的证据，比任何自评都硬
 * - `failed` + 模拟面试 → 转「待确认」。模拟里答砸可能只是没准备，
 *   不该因此改写一条可能是真的经历
 * - `shaky` → 转「待确认」。它不是错，是「还不能拿出去讲」
 * - `solid` → 更新 last_verified。一条经常被追问且答得住的主张，
 *   比一条从没被问过的主张可信
 */
export function recordAnswer(db: Db, input: AnswerInput): ReverseEdgeEffect[] {
  db.prepare(
    `UPDATE interview_turns
        SET answer = ?, verdict = ?, model_feedback = ?, answered_at = datetime('now')
      WHERE id = ?`,
  ).run(input.answer, input.verdict, input.modelFeedback ?? null, input.turnId);

  const turn = db
    .prepare('SELECT claim_id, session_id FROM interview_turns WHERE id = ?')
    .get(input.turnId) as { claim_id: string | null; session_id: string } | undefined;
  if (!turn?.claim_id) return []; // 不挂主张的问答（八股题）没有反向边

  const kind =
    input.sessionKind ??
    ((db.prepare('SELECT kind FROM interview_sessions WHERE id = ?').get(turn.session_id) as
      | { kind: SessionKind }
      | undefined)?.kind ?? 'mock');

  const claim = db
    .prepare('SELECT responsibility_level, verification_status FROM claims WHERE id = ?')
    .get(turn.claim_id) as
    | { responsibility_level: ResponsibilityLevel; verification_status: VerificationStatus }
    | undefined;
  if (!claim) return [];

  const source: ClaimEventSource = kind === 'real' ? 'real_interview' : 'mock_interview';
  const effects: ReverseEdgeEffect[] = [];

  /**
   * 必须走 setClaimField（DESIGN §11.4）。
   *
   * 这里原本是直接 `UPDATE claims` —— 只写进了 SQLite，而 `syncFacts`
   * 每次都拿文件覆盖 claims 表，于是降级会被下一次 `assit sync` 静默抹掉。
   * 这个系统唯一的闭环，被一条日常命令冲掉了。
   * 文件是真源：写不进真源就不算发生，所以写文件失败会抛错而不是降级成「只写库」。
   */
  const write = (
    field: ReverseEdgeEffect['field'],
    from: string,
    to: string,
    note: string,
  ): void => {
    const changed = setClaimField(db, turn.claim_id!, field, to, {
      source,
      evidenceRef: input.turnId,
      note,
    });
    if (changed) effects.push({ claimId: turn.claim_id!, field, from, to, reason: note });
  };

  if (input.verdict === 'failed' && kind === 'real') {
    const lower = downgradeLevel(claim.responsibility_level);
    if (lower) {
      write('responsibility_level', claim.responsibility_level, lower,
        '真实面试里答不上来 —— 这是关于这条主张最强的证据，比任何自评都硬');
    }
    if (claim.verification_status !== '待确认') {
      write('verification_status', claim.verification_status, '待确认', '真实面试未通过追问');
    }
  } else if (input.verdict === 'failed' || input.verdict === 'shaky') {
    // 模拟里答砸可能只是没准备，不该因此改写一条可能是真的经历。
    // 转「待确认」是说「还不能拿出去讲」，不是说「这是假的」。
    if (claim.verification_status === '已确认') {
      write('verification_status', '已确认', '待确认',
        input.verdict === 'failed' ? '模拟面试里答不上来' : '答得不踏实，还不能拿出去讲');
    }
  } else if (input.verdict === 'solid') {
    // 同样走真源。「这条主张最近被验证过」也是会被 sync 覆盖的字段。
    setClaimField(db, turn.claim_id, 'last_verified', todayLocal(), {
      source,
      evidenceRef: input.turnId,
      note: '被追问且答得住',
    });
  }

  return effects;
}

export interface SessionSummary {
  id: string;
  kind: SessionKind;
  label: string;
  startedAt: string;
  endedAt: string | null;
  turns: number;
  answered: number;
  byVerdict: Record<string, number>;
  /** 这场里被降级/转待确认的主张 */
  affectedClaims: string[];
}

export function sessionSummary(db: Db, sessionId: string): SessionSummary {
  const s = db.prepare('SELECT * FROM interview_sessions WHERE id = ?').get(sessionId) as any;
  if (!s) throw new Error(`找不到会话 ${sessionId}`);
  const turns = db
    .prepare('SELECT verdict, claim_id FROM interview_turns WHERE session_id = ?')
    .all(sessionId) as { verdict: string | null; claim_id: string | null }[];

  const byVerdict: Record<string, number> = {};
  for (const t of turns) if (t.verdict) byVerdict[t.verdict] = (byVerdict[t.verdict] ?? 0) + 1;

  const affected = db
    .prepare(
      `SELECT DISTINCT e.claim_id FROM claim_events e
        JOIN interview_turns t ON t.id = e.evidence_ref
        WHERE t.session_id = ? AND e.field IN ('responsibility_level','verification_status')`,
    )
    .all(sessionId) as { claim_id: string }[];

  return {
    id: s.id, kind: s.kind, label: s.label, startedAt: s.started_at, endedAt: s.ended_at,
    turns: turns.length,
    answered: turns.filter((t) => t.verdict).length,
    byVerdict,
    affectedClaims: affected.map((r) => r.claim_id),
  };
}

export interface SessionRow {
  id: string;
  kind: SessionKind;
  label: string;
  jobId: string | null;
  recordingId: string | null;
  startedAt: string;
  endedAt: string | null;
  turns: number;
  answered: number;
  failed: number;
  /** 这一场引发的账本改动数 —— 一场面试真正的产出 */
  claimChanges: number;
}

/** 面试会话列表。最近的在前 —— 你要复盘的永远是刚面完那场。 */
export function listSessions(db: Db, limit = 50): SessionRow[] {
  const rows = db
    .prepare(
      `SELECT s.*,
              (SELECT COUNT(*) FROM interview_turns t WHERE t.session_id = s.id) turns,
              (SELECT COUNT(*) FROM interview_turns t WHERE t.session_id = s.id AND t.verdict IS NOT NULL) answered,
              (SELECT COUNT(*) FROM interview_turns t WHERE t.session_id = s.id AND t.verdict = 'failed') failed,
              (SELECT COUNT(*) FROM claim_events e JOIN interview_turns t2 ON t2.id = e.evidence_ref
                WHERE t2.session_id = s.id AND e.field IN ('responsibility_level','verification_status')) changes
         FROM interview_sessions s
        ORDER BY s.started_at DESC LIMIT ?`,
    )
    .all(limit) as any[];
  return rows.map((r) => ({
    id: r.id, kind: r.kind, label: r.label, jobId: r.job_id, recordingId: r.recording_id,
    startedAt: r.started_at, endedAt: r.ended_at,
    turns: r.turns, answered: r.answered, failed: r.failed, claimChanges: r.changes,
  }));
}

export interface ClaimDrillStat {
  claimId: string;
  fact: string;
  level: ResponsibilityLevel;
  status: VerificationStatus;
  asked: number;
  solid: number;
  failed: number;
  lastAsked: string | null;
}

/**
 * 每条主张被追问的历史。
 *
 * 这张表回答的是「简历上哪几条我其实讲不清楚」—— 而那正是
 * 下一场面试最该准备的东西。
 */
export function claimDrillStats(db: Db): ClaimDrillStat[] {
  const rows = db
    .prepare(
      `SELECT c.id, c.source_fact, c.responsibility_level, c.verification_status,
              COUNT(t.id) asked,
              SUM(CASE WHEN t.verdict = 'solid' THEN 1 ELSE 0 END) solid,
              SUM(CASE WHEN t.verdict = 'failed' THEN 1 ELSE 0 END) failed,
              MAX(t.answered_at) last_asked
         FROM claims c LEFT JOIN interview_turns t ON t.claim_id = c.id
        WHERE c.verification_status != '不采用'
        GROUP BY c.id
        ORDER BY failed DESC, asked ASC`,
    )
    .all() as any[];
  return rows.map((r) => ({
    claimId: r.id,
    fact: r.source_fact,
    level: r.responsibility_level,
    status: r.verification_status,
    asked: r.asked ?? 0,
    solid: r.solid ?? 0,
    failed: r.failed ?? 0,
    lastAsked: r.last_asked ?? null,
  }));
}
