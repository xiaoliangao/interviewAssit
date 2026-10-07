import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import type { Db } from '../db/index.js';
import { isSafeRel, kbExists, kbPaths } from '../kb/layout.js';
import { syncKb } from '../kb/pages.js';
import { normalizeContent } from './index.js';
import { classifyNote } from './topics.js';
import { splitInterviewBlock } from './vault.js';

/**
 * 知识库里已经写成题的地方（DESIGN §9.7「从知识库出题」）。
 *
 * 用户的知识库是他自己维护的文件夹，长什么样都有。但一份准备面试的笔记，十有八九已经把题写出来了，
 * 只是写法不同 —— 对着用户 817 篇笔记数过（2026-10-07）：
 *
 *   - 问句标题：`### MySQL 存储引擎架构了解吗？`，底下那一节就是答案。JavaGuide、小林 coding、课程讲义都这么写，
 *     一份笔记里 1965 个候选，过了下面的筛子留 1897 个
 *   - `> **面试**：「问」→ 答`：llm-wiki 页面里那种，答案跟在后面（解析见 drill/vault.ts）
 *   - 力扣题目链接：`[222. 完全二叉树的节点个数](https://leetcode.cn/problems/…)`，labuladong 每篇开头一张表，209 道
 *   - 问答对 `Q:` / `A:`、`问：` / `答：`，Obsidian 间隔重复插件的 `问题::答案`
 *
 * 这些**不经模型**就能变成题，答案还是原文 —— 比让模型读一遍再出题可靠，也不花钱。
 * 所以出题分两步：先用这些现成的，现成的不够、或者一份笔记一道题都没写，才请模型出（drill/daily.ts）。
 *
 * 认出来的题只是候选，存在 `kb_cards`（可重建的索引）；挑进今日一组、或者在「题源」里收下才写进题库。
 * **只读知识库文件夹，不往里写**（知识库是用户自己维护的）
 */

/** 解析规则的版本。改了下面任何一条判据就加一，下次同步整份重算 */
export const CARD_VER = 2;

export type CardVia = 'marker' | 'heading' | 'qa' | 'card' | 'leetcode';

export interface CardDraft {
  line: number;
  via: CardVia;
  question: string;
  answer: string | null;
  url: string | null;
  section: string | null;
}

const MAX_ANSWER = 2000;

/** 标题里的装饰：星标之类的表情、行内标记；问题标题再去掉编号（1. / 一、/ Q3：/ 第 2 题） */
function cleanHeading(h: string, keepNumber = false): string {
  // 转义过的标记字符是字面量（`count(\*)`）：先换成占位，去完标记再换回来
  const ESC = ['\uE000', '\uE001', '\uE002', '\uE003'];
  const t = h
    .replace(/\\([`*_~])/g, (_, c: string) => ESC['`*_~'.indexOf(c)]!)
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[`*_~]/g, '')
    .replace(/[\p{Extended_Pictographic}️]/gu, '')
    .replace(/[\uE000-\uE003]/g, (c) => '`*_~'[ESC.indexOf(c)]!);
  return (keepNumber ? t : t.replace(/^\s*((Q|问)\s*\d*\s*[:：.、]|\d+(\.\d+)*[.、)）]?\s+|[一二三四五六七八九十]+[、.．]\s*|第[一二三四五六七八九十\d]+[题问][：:.、]?\s*)/i, ''))
    .replace(/\s+/g, ' ')
    .trim();
}

/** 像一道题的标题：问号结尾，或者以疑问的说法开头 */
const ASKS = /^(为什么|为何|如何|怎么|怎样|什么是|什么叫|何为|说说|讲讲|谈谈|聊聊|简述|介绍一下|解释一下|对比一下|what\b|why\b|how\b|when\b|which\b)/i;
/**
 * 离开上下文就读不懂的：「这个算法的时间复杂度是多少？」「它们有什么区别？」。
 * 收进题库之后单独出现，没人知道「这个」是哪个 —— 不收
 */
const NEEDS_CONTEXT = /^(这|那|它|其|该|此|上述|以上|以下|下面|上面|前者|后者)|这些|这个|那个|这种|这类|这样|本文|本节|本章|如上|如下|前面|后面|它们/;

function visibleLen(s: string): number {
  // 一个汉字算一个；英文按词算，三个词抵六个字
  const cjk = (s.match(/[㐀-鿿]/g) ?? []).length;
  const latinWords = s.replace(/[㐀-鿿]/g, ' ').split(/\s+/).filter((w) => /[a-z0-9]/i.test(w)).length;
  return cjk + latinWords * 2;
}

function trimAnswer(s: string): string | null {
  const t = s.replace(/\n{3,}/g, '\n\n').trim();
  if (!t) return null;
  return t.length > MAX_ANSWER ? `${t.slice(0, MAX_ANSWER).trimEnd()}…` : t;
}

/** 标签的几种写法：`tags: [a, b]`、`tag:` 列表（VuePress / JavaGuide）、`tags: a, b` 一行 */
function tagList(v: unknown): string[] {
  const list = Array.isArray(v) ? v.map(String) : typeof v === 'string' ? v.split(/[,，\s]+/) : [];
  return list.map((t) => t.trim().replace(/^#/, '')).filter(Boolean);
}

/** frontmatter：标题、分类、标签。坏了当没有 —— 正文里的题照样是题 */
function front(text: string): { body: string; offset: number; title: string | null; category: string | null; tags: string[] } {
  const empty = { body: text, offset: 0, title: null, category: null, tags: [] as string[] };
  if (!text.startsWith('---')) return empty;
  const end = text.indexOf('\n---', 3);
  if (end < 0) return empty;
  const after = text.indexOf('\n', end + 4);
  const body = after < 0 ? '' : text.slice(after + 1);
  const offset = text.slice(0, text.length - body.length).split('\n').length - 1;
  let raw: unknown;
  try { raw = YAML.parse(text.slice(3, end)); } catch { return { ...empty, body, offset }; }
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
  return {
    body,
    offset,
    title: str(o['title']),
    category: str(o['category']),
    tags: tagList(o['tags'] ?? o['tag']),
  };
}

const LEETCODE = /\[\s*(\d{1,4})\s*[.、]\s*([^\]]+?)\s*\]\((https?:\/\/leetcode\.(?:cn|com)\/problems\/[a-z0-9-]+)\/?\)/g;
/** 一题一个文件的题解：文件名或标题是「704. 二分查找」「lc-704-二分查找」 */
const SOLUTION_TITLE = /^(?:lc|leetcode|力扣)?\s*[-_ ]?\s*(\d{1,4})\s*[.、\-_ ]\s*(\S.{0,40})$/i;

/**
 * 从一份笔记里认题。纯函数，不碰数据库，不连模型。
 * `algo` 是这份笔记被认成算法笔记（drill/topics.ts）—— 一题一个文件的题解只在算法笔记里认
 */
export function extractCards(rel: string, text: string, opts: { title?: string; algo?: boolean } = {}): CardDraft[] {
  const f = front(text);
  const lines = f.body.split('\n');
  const out: CardDraft[] = [];
  const seen = new Set<string>();
  const add = (c: CardDraft): void => {
    const n = normalizeContent(c.question);
    if (n.length < 4 || seen.has(n)) return;
    seen.add(n);
    out.push(c);
  };

  // 代码块里的东西一概不认（`std::vector`、注释里的「为什么」）
  const code: boolean[] = [];
  let fence = false;
  for (const l of lines) {
    if (/^\s*(```|~~~)/.test(l)) { code.push(true); fence = !fence; continue; }
    code.push(fence);
  }

  // ── 标题：问句标题的答案是它底下那一节（到下一个同级或更高级的标题为止）──
  const heads: { i: number; lv: number; text: string }[] = [];
  lines.forEach((l, i) => {
    if (code[i]) return;
    const m = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(l);
    if (m) heads.push({ i, lv: m[1]!.length, text: cleanHeading(m[2]!) });
  });
  const docTitle = opts.title ?? f.title ?? heads.find((h) => h.lv === 1)?.text ?? null;
  heads.forEach((h, k) => {
    const q = h.text;
    // 不带问号、只是疑问词开头的，带着破折号或冒号副标题的是文章标题（「什么是 MCP——工具集成走向标准化」）
    if (!(/[？?]$/.test(q) || (ASKS.test(q) && !/——|—|：|:|\|/.test(q)))) return;
    // 「什么是 AQS？」算五个：再短就是「为什么？」「怎么办？」这种小节里的设问
    if (visibleLen(q) < 5 || NEEDS_CONTEXT.test(q)) return;
    let end = lines.length;
    for (let j = k + 1; j < heads.length; j++) if (heads[j]!.lv <= h.lv) { end = heads[j]!.i; break; }
    const body = lines.slice(h.i + 1, end).join('\n');
    if (body.replace(/\s/g, '').length < 30) return;
    // 出自哪一节：往上找比它高的几级标题，文档标题本身不写（界面上已经写着出自哪份笔记）
    const chain: string[] = [];
    let lv = h.lv;
    for (let j = k - 1; j >= 0 && chain.length < 2; j--) {
      const p = heads[j]!;
      if (p.lv < lv) {
        lv = p.lv;
        if (p.text !== docTitle) chain.unshift(p.text);
      }
    }
    add({ line: f.offset + h.i + 1, via: 'heading', question: q, answer: trimAnswer(body), url: null, section: chain.length ? chain.join(' › ').slice(0, 80) : null });
  });

  // ── `> **面试**：「问」→ 答`（llm-wiki 页面里那种）──
  lines.forEach((l, i) => {
    if (code[i]) return;
    const m = /^>\s*\*\*面试\*\*\s*[：:]\s*(.*)$/.exec(l);
    if (!m) return;
    for (const p of splitInterviewBlock(m[1]!.trim())) {
      add({ line: f.offset + i + 1, via: 'marker', question: p.q, answer: p.a || null, url: null, section: null });
    }
  });

  // ── 问答对：`Q:` / `A:`、`问：` / `答：`。答案到空行、下一问或下一个标题为止 ──
  for (let i = 0; i < lines.length; i++) {
    if (code[i]) continue;
    const q = /^\s*(?:[-*]\s+)?(?:\*\*)?(?:Q|问|问题)\s*\d*\s*(?:\*\*)?\s*[:：]\s*(?:\*\*)?\s*(.{4,200}?)\s*(?:\*\*)?\s*$/i.exec(lines[i]!);
    if (!q) continue;
    let j = i + 1;
    while (j < lines.length && !lines[j]!.trim()) j++;
    const a = j < lines.length ? /^\s*(?:[-*]\s+)?(?:\*\*)?(?:A|答|答案)\s*(?:\*\*)?\s*[:：]\s*(?:\*\*)?\s*(.*)$/i.exec(lines[j]!) : null;
    if (!a) continue;
    const ans = [a[1]!];
    let k = j + 1;
    while (k < lines.length && lines[k]!.trim() && !/^\s*(?:[-*]\s+)?(?:\*\*)?(?:Q|问|问题)\s*\d*\s*(?:\*\*)?\s*[:：]/i.test(lines[k]!) && !/^#{1,6}\s/.test(lines[k]!)) {
      ans.push(lines[k]!);
      k++;
    }
    add({ line: f.offset + i + 1, via: 'qa', question: cleanHeading(q[1]!), answer: trimAnswer(ans.join('\n')), url: null, section: null });
    i = k - 1;
  }

  // ── `问题::答案`（Obsidian 间隔重复插件的写法）。左边要像一个问题：带问号，或者是一个不带逗号句号的短语 ——
  // `String::valueOf` 不算；正文里讲 IPv6 的「用两个冒号「::」隔开」也不算（冒号挨着引号括号，左边是半句话）──
  lines.forEach((l, i) => {
    if (code[i] || l.includes('|') || l.includes('`')) return;
    const m = /^\s*(?:[-*]\s+)?([^:{}();=<>]{4,120}?)\s*::\s*([^:].*)$/.exec(l);
    if (!m) return;
    const left = m[1]!.trim();
    if (/[「『“"'‘（(\[【]$/.test(left) || /^[」』”"'’）)\]】]/.test(m[2]!.trim())) return;
    // 卡片两边的空格是对称的（`问::答`、`问 :: 答`）；`写成 ::1` 这种一边空一边不空的是地址、作用域
    const at = l.indexOf('::');
    if (/\s/.test(l[at - 1] ?? '') !== /\s/.test(l[at + 2] ?? '')) return;
    const asks = /[？?]$/.test(left);
    if (!asks && ((left.match(/[㐀-鿿]/g) ?? []).length < 2 || /[，,。；;！!]/.test(left) || visibleLen(left) > 30)) return;
    add({ line: f.offset + i + 1, via: 'card', question: left, answer: trimAnswer(m[2]!), url: null, section: null });
  });

  // ── 力扣题目链接。同一题在一份笔记里列了 leetcode.com 和 leetcode.cn 两个链接：取中文那个 ──
  const problems = new Map<string, { line: number; name: string; url: string; cn: boolean }>();
  lines.forEach((l, i) => {
    if (code[i]) return;
    for (const m of l.matchAll(LEETCODE)) {
      const cn = m[3]!.includes('leetcode.cn');
      const prev = problems.get(m[1]!);
      if (!prev || (cn && !prev.cn)) problems.set(m[1]!, { line: f.offset + i + 1, name: m[2]!.trim(), url: m[3]!, cn });
    }
  });
  for (const [n, p] of problems) {
    add({ line: p.line, via: 'leetcode', question: `力扣 ${n}. ${p.name}`, answer: docTitle ? `见笔记「${docTitle}」` : null, url: p.url, section: null });
  }

  // ── 一题一个文件的题解：整份笔记就是这道题的答案 ──
  if (opts.algo && problems.size === 0) {
    const base = path.basename(rel).replace(/\.(md|markdown|txt)$/i, '');
    // 题号在标题开头（「0003 无重复字符的最长子串」）：拿没去编号的标题认
    const h1 = /^#\s+(.+?)\s*#*\s*$/m.exec(f.body)?.[1];
    const m = [opts.title, f.title, h1 ? cleanHeading(h1, true) : null, base].map((t) => (t ? SOLUTION_TITLE.exec(t) : null)).find(Boolean);
    if (m && f.body.replace(/\s/g, '').length >= 30) {
      add({ line: f.offset + 1, via: 'leetcode', question: `力扣 ${Number(m[1])}. ${m[2]!.trim()}`, answer: trimAnswer(f.body), url: null, section: null });
    }
  }
  return out;
}

export interface NoteMeta {
  title: string;
  topic: string | null;
  algo: boolean;
}

/** 一份笔记的标题和自动认的主题 */
export function noteMeta(rel: string, text: string): NoteMeta {
  const f = front(text);
  const h1 = /^#\s+(.+?)\s*#*\s*$/m.exec(f.body)?.[1];
  const title = f.title ?? (h1 ? cleanHeading(h1, true) : null) ?? path.basename(rel).replace(/\.(md|markdown|txt)$/i, '');
  const t = classifyNote(rel, title, { category: f.category, tags: f.tags });
  return { title, topic: t.topic, algo: t.algo };
}

/**
 * 让 `kb_notes` / `kb_cards` 跟上文件。按每份笔记的 hash 和 CARD_VER 增量重算，只写 App 的库。
 * 笔记 = 索引里的页面（wiki/）+ 资料（其余文本），即 syncKb 认得的全部
 */
export function syncNotes(db: Db): { notes: number; cards: number; rebuilt: number } {
  const want = new Map<string, string>();
  for (const r of db.prepare('SELECT slug, sha256 FROM kb_pages').all() as { slug: string; sha256: string }[]) want.set(`wiki/${r.slug}.md`, r.sha256);
  for (const r of db.prepare('SELECT file, sha256 FROM kb_raw').all() as { file: string; sha256: string }[]) want.set(r.file, r.sha256);
  const have = new Map((db.prepare('SELECT file, sha256, ver FROM kb_notes').all() as { file: string; sha256: string; ver: number }[]).map((r) => [r.file, r]));
  const todo: { file: string; sha: string }[] = [];
  for (const [file, sha] of want) {
    const h = have.get(file);
    if (!h || h.sha256 !== sha || h.ver !== CARD_VER) todo.push({ file, sha });
  }
  const gone = [...have.keys()].filter((f) => !want.has(f));
  if (todo.length === 0 && gone.length === 0) return { notes: want.size, cards: count(db), rebuilt: 0 };

  const root = kbPaths.root;
  const parsed = todo.map(({ file, sha }) => {
    if (!isSafeRel(file)) return null;
    let text: string;
    try { text = fs.readFileSync(path.join(root, file), 'utf8'); } catch { return null; }
    const meta = noteMeta(file, text);
    // 正文多长（不算 frontmatter）：只有 frontmatter 的空页不拿去请模型出题
    return { file, sha, meta, chars: front(text).body.trim().length, cards: extractCards(file, text, { title: meta.title, algo: meta.algo }) };
  });
  const insNote = db.prepare('INSERT OR REPLACE INTO kb_notes (file, sha256, ver, title, topic, algo, chars) VALUES (?,?,?,?,?,?,?)');
  const insCard = db.prepare('INSERT INTO kb_cards (id, file, line, seq, via, question, norm, answer, url, section) VALUES (?,?,?,?,?,?,?,?,?,?)');
  db.transaction(() => {
    for (const f of gone) db.prepare('DELETE FROM kb_notes WHERE file = ?').run(f);
    for (const p of parsed) {
      if (!p) continue;
      db.prepare('DELETE FROM kb_cards WHERE file = ?').run(p.file);
      insNote.run(p.file, p.sha, CARD_VER, p.meta.title, p.meta.topic, p.meta.algo ? 1 : 0, p.chars);
      p.cards.forEach((c, i) => insCard.run(`${p.file}:${c.line}:${i}`, p.file, c.line, i, c.via, c.question, normalizeContent(c.question), c.answer, c.url, c.section));
    }
  })();
  return { notes: want.size, cards: count(db), rebuilt: parsed.filter(Boolean).length };
}

function count(db: Db): number {
  return (db.prepare('SELECT COUNT(*) n FROM kb_cards').get() as { n: number }).n;
}

/** 一份笔记的正文（去掉 frontmatter）。只认知识库根里的相对路径；读不到是 null */
export function readNoteBody(file: string): string | null {
  if (!isSafeRel(file)) return null;
  try { return front(fs.readFileSync(path.join(kbPaths.root, file), 'utf8')).body; } catch { return null; }
}

/** 练习那一侧用的同步：知识库索引 + 出题索引。没有知识库时什么都不做 */
export function syncPractice(db: Db): void {
  if (!kbExists()) return;
  syncKb(db);
  syncNotes(db);
}
