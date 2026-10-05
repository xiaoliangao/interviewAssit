import type { Db } from '../db/index.js';

/**
 * 岗位池的手动管理：删掉岗位（2026-10-04 用户要求「岗位池也要支持管理，可删除」）。
 *
 * 和自动清理（maintain.ts）守同一条线：**投递和它冻结的一切永远不动**。删不掉的说清楚为什么，
 * 不悄悄跳过，也不连带删掉一份投递记录。
 */

export interface DeleteJobsResult {
  deleted: { jobId: string; title: string; company: string }[];
  /** 没删的，和为什么 */
  kept: { jobId: string; title: string; company: string; why: string }[];
  /** 记下「以后别再收」的挂牌条数 */
  forgotten: number;
}

/**
 * 删不掉的几种，按先后报第一条。外键上多半是 CASCADE / SET NULL（删岗位不会被数据库拦下），
 * 所以这里得自己拦 —— 不拦的话，删一个岗位会顺手删掉它的投递批准、把简历和面试的指针清空
 */
const KEEP_RULES: { why: string; sql: string }[] = [
  { why: '已投递', sql: 'SELECT 1 FROM applications a JOIN postings p ON p.id = a.posting_id WHERE p.job_id = ?' },
  { why: '已批准投递', sql: 'SELECT 1 FROM application_approvals ap JOIN postings p ON p.id = ap.target_posting_id WHERE p.job_id = ?' },
  { why: '已生成定制简历', sql: 'SELECT 1 FROM resume_versions WHERE job_id = ?' },
  { why: '有模拟面试记录', sql: 'SELECT 1 FROM interview_sessions WHERE job_id = ?' },
  { why: '有面试录音', sql: 'SELECT 1 FROM interview_recordings WHERE job_id = ?' },
  { why: '填过网申表', sql: 'SELECT 1 FROM form_fills WHERE job_id = ?' },
  // 忽略过的池子里本来就不显示；留着是为了再采到时不再冒出来，原因还要进口径复盘
  { why: '已忽略', sql: 'SELECT 1 FROM jobs_ignored WHERE job_id = ?' },
];

/**
 * 删岗位。挂牌、评分、JD 历史跟着删（外键 CASCADE），待投队列里那一条也跟着删 —— 那只是一条待办。
 *
 * `forget`：把这个岗位底下**采集来的**挂牌记进 postings_dropped，以后采到同一条直接跳过。
 * 手动录入的不记：它本来就不会被采回来，你下次再录入同一条就是想要它
 */
export function deleteJobs(db: Db, jobIds: string[], opts: { forget: boolean }): DeleteJobsResult {
  const out: DeleteJobsResult = { deleted: [], kept: [], forgotten: 0 };
  const info = db.prepare(
    `SELECT j.id, j.title_raw AS title, COALESCE(c.canonical_name, '') AS company
       FROM jobs j LEFT JOIN companies c ON c.id = j.company_id WHERE j.id = ?`,
  );
  const rules = KEEP_RULES.map((r) => ({ why: r.why, stmt: db.prepare(r.sql) }));
  const postings = db.prepare(
    `SELECT platform, platform_job_id FROM postings WHERE job_id = ? AND collected_by NOT LIKE 'paste@%'`,
  );
  const remember = db.prepare(
    `INSERT INTO postings_dropped (platform, platform_job_id, title, company) VALUES (?, ?, ?, ?)
       ON CONFLICT (platform, platform_job_id) DO UPDATE SET dropped_at = datetime('now')`,
  );
  const del = db.prepare('DELETE FROM jobs WHERE id = ?');

  db.transaction(() => {
    for (const id of new Set(jobIds)) {
      const j = info.get(id) as { id: string; title: string; company: string } | undefined;
      if (!j) continue;
      const hit = rules.find((r) => r.stmt.get(id));
      if (hit) {
        out.kept.push({ jobId: id, title: j.title, company: j.company, why: hit.why });
        continue;
      }
      if (opts.forget) {
        for (const p of postings.all(id) as { platform: string; platform_job_id: string }[]) {
          remember.run(p.platform, p.platform_job_id, j.title, j.company);
          out.forgotten += 1;
        }
      }
      del.run(id);
      out.deleted.push({ jobId: id, title: j.title, company: j.company });
    }
  })();
  return out;
}

/** 这条挂牌你删过、说过别再收 */
export function isDropped(db: Db, platform: string, platformJobId: string): boolean {
  return Boolean(db.prepare('SELECT 1 FROM postings_dropped WHERE platform = ? AND platform_job_id = ?').get(platform, platformJobId));
}

/** 你又亲手收了它（侧栏「收进岗位池」、手动录入）：那句「别再收」作废 */
export function revivePosting(db: Db, platform: string, platformJobId: string): void {
  db.prepare('DELETE FROM postings_dropped WHERE platform = ? AND platform_job_id = ?').run(platform, platformJobId);
}

export class PostingDropped extends Error {
  constructor(title: string) {
    super(`「${title}」已删除并设为不再收录。如需加入，请在内置浏览器中打开该页面并点「加入岗位池」`);
    this.name = 'PostingDropped';
  }
}
