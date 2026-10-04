import fs from 'node:fs';
import YAML from 'yaml';
import { SourcesFile, type JobSource } from '@assit/contract';
import type { Db } from '../db/index.js';
import { ingestPosting, type IngestOptions } from '../jobs/ingest.js';
import { isDropped } from '../jobs/manage.js';
import { paths } from '../util/paths.js';
import { collect, type CollectOptions } from './platforms.js';

export function loadSourcesFile(file = paths.sources): SourcesFile {
  if (!fs.existsSync(file)) return SourcesFile.parse({});
  // 空文件 YAML.parse 给 null；当成「什么都没配」而不是格式错误
  const parsed = SourcesFile.safeParse(YAML.parse(fs.readFileSync(file, 'utf8')) ?? {});
  if (!parsed.success) {
    throw new Error(
      'facts/sources.yaml 格式有问题：\n' +
        parsed.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`).join('\n'),
    );
  }
  return parsed.data;
}

export function loadSources(file = paths.sources): JobSource[] {
  return loadSourcesFile(file).sources;
}

/**
 * 把采集目标套到一个源上：源自己写了关键词 / 城市的以源为准，没写的用目标里的。
 *
 * 只有 api、feishu、cdp 有搜索词；ATS 是「这家公司全部岗位」，没有可套的东西。
 */
export function applyTarget(source: JobSource, target: { keywords: string[]; cities: string[] }): JobSource {
  if (source.platform !== 'api' && source.platform !== 'cdp' && source.platform !== 'feishu') return source;
  return {
    ...source,
    keywords: source.keywords.length ? source.keywords : target.keywords,
    cities: source.cities.length ? source.cities : target.cities,
  };
}

export interface SourceRunResult {
  sourceId: string;
  platform: string;
  ok: boolean;
  fetched: number;
  ingested: number;
  newJobs: number;
  rejected: { reason: string; sample?: string }[];
  error?: string;
  durationMs: number;
}

/**
 * 跑一个采集源并落库。
 *
 * 单源失败不影响其他源。 采集器坏掉是常态不是意外，
 * 所以异常在这里就被接住并记进 collector_runs，让「智联已经 5 天没抓到东西了」
 * 在岗位池面板上一眼可见 —— 而不是等到某天你发现岗位池不再增长。
 */
export async function runSource(
  db: Db,
  source: JobSource,
  opts: CollectOptions & IngestOptions & { trigger?: 'manual' | 'auto' } = {},
): Promise<SourceRunResult> {
  const startedAt = new Date().toISOString();
  const t0 = Date.now();
  const base: SourceRunResult = {
    sourceId: source.id, platform: source.platform, ok: false,
    fetched: 0, ingested: 0, newJobs: 0, rejected: [], durationMs: 0,
  };

  try {
    const r = await collect(source, { ...opts, db });
    base.fetched = r.fetched;
    base.rejected = r.rejected;
    for (const p of r.postings) {
      // 你删过、说过别再收的：不收回来。记进 rejected，这一轮采到几条、为什么少了几条说得清
      if (isDropped(db, p.platform, p.platform_job_id)) {
        base.rejected.push({ reason: '你删过、说过不再收', sample: p.title });
        continue;
      }
      const ing = ingestPosting(db, p, { extraTech: opts.extraTech });
      base.ingested += 1;
      if (ing.outcome === 'new_job') base.newJobs += 1;
    }
    base.ok = true;
  } catch (e) {
    base.error = (e as Error).message.slice(0, 500);
  }

  base.durationMs = Date.now() - t0;
  db.prepare(
    `INSERT INTO collector_runs
       (source_id, platform, started_at, finished_at, ok, fetched, ingested, new_jobs, error, duration_ms, trigger)
     VALUES (?,?,?,datetime('now'),?,?,?,?,?,?,?)`,
  ).run(
    source.id, source.platform, startedAt, base.ok ? 1 : 0,
    base.fetched, base.ingested, base.newJobs, base.error ?? null, base.durationMs,
    opts.trigger ?? 'manual',
  );
  return base;
}

export interface SourceHealth {
  sourceId: string;
  platform: string;
  lastRunAt: string | null;
  lastOkAt: string | null;
  consecutiveFailures: number;
  lastError: string | null;
  /**
   * 这个源一共带进来多少个新岗位。
   *
   * 取自 `collector_runs` 的累计 `new_jobs` —— 那是每次跑完当场记下的事实。
   * 早先是拿 `postings.platform` 去猜，而那里的 platform 和 sources.yaml 里的
   * **不是一回事**：前者是「哪个站」（tencent / boss / paste），后者是
   * 「哪种采集器」（api / greenhouse / cdp）。于是一个用 api 采集器抓腾讯的源
   * 永远匹配不上自己抓回来的岗位，健康度里写着「0 个岗位」，
   * 而池子里正躺着它带回来的 30 个。
   */
  totalJobs: number;
}

/** 采集源健康度。放在岗位池面板里，不藏进设置页 —— 这是运营数据不是配置。 */
export function sourceHealth(db: Db, sources: JobSource[]): SourceHealth[] {
  return sources.map((s) => {
    const runs = db
      .prepare('SELECT * FROM collector_runs WHERE source_id = ? ORDER BY id DESC LIMIT 50')
      .all(s.id) as any[];
    let consecutiveFailures = 0;
    for (const r of runs) {
      if (r.ok) break;
      consecutiveFailures += 1;
    }
    const lastOk = runs.find((r) => r.ok);
    const totals = db
      .prepare('SELECT COALESCE(SUM(new_jobs), 0) n FROM collector_runs WHERE source_id = ?')
      .get(s.id) as { n: number };
    return {
      sourceId: s.id,
      platform: s.platform,
      lastRunAt: runs[0]?.finished_at ?? null,
      lastOkAt: lastOk?.finished_at ?? null,
      consecutiveFailures,
      lastError: runs[0]?.ok ? null : (runs[0]?.error ?? null),
      totalJobs: totals.n,
    };
  });
}
