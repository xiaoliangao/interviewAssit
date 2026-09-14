import fs from 'node:fs';
import path from 'node:path';
import {
  CodeMap,
  MAP_NODE_LABEL,
  MapNodeKind,
  type MapDiagnostic,
  type MapEdge,
  type MapNode,
} from '@assit/contract';
import { run } from '../util/proc.js';
import type { RepoScan } from './intersect.js';

/**
 * 代码地图：确定性骨架 + 受约束的解读。
 *
 * ## 分工
 *
 * ```
 *   analyzeStructure ──▶ 模块、import 边          「这个项目长什么样」← 算出来的
 *   attribute        ──▶ 哪些模块是你碰的          「哪块是你的」    ← 算出来的
 *   模型             ──▶ 每块叫什么、属于哪一层     「这块是干什么的」← 需要理解力
 *   validateMap      ──▶ 逐条核对上面那一步        「它有没有瞎编」  ← 闸门
 * ```
 *
 * 模型只动第三行。它给的 id 不在扫描结果里 → 丢弃；它连出一条扫描里没有的边
 * → 丢弃；它引用一个不存在于那一版仓库的文件 → 丢弃。丢掉的东西会进
 * `unidentified` 或诊断里**摆出来**，不会悄悄消失 ——
 * 你得知道模型想说什么却拿不出证据。
 *
 * ## 为什么证据要钉在 commit 上
 *
 * 核对当前工作区是不够的。图上写的是「那一版长这样」，而工作区随时在变：
 * 今天生成的图，下个月你重构完再打开，点开的文件可能已经不在了。
 * 所以核的是 `git cat-file -t <sha>:<path>`（做法借自 archify，MIT）。
 */

// ── 要发给模型的东西。**只有结构，没有一行代码内容** ──────────────────────

export interface MapPayload {
  /** 原样发出去的文本。界面上要能把它整段给人看过再发 */
  text: string;
  /** 合法的模块 id —— 校验器用它挡编造 */
  moduleIds: string[];
  /** 合法的边，键是 `from` + TAB + `to` */
  edgeKeys: Set<string>;
  /** 每个模块下的合法文件路径 */
  filesByModule: Map<string, Set<string>>;
}

/**
 * 拼出给模型看的结构摘要。
 *
 * **这里面不含任何文件内容** —— 没有函数体，没有签名，没有注释。
 * 只有路径、模块名、语言、import 边。这和 `explain.ts` 发的脱敏源码
 * 是两个量级的载荷，也是「地图这一层可以放宽敏感级」的全部依据。
 *
 * 但别把它当成无害：路径和模块名本身可能带着内部产品代号、客户名。
 * 所以它整段返回，界面原样摆给人看过再发。
 */
export function mapPayload(scan: RepoScan): MapPayload {
  const L: string[] = [];
  const moduleIds = scan.modules.map((m) => m.path);
  const edgeKeys = new Set(scan.graph.edges.map((e) => `${e.from}\t${e.to}`));
  const filesByModule = new Map<string, Set<string>>();

  L.push(`仓库：${scan.repo.full_name}`);
  L.push(`模块 ${scan.modules.length} 个，源文件 ${scan.graph.files.length} 个`);
  L.push('');
  L.push('## 模块（id 只能从这里面选）');
  for (const m of scan.modules) {
    const files = new Set(m.myFiles.map((f) => f.path));
    // 归因为空的模块（以及压缩包）没有 myFiles，退回结构层的文件列表
    if (files.size === 0) {
      const mod = scan.graph.modules.find((x) => x.path === m.path);
      for (const f of mod?.files ?? []) files.add(f);
    }
    filesByModule.set(m.path, files);
    L.push(
      `- ${m.path}　${m.fileCount} 文件` +
        (m.languages.length ? `　${m.languages.join(' ')}` : '') +
        (m.dependsOn.length ? `　依赖: ${m.dependsOn.join(', ')}` : '') +
        (m.dependedBy.length ? `　被依赖: ${m.dependedBy.join(', ')}` : ''),
    );
    const all = [...files];
    const sample = all.slice(0, 12);
    if (sample.length) {
      // 截断要说出来。不说的话模型会把这 12 个当成全部，
      // 然后从里面硬挑一个当证据 —— 而真正有代表性的那个可能在第 13 位。
      const more = all.length > sample.length ? `（共 ${all.length} 个，下面是其中 ${sample.length} 个）` : '';
      L.push(`    文件${more}: ${sample.join(', ')}`);
    }
  }

  if (scan.graph.edges.length) {
    L.push('');
    L.push('## import 边（已经算好了，不要增删）');
    for (const e of scan.graph.edges.slice(0, 120)) L.push(`- ${e.from} -> ${e.to}　x${e.weight}`);
  }

  return { text: L.join('\n'), moduleIds, edgeKeys, filesByModule };
}

// ── 确定性骨架 ────────────────────────────────────────────────────────────

/**
 * 不调模型也能出的那张图。
 *
 * 模型不可用、被隐私规则挡下、或者你就是不想用 —— 都还有这张。
 * 它少的只是「这块叫什么、属于哪一层」，模块、边、归因一个不少。
 * **一张能用的图不该以模型可用为前提。**
 */
export function skeletonMap(scan: RepoScan, opts: { title?: string; now?: Date } = {}): CodeMap {
  const noGit = scan.repo.source === 'archive';
  const nodes: MapNode[] = scan.modules.map((m) => ({
    id: m.path,
    label: path.basename(m.path === '.' ? scan.repo.full_name : m.path) || m.path,
    sublabel: null,
    kind: guessKind(m.path),
    layer: 0,
    sources: [],
    mine: m.touchedByMe,
    myShare: noGit ? null : m.myShare,
    fileCount: m.fileCount,
    languages: m.languages,
  }));
  return CodeMap.parse({
    schema_version: 1,
    repo: {
      full_name: scan.repo.full_name,
      revision: noGit ? null : (scan.headSha ?? null),
      // 私有仓库不生成外链，但本地核验照做（archify 的 local-only）
      link_mode: scan.repo.visibility === 'public' ? 'web' : 'local-only',
      web_url: null,
    },
    title: opts.title?.trim() || scan.repo.full_name,
    attribution: noGit ? 'unavailable' : 'git',
    generated_at: (opts.now ?? new Date()).toISOString(),
    nodes,
    edges: scan.graph.edges.map((e) => ({ from: e.from, to: e.to, weight: e.weight, label: null })),
    unidentified: nodes.map((n) => n.id),
  });
}

/**
 * 纯靠路径名猜一个类型。**只是骨架图的默认值**，猜不出就是 unknown。
 *
 * 模型给的会覆盖它。但模型没跑、或者没说到这个模块的时候，
 * `internal/handler` 显示成「接口层」比显示成「未识别」有用，
 * 而这个判断里没有编造成分 —— 它只是在读目录名，你自己也会这么读。
 */
export function guessKind(p: string): MapNodeKind {
  // 两条规矩，都是被真实仓库打出来的：
  //
  // 1. **只看末尾一两段，不看整条路径。** 一个放在 `packages/core/` 下面的项目，
  //    每个模块路径里都有 "core"，整条匹配会把它们全判成「业务逻辑」——
  //    27 个框 15 个同色的图比没有图更浪费时间，因为你会以为它说了点什么。
  //
  // 2. **按词匹配，不按子串。** `interview` 里有 `view`，`internal` 里有 `intern`。
  //    子串匹配会把面试模块判成前端，而这种错误在图上完全看不出来 ——
  //    它只是一个颜色，你不会去质疑它。
  const segs = p.toLowerCase().split('/').filter((x) => x && x !== '(root)');
  const leaf = segs[segs.length - 1] ?? '';
  const words = leaf.split(/[-_.]+/).filter(Boolean);
  const has = (...ws: string[]): boolean => ws.some((w) => words.includes(w));

  if (has('test', 'tests', 'spec', '__tests__', 'e2e', 'testing')) return 'test';
  if (has('cmd', 'main', 'bin', 'entry', 'entrypoint')) return 'entry';
  if (has('handler', 'handlers', 'controller', 'controllers', 'router', 'routes', 'route',
          'api', 'rest', 'rpc', 'grpc', 'endpoint', 'endpoints', 'resolver', 'resolvers', 'server'))
    return 'api';
  if (has('repository', 'repositories', 'dao', 'store', 'storage', 'persistence',
          'migration', 'migrations', 'entity', 'entities', 'schema', 'db', 'database', 'sql'))
    return 'data';
  // 刻意不收 `job` 这个词：它既可能是定时任务，也可能是「岗位」。
  // 一个词有两种常见含义时，猜错的代价高于留白。
  if (has('cron', 'worker', 'workers', 'consumer', 'consumers', 'scheduler', 'queue', 'task', 'tasks'))
    return 'job';
  if (has('config', 'conf', 'util', 'utils', 'common', 'middleware', 'log', 'logger',
          'logging', 'infra', 'infrastructure', 'telemetry', 'shared', 'helper', 'helpers'))
    return 'infra';
  if (has('component', 'components', 'page', 'pages', 'view', 'views', 'screen', 'screens',
          'widget', 'widgets', 'style', 'styles', 'css', 'renderer', 'frontend', 'ui'))
    return 'ui';
  if (has('service', 'services', 'domain', 'usecase', 'usecases', 'biz', 'logic', 'model', 'models'))
    return 'domain';
  // 末段没说明问题时看父段 —— `web/src`、`client/app` 这类只有连起来才有意义
  if (/^(web|frontend|client)\/(src|app)$/.test(segs.slice(-2).join('/'))) return 'ui';
  return 'unknown';
}

// ── 校验：模型说的每一句都要能对上 ────────────────────────────────────────

// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u001f\u007f]/;

/** 路径必须老实：仓库相对、正斜杠、不出界、不碰 .git。（规则借自 archify） */
export function unsafeSourcePath(p: string): string | null {
  if (!p || p.startsWith('/') || p.includes('\\')) return '必须是仓库相对的 POSIX 路径';
  if (CONTROL_RE.test(p)) return '含控制字符';
  const segs = p.split('/');
  if (segs.some((s) => !s || s === '.' || s === '..')) return '含空段或 . / .. 段';
  if (segs[0] === '.git') return '不能指向 .git';
  return null;
}

export interface MapValidateResult {
  map: CodeMap | null;
  diagnostics: MapDiagnostic[];
  /** 被丢掉的东西。**要摆给人看** */
  dropped: { nodes: string[]; edges: string[]; sources: string[] };
}

function bad(
  code: string,
  subject: string,
  message: string,
  supportedFixes: string[],
  evidence?: Record<string, unknown>,
): MapDiagnostic {
  return { code, severity: 'error', message, subject, supportedFixes, ...(evidence ? { evidence } : {}) };
}

/**
 * 拿扫描结果核对一份模型草稿，产出一张能用的图。
 *
 * 不合格的部分**逐条丢掉并记下来**，而不是整份拒绝：模型把八个模块里的
 * 六个说对了，没有理由因为另外两个编了就把六个也扔掉。整份拒绝还会逼出
 * 一个更糟的习惯 —— 重试到它「过」为止。
 *
 * 诊断带 `supportedFixes`，是给下一轮模型看的修法，不是给人看的错误文案。
 */
export async function validateMap(
  draft: unknown,
  scan: RepoScan,
  opts: { now?: Date; signal?: AbortSignal } = {},
): Promise<MapValidateResult> {
  const diagnostics: MapDiagnostic[] = [];
  const dropped = { nodes: [] as string[], edges: [] as string[], sources: [] as string[] };
  const payload = mapPayload(scan);
  const skeleton = skeletonMap(scan, { now: opts.now });
  const byId = new Map(skeleton.nodes.map((n) => [n.id, n]));

  const d = (draft ?? {}) as Record<string, unknown>;
  const rawNodes = Array.isArray(d.nodes) ? d.nodes : [];
  const rawEdges = Array.isArray(d.edges) ? d.edges : [];

  // ── 节点 ────────────────────────────────────────────────────────────────
  const seen = new Set<string>();
  const nodes: MapNode[] = [];
  for (const [i, raw] of rawNodes.entries()) {
    const r = (raw ?? {}) as Record<string, unknown>;
    const id = String(r.id ?? '');
    const base = byId.get(id);
    if (!base) {
      dropped.nodes.push(id || `(第 ${i + 1} 个没有 id)`);
      diagnostics.push(
        bad(
          'codemap/node-unknown',
          `/nodes/${i}/id`,
          `模块 ${JSON.stringify(id)} 不在扫描结果里。模块划分是算出来的，不能新增。`,
          ['从这些 id 里选：', ...payload.moduleIds.slice(0, 40)],
          { authored: id },
        ),
      );
      continue;
    }
    if (seen.has(id)) {
      diagnostics.push(
        bad('codemap/node-duplicate', `/nodes/${i}/id`, `模块 ${id} 出现了不止一次。`, ['每个模块只写一次']),
      );
      continue;
    }
    seen.add(id);

    const kind = MapNodeKind.safeParse(r.kind);
    const label = typeof r.label === 'string' && r.label.trim() ? r.label.trim() : base.label;
    const sub = typeof r.sublabel === 'string' && r.sublabel.trim() ? r.sublabel.trim() : null;
    const layerRaw = Number(r.layer);
    const layer = Number.isInteger(layerRaw) && layerRaw >= 0 && layerRaw <= 5 ? layerRaw : 0;

    // 源码引用：路径要在这个模块里，而且要在钉死的那一版仓库里真实存在
    const sources: MapNode['sources'] = [];
    const legal = payload.filesByModule.get(id) ?? new Set<string>();
    for (const [si, s] of (Array.isArray(r.sources) ? r.sources : []).slice(0, 3).entries()) {
      const sp = String(((s ?? {}) as Record<string, unknown>).path ?? '');
      const where = `/nodes/${i}/sources/${si}/path`;
      const unsafe = unsafeSourcePath(sp);
      if (unsafe) {
        dropped.sources.push(sp);
        diagnostics.push(bad('codemap/source-path-invalid', where, `${sp}：${unsafe}`, ['用仓库相对路径']));
        continue;
      }
      if (!legal.has(sp)) {
        dropped.sources.push(sp);
        diagnostics.push(
          bad(
            'codemap/source-not-in-module',
            where,
            `${sp} 不属于模块 ${id}（或不在扫描到的源文件里）。`,
            ['只引用该模块下的文件：', ...[...legal].slice(0, 8)],
          ),
        );
        continue;
      }
      const lineRaw = Number(((s ?? {}) as Record<string, unknown>).line);
      const line = Number.isInteger(lineRaw) && lineRaw > 0 ? lineRaw : undefined;
      sources.push(line === undefined ? { path: sp } : { path: sp, line });
    }

    nodes.push({
      ...base,
      label,
      sublabel: sub,
      kind: kind.success ? kind.data : base.kind,
      layer,
      sources,
      // 归因四项一律用扫描的值覆盖 —— 模型无权改「哪块是你的」
      mine: base.mine,
      myShare: base.myShare,
      fileCount: base.fileCount,
      languages: base.languages,
    });
  }

  // 模型漏掉的模块补回来。**不能让一个模块因为模型没提就从图上消失** ——
  // 那会得到一张残缺、但看起来很完整的架构图，比没有图更糟。
  const unidentified: string[] = [];
  for (const n of skeleton.nodes) {
    if (seen.has(n.id)) continue;
    nodes.push(n);
    unidentified.push(n.id);
  }
  for (const n of nodes) if (n.kind === 'unknown' && !unidentified.includes(n.id)) unidentified.push(n.id);

  // ── 边：只能是扫描算出来的那些 ─────────────────────────────────────────
  const labelled = new Map<string, string>();
  for (const [i, raw] of rawEdges.entries()) {
    const r = (raw ?? {}) as Record<string, unknown>;
    const key = `${String(r.from ?? '')}\t${String(r.to ?? '')}`;
    if (!payload.edgeKeys.has(key)) {
      dropped.edges.push(key.replace('\t', ' -> '));
      diagnostics.push(
        bad(
          'codemap/edge-unknown',
          `/edges/${i}`,
          `${key.replace('\t', ' -> ')} 不是扫描算出来的依赖。依赖关系来自 import，不能新增。`,
          ['只给已有的边加 label，不要新增边'],
        ),
      );
      continue;
    }
    if (typeof r.label === 'string' && r.label.trim()) labelled.set(key, r.label.trim());
  }
  const edges: MapEdge[] = scan.graph.edges.map((e) => ({
    from: e.from,
    to: e.to,
    weight: e.weight,
    label: labelled.get(`${e.from}\t${e.to}`) ?? null,
  }));

  // ── 证据核到钉死的那一版上 ─────────────────────────────────────────────
  const revision = skeleton.repo.revision;
  if (revision) {
    const root = path.resolve(scan.repo.local_path.replace(/^~/, process.env.HOME ?? '~'));
    for (const n of nodes) {
      const kept: MapNode['sources'] = [];
      for (const s of n.sources) {
        const why = await verifyAtRevision(root, revision, s.path, s.line, opts.signal);
        if (why) {
          dropped.sources.push(s.path);
          diagnostics.push(
            bad(
              'codemap/source-unverified',
              `/nodes/${n.id}/sources`,
              why,
              [`改用一个在 ${revision.slice(0, 8)} 上确实存在的文件`],
              { path: s.path, revision },
            ),
          );
          continue;
        }
        kept.push(s);
      }
      n.sources = kept;
    }
  }

  const parsed = CodeMap.safeParse({
    schema_version: 1,
    repo: skeleton.repo,
    title: typeof d.title === 'string' && d.title.trim() ? d.title.trim() : skeleton.title,
    attribution: skeleton.attribution,
    generated_at: (opts.now ?? new Date()).toISOString(),
    nodes: nodes.sort((a, b) => a.layer - b.layer || b.fileCount - a.fileCount || a.id.localeCompare(b.id)),
    edges,
    unidentified,
  });
  if (!parsed.success) {
    diagnostics.push(
      bad('codemap/schema', '/', `拼出来的图没通过 schema：${parsed.error.issues[0]?.message ?? '?'}`, ['按 schema 重写']),
    );
    return { map: null, diagnostics, dropped };
  }
  return { map: parsed.data, diagnostics, dropped };
}

/**
 * 这个路径在那一版仓库里真的存在吗、行号在不在文件长度内。
 * 返回 null 表示通过，返回字符串是拒绝理由。
 */
async function verifyAtRevision(
  root: string,
  revision: string,
  file: string,
  line: number | undefined,
  signal?: AbortSignal,
): Promise<string | null> {
  const obj = `${revision}:${file}`;
  const t = await run('git', ['-C', root, 'cat-file', '-t', obj], { timeoutMs: 15_000, signal });
  if (!t.ok || t.stdout.trim() !== 'blob') {
    return `${file} 在 ${revision.slice(0, 8)} 上不是一个文件 —— 图上的证据必须指得回那一版。`;
  }
  if (line === undefined) return null;
  const c = await run('git', ['-C', root, 'show', obj], { timeoutMs: 20_000, signal, maxBytes: 8 * 1024 * 1024 });
  if (!c.ok) return `${file} 在 ${revision.slice(0, 8)} 上读不出来。`;
  const total = c.stdout.length === 0 ? 0 : c.stdout.split('\n').length - (c.stdout.endsWith('\n') ? 1 : 0);
  if (line > total) return `${file} 在 ${revision.slice(0, 8)} 上只有 ${total} 行，图上指向第 ${line} 行。`;
  return null;
}

/** 落盘。自包含 HTML，拿去面试时手边有一张自己项目的架构图。 */
export function writeMapFile(html: string, target: string): string {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, html, 'utf8');
  return target;
}

export { MAP_NODE_LABEL };
