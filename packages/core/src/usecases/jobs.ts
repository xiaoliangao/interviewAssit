import { IgnoreReason } from '@assit/contract';
import type { Db } from '../db/index.js';
import { currentProfileVersion } from '../facts/version.js';
import { ignoreJob, rubricReview, type RubricReview } from '../scoring/review.js';
import { loadRubric } from '../scoring/rubric.js';
import { scoreAllJobs, type ScoredJob } from '../scoring/run.js';
import { unignoreJob } from '../jobs/query.js';

/**
 * 忽略一个岗位，并把当时的分数一起记下来。
 *
 * 为什么要记当时的分数：`rubric-review` 靠「高分却被忽略」找出你的 rubric
 * 和真实偏好的偏差。事后再查分数是查不到的 —— 那时 rubric 可能已经改过，
 * 分数也跟着变了，而你要比的恰恰是「按当时的规则它有多高」。
 *
 * 这段补分数的 SQL 以前抄在 CLI 里。壳不该知道 `job_scores` 这张表存在。
 */
export function ignore(
  db: Db,
  input: { jobId: string; reason: string; note?: string | null; score?: number | null },
): void {
  // 只收枚举值。自由文本会让 reasonClusters 聚成 N 个 1 条的簇，
  // 「你最常因为什么放弃一个岗位」就再也答不出来 —— 而那是这份数据
  // 唯一的用处。个案细节写 note，不要拼进 reason
  const parsed = IgnoreReason.safeParse(input.reason?.trim());
  if (!parsed.success) {
    throw new Error(
      `忽略原因要从这几个里选：${IgnoreReason.options.join(' / ')}。` +
        '具体情况写在备注里 —— 原因要能归类，归不了类的统计等于没有。',
    );
  }
  const score =
    input.score !== undefined
      ? input.score
      : ((
          db
            .prepare('SELECT final_score FROM job_scores WHERE job_id=? ORDER BY created_at DESC, rowid DESC LIMIT 1')
            .get(input.jobId) as { final_score: number } | undefined
        )?.final_score ?? null);
  ignoreJob(db, input.jobId, parsed.data, score, input.note);
}

export function unignore(db: Db, jobId: string): void {
  unignoreJob(db, jobId);
}

/**
 * 一个岗位的完整打分证据。
 *
 * 现算而不是读缓存：你多半是在改完 rubric 之后问「为什么是这个分」，
 * 这时候拿旧分数回答等于答非所问。
 */
export function explain(db: Db, jobId: string): ScoredJob {
  const [s] = scoreAllJobs(db, loadRubric(), { profileVersion: currentProfileVersion(), jobId });
  if (!s) throw new Error(`没有 job ${jobId}`);
  return s;
}

/** 每周复盘：你的 rubric 和真实偏好差在哪。 */
export function review(
  db: Db,
  opts: { highThreshold?: number; lowThreshold?: number } = {},
): RubricReview {
  return rubricReview(db, currentProfileVersion(), loadRubric().version, opts);
}
