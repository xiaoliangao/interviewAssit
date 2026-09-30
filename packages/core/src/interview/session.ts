import type { ResponsibilityLevel, VerificationStatus } from '@assit/contract';
import type { Db } from '../db/index.js';
import { newId } from '../util/hash.js';
import {
  allReadiness, claimReadiness, readinessOf, recordReadiness, type ReadinessState,
} from './readiness.js';

/**
 * 面试会话与那条反向边（DESIGN §8.2 / §2.3）。
 *
 * 这是整个系统唯一的闭环：简历里的一条主张 → 被追问 → 答不上来 →
 * 准备度记为不足（下次模拟先问它、简历上标出来）→ 真实面试答砸的进复核清单，
 * 由你决定账本要不要改。
 *
 * 训练只改准备度，账本由人改（2026-09-30）：讲不清不等于没做过。
 * 没有这条边，前面所有东西只是一个花哨的岗位筛选器。
 */

export type SessionKind = 'mock' | 'real' | 'drill';

/**
 * 自评四档。由人填，不是模型判的。
 *
 * 模型可以给意见，但「我到底答上来没有」只有你知道 ——
 * 让模型判定会同时产生两种错误：把你答得好的判砸（于是一条讲得清的主张被标成准备不足），
 * 和把你糊弄过去的判过（于是那条主张带着「讲得清」留在简历上）。后者更贵。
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

export interface AnswerInput {
  turnId: string;
  answer: string;
  verdict: Verdict;
  modelFeedback?: string;
  /** 这一场是真实面试还是模拟。真实面试答砸会进复核清单 —— 见 readiness.ts 的 needsReview */
  sessionKind?: SessionKind;
}

export interface ReverseEdgeEffect {
  claimId: string;
  /** 反向边现在只改准备度。账本（责任等级、核实状态、核验日期）一个字不动 */
  field: 'readiness';
  /** 改前的准备度：untested / solid / shaky / failed */
  from: string;
  to: string;
  reason: string;
}

/**
 * 记录一次作答，并在需要时走反向边 —— 反向边只改**准备度**，不改账本。
 *
 * **讲不清不等于没做过。** 真实面试答砸是关于「你现在讲不讲得清」的最强证据，
 * 不是关于「你当年做没做」的证据，后者只有你自己能判。所以：
 *
 * - 自评写成一条准备度事件（`claim_readiness_events`），不进 `claim_events`
 * - 真实面试的 failed 进复核清单（主张账本里「待复核」），由人决定账本要不要改：
 *   维持 / 降责任等级（`claims:set-level`，要写理由）/ 转待确认
 * - solid 不碰 `last_verified`：那是核验日期，答得住不等于核验过
 *
 * 2026-09-30 之前这里会直接降责任等级、转待确认、刷 last_verified。
 * 那些旧改动留在 `claim_events` 里，逐条复核，不批量回滚（usecases/claims.ts 的 autoEdits）。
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
  // 不挂主张的问答（八股题）没有反向边；跳过不等于答不上来
  if (!turn?.claim_id || input.verdict === 'skipped') return [];
  const exists = db.prepare('SELECT 1 FROM claims WHERE id = ?').get(turn.claim_id);
  if (!exists) return [];

  const kind =
    input.sessionKind ??
    ((db.prepare('SELECT kind FROM interview_sessions WHERE id = ?').get(turn.session_id) as
      | { kind: SessionKind }
      | undefined)?.kind ?? 'mock');

  const before = claimReadiness(db, turn.claim_id).state;
  recordReadiness(db, {
    claimId: turn.claim_id,
    readiness: input.verdict,
    source: kind === 'real' ? 'real_interview' : 'mock_interview',
    turnId: input.turnId,
  });

  const reason =
    input.verdict === 'failed' && kind === 'real'
      ? '已记为准备不足，去主张账本复核这条要不要改'
      : input.verdict === 'solid'
        ? '被追问且答得住 —— 只记准备度，核验日期不跟着变'
        : input.verdict === 'failed'
          ? '模拟面试里答不上来，记为准备不足；账本不动'
          : '答得不踏实，记为准备不足；账本不动';
  return [{ claimId: turn.claim_id, field: 'readiness', from: before, to: input.verdict, reason }];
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
  /** 这场里被记成准备不足（failed / shaky）的主张。账本没动，动的是准备度 */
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
      `SELECT DISTINCT e.claim_id FROM claim_readiness_events e
        JOIN interview_turns t ON t.id = e.turn_id
        WHERE t.session_id = ? AND e.readiness IN ('failed','shaky')
        ORDER BY e.claim_id`,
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
  /** 这一场记下的准备度事件数。账本不再被训练改动，这里数的是准备度 */
  readinessChanges: number;
}

/** 面试会话列表。最近的在前 —— 你要复盘的永远是刚面完那场。 */
export function listSessions(db: Db, limit = 50): SessionRow[] {
  const rows = db
    .prepare(
      `SELECT s.*,
              (SELECT COUNT(*) FROM interview_turns t WHERE t.session_id = s.id) turns,
              (SELECT COUNT(*) FROM interview_turns t WHERE t.session_id = s.id AND t.verdict IS NOT NULL) answered,
              (SELECT COUNT(*) FROM interview_turns t WHERE t.session_id = s.id AND t.verdict = 'failed') failed,
              (SELECT COUNT(*) FROM claim_readiness_events e JOIN interview_turns t2 ON t2.id = e.turn_id
                WHERE t2.session_id = s.id) changes
         FROM interview_sessions s
        ORDER BY s.started_at DESC LIMIT ?`,
    )
    .all(limit) as any[];
  return rows.map((r) => ({
    id: r.id, kind: r.kind, label: r.label, jobId: r.job_id, recordingId: r.recording_id,
    startedAt: r.started_at, endedAt: r.ended_at,
    turns: r.turns, answered: r.answered, failed: r.failed, readinessChanges: r.changes,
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
  /** 当前准备度（准备度事件的投影）。和上面的计数不是一回事：计数是历史，这是现在 */
  readiness: ReadinessState;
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
  const ready = allReadiness(db);
  return rows.map((r) => ({
    claimId: r.id,
    fact: r.source_fact,
    level: r.responsibility_level,
    status: r.verification_status,
    asked: r.asked ?? 0,
    solid: r.solid ?? 0,
    failed: r.failed ?? 0,
    lastAsked: r.last_asked ?? null,
    readiness: readinessOf(ready, r.id).state,
  }));
}
