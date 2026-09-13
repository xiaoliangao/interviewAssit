import { readArtifact } from '../artifacts.js';
import type { Db } from '../db/index.js';
import type { SalaryParse, StoredAttrs } from '../jobs/parse.js';
import { newId, sha256 } from '../util/hash.js';
import type { LoadedRubric } from './rubric.js';
import { scoreJob, sortKey, type ScoreTrace } from './score.js';

/**
 * 对库里的岗位打分并落库。
 *
 * **一次评分是一条不可变记录。** 唯一键是 (job_id, input_sha256) ——
 * 指纹覆盖参与评分的全部输入：选定挂牌的 JD、实际属性、公司信号、
 * 城市薪资、rubric 内容、profile 版本、解析器与算法版本。
 *
 * 两条后果，都是审查里实打实踩到的：
 *   - 改了 JD 再普通 `score`，指纹不同 → 重算，而不是命中旧缓存（R02）。
 *     旧键只有三元组，于是界面上那个 100 分是对着一份已经不存在的 JD 算的。
 *   - 重算是**新增一行**，不是覆盖（R03）。`applications.score_id` 指着
 *     投递当时那一行，它永远不动 —— 历史不该被现在的规则改写。
 *
 * 「当前分数」= 该 job 在当前 profile/rubric 下最新的那一行。
 */

/** 打分算法版本。改了计分逻辑就要 +1，否则旧指纹会命中新代码算不出的结果。 */
export const SCORE_ALGO_VERSION = 2;
/** JD 解析器版本。词表或抽取规则变了就要 +1 —— attrs 会跟着变。 */
export const PARSER_VERSION = 2;

export interface ScoredJob {
  jobId: string;
  title: string;
  company: string;
  city: string | null;
  salaryRaw: string | null;
  trace: ScoreTrace;
}

export interface ScoreRunOptions {
  profileVersion: string;
  /** 已有同版本分数时重算 */
  force?: boolean;
  /** 只打这一个岗位 */
  jobId?: string;
}

export function scoreAllJobs(db: Db, loaded: LoadedRubric, opts: ScoreRunOptions): ScoredJob[] {
  const where = opts.jobId ? 'WHERE j.id = ?' : '';
  const rows = db
    .prepare(
      `SELECT j.*, c.canonical_name AS company, c.outsourcing_likelihood AS outsourcing,
              (SELECT p.jd_sha256 FROM postings p WHERE p.job_id = j.id
               ORDER BY p.collected_at DESC LIMIT 1) AS jd_sha256
       FROM jobs j JOIN companies c ON c.id = j.company_id ${where}`,
    )
    .all(...(opts.jobId ? [opts.jobId] : [])) as any[];

  const out: ScoredJob[] = [];
  // **只追加，不覆盖**（code-review R03）。原来是 ON CONFLICT DO UPDATE，
  // 而 `applications.score_id` 指着那一行 —— 于是「改了 JD 之后重算」
  // 会把三个月前那次投递当时的分数一起改掉：历史被现在的规则改写。
  const insert = db.prepare(
    `INSERT INTO job_scores
       (id, job_id, profile_version, rubric_version, final_score, raw_score, coverage,
        trace_json, input_sha256)
     VALUES (?,?,?,?,?,?,?,?,?)`,
  );

  for (const r of rows) {
    let jdText = '';
    if (r.jd_sha256) {
      try {
        jdText = readArtifact(r.jd_sha256, 'jd.md').toString('utf8');
      } catch {
        jdText = '';
      }
    }

    const attrs = JSON.parse(r.attrs || '{}') as StoredAttrs;

    // 输入指纹（code-review R02）。参与评分的每一样东西都进去：
    // 选定挂牌的 JD、实际属性、公司信号、城市与薪资、rubric 内容、
    // profile 版本、解析器与算法版本。**任何一样变了就是另一次评分**，
    // 不是同一次评分的新值 —— 旧的缓存键只有三元组，改了 JD 也照样命中。
    const fingerprint = sha256(
      JSON.stringify({
        algo: SCORE_ALGO_VERSION,
        parser: PARSER_VERSION,
        jd: r.jd_sha256 ?? null,
        attrs,
        city: r.city ?? null,
        salary: [r.salary_min_yuan, r.salary_max_yuan, r.salary_months, r.salary_raw ?? ''],
        role: r.role_family ?? null,
        outsourcing: r.outsourcing ?? null,
        rubric: loaded.version,
        profile: opts.profileVersion,
      }),
    );

    if (!opts.force) {
      const hit = db
        .prepare('SELECT trace_json FROM job_scores WHERE job_id = ? AND input_sha256 = ?')
        .get(r.id, fingerprint) as { trace_json: string } | undefined;
      if (hit) {
        out.push(toScored(r, JSON.parse(hit.trace_json)));
        continue;
      }
    }
    const salary: SalaryParse = {
      min: r.salary_min_yuan, max: r.salary_max_yuan, months: r.salary_months,
      // 薪数的出处入库时就跟着 attrs 走了。少了它，「JD 明写 12 薪」
      // 和「没写，我们按 12 估的」在库里长得一模一样。
      monthsConfidence: attrs.salary_months_confidence ?? (r.salary_months ? 'inferred' : 'unknown'),
      raw: r.salary_raw ?? '',
    };

    const trace = scoreJob({
      rubric: loaded.rubric,
      rubricVersion: loaded.version,
      profileVersion: opts.profileVersion,
      jdText,
      attrs,
      salary,
      city: r.city,
      outsourcingLikelihood: r.outsourcing ?? null,
      roleFamily: r.role_family ?? null,
    });

    // 同一份输入重复算（--force）时不再插第二行：指纹相同说明结果也相同，
    // 追加只会让「当前分数」多出一堆一模一样的 revision。
    db.prepare('DELETE FROM job_scores WHERE job_id = ? AND input_sha256 = ?')
      .run(r.id, fingerprint);
    insert.run(
      newId('score-'), r.id, opts.profileVersion, loaded.version,
      trace.final_score, trace.raw_score, trace.coverage, JSON.stringify(trace), fingerprint,
    );
    out.push(toScored(r, trace));
  }

  return out.sort((a, b) => {
    const [ga, sa] = sortKey(a.trace);
    const [gb, sb] = sortKey(b.trace);
    return ga - gb || sa - sb || a.jobId.localeCompare(b.jobId);
  });
}

function toScored(r: any, trace: ScoreTrace): ScoredJob {
  return {
    jobId: r.id, title: r.title_raw, company: r.company,
    city: r.city, salaryRaw: r.salary_raw, trace,
  };
}
