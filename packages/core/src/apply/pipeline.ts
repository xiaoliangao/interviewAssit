import type { Db } from '../db/index.js';
import { newId } from '../util/hash.js';

/**
 * 投递管线：授权证据、事件来源、时间线、待投队列（plan S1.3）。
 *
 * ## 为什么授权要单独记
 *
 * `applications.confirmed_by_user` 上有 `CHECK (confirmed_by_user = 1)`。
 * 那条 CHECK 挡住的是「写一条没人确认过的投递」，但副作用是这一列恒为 1 ——
 * 作为「这次真的有人批准过」的证据，它的价值是零：一个自动跑的循环写出来的行，
 * 这一列同样是 1。
 *
 * 能当证据的东西要能回答问题：谁批的、在哪批的、批的是哪个挂牌、
 * 当时采用的材料是什么、什么时候。所以单独一张表，并且
 * `applications.approval_id` 上有唯一索引 —— 一条授权最多换一次投递。
 * 这把「不做无人值守批量投递」从一句承诺变成数据库拦得住的东西。
 *
 * ## 用户报告和平台回执不是一回事
 *
 * 「我记得他说下周面」和「系统里躺着一封约面信」在可信度上差一个量级，
 * 而它们在漏斗里长得一模一样。`source` 分开记，并且**由代码路径决定，
 * 不由调用方传**：一个能自己声明「我是平台回执」的接口，等于没有这个区分。
 */

/**
 * 事件来源。封闭词表。
 *
 * 分级的依据是「这条事实的证据在谁手里」：
 *   - `platform` / `email`：外部留下的痕迹，有 evidence_ref 可查
 *   - `user`：你自己记的。可能对，但没有旁证
 *   - `agent`：解析出来的提议，默认待确认
 */
export const EVENT_SOURCES = ['user', 'email', 'platform', 'agent'] as const;
export type EventSource = (typeof EVENT_SOURCES)[number];

export const SOURCE_LABEL: Record<EventSource, string> = {
  user: '你自己记的',
  email: '邮件回执',
  platform: '平台回执',
  agent: '自动解析',
};

/** 有外部旁证的来源。漏斗和时间线上要和「你自己记的」区分开 */
export function hasExternalEvidence(source: string): boolean {
  return source === 'email' || source === 'platform';
}

export class MissingApproval extends Error {
  constructor(msg: string) {
    super(msg);
    this.name = 'MissingApproval';
  }
}

export interface ApprovalInput {
  /** 哪个壳：desktop / cli */
  actor: string;
  /** 具体是什么手势，写给三个月后的自己看：「在岗位抽屉里点了『确认已投递』」 */
  gesture: string;
  postingId: string;
  resumeSha256?: string | null;
  jdSha256?: string | null;
  greetingSha256?: string | null;
  resumeVersionId?: string | null;
  note?: string;
  now?: Date;
}

export interface ApprovalRow {
  id: string;
  actor: string;
  gesture: string;
  postingId: string;
  resumeSha256: string | null;
  jdSha256: string | null;
  greetingSha256: string | null;
  resumeVersionId: string | null;
  approvedAt: string;
  note: string | null;
  /** 这条授权换出去的投递。null = 还没用掉 */
  usedBy: string | null;
}

/**
 * 记一次授权，返回这一次操作的 ID。
 *
 * 顺序是「先批准，再投递」：授权在投递之前就存在，所以即使投递那一步失败了，
 * 「有人在这个时间点批准过这件事」仍然是一条查得到的记录。
 */
export function recordApproval(db: Db, input: ApprovalInput): string {
  if (!input.actor.trim() || !input.gesture.trim()) {
    // 空的主体等于没有主体。宁可在这里报错，也不要一条说不清是谁批的授权
    throw new MissingApproval('授权必须写清批准主体和具体动作，这是它唯一的用途。');
  }
  const id = newId('appr_');
  db.prepare(
    `INSERT INTO application_approvals
       (id, actor, gesture, target_posting_id, resume_sha256, jd_sha256, greeting_sha256,
        resume_version_id, approved_at, note)
     VALUES (?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    id, input.actor.trim(), input.gesture.trim(), input.postingId,
    input.resumeSha256 ?? null, input.jdSha256 ?? null, input.greetingSha256 ?? null,
    input.resumeVersionId ?? null,
    (input.now ?? new Date()).toISOString(), input.note ?? null,
  );
  return id;
}

export function getApproval(db: Db, id: string): ApprovalRow | null {
  const r = db
    .prepare(
      `SELECT a.id, a.actor, a.gesture, a.target_posting_id postingId,
              a.resume_sha256 resumeSha256, a.jd_sha256 jdSha256,
              a.greeting_sha256 greetingSha256, a.resume_version_id resumeVersionId,
              a.approved_at approvedAt, a.note,
              (SELECT ap.id FROM applications ap WHERE ap.approval_id = a.id) usedBy
         FROM application_approvals a WHERE a.id = ?`,
    )
    .get(id) as ApprovalRow | undefined;
  return r ?? null;
}

export interface TimelineEntry {
  id: number;
  type: string;
  source: string;
  sourceLabel: string;
  /** 有外部旁证，还是你自己记的 */
  externalEvidence: boolean;
  confirmed: boolean;
  rejectedAt: string | null;
  occurredAt: string;
  recordedAt: string;
  detail: string | null;
  evidenceRef: string | null;
  /** 归约之后这条是不是当前状态的那一条 */
  isCurrent: boolean;
}

/**
 * 一条投递从头到尾发生过什么。
 *
 * 包含被驳回的事件，而且标出来。「我为什么没有这条事件」和
 * 「我有哪些事件」是同一个问题的两面 —— 一封被驳回的约面邮件从界面上
 * 彻底消失的话，你下次看到同一封信还是不知道自己当初判断过什么。
 *
 * 排序用 `(occurred_at, id)`，和状态归约同一个键：两个地方用不同的排序，
 * 会出现「时间线上最后一条」和「当前状态」对不上的情况。
 */
export function timeline(db: Db, applicationId: string): TimelineEntry[] {
  const rows = db
    .prepare(
      `SELECT id, event_type type, source, confirmed_by_user confirmed, rejected_at rejectedAt,
              occurred_at occurredAt, recorded_at recordedAt, detail, evidence_ref evidenceRef
         FROM application_events
        WHERE application_id = ?
        ORDER BY occurred_at, id`,
    )
    .all(applicationId) as {
    id: number; type: string; source: string; confirmed: number; rejectedAt: string | null;
    occurredAt: string; recordedAt: string; detail: string | null; evidenceRef: string | null;
  }[];

  // 当前状态那一条：已确认、没被驳回、发生时间最晚的
  const live = rows.filter((r) => r.confirmed === 1 && !r.rejectedAt);
  const currentId = live.length > 0 ? live[live.length - 1]!.id : null;

  return rows.map((r) => ({
    id: r.id,
    type: r.type,
    source: r.source,
    sourceLabel: SOURCE_LABEL[r.source as EventSource] ?? r.source,
    externalEvidence: hasExternalEvidence(r.source),
    confirmed: r.confirmed === 1,
    rejectedAt: r.rejectedAt,
    occurredAt: r.occurredAt,
    recordedAt: r.recordedAt,
    detail: r.detail,
    evidenceRef: r.evidenceRef,
    isCurrent: r.id === currentId,
  }));
}

export interface ApplicationProvenance {
  approval: ApprovalRow | null;
  /** 快照的 hash 和当初批准时记下的对不对得上 */
  materialsMatch: boolean | null;
  mismatch: string[];
}

/**
 * 这次投递的授权凭据，以及「发出去的东西是不是当初批准的那份」。
 *
 * 对不上不代表有人动了手脚，更可能是先批准后又换了一份简历。
 * 但这件事必须看得见 —— 一条授权如果不核对材料，它记的就只是
 * 「有人在某个时刻点过一个按钮」。
 */
export function provenance(db: Db, applicationId: string): ApplicationProvenance {
  const app = db
    .prepare('SELECT approval_id approvalId, resume_sha256 resume, jd_sha256 jd, greeting_sha256 greeting FROM applications WHERE id = ?')
    .get(applicationId) as
    | { approvalId: string | null; resume: string; jd: string; greeting: string | null }
    | undefined;
  if (!app) throw new Error(`找不到投递记录 ${applicationId}`);
  if (!app.approvalId) return { approval: null, materialsMatch: null, mismatch: [] };

  const approval = getApproval(db, app.approvalId);
  if (!approval) return { approval: null, materialsMatch: null, mismatch: [] };

  const mismatch: string[] = [];
  const cmp = (what: string, approved: string | null, sent: string | null): void => {
    if (approved && approved !== sent) mismatch.push(`${what}：批准的是 ${approved.slice(0, 12)}…，发出的是 ${sent?.slice(0, 12) ?? '（无）'}…`);
  };
  cmp('简历', approval.resumeSha256, app.resume);
  cmp('JD', approval.jdSha256, app.jd);
  cmp('话术', approval.greetingSha256, app.greeting);

  return { approval, materialsMatch: mismatch.length === 0, mismatch };
}

// ── 待投队列 ────────────────────────────────────────────────────────────────

export interface QueuedJob {
  jobId: string;
  company: string;
  title: string;
  city: string | null;
  score: number | null;
  note: string | null;
  queuedAt: string;
  /** 已经投过了。投完不自动出队 —— 出队要是一个你看得见的动作 */
  applied: boolean;
}

export function queueJob(db: Db, jobId: string, note?: string): void {
  const exists = db.prepare('SELECT 1 FROM jobs WHERE id = ?').get(jobId);
  if (!exists) throw new Error(`找不到岗位 ${jobId}`);
  db.prepare(
    `INSERT INTO job_queue (job_id, note) VALUES (?, ?)
     ON CONFLICT(job_id) DO UPDATE SET note = excluded.note`,
  ).run(jobId, note ?? null);
}

export function unqueueJob(db: Db, jobId: string): void {
  db.prepare('DELETE FROM job_queue WHERE job_id = ?').run(jobId);
}

/**
 * 待投队列。按入队时间排，不按分数 ——
 * 你把它放进来的时候已经做过一次判断了，再按分数重排等于把那次判断丢掉。
 */
export function listQueue(db: Db): QueuedJob[] {
  return db
    .prepare(
      `SELECT q.job_id jobId, q.note, q.queued_at queuedAt,
              c.canonical_name company, j.title_raw title, j.city,
              (SELECT s.final_score FROM job_scores s WHERE s.job_id = j.id
                ORDER BY s.created_at DESC, s.rowid DESC LIMIT 1) score,
              EXISTS (SELECT 1 FROM applications a
                        JOIN postings p ON p.id = a.posting_id
                       WHERE p.job_id = j.id) applied
         FROM job_queue q
         JOIN jobs j ON j.id = q.job_id
         JOIN companies c ON c.id = j.company_id
        ORDER BY q.queued_at`,
    )
    .all()
    .map((r) => {
      const row = r as Record<string, unknown>;
      return {
        jobId: row.jobId as string,
        company: row.company as string,
        title: row.title as string,
        city: (row.city as string | null) ?? null,
        score: (row.score as number | null) ?? null,
        note: (row.note as string | null) ?? null,
        queuedAt: row.queuedAt as string,
        applied: Number(row.applied) === 1,
      };
    });
}
