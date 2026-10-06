/**
 * 把一页 Markdown 拆成块，给外壳画「渲染好的阅读视图」（不是源码）。
 *
 * 为什么在 core 里拆，而不是外壳自己解析：块级结构（标题、列表、表格、代码块、引用、图片）
 * 每个外壳都得认一遍，而 SwiftUI 自带的只认行内语法。放在这里，Windows 外壳
 * 将来拿到的是同一份块；外壳只管把每块里的行内 Markdown 画出来。
 *
 * 链接在这里改写成外壳认得的形状：
 *   [[slug]] / [[slug|显示名]]  → [显示名](cvkb://page/slug)
 *   [名字](../raw/xxx.md)       → [名字](cvkb://raw/raw%2Fxxx.md)
 *   ![图](../assets/a.png)      → 图片块，src = cvkb://file/assets%2Fa.png（外壳经 `kb:asset` 取）
 * 外壳点到 cvkb:// 就在面板里跳，点到 http(s) 才交给系统浏览器。
 *
 * 认的范围是 2026-10-06 对着用户自己的笔记数出来的（846 篇）：表格 364 篇、图片 437 篇（网络图片五千多处、本地四百多处）、
 * 代码块 537、嵌套列表 336、编号列表 356、勾选框 29。以前只认段落和平铺的列表，资料又是原样等宽显示 ——
 * 选了笔记文件夹之后，一大半笔记读起来是一堆竖线和图片地址
 */
import path from 'node:path';
import { linkTarget, resolveFrom } from './pages.js';

export type KbBlockKind = 'heading' | 'para' | 'list' | 'quote' | 'code' | 'rule' | 'table' | 'image';

/** 列表项的附加信息：几级缩进、勾选框、编号（照原文的数，空一行再接着编的列表不从 1 重来） */
export interface KbListMark {
  depth: number;
  checked?: boolean;
  n?: number;
}

export interface KbBlock {
  kind: KbBlockKind;
  /** 标题的级别 1–6 */
  level?: number;
  /** 行内 Markdown（已改写链接）。代码块是原文，图片是说明文字 */
  text?: string;
  /** 列表项，每项是行内 Markdown */
  items?: string[];
  ordered?: boolean;
  /** 和 items 一一对应。全是平铺、没有勾选框的无序列表不带它 */
  marks?: KbListMark[];
  /** 表格：表头、各行（每格行内 Markdown，列数和表头一样）、每列对齐 */
  header?: string[];
  rows?: string[][];
  align?: ('left' | 'center' | 'right')[];
  /** 图片：https 地址，或 cvkb://file/<相对知识库根的路径> */
  src?: string;
}

/**
 * 查一个 slug 对应的页面标题；没有这一页返回 null。
 * 没写显示名的 `[[tcp-三次握手]]` 读出来是标题而不是 slug —— slug 是给文件名用的
 */
export type TitleOf = (slug: string) => string | null;

export interface RenderOptions {
  /** `[[链接]]` → 页面标识（`[[TCP]]` 指 `concepts/TCP`，见 pages.ts 的 linkResolver）。不给就原样当标识 */
  resolve?: (target: string) => string | null;
  /** 正在渲染的那一页：相对链接按它所在的目录解析（子文件夹里的页面多几个 `../`） */
  slug?: string;
  /** 正在渲染的文件所在的目录（相对知识库根）。资料用它；不给就按 slug 算页面的目录 */
  dir?: string;
}

const TEXT_LINK = /\.(md|markdown|txt)$/i;
export const IMAGE_EXT = /\.(png|jpe?g|gif|webp|svg|bmp|tiff?|heic)$/i;

function baseDir(opts: RenderOptions): string {
  return opts.dir ?? path.posix.dirname(`wiki/${opts.slug || 'x'}`);
}

function inline(s: string, titleOf?: TitleOf, opts: RenderOptions = {}): string {
  return s
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|([^\]]*))?\]\]/g, (_m, slug: string, label?: string) => {
      const target = linkTarget(slug);
      const sl = opts.resolve?.(target) ?? target;
      const title = titleOf ? titleOf(sl) : sl;
      const text = (label ?? title ?? target).trim();
      // 还没有的页面照样给链接（点了会说「这页还没有」），只是显示上标出来
      const mark = titleOf && title === null ? '（未建）' : '';
      return `[${text}${mark}](cvkb://page/${encodeURIComponent(sl)})`;
    })
    .replace(/\]\((<[^>]+>|[^)\s]+)\)/g, (m, link: string) => {
      const bare = link.startsWith('<') ? link.slice(1, -1) : link;
      if (!TEXT_LINK.test(bare.replace(/[?#].*$/, ''))) return m;
      // 早一版的页面里有直接写 `raw/…` 的，按知识库根认
      const rel = bare.startsWith('raw/') ? bare : resolveFrom(baseDir(opts), link);
      if (!rel) return m;
      if (rel.startsWith('wiki/') && /\.md$/i.test(rel)) return `](cvkb://page/${encodeURIComponent(rel.slice(5, -3))})`;
      return `](cvkb://raw/${encodeURIComponent(rel)})`;
    });
}

/** 图片地址 → 外壳拿得到的形状。https 原样；本地的按所在目录解析成相对根的路径；别的（http、data:）不画 */
function imageSrc(link: string, opts: RenderOptions): string | null {
  const bare = (link.startsWith('<') && link.endsWith('>') ? link.slice(1, -1) : link).trim();
  if (/^https:\/\//i.test(bare)) return bare;
  if (/^[a-z][a-z0-9+.-]*:/i.test(bare)) return null;
  const rel = resolveFrom(baseDir(opts), bare);
  return rel && IMAGE_EXT.test(rel) ? `cvkb://file/${encodeURIComponent(rel)}` : null;
}

/** `![说明](地址 "标题")` 和 Obsidian 的 `![[图.png]]` / `![[图.png|300]]` */
const IMAGE_RE = /!\[([^\]]*)\]\((<[^>]+>|[^)\s]+)(?:\s+"[^"]*")?\)|!\[\[([^\]|#]+)(?:\|[^\]]*)?\]\]/g;

/** 一行里的图片和字按先后切开：字还是段落，图片单独成块 */
function splitImages(line: string, opts: RenderOptions): ({ text: string } | { src: string | null; alt: string })[] {
  const out: ({ text: string } | { src: string | null; alt: string })[] = [];
  let last = 0;
  for (const m of line.matchAll(IMAGE_RE)) {
    const before = line.slice(last, m.index).trim();
    if (before) out.push({ text: before });
    const alt = (m[1] ?? m[3] ?? '').trim();
    out.push({ src: imageSrc(m[2] ?? m[3]!.trim(), opts), alt });
    last = m.index! + m[0].length;
  }
  const rest = line.slice(last).trim();
  if (rest) out.push({ text: rest });
  return out;
}

/** 表格的一行切成格。`\|` 是格子里的竖线（Obsidian 表格里的 `[[a\|名字]]` 就是它），不切 */
function cells(line: string): string[] {
  const t = line.trim().replace(/^\|/, '').replace(/(?<!\\)\|$/, '');
  return t.split(/(?<!\\)\|/).map((c) => c.trim());
}

const TABLE_SEP = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;

/** 开头的 frontmatter（`---` 到 `---`）。资料预览里不画它 —— 那是给工具看的字段，不是正文 */
export function stripFrontmatter(md: string): string {
  if (!/^---\s*\r?\n/.test(md)) return md;
  const end = md.search(/\r?\n---\s*(\r?\n|$)/);
  if (end < 0) return md;
  return md.slice(end).replace(/^\r?\n---\s*(\r?\n|$)/, '');
}

export function renderBlocks(md: string, titleOf?: TitleOf, opts: RenderOptions = {}): KbBlock[] {
  const out: KbBlock[] = [];
  const lines = md.replace(/\r\n/g, '\n').split('\n');
  let para: string[] = [];
  let list: { ordered: boolean; items: string[]; marks: KbListMark[]; indents: number[] } | null = null;
  let quote: string[] = [];
  const md2 = (t: string): string => inline(t, titleOf, opts);

  const flush = (): void => {
    if (para.length) { out.push({ kind: 'para', text: md2(para.join(' ')) }); para = []; }
    if (list) {
      const plain = !list.ordered && list.marks.every((m) => m.depth === 0 && m.checked === undefined);
      out.push({ kind: 'list', ordered: list.ordered, items: list.items.map(md2), ...(plain ? {} : { marks: list.marks }) });
      list = null;
    }
    if (quote.length) { out.push({ kind: 'quote', text: md2(quote.join('\n')) }); quote = []; }
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const fenceOpen = /^\s*(```|~~~)(.*)$/.exec(line);
    if (fenceOpen) {
      flush();
      const body: string[] = [];
      const close = new RegExp(`^\\s*${fenceOpen[1]}\\s*$`);
      i++;
      while (i < lines.length && !close.test(lines[i]!)) body.push(lines[i++]!);
      out.push({ kind: 'code', text: body.join('\n') });
      continue;
    }
    const h = /^(#{1,6})\s+(.*)$/.exec(line);
    if (h) {
      flush();
      out.push({ kind: 'heading', level: h[1]!.length, text: md2(h[2]!.replace(/\s+#+\s*$/, '').trim()) });
      continue;
    }
    if (/^\s*(?:---+|\*\*\*+|___+)\s*$/.test(line)) {
      flush();
      out.push({ kind: 'rule' });
      continue;
    }
    // 表格：一行带竖线、下一行是 |---|:---:| 这种分隔行
    if (line.includes('|') && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1]!) && lines[i + 1]!.includes('-')) {
      flush();
      const header = cells(line);
      const align = cells(lines[i + 1]!).map((c) => (c.startsWith(':') && c.endsWith(':') ? 'center' : c.endsWith(':') ? 'right' : 'left') as 'left' | 'center' | 'right');
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length && lines[i]!.includes('|') && lines[i]!.trim()) {
        const r = cells(lines[i]!);
        rows.push(header.map((_, k) => md2(r[k] ?? '')));
        i++;
      }
      i--;
      out.push({ kind: 'table', header: header.map(md2), rows, align: header.map((_, k) => align[k] ?? 'left') });
      continue;
    }
    const q = /^\s*>\s?(.*)$/.exec(line);
    if (q) {
      if (para.length || list) { const keep = quote; quote = []; flush(); quote = keep; }
      quote.push(q[1]!);
      continue;
    }
    const li = /^(\s*)(?:([-*+])|(\d+)[.)])\s+(.*)$/.exec(line);
    if (li) {
      const ordered = Boolean(li[3]);
      const indent = li[1]!.replace(/\t/g, '    ').length;
      // 换了种类只在顶层算新列表；缩进进去的编号列表是上一项底下的子项
      if (para.length || quote.length || (list && indent === 0 && list.ordered !== ordered)) flush();
      if (!list) list = { ordered, items: [], marks: [], indents: [] };
      // 几级缩进按缩进量的先后算，不按「几个空格一级」—— 两格、四格、Tab 的笔记都有
      while (list.indents.length && indent < list.indents[list.indents.length - 1]!) list.indents.pop();
      if (!list.indents.length || indent > list.indents[list.indents.length - 1]!) list.indents.push(indent);
      let text = li[4]!;
      const box = /^\[([ xX])\]\s+(.*)$/.exec(text);
      const mark: KbListMark = { depth: list.indents.length - 1 };
      if (box) { mark.checked = box[1] !== ' '; text = box[2]!; }
      if (li[3]) mark.n = Number(li[3]);
      list.items.push(text);
      list.marks.push(mark);
      continue;
    }
    if (!line.trim()) { flush(); continue; }
    // 列表项的续行（缩进）并进上一项，不另起一段
    if (list && /^\s{2,}\S/.test(line)) {
      list.items[list.items.length - 1] += ` ${line.trim()}`;
      continue;
    }
    if (list || quote.length) flush();
    // 图片单独成块：一行里有字有图就按先后切开
    if (IMAGE_RE.test(line)) {
      IMAGE_RE.lastIndex = 0;
      flush();
      for (const seg of splitImages(line, opts)) {
        if ('text' in seg) out.push({ kind: 'para', text: md2(seg.text) });
        else if (seg.src) out.push({ kind: 'image', src: seg.src, text: seg.alt });
        else if (seg.alt) out.push({ kind: 'para', text: md2(seg.alt) });
      }
      continue;
    }
    para.push(line.trim());
  }
  flush();
  return out;
}
