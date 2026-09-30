import type { Db } from '../db/index.js';

/**
 * 准备度（readiness，DESIGN §2.3 / §8.2）：被追问时你**现在**讲不讲得清。
 *
 * 四个维度各管一件事，不能互相顶替：
 *   verification_status 事实核没核过 / responsibility_level 当年的责任 /
 *   readiness 现在讲不讲得清 / visibility 能披露到哪
 *
 * 训练（自评）只改这一个。**讲不清不等于没做过** —— 真实面试答砸是关于
 * 「你现在讲不讲得清」的最强证据，不是关于「你当年做没做」的证据，后者只有你自己能判。
 *
 * 准备度是 `claim_readiness_events` 的投影，不是一个字段：
 *   - 不进 `claim_events`：那是事实变更账本，简历过没过时、文件落没落后都读它，
 *     自评混进去会让所有简历版本亮「已过时」（迁移 0025 的注释写了全部理由）
 *   - 不写回主张文件：它会变、会过期，不是「事实」
 */

export type ReadinessValue = 'solid' | 'shaky' | 'failed';
export type ReadinessState = 'untested' | ReadinessValue;
export type ReadinessSource = 'real_interview' | 'mock_interview' | 'manual';

export interface ReadinessCounts {
  solid: number;
  shaky: number;
  failed: number;
}

export interface ClaimReadiness {
  claimId: string;
  /** 最近一条事件的值；一条都没有 = untested（没被问过，不欠任何判断） */
  state: ReadinessState;
  lastTestedAt: string | null;
  lastSource: ReadinessSource | null;
  /** 最近一次被问到的那一场（manual 事件没有场次） */
  lastSessionLabel: string | null;
  /** 分开数：真实面试的一次 failed 比模拟里的十次都重 */
  real: ReadinessCounts;
  mock: ReadinessCounts;
  /**
   * 复核清单的入口：最近一次真实面试的 failed 之后，人还没做过任何决定（manual 事件）。
   *
   * 被下一次模拟答住**不**清掉 —— 那是训练，不是人的决定。账本要不要改，
   * 只能是人看过之后说了算：维持 / 改责任等级 / 转待确认 / 我复习过了，都是 manual。
   */
  needsReview: boolean;
}

interface EventRow {
  id: number;
  claim_id: string;
  readiness: ReadinessValue;
  source: ReadinessSource;
  occurred_at: string;
  session_label: string | null;
}

const zero = (): ReadinessCounts => ({ solid: 0, shaky: 0, failed: 0 });

function untested(claimId: string): ClaimReadiness {
  return {
    claimId, state: 'untested', lastTestedAt: null, lastSource: null, lastSessionLabel: null,
    real: zero(), mock: zero(), needsReview: false,
  };
}

/** 一条主张的事件按 id 升序喂进来，折成投影 */
function project(claimId: string, events: EventRow[]): ClaimReadiness {
  if (events.length === 0) return untested(claimId);
  const r = untested(claimId);
  // 最近一次真实面试答砸的位置；它之后出现 manual 就算人做过决定
  let lastRealFail = -1;
  let lastManual = -1;
  events.forEach((e, i) => {
    if (e.source === 'real_interview') r.real[e.readiness] += 1;
    else if (e.source === 'mock_interview') r.mock[e.readiness] += 1;
    if (e.source === 'real_interview' && e.readiness === 'failed') lastRealFail = i;
    if (e.source === 'manual') lastManual = i;
  });
  const last = events[events.length - 1]!;
  r.state = last.readiness;
  r.lastTestedAt = last.occurred_at;
  r.lastSource = last.source;
  // 最近一次「被问到」的场次：manual 事件没有场次，往前找
  r.lastSessionLabel = [...events].reverse().find((e) => e.session_label)?.session_label ?? null;
  r.needsReview = lastRealFail >= 0 && lastManual < lastRealFail;
  return r;
}

const SELECT = `
  SELECT e.id, e.claim_id, e.readiness, e.source, e.occurred_at, s.label session_label
    FROM claim_readiness_events e
    LEFT JOIN interview_turns t ON t.id = e.turn_id
    LEFT JOIN interview_sessions s ON s.id = t.session_id`;

export function claimReadiness(db: Db, claimId: string): ClaimReadiness {
  const events = db.prepare(`${SELECT} WHERE e.claim_id = ? ORDER BY e.id`).all(claimId) as EventRow[];
  return project(claimId, events);
}

/** 列表页一次算完，别每行查一次 */
export function allReadiness(db: Db): Map<string, ClaimReadiness> {
  const events = db.prepare(`${SELECT} ORDER BY e.claim_id, e.id`).all() as EventRow[];
  const byClaim = new Map<string, EventRow[]>();
  for (const e of events) {
    const list = byClaim.get(e.claim_id);
    if (list) list.push(e);
    else byClaim.set(e.claim_id, [e]);
  }
  const out = new Map<string, ClaimReadiness>();
  for (const [id, list] of byClaim) out.set(id, project(id, list));
  return out;
}

/** 没被问过的主张也要有一行：取不到就是 untested */
export function readinessOf(all: Map<string, ClaimReadiness>, claimId: string): ClaimReadiness {
  return all.get(claimId) ?? untested(claimId);
}

export interface RecordReadinessInput {
  claimId: string;
  readiness: ReadinessValue;
  source: ReadinessSource;
  turnId?: string | null;
  note?: string | null;
}

const VALUES: ReadinessValue[] = ['solid', 'shaky', 'failed'];

/** 记一条准备度事件。返回事件 id。只增不改 —— 撤销也是追加一条 */
export function recordReadiness(db: Db, input: RecordReadinessInput): number {
  if (!VALUES.includes(input.readiness)) {
    throw new Error(`准备度只能是 ${VALUES.join(' / ')}`);
  }
  const exists = db.prepare('SELECT 1 FROM claims WHERE id = ?').get(input.claimId);
  if (!exists) throw new Error(`找不到主张 ${input.claimId}。先跑一次同步让它进库。`);
  const r = db
    .prepare(
      `INSERT INTO claim_readiness_events (claim_id, readiness, source, turn_id, note)
       VALUES (?,?,?,?,?)`,
    )
    .run(input.claimId, input.readiness, input.source, input.turnId ?? null, input.note ?? null);
  return Number(r.lastInsertRowid);
}

/**
 * 人的补偿事件：撤销一次自评、「事实没错只是没讲好」、或「我复习过了」。
 *
 * `note` 必填：说不清为什么改的补偿，三个月后和一次误点分不开。
 * 不复用 `undoClaimEvent` —— 它只认四个文件字段，会正确地拒绝准备度，别去放宽它
 */
export function reviseReadiness(
  db: Db,
  input: { claimId: string; readiness: ReadinessValue; note: string },
): number {
  const note = input.note?.trim();
  if (!note) throw new Error('写清楚为什么改准备度 —— 说不清理由的补偿和一次误点分不开');
  return recordReadiness(db, { claimId: input.claimId, readiness: input.readiness, source: 'manual', note });
}
