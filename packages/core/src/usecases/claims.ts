import { ResponsibilityLevel } from '@assit/contract';
import type { Db } from '../db/index.js';
import { setClaimField, undoClaimEvent, type ClaimFieldChange } from '../facts/claims-write.js';
import { allReadiness, readinessOf, type ClaimReadiness } from '../interview/readiness.js';

/**
 * 主张确认工作台（DESIGN §5.2 / plan-v2 A1）。
 *
 * 「扫仓库 → 出候选 → 确认 → 进简历」的倒数第二步。
 *
 * 这一层的边界只有一条，但它是整个账本的地基：
 *
 *   责任等级只有一条改法，而且要写理由（`setLevel`）。
 *
 * 「参与 / 负责模块 / 主导方案或交付」是简历上最容易膨胀、也最容易在面试里
 * 被戳破的一栏。训练不改它（2026-09-30 起，DESIGN §8.2）—— 讲不清不等于没做过；
 * 要改只能是人看过证据之后，在这里写一句为什么。一个不要理由的下拉框，
 * 会让这一栏退化成一个随手调的标签。
 */

export interface ClaimRow {
  id: string;
  sourceFact: string;
  wording: string | null;
  level: string;
  status: string;
  boundary: string;
  visibility: string;
  lastVerified: string | null;
  tags: string[];
  riskNotes: string | null;
  /** 代码证据里的模块与占比 —— 「团队成果 vs 我的贡献」就是这块算出来的 */
  evidence: {
    repo: string | null;
    modules: string[];
    prs: string[];
    commits: string[];
    filesTouched: string[];
    authorShare: number | null;
  } | null;
  /** 复核清单：决策 / 难点 / 验证 / 结果。空的那几项就是你面试前要补的 */
  details: { key: string; label: string; value: string | null }[];
  /** 指标里还标着「待补」的 */
  pendingMetrics: string[];
  sourcePath: string | null;
  /** 状态变更历史，最近在前 */
  events: ClaimEventRow[];
  /**
   * 备战状态：被追问时现在讲不讲得清。和上面四个事实维度正交 ——
   * 训练只改它，账本由人改（DESIGN §8.2）
   */
  readiness: ClaimReadiness;
}

export interface ClaimEventRow {
  id: number;
  field: string;
  from: string | null;
  to: string | null;
  source: string;
  note: string | null;
  occurredAt: string;
}

const DETAIL_LABELS: [string, string][] = [
  ['decision', '为什么这么做（决策）'],
  ['difficulty', '难点在哪'],
  ['verification', '怎么验证的'],
  ['result', '结果是什么'],
];

function parse<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== 'string' || !raw.trim()) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function listClaims(db: Db): ClaimRow[] {
  const rows = db
    .prepare(
      `SELECT id, source_fact, candidate_wording, responsibility_level, verification_status,
              boundary, visibility, last_verified, tags, risk_notes, code_evidence,
              interview_details, metrics, source_path
         FROM claims
        ORDER BY CASE verification_status
                   WHEN '待确认' THEN 0 WHEN '已过期' THEN 1
                   WHEN '已确认' THEN 2 ELSE 3 END, id`,
    )
    .all() as Record<string, unknown>[];

  const evs = db
    .prepare(
      `SELECT id, claim_id, field, old_value, new_value, source, note, occurred_at
         FROM claim_events ORDER BY occurred_at DESC, id DESC`,
    )
    .all() as Record<string, any>[];
  // 一次算完：每行查一次就是 N+1
  const ready = allReadiness(db);

  return rows.map((r) => {
    const ev = parse<Record<string, any> | null>(r.code_evidence, null);
    const details = parse<Record<string, string>>(r.interview_details, {});
    const metrics = parse<Record<string, any>[]>(r.metrics, []);
    return {
      id: String(r.id),
      sourceFact: String(r.source_fact),
      wording: (r.candidate_wording as string) ?? null,
      level: String(r.responsibility_level),
      status: String(r.verification_status),
      boundary: String(r.boundary ?? ''),
      visibility: String(r.visibility),
      lastVerified: (r.last_verified as string) ?? null,
      tags: parse<string[]>(r.tags, []),
      riskNotes: (r.risk_notes as string) ?? null,
      evidence: ev
        ? {
            repo: ev.repo ?? null,
            modules: ev.modules ?? [],
            prs: ev.prs ?? [],
            commits: ev.commits ?? [],
            filesTouched: ev.files_touched ?? [],
            authorShare: typeof ev.author_share_in_pr === 'number' ? ev.author_share_in_pr : null,
          }
        : null,
      details: DETAIL_LABELS.map(([key, label]) => ({
        key,
        label,
        value: details[key]?.trim() ? details[key]! : null,
      })),
      pendingMetrics: metrics
        .filter((m) => m?.status === '待补')
        .map((m) => String(m.name ?? '(未命名指标)')),
      sourcePath: (r.source_path as string) ?? null,
      events: evs
        .filter((e) => e.claim_id === r.id)
        .map((e) => ({
          id: e.id,
          field: e.field,
          from: e.old_value,
          to: e.new_value,
          source: e.source,
          note: e.note,
          occurredAt: e.occurred_at,
        })),
      readiness: readinessOf(ready, String(r.id)),
    };
  });
}

export const CLAIM_STATUSES = ['已确认', '待确认', '已过期', '不采用'] as const;
export type ClaimStatus = (typeof CLAIM_STATUSES)[number];

/**
 * 改状态。走 `setClaimField`，所以库、事件、文件三者同生共死。
 *
 * `note` 不是可选的修饰：三个月后你看到一条「不采用」，
 * 唯一能救你的就是当时写下的那句为什么。
 */
export function setStatus(db: Db, claimId: string, status: ClaimStatus, note?: string): ClaimFieldChange | null {
  if (!(CLAIM_STATUSES as readonly string[]).includes(status)) {
    throw new Error(`状态只能是 ${CLAIM_STATUSES.join(' / ')}`);
  }
  return setClaimField(db, claimId, 'verification_status', status, {
    source: 'manual',
    note: note?.trim() || `人工改为「${status}」`,
  });
}

/**
 * 改简历措辞。
 *
 * 只能动措辞，动不了责任等级 —— 账本写「参与」，简历里就不许出现「主导」。
 * 这条约束在改写模型那一侧也有一份（§5.6），两边都要有：
 * 一个能被人手工绕开的约束，等于只在演示里成立。
 */
export function setWording(db: Db, claimId: string, wording: string): ClaimFieldChange | null {
  const text = wording.trim();
  if (!text) throw new Error('措辞不能为空。不想用这条就把状态改成「不采用」。');
  return setClaimField(db, claimId, 'candidate_wording', text, {
    source: 'manual',
    note: '改了简历措辞',
  });
}

const LEVELS = ResponsibilityLevel.options;

/**
 * 改责任等级。**唯一的写路径，理由必填。**
 *
 * 训练不再改它（DESIGN §8.2）：真实面试答砸只会记准备不足、进复核清单，
 * 要不要降级由人看过之后在这里定。理由是这条改动唯一能在三个月后
 * 说清「当时为什么」的东西 —— 这一栏又恰恰是面试里最容易被戳破的一栏。
 */
export function setLevel(db: Db, claimId: string, level: ResponsibilityLevel, note: string): ClaimFieldChange | null {
  const why = note?.trim();
  if (!why) throw new Error('写清楚为什么改 —— 这是账本里最容易在面试里被戳破的一栏');
  if (!LEVELS.includes(level)) throw new Error(`责任等级只能是 ${LEVELS.join(' / ')}`);
  return setClaimField(db, claimId, 'responsibility_level', level, { source: 'manual', note: why });
}

/** 撤销一条状态变更：新增反向事件，不删旧的。 */
export function undo(db: Db, eventId: number, note?: string): ClaimFieldChange | null {
  return undoClaimEvent(db, eventId, note?.trim() || '人工撤销');
}

export interface ClaimStats {
  total: number;
  byStatus: Record<string, number>;
  /** 能进简历的：已确认 */
  usable: number;
  /** 有代码证据的 */
  withEvidence: number;
  /** 复核清单四项全空的 —— 这些主张面试一追问就散 */
  noDetails: number;
}

export function claimStats(db: Db): ClaimStats {
  const rows = listClaims(db);
  const byStatus: Record<string, number> = {};
  for (const r of rows) byStatus[r.status] = (byStatus[r.status] ?? 0) + 1;
  return {
    total: rows.length,
    byStatus,
    usable: byStatus['已确认'] ?? 0,
    withEvidence: rows.filter((r) => r.evidence && (r.evidence.modules.length || r.evidence.commits.length)).length,
    noDetails: rows.filter((r) => r.details.every((d) => d.value === null)).length,
  };
}

// ── 训练过去自动改过的账本（2026-09-30 之前的 recordAnswer）───────────────

export interface AutoEditRow {
  eventId: number;
  claimId: string;
  sourceFact: string;
  field: 'responsibility_level' | 'verification_status';
  from: string | null;
  to: string | null;
  source: string;
  occurredAt: string;
  /** evidence_ref：那一轮问答 */
  turnId: string | null;
  review: { decision: 'kept' | 'reverted'; note: string | null; reviewedAt: string } | null;
}

const AUTO_WHERE = `e.source IN ('real_interview','mock_interview')
   AND e.field IN ('responsibility_level','verification_status')`;

/**
 * 训练曾经自动改过的账本记录，逐条列出来等人复核。
 *
 * **没有「全部撤销」。** 没有证据不能批量反推原责任等级（plan §2.2）：
 * 当年那次降级可能是对的 —— 你确实只做了一个模块。一条一条看，
 * 看过的留下处置（维持 / 撤销 + 理由），「看过并维持」和「没看过」分得开。
 */
export function autoEdits(db: Db): AutoEditRow[] {
  const rows = db
    .prepare(
      `SELECT e.id, e.claim_id, c.source_fact, e.field, e.old_value, e.new_value, e.source,
              e.occurred_at, e.evidence_ref, r.decision, r.note rnote, r.reviewed_at
         FROM claim_events e
         LEFT JOIN claims c ON c.id = e.claim_id
         LEFT JOIN claim_event_reviews r ON r.event_id = e.id
        WHERE ${AUTO_WHERE}
        ORDER BY e.id DESC`,
    )
    .all() as Record<string, any>[];
  return rows.map((r) => ({
    eventId: r.id,
    claimId: r.claim_id,
    sourceFact: r.source_fact ?? '(主张已不在库里)',
    field: r.field,
    from: r.old_value,
    to: r.new_value,
    source: r.source,
    occurredAt: r.occurred_at,
    turnId: r.evidence_ref ?? null,
    review: r.decision ? { decision: r.decision, note: r.rnote ?? null, reviewedAt: r.reviewed_at } : null,
  }));
}

/**
 * 复核一条训练自动改过的记录。
 *
 * - `reverted`：追加一条补偿事件把值改回去（`undoClaimEvent`，不删旧事件），再记处置
 * - `kept`：只记处置，账本不动
 *
 * 一条只复核一次：第二次报错，而不是悄悄覆盖第一次的决定
 */
export function reviewAutoEdit(db: Db, eventId: number, decision: 'kept' | 'reverted', note: string): void {
  // 理由必填，和 setLevel / reviseReadiness 同一条规矩：这三条都是人在改账本或补偿账本，
  // 「维持」也是一个判断 —— 说不清为什么维持，和没看过分不开
  const why = note?.trim();
  if (!why) throw new Error('写清楚为什么这么处置 —— 维持也是一个判断，说不清理由和没看过分不开');
  if (decision !== 'kept' && decision !== 'reverted') throw new Error('处置只能是维持或撤销');
  const ev = db.prepare(`SELECT e.id FROM claim_events e WHERE e.id = ? AND ${AUTO_WHERE}`).get(eventId);
  if (!ev) throw new Error(`事件 #${eventId} 不是训练自动改过的记录，这里不处置它`);
  const done = db
    .prepare('SELECT decision, reviewed_at FROM claim_event_reviews WHERE event_id = ?')
    .get(eventId) as { decision: string; reviewed_at: string } | undefined;
  if (done) {
    throw new Error(
      `事件 #${eventId} 已经复核过（${done.decision === 'kept' ? '维持' : '撤销'}，${done.reviewed_at.slice(0, 10)}）。` +
        '要改就在主张账本里直接改那一栏，并写清理由。',
    );
  }
  if (decision === 'reverted') {
    // 先改账本再记处置：撤销失败（文件写不进去等）就不留一条「已撤销」的假记录
    undoClaimEvent(db, eventId, why);
  }
  db.prepare('INSERT INTO claim_event_reviews (event_id, decision, note) VALUES (?,?,?)').run(eventId, decision, why);
}
