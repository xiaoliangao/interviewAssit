import { putArtifact, readArtifact } from '../artifacts.js';
import type { Db } from '../db/index.js';
import { applicationKey, checkCooldown, DEFAULT_COOLDOWN_DAYS, type CooldownHit } from '../dedup/index.js';
import { newId } from '../util/hash.js';
import { recordApproval } from './pipeline.js';

/**
 * 投递记录与快照（DESIGN §7.1）。
 *
 * 一条投递要冻结四份内容寻址的东西：当时发出的简历 / 当时的 JD /
 * 当时的话术 / 当时填的表。存 hash 不存副本，所以同一份简历投 50 家
 * 只占一份空间，但每条投递都能精确还原。
 *
 * 为什么 JD 必须存副本：一个月后 HR 约你面试，JD 早改了。
 * 面试准备要基于你投递时看到的那份。
 */

export interface PreflightInput {
  jobId: string;
  postingId: string;
  cooldownDays?: number;
  now?: Date;
}

export interface Preflight {
  jobId: string;
  postingId: string;
  company: string;
  companyId: string;
  title: string;
  roleFamily: string;
  applicationKey: string;
  /** 同一个 posting 已经投过 —— 这是硬阻止，不是提醒 */
  alreadyApplied: { id: string; sentAt: string } | null;
  /** 同公司同类岗在冷却期内 */
  cooldown: CooldownHit;
  /** 有没有当前 rubric 下的分数。没有不阻止，但值得知道 */
  scoreId: string | null;
  finalScore: number | null;
  jdSha256: string | null;
}

export class AlreadyApplied extends Error {
  constructor(readonly applicationId: string, readonly sentAt: string) {
    super(`该岗位已投递（${sentAt}，记录 ${applicationId}）`);
    this.name = 'AlreadyApplied';
  }
}

export class NotConfirmed extends Error {
  constructor() {
    super(
      '投递必须经过人工确认。\n' +
        'recordApplication 需要显式传 confirmedByUser: true（DESIGN §13.1）。',
    );
    this.name = 'NotConfirmed';
  }
}

/**
 * 投递前的检查。只读，不写任何东西。
 *
 * 分成 preflight / record 两步，是因为中间那一步是人看一眼再点确认。
 */
export function preflight(db: Db, input: PreflightInput): Preflight {
  const row = db
    .prepare(
      `SELECT j.id job_id, j.title_raw, j.role_family, j.company_id, c.canonical_name company,
              p.id posting_id,
              (SELECT h.jd_sha256 FROM posting_jd_history h
                WHERE h.posting_id = p.id ORDER BY h.id DESC LIMIT 1) jd_sha256
         FROM postings p JOIN jobs j ON j.id = p.job_id
         JOIN companies c ON c.id = j.company_id
        WHERE p.id = ?`,
    )
    .get(input.postingId) as any;
  if (!row) throw new Error(`找不到岗位 ${input.postingId}`);

  const already = db
    .prepare('SELECT id, sent_at FROM applications WHERE posting_id = ? ORDER BY sent_at DESC LIMIT 1')
    .get(input.postingId) as { id: string; sent_at: string } | undefined;

  const key = applicationKey(row.company_id, row.role_family ?? 'unknown');
  const prev = (
    db
      .prepare('SELECT sent_at FROM applications WHERE application_key = ? AND posting_id != ?')
      .all(key, input.postingId) as { sent_at: string }[]
  ).map((r) => r.sent_at);

  const score = db
    .prepare(
      `SELECT id, final_score FROM job_scores WHERE job_id = ?
         ORDER BY created_at DESC, rowid DESC LIMIT 1`,
    )
    .get(row.job_id) as { id: string; final_score: number } | undefined;

  return {
    jobId: row.job_id,
    postingId: row.posting_id,
    company: row.company,
    companyId: row.company_id,
    title: row.title_raw,
    roleFamily: row.role_family ?? 'unknown',
    applicationKey: key,
    alreadyApplied: already ? { id: already.id, sentAt: already.sent_at } : null,
    cooldown: checkCooldown(prev, input.now, input.cooldownDays ?? DEFAULT_COOLDOWN_DAYS),
    scoreId: score?.id ?? null,
    finalScore: score?.final_score ?? null,
    jdSha256: row.jd_sha256 ?? null,
  };
}

export interface RecordInput {
  postingId: string;
  /** 走哪个渠道投的：chat / form / email / external */
  channel: string;
  /** 实际发出去的那个 PDF 的字节。不是「当前版本的简历」 */
  resumePdf: Buffer;
  /** 实际发出的话术 */
  greeting?: string;
  /** 表单实际填写内容（见 §7.2） */
  formData?: Record<string, unknown>;
  formDomain?: string;
  formUrl?: string;
  /**
   * 人工确认位。必须显式传 true。
   * 默认值会让「忘了传」和「确认过」变成同一件事。
   */
  confirmedByUser: boolean;
  /**
   * 这次投递的授权凭据（plan S1.3）。
   *
   * `confirmedByUser` 是调用方的一句断言，而且它落到库里那一列上有
   * `CHECK (= 1)`，所以恒为 1 —— 一个自动跑的循环写出来的行也长这样。
   * 授权记的是能回答问题的东西：谁批的、在哪批的、当时采用的材料是什么。
   *
   * `actor` 是哪个壳（desktop / cli），`gesture` 是具体做了什么，
   * 写给三个月后的自己看。两个都由调用它的那一层填，不接受用户输入 ——
   * 一个能自己声明「我是人点的」的接口，等于没有这个字段。
   */
  approval: { actor: string; gesture: string; note?: string };
  /**
   * 这次投的是哪一版简历（plan S1.2）。
   *
   * PDF 的字节已经由 `resumePdf` 冻住了，但光有字节回答不了
   * 「简历里这一句是从哪条主张来的」。指回版本才能走到 resume_bullets。
   */
  resumeVersionId?: string;
  /** 冷却期内仍要投 —— 有时是对的（换了个部门），但要显式 */
  overrideCooldown?: boolean;
  prefsOverride?: Record<string, unknown>;
  now?: Date;
}

export interface RecordedApplication {
  id: string;
  applicationKey: string;
  sentAt: string;
  /** 这一次操作的授权 ID。一条授权最多换一次投递（唯一索引挡着） */
  approvalId: string;
  snapshots: { kind: string; sha256: string; bytes: number }[];
}

export function recordApplication(db: Db, input: RecordInput): RecordedApplication {
  if (input.confirmedByUser !== true) throw new NotConfirmed();

  const pre = preflight(db, { jobId: '', postingId: input.postingId, now: input.now });
  if (pre.alreadyApplied) {
    // 同一个挂牌重复投是硬错误。冷却期是提醒，这个不是。
    throw new AlreadyApplied(pre.alreadyApplied.id, pre.alreadyApplied.sentAt);
  }
  if (pre.cooldown.blocked && !input.overrideCooldown) {
    throw new Error(
      `${pre.cooldown.reason}\n` +
        '如确需投递，请确认后再记录。',
    );
  }
  if (!pre.jdSha256) {
    // JD 存档拿不到就不让投。没有 JD 副本的投递记录，一个月后
    // 面试准备时只能对着已经改过的线上 JD —— 那正是这套存档要解决的问题。
    throw new Error('该岗位没有保存 JD，无法记录投递。请重新采集该岗位，或手动录入 JD。');
  }

  const sentAt = (input.now ?? new Date()).toISOString();
  const snapshots: RecordedApplication['snapshots'] = [];

  const resume = putArtifact(db, 'application_resume', 'resume.pdf', input.resumePdf);
  snapshots.push({ kind: 'resume', sha256: resume.sha256, bytes: resume.bytes });

  let greetingSha: string | null = null;
  if (input.greeting?.trim()) {
    const g = putArtifact(db, 'application_greeting', 'greeting.txt', input.greeting);
    greetingSha = g.sha256;
    snapshots.push({ kind: 'greeting', sha256: g.sha256, bytes: g.bytes });
  }
  let formSha: string | null = null;
  if (input.formData) {
    const f = putArtifact(db, 'application_form', 'form.json', JSON.stringify(input.formData, null, 2));
    formSha = f.sha256;
    snapshots.push({ kind: 'form', sha256: f.sha256, bytes: f.bytes });
  }
  snapshots.push({ kind: 'jd', sha256: pre.jdSha256, bytes: 0 });

  // 先记授权再记投递：即使下一步失败了，「有人在这个时间点批准过这件事」
  // 仍然是一条查得到的记录。
  //
  // 授权里的简历 hash 取自采用的那一版（它的 rendered_sha256），
  // 而投递里的取自实际读到的字节。两者不一致 = 你采用了一版、发出去的是另一份，
  // 这正是「采用」要挡的那个错误，所以要留下来能查。
  const adoptedSha = input.resumeVersionId
    ? ((db.prepare('SELECT rendered_sha256 s FROM resume_versions WHERE id = ?')
        .get(input.resumeVersionId) as { s: string | null } | undefined)?.s ?? null)
    : null;
  const approvalId = recordApproval(db, {
    actor: input.approval.actor,
    gesture: input.approval.gesture,
    postingId: input.postingId,
    resumeSha256: adoptedSha ?? resume.sha256,
    jdSha256: pre.jdSha256,
    greetingSha256: greetingSha,
    resumeVersionId: input.resumeVersionId ?? null,
    note: input.approval.note,
    now: input.now,
  });

  const id = newId('app_');
  db.prepare(
    `INSERT INTO applications
       (id, posting_id, company_id, application_key, channel, resume_sha256, jd_sha256,
        greeting_sha256, score_id, prefs_override, sent_at, confirmed_by_user, status,
        resume_version_id, approval_id)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,1,'sent',?,?)`,
  ).run(
    id, input.postingId, pre.companyId, pre.applicationKey, input.channel,
    resume.sha256, pre.jdSha256, greetingSha, pre.scoreId,
    input.prefsOverride ? JSON.stringify(input.prefsOverride) : null, sentAt,
    input.resumeVersionId ?? null, approvalId,
  );
  db.prepare(
    `INSERT INTO application_events (application_id, event_type, source, confirmed_by_user, occurred_at, detail)
     VALUES (?, 'sent', 'user', 1, ?, ?)`,
  ).run(id, sentAt, `${pre.company} · ${pre.title}`);

  // 表单快照挂在 form_fills 上而不是 applications 的一列：
  // 一次投递可能要填不止一张表（网申常见「基本信息」+「教育经历」分步），
  // 而「当时这张表填了什么」是要能逐张还原的。
  if (formSha) {
    db.prepare(
      `INSERT INTO form_fills (id, application_id, domain, url, snapshot_sha256, submitted_at)
       VALUES (?,?,?,?,?,?)`,
    ).run(newId('ff_'), id, input.formDomain ?? '(unknown)', input.formUrl ?? null, formSha, sentAt);
  }
  // 在内置浏览器里替这个岗位填过、还没归属的表（S4.5）：填的那一刻就存了快照，现在并进这一条投递。
  // 按岗位并，不按挂牌 —— 填表时认出的挂牌和记录投递时用的可以不是同一条
  const linked = db.prepare(
    `UPDATE form_fills SET application_id = ?, submitted_at = ?
      WHERE application_id IS NULL AND job_id = (SELECT job_id FROM postings WHERE id = ?)`,
  ).run(id, sentAt, input.postingId);
  if (linked.changes > 0) {
    const rows = db.prepare('SELECT snapshot_sha256 s FROM form_fills WHERE application_id = ? AND snapshot_sha256 IS NOT ?')
      .all(id, formSha) as { s: string }[];
    for (const r of rows) snapshots.push({ kind: 'form', sha256: r.s, bytes: 0 });
  }

  return { id, applicationKey: pre.applicationKey, sentAt, snapshots, approvalId };
}

/** 还原一条投递当时发出去的东西。这是整套存档存在的理由。 */
export interface ApplicationSnapshot {
  resume: Buffer | null;
  jd: string | null;
  greeting: string | null;
  forms: { domain: string; url: string | null; data: unknown }[];
}

export function applicationSnapshot(db: Db, applicationId: string): ApplicationSnapshot {
  const a = db.prepare('SELECT * FROM applications WHERE id = ?').get(applicationId) as any;
  if (!a) throw new Error(`找不到投递记录 ${applicationId}`);
  const read = (hash: string | null, name: string): Buffer | null => {
    if (!hash) return null;
    try {
      return readArtifact(hash, name);
    } catch {
      return null; // 文件被删了。记录仍在，这本身也是信息
    }
  };
  const fills = db
    .prepare('SELECT domain, url, snapshot_sha256 FROM form_fills WHERE application_id = ? ORDER BY id')
    .all(applicationId) as { domain: string; url: string | null; snapshot_sha256: string }[];
  const forms = fills.map((f) => {
    const buf = read(f.snapshot_sha256, 'form.json');
    return { domain: f.domain, url: f.url, data: buf ? JSON.parse(buf.toString('utf8')) : null };
  });
  return {
    resume: read(a.resume_sha256, 'resume.pdf'),
    jd: read(a.jd_sha256, 'jd.md')?.toString('utf8') ?? null,
    greeting: read(a.greeting_sha256, 'greeting.txt')?.toString('utf8') ?? null,
    forms,
  };
}

export interface PipelineRow {
  id: string;
  company: string;
  title: string;
  channel: string;
  sentAt: string;
  status: string;
  finalScore: number | null;
  daysSince: number;
  lastEvent: { type: string; at: string; confirmed: boolean } | null;
  unconfirmedEvents: number;
}

export function pipeline(db: Db, limit = 200): PipelineRow[] {
  const rows = db
    .prepare(
      `SELECT a.id, a.channel, a.sent_at, a.status, c.canonical_name company, j.title_raw title,
              s.final_score,
              (SELECT COUNT(*) FROM application_events e
                WHERE e.application_id = a.id AND e.confirmed_by_user = 0
                  AND e.rejected_at IS NULL) unconfirmed
         FROM applications a
         JOIN companies c ON c.id = a.company_id
         JOIN postings p ON p.id = a.posting_id
         JOIN jobs j ON j.id = p.job_id
         LEFT JOIN job_scores s ON s.id = a.score_id
        ORDER BY a.sent_at DESC LIMIT ?`,
    )
    .all(limit) as any[];
  const now = Date.now();
  return rows.map((r) => {
    const last = db
      .prepare(
        `SELECT event_type, occurred_at, confirmed_by_user FROM application_events
          WHERE application_id = ? AND rejected_at IS NULL
          ORDER BY occurred_at DESC, id DESC LIMIT 1`,
      )
      .get(r.id) as any;
    return {
      id: r.id,
      company: r.company,
      title: r.title,
      channel: r.channel,
      sentAt: r.sent_at,
      status: r.status,
      finalScore: r.final_score ?? null,
      daysSince: Math.floor((now - Date.parse(r.sent_at)) / 86_400_000),
      lastEvent: last
        ? { type: last.event_type, at: last.occurred_at, confirmed: Boolean(last.confirmed_by_user) }
        : null,
      unconfirmedEvents: r.unconfirmed,
    };
  });
}

export interface FunnelBucket {
  key: string;
  label: string;
  sent: number;
  replied: number;
  interviewed: number;
  offered: number;
  /** 回复率。分母小于 5 时为 null —— 3 投 1 回不是 33%，是「还不知道」 */
  replyRate: number | null;
}

/**
 * 算「有回复」的事件。
 *
 * 两处刻意的取舍：
 *
 * `rejected` 算回复。 回复率问的是「我到底有没有听到回音」，
 * 而一封拒信就是回音。把它排除掉的话，收到 10 封拒信会显示 0% 回复率 ——
 * 那个数字会让你以为简历没人看，于是去改简历，而真正的问题在选岗。
 *
 * `acknowledged` 不算回复。 它通常是 ATS 的自动回执（「我们已收到您的申请」），
 * 没有任何人看过。算进去会把回复率抬到接近 100%，这个指标就废了。
 */
const REPLY_EVENTS = new Set([
  'replied', 'screening', 'assessment', 'interview', 'offer', 'rejected',
]);
const INTERVIEW_EVENTS = new Set(['interview', 'offer']);
const MIN_DENOM = 5;

/**
 * 四维度漏斗：按分数段 / 渠道 / 职能族 / 简历版本看「投出去之后发生了什么」。
 *
 * 样本少于 5 就不给比率。 3 投 1 回显示成 33% 会让人真的据此改策略，
 * 而那个数字里没有任何信息 —— 这是求职数据最容易骗自己的地方。
 *
 * 「按版本」是唯一一个你能据此改自己行为的维度：渠道和职能都是外部条件，
 * 而简历是你手里能改的那一样。不过它也最容易样本不足 —— 一版简历投五家
 * 才开始有话可说，所以 MIN_DENOM 在这一维上尤其要守住。
 */
export function funnel(db: Db, dimension: 'score' | 'channel' | 'role' | 'version'): FunnelBucket[] {
  const rows = db
    .prepare(
      `SELECT a.id, a.channel, s.final_score, j.role_family,
              a.resume_version_id, rv.label resume_label
         FROM applications a
         LEFT JOIN job_scores s ON s.id = a.score_id
         LEFT JOIN resume_versions rv ON rv.id = a.resume_version_id
         JOIN postings p ON p.id = a.posting_id
         JOIN jobs j ON j.id = p.job_id`,
    )
    .all() as {
    id: string; channel: string; final_score: number | null; role_family: string | null;
    resume_version_id: string | null; resume_label: string | null;
  }[];

  const events = db
    .prepare('SELECT application_id, event_type FROM application_events WHERE confirmed_by_user = 1')
    .all() as { application_id: string; event_type: string }[];
  const byApp = new Map<string, Set<string>>();
  for (const e of events) {
    if (!byApp.has(e.application_id)) byApp.set(e.application_id, new Set());
    byApp.get(e.application_id)!.add(e.event_type);
  }

  const bucketOf = (r: (typeof rows)[number]): [string, string] => {
    if (dimension === 'channel') return [r.channel, r.channel];
    if (dimension === 'version') {
      // 没记版本的投递单独成一档，不并进任何一版 ——
      // 并进去会让某一版的分母凭空变大，而那正是这一维要看的数
      return r.resume_version_id
        ? [r.resume_version_id, r.resume_label ?? r.resume_version_id]
        : ['unversioned', '未记录版本'];
    }
    if (dimension === 'role') return [r.role_family ?? 'unknown', r.role_family ?? '未分类'];
    const s = r.final_score;
    if (s === null) return ['unscored', '未评分'];
    if (s >= 80) return ['80+', '80 分以上'];
    if (s >= 70) return ['70-79', '70–79'];
    if (s >= 55) return ['55-69', '55–69'];
    return ['<55', '55 分以下'];
  };

  const acc = new Map<string, FunnelBucket>();
  for (const r of rows) {
    const [key, label] = bucketOf(r);
    if (!acc.has(key)) {
      acc.set(key, { key, label, sent: 0, replied: 0, interviewed: 0, offered: 0, replyRate: null });
    }
    const b = acc.get(key)!;
    b.sent += 1;
    const ev = byApp.get(r.id) ?? new Set();
    if ([...ev].some((t) => REPLY_EVENTS.has(t))) b.replied += 1;
    if ([...ev].some((t) => INTERVIEW_EVENTS.has(t))) b.interviewed += 1;
    if (ev.has('offer')) b.offered += 1;
  }

  return [...acc.values()]
    .map((b) => ({ ...b, replyRate: b.sent >= MIN_DENOM ? b.replied / b.sent : null }))
    .sort((a, b) => b.sent - a.sent);
}

/**
 * 投递事件的封闭词表。
 *
 * 必须封闭，因为 `logApplicationEvent` 在 `confirmed` 时会把它直接写进
 * `applications.status` —— 一个拼错的类型会造出一个谁也查不到的状态，
 * 而漏斗按状态聚合，于是那条投递从此在统计里消失。
 *
 * 顺序就是漏斗的顺序。`withdrawn` 是终态但不算失败 —— 你自己撤的。
 */
export const APPLICATION_EVENT_TYPES = [
  'sent',
  'acknowledged',  // 自动回执「我们收到了」—— 不算有人看过
  'replied',       // 有人真的回了，但还没到下一步
  'screening',
  'assessment',
  'interview',
  'offer',
  'rejected',
  'withdrawn',
] as const;
export type ApplicationEventType = (typeof APPLICATION_EVENT_TYPES)[number];

export class UnknownEventType extends Error {
  constructor(type: string) {
    super(
      `不支持的事件类型「${type}」。可用：${APPLICATION_EVENT_TYPES.join(' / ')}`,
    );
    this.name = 'UnknownEventType';
  }
}

export function logApplicationEvent(
  db: Db,
  applicationId: string,
  input: { type: string; source: string; occurredAt?: string; detail?: string; confirmed?: boolean; evidenceRef?: string },
): void {
  if (!(APPLICATION_EVENT_TYPES as readonly string[]).includes(input.type)) {
    throw new UnknownEventType(input.type);
  }
  const exists = db.prepare('SELECT 1 FROM applications WHERE id = ?').get(applicationId);
  if (!exists) throw new Error(`找不到投递记录 ${applicationId}`);
  db.prepare(
    `INSERT INTO application_events
       (application_id, event_type, source, evidence_ref, confirmed_by_user, occurred_at, detail)
     VALUES (?,?,?,?,?,?,?)`,
  ).run(
    applicationId, input.type, input.source, input.evidenceRef ?? null,
    input.confirmed ? 1 : 0, input.occurredAt ?? new Date().toISOString(), input.detail ?? null,
  );
  if (input.confirmed) projectStatus(db, applicationId);
}

/**
 * 由已确认事件按发生时间归约出当前状态（code-review R04）。
 *
 * 不是「取最大阶段」：撤回、Offer 后拒绝、重新开启都是有明确语义的事件，
 * 用阶段大小排序会把「9-12 主动撤回」盖成「9-10 拿到 offer」。
 * 也不是「最后写入的那条」：补确认一封 9-5 的旧约面邮件是很正常的动作，
 * 它不该改变「我现在走到哪了」。
 *
 * 排序键是 `(occurred_at, id)`：同一时刻的两条事件要有稳定次序，
 * 否则同样的数据在两次查询里可能给出不同的状态。
 */
export function projectStatus(db: Db, applicationId: string): string {
  const row = db
    .prepare(
      `SELECT event_type FROM application_events
        WHERE application_id = ? AND confirmed_by_user = 1 AND rejected_at IS NULL
        ORDER BY occurred_at DESC, id DESC LIMIT 1`,
    )
    .get(applicationId) as { event_type: string } | undefined;
  // 一条已确认事件都没有时回到 'sent' —— 投递本身就是第一个事实
  const status = row?.event_type ?? 'sent';
  db.prepare('UPDATE applications SET status = ? WHERE id = ?').run(status, applicationId);
  return status;
}
export * from './pipeline.js';
export * from './schedule.js';
