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
 *   责任等级不在这里改。
 *
 * 「参与 / 负责模块 / 主导方案或交付」是简历上最容易膨胀、也最容易在面试里
 * 被戳破的一栏。它只能由两件事改：真实面试答砸（自动降级，见 §8.2），
 * 或者你在复盘页撤销那次降级。放一个下拉框在这里，等于把这个系统
 * 唯一的反向边变成一个随手调的标签。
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
