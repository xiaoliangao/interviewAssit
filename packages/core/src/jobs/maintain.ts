import fs from 'node:fs';
import path from 'node:path';
import type { Db } from '../db/index.js';
import { paths } from '../util/paths.js';

/**
 * 岗位池的生命周期：下架、到期删除、裁掉没人要的历史、回收文件。
 *
 * 池子只进不出的后果是越用越差 —— 三个月后一半是早就关掉的岗位，排在前面的
 * 高分岗投过去才发现没了。这里的每条规则都在回答「什么东西可以放手」，
 * 而判断的前提只有一个：**投递和它冻结的一切永远不动**（DESIGN §7.1）。
 *
 * ## 「多久没见到」按站算，不按日历算
 *
 * 一个挂牌下架了，我们是看不到「下架」这件事的，只能看到「再采集时它不在了」。
 * 所以参照点是**这个站最近一次采集到东西的时间**，不是今天：
 * 你一个月没开采集，池子不会因此自己变旧；BOSS 停了而腾讯照跑，
 * 也不会拿腾讯的节奏去判 BOSS 的岗位。
 *
 * 手动粘贴的不参与（collected_by 以 `paste@` 开头）—— 它们本来就不会被「再见到」。
 *
 * ## 保护名单
 *
 * 下面这些岗位无论多久没见都不删：投过的、批准过的、在待投队列里的、忽略过的
 * （删了再采回来，你还得再忽略一次）、生成过定制简历的、挂着面试记录或录音的。
 * `tests/maintain.test.ts` 会扫全部外键：新加一张指向 jobs / postings 的表，
 * 不在这里表态（保护，或者确认是跟着删的派生数据）测试就红。
 */

/** 多久没再见到算下架：池子里默认不再显示 */
export const STALE_DAYS = 21;
/** 多久没再见到可以删（且不在保护名单里） */
export const EXPIRE_DAYS = 90;
/** 同一个挂牌留几版 JD 历史。「两周内改了 3 次」这种信号，十版足够看出来 */
export const JD_HISTORY_KEEP = 10;
/** 维护最多多久跑一次。下架标记例外：它便宜，每次都跑 */
const MIN_INTERVAL_HOURS = 20;

/**
 * 指向岗位的表，以及它们对「删岗位」的态度。
 *
 * protect：有这一行就不删那个岗位。cascade：跟着岗位一起删的派生数据。
 * 测试拿它对全部外键 —— 漏一张就红，所以这里是唯一要改的地方。
 */
export const JOB_REFERENCES: Record<string, 'protect' | 'cascade'> = {
  'postings.job_id': 'cascade',
  'posting_jd_history.posting_id': 'cascade',
  'job_scores.job_id': 'cascade',
  'applications.posting_id': 'protect',
  'application_approvals.target_posting_id': 'protect',
  'job_queue.job_id': 'protect',
  'jobs_ignored.job_id': 'protect',
  'resume_versions.job_id': 'protect',
  'interview_sessions.job_id': 'protect',
  'interview_recordings.job_id': 'protect',
  // 填过网申表：字已经交给了网站，那份快照是「我在那家表里写了什么」唯一的记录
  'form_fills.job_id': 'protect',
};

const PROTECTED_SQL = `
  EXISTS (SELECT 1 FROM applications a JOIN postings p ON p.id = a.posting_id WHERE p.job_id = j.id)
  OR EXISTS (SELECT 1 FROM application_approvals ap JOIN postings p ON p.id = ap.target_posting_id WHERE p.job_id = j.id)
  OR EXISTS (SELECT 1 FROM job_queue q WHERE q.job_id = j.id)
  OR EXISTS (SELECT 1 FROM jobs_ignored i WHERE i.job_id = j.id)
  OR EXISTS (SELECT 1 FROM resume_versions rv WHERE rv.job_id = j.id)
  OR EXISTS (SELECT 1 FROM interview_sessions se WHERE se.job_id = j.id)
  OR EXISTS (SELECT 1 FROM interview_recordings r WHERE r.job_id = j.id)
  OR EXISTS (SELECT 1 FROM form_fills ff WHERE ff.job_id = j.id)
`;

/** 这个挂牌所在的站上一次采集到东西的时间 */
const SITE_LAST_SEEN = `(SELECT MAX(x.collected_at) FROM postings x
   WHERE x.platform = p.platform AND x.collected_by NOT LIKE 'paste@%')`;

export interface MaintenanceReport {
  ranAt: string;
  /** 距上次维护不到 20 小时：只做了下架标记 */
  skipped: boolean;
  staleMarked: number;
  jobsDeleted: number;
  scoresPruned: number;
  jdHistoryPruned: number;
  logsPruned: number;
  artifactsDeleted: number;
  vacuumed: boolean;
}

/** SQLite 的 datetime('now') 格式（UTC）。比较全靠字符串序，格式必须一致 */
function sqlTime(d: Date): string {
  return d.toISOString().slice(0, 19).replace('T', ' ');
}

/**
 * 标记下架：这个站最近一次采集之前 STALE_DAYS 天就再没见过的挂牌。
 * 再采到时 ingest 会把 is_active 置回 1，所以这是一个可逆的判断。
 */
export function markStale(db: Db): number {
  return db.prepare(
    `UPDATE postings AS p SET is_active = 0
      WHERE p.is_active = 1 AND p.collected_by NOT LIKE 'paste@%'
        AND p.collected_at < datetime(${SITE_LAST_SEEN}, '-${STALE_DAYS} days')`,
  ).run().changes;
}

export function lastMaintenance(db: Db): { ranAt: string; report: MaintenanceReport } | null {
  const r = db.prepare('SELECT ran_at, report FROM maintenance_runs ORDER BY id DESC LIMIT 1').get() as
    | { ran_at: string; report: string }
    | undefined;
  return r ? { ranAt: r.ran_at, report: JSON.parse(r.report) } : null;
}

/**
 * 跑一遍维护。默认每 20 小时最多一次（下架标记除外）；force 跳过这个间隔。
 *
 * 库里的删除在一个事务里；文件在事务提交**之后**才删 —— 反过来的话，
 * 中途崩掉会留下「库里还指着、文件已经没了」的行，那是读不回来的坏数据；
 * 这个顺序最坏只留下几个没人指的文件。
 */
export function maintainPool(db: Db, opts: { now?: Date; force?: boolean } = {}): MaintenanceReport {
  const now = opts.now ?? new Date();
  const nowSql = sqlTime(now);
  const report: MaintenanceReport = {
    ranAt: nowSql, skipped: false, staleMarked: 0, jobsDeleted: 0, scoresPruned: 0,
    jdHistoryPruned: 0, logsPruned: 0, artifactsDeleted: 0, vacuumed: false,
  };

  report.staleMarked = markStale(db);

  const last = lastMaintenance(db);
  if (!opts.force && last) {
    const since = new Date(now.getTime() - MIN_INTERVAL_HOURS * 3600_000);
    if (last.ranAt > sqlTime(since)) return { ...report, skipped: true };
  }

  let doomedArtifacts: string[] = [];
  db.transaction(() => {
    // 1. 到期的岗位。每个挂牌都过了期（手动粘贴的永不过期），且不在保护名单里
    report.jobsDeleted = db.prepare(
      `DELETE FROM jobs WHERE id IN (
         SELECT j.id FROM jobs j
          WHERE NOT EXISTS (
                  SELECT 1 FROM postings p WHERE p.job_id = j.id AND (
                    p.collected_by LIKE 'paste@%'
                    OR p.collected_at >= datetime(${SITE_LAST_SEEN}, '-${EXPIRE_DAYS} days')))
            AND NOT (${PROTECTED_SQL}))`,
    ).run().changes;

    // 2. 评分：每改一次 rubric 或档案就多一整套。留下的是
    //    · 每个岗位最新的一行（池子里显示的那个分）
    //    · 每个版本组合最新的一行，30 天内的（来回切 rubric 不用重算）
    //    · 被投递或备战包引用的（那是当时的分，永远不动）
    report.scoresPruned = db.prepare(
      `DELETE FROM job_scores WHERE id IN (
         SELECT id FROM (
           SELECT id, created_at,
                  ROW_NUMBER() OVER (PARTITION BY job_id ORDER BY created_at DESC, rowid DESC) AS rn_job,
                  ROW_NUMBER() OVER (PARTITION BY job_id, profile_version, rubric_version
                                     ORDER BY created_at DESC, rowid DESC) AS rn_ver
             FROM job_scores)
          WHERE rn_job > 1 AND (rn_ver > 1 OR created_at < datetime(@now, '-30 days')))
         AND id NOT IN (SELECT score_id FROM applications WHERE score_id IS NOT NULL)
         AND id NOT IN (SELECT score_id FROM prep_packs WHERE score_id IS NOT NULL)`,
    ).run({ now: nowSql }).changes;

    // 3. JD 历史只留最近几版。投递冻结的 JD 指针在 applications 自己身上，不靠这张表
    report.jdHistoryPruned = db.prepare(
      `DELETE FROM posting_jd_history WHERE id IN (
         SELECT id FROM (
           SELECT id, ROW_NUMBER() OVER (PARTITION BY posting_id ORDER BY seen_at DESC, id DESC) AS rn
             FROM posting_jd_history)
          WHERE rn > ${JD_HISTORY_KEEP})`,
    ).run().changes;

    // 4. 日志。访问记账只有「今天」被读，但首轮闸门数的是全部记录 ——
    //    还没放行的平台一条都不能删，否则删掉就等于又给了一次首轮
    const logs = [
      `DELETE FROM platform_access_events
        WHERE occurred_at < datetime(@now, '-30 days')
          AND platform IN (SELECT platform FROM platform_safety_state WHERE first_run_cleared_at IS NOT NULL)`,
      `DELETE FROM collector_runs WHERE finished_at < datetime(@now, '-180 days')`,
      `DELETE FROM model_cache WHERE created_at < datetime(@now, '-60 days')`,
      `DELETE FROM model_usage WHERE occurred_at < datetime(@now, '-365 days')`,
      `DELETE FROM file_ops WHERE status = 'completed' AND settled_at < datetime(@now, '-30 days')`,
      // 「删过、别再收」记一年：站内 id 一年后还冒出来的极少，而这张表不该只增不减
      `DELETE FROM postings_dropped WHERE dropped_at < datetime(@now, '-365 days')`,
    ];
    for (const sql of logs) report.logsPruned += db.prepare(sql).run({ now: nowSql }).changes;

    // 5. 没人指着的 JD 文件。只回收 kind = 'jd'：简历、录音、表单这些只跟投递和面试走，
    //    不归岗位池管。7 天宽限给「刚写进去、指针还没落」的那一瞬
    const referenced = referencedHashes(db);
    const candidates = db.prepare(
      `SELECT sha256 FROM artifacts WHERE kind = 'jd' AND created_at < datetime(@now, '-7 days')`,
    ).all({ now: nowSql }) as { sha256: string }[];
    doomedArtifacts = candidates.map((c) => c.sha256).filter((h) => !referenced.has(h));
    const del = db.prepare('DELETE FROM artifacts WHERE sha256 = ?');
    for (const h of doomedArtifacts) del.run(h);
    report.artifactsDeleted = doomedArtifacts.length;
  })();

  for (const h of doomedArtifacts) {
    fs.rmSync(path.join(paths.artifacts, h.slice(0, 2), h), { recursive: true, force: true });
  }

  // 6. 空出来的页超过四分之一才整理 —— VACUUM 要重写整个文件，小库上也不值得天天做
  const pages = db.pragma('page_count', { simple: true }) as number;
  const free = db.pragma('freelist_count', { simple: true }) as number;
  const pageSize = db.pragma('page_size', { simple: true }) as number;
  if (free > pages / 4 && free * pageSize > 1024 * 1024) {
    db.exec('VACUUM');
    report.vacuumed = true;
  }
  db.pragma('optimize');

  db.prepare('INSERT INTO maintenance_runs (ran_at, report) VALUES (?, ?)').run(nowSql, JSON.stringify(report));
  db.prepare(
    'DELETE FROM maintenance_runs WHERE id NOT IN (SELECT id FROM maintenance_runs ORDER BY id DESC LIMIT 30)',
  ).run();
  return report;
}

/**
 * 库里所有被指着的内容 hash：任何一张表里、任何一个以 `sha256` 结尾的列。
 *
 * 按列名扫而不是写死一张清单：清单会漏掉下一张新表，而漏掉的代价是删掉一份
 * 还被投递引用的 JD。所以约定是 —— **存 artifact 指针的列，名字必须以 sha256 结尾**。
 * 扫到不是 artifact 的（比如 prompt_sha256）只会让少回收几份，不会多删。
 */
export function referencedHashes(db: Db): Set<string> {
  const tables = db
    .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name != 'artifacts'`)
    .all() as { name: string }[];
  const out = new Set<string>();
  for (const { name } of tables) {
    const cols = (db.prepare(`PRAGMA table_info("${name}")`).all() as { name: string }[])
      .map((c) => c.name)
      .filter((c) => c.endsWith('sha256'));
    for (const c of cols) {
      for (const r of db.prepare(`SELECT DISTINCT "${c}" AS h FROM "${name}" WHERE "${c}" IS NOT NULL`).all() as { h: string }[]) {
        out.add(r.h);
      }
    }
  }
  return out;
}
