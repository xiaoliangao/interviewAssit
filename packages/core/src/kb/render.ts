/**
 * 把一页 Markdown 拆成块，给外壳画「渲染好的阅读视图」（不是源码）。
 *
 * 为什么在 core 里拆，而不是外壳自己解析：块级结构（标题、列表、代码块、引用）
 * 每个外壳都得认一遍，而 SwiftUI 自带的只认行内语法。放在这里，Windows 外壳
 * 将来拿到的是同一份块；外壳只管把每块里的行内 Markdown 画出来。
 *
 * 链接在这里改写成外壳认得的形状：
 *   [[slug]] / [[slug|显示名]]  → [显示名](cvkb://page/slug)
 *   [名字](../raw/xxx.md)       → [名字](cvkb://raw/raw%2Fxxx.md)
 * 外壳点到 cvkb:// 就在面板里跳，点到 http(s) 才交给系统浏览器。
 */
import { linkTarget, resolveFromPage } from './pages.js';

export type KbBlockKind = 'heading' | 'para' | 'list' | 'quote' | 'code' | 'rule';

export interface KbBlock {
  kind: KbBlockKind;
  /** 标题的级别 1–6 */
  level?: number;
  /** 行内 Markdown（已改写链接）。代码块是原文 */
  text?: string;
  /** 列表项，每项是行内 Markdown */
  items?: string[];
  ordered?: boolean;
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
}

const TEXT_LINK = /\.(md|markdown|txt)$/i;

function inline(s: string, titleOf?: TitleOf, opts: RenderOptions = {}): string {
  return s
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
      if (!TEXT_LINK.test(bare)) return m;
      // 早一版的页面里有直接写 `raw/…` 的，按知识库根认
      const rel = bare.startsWith('raw/') ? bare : resolveFromPage(opts.slug || 'x', link);
      if (!rel) return m;
      if (rel.startsWith('wiki/') && /\.md$/i.test(rel)) return `](cvkb://page/${encodeURIComponent(rel.slice(5, -3))})`;
      return `](cvkb://raw/${encodeURIComponent(rel)})`;
    });
}

export function renderBlocks(md: string, titleOf?: TitleOf, opts: RenderOptions = {}): KbBlock[] {
  const out: KbBlock[] = [];
  const lines = md.replace(/\r\n/g, '\n').split('\n');
  let para: string[] = [];
  let list: { ordered: boolean; items: string[] } | null = null;
  let quote: string[] = [];

  const flush = (): void => {
    if (para.length) { out.push({ kind: 'para', text: inline(para.join(' '), titleOf, opts) }); para = []; }
    if (list) { out.push({ kind: 'list', ordered: list.ordered, items: list.items.map((i) => inline(i, titleOf, opts)) }); list = null; }
    if (quote.length) { out.push({ kind: 'quote', text: inline(quote.join('\n'), titleOf, opts) }); quote = []; }
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const fenceOpen = /^\s*```(.*)$/.exec(line);
    if (fenceOpen) {
      flush();
      const body: string[] = [];
      i++;
      while (i < lines.length && !/^\s*```\s*$/.test(lines[i]!)) body.push(lines[i++]!);
      out.push({ kind: 'code', text: body.join('\n') });
      continue;
    }
    const h = /^(#{1,6})\s+(.*)$/.exec(line);
    if (h) {
      flush();
      out.push({ kind: 'heading', level: h[1]!.length, text: inline(h[2]!.trim(), titleOf, opts) });
      continue;
    }
    if (/^\s*(?:---+|\*\*\*+|___+)\s*$/.test(line)) {
      flush();
      out.push({ kind: 'rule' });
      continue;
    }
    const q = /^\s*>\s?(.*)$/.exec(line);
    if (q) {
      if (para.length || list) { const keep = quote; quote = []; flush(); quote = keep; }
      quote.push(q[1]!);
      continue;
    }
    const li = /^\s*(?:([-*+])|(\d+)[.)])\s+(.*)$/.exec(line);
    if (li) {
      const ordered = Boolean(li[2]);
      if (para.length || quote.length || (list && list.ordered !== ordered)) flush();
      if (!list) list = { ordered, items: [] };
      list.items.push(li[3]!);
      continue;
    }
    if (!line.trim()) { flush(); continue; }
    // 列表项的续行（缩进）并进上一项，不另起一段
    if (list && /^\s{2,}\S/.test(line)) {
      list.items[list.items.length - 1] += ` ${line.trim()}`;
      continue;
    }
    if (list || quote.length) flush();
    para.push(line.trim());
  }
  flush();
  return out;
}
