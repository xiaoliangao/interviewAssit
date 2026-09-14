import path from 'node:path';
import type { Db } from '../db/index.js';
import { loadReposOnly } from '../facts/validate.js';
import { NoProviderAvailable, PrivacyBlocked } from '../models/types.js';
import { route } from '../models/router.js';
import {
  explainModule as explainOneModule,
  persistExplanation,
  type ModuleExplanation,
} from '../repomap/explain.js';
import { persistScan, scanRepo, type ModuleAttribution, type RepoScan } from '../repomap/intersect.js';
import { explainMap, mapVisibility } from '../repomap/map-explain.js';
import { renderMapHtml } from '../repomap/map-render.js';
import { mapPayload, writeMapFile } from '../repomap/map.js';
import { proposableModules, proposeClaims } from '../repomap/propose.js';
import { paths } from '../util/paths.js';

/**
 * 项目解析的编排层（plan S1.1）。
 *
 * 这条链路——扫结构 → 求交归因 → 解读 → 出候选主张——在这之前**只有命令行能走**。
 * 桌面端能把仓库接进来，接完就断了：打包后的应用没有终端，
 * 于是「代码证据」这一整块在界面上无从开始。
 *
 * ## 为什么这里有状态
 *
 * 界面必须**逐个模块**地推进：一次解读要调一次模型，六个模块可能跑几分钟，
 * 做成一个「请稍候」的黑盒是不可接受的——看不到进度，也就没法中途喊停。
 * 而逐个推进意味着 scan 的结果要活过多次调用。
 *
 * 不重扫的理由不止是「省几秒 git log」，更是正确性：模块边界是从当前工作区
 * 算出来的，中途文件变了会切出不同的模块，那么后一半候选主张引用的模块
 * 跟前一半根本不是同一张图。**一次解读必须绑定在一次扫描上。**
 *
 * ## 为什么放在 core 而不是 IPC 里
 *
 * 命令行已经有一份同样的编排（`assit scan` / `assit propose`）。抄第二份的结局
 * 是两边慢慢长歪，而长歪的地方恰恰是最不能歪的那条——哪些模块可以出候选主张
 * （压缩包按文件数挑、git 仓库按归因挑，见 `proposableModules`）。
 */

// ── 一次扫描的生命周期 ────────────────────────────────────────────────────

interface Session {
  scan: RepoScan;
  /** 扫描发生的时刻。**不随解读推进** —— 界面要显示的是「这些数字是什么时候算的」 */
  scannedAt: number;
  /** 最后一次活动。TTL 按它算：还在解读的会话不该被判过期 */
  at: number;
  /** modulePath -> 解读结果。取消之后已经解读完的这些仍然算数 */
  explanations: Map<string, ModuleExplanation>;
  repoId: string;
}

const sessions = new Map<string, Session>();

/** 超过这个时间的扫描当作过期：工作区多半已经不是当时那个样子了。 */
const SESSION_TTL_MS = 30 * 60 * 1000;

function live(fullName: string): Session | null {
  const s = sessions.get(fullName);
  if (!s) return null;
  if (Date.now() - s.at > SESSION_TTL_MS) {
    sessions.delete(fullName);
    return null;
  }
  return s;
}

function need(fullName: string): Session {
  const s = live(fullName);
  if (!s) throw new Error(`${fullName} 还没扫描过（或扫描结果已过期）。先扫一次再解读。`);
  return s;
}

export function dropScan(fullName: string): boolean {
  return sessions.delete(fullName);
}

// ── 视图类型。全部是能 JSON 序列化的纯数据 ────────────────────────────────

export interface ModuleRow {
  path: string;
  fileCount: number;
  testFileCount: number;
  languages: string[];
  myCommits: number;
  myAdded: number;
  myDeleted: number;
  /**
   * 我的改动占该模块的比例（0–1）。
   * **归因不可用时是 null，不是 0** —— 0 的意思是「你一行都没写」，
   * 而压缩包的真相是「这份材料回答不了这个问题」（code-review R07）。
   */
  myShare: number | null;
  totalCommits: number;
  otherAuthors: number;
  dependsOn: string[];
  dependedBy: string[];
  firstTouch: string | null;
  lastTouch: string | null;
  touchedByMe: boolean;
  /** 这个模块能不能拿去解读。判定在 core，命令行和界面用的是同一条 */
  proposable: boolean;
  topCommits: { sha: string; date: string; subject: string }[];
  topFiles: string[];
  /** 已经解读过了吗（本次扫描内） */
  explained: boolean;
}

export interface RoutePreview {
  ok: boolean;
  provider: string | null;
  model: string | null;
  kind: string | null;
  /** 走不通的原因。**在人点下去之前就要说** */
  reason: string | null;
  /** 是不是被隐私规则挡的 —— 这决定了提示该说「装个本地模型」还是「填 key」 */
  privacy: boolean;
}

export interface ScanView {
  fullName: string;
  localPath: string;
  visibility: string;
  source: string;
  /** git：能算出「哪些是你写的」；unavailable：压缩包，算不出 */
  attribution: 'git' | 'unavailable';
  files: number;
  moduleCount: number;
  myCommits: number;
  totalCommits: number;
  headSha: string | null;
  diagnostics: string[];
  modules: ModuleRow[];
  /** 解读会走哪条路。扫描不调模型，但人下一步要调 */
  route: RoutePreview;
  scannedAt: string;
}

export interface ExplainRow {
  modulePath: string;
  role: string | null;
  dataFlow: string | null;
  tech: { name: string; why: string; evidence: string[] }[];
  claims: number;
  questions: number;
  /** 指不回具体文件、因此被丢掉的结论。展示出来，让人知道模型想说什么但没证据 */
  discarded: string[];
  provider: string;
  cacheHit: boolean;
}

export interface ProposeView {
  proposed: number;
  worksheetPath: string;
  claimFiles: string[];
  skipped: { module: string; reason: string }[];
  /** 归因不可用时，每条候选主张的「边界」都还是待填模板，进不了最终简历 */
  boundaryTodo: boolean;
}

// ── 三步 ──────────────────────────────────────────────────────────────────

function entryOf(fullName: string) {
  const all = loadReposOnly().repos;
  const hit = all.find((r) => r.full_name === fullName || r.full_name.endsWith(`/${fullName}`));
  if (!hit) {
    throw new Error(
      all.length === 0
        ? '还没有接入任何仓库。先接一个，才有东西可解析。'
        : `没有找到仓库 ${fullName}。现有：${all.map((r) => r.full_name).join('、')}`,
    );
  }
  return hit;
}

/**
 * 解读走得通吗。**在人点下去之前问，而不是跑到一半报错。**
 *
 * 私有代码被挡下不是故障，是这套东西存在的理由之一；但让人点了「解读」
 * 等半分钟才看到「被隐私规则挡了」，等于把一条设计约束变成一次事故体验。
 */
export async function routePreview(visibility: string): Promise<RoutePreview> {
  try {
    const d = await route('code_analysis', visibility as never);
    return {
      ok: true,
      provider: d.provider.spec.id,
      model: d.provider.spec.model,
      kind: d.provider.spec.kind,
      reason: null,
      privacy: false,
    };
  } catch (e) {
    const privacy = e instanceof PrivacyBlocked;
    return {
      ok: false,
      provider: null,
      model: null,
      kind: null,
      reason:
        privacy || e instanceof NoProviderAvailable
          ? (e as Error).message
          : `路由失败：${(e as Error).message}`,
      privacy,
    };
  }
}

function toRow(m: ModuleAttribution, noGit: boolean, proposable: Set<string>, explained: Set<string>): ModuleRow {
  return {
    path: m.path,
    fileCount: m.fileCount,
    testFileCount: m.testFileCount,
    languages: m.languages,
    myCommits: m.myCommits,
    myAdded: m.myAdded,
    myDeleted: m.myDeleted,
    myShare: noGit ? null : m.myShare,
    totalCommits: m.totalCommits,
    otherAuthors: m.otherAuthors,
    dependsOn: m.dependsOn,
    dependedBy: m.dependedBy,
    firstTouch: m.firstTouch,
    lastTouch: m.lastTouch,
    touchedByMe: m.touchedByMe,
    proposable: proposable.has(m.path),
    topCommits: m.myTopCommits.map((c) => ({ sha: c.sha.slice(0, 8), date: c.date.slice(0, 10), subject: c.subject })),
    topFiles: m.myFiles.slice(0, 6).map((f) => f.path),
    explained: explained.has(m.path),
  };
}

export interface ScanOpts {
  minShare?: number;
  minCommits?: number;
  maxCommits?: number;
}

/** 第一步：结构 + 归因 + 求交。**不调模型**，所以随便扫。 */
export async function scan(db: Db, fullName: string, opts: ScanOpts = {}): Promise<ScanView> {
  const repo = entryOf(fullName);
  const s = await scanRepo(repo, {
    minShare: opts.minShare ?? 0.15,
    minCommits: opts.minCommits ?? 2,
    maxCommits: opts.maxCommits,
  });
  const { repoId } = persistScan(db, s);
  const now = Date.now();
  sessions.set(repo.full_name, { scan: s, scannedAt: now, at: now, explanations: new Map(), repoId });

  const noGit = repo.source === 'archive';
  const proposable = new Set(proposableModules(s).map((m) => m.path));
  return {
    fullName: repo.full_name,
    localPath: repo.local_path,
    visibility: repo.visibility,
    source: repo.source ?? 'git',
    attribution: noGit ? 'unavailable' : 'git',
    files: s.graph.files.length,
    moduleCount: s.modules.length,
    myCommits: s.attribution.myCommits.length,
    totalCommits: s.attribution.totalCommits,
    headSha: s.headSha,
    diagnostics: s.diagnostics,
    modules: s.modules.map((m) => toRow(m, noGit, proposable, new Set())),
    route: await routePreview(repo.visibility),
    scannedAt: new Date().toISOString(),
  };
}

/**
 * 第二步：解读一个模块。**一次一个，因为界面要看得见进度。**
 *
 * 失败不写进 session：重试一次就好，不该留下一个半截结果
 * 让后面的 propose 以为这个模块已经解读过了。
 */
export async function explain(
  db: Db,
  fullName: string,
  modulePath: string,
  opts: { maxFiles?: number } = {},
): Promise<ExplainRow> {
  const s = need(fullName);
  const mod = s.scan.modules.find((m) => m.path === modulePath);
  if (!mod) throw new Error(`这次扫描里没有模块 ${modulePath}。工作区变了？重扫一次。`);

  const ex = await explainOneModule(s.scan, mod, { db, maxFiles: opts.maxFiles ?? 6 });
  persistExplanation(db, s.repoId, ex);
  s.explanations.set(modulePath, ex);
  s.at = Date.now();

  return {
    modulePath: ex.modulePath,
    role: ex.role,
    dataFlow: ex.dataFlow,
    tech: ex.tech,
    claims: ex.claims.length,
    questions: ex.questions.length,
    discarded: ex.discarded,
    provider: ex.provider,
    cacheHit: ex.cacheHit,
  };
}

/**
 * 第三步：把解读结果落成「待确认」的候选主张 + 一份复核清单。
 *
 * 用的是这次扫描里**已经解读完**的那些模块 —— 中途取消过也照样能走到这一步，
 * 解读过的不该因为后面几个没跑完就作废。
 */
export function propose(db: Db, fullName: string, opts: { force?: boolean } = {}): ProposeView {
  const s = need(fullName);
  if (s.explanations.size === 0) {
    throw new Error('这次扫描还没有解读过任何模块，没有东西可以生成。');
  }
  const r = proposeClaims(s.scan, [...s.explanations.values()], { force: opts.force });
  return {
    proposed: r.proposed,
    worksheetPath: r.worksheetPath,
    claimFiles: r.claimFiles.map((f) => path.basename(f)),
    skipped: r.skipped,
    boundaryTodo: s.scan.repo.source === 'archive',
  };
}

/** 当前这次扫描解读到哪了。界面刷新、切走再切回来都要能对上。 */
export interface SessionView {
  fullName: string;
  explained: string[];
  scannedAt: string;
}

export function sessionOf(fullName: string): SessionView | null {
  const s = live(fullName);
  if (!s) return null;
  return {
    fullName,
    explained: [...s.explanations.keys()],
    scannedAt: new Date(s.scannedAt).toISOString(),
  };
}


// ── 代码地图 ──────────────────────────────────────────────────────────────

export interface MapPreview {
  fullName: string;
  /** 仓库本身的敏感级 */
  visibility: string;
  /** 地图这一层实际会用的敏感级（可能被 map_visibility 单独放宽） */
  mapVisibility: string;
  /** 放宽过吗。界面要把这件事说出来，不能让它悄悄生效 */
  relaxed: boolean;
  moduleCount: number;
  edgeCount: number;
  /**
   * **会原样发出去的那段文本。**
   *
   * 摆出来给人看过再发，是这一层放宽敏感级的前提条件。
   * 「相信我，只有结构」和「这就是全文，你自己看」是两回事。
   */
  payload: string;
  payloadBytes: number;
  route: RoutePreview;
}

/** 发之前先看一眼要发什么。 */
export async function mapPreview(fullName: string): Promise<MapPreview> {
  const s = need(fullName);
  const p = mapPayload(s.scan);
  const vis = mapVisibility(s.scan.repo);
  return {
    fullName,
    visibility: s.scan.repo.visibility,
    mapVisibility: vis,
    relaxed: vis !== s.scan.repo.visibility,
    moduleCount: s.scan.modules.length,
    edgeCount: s.scan.graph.edges.length,
    payload: p.text,
    payloadBytes: Buffer.byteLength(p.text, 'utf8'),
    route: await routePreview(vis),
  };
}

export interface MapView {
  fullName: string;
  title: string;
  /** 自包含 HTML 的落盘路径 */
  file: string;
  nodes: number;
  edges: number;
  /** 模型有没有真的参与。false = 只有骨架图 */
  explained: boolean;
  /** 跑过修复回合吗 */
  repaired: boolean;
  provider: string | null;
  cacheHit: boolean;
  /** 没能识别的模块。**摆出来，不要藏** */
  unidentified: string[];
  /** 被校验器丢掉的东西：模型想说但拿不出证据的那些 */
  dropped: { nodes: string[]; edges: string[]; sources: string[] };
  diagnostics: { code: string; message: string; subject: string }[];
  attribution: 'git' | 'unavailable';
  revision: string | null;
}

function slug(s: string): string {
  return (
    s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'repo'
  );
}

/**
 * 某个仓库的地图落在哪。
 *
 * **由仓库名算出来，而不是让调用方传路径。** 壳只需要传 full_name，
 * 于是「打开地图」这个动作天然打不开别的文件 —— 不必再去校验一个
 * 任意路径参数是否越界（plan S0.6）。
 */
export function mapFileOf(fullName: string): string {
  return path.join(paths.out, 'maps', `${slug(fullName)}.html`);
}

/**
 * 生成代码地图。
 *
 * `skeletonOnly` 不是降级选项，是一条完整的路：模块、依赖、归因全都算得出来，
 * 少的只是「这块叫什么」。模型不可用、被隐私规则挡下、或者你就是不想调，
 * 都还能拿到一张能用的图。
 */
export async function buildMap(
  db: Db,
  fullName: string,
  opts: { skeletonOnly?: boolean; signal?: AbortSignal } = {},
): Promise<MapView> {
  const s = need(fullName);
  const r = await explainMap(s.scan, {
    db,
    signal: opts.signal,
    skeletonOnly: opts.skeletonOnly,
  });
  const file = mapFileOf(fullName);
  writeMapFile(renderMapHtml(r.map), file);
  s.at = Date.now();

  return {
    fullName,
    title: r.map.title,
    file,
    nodes: r.map.nodes.length,
    edges: r.map.edges.length,
    explained: r.explained,
    repaired: r.repaired,
    provider: r.provider,
    cacheHit: r.cacheHit,
    unidentified: r.map.unidentified,
    dropped: r.dropped,
    diagnostics: r.diagnostics.map((d) => ({ code: d.code, message: d.message, subject: d.subject })),
    attribution: r.map.attribution,
    revision: r.map.repo.revision,
  };
}
