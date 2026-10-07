import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { VIS_RANK, type Visibility } from '@assit/contract';
import type { Db } from '../db/index.js';
import { newId, sha256 } from '../util/hash.js';
import { isPageRef, isSafeRel, KB_META_FILES, kbPaths, pageAbs } from './layout.js';

/**
 * 页面文件的读写和索引（DESIGN §9.7）。
 *
 * **文件是真源，`kb_pages` 只是索引。** 你在外面用编辑器改了一页、删了一页，
 * 下一次 `syncKb` 就跟上；索引表整个删掉也能从文件重建。
 *
 * 一页长这样：
 *
 *   ---
 *   title / category / summary / visibility / sources / updated
 *   ---
 *   正文（模型写的，人读的）
 *
 *   ## 出处
 *   - 「原文里的一句」 —— [网络笔记.md](../raw/2026-10-04-网络笔记.md)
 *
 * 「出处」一节由程序写、程序读：模型只交引用原文，拼成哪种格式、指到哪个原件是确定的。
 * 这样每一句被写进 wiki 的话都能顺着这一节找回原件。链接是相对这一页的（子文件夹里的页面多几个 `../`），
 * 原件不在 raw/（你选的文件夹里原有的笔记）也照样指得到；文件名带空格括号时写成 `(<…>)`。
 */

export interface PageFront {
  title: string;
  category: string | null;
  summary: string | null;
  visibility: Visibility;
  /** 相对知识库根的原件路径 */
  sources: string[];
  updated: string | null;
}

export interface SourceQuote {
  text: string;
  /** 相对知识库根的原件路径（raw/…，或你文件夹里原有的笔记） */
  raw: string;
}

export interface PageFile {
  slug: string;
  front: PageFront;
  /** 正文，不含 frontmatter，也不含「出处」一节 */
  body: string;
  quotes: SourceQuote[];
  /** frontmatter 的 `source_url`：这一页本身就是一份资料的摘要页（别的工具建的 wiki 的 sources/ 页这么写） */
  sourceUrl: string | null;
  /** frontmatter 的 `homepage`：实体页（一个工具、一家公司）的官方地址，它就是这一页的出处 */
  homepage: string | null;
  /** frontmatter 原文（不含 `---`）。改一页时在它上面改，不重写 —— 见 serializeUpdate */
  frontText: string | null;
  sha256: string;
  text: string;
}

export const SOURCES_HEADING = '## 出处';

const VIS: Visibility[] = ['public', 'private', 'nda'];

export function maxVis(...vs: (Visibility | null | undefined)[]): Visibility {
  return vs.reduce<Visibility>((acc, v) => (v && VIS_RANK[v] > VIS_RANK[acc] ? v : acc), 'public');
}

function splitFront(text: string): { raw: Record<string, unknown>; rest: string; head: string | null } {
  if (!text.startsWith('---')) return { raw: {}, rest: text, head: null };
  const end = text.indexOf('\n---', 3);
  if (end < 0) return { raw: {}, rest: text, head: null };
  const head = text.slice(3, end).replace(/^\r?\n/, '');
  let raw: unknown = {};
  try {
    raw = YAML.parse(head) ?? {};
  } catch {
    // frontmatter 坏了不该让整页读不进来 —— 正文照样是正文
    raw = {};
  }
  const after = text.slice(end + 4).replace(/^\r?\n/, '');
  return { raw: (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>, rest: after, head };
}

const QUOTE_LINE = /^- 「(.*)」 —— \[([^\]]*)\]\((<[^>]+>|[^)\s]+)\)\s*$/;

/** 这一页所在的目录（相对知识库根）：`wiki`、`wiki/concepts` */
function pageDir(slug: string): string {
  return path.posix.dirname(`wiki/${slug}`);
}

/** 页面里一条相对链接 → 相对知识库根的路径。指出根之外的认不出（null） */
export function resolveFromPage(slug: string, link: string): string | null {
  return resolveFrom(pageDir(slug), link);
}

/** 一个文件（相对根的目录 `dir`）里的相对链接 → 相对根的路径。资料里的图片、链接按资料自己所在的目录算 */
export function resolveFrom(dir: string, link: string): string | null {
  const l = link.startsWith('<') && link.endsWith('>') ? link.slice(1, -1) : link;
  if (/^[a-z][a-z0-9+.-]*:/i.test(l) || l.startsWith('#') || l.startsWith('/')) return null;
  let decoded = l.replace(/[?#].*$/, '');
  try { decoded = decodeURI(decoded); } catch { /* 原样用 */ }
  const rel = path.posix.normalize(path.posix.join(dir, decoded));
  return isSafeRel(rel) ? rel : null;
}

/** 从一页指向一个原件的相对链接。带空格括号的写成 `<…>`，Markdown 的链接地址里放不下它们 */
export function linkFromPage(slug: string, rel: string): string {
  const l = path.posix.relative(pageDir(slug), rel);
  return /[\s()<>]/.test(l) ? `<${l}>` : l;
}

/** 把正文末尾的「出处」一节拆出来。认不出的行留在正文里，不吞 */
export function splitSources(rest: string, slug = ''): { body: string; quotes: SourceQuote[] } {
  const lines = rest.split('\n');
  let at = -1;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (lines[i]!.trim() === SOURCES_HEADING) { at = i; break; }
  }
  if (at < 0) return { body: rest.trimEnd(), quotes: [] };
  const quotes: SourceQuote[] = [];
  const leftover: string[] = [];
  for (const l of lines.slice(at + 1)) {
    const m = QUOTE_LINE.exec(l);
    const raw = m ? resolveFromPage(slug || 'x', m[3]!) : null;
    if (m && raw) quotes.push({ text: m[1]!, raw });
    else if (l.trim()) leftover.push(l);
  }
  const body = [...lines.slice(0, at), ...leftover].join('\n').trimEnd();
  return { body, quotes };
}

export function parsePage(slug: string, text: string): PageFile {
  const { raw, rest, head } = splitFront(text);
  const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
  const list = (v: unknown): string[] =>
    Array.isArray(v) ? v.map((x) => String(x).trim()).filter(Boolean) : [];
  const vis = str(raw['visibility']);
  const { body, quotes } = splitSources(rest.replace(/^(\r?\n)+/, ''), slug);
  const firstHeading = /^#\s+(.+)$/m.exec(body)?.[1]?.trim() ?? null;
  return {
    slug,
    front: {
      title: str(raw['title']) ?? firstHeading ?? slug,
      // 别的工具建的 wiki 常不写 category、按子文件夹分（concepts/、entities/）：没写就按所在的子文件夹归
      category: str(raw['category']) ?? (slug.includes('/') ? slug.slice(0, slug.indexOf('/')) : null),
      summary: str(raw['summary']),
      // 没写就按 private：一页从哪来不知道的时候，不能当它可以外传
      visibility: vis && (VIS as string[]).includes(vis) ? (vis as Visibility) : 'private',
      sources: list(raw['sources']),
      updated: str(raw['updated']) ?? (raw['updated'] instanceof Date ? (raw['updated'] as Date).toISOString().slice(0, 10) : null),
    },
    body,
    quotes,
    sourceUrl: str(raw['source_url']),
    homepage: str(raw['homepage']),
    frontText: head,
    sha256: sha256(text),
    text,
  };
}

/** 引用里的换行压成空格：一条引用占一行，「出处」一节才读得回来 */
function oneLine(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

/**
 * 模型给新建页面补的 frontmatter 字段（规则文件要求的 type / layer / mastery / tags …）。
 * 程序管的那几个字段（标题、分类、摘要、敏感级、出处、更新日期）不在这里 —— 见 FRONT_RESERVED
 */
export interface FrontEntry {
  key: string;
  value: string[];
  /** 写成列表（`tags: [a, b]`）还是单个值 */
  list: boolean;
}

/** 程序自己写的 frontmatter 字段：模型给的同名字段一律不收（尤其是 visibility —— 它决定这一页能发给谁） */
export const FRONT_RESERVED = new Set(['title', 'category', 'summary', 'visibility', 'sources', 'updated']);

function assemble(fm: string, body: string, quotes: SourceQuote[], slug: string): string {
  const parts = [`---\n${fm}\n---\n`, body.trim(), ''];
  if (quotes.length > 0) {
    parts.push(SOURCES_HEADING, '');
    for (const q of quotes) {
      parts.push(`- 「${oneLine(q.text)}」 —— [${path.basename(q.raw).replace(/[[\]]/g, '')}](${linkFromPage(slug || 'x', q.raw)})`);
    }
    parts.push('');
  }
  return parts.join('\n');
}

/** frontmatter 的写法：列表写成一行 `[a, b]`，方括号里不留空格 —— 和手写的、Obsidian 写的一个样子 */
const FRONT_STYLE = { lineWidth: 0, flowCollectionPadding: false } as const;

export function serializePage(
  front: PageFront, body: string, quotes: SourceQuote[], slug = '', extra: FrontEntry[] = [],
  opts: { quietPrivate?: boolean } = {},
): string {
  // 顺序：标题、（分类）、规则要求的字段、摘要、敏感级、出处、建立 / 更新日期 —— 照着手写页面常见的样子，标题在前、两个日期挨着放最后
  const head: Record<string, unknown> = { title: front.title };
  // 没有的就不写：照子文件夹归类的页不写 category，免得 frontmatter 里多出一行 `category: null`
  if (front.category) head['category'] = front.category;
  const value = (e: FrontEntry) => (e.list ? e.value : (e.value[0] ?? ''));
  for (const e of extra) if (!FRONT_RESERVED.has(e.key) && e.key !== 'created') head[e.key] = value(e);
  if (front.summary) head['summary'] = front.summary;
  // 别的工具建的库里页面不写 visibility（没写 = private）：新建的一页也别多出这一行；升到 public / nda 才写
  if (!opts.quietPrivate || front.visibility !== 'private') head['visibility'] = front.visibility;
  head['sources'] = front.sources;
  const created = extra.find((e) => e.key === 'created');
  if (created) head['created'] = value(created);
  head['updated'] = front.updated;
  const doc = new YAML.Document(head);
  YAML.visit(doc, { Seq: (_, node) => { node.flow = true; } });
  return assemble(doc.toString(FRONT_STYLE).trimEnd(), body, quotes, slug);
}

/**
 * 改一页已有的页面：frontmatter 在原来那份上改，不重写。
 *
 * 别的工具建的 wiki 的页面上有我们不认识的字段（type / layer / mastery / tags / created / homepage …），
 * 照 serializePage 重写一遍会把它们一次清空 —— 用户的笔记就是这样，改一页丢一页的元数据。
 * 所以只动这几处，别的字段、顺序、写法原样留着：
 *   - updated 改成今天；sources 追加这次的原件
 *   - title、summary 只在原来就有这个字段时改
 *   - visibility 原来写了就改；没写（= private）只在这次升到 nda 时写上
 *   - category 不动：实体页的 category 是「工具 / 公司」这类实体种类，和我们的分类不是一回事
 */
export function serializeUpdate(
  cur: PageFile,
  patch: { title: string; summary: string | null; visibility: Visibility; addSource: string; updated: string },
  body: string,
  quotes: SourceQuote[],
): string {
  const doc = YAML.parseDocument(cur.frontText ?? '');
  // frontmatter 坏了（YAML 解析不了）：不在坏的上面改，退回整份重写 —— 正文和出处总比丢了强
  if (doc.errors.length > 0 || (doc.contents !== null && !YAML.isMap(doc.contents))) {
    return serializePage({ ...cur.front, title: patch.title, summary: patch.summary ?? cur.front.summary,
      visibility: patch.visibility, sources: [...new Set([...cur.front.sources, patch.addSource])], updated: patch.updated }, body, quotes, cur.slug);
  }
  if (doc.contents === null) doc.contents = doc.createNode({}) as never;
  if (doc.has('title')) doc.set('title', patch.title);
  if (doc.has('summary') && patch.summary) doc.set('summary', patch.summary);
  if (doc.has('visibility') || patch.visibility !== 'private') doc.set('visibility', patch.visibility);
  const src = doc.get('sources');
  if (YAML.isSeq(src)) {
    if (!src.items.some((i) => String(YAML.isScalar(i) ? i.value : i) === patch.addSource)) src.add(doc.createNode(patch.addSource));
  } else {
    const seq = doc.createNode([...cur.front.sources, patch.addSource]);
    seq.flow = true;
    doc.set('sources', seq);
  }
  doc.set('updated', patch.updated);
  return assemble(doc.toString(FRONT_STYLE).trimEnd(), body, quotes, cur.slug);
}

export function readPage(slug: string): PageFile | null {
  if (!isPageRef(slug)) return null;
  const f = pageAbs(slug);
  if (!fs.existsSync(f)) return null;
  return parsePage(slug, fs.readFileSync(f, 'utf8'));
}

/** 不往里走的目录：工具的配置、回收站、依赖 */
export const KB_SKIP_DIRS = new Set(['.git', '.obsidian', 'node_modules', '.trash', '.claude']);
/** 一个文件夹里最多认这么多页 / 份资料。选错了文件夹（整个家目录）时不至于把机器扫一遍 */
export const KB_MAX_FILES = 3000;

function walk(dir: string, keep: (rel: string) => boolean, base = dir, out: string[] = []): string[] {
  let entries: fs.Dirent[];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (out.length >= KB_MAX_FILES) break;
    if (e.name.startsWith('.') || KB_SKIP_DIRS.has(e.name)) continue;
    const abs = path.join(dir, e.name);
    const rel = path.relative(base, abs).split(path.sep).join('/');
    if (e.isDirectory()) walk(abs, keep, base, out);
    else if (e.isFile() && keep(rel)) out.push(rel);
  }
  return out;
}

/** wiki/ 下的全部页面，子文件夹也算（别的工具建的 wiki 常按 concepts/、entities/ 分） */
export function listPageSlugs(): string[] {
  if (!fs.existsSync(kbPaths.wiki)) return [];
  return walk(kbPaths.wiki, (rel) => rel.endsWith('.md'))
    .map((rel) => rel.slice(0, -3))
    .filter(isPageRef)
    .sort();
}

export const SOURCE_EXT = new Set(['.md', '.markdown', '.txt']);

/**
 * 知识库里算资料的文件（相对根）：wiki/ 之外的文本文件，知识库自己的几个文件除外。
 * 模板建的知识库里就是 raw/ 下那些；你选的是一个原本就有笔记的文件夹时，原有的笔记原地算资料
 */
export function listSourceFiles(): string[] {
  const root = kbPaths.root;
  if (!fs.existsSync(root)) return [];
  return walk(root, (rel) => !rel.startsWith('wiki/')
    && SOURCE_EXT.has(path.extname(rel).toLowerCase())
    && !KB_META_FILES.has(path.basename(rel)));
}

/**
 * `[[…]]` 里写的目标 → 页面标识的写法。表格里的链接要把 `|` 转义成 `\|`（Obsidian 的写法），
 * 于是目标末尾挂着一个反斜杠；`.md` 后缀也去掉
 */
export function linkTarget(raw: string): string {
  return raw.trim().replace(/\\$/, '').trim().replace(/\.md$/i, '');
}

/** `[[slug]]` / `[[slug|显示名]]` 里的 slug。和 Obsidian 同一种写法 —— 用户哪天想换工具打开这个目录，链接照样通 */
export function extractLinks(body: string): string[] {
  const out = new Set<string>();
  for (const m of body.matchAll(/\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|[^\]]*)?\]\]/g)) {
    const s = linkTarget(m[1]!);
    if (s) out.add(s);
  }
  return [...out];
}

/**
 * `[[链接]]` 指的是哪一页。和 Obsidian 一样认：整个标识对得上 → 不分大小写对得上 → 只比文件名
 * （`[[TCP]]` 指 `concepts/TCP`）。都对不上是 null —— 那是一页还没建的页
 */
export function linkResolver(slugs: Iterable<string>): (target: string) => string | null {
  const exact = new Set<string>();
  const lower = new Map<string, string>();
  const base = new Map<string, string>();
  for (const s of slugs) {
    exact.add(s);
    if (!lower.has(s.toLowerCase())) lower.set(s.toLowerCase(), s);
    const b = s.slice(s.lastIndexOf('/') + 1).toLowerCase();
    if (!base.has(b)) base.set(b, s);
  }
  return (target) => {
    const t = target.trim().replace(/\.md$/i, '');
    if (exact.has(t)) return t;
    return lower.get(t.toLowerCase()) ?? base.get(t.slice(t.lastIndexOf('/') + 1).toLowerCase()) ?? null;
  };
}

/**
 * 一页指向哪些页：正文里的 `[[链接]]`，加上 frontmatter `sources` 里点名的页。
 *
 * 照 llm-wiki 自己建的库，概念页靠 `sources: [2026-05-19-jichi-mcp]` 指向 sources/ 下的资料页，正文里不再链一遍 ——
 * 只数正文的话，那些资料页全成了「没有页面链到它」（用户的笔记里 13 个孤页有 10 个是这么来的）。
 * 我们自己写的页 `sources` 里是原件路径（kb_raw.file），不是页：跳过，不然一份叫 `raw/TCP.md` 的原件会按文件名认成 TCP 那一页。
 * tags 之类的别的字段不算 —— 标签和页名撞上是常事，那不是链接
 */
export function pageTargets(row: Pick<KbPageRow, 'slug' | 'links' | 'sources'>, resolve: (t: string) => string | null, rawFiles: ReadonlySet<string>): string[] {
  const out = new Set<string>();
  for (const l of row.links) {
    const to = resolve(l);
    if (to && to !== row.slug) out.add(to);
  }
  for (const s of row.sources) {
    if (rawFiles.has(s)) continue;
    const to = resolve(s);
    if (to && to !== row.slug) out.add(to);
  }
  return [...out];
}

export interface KbPageRow {
  slug: string;
  title: string;
  category: string | null;
  summary: string | null;
  visibility: Visibility;
  sources: string[];
  links: string[];
  sha256: string;
  updatedAt: string;
}

export function pageRows(db: Db): KbPageRow[] {
  return (db.prepare('SELECT * FROM kb_pages ORDER BY category, title').all() as any[]).map((r) => ({
    slug: r.slug,
    title: r.title,
    category: r.category,
    summary: r.summary,
    visibility: r.visibility,
    sources: JSON.parse(r.sources) as string[],
    links: JSON.parse(r.links) as string[],
    sha256: r.sha256,
    updatedAt: r.updated_at,
  }));
}

export interface KbRawRow {
  id: string;
  file: string;
  name: string;
  sha256: string;
  bytes: number;
  visibility: Visibility;
  addedAt: string;
  ingestedAt: string | null;
}

export function rawRows(db: Db): KbRawRow[] {
  return (db.prepare('SELECT * FROM kb_raw ORDER BY added_at DESC, file').all() as any[]).map(rawOf);
}

export function rawOf(r: any): KbRawRow {
  return {
    id: r.id, file: r.file, name: r.name, sha256: r.sha256, bytes: r.bytes,
    visibility: r.visibility, addedAt: r.added_at, ingestedAt: r.ingested_at,
  };
}

/**
 * 一页的有效敏感级：frontmatter 写的和它所有原件当前的敏感级里取最高。
 *
 * 只往上不往下：原件后来被标成 nda，从它整理出来的页面跟着升；
 * 原件被改成 public 却不跟着降 —— 页面在修改时可能并进了别的私有页面的内容，
 * 降级得由人对着那一页自己判断
 */
export function effectiveVisibility(db: Db, front: PageFront): Visibility {
  const rawVis = front.sources.map((s) => {
    const r = db.prepare('SELECT visibility FROM kb_raw WHERE file = ?').get(s) as { visibility: Visibility } | undefined;
    return r?.visibility;
  });
  return maxVis(front.visibility, ...rawVis);
}

export function upsertPageRow(db: Db, p: PageFile, visibility: Visibility, updatedAt: string): void {
  db.prepare(
    `INSERT INTO kb_pages (slug, title, category, summary, visibility, sources, links, sha256, updated_at)
     VALUES (@slug, @title, @category, @summary, @visibility, @sources, @links, @sha, @updated)
     ON CONFLICT(slug) DO UPDATE SET title=@title, category=@category, summary=@summary,
       visibility=@visibility, sources=@sources, links=@links, sha256=@sha, updated_at=@updated`,
  ).run({
    slug: p.slug,
    title: p.front.title,
    category: p.front.category,
    summary: p.front.summary,
    visibility,
    sources: JSON.stringify(p.front.sources),
    links: JSON.stringify(extractLinks(p.body)),
    sha: p.sha256,
    updated: updatedAt,
  });
}

export interface SyncResult {
  pages: number;
  raws: number;
  /** 文件在外面被删掉、索引里跟着去掉的 */
  removed: string[];
}

/** 原地读的资料多大以内才收。上传那条路的上限是同一个（ingest.ts 的 MAX_BYTES） */
const MAX_SOURCE_BYTES = 2 * 1024 * 1024;

/**
 * 让索引跟上文件。
 *
 * 资料里出现了库里没记过的文件（你直接拷进去的、在别的工具里写的）也收下，按 private 记 ——
 * 我们无从知道它能不能外传。文件没了的原件把索引行去掉，提案里的指针随外键置空
 */
export function syncKb(db: Db): SyncResult {
  const removed: string[] = [];
  const n = (t: string): number => (db.prepare(`SELECT COUNT(*) n FROM ${t}`).get() as { n: number }).n;
  // 文件夹不在（外接盘没插、被改名）时一行都不动：照常同步会把索引当成「文件全被删了」清空，
  // 你标过的敏感级、提案指着的原件都跟着没了 —— 而文件其实好好的
  if (!fs.existsSync(kbPaths.root)) return { pages: n('kb_pages'), raws: n('kb_raw'), removed };
  const slugs = new Set(listPageSlugs());
  const tx = db.transaction(() => {
    // 原件先跟上：页面的有效敏感级要读原件的
    const known = new Map(
      (db.prepare('SELECT id, file FROM kb_raw').all() as { id: string; file: string }[]).map((r) => [r.file, r.id]),
    );
    const onDisk = new Set<string>();
    const sizes = new Map(
      (db.prepare('SELECT file, bytes FROM kb_raw').all() as { file: string; bytes: number }[]).map((r) => [r.file, r.bytes]),
    );
    for (const rel of listSourceFiles()) {
      const abs = path.join(kbPaths.root, rel);
      let size: number;
      try { size = fs.statSync(abs).size; } catch { continue; }
      onDisk.add(rel);
      if (known.has(rel)) {
        // 你原地改过的笔记（选的是自己的笔记文件夹时常有）：大小变了就重算 hash，同内容去重才不会认错
        if (sizes.get(rel) !== size) {
          const hash = sha256(fs.readFileSync(abs));
          const clash = db.prepare('SELECT id FROM kb_raw WHERE sha256 = ? AND file <> ?').get(hash, rel);
          if (!clash) db.prepare('UPDATE kb_raw SET sha256 = ?, bytes = ? WHERE file = ?').run(hash, size, rel);
        }
        continue;
      }
      if (size > MAX_SOURCE_BYTES) continue;
      const buf = fs.readFileSync(abs);
      if (buf.includes(0)) continue;
      const hash = sha256(buf);
      const dup = db.prepare('SELECT id FROM kb_raw WHERE sha256 = ?').get(hash);
      if (dup) continue;   // 同内容换了个名字拷进来：已有一份，不再记第二份
      db.prepare('INSERT INTO kb_raw (id, file, name, sha256, bytes) VALUES (?,?,?,?,?)')
        .run(newId('raw_'), rel, rel.startsWith('raw/') ? rel.slice(4) : rel, hash, buf.length);
    }
    for (const [file] of known) {
      if (!onDisk.has(file)) {
        db.prepare('DELETE FROM kb_raw WHERE file = ?').run(file);
        removed.push(file);
      }
    }

    const indexed = new Map(
      (db.prepare('SELECT slug, sha256 FROM kb_pages').all() as { slug: string; sha256: string }[]).map((r) => [r.slug, r.sha256]),
    );
    for (const slug of slugs) {
      const p = readPage(slug);
      if (!p) continue;
      if (indexed.get(slug) === p.sha256) continue;
      const mtime = fs.statSync(pageAbs(slug)).mtime.toISOString();
      upsertPageRow(db, p, effectiveVisibility(db, p.front), p.front.updated ?? mtime);
    }
    for (const [slug] of indexed) {
      if (!slugs.has(slug)) {
        db.prepare('DELETE FROM kb_pages WHERE slug = ?').run(slug);
        removed.push(`wiki/${slug}.md`);
      }
    }
  });
  tx();
  return { pages: n('kb_pages'), raws: n('kb_raw'), removed };
}

/**
 * 总目录。按分类分组，一页一行：链接 + 一句话。
 *
 * 由程序算，不让模型写（见 layout.ts 文件头）。分类顺序跟着规则文件里的分类表走，
 * 表里没有的分类排在后面 —— 那是有人手改过 frontmatter，照样列出来，不吞
 */
export function buildIndex(rows: { slug: string; title: string; category: string | null; summary: string | null }[], categories: string[]): string {
  if (rows.length === 0) return '# 知识库目录\n\n（还没有页面）\n';
  const groups = new Map<string, typeof rows>();
  for (const r of rows) {
    const c = r.category ?? '未分类';
    groups.set(c, [...(groups.get(c) ?? []), r]);
  }
  const order = [...categories.filter((c) => groups.has(c)), ...[...groups.keys()].filter((c) => !categories.includes(c)).sort()];
  const out = ['# 知识库目录', '', `共 ${rows.length} 页。这份目录由程序按每页的标题和摘要生成，改了也会被下一次整理覆盖。`, ''];
  for (const c of order) {
    out.push(`## ${c}`, '');
    for (const r of [...groups.get(c)!].sort((a, b) => a.title.localeCompare(b.title, 'zh'))) {
      out.push(`- [[${r.slug}|${r.title}]]${r.summary ? ` —— ${oneLine(r.summary)}` : ''}`);
    }
    out.push('');
  }
  return out.join('\n');
}

/**
 * 日志条目。前缀固定成 `## [日期] 动作 | 标题` —— Karpathy 原文的建议：
 * 前缀一致，`grep "^## \[" log.md | tail -5` 就能看最近五条
 */
export function logEntry(day: string, action: string, title: string, lines: string[]): string {
  return [`## [${day}] ${action} | ${oneLine(title)}`, '', ...lines.map((l) => `- ${oneLine(l)}`), '', ''].join('\n');
}

export function readLog(): string {
  return fs.existsSync(kbPaths.log) ? fs.readFileSync(kbPaths.log, 'utf8') : '# 知识库日志\n\n';
}

const LOG_HEAD = /^## \[(\d{4}-\d{2}-\d{2})\]/;

/**
 * 这份日志是不是新的写在最上面。我们自己的往末尾追加（Karpathy 原文的写法）；
 * 照 llm-wiki 自己建的库常反过来 —— 用户的笔记就是，规则里写着「新条目写在文件顶部」。
 * 按相邻两条的日期是升还是降来数、哪边多算哪边：中间有几条放错了地方，也不至于整份认反
 */
export function logNewestFirst(text: string): boolean {
  const days = text.split('\n').map((l) => LOG_HEAD.exec(l)?.[1]).filter((d): d is string => !!d);
  let up = 0;
  let down = 0;
  for (let i = 1; i < days.length; i++) {
    if (days[i]! > days[i - 1]!) up++;
    else if (days[i]! < days[i - 1]!) down++;
  }
  return down > up;
}

/** 写一条日志：照这份日志自己的顺序放 —— 新的在最上面就插在第一条之前，不然追加在末尾 */
export function withLogEntry(text: string, entry: string): string {
  if (logNewestFirst(text)) {
    // 只认行首的条目：表头里常有一句「条目格式：`## [YYYY-MM-DD] …`」，插到它前面会把表头劈开
    const m = /^## \[\d{4}-\d{2}-\d{2}\]/m.exec(text);
    if (m) return text.slice(0, m.index) + entry + text.slice(m.index);
  }
  return text + entry;
}

/**
 * 最近几条日志的标题行，给概览页用。按标题里的日期取新的；同一天的几条照这份日志自己的顺序。
 * 以前直接取文件末尾几条 —— 新的写在最上面的日志里，那是最早的几条
 */
export function recentLog(n = 8): string[] {
  const text = readLog();
  const newestFirst = logNewestFirst(text);
  return text
    .split('\n')
    .filter((l) => l.startsWith('## ['))
    .map((l, i) => ({ l, i, d: LOG_HEAD.exec(l)?.[1] ?? '' }))
    .sort((a, b) => (a.d !== b.d ? (a.d < b.d ? 1 : -1) : newestFirst ? a.i - b.i : b.i - a.i))
    .slice(0, n)
    .map((x) => x.l.slice(3));
}

export interface KbAsset {
  mime: string;
  base64: string;
}

const ASSET_MIME: Record<string, string> = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.svg': 'image/svg+xml', '.bmp': 'image/bmp', '.tif': 'image/tiff', '.tiff': 'image/tiff', '.heic': 'image/heic',
};
const MAX_ASSET_BYTES = 10 * 1024 * 1024;

/**
 * 知识库里的一张图片（资料、页面里写的本地图片），给外壳画。
 *
 * 外壳没有「读任意本地文件」的通道，这里也不开一个：只给知识库文件夹里的、扩展名是图片的、
 * 解析软链接之后仍在文件夹里的那一个文件（笔记里一个 `../../etc/…` 或指出去的软链接拿不到东西）。
 * 拿不到就是 null，界面上显示图片的说明文字
 */
export function readKbAsset(rel: string): KbAsset | null {
  if (!isSafeRel(rel)) return null;
  const mime = ASSET_MIME[path.extname(rel).toLowerCase()];
  if (!mime) return null;
  const root = kbPaths.root;
  try {
    const realRoot = fs.realpathSync(root);
    const real = fs.realpathSync(path.join(root, rel));
    if (!real.startsWith(realRoot + path.sep)) return null;
    const st = fs.statSync(real);
    if (!st.isFile() || st.size > MAX_ASSET_BYTES) return null;
    return { mime, base64: fs.readFileSync(real).toString('base64') };
  } catch {
    return null;
  }
}
