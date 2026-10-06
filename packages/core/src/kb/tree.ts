import fs from 'node:fs';
import path from 'node:path';
import { KB_FILES, kbPaths } from './layout.js';
import type { KbPageRow, KbRawRow } from './pages.js';

/**
 * 知识库右边那棵文件树（2026-10-06，用户：「右边改成文件树的形式」）。
 *
 * 以前是两栏：页面按分类、资料一长串平铺。资料原来都是上传进 raw/ 的，平铺没问题；
 * 选了笔记文件夹之后资料是七八百篇、套着好几层子文件夹，平铺成一串截断的路径，找一篇要从头扫到尾。
 *
 * 在 core 里摊平成「先序 + 深度」的一列（和岗位池分堆同一个分工：怎么分在 core，外壳只管展开收起）——
 * 不给嵌套结构，是因为 Swift 生成器不认递归类型，摊平之后外壳按深度跳过收起的那几支就行。
 *
 * 只列知识库认得的东西：页面（wiki/ 下）、资料（索引里有的文本）、根上那几个知识库自己的文件。
 * 图片之类不列 —— 它们在笔记里显示，不单独打开
 */
export interface KbTreeRow {
  /** 相对知识库根的路径；文件夹不带结尾的斜杠 */
  path: string;
  /** 显示的名字：文件夹名、页面的标题、资料的文件名（.md 不写） */
  name: string;
  depth: number;
  kind: 'dir' | 'page' | 'raw' | 'meta';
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
  kind: 'page' | 'raw' | 'meta';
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

export function buildKbTree(pages: KbPageRow[], raws: (KbRawRow & { pendingProposal?: string | null })[], meta: string[]): KbTreeRow[] {
  const root: Dir = { dirs: new Map(), files: [] };
  const put = (leaf: Leaf): void => {
    const parts = leaf.path.split('/');
    let d = root;
    for (const seg of parts.slice(0, -1)) {
      if (!d.dirs.has(seg)) d.dirs.set(seg, { dirs: new Map(), files: [] });
      d = d.dirs.get(seg)!;
    }
    d.files.push(leaf);
  };
  for (const p of pages) put({ path: `wiki/${p.slug}.md`, name: p.title, kind: 'page', slug: p.slug });
  for (const r of raws) put({ path: r.file, name: fileName(r.file), kind: 'raw', rawId: r.id, pending: Boolean(r.pendingProposal) });
  for (const m of meta) put({ path: m, name: m, kind: 'meta' });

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
