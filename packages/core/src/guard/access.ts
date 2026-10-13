import type { Db } from '../db/index.js';
import { todayLocal } from '../util/paths.js';

/**
 * 平台访问闸门（DESIGN §4.4）。
 *
 * 语义抄自 BossHunter 的 `PlatformAccessGuard`，代码自己写（那个仓库是
 * PolyForm Noncommercial，见 vendor/THIRD_PARTY_NOTICES.md）。
 *
 * 两条不能动的规矩：
 *
 * 1. 记账在开页之前。 先 `reserve` 再导航。反过来的话，崩在半路的那次
 *    不算数，于是「崩溃 → 重试」的循环能完整绕开预算 —— 而那恰好是
 *    出问题时最常见的模式。
 * 2. 命中风控立刻上锁，且默认只能手动解。 「等一小时自动重试」
 *    正是最该避免的行为：对方刚告诉你它注意到你了。
 */

export type LockKind =
  | 'code_37'
  | 'captcha'
  | 'login_wall'
  | 'rate_limited'
  | 'unknown_page'
  | 'manual';

export const GLOBAL = '*';

export class GuardBlocked extends Error {
  constructor(
    readonly platform: string,
    readonly reason: string,
    readonly kind: 'locked' | 'budget' | 'first_run',
  ) {
    super(reason);
    this.name = 'GuardBlocked';
  }
}

export interface Budget {
  dailyPages: number;
  perStage?: Record<string, number>;
}

export const DEFAULT_BUDGET: Budget = {
  // 一天 120 页对个人求职足够 —— 你投不完 2000 个岗位（DESIGN §14 纪律三）。
  // 定得低不是保守：超过这个量本身就说明用法跑偏了。
  dailyPages: 120,
  perStage: { list: 40, detail: 100 },
};

interface SafetyRow {
  platform: string;
  locked: number;
  lock_reason: string | null;
  lock_kind: string | null;
  locked_at: string | null;
  unlock_after: string | null;
  hits: number;
  first_run_cleared_at: string | null;
  first_run_cleared_note: string | null;
}

export interface LockState {
  platform: string;
  locked: boolean;
  reason: string | null;
  kind: LockKind | null;
  lockedAt: string | null;
  unlockAfter: string | null;
  hits: number;
}

function row(db: Db, platform: string): SafetyRow | undefined {
  return db.prepare('SELECT * FROM platform_safety_state WHERE platform = ?').get(platform) as
    | SafetyRow
    | undefined;
}

function toState(r: SafetyRow | undefined, platform: string): LockState {
  if (!r) {
    return { platform, locked: false, reason: null, kind: null, lockedAt: null, unlockAfter: null, hits: 0 };
  }
  // unlock_after 到点了就当没锁。注意不清库 —— 锁过这件事本身是历史，
  // hits 一直累加，让「这个平台今年被风控过 5 次」可查。
  const expired = r.unlock_after !== null && r.unlock_after <= new Date().toISOString();
  return {
    platform: r.platform,
    locked: Boolean(r.locked) && !expired,
    reason: r.lock_reason,
    kind: (r.lock_kind as LockKind) ?? null,
    lockedAt: r.locked_at,
    unlockAfter: r.unlock_after,
    hits: r.hits,
  };
}

export function lockState(db: Db, platform: string): LockState {
  return toState(row(db, platform), platform);
}

/** 全局锁 + 平台锁，哪个响都算。 */
export function effectiveLock(db: Db, platform: string): LockState | null {
  const g = toState(row(db, GLOBAL), GLOBAL);
  if (g.locked) return g;
  const p = toState(row(db, platform), platform);
  return p.locked ? p : null;
}

// ── 首轮闸门 ──────────────────────────────────────────────────────────
//
// 一个平台的第一次采集是最容易出事的一次：城市码对不对、matcher 认不认得
// 这版响应、风控会不会直接弹 —— 全是未验证的。所以第一次只开一页列表、只收一条，
// 再开那一条的详情页。
//
// 详情页那一页是 2026-10-13 加的（用户：「信息不够全」）：以前首轮只开列表，收进来的只有卡片上的摘要
// （职位名、「4天/周」「本科」），薪资、JD 全文都没有 —— 你要确认的是「采回来的东西长什么样」，
// 而读详情页那一段在确认之前从没跑过。所以按页的种类数：列表 1 页、详情 1 页。

/** 首轮每一种页（列表、详情）只准开这么多 / 只收这么多条。是 1，不是「少一点」。 */
export const FIRST_RUN_PAGES = 1;
export const FIRST_RUN_POSTINGS = 1;

export interface FirstRunState {
  platform: string;
  /** 还在首轮闸门里 */
  pending: boolean;
  clearedAt: string | null;
  clearedNote: string | null;
  /** 已经跑过几次（留档证据）。0 次就放行是没有意义的 */
  attempts: number;
}

export function firstRunState(db: Db, platform: string): FirstRunState {
  const r = row(db, platform);
  // 开到登录页的那一页不算：什么都没看到，没有可确认的东西；不然登录之后再采，闸门说「首次采集待确认」，
  // 你只能对着空结果点确认。今天的页数照算（usedToday 不看 outcome）
  const attempts = (
    db
      .prepare("SELECT COUNT(*) n FROM platform_access_events WHERE platform = ? AND outcome IS NOT 'login'")
      .get(platform) as { n: number }
  ).n;
  return {
    platform,
    pending: !r?.first_run_cleared_at,
    clearedAt: r?.first_run_cleared_at ?? null,
    clearedNote: r?.first_run_cleared_note ?? null,
    attempts,
  };
}

export class FirstRunNotReviewed extends Error {
  constructor(readonly platform: string) {
    super(
      `${platform} 尚未进行首次采集，暂无可确认的结果。\n` +
        '  请先采集一次（只打开 1 页列表、收录 1 条并读取它的详情页），查看结果后再确认。',
    );
    this.name = 'FirstRunNotReviewed';
  }
}

/**
 * 放行首轮。只能由人调用，而且要求确实跑过。
 *
 * 刻意不做成「成功一次就自动解」：那样它只是个计数器。
 * 闸门的全部意义是「在开大水龙头之前，你真的看了一眼流出来的是什么」。
 */
export function blessFirstRun(db: Db, platform: string, note = ''): FirstRunState {
  const st = firstRunState(db, platform);
  if (st.attempts === 0) throw new FirstRunNotReviewed(platform);
  db.prepare(
    `INSERT INTO platform_safety_state (platform, locked, hits, first_run_cleared_at, first_run_cleared_note)
     VALUES (?, 0, 0, datetime('now'), ?)
     ON CONFLICT(platform) DO UPDATE SET
       first_run_cleared_at = datetime('now'),
       first_run_cleared_note = excluded.first_run_cleared_note`,
  ).run(platform, note.trim() || null);
  return firstRunState(db, platform);
}

/** 撤回放行，把平台退回首轮闸门。换了账号、换了机器、隔了很久没跑都值得重来一次。 */
export function revokeFirstRun(db: Db, platform: string): void {
  db.prepare(
    `UPDATE platform_safety_state SET first_run_cleared_at = NULL, first_run_cleared_note = NULL
      WHERE platform = ?`,
  ).run(platform);
}

/**
 * 这个平台此刻还能开几页这一种页。首轮时是「1 减去这一种已经开过的」，可能是 0。
 * 详情页单算；别的（列表、没写 stage 的）都按列表算 —— 不写 stage 不是多开一页的口子
 */
export function firstRunPagesLeft(db: Db, platform: string, stage?: string): number {
  const st = firstRunState(db, platform);
  if (!st.pending) return Number.POSITIVE_INFINITY;
  const detail = stage === 'detail';
  const used = (db.prepare(
    `SELECT COUNT(*) n FROM platform_access_events
      WHERE platform = ? AND outcome IS NOT 'login' AND ${detail ? "stage = 'detail'" : "stage IS NOT 'detail'"}`,
  ).get(platform) as { n: number }).n;
  return Math.max(0, FIRST_RUN_PAGES - used);
}

export function usedToday(db: Db, platform: string, stage?: string): number {
  const day = todayLocal();
  const sql = stage
    ? `SELECT COUNT(*) n FROM platform_access_events
        WHERE platform = ? AND stage = ? AND date(occurred_at, 'localtime') = ?`
    : `SELECT COUNT(*) n FROM platform_access_events
        WHERE platform = ? AND date(occurred_at, 'localtime') = ?`;
  const args = stage ? [platform, stage, day] : [platform, day];
  return (db.prepare(sql).get(...args) as { n: number }).n;
}

/** 今天做过几次这个动作（自动投递在 BOSS 上打了几次招呼：每次点之前记一笔 `greet`） */
export function actionsToday(db: Db, platform: string, action: string): number {
  return (db.prepare(
    `SELECT COUNT(*) n FROM platform_access_events
      WHERE platform = ? AND action = ? AND date(occurred_at, 'localtime') = ?`,
  ).get(platform, action, todayLocal()) as { n: number }).n;
}

export interface ReserveInput {
  stage?: string;
  action?: string;
  budget?: Budget;
  /** 跳过首轮闸门。只有闸门自己的自检会用，采集路径永远不传 */
  skipFirstRun?: boolean;
}

/**
 * 申请开一页。必须在真的导航之前调用。
 *
 * 通过就已经记了一笔账；后面无论成功、失败还是进程被杀，这一页都算用过了。
 */
export function reserve(db: Db, platform: string, input: ReserveInput = {}): void {
  const lock = effectiveLock(db, platform);
  if (lock) {
    throw new GuardBlocked(
      platform,
      `${lock.platform === GLOBAL ? '全部平台的' : `${lock.platform} `}采集已暂停（${lock.kind ?? '未知'}）：${lock.reason ?? ''}\n` +
        '需手动恢复，不会自动解除。',
      'locked',
    );
  }

  // 首轮闸门排在预算前面：它比「今天开了几页」更强，而且要给出完全不同的话。
  // 「达到上限」你会想明天再来；「首轮没放行」你要做的是去看那一条。
  if (!input.skipFirstRun && platform !== GLOBAL && firstRunPagesLeft(db, platform, input.stage) <= 0) {
    throw new GuardBlocked(
      platform,
      `${platform} 首次采集待确认。\n` +
        '  请在岗位池中查看采集到的岗位，确认无误后在「今日」中确认，之后恢复正常采集。',
      'first_run',
    );
  }

  const budget = input.budget ?? DEFAULT_BUDGET;
  const total = usedToday(db, platform);
  if (total >= budget.dailyPages) {
    throw new GuardBlocked(platform, `${platform} 今天已开 ${total} 页，达到上限 ${budget.dailyPages}`, 'budget');
  }
  if (input.stage && budget.perStage?.[input.stage] !== undefined) {
    const limit = budget.perStage[input.stage]!;
    const used = usedToday(db, platform, input.stage);
    if (used >= limit) {
      throw new GuardBlocked(
        platform,
        `${platform} 的 ${input.stage} 今天已开 ${used} 页，达到上限 ${limit}`,
        'budget',
      );
    }
  }

  db.prepare(
    `INSERT INTO platform_access_events (platform, stage, action, occurred_at)
     VALUES (?,?,?,datetime('now'))`,
  ).run(platform, input.stage ?? null, input.action ?? null);
}

/** 记录这一页的结果。只是观测，不影响预算 —— 预算在 reserve 时就扣了。 */
export function record(db: Db, platform: string, outcome: string, detail?: string): void {
  db.prepare(
    `UPDATE platform_access_events SET outcome = ?, detail = ?
      WHERE id = (SELECT MAX(id) FROM platform_access_events WHERE platform = ?)`,
  ).run(outcome, detail ?? null, platform);
}

export interface TripOptions {
  /** 锁全局而不是单平台。只在信号明显跨平台时用（比如整个网络被标记） */
  global?: boolean;
  /** 自动解锁时间。默认不设 —— 风控命中就该人来看一眼 */
  unlockAfter?: string;
}

/** 命中风控：立刻上锁。绝不尝试绕过。 */
export function trip(
  db: Db,
  platform: string,
  kind: LockKind,
  reason: string,
  opts: TripOptions = {},
): LockState {
  const target = opts.global ? GLOBAL : platform;
  db.prepare(
    `INSERT INTO platform_safety_state (platform, locked, lock_reason, lock_kind, locked_at, unlock_after, hits)
     VALUES (?, 1, ?, ?, datetime('now'), ?, 1)
     ON CONFLICT(platform) DO UPDATE SET
       locked = 1, lock_reason = excluded.lock_reason, lock_kind = excluded.lock_kind,
       locked_at = excluded.locked_at, unlock_after = excluded.unlock_after,
       hits = platform_safety_state.hits + 1`,
  ).run(target, reason, kind, opts.unlockAfter ?? null);
  record(db, platform, 'blocked', `${kind}: ${reason}`);
  return lockState(db, target);
}

/** 人工解锁。hits 不清 —— 「这个平台被风控过几次」是要能查的。 */
export function clearLock(db: Db, platform: string): void {
  db.prepare(
    `UPDATE platform_safety_state
        SET locked = 0, lock_reason = NULL, lock_kind = NULL, unlock_after = NULL
      WHERE platform = ?`,
  ).run(platform);
}

export interface GuardStatus extends LockState {
  usedToday: number;
  dailyLimit: number;
  byStage: { stage: string; used: number; limit: number | null }[];
  firstRun: FirstRunState;
}

export function guardStatus(db: Db, platform: string, budget = DEFAULT_BUDGET): GuardStatus {
  const st = lockState(db, platform);
  const seen = db
    .prepare(
      `SELECT DISTINCT stage FROM platform_access_events
        WHERE platform = ? AND stage IS NOT NULL AND date(occurred_at, 'localtime') = ?`,
    )
    .all(platform, todayLocal()) as { stage: string }[];
  const stages = new Set([...Object.keys(budget.perStage ?? {}), ...seen.map((r) => r.stage)]);
  return {
    ...st,
    firstRun: firstRunState(db, platform),
    usedToday: usedToday(db, platform),
    dailyLimit: budget.dailyPages,
    byStage: [...stages].map((s) => ({
      stage: s,
      used: usedToday(db, platform, s),
      limit: budget.perStage?.[s] ?? null,
    })),
  };
}
