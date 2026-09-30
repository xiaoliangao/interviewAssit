import type { Db } from '../db/index.js';
import { claimsToReview, writeIcs, type CalendarEvent } from '../mail/calendar.js';
import { newId } from '../util/hash.js';

/**
 * 面试排期（DESIGN §7.4 / plan S2.2）。
 *
 * ## 本地排期是真源，.ics 是导出物
 *
 * 在这之前「什么时候面」在库里没有位置：CLI 那条 `assit calendar` 要你手输
 * `--at`，当场吐一份 .ics 就完事。于是今日页的日程条出不来、备战包不知道
 * 该为哪一场准备、改期更无从谈起 —— 那份 .ics 一旦导出，这个系统就再也
 * 不知道它存在过。
 *
 * 不回读系统日历：那需要自动化权限，而且一个悄悄往你工作日历里塞条目的
 * 工具，第一次塞错地方你就再也不会信它。导不导入由你点。
 *
 * ## 含糊的时间不入库
 *
 * 「下周三下午」「10 月 8 号」这种从邮件里抠出来的时间，缺年份或缺时区，
 * 落进库里就会变成一个看起来很确定的错误时刻。**一场记错时间的面试比
 * 没记更糟** —— 你会照着它准备，然后错过真的那一场。所以这里在写之前
 * 就拦掉，把话说清楚让人来确认。
 *
 * ## UID 一生不变
 *
 * 改期和取消递增 SEQUENCE，不换 UID。换 UID 的后果是日历里多出一条、
 * 旧的还在原地，而你不会想在面试当天看到两个时间。
 */

export const ROUNDS = ['笔试', '一面', '二面', '三面', 'HR 面', '终面', '其他'] as const;
export type Round = (typeof ROUNDS)[number];

export class AmbiguousTime extends Error {
  constructor(msg: string) {
    super(
      `${msg}\n\n` +
        '排期不接受含糊的时间。一场记错时间的面试比没记更糟 —— ' +
        '你会照着它准备，然后错过真的那一场。先跟对方确认清楚再填。',
    );
    this.name = 'AmbiguousTime';
  }
}

export class ScheduleConflict extends Error {
  constructor(msg: string) {
    super(msg);
    this.name = 'ScheduleConflict';
  }
}

/**
 * 必须是带偏移（或 Z）的完整 ISO 时刻。
 *
 * 只认这一种形态，是因为其余每一种都在某处含糊：
 *   `2026-10-08T14:00`      缺时区 —— 谁的两点？
 *   `10-08T14:00+08:00`     缺年份 —— 今年还是明年？
 *   `2026-10-08`            缺时刻 —— 一整天不是一场面试
 */
const FULL_ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

function requireExactTime(raw: string, what = '开始时间'): string {
  const s = raw.trim();
  if (!FULL_ISO.test(s)) {
    throw new AmbiguousTime(
      `${what}「${s}」不是一个确定的时刻。要的是带时区偏移的完整时间，` +
        '例如 2026-10-08T14:00:00+08:00。',
    );
  }
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) throw new AmbiguousTime(`${what}「${s}」解析不出来。`);
  return d.toISOString();
}

/** 本机时区。存下来是为了把「这是几点」还原出来，不参与计算 */
function localTz(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

export interface ScheduleInput {
  applicationId: string;
  round: string;
  /** 带偏移的完整 ISO。含糊的时间在这里就会被拦掉 */
  startAt: string;
  tz?: string;
  durationMin?: number;
  location?: string;
  note?: string;
  /** 从哪条已确认事件排出来的。同一条事件最多排一场 */
  sourceEventId?: number | null;
}

export interface ScheduleRow {
  id: string;
  applicationId: string;
  company: string;
  title: string;
  round: string;
  startAt: string;
  tz: string;
  durationMin: number;
  location: string | null;
  status: 'confirmed' | 'cancelled';
  icsUid: string;
  icsSequence: number;
  sourceEventId: number | null;
  note: string | null;
  /** 距现在多少小时。负数表示已经过去了 */
  hoursAway: number;
  /**
   * 这次投递最新的一版备战包（plan S2.3）。今日页那一行据此一键进备战包；
   * null = 还没生成过 —— 生成是人的动作，排期建好不会自动生成
   */
  latestPrepPackId: string | null;
}

const SELECT = `
  SELECT s.id, s.application_id applicationId, c.canonical_name company, j.title_raw title,
         s.round, s.start_at startAt, s.tz, s.duration_min durationMin, s.location,
         s.status, s.ics_uid icsUid, s.ics_sequence icsSequence,
         s.source_event_id sourceEventId, s.note,
         (SELECT pp.id FROM prep_packs pp WHERE pp.application_id = s.application_id
           ORDER BY pp.revision DESC LIMIT 1) latestPrepPackId
    FROM interview_schedules s
    JOIN applications a ON a.id = s.application_id
    JOIN postings p ON p.id = a.posting_id
    JOIN jobs j ON j.id = p.job_id
    JOIN companies c ON c.id = j.company_id`;

function hydrate(r: Record<string, unknown>, now: Date): ScheduleRow {
  const startAt = r.startAt as string;
  return {
    id: r.id as string,
    applicationId: r.applicationId as string,
    company: r.company as string,
    title: r.title as string,
    round: r.round as string,
    startAt,
    tz: r.tz as string,
    durationMin: r.durationMin as number,
    location: (r.location as string | null) ?? null,
    status: r.status as 'confirmed' | 'cancelled',
    icsUid: r.icsUid as string,
    icsSequence: r.icsSequence as number,
    sourceEventId: (r.sourceEventId as number | null) ?? null,
    note: (r.note as string | null) ?? null,
    hoursAway: Math.round(((new Date(startAt).getTime() - now.getTime()) / 3_600_000) * 10) / 10,
    latestPrepPackId: (r.latestPrepPackId as string | null) ?? null,
  };
}

export function getSchedule(db: Db, id: string, now = new Date()): ScheduleRow | null {
  const r = db.prepare(`${SELECT} WHERE s.id = ?`).get(id) as Record<string, unknown> | undefined;
  return r ? hydrate(r, now) : null;
}

/**
 * 排一场。
 *
 * `sourceEventId` 上有唯一索引：同一封约面邮件被重新扫到、或者你重复点了
 * 一次「确认」，都不会在日历里长出第二场。重复时返回已有的那一场，
 * 不报错 —— 重复点一次不是错误。
 */
export function scheduleInterview(db: Db, input: ScheduleInput, now = new Date()): ScheduleRow {
  const app = db.prepare('SELECT id FROM applications WHERE id = ?').get(input.applicationId);
  if (!app) throw new Error(`找不到投递记录 ${input.applicationId}`);
  if (!input.round.trim()) throw new Error('要写清是哪一轮：' + ROUNDS.join(' / '));

  if (input.sourceEventId != null) {
    const had = db
      .prepare('SELECT id FROM interview_schedules WHERE source_event_id = ?')
      .get(input.sourceEventId) as { id: string } | undefined;
    // 幂等：这条事件已经排过了，返回原来那一场
    if (had) return getSchedule(db, had.id, now)!;
  }

  const startAt = requireExactTime(input.startAt);
  const id = newId('sch_');
  // UID 用自己的 id，一生不变。域名部分是个稳定字面量，不是网络地址
  const uid = `${id}@assit`;

  db.transaction(() => {
    db.prepare(
      `INSERT INTO interview_schedules
         (id, application_id, round, start_at, tz, duration_min, location,
          ics_uid, source_event_id, note)
       VALUES (?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      id, input.applicationId, input.round.trim(), startAt, input.tz ?? localTz(),
      input.durationMin ?? 60, input.location?.trim() || null, uid,
      input.sourceEventId ?? null, input.note?.trim() || null,
    );
    db.prepare(
      `INSERT INTO schedule_revisions (schedule_id, from_start, to_start, kind, reason)
       VALUES (?,?,?,'created',?)`,
    ).run(id, null, startAt, input.note?.trim() || null);
  })();

  return getSchedule(db, id, now)!;
}

/**
 * 改期。同一个 UID，SEQUENCE 加一。
 *
 * 旧时间进 revision 表：「原定周三下午，后来改到周五上午」在复盘
 * 「这家公司流程怎么走的」时是有信息量的，直接改 start_at 会把它抹掉。
 */
export function reschedule(db: Db, id: string, startAt: string, reason?: string, now = new Date()): ScheduleRow {
  const cur = getSchedule(db, id, now);
  if (!cur) throw new Error(`找不到这一场排期 ${id}`);
  if (cur.status === 'cancelled') {
    throw new ScheduleConflict('这一场已经取消了。要重新面就排一场新的 —— 取消过的那一条留着是为了记住它发生过。');
  }
  const next = requireExactTime(startAt, '新的开始时间');
  if (next === cur.startAt) return cur;

  db.transaction(() => {
    db.prepare(
      `UPDATE interview_schedules
          SET start_at = ?, ics_sequence = ics_sequence + 1, updated_at = datetime('now')
        WHERE id = ?`,
    ).run(next, id);
    db.prepare(
      `INSERT INTO schedule_revisions (schedule_id, from_start, to_start, kind, reason)
       VALUES (?,?,?,'moved',?)`,
    ).run(id, cur.startAt, next, reason?.trim() || null);
  })();
  return getSchedule(db, id, now)!;
}

/** 取消。行留着并标出来 —— 「这一场取消过」和「从来没有过」不是一回事 */
export function cancelSchedule(db: Db, id: string, reason?: string, now = new Date()): ScheduleRow {
  const cur = getSchedule(db, id, now);
  if (!cur) throw new Error(`找不到这一场排期 ${id}`);
  if (cur.status === 'cancelled') return cur;
  db.transaction(() => {
    db.prepare(
      `UPDATE interview_schedules
          SET status = 'cancelled', ics_sequence = ics_sequence + 1, updated_at = datetime('now')
        WHERE id = ?`,
    ).run(id);
    db.prepare(
      `INSERT INTO schedule_revisions (schedule_id, from_start, to_start, kind, reason)
       VALUES (?,?,?,'cancelled',?)`,
    ).run(id, cur.startAt, cur.startAt, reason?.trim() || null);
  })();
  return getSchedule(db, id, now)!;
}

export function schedulesFor(db: Db, applicationId: string, now = new Date()): ScheduleRow[] {
  return (db
    .prepare(`${SELECT} WHERE s.application_id = ? ORDER BY s.start_at`)
    .all(applicationId) as Record<string, unknown>[]).map((r) => hydrate(r, now));
}

export interface ScheduleRevision {
  kind: 'created' | 'moved' | 'cancelled';
  fromStart: string | null;
  toStart: string | null;
  reason: string | null;
  at: string;
}

export function scheduleHistory(db: Db, id: string): ScheduleRevision[] {
  return (db
    .prepare(
      `SELECT kind, from_start fromStart, to_start toStart, reason, at
         FROM schedule_revisions WHERE schedule_id = ? ORDER BY id`,
    )
    .all(id) as Record<string, unknown>[]).map((r) => ({
    kind: r.kind as ScheduleRevision['kind'],
    fromStart: (r.fromStart as string | null) ?? null,
    toStart: (r.toStart as string | null) ?? null,
    reason: (r.reason as string | null) ?? null,
    at: r.at as string,
  }));
}

/**
 * 接下来要面的几场。今日页读这个。
 *
 * 已取消的不出现；已经开始的那一场在结束前仍然算「接下来」——
 * 面试进行到一半时今日页把它撤掉，是最不该发生的时刻。
 */
export function upcoming(db: Db, opts: { days?: number; now?: Date } = {}): ScheduleRow[] {
  const now = opts.now ?? new Date();
  const until = new Date(now.getTime() + (opts.days ?? 14) * 86_400_000).toISOString();
  return (db
    .prepare(
      `${SELECT}
        WHERE s.status = 'confirmed'
          AND datetime(s.start_at, '+' || s.duration_min || ' minutes') >= datetime(?)
          AND s.start_at <= ?
        ORDER BY s.start_at`,
    )
    .all(now.toISOString(), until) as Record<string, unknown>[]).map((r) => hydrate(r, now));
}

/**
 * 把一场排期导出成 .ics。
 *
 * UID 和 SEQUENCE 都从库里取 —— 这正是排期要先落库的理由：
 * 改期之后重新导出一次，日历认得出「这是同一场，时间变了」，
 * 而不是并排多出一条。
 */
export function scheduleIcsEvent(db: Db, id: string): CalendarEvent {
  const s = getSchedule(db, id);
  if (!s) throw new Error(`找不到这一场排期 ${id}`);
  return {
    uid: s.icsUid,
    sequence: s.icsSequence,
    cancelled: s.status === 'cancelled',
    title: `${s.company} · ${s.title} · ${s.round}`,
    startAt: s.startAt,
    durationMin: s.durationMin,
    location: s.location ?? undefined,
    // 只传数量过去，内容不进 .ics
    claimIds: claimsToReview(db, s.applicationId),
    applicationId: s.applicationId,
  };
}

/** 导出并落盘，返回文件路径。导不导入系统日历由用户点 */
export function writeScheduleIcs(db: Db, id: string, file?: string): string {
  return writeIcs([scheduleIcsEvent(db, id)], file);
}
