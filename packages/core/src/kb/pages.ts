import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { VIS_RANK, type Visibility } from '@assit/contract';
import type { Db } from '../db/index.js';
import { newId, sha256 } from '../util/hash.js';
import { kbPaths, pageAbs, SLUG_RE } from './layout.js';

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
 * 这样每一句被写进 wiki 的话都能顺着这一节找回 raw/ 里的原文。
 */

export interface PageFront {
  title: string;
  category: string | null;
  summary: string | null;
  visibility: Visibility;
  /** 相对 kb/ 的原件路径 */
  sources: string[];
  updated: string | null;
}

export interface SourceQuote {
  text: string;
  /** 相对 kb/ 的原件路径（raw/…） */
  raw: string;
}

export interface PageFile {
  slug: string;
  front: PageFront;
  /** 正文，不含 frontmatter，也不含「出处」一节 */
  body: string;
  quotes: SourceQuote[];
  sha256: string;
  text: string;
}

export const SOURCES_HEADING = '## 出处';

const VIS: Visibility[] = ['public', 'private', 'nda'];

export function maxVis(...vs: (Visibility | null | undefined)[]): Visibility {
  return vs.reduce<Visibility>((acc, v) => (v && VIS_RANK[v] > VIS_RANK[acc] ? v : acc), 'public');
}

function splitFront(text: string): { raw: Record<string, unknown>; rest: string } {
  if (!text.startsWith('---')) return { raw: {}, rest: text };
  const end = text.indexOf('\n---', 3);
  if (end < 0) return { raw: {}, rest: text };
  let raw: unknown = {};
  try {
    raw = YAML.parse(text.slice(3, end)) ?? {};
  } catch {
    // frontmatter 坏了不该让整页读不进来 —— 正文照样是正文
    raw = {};
  }
  const after = text.slice(end + 4).replace(/^\r?\n/, '');
  return { raw: (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>, rest: after };
}

const QUOTE_LINE = /^- 「(.*)」 —— \[([^\]]*)\]\(\.\.\/(raw\/[^)]+)\)\s*$/;

/** 把正文末尾的「出处」一节拆出来。认不出的行留在正文里，不吞 */
export function splitSources(rest: string): { body: string; quotes: SourceQuote[] } {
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
    if (m) quotes.push({ text: m[1]!, raw: m[3]! });
    else if (l.trim()) leftover.push(l);
  }
  const body = [...lines.slice(0, at), ...leftover].join('\n').trimEnd();
  return { body, quotes };
}

export function parsePage(slug: string, text: string): PageFile {
  const { raw, rest } = splitFront(text);
  const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
  const list = (v: unknown): string[] =>
    Array.isArray(v) ? v.map((x) => String(x).trim()).filter(Boolean) : [];
  const vis = str(raw['visibility']);
  const { body, quotes } = splitSources(rest.replace(/^(\r?\n)+/, ''));
  const firstHeading = /^#\s+(.+)$/m.exec(body)?.[1]?.trim() ?? null;
  return {
    slug,
    front: {
      title: str(raw['title']) ?? firstHeading ?? slug,
      category: str(raw['category']),
      summary: str(raw['summary']),
      // 没写就按 private：一页从哪来不知道的时候，不能当它可以外传
      visibility: vis && (VIS as string[]).includes(vis) ? (vis as Visibility) : 'private',
      sources: list(raw['sources']),
      updated: str(raw['updated']) ?? (raw['updated'] instanceof Date ? (raw['updated'] as Date).toISOString().slice(0, 10) : null),
    },
    body,
    quotes,
    sha256: sha256(text),
    text,
  };
}

/** 引用里的换行压成空格：一条引用占一行，「出处」一节才读得回来 */
function oneLine(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

export function serializePage(front: PageFront, body: string, quotes: SourceQuote[]): string {
  const fm = YAML.stringify(
    {
      title: front.title,
      category: front.category,
      summary: front.summary,
      visibility: front.visibility,
      sources: front.sources,
      updated: front.updated,
    },
    { lineWidth: 0 },
  ).trimEnd();
  const parts = [`---\n${fm}\n---\n`, body.trim(), ''];
  if (quotes.length > 0) {
    parts.push(SOURCES_HEADING, '');
    for (const q of quotes) {
      parts.push(`- 「${oneLine(q.text)}」 —— [${path.basename(q.raw)}](../${q.raw})`);
    }
    parts.push('');
  }
  return parts.join('\n');
}

export function readPage(slug: string): PageFile | null {
  if (!SLUG_RE.test(slug)) return null;
  const f = pageAbs(slug);
  if (!fs.existsSync(f)) return null;
  return parsePage(slug, fs.readFileSync(f, 'utf8'));
}

export function listPageSlugs(): string[] {
  if (!fs.existsSync(kbPaths.wiki)) return [];
  return fs
    .readdirSync(kbPaths.wiki)
    .filter((f) => f.endsWith('.md') && !f.startsWith('.'))
    .map((f) => f.slice(0, -3))
    .filter((s) => SLUG_RE.test(s))
    .sort();
}

/** `[[slug]]` / `[[slug|显示名]]` 里的 slug。和 Obsidian 同一种写法 —— 用户哪天想换工具打开这个目录，链接照样通 */
export function extractLinks(body: string): string[] {
  const out = new Set<string>();
  for (const m of body.matchAll(/\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|[^\]]*)?\]\]/g)) {
    const s = m[1]!.trim();
    if (s) out.add(s);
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

/**
 * 让索引跟上文件。
 *
 * raw/ 里出现了库里没记过的文件（你直接拷进去的）也收下，按 private 记 ——
 * 我们无从知道它能不能外传。文件没了的原件把索引行去掉，提案里的指针随外键置空
 */
export function syncKb(db: Db): SyncResult {
  const removed: string[] = [];
  const slugs = new Set(listPageSlugs());
  const tx = db.transaction(() => {
    // 原件先跟上：页面的有效敏感级要读原件的
    const known = new Map(
      (db.prepare('SELECT id, file FROM kb_raw').all() as { id: string; file: string }[]).map((r) => [r.file, r.id]),
    );
    const onDisk = new Set<string>();
    if (fs.existsSync(kbPaths.raw)) {
      for (const f of fs.readdirSync(kbPaths.raw)) {
        if (f.startsWith('.')) continue;
        const abs = path.join(kbPaths.raw, f);
        if (!fs.statSync(abs).isFile()) continue;
        const rel = `raw/${f}`;
        onDisk.add(rel);
        if (known.has(rel)) continue;
        const buf = fs.readFileSync(abs);
        const hash = sha256(buf);
        const dup = db.prepare('SELECT id FROM kb_raw WHERE sha256 = ?').get(hash);
        if (dup) continue;   // 同内容换了个名字拷进来：已有一份，不再记第二份
        db.prepare('INSERT INTO kb_raw (id, file, name, sha256, bytes) VALUES (?,?,?,?,?)')
          .run(newId('raw_'), rel, f, hash, buf.length);
      }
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
  const n = (t: string): number => (db.prepare(`SELECT COUNT(*) n FROM ${t}`).get() as { n: number }).n;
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

/** 最近几条日志的标题行，给概览页用 */
export function recentLog(n = 8): string[] {
  return readLog()
    .split('\n')
    .filter((l) => l.startsWith('## ['))
    .slice(-n)
    .reverse()
    .map((l) => l.slice(3));
}
