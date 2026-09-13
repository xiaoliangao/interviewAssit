import type { Db } from '../db/index.js';
import { loadSources, runSource, type SourceRunResult } from '../collectors/run.js';
import { ingestPosting, pastedPosting, reparseJobs } from '../jobs/ingest.js';
import { scoreAllJobs, type ScoredJob } from '../scoring/run.js';
import { currentProfileVersion } from '../facts/version.js';
import { loadRubric } from '../scoring/rubric.js';
import { extraTech } from './context.js';

/** 入库与打分：四个壳都要走的同一条路。 */

export interface PasteInput {
  jdText: string;
  url?: string;
  company?: string;
  title?: string;
  city?: string;
  salaryRaw?: string;
}

export interface PasteResult {
  outcome: string;
  jobId: string;
  postingId: string;
}

/**
 * 通道 0：粘贴一份 JD 入库。
 *
 * 零风险、覆盖一切平台，而且走的下游处理和采集器**完全一样** ——
 * 这一点很重要：它意味着「手动粘的岗位」不是二等公民，打分、去重、
 * 简历生成对它一视同仁。
 */
export function pasteJob(db: Db, input: PasteInput): PasteResult {
  if (!input.jdText?.trim()) throw new Error('JD 正文不能为空');
  const r = ingestPosting(db, pastedPosting(input), { extraTech: extraTech() });
  return { outcome: r.outcome, jobId: r.jobId, postingId: r.postingId };
}

export interface CollectOptions {
  sourceId?: string;
  limit?: number;
}

/**
 * 跑采集源。
 *
 * **单源失败不中断其他源** —— 采集器坏掉是常态不是意外：一个站改版了，
 * 不该让今天别的源一条都采不到。
 */
export async function collect(db: Db, opts: CollectOptions = {}): Promise<SourceRunResult[]> {
  const all = loadSources().filter((s) => s.enabled && (!opts.sourceId || s.id === opts.sourceId));
  if (all.length === 0) {
    throw new Error('没有启用的采集源。先在事实库的采集源里配置（或 data/facts/sources.yaml）。');
  }
  const tech = extraTech();
  const out: SourceRunResult[] = [];
  for (const s of all) out.push(await runSource(db, s, { limit: opts.limit ?? 200, extraTech: tech }));
  return out;
}

export interface ScoreAllResult {
  count: number;
  rubricVersion: string;
  rubricFile: string;
  profileVersion: string;
  scored: ScoredJob[];
}

/** 全量打分。rubric 加载不了就抛 —— 没有规则时「打了分」才是最坏的结果。 */
export function scoreAll(
  db: Db,
  opts: { force?: boolean; jobId?: string; rubricName?: string } = {},
): ScoreAllResult {
  const loaded = loadRubric(opts.rubricName);
  const profileVersion = currentProfileVersion();
  const scored = scoreAllJobs(db, loaded, {
    profileVersion,
    force: Boolean(opts.force),
    jobId: opts.jobId,
  });
  return {
    count: scored.length,
    rubricVersion: loaded.version,
    rubricFile: loaded.file,
    profileVersion,
    scored,
  };
}

/** 用当前词表重新解析已入库的 JD（改了技术词表或解析规则之后要跑）。 */
export function reparse(db: Db, opts: { jobId?: string } = {}): ReturnType<typeof reparseJobs> {
  return reparseJobs(db, { extraTech: extraTech(), jobId: opts.jobId });
}
