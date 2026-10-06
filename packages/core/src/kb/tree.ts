import fs from 'node:fs';
import path from 'node:path';
import { isSafeRel, KB_FILES, kbPaths } from './layout.js';
import { KB_SKIP_DIRS, type KbPageRow, type KbRawRow } from './pages.js';
import { IMAGE_EXT } from './render.js';

/**
 * 知识库右边那棵文件树（2026-10-06，用户：「右边改成文件树的形式」）。
 *
 * 以前是两栏：页面按分类、资料一长串平铺。资料原来都是上传进 raw/ 的，平铺没问题；
 * 选了笔记文件夹之后资料是七八百篇、套着好几层子文件夹，平铺成一串截断的路径，找一篇要从头扫到尾。
 *
 * 在 core 里摊平成「先序 + 深度」的一列（和岗位池分堆同一个分工：怎么分在 core，外壳只管展开收起）——
 * 不给嵌套结构，是因为 Swift 生成器不认递归类型，摊平之后外壳按深度跳过收起的那几支就行。
 *
 * **照磁盘上的样子列**（2026-10-06 第二版，用户：「怎么只有 raw？不是 raw、wiki 这样的吗？按照我的知识库的形式来」）：
 * 第一版只从索引里的页面和资料拼树，wiki/ 还没有页面时整个文件夹就不见了。现在先把文件夹走一遍：
 * 每个文件夹都列（空的也列），页面、资料照旧能打开，图片在面板里看，别的文件（drawio、日志…）交给系统默认的程序打开。
 * 隐藏目录和 `.obsidian` 这类工具目录不列
 */
export interface KbTreeRow {
  /** 相对知识库根的路径；文件夹不带结尾的斜杠 */
  path: string;
  /** 显示的名字：文件夹名、页面的标题、资料的文件名（.md 不写） */
  name: string;
  depth: number;
  kind: 'dir' | 'page' | 'raw' | 'meta' | 'image' | 'file';
  /** 页面的标识（kind = page） */
  slug?: string;
  /** 资料的 id（kind = raw） */
  rawId?: string;
  /** 文件夹底下一共有几个文件 */
  count?: number;
  /** 这份资料有一份整理建议等你看 */
  pending?: boolean;
}

interface Leaf {
  path: string;
  name: string;
  kind: 'page' | 'raw' | 'meta' | 'image' | 'file';
  slug?: string;
  rawId?: string;
  pending?: boolean;
}

interface Dir {
  dirs: Map<string, Dir>;
  files: Leaf[];
}

const zh = new Intl.Collator('zh', { numeric: true, sensitivity: 'base' });

/**
 * 数字、英文开头的排在前面，汉字的按拼音排在后面（访达和 Obsidian 都是这样）。
 * zh 的排序规则默认把汉字排在拉丁字母前面，`-u-kr-latn-hani` 这种重排参数 Node 不认，所以手动分两组
 */
function collate(a: string, b: string): number {
  const ga = /^[\x00-\x7f]/.test(a) ? 0 : 1;
  const gb = /^[\x00-\x7f]/.test(b) ? 0 : 1;
  return ga - gb || zh.compare(a, b);
}

function fileName(rel: string): string {
  return path.posix.basename(rel).replace(/\.(md|markdown)$/i, '');
}

/** 根上的几个顶层文件夹：页面排第一（这是读的地方），资料原件第二，其余照名字 */
function rootOrder(a: string, b: string): number {
  const rank = (s: string): number => (s === 'wiki' ? 0 : s === 'raw' ? 1 : 2);
  return rank(a) - rank(b) || collate(a, b);
}

/** 磁盘上的文件夹和文件（相对根），隐藏的、工具目录不算 */
export interface KbFolderScan {
  dirs: string[];
  files: string[];
}

/** 一个文件夹最多列这么多项。选错了文件夹时不至于把整棵大树摊进界面 */
const MAX_SCAN = 6000;

export function scanKbFolder(): KbFolderScan {
  const root = kbPaths.root;
  const out: KbFolderScan = { dirs: [], files: [] };
  const visit = (abs: string, rel: string): void => {
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(abs, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (out.dirs.length + out.files.length >= MAX_SCAN) return;
      if (e.name.startsWith('.') || KB_SKIP_DIRS.has(e.name)) continue;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) { out.dirs.push(r); visit(path.join(abs, e.name), r); }
      else if (e.isFile()) out.files.push(r);
    }
  };
  if (fs.existsSync(root)) visit(root, '');
  return out;
}

export function buildKbTree(
  pages: KbPageRow[],
  raws: (KbRawRow & { pendingProposal?: string | null })[],
  meta: string[],
  scan: KbFolderScan = { dirs: [], files: [] },
): KbTreeRow[] {
  const root: Dir = { dirs: new Map(), files: [] };
  const dirOf = (parts: string[]): Dir => {
    let d = root;
    for (const seg of parts) {
      if (!d.dirs.has(seg)) d.dirs.set(seg, { dirs: new Map(), files: [] });
      d = d.dirs.get(seg)!;
    }
    return d;
  };
  const put = (leaf: Leaf): void => {
    dirOf(leaf.path.split('/').slice(0, -1)).files.push(leaf);
  };
  // 空文件夹也要在树上：wiki/ 还没有页面时，它照样是这个知识库的一部分
  for (const d of scan.dirs) dirOf(d.split('/'));
  const taken = new Set<string>();
  for (const p of pages) { put({ path: `wiki/${p.slug}.md`, name: p.title, kind: 'page', slug: p.slug }); taken.add(`wiki/${p.slug}.md`); }
  for (const r of raws) { put({ path: r.file, name: fileName(r.file), kind: 'raw', rawId: r.id, pending: Boolean(r.pendingProposal) }); taken.add(r.file); }
  for (const m of meta) { put({ path: m, name: m, kind: 'meta' }); taken.add(m); }
  // 剩下的文件：图片在面板里看；别的（drawio、日志、没进索引的重复笔记…）照名字列，点了交给系统打开
  for (const f of scan.files) {
    if (taken.has(f)) continue;
    put({ path: f, name: path.posix.basename(f), kind: IMAGE_EXT.test(f) ? 'image' : 'file' });
  }

  const count = (d: Dir): number => d.files.length + [...d.dirs.values()].reduce((n, x) => n + count(x), 0);
  const out: KbTreeRow[] = [];
  const walk = (d: Dir, prefix: string, depth: number): void => {
    const names = [...d.dirs.keys()].sort(depth === 0 ? rootOrder : collate);
    for (const n of names) {
      const sub = d.dirs.get(n)!;
      const p = prefix ? `${prefix}/${n}` : n;
      out.push({ path: p, name: n, depth, kind: 'dir', count: count(sub) });
      walk(sub, p, depth + 1);
    }
    // 根上知识库自己的文件排在最后；别的照显示的名字排
    const files = [...d.files].sort((a, b) => Number(a.kind === 'meta') - Number(b.kind === 'meta') || collate(a.name, b.name));
    for (const f of files) {
      out.push({
        path: f.path, name: f.name, depth, kind: f.kind,
        ...(f.slug ? { slug: f.slug } : {}),
        ...(f.rawId ? { rawId: f.rawId } : {}),
        ...(f.pending ? { pending: true } : {}),
      });
    }
  };
  walk(root, '', 0);
  return out;
}

/** 根上那几个知识库自己的文件（规则、目录、日志），在的才列 */
export const KB_META_ORDER = [KB_FILES.schema, KB_FILES.claude, KB_FILES.legacyRules, KB_FILES.index, KB_FILES.log] as const;

export function metaFiles(): string[] {
  return KB_META_ORDER.filter((f) => fs.existsSync(path.join(kbPaths.root, f)));
}

/**
 * 文件树上点了一个 App 不显示的文件（drawio、日志…）：给出绝对路径让外壳交给系统打开。
 * 只认知识库文件夹里、解析软链接之后仍在里面的普通文件 —— 外壳照旧没有打开任意路径的口子
 */
export function kbFileForOpen(rel: string): string | null {
  if (!isSafeRel(rel)) return null;
  try {
    const realRoot = fs.realpathSync(kbPaths.root);
    const real = fs.realpathSync(path.join(kbPaths.root, rel));
    if (!real.startsWith(realRoot + path.sep) || !fs.statSync(real).isFile()) return null;
    return real;
  } catch {
    return null;
  }
}
