import fs from 'node:fs';
import path from 'node:path';
import type { Visibility } from '@assit/contract';
import type { Db } from '../db/index.js';
import { syncPractice } from '../drill/cards.js';
import { bankNorms, effectiveCards, effectiveNotes } from '../drill/sources.js';
import type { QuestionKind } from '../drill/syllabus.js';
import { kbFolderInfo, type KbFolderInfo } from '../kb/folder.js';
import { categoriesFrom, kbExists, readRules } from '../kb/layout.js';
import {
  KB_MAX_FILES, linkResolver, pageRows, pageTargets, rawRows, readPage, readRawText, recentLog, syncKb, type KbPageRow, type KbRawRow,
} from '../kb/pages.js';
import { renderBlocks, stripFrontmatter, type KbBlock } from '../kb/render.js';
import { buildKbTree, KB_META_ORDER, metaFiles, scanKbFolder, type KbTreeRow } from '../kb/tree.js';
import { kbPaths } from '../kb/layout.js';

/**
 * 知识库面板要的几张视图（DESIGN §9.7）。全是读：知识库是你在本地自己维护的，App 只看、只按它出题。
 *
 * 放在 usecases 是因为它们横跨好几张表 —— 页面索引、资料、题库、复习表、面经 ——
 * 外壳不该知道这些 SQL。每张视图读之前先 `syncKb`：你在外面改了一页，打开面板就该看到
 */

export interface KbOverview {
  /** 有没有知识库可读（选过文件夹、文件夹在）。没有时面板只显示「选择文件夹」 */
  ready: boolean;
  /** 用的是哪个文件夹 */
  folder: KbFolderInfo;
  /** 资料或页面多到没扫完（一次最多认 KB_MAX_FILES 份） */
  truncated: boolean;
  /** 右边的文件树（先序摊平，见 kb/tree.ts） */
  tree: KbTreeRow[];
  categories: string[];
  pages: KbPageRow[];
  raws: KbRawRow[];
  /** log.md 最近几条的标题行 */
  recentLog: string[];
  /** 笔记里写好、还没收进题库的题（不出题的文件夹不算）。每日一组题库挑不够时从这里补 */
  cards: { concept: number; algorithm: number };
}

/** 一份笔记在练习那一侧的样子：归哪一块、参不参与出题、里面写好的题还有哪些没收 */
export interface KbNotePractice {
  file: string;
  topic: string;
  kind: QuestionKind;
  /** 所在的文件夹在「题源」里设成了不出题 */
  excluded: boolean;
  /** 笔记里写好、还没收进题库的题 */
  cards: { question: string; kind: QuestionKind; line: number }[];
}

function notePractice(db: Db, file: string): KbNotePractice | null {
  const notes = effectiveNotes(db);
  const n = notes.find((x) => x.file === file);
  if (!n) return null;
  const bank = bankNorms(db);
  const seen = new Set<string>();
  const cards = effectiveCards(db, notes).filter((c) => c.file === file && !bank.has(c.norm) && !seen.has(c.norm) && seen.add(c.norm));
  return {
    file,
    topic: n.topic,
    kind: n.algo ? 'algorithm' : 'concept',
    excluded: n.excluded,
    cards: cards.map((c) => ({ question: c.question, kind: c.kind, line: c.line })),
  };
}

function noteQuestions(db: Db, file: string, now: Date): KbPageQuestion[] {
  const iso = now.toISOString();
  return (db.prepare(
    `SELECT q.id, q.content, q.kind, r.repetitions, r.last_grade, r.next_review_at
       FROM questions q JOIN reviews r ON r.question_id = q.id WHERE q.kb_file = ? ORDER BY q.collected_at`,
  ).all(file) as any[]).map((q) => ({
    id: q.id, content: q.content, kind: q.kind, due: q.next_review_at <= iso,
    repetitions: q.repetitions, lastGrade: q.last_grade, nextReviewAt: q.next_review_at,
  }));
}

export function overview(db: Db): KbOverview {
  const folder = kbFolderInfo();
  const ready = !folder.missing && kbExists();
  const sync = ready ? syncKb(db) : null;
  if (ready) syncPractice(db);
  const pages = ready ? pageRows(db) : [];
  const raws = ready ? rawRows(db) : [];
  const bank = bankNorms(db);
  const fresh = ready ? effectiveCards(db).filter((c) => !bank.has(c.norm)) : [];
  return {
    ready,
    folder,
    truncated: Boolean(sync && (sync.pages >= KB_MAX_FILES || sync.raws >= KB_MAX_FILES)),
    tree: ready ? buildKbTree(pages, raws, metaFiles(), scanKbFolder()) : [],
    categories: categoriesFrom(readRules()),
    pages,
    raws,
    recentLog: ready ? recentLog() : [],
    cards: { concept: fresh.filter((c) => c.kind === 'concept').length, algorithm: fresh.filter((c) => c.kind === 'algorithm').length },
  };
}

export interface KbPageQuestion {
  id: string;
  content: string;
  kind: string;
  due: boolean;
  repetitions: number;
  lastGrade: number | null;
  nextReviewAt: string;
}

export interface KbPageView {
  slug: string;
  title: string;
  category: string | null;
  summary: string | null;
  visibility: Visibility;
  updated: string | null;
  blocks: KbBlock[];
  sources: { file: string; name: string; rawId: string | null; quotes: string[] }[];
  backlinks: { slug: string; title: string }[];
  /** 这一页出过的题，带复习状态 —— 复习记录只有一份，在 reviews 里 */
  questions: KbPageQuestion[];
  /** 面经里问过这一块的（按标题命中）。只给题面和你当时的自评 */
  interview: { session: string; question: string; verdict: string | null }[];
  /** 练习那一侧：归哪一块、页面里写好还没收的题 */
  practice: KbNotePractice | null;
}

export function page(db: Db, slug: string, now = new Date()): KbPageView {
  syncPractice(db);
  const p = readPage(slug);
  if (!p) throw new Error('这一页还没有。');
  const rows = pageRows(db);
  const row = rows.find((r) => r.slug === slug);
  const titles = new Map(rows.map((r) => [r.slug, r.title]));
  const resolve = linkResolver(titles.keys());
  const raws = new Map(rawRows(db).map((r) => [r.file, r]));
  const rawFiles = new Set(raws.keys());
  const questions = noteQuestions(db, `wiki/${slug}.md`, now);
  const title = p.front.title;
  const interview = [...title].length >= 2
    ? (db.prepare(
      `SELECT s.label session, t.question, t.verdict FROM interview_turns t JOIN interview_sessions s ON s.id = t.session_id
        WHERE instr(lower(t.question), lower(?)) > 0 ORDER BY t.created_at DESC LIMIT 10`,
    ).all(title) as { session: string; question: string; verdict: string | null }[])
    : [];
  const sourceFiles = [...new Set([...p.front.sources, ...p.quotes.map((q) => q.raw)])];
  return {
    slug,
    title,
    category: p.front.category,
    summary: p.front.summary,
    visibility: row?.visibility ?? p.front.visibility,
    updated: p.front.updated,
    blocks: renderBlocks(p.body, (s) => titles.get(s) ?? null, { resolve, slug }),
    sources: sourceFiles.map((f) => ({
      file: f,
      name: raws.get(f)?.name ?? f.replace(/^raw\//, ''),
      rawId: raws.get(f)?.id ?? null,
      quotes: p.quotes.filter((q) => q.raw === f).map((q) => q.text),
    })),
    // frontmatter `sources` 里点名这一页的也算链到它（llm-wiki 的概念页这样指资料页）
    backlinks: rows.filter((r) => pageTargets(r, resolve, rawFiles).includes(slug)).map((r) => ({ slug: r.slug, title: r.title })),
    questions,
    interview,
    practice: notePractice(db, `wiki/${slug}.md`),
  };
}

export interface KbRawView {
  raw: KbRawRow;
  /** 原件正文。太长的截掉尾巴，界面上说明 */
  text: string;
  /**
   * Markdown 资料的预览（.md / .markdown），纯文本是 null。frontmatter 不画；图片、链接按这份资料自己所在的目录解析。
   * 原文照旧给 —— 页面里的出处引的是原文一字不差的句子，核对时要看的是它
   */
  blocks: KbBlock[] | null;
  truncated: boolean;
  /** 出处里写着这份资料的页面 */
  pages: { slug: string; title: string }[];
  /** 按这份资料出过的题，带复习状态 */
  questions: KbPageQuestion[];
  practice: KbNotePractice | null;
}

const MAX_RAW_VIEW = 100_000;

export function raw(db: Db, rawId: string, now = new Date()): KbRawView {
  syncPractice(db);
  const { raw: r, text } = readRawText(db, rawId);
  const shown = text.length > MAX_RAW_VIEW ? text.slice(0, MAX_RAW_VIEW) : text;
  const rows = pageRows(db);
  const titles = new Map(rows.map((p) => [p.slug, p.title]));
  const md = /\.(md|markdown)$/i.test(r.file);
  return {
    raw: r,
    text: shown,
    blocks: md
      ? renderBlocks(stripFrontmatter(shown), (s) => titles.get(s) ?? null, { resolve: linkResolver(titles.keys()), dir: path.posix.dirname(r.file) })
      : null,
    truncated: text.length > MAX_RAW_VIEW,
    pages: rows.filter((p) => p.sources.includes(r.file)).map((p) => ({ slug: p.slug, title: p.title })),
    questions: noteQuestions(db, r.file, now),
    practice: notePractice(db, r.file),
  };
}


export interface KbMetaView {
  name: string;
  text: string;
  blocks: KbBlock[];
}

/**
 * 根上那几个知识库自己的文件（规则、目录、日志），只读。名字只认这几个 ——
 * 文件树上点得到，外壳照旧拿不到别的路径
 */
export function metaFile(db: Db, name: string): KbMetaView {
  if (!(KB_META_ORDER as readonly string[]).includes(name)) throw new Error('只能打开知识库的规则、目录和日志文件。');
  const file = path.join(kbPaths.root, name);
  if (!fs.existsSync(file)) throw new Error(`「${name}」不在了。`);
  const text = fs.readFileSync(file, 'utf8').slice(0, MAX_RAW_VIEW);
  const titles = new Map(pageRows(db).map((p) => [p.slug, p.title]));
  return {
    name,
    text,
    blocks: renderBlocks(stripFrontmatter(text), (s) => titles.get(s) ?? null, { resolve: linkResolver(titles.keys()), dir: '' }),
  };
}
