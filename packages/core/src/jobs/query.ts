import { readArtifact } from '../artifacts.js';
import type { Db } from '../db/index.js';
import type { ScoreTrace } from '../scoring/score.js';
import type { StoredAttrs } from './parse.js';

/**
 * 岗位池的只读查询层。
 *
 * 放在 core 而不是桌面壳里：它是领域逻辑，CLI 和 UI 用的是同一份。
 * 桌面壳只负责把它画出来 —— 这样「换个前端」永远不会变成「把筛选逻辑再实现一遍」。
 */

export interface JobRow {
  jobId: string;
  company: string;
  title: string;
  city: string | null;
  salaryRaw: string | null;
  roleFamily: string | null;
  finalScore: number | null;
  rawScore: number | null;
  coverage: number | null;
  hardGaps: string[];
  caps: string[];
  cappedBy: string | null;
  unknownDims: string[];
  injectionFlags: string[];
  platforms: string[];
  urls: string[];
  firstSeenAt: string;
  lastSeenAt: string | null;
  jdVersions: number;
  ignoredReason: string | null;
  applied: boolean;
  /** 每个挂牌都很久没再采到了（jobs/maintain.ts 的下架判定）。池子默认不显示 */
  stale: boolean;
}

export interface JobFilter {
  minScore?: number;
  minCoverage?: number;
  roleFamilies?: string[];
  platforms?: string[];
  /** 公司名或职位名的模糊匹配 */
  search?: string;
  /** 默认不显示已忽略的 */
  includeIgnored?: boolean;
  /** 默认显示硬门槛未过的（只是沉底），JD 门槛常常虚标 */
  hideHardGaps?: boolean;
  limit?: number;
  offset?: number;
  /** 只看这个时间之后首次出现的。在 SQL 里过滤 —— 先取一页再按日期筛
   *  会让「今日新增」在前一页全是老岗位时显示成 0（同 R06 那类错误） */
  firstSeenSince?: string;
  /** 默认不显示下架的：再采集时一直没再见到它，多半已经关了 */
  includeStale?: boolean;
  /**
   * 岗位池的两栏：boss 是挂在 BOSS 上的，portal（网申）是挂在任何别处的 —— 官网、飞书招聘、
   * 贴进来的。按挂牌算，不按岗位算：同一个岗位两边都挂着，两栏里都有它，各自的「怎么投」不一样
   */
  source?: 'portal' | 'boss';
}

/** 算 BOSS 的挂牌：采集来的是 boss，贴进来的带链接时是那个链接的域名 */
export const BOSS_PLATFORMS = ['boss', 'zhipin.com'] as const;
const BOSS_IN = BOSS_PLATFORMS.map((p) => `'${p}'`).join(',');

interface Versions {
  profileVersion: string;
  rubricVersion: string;
}

const BASE_SELECT = `
  SELECT j.id AS jobId, j.title_raw AS title, j.city, j.salary_raw AS salaryRaw,
         j.role_family AS roleFamily, j.first_seen_at AS firstSeenAt, j.last_seen_at AS lastSeenAt,
         c.canonical_name AS company,
         s.final_score AS finalScore, s.raw_score AS rawScore,
         s.coverage AS coverage, s.trace_json AS traceJson,
         i.reason AS ignoredReason,
         (SELECT group_concat(DISTINCT p.platform) FROM postings p WHERE p.job_id = j.id) AS platforms,
         (SELECT group_concat(p.url, char(10)) FROM postings p WHERE p.job_id = j.id AND p.url IS NOT NULL) AS urls,
         (SELECT COUNT(*) FROM posting_jd_history h
            JOIN postings p2 ON p2.id = h.posting_id WHERE p2.job_id = j.id) AS jdVersions,
         (SELECT COUNT(*) FROM applications a
            JOIN postings p3 ON p3.id = a.posting_id WHERE p3.job_id = j.id) AS appliedCount,
         NOT EXISTS (SELECT 1 FROM postings p4 WHERE p4.job_id = j.id AND p4.is_active = 1) AS stale
  FROM jobs j
  JOIN companies c ON c.id = j.company_id
  LEFT JOIN job_scores s ON s.id = (
       SELECT s2.id FROM job_scores s2
        WHERE s2.job_id = j.id
          AND s2.profile_version = @profileVersion AND s2.rubric_version = @rubricVersion
        ORDER BY s2.created_at DESC, s2.rowid DESC LIMIT 1)
  LEFT JOIN jobs_ignored i ON i.job_id = j.id
`;

function toRow(r: any): JobRow {
  const trace: Partial<ScoreTrace> = r.traceJson ? JSON.parse(r.traceJson) : {};
  return {
    jobId: r.jobId,
    company: r.company,
    title: r.title,
    city: r.city,
    salaryRaw: r.salaryRaw,
    roleFamily: r.roleFamily,
    finalScore: r.finalScore,
    rawScore: r.rawScore,
    coverage: r.coverage,
    hardGaps: trace.hard_gaps ?? [],
    caps: trace.caps ?? [],
    cappedBy: trace.capped_by ?? null,
    unknownDims: trace.unknown_dims ?? [],
    injectionFlags: trace.injection_flags ?? [],
    platforms: r.platforms ? String(r.platforms).split(',') : [],
    urls: r.urls ? String(r.urls).split('\n').filter(Boolean) : [],
    firstSeenAt: r.firstSeenAt,
    lastSeenAt: r.lastSeenAt,
    jdVersions: r.jdVersions ?? 0,
    ignoredReason: r.ignoredReason ?? null,
    applied: (r.appliedCount ?? 0) > 0,
    stale: Boolean(r.stale),
  };
}

export function queryJobs(db: Db, v: Versions, filter: JobFilter = {}): JobRow[] {
  const where: string[] = [];
  const params: Record<string, unknown> = { ...v };

  if (!filter.includeIgnored) where.push('i.job_id IS NULL');
  if (!filter.includeStale) {
    where.push('EXISTS (SELECT 1 FROM postings pa WHERE pa.job_id = j.id AND pa.is_active = 1)');
  }
  if (filter.minScore !== undefined) {
    where.push('COALESCE(s.final_score, -1) >= @minScore');
    params.minScore = filter.minScore;
  }
  if (filter.minCoverage !== undefined) {
    where.push('COALESCE(s.coverage, 0) >= @minCoverage');
    params.minCoverage = filter.minCoverage;
  }
  if (filter.roleFamilies?.length) {
    where.push(`j.role_family IN (${filter.roleFamilies.map((_, i) => `@rf${i}`).join(',')})`);
    filter.roleFamilies.forEach((f, i) => (params[`rf${i}`] = f));
  }
  if (filter.search) {
    where.push('(c.canonical_name LIKE @search OR j.title_raw LIKE @search)');
    params.search = `%${filter.search}%`;
  }
  // 平台和硬缺口以前是取完一页之后在 JS 里过滤的（code-review R06）。
  // 后果：筛「BOSS」+ limit=1 时，如果第一页那一条来自 51job，就返回空 ——
  // 你会以为没有 BOSS 的岗位。分页必须在筛选之后发生，
  // 否则 limit 越小，漏得越多。
  if (filter.platforms?.length) {
    where.push(
      `EXISTS (SELECT 1 FROM postings pf WHERE pf.job_id = j.id AND pf.platform IN (${
        filter.platforms.map((_, i) => `@pf${i}`).join(',')
      }))`,
    );
    filter.platforms.forEach((p, i) => (params[`pf${i}`] = p));
  }
  if (filter.source) {
    where.push(
      `EXISTS (SELECT 1 FROM postings ps WHERE ps.job_id = j.id AND ps.platform ${
        filter.source === 'boss' ? 'IN' : 'NOT IN'
      } (${BOSS_IN})${filter.includeStale ? '' : ' AND ps.is_active = 1'})`,
    );
  }
  if (filter.hideHardGaps) {
    where.push(`json_extract(COALESCE(s.trace_json,'{}'), '$.hard_gaps') IN ('[]','')`);
  }
  if (filter.firstSeenSince) {
    where.push('j.first_seen_at >= @firstSeenSince');
    params.firstSeenSince = filter.firstSeenSince;
  }

  const sql =
    BASE_SELECT +
    (where.length ? ` WHERE ${where.join(' AND ')}` : '') +
    // 排序刻意不乘 coverage：final_score × coverage 看着合理，实际等价于
    // 对 unknown 记负分，和「未知保持未知」自相矛盾。
    // 硬门槛没过的沉底但不消失 —— JD 的门槛常常是虚标的。
    `
    ORDER BY (CASE WHEN json_extract(COALESCE(s.trace_json,'{}'), '$.hard_gaps') IN ('[]','') THEN 0 ELSE 1 END) ASC,
             COALESCE(s.final_score, -1) DESC,
             j.first_seen_at DESC
    LIMIT @limit OFFSET @offset`;

  params.limit = filter.limit ?? 200;
  params.offset = filter.offset ?? 0;

  const rows = db.prepare(sql).all(params) as any[];
  return rows.map(toRow);
}

export interface JobDetail extends JobRow {
  /** 最近一次挂牌。记录投递要的是具体哪一次挂牌，不是 job */
  postingId: string | null;
  applyChannel: string | null;
  trace: ScoreTrace | null;
  attrs: StoredAttrs;
  jdText: string | null;
  jdSha256: string | null;
  postings: {
    platform: string;
    url: string | null;
    collectedAt: string;
    collectedBy: string | null;
    jdVersions: number;
  }[];
}

export function jobDetail(db: Db, v: Versions, jobId: string): JobDetail | null {
  const row = db.prepare(`${BASE_SELECT} WHERE j.id = @jobId`).get({ ...v, jobId }) as any;
  if (!row) return null;

  const job = db.prepare('SELECT attrs FROM jobs WHERE id = ?').get(jobId) as { attrs: string };
  const postings = db
    .prepare(
      `SELECT p.id AS postingId, p.platform, p.url, p.apply_channel AS applyChannel,
              p.collected_at AS collectedAt, p.collected_by AS collectedBy,
              p.jd_sha256 AS jdSha256,
              (SELECT COUNT(*) FROM posting_jd_history h WHERE h.posting_id = p.id) AS jdVersions
       FROM postings p WHERE p.job_id = ? ORDER BY p.collected_at DESC`,
    )
    .all(jobId) as any[];

  const jdSha = postings[0]?.jdSha256 ?? null;
  let jdText: string | null = null;
  if (jdSha) {
    try {
      jdText = readArtifact(jdSha, 'jd.md').toString('utf8');
    } catch {
      jdText = null; // 存档丢了不该让详情页打不开
    }
  }

  return {
    ...toRow(row),
    // 记录投递要的是具体哪一次挂牌，不是 job —— 同一个岗位可能在
    // 两个平台各挂一次，而你只投了其中一个。取最近采到的那条。
    postingId: postings[0]?.postingId ?? null,
    applyChannel: postings[0]?.applyChannel ?? null,
    trace: row.traceJson ? JSON.parse(row.traceJson) : null,
    attrs: JSON.parse(job?.attrs ?? '{}'),
    jdText,
    jdSha256: jdSha,
    postings: postings.map((p) => ({
      platform: p.platform,
      url: p.url,
      collectedAt: p.collectedAt,
      collectedBy: p.collectedBy,
      jdVersions: p.jdVersions,
    })),
  };
}

// ── 今日 ───────────────────────────────────────────────────────────────────

export interface TodaySummary {
  /** 今天新入库的岗位 */
  newToday: number;
  /** 其中达到高分线的 */
  newHighScore: number;
  highScoreThreshold: number;
  /** 还没打分的（改了 rubric 或刚采集完） */
  unscored: number;
  /** 连续失败的采集源，需要你去看一眼 */
  brokenSources: { sourceId: string; consecutiveFailures: number; lastError: string | null }[];
  /** 待你确认的公司别名 —— 别让系统悄悄把两家公司合成一家 */
  pendingAliases: number;
  topNew: JobRow[];
}

/**
 * 今日面板的数据。
 *
 * 每一条都要能点进去有明确下一步 —— 放了折线图的今日页，第三天就没人开了。
 * M1 只做「新增高分岗位」这一张卡，其余等后面阶段再补。
 */
export function todaySummary(
  db: Db,
  v: Versions,
  opts: { threshold?: number; now?: Date } = {},
): TodaySummary {
  const threshold = opts.threshold ?? 70;
  const since = new Date((opts.now ?? new Date()).getTime() - 24 * 3600 * 1000)
    .toISOString()
    .slice(0, 19)
    .replace('T', ' ');

  const newToday = (
    db.prepare('SELECT COUNT(*) n FROM jobs WHERE first_seen_at >= ?').get(since) as any
  ).n as number;

  const newHighScore = (
    db
      .prepare(
        `SELECT COUNT(*) n FROM jobs j
         JOIN job_scores s ON s.id = (
                SELECT s2.id FROM job_scores s2
                 WHERE s2.job_id = j.id
                   AND s2.profile_version = @profileVersion AND s2.rubric_version = @rubricVersion
                 ORDER BY s2.created_at DESC, s2.rowid DESC LIMIT 1)
         LEFT JOIN jobs_ignored i ON i.job_id = j.id
         WHERE j.first_seen_at >= @since AND s.final_score >= @threshold AND i.job_id IS NULL`,
      )
      .get({ ...v, since, threshold }) as any
  ).n as number;

  const unscored = (
    db
      .prepare(
        `SELECT COUNT(*) n FROM jobs j
          WHERE NOT EXISTS (
            SELECT 1 FROM job_scores s WHERE s.job_id = j.id
              AND s.profile_version = @profileVersion AND s.rubric_version = @rubricVersion)`,
      )
      .get(v) as any
  ).n as number;

  const broken = db
    .prepare(
      `SELECT source_id AS sourceId, ok, error FROM collector_runs
       WHERE id IN (SELECT MAX(id) FROM collector_runs GROUP BY source_id)`,
    )
    .all() as any[];
  const brokenSources = broken
    .filter((r) => !r.ok)
    .map((r) => {
      const runs = db
        .prepare('SELECT ok FROM collector_runs WHERE source_id = ? ORDER BY id DESC LIMIT 20')
        .all(r.sourceId) as any[];
      let n = 0;
      for (const x of runs) {
        if (x.ok) break;
        n += 1;
      }
      return { sourceId: r.sourceId, consecutiveFailures: n, lastError: r.error ?? null };
    });

  const pendingAliases = (
    db
      .prepare(
        `SELECT COUNT(*) n FROM company_aliases
         WHERE confirmed_by_user = 0 AND alias NOT LIKE 'fp:%'`,
      )
      .get() as any
  ).n as number;

  // 日期条件进 SQL：先取前 10 再按日期筛，会让前一页全是老岗位时
  // 「今日新增」显示成 0 —— 和 R06 是同一类错误
  const topNew = queryJobs(db, v, { minScore: threshold, firstSeenSince: since, limit: 10 });

  return {
    newToday,
    newHighScore,
    highScoreThreshold: threshold,
    unscored,
    brokenSources,
    pendingAliases,
    topNew,
  };
}

export interface JobCounts { total: number; portal: number; boss: number }

/**
 * 岗位池和两栏上的数，按全库数。以前在外壳里拿列表那一页（前 200 个）数：池子过了 200 个，
 * 刚采来、还没评分的排在最后、不在那一页里 —— BOSS 栏里明明有一条，栏上写着「BOSS 0」（2026-10-13 真碰上）。
 * 口径和 queryJobs 的默认一样：不算忽略的、不算下架的；两栏按还挂着的挂牌算
 */
export function countJobs(db: Db): JobCounts {
  const on = (op: 'IN' | 'NOT IN') =>
    `EXISTS (SELECT 1 FROM postings p WHERE p.job_id = j.id AND p.is_active = 1 AND p.platform ${op} (${BOSS_IN}))`;
  const r = db.prepare(
    `SELECT COUNT(*) total, COALESCE(SUM(${on('NOT IN')}), 0) portal, COALESCE(SUM(${on('IN')}), 0) boss
       FROM jobs j LEFT JOIN jobs_ignored i ON i.job_id = j.id
      WHERE i.job_id IS NULL
        AND EXISTS (SELECT 1 FROM postings pa WHERE pa.job_id = j.id AND pa.is_active = 1)`,
  ).get() as JobCounts;
  return { total: r.total, portal: r.portal, boss: r.boss };
}

/** 筛选器要用的可选值。空的选项不该出现在下拉里。 */
export function facets(db: Db): { roleFamilies: string[]; platforms: string[]; cities: string[] } {
  const col = (sql: string) => (db.prepare(sql).all() as any[]).map((r) => r.v).filter(Boolean);
  return {
    roleFamilies: col('SELECT DISTINCT role_family v FROM jobs ORDER BY v'),
    platforms: col('SELECT DISTINCT platform v FROM postings ORDER BY v'),
    cities: col('SELECT DISTINCT city v FROM jobs ORDER BY v'),
  };
}

export function unignoreJob(db: Db, jobId: string): void {
  db.prepare('DELETE FROM jobs_ignored WHERE job_id = ?').run(jobId);
}

// ── 按渠道 → 公司分组 ──────────────────────────────────────────────────────

/**
 * 投递渠道。用 `apply_channel` 而不是 `platform` 分组。
 *
 * 因为决定「这个岗位怎么投」的不是它从哪采来的，而是投出去要做什么动作：
 * BOSS 是打招呼聊天，网申是填一张表。这两件事在你的日程上完全不同 ——
 * 打招呼是 30 秒，网申是 15 分钟。按平台分组会把腾讯官网和 Greenhouse
 * 拆成两堆，而它们对你是同一件事。
 */
export const CHANNEL_LABELS: Record<string, string> = {
  chat: 'BOSS / 直聊',
  form: '网申表单',
  email: '邮件投递',
  external: '跳转外部',
  unknown: '方式未知',
};

export const CHANNEL_HINTS: Record<string, string> = {
  chat: '在线沟通，约 30 秒，需登录',
  form: '填写网申表单，约 15 分钟',
  email: '通过邮件发送简历',
  external: '跳转到公司招聘系统',
  unknown: '未识别投递方式',
};

/** 按什么把岗位分堆。 */
export type GroupBy = 'company' | 'channel';

export interface JobGroup {
  /** 分组键：公司 id 或渠道名。界面拿它做选中态，不要拿 label —— 公司会重名 */
  key: string;
  label: string;
  /** 一句说明这一堆是什么。公司分组下是城市摘要，渠道分组下是「这条路要花多久」 */
  hint: string;
  count: number;
  /** 这一堆里最高的分数。分组按它排 —— 你关心的是「哪一堆有好岗位」 */
  topScore: number | null;
  applied: number;
  jobs: JobRow[];
}

/**
 * 同一个岗位挂在多个平台上时，算它属于哪条投递路。
 *
 * 之前这里是 `MAX(apply_channel)`，那取的是字母序最大 —— 一个既挂在 BOSS
 * （chat，打个招呼 30 秒）又挂在公司官网（form，填表 15 分钟）的岗位会被
 * 归到 form，因为 'form' > 'chat'。字母序在这里没有任何含义。
 *
 * 改成显式优先级，取**对你最省事的那条**：有直聊就别去填表。
 */
const CHANNEL_RANK: Record<string, number> = {
  chat: 4, form: 3, email: 2, external: 1, unknown: 0,
};

function pickChannel(all: string[]): string {
  let best = 'unknown';
  for (const c of all) {
    if ((CHANNEL_RANK[c] ?? 0) > (CHANNEL_RANK[best] ?? 0)) best = c;
  }
  return best;
}

/**
 * 岗位池的分组视图。
 *
 * 复用 `queryJobs` 而不是另写一条 SQL —— 排序规则（不乘 coverage、
 * 硬门槛沉底）和筛选逻辑只该有一处实现，两份必然漂移。
 *
 * **只分一层。** 早先是渠道 → 公司 → 岗位两层，那在一条 320 像素宽的
 * 列表里太深了：两层展开之后一屏放不下三个岗位。改成一层 + 每行带渠道标，
 * 想看「今天要填几张表」按渠道分，想看「哪几家值得投」按公司分。
 *
 * 两种分法各自回答一个问题，不是同一个问题的两种皮肤：
 *   - 按公司：哪家有好岗位。一家有 1 个 85 分的，比一家有 20 个 40 分的值得先看
 *   - 按渠道：今天这批要花多久。打招呼 30 秒一个，网申 15 分钟一张表
 */
export function groupJobs(
  db: Db,
  v: Versions,
  filter: JobFilter = {},
  by: GroupBy = 'company',
): JobGroup[] {
  const rows = queryJobs(db, v, { ...filter, limit: filter.limit ?? 500 });

  const chanOf = new Map<string, string>();
  for (const r of db
    .prepare('SELECT job_id, apply_channel ch FROM postings WHERE apply_channel IS NOT NULL')
    .all() as { job_id: string; ch: string }[]) {
    chanOf.set(r.job_id, pickChannel([chanOf.get(r.job_id) ?? 'unknown', r.ch || 'unknown']));
  }
  const companyOf = new Map(
    (db.prepare('SELECT j.id, j.company_id, c.canonical_name FROM jobs j JOIN companies c ON c.id = j.company_id')
      .all() as { id: string; company_id: string; canonical_name: string }[])
      .map((r) => [r.id, { id: r.company_id, name: r.canonical_name }]),
  );

  const groups = new Map<string, JobGroup & { cities: Set<string>; channels: Set<string> }>();
  for (const j of rows) {
    const ch = chanOf.get(j.jobId) ?? 'unknown';
    const co = companyOf.get(j.jobId) ?? { id: `name:${j.company}`, name: j.company };
    const key = by === 'company' ? co.id : ch;
    const label = by === 'company' ? co.name : (CHANNEL_LABELS[ch] ?? ch);
    if (!groups.has(key)) {
      groups.set(key, {
        key, label, hint: '', count: 0, topScore: null, applied: 0, jobs: [],
        cities: new Set(), channels: new Set(),
      });
    }
    const g = groups.get(key)!;
    g.jobs.push(j);
    g.count += 1;
    if (j.applied) g.applied += 1;
    if (j.city) g.cities.add(j.city);
    g.channels.add(ch);
    if (j.finalScore !== null && (g.topScore === null || j.finalScore > g.topScore)) {
      g.topScore = j.finalScore;
    }
  }

  return [...groups.values()]
    .map(({ cities, channels, ...g }) => ({
      ...g,
      hint:
        by === 'channel'
          ? (CHANNEL_HINTS[g.key] ?? '')
          // 公司那一堆的说明是「在哪些城市、要走哪条路」—— 决定要不要点开的就是这两件事
          : [
              [...cities].slice(0, 3).join(' / ') + (cities.size > 3 ? ` 等 ${cities.size} 地` : ''),
              [...channels].map((c) => CHANNEL_LABELS[c] ?? c).join('、'),
            ].filter(Boolean).join('　'),
    }))
    // 有分的排前面按分排，一个都没打过分的按岗位数排 ——
    // 「还没打分」不该被当成「分很低」沉到底（同 §0.2 原则 4）
    .sort((a, b) => (b.topScore ?? -1) - (a.topScore ?? -1) || b.count - a.count);
}
