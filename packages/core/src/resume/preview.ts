import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Profile } from '@assit/contract';
import type { Db } from '../db/index.js';
import { loadFactsOrThrow } from '../facts/validate.js';
import { sha256 } from '../util/hash.js';
import { ensureDir, paths } from '../util/paths.js';
import { buildDoc, type ResumeDoc } from './doc.js';
import type { BulletDraft } from './guard.js';
import { compileLatex, probeLatex, type EngineProbe } from './latex-engine.js';
import { htmlToPdf, type PdfRenderer } from './render.js';
import {
  BadTemplate,
  assertImportable,
  findTemplate,
  importTemplate,
  renderTemplateHtml,
  renderTemplateLatex,
  renderUnsaved,
  type CustomTemplateInput,
  type ResumeTemplate,
} from './templates/index.js';

/**
 * 模板预览：每一套模板排出来到底长什么样。
 *
 * 以前模板列表上只有名字和一句描述 —— 「深蓝小标题配细下划线」读十遍也想象不出
 * 那张纸。选模板是一个看图的决定，所以这里给的是真实的 PDF：和生成简历走同一条
 * 排版路径（网页模板经外壳的 `host:pdf`，LaTeX 经本机 TeX），预览长什么样，
 * 生成出来就长什么样。
 *
 * ## 两种内容
 *
 *   - **示例内容**（默认）：一份编出来的档案。看版式不需要你的真实信息，
 *     而且所有人看到的是同一份，好比较。
 *   - **我的内容**：你的档案 + 最近一版简历的正文。只在这台机器上排，
 *     落在系统临时目录里，不进存档、不进备份。
 *
 * 预览不是生成：它不选主张、不调模型、不过闸门。「我的内容」排的是一版
 * 已经生成过、闸门已经看过的正文，换一身衣服而已。
 */

export type PreviewSource = 'sample' | 'mine';

export interface TemplatePreview {
  templateId: string;
  source: PreviewSource;
  ok: boolean;
  /** 排出来的 PDF。示例内容在数据目录的缓存里，我的内容在系统临时目录里 */
  pdfPath?: string;
  /** 没排出来是因为缺 TeX —— 装上就能看，和「这套模板坏了」是两回事 */
  needs?: 'tex';
  /** 没排出来的原因，一句人话 */
  error?: string;
  /** 这次是不是直接用的缓存 */
  cached: boolean;
  /** 我的内容用的是哪一版，或者为什么只排了档案部分 */
  note?: string;
}

/**
 * 缓存失效的手动开关。
 *
 * 缓存键是「排出来的 HTML / .tex 全文」的 hash，模板或内容改一个字就换键 ——
 * 但外壳那边怎么把 HTML 排成 PDF（WebPdf.swift 的分页）不在这份文本里。
 * 动了排版器，就把这个数加一。
 */
export const PREVIEW_REV = 1;

// ── 示例内容 ────────────────────────────────────────────────────────────

/**
 * 一份编出来的档案。人名、公司、学校全是假的，电话和邮箱用的是保留号段和
 * example.com —— 预览图会被截图、被发给朋友看，里面不该有任何一个真人。
 *
 * 刻意塞了几样东西：
 *   - 一个待补占位符：看看这套模板把「还没写完」印成什么样
 *   - `%` `_` `&` `#`：LaTeX 的活字符，转义坏了预览里当场看得出来
 *   - 工作和实习各一段、两段教育：双栏模板分栏的样子要有东西才看得出
 *
 * 过一遍 `Profile.parse`：契约改了，这份示例当场报错，而不是悄悄缺字段。
 */
const SAMPLE_PROFILE = {
  fields: {
    'name.zh': '林知远',
    phone: '138 0000 0000',
    email: 'zhiyuan.lin@example.com',
    city: '杭州',
    github: 'github.com/example',
  },
  records: {
    education: [
      { school: '某某大学', degree: '硕士', major: '计算机技术', start_at: '2020-09', end_at: '2023-06', is_statutory: true },
      { school: '某某理工大学', degree: '本科', major: '软件工程', start_at: '2016-09', end_at: '2020-06', is_statutory: true },
    ],
    employment: [
      {
        company: '某云科技', title: '后端工程师', department: '存储平台部', city: '杭州',
        start_at: '2023-07', is_current: true, kind: '工作',
      },
      {
        company: '某某网络', title: '后端开发实习生', department: '交易中台', city: '上海',
        start_at: '2022-06', end_at: '2022-09', is_current: false, kind: '实习',
      },
    ],
    certificate: [{ name: '软件设计师（中级）', issuer: '工业和信息化部', issued_at: '2021-11' }],
    language: [{ language: '英语', exam: 'CET-6', score: '560' }],
    award: [],
  },
  preferences: {},
};

const SAMPLE_BULLETS: BulletDraft[] = [
  { claimId: 'sample-1', section: '某云科技', text: '参与对象存储读路径缓存改造，命中率从 72% 提到 91%，涉及 cache_meta 与 index&data 两层' },
  { claimId: 'sample-2', section: '某云科技', text: '编写 Raft 日志压缩的回归测试，覆盖快照截断、成员变更等 14 种边界情况' },
  { claimId: 'sample-3', section: '某云科技', text: '把慢查询告警接入值班系统，误报率下降 __（需补充：误报率 / %）__' },
  { claimId: 'sample-7', section: '某云科技', text: '整理存储节点扩容的操作手册与回滚预案，在两次机房迁移中照着执行' },
  { claimId: 'sample-4', section: '某某网络', text: '参与订单对账脚本迁移到 Go，单批耗时从 40 分钟降到 6 分钟' },
  { claimId: 'sample-8', section: '某某网络', text: '为对账结果补了按商户维度的差异报表，供运营每天早上核对' },
  { claimId: 'sample-5', section: '项目', text: '开源 LRU 缓存库（含 C# 移植版），处理并发淘汰与过期的竞态' },
  { claimId: 'sample-6', section: '项目', text: '课程项目：用 Rust 写的简易 KV 存储，实现 WAL 与崩溃恢复' },
  { claimId: 'sample-9', section: '项目', text: '毕业设计：基于 eBPF 的容器网络延迟观测工具，我写的是其中的数据采集模块' },
];

/** 示例档案。时间钉死：证书过没过期按「今天」算的话，缓存键会隔天自己变 */
export function sampleDoc(): ResumeDoc {
  return buildDoc({
    profile: Profile.parse(SAMPLE_PROFILE),
    bullets: SAMPLE_BULLETS,
    targetRole: '后端开发工程师',
    now: new Date('2026-01-01T00:00:00Z'),
  });
}

// ── 我的内容 ────────────────────────────────────────────────────────────

/**
 * 你的档案 + 最近一版简历的正文。
 *
 * 正文不现选：选主张要一份 JD，而预览没有 JD。最近一版是你已经看过、
 * 闸门也看过的那一份，拿它换模板，看到的就是「这一版换身衣服」。
 */
function myDoc(db: Db | null): { doc: ResumeDoc; note: string } {
  let facts: ReturnType<typeof loadFactsOrThrow>;
  try {
    facts = loadFactsOrThrow();
  } catch {
    // 原始报错里有文件路径和命令行，不上屏。要修什么，事实库页自己会说
    throw new BadTemplate('你的档案现在读不出来 —— 事实库里有要修的地方。先去事实库把它填完，再用自己的内容预览。');
  }
  const latest = db
    ? (db
        .prepare(`SELECT id, label, target_role FROM resume_versions WHERE format = 'pdf'
          ORDER BY created_at DESC, rowid DESC LIMIT 1`)
        .get() as { id: string; label: string; target_role: string | null } | undefined)
    : undefined;
  const bullets: BulletDraft[] = latest
    ? (db!
        .prepare('SELECT claim_id claimId, section, text FROM resume_bullets WHERE resume_version_id = ? ORDER BY sort_order')
        .all(latest.id) as BulletDraft[])
    : [];
  return {
    doc: buildDoc({ profile: facts.profile, bullets, targetRole: latest?.target_role ?? undefined }),
    note: latest
      ? `你的档案 + 最近一版（${latest.label}）的正文`
      : '还没生成过简历，只排了档案部分：抬头、经历、教育',
  };
}

// ── 缓存 ────────────────────────────────────────────────────────────────

/**
 * 示例内容的预览缓存在数据目录里：它是可重算的派生物，不进备份（备份只拿
 * facts / artifacts / config），但值得跨启动留着 —— LaTeX 一套要排好几秒。
 */
export function previewCacheDir(): string {
  return path.join(paths.data, 'cache', 'template-previews');
}

let mineDir: string | null = null;
/**
 * 我的内容落在系统临时目录、进程退出时删掉。它带着你的真实姓名和电话，
 * 不该和可以随手清掉的缓存混在一起，更不该进数据目录被当成产物。
 */
function mineCacheDir(): string {
  if (mineDir && fs.existsSync(mineDir)) return mineDir;
  mineDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cv-template-preview-'));
  const dir = mineDir;
  process.once('exit', () => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/**
 * 缓存键：排出来的全文 + 用什么排的。
 *
 * 不去拼「模板文件 hash + 内容 hash」：排出来的 HTML / .tex 已经同时含着两者，
 * 拿它算就不会漏掉哪一样 —— 比如 BASE 样式改了、转义规则改了。
 */
export function previewKey(engine: 'html' | 'latex', rendered: string, renderer: string): string {
  return sha256(JSON.stringify([PREVIEW_REV, engine, renderer, rendered])).slice(0, 24);
}

function cacheFile(source: PreviewSource, templateId: string, key: string): string {
  return path.join(source === 'mine' ? mineCacheDir() : previewCacheDir(), `${templateId}.${key}.pdf`);
}

/** 同一套模板只留最新的一份：旧键的那份再也不会被问到了。分隔用点 —— id 里能有连字符，不会有点 */
function pruneOthers(file: string, templateId: string): void {
  const dir = path.dirname(file);
  for (const f of fs.readdirSync(dir)) {
    if (f.startsWith(`${templateId}.`) && path.join(dir, f) !== file) fs.rmSync(path.join(dir, f), { force: true });
  }
}

/** 删模板时把它的预览一起删掉。删不掉不报错 —— 缓存而已 */
export function dropPreviews(templateId: string): void {
  for (const dir of [previewCacheDir(), mineDir].filter((d): d is string => !!d && fs.existsSync(d))) {
    for (const f of fs.readdirSync(dir)) {
      if (f.startsWith(`${templateId}.`)) fs.rmSync(path.join(dir, f), { force: true });
    }
  }
}

/**
 * TeX 探测缓存一分钟。一屏五套 LaTeX 模板，每套各探一次就是五次 `--version`；
 * 而装完 TeX 回来，一分钟之内就能看到预览。
 */
let probed: { at: number; probe: EngineProbe } | null = null;
async function latexEngine(): Promise<EngineProbe> {
  if (probed && Date.now() - probed.at < 60_000) return probed.probe;
  const probe = await probeLatex();
  probed = { at: Date.now(), probe };
  return probe;
}

/**
 * 一次只排一份。
 *
 * 外壳排 PDF 用的是同一个 WKWebView，TeX 一次编五份也只会互相抢 CPU。
 * 界面一打开会连着要十几张预览，排队比并发快，也不会把生成简历挤到后面去等。
 */
let chain: Promise<unknown> = Promise.resolve();
function serial<T>(job: () => Promise<T>): Promise<T> {
  const next = chain.then(job, job);
  chain = next.catch(() => undefined);
  return next;
}

/** 同一个键正在排的，后来的直接等它 */
const inflight = new Map<string, Promise<TemplatePreview>>();
/** 排不出来的也记住（只记在这次进程里）：一套编不过的 LaTeX，不该每打开一次面板就再编五秒 */
const failed = new Map<string, TemplatePreview>();

export interface PreviewOptions {
  source?: PreviewSource;
  /** 网页模板怎么出 PDF。图形外壳传 `host:pdf`；不传就拉系统 Chrome（CLI 的路子） */
  pdf?: PdfRenderer;
  /** 排版器的名字，进缓存键。换了排版器，同一份 HTML 排出来不一样 */
  renderer?: string;
  /** 本机有没有 TeX。测试用来模拟「没装」；不传就真去探 */
  probe?: () => Promise<EngineProbe>;
}

interface Job {
  templateId: string;
  source: PreviewSource;
  engine: 'html' | 'latex';
  rendered: string;
  note?: string;
}

/** `fresh`：不认这次进程里记下的失败。导入时用 —— 上一次是排版器偶然卡住的话，重试该真的再排一次 */
async function run(job: Job, opts: PreviewOptions, fresh = false): Promise<TemplatePreview> {
  const base = { templateId: job.templateId, source: job.source, note: job.note };
  let rendererId = opts.renderer ?? (opts.pdf ? 'host' : 'chrome');
  let engine: EngineProbe['engine'] = null;
  if (job.engine === 'latex') {
    engine = (await (opts.probe ?? latexEngine)()).engine;
    if (!engine) {
      // 不留空白：说清是缺 TeX，不是这套模板坏了
      return { ...base, ok: false, needs: 'tex', cached: false, error: '需要先装 TeX 才能预览这一个。' };
    }
    rendererId = `${engine.kind} ${engine.version}`;
  }
  const key = previewKey(job.engine, job.rendered, rendererId);
  const file = cacheFile(job.source, job.templateId, key);
  if (fs.existsSync(file) && fs.statSync(file).size > 0) return { ...base, ok: true, pdfPath: file, cached: true };
  const known = fresh ? undefined : failed.get(key);
  if (known) return { ...known, ...base, cached: true };
  const pending = inflight.get(key);
  if (pending) return pending;

  const p = serial(async (): Promise<TemplatePreview> => {
    ensureDir(path.dirname(file));
    // 先排到旁边，成了再改名：排到一半的 PDF 不该被当成缓存命中
    const tmp = `${file}.${process.pid}.part`;
    try {
      if (job.engine === 'latex') {
        const r = await compileLatex(job.rendered, tmp, engine!, { logPath: path.join(os.tmpdir(), `cv-preview-${key}.log`) });
        if (!r.ok) {
          const out: TemplatePreview = { ...base, ok: false, cached: false, error: `排不出来：${r.error ?? '编译失败'}` };
          failed.set(key, out);
          return out;
        }
      } else {
        const r = await (opts.pdf ?? htmlToPdf)(job.rendered, tmp);
        if (!r.ok) {
          const out: TemplatePreview = { ...base, ok: false, cached: false, error: `排不出来：${r.reason ?? '没有 PDF'}` };
          failed.set(key, out);
          return out;
        }
      }
      fs.renameSync(tmp, file);
      pruneOthers(file, job.templateId);
      return { ...base, ok: true, pdfPath: file, cached: false };
    } finally {
      fs.rmSync(tmp, { force: true });
    }
  });
  inflight.set(key, p);
  try {
    return await p;
  } finally {
    inflight.delete(key);
  }
}

function jobFor(t: ResumeTemplate, doc: ResumeDoc, source: PreviewSource, note?: string): Job {
  return {
    templateId: t.id,
    source,
    engine: t.engine,
    rendered: t.engine === 'latex' ? renderTemplateLatex(doc, t.id) : renderTemplateHtml(doc, t.id),
    note,
  };
}

/** 排一张预览。模板不存在、我的档案读不出来，这两种直接抛 —— 那不是某一套模板的事 */
export async function previewTemplate(db: Db | null, templateId: string, opts: PreviewOptions = {}): Promise<TemplatePreview> {
  const t = findTemplate(templateId);
  if (!t) throw new BadTemplate(`没有 ${templateId} 这套模板。`);
  const source = opts.source ?? 'sample';
  if (source === 'mine') {
    const { doc, note } = myDoc(db);
    return run(jobFor(t, doc, 'mine', note), opts);
  }
  return run(jobFor(t, sampleDoc(), 'sample'), opts);
}

// ── 导入：先试排，排得出来才落盘 ──────────────────────────────────────────

export interface TemplateImportResult {
  template: ResumeTemplate;
  /** 导进来了，但有件事你该知道（比如本机没有 TeX，没法试排） */
  warnings: string[];
  preview: TemplatePreview;
}

/**
 * 导入一套模板：格式校验 → 用示例内容试排 → 排得出来才写进配置。
 *
 * 顺序是这条函数的全部意义：先写后排的话，一份编不过的 .tex 会出现在「生成」
 * 的下拉里，等你真去生成那天才告诉你它坏了 —— 那天你多半正赶着投。
 * 试排的结果直接成了预览缓存，所以导完马上就有图。
 */
export async function importTemplateChecked(
  input: CustomTemplateInput,
  opts: Omit<PreviewOptions, 'source'> = {},
): Promise<TemplateImportResult> {
  const id = assertImportable(input);
  const preview = await run(
    { templateId: id, source: 'sample', engine: input.engine, rendered: renderUnsaved(input, sampleDoc()) },
    opts,
    true,
  );
  const warnings: string[] = [];
  if (!preview.ok && preview.needs === 'tex') {
    warnings.push('本机没有 TeX，没法先试排一遍。装上之后看一眼它的预览，确认排得出来再拿去生成。');
  } else if (!preview.ok) {
    throw new BadTemplate(`用示例内容试排了一遍，没排出来，所以没导入。\n${preview.error ?? ''}`.trim());
  }
  const template = importTemplate({ ...input, id });
  return { template, warnings, preview };
}
