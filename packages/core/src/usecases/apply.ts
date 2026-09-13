import type { Db } from '../db/index.js';
import { APPLICATION_EVENT_TYPES, logApplicationEvent, projectStatus } from '../apply/index.js';

/**
 * 投递事件：三条写入路（邮件提议 / 手动 / 扩展）共用的读写。
 *
 * 一条不能松的规矩在这里体现：**未确认的事件不改投递状态、不进漏斗。**
 * 邮件分类一定会误判，而「一封『很遗憾』可能是另一个岗位的」。
 * 所以 `confirmed` 是显式参数，而不是某个默认值顺手带出来的。
 */

export interface AddEventInput {
  applicationId: string;
  type: string;
  /** 谁写的：`user` / `email` / `extension` */
  source?: string;
  occurredAt?: string;
  detail?: string;
  /** 不传就是已确认 —— 人亲手敲下的这一条，敲下去本身就是那次确认 */
  confirmed?: boolean;
  evidenceRef?: string;
}

export function addEvent(db: Db, input: AddEventInput): void {
  if (!input.applicationId) throw new Error('要说明是哪一条投递');
  if (!input.type) throw new Error(`事件类型必填：${APPLICATION_EVENT_TYPES.join(' / ')}`);
  logApplicationEvent(db, input.applicationId, {
    type: input.type,
    source: input.source ?? 'user',
    occurredAt: input.occurredAt ? new Date(input.occurredAt).toISOString() : undefined,
    detail: input.detail,
    confirmed: input.confirmed ?? true,
    evidenceRef: input.evidenceRef,
  });
}

export interface EventRow {
  id: number;
  type: string;
  source: string;
  confirmed: boolean;
  occurredAt: string;
  /** 进库时间。和发生时间分开：前者是审计，后者是事实 */
  recordedAt: string | null;
  /** 驳回时间。**行留着** —— 去重证据在这里，「为什么没有这条」也在这里 */
  rejectedAt: string | null;
  detail: string | null;
}

/** 一条投递的时间线。**未确认的也要列出来** —— 藏起来等于替人做了决定。 */
export function listEvents(db: Db, applicationId: string): EventRow[] {
  const rows = db
    .prepare(
      `SELECT id, event_type, source, confirmed_by_user, occurred_at, recorded_at, rejected_at, detail
         FROM application_events WHERE application_id = ? ORDER BY occurred_at, id`,
    )
    .all(applicationId) as {
    id: number; event_type: string; source: string; confirmed_by_user: number;
    occurred_at: string; recorded_at: string | null; rejected_at: string | null;
    detail: string | null;
  }[];
  return rows.map((r) => ({
    id: r.id,
    type: r.event_type,
    source: r.source,
    confirmed: r.confirmed_by_user === 1,
    occurredAt: r.occurred_at,
    recordedAt: r.recorded_at,
    rejectedAt: r.rejected_at,
    detail: r.detail,
  }));
}

export interface ConfirmResult {
  applicationId: string;
  type: string;
}

/**
 * 确认一条事件：投递状态跟着变。
 *
 * 两句 UPDATE 必须在一个事务里 —— 中间断电的后果是「事件显示已确认，
 * 而投递还停在上一个状态」，那种不一致没有任何提示，只会让你以为自己记错了。
 */
export function confirmEvent(db: Db, eventId: number): ConfirmResult {
  const ev = db
    .prepare('SELECT application_id, event_type, confirmed_by_user c FROM application_events WHERE id = ?')
    .get(eventId) as { application_id: string; event_type: string; c: number } | undefined;
  if (!ev) throw new Error(`找不到事件 ${eventId}`);
  // 幂等：重复确认同一条不产生第二次影响
  db.transaction(() => {
    db.prepare('UPDATE application_events SET confirmed_by_user = 1, rejected_at = NULL WHERE id = ?')
      .run(eventId);
    // **按发生时间归约，不是把状态设成这次确认的类型**（R04）：
    // 补确认一封更早的邮件不该让「我现在走到哪了」倒退。
    projectStatus(db, ev.application_id);
  })();
  return { applicationId: ev.application_id, type: ev.event_type };
}

/**
 * 驳回一条提议：**软删除**（code-review R05）。
 *
 * 原来是物理删除，而去重证据（message-id）恰好只存在这一行里 ——
 * 于是同一封信再扫一次又会写回来：你驳回的东西自己长回来，
 * 而且看不出为什么。留着这一行，去重继续成立，
 * 「我当时为什么不要这条」也还查得到。
 *
 * 已确认的事件驳回不了：那是你亲手点过的事，要改用撤销语义的新事件。
 */
export function rejectEvent(db: Db, eventId: number, at = new Date()): boolean {
  const r = db
    .prepare(
      `UPDATE application_events SET rejected_at = ?
        WHERE id = ? AND confirmed_by_user = 0 AND rejected_at IS NULL`,
    )
    .run(at.toISOString(), eventId);
  return r.changes > 0;
}

export interface ApplicationBrief {
  id: string;
  company: string;
  title: string;
}

/** 一条投递的抬头。日历、快照、备战页都要它。 */
export function brief(db: Db, applicationId: string): ApplicationBrief {
  const a = db
    .prepare(
      `SELECT a.id, c.canonical_name company, j.title_raw title FROM applications a
         JOIN companies c ON c.id = a.company_id
         JOIN postings p ON p.id = a.posting_id JOIN jobs j ON j.id = p.job_id
        WHERE a.id = ?`,
    )
    .get(applicationId) as { id: string; company: string; title: string } | undefined;
  if (!a) throw new Error(`找不到投递记录 ${applicationId}`);
  return a;
}
