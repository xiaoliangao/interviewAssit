import type { Db } from '../db/index.js';
import { readArtifact } from '../artifacts.js';
import { loadFactsOrThrow } from '../facts/validate.js';
import { generateResume, type GenerateResult } from '../resume/generate.js';
import type { PdfRenderer } from '../resume/render.js';
import { targetRoles } from './context.js';

/**
 * 按一份 JD 生成简历（plan-v2 A2）。
 *
 * 整条主链路的最后一步：确认主张 → 打分 → 挑岗位 → 到这里出 PDF。
 *
 * 两件事在这一层定死：
 *
 * 1. JD 用的是存档那一份，不是线上那一份。 岗位会改 JD，
 *    而你要投的是你看到的那个岗位。`postings.jd_sha256` 指向内容寻址存档。
 * 2. PDF 怎么出由调用方决定。 CLI 拉系统 Chrome，桌面端用
 *    `webContents.printToPDF` —— 打包后的 .app 不该依赖用户装没装 Chrome。
 */

export interface GenerateForJobInput {
  /** 二选一：给 jobId 就用存档的 JD，给 jdText 就用你贴的 */
  jobId?: string;
  jdText?: string;
  targetRole?: string;
  /** draft = 草稿（待确认的主张也进，带占位符）；final = 最终稿 */
  mode?: 'draft' | 'final';
  rewrite?: boolean;
  max?: number;
  label?: string;
  pdf?: PdfRenderer;
  /** 用哪套模板。不传就是 classic */
  template?: string;
}

export interface GenerateForJobResult extends GenerateResult {
  jobId: string | null;
  company: string | null;
  title: string | null;
}

export class NoArchivedJd extends Error {
  constructor(jobId: string) {
    super(
      `岗位 ${jobId} 没有 JD 存档，生成不了针对它的简历。\n` +
        '  先跑一次采集或手动粘一份 JD —— 没有 JD 副本的话，' +
        '一个月后你准备面试时只能对着已经改过的线上版本。',
    );
    this.name = 'NoArchivedJd';
  }
}

/** 岗位的存档 JD。BOSS 文案拿它给关键词排序（resume/boss.ts），所以导出 —— 别另抄一份 */
export function jdOfJob(db: Db, jobId: string): { jdText: string; company: string; title: string } {
  const row = db
    .prepare(
      `SELECT c.canonical_name company, j.title_raw title,
              (SELECT p.jd_sha256 FROM postings p WHERE p.job_id = j.id
                ORDER BY p.collected_at DESC LIMIT 1) jd
         FROM jobs j JOIN companies c ON c.id = j.company_id
        WHERE j.id = ?`,
    )
    .get(jobId) as { company: string; title: string; jd: string | null } | undefined;
  if (!row) throw new Error(`找不到岗位 ${jobId}`);
  if (!row.jd) throw new NoArchivedJd(jobId);
  let jdText: string;
  try {
    jdText = readArtifact(row.jd, 'jd.md').toString('utf8');
  } catch {
    throw new NoArchivedJd(jobId);
  }
  return { jdText, company: row.company, title: row.title };
}

export async function generateForJob(db: Db, input: GenerateForJobInput): Promise<GenerateForJobResult> {
  const facts = loadFactsOrThrow();
  let jdText = input.jdText?.trim() ?? '';
  let company: string | null = null;
  let title: string | null = null;
  if (input.jobId) {
    const j = jdOfJob(db, input.jobId);
    jdText = j.jdText;
    company = j.company;
    title = j.title;
  }
  if (!jdText) throw new Error('要么给一个岗位，要么贴一份 JD —— 简历是按 JD 选主张的。');

  const r = await generateResume(db, facts, {
    jdText,
    targetRole: input.targetRole || targetRoles()[0],
    mode: input.mode ?? 'final',
    rewrite: Boolean(input.rewrite),
    max: input.max,
    label: input.label ?? (company ? `${company}-${title}`.replace(/[/\\:*?"<>|]/g, '_') : undefined),
    pdf: input.pdf,
    template: input.template,
    jobId: input.jobId,
  });
  return { ...r, jobId: input.jobId ?? null, company, title };
}

/**
 * 版本相关的读写全部转给 `resume/versions.ts`。
 *
 * 这一层原来自己写了一份「列出所有版本」的 SQL，少了采用状态和失效理由。
 * 两份 SQL 查同一张表，迟早有一份忘了跟上 —— 而忘掉的那一份不会报错，
 * 只会让界面上少显示一个「这一版已经过期」。
 */
export {
  adoptVersion,
  adoptedFor,
  diffVersions,
  getVersion,
  listVersions,
  staleReasons,
  unadoptVersion,
  versionBullets,
  CannotAdopt,
  type BulletDiff,
  type ResumeVersionRow,
  type VersionBullet,
  type VersionDiff,
} from '../resume/versions.js';
