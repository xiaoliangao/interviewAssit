import type { Db } from '../db/index.js';
import { APPLICATION_EVENT_TYPES, logApplicationEvent } from '../apply/index.js';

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
  detail: string | null;
}

/** 一条投递的时间线。**未确认的也要列出来** —— 藏起来等于替人做了决定。 */
export function listEvents(db: Db, applicationId: string): EventRow[] {
  const rows = db
    .prepare(
      `SELECT id, event_type, source, confirmed_by_user, occurred_at, detail
         FROM application_events WHERE application_id = ? ORDER BY occurred_at, id`,
    )
    .all(applicationId) as {
    id: number; event_type: string; source: string;
    confirmed_by_user: number; occurred_at: string; detail: string | null;
  }[];
  return rows.map((r) => ({
    id: r.id,
    type: r.event_type,
    source: r.source,
    confirmed: r.confirmed_by_user === 1,
    occurredAt: r.occurred_at,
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
    .prepare('SELECT application_id, event_type FROM application_events WHERE id = ?')
    .get(eventId) as { application_id: string; event_type: string } | undefined;
  if (!ev) throw new Error(`找不到事件 ${eventId}`);
  db.transaction(() => {
    db.prepare('UPDATE application_events SET confirmed_by_user = 1 WHERE id = ?').run(eventId);
    db.prepare('UPDATE applications SET status = ? WHERE id = ?').run(ev.event_type, ev.application_id);
  })();
  return { applicationId: ev.application_id, type: ev.event_type };
}

/**
 * 驳回一条提议：删掉它。
 *
 * 不做成「标记为已驳回」，因为一条被驳回的邮件提议没有历史价值 ——
 * 它说的是「模型猜错了」，而下次扫同一封信会按 message-id 去重跳过。
 * 真正要留痕的是**主张**的状态变更，那边是只增不改的事件表。
 */
export function rejectEvent(db: Db, eventId: number): boolean {
  const r = db
    .prepare('DELETE FROM application_events WHERE id = ? AND confirmed_by_user = 0')
    .run(eventId);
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
