import fs from 'node:fs';
import path from 'node:path';
import { homedir } from 'node:os';
import YAML from 'yaml';
import { z } from 'zod';
import type { Db } from '../db/index.js';
import { ensureDir, paths } from '../util/paths.js';
import { addQuestion } from './index.js';

/**
 * 接一个已经建好的个人知识库（Obsidian / 纯 Markdown 目录）当八股素材源。
 *
 * ## 为什么不是「把笔记导进来」那么简单
 *
 * 这件事看着像 `import-md.ts` 的一个变体，其实差一层：那边解析的是
 * **一份题目清单**（一行一条，标题分块）；这边解析的是**一篇篇概念笔记**，
 * 题目藏在正文里，而且答案就写在题目后面。能不能把题和答案配对，
 * 决定了导进来的是「100 道光秃秃的题」还是「100 道带你自己写的参考答案的题」。
 *
 * ## 只读，一个字都不写回去
 *
 * 知识库是用户自己维护的，它有自己的规矩（这台机器上那份 vault 的
 * CLAUDE.md 第一条就是「用户不亲手改 wiki」）。CV 在这条链路上只有读权限：
 * 不改状态、不补 frontmatter、不追加复习记录。**排期归 CV，知识归知识库**，
 * 两边各自回答自己那个问题 —— 否则同一个「我到底会不会」会有两个答案。
 *
 * ## 确定性解析，不过模型
 *
 * 同 `import-md.ts` 那条：你写的笔记结构本身已经把答案说明白了，
 * 让模型再读一遍只会多两种失败 —— 漏掉条目，或者顺手「改进」你的措辞。
 *
 * ## 三种写法是从真实数据里数出来的，不是想出来的
 *
 * 对着一份 63 篇的 vault 统计过：54 个面试标记块里，42 块用「」引题、
 * 6 块用半角引号引题、6 块是 `问？（→ 答）｜问？（→ 答）` 这种括号写法。
 * 判据的优先级也是数据定的：
 *
 *   1. 块里有「」→ **只认「」**。因为半角引号在这种块里全部出现在答案内部
 *      （「选型按"语言 + 合规 + 成本"决策」），拿它当题目边界会切出一堆碎片
 *   2. 否则块以半角引号开头 → 认半角引号
 *   3. 否则按 `｜` 切段，每段 `问？（答）`
 *
 * 答案是**结构切出来的，不是猜出来的**：一道题的答案 = 它的右引号到
 * 下一道题的左引号之间那一段。多题块因此也能正确配对。
 */

// ── 配置 ────────────────────────────────────────────────────────────────

export const VaultConfig = z.object({
  version: z.literal(1).default(1),
  /** 知识库根目录 */
  root: z.string().min(1),
  /**
   * 只扫这几个子目录。默认 `wiki` —— 原始材料（`raw/`）是摘抄和归档，
   * 篇幅大、没有题目标记，全扫一遍只是让你在几百个文件里翻。
   * 留空数组 = 整个根目录都扫。
   */
  include: z.array(z.string()).default(['wiki']),
  /**
   * 什么样的行算一道面试题。匹配的是 `> **<标记>**：正文` 这种引用块。
   *
   * 做成可配的一个词，是因为「自定义模板」的真实含义就是这个：
   * 别人的知识库可能把它写成 `> **考点**：` 或 `> **Interview**:`。
   * 再往上做成一套可配语法就过了 —— 那是在造一个查询语言。
   */
  marker: z.string().min(1).default('面试'),
});
export type VaultConfig = z.infer<typeof VaultConfig>;

export function vaultConfigFile(): string {
  return paths.vault;
}

export function readVaultConfig(file = vaultConfigFile()): VaultConfig | null {
  if (!fs.existsSync(file)) return null;
  const raw = YAML.parse(fs.readFileSync(file, 'utf8')) as unknown;
  if (!raw) return null;
  const parsed = VaultConfig.safeParse(raw);
  if (!parsed.success) {
    // 同 providers.yaml 那条：坏配置不静默当成「没配过」——
    // 那会让界面一切正常，只是什么都不工作
    throw new Error(
      `知识库配置读不了：${parsed.error.issues.map((i) => `${i.path.join('.')} ${i.message}`).join('；')}`,
    );
  }
  return parsed.data;
}

const HEADER = `# 个人知识库。CV 只读这个目录，不写。
#
# include: 只扫这几个子目录（留空 = 全扫）
# marker:  什么词标记一道面试题，匹配 "> **<marker>**：..." 这样的引用块
`;

export function saveVaultConfig(cfg: VaultConfig, file = vaultConfigFile()): VaultConfig {
  const next = VaultConfig.parse({ ...cfg, root: expand(cfg.root) });
  if (!fs.existsSync(next.root)) throw new BadVault(`目录不存在：${next.root}`);
  if (!fs.statSync(next.root).isDirectory()) throw new BadVault(`这不是一个目录：${next.root}`);
  ensureDir(path.dirname(file));
  fs.writeFileSync(file, HEADER + YAML.stringify(next, { lineWidth: 0 }), 'utf8');
  return next;
}

export function forgetVault(file = vaultConfigFile()): void {
  if (fs.existsSync(file)) fs.rmSync(file);
}

function expand(p: string): string {
  return path.resolve(p.replace(/^~/, homedir()));
}

export class BadVault extends Error {
  constructor(msg: string) {
    super(msg);
    this.name = 'BadVault';
  }
}

// ── 扫描结果 ────────────────────────────────────────────────────────────

export interface VaultQuestion {
  /**
   * 稳定标识：`相对路径:行号:第几道`。
   *
   * 不能只用行号 —— 一个面试标记块里最多出现过 4 道题，它们同在一行。
   */
  id: string;
  content: string;
  /** 笔记里紧跟在这道题后面的那段。没有就是 null，不编 */
  answer: string | null;
  /** 这篇笔记的标题。落到 questions.topic */
  topic: string;
  file: string;
  line: number;
  /** 库里已经有内容相同的题 */
  duplicate: boolean;
}

export interface VaultNote {
  file: string;
  title: string;
  /**
   * 笔记的 frontmatter 自评掌握度（这份 vault 里是 introduced / understood / applied）。
   *
   * **只用来显示，不写进复习排期。** 它说的是「这个概念我学到什么程度」，
   * 复习排期回答的是「被追问时我讲不讲得清」—— 两个问题，答案经常不一样。
   * 拿它去初始化 SM-2 等于凭空造一段没发生过的复习历史（§0.2 原则 4）。
   */
  mastery: string | null;
  tags: string[];
  /** frontmatter 里记的来源，导入时落到 answer_standard_refs */
  sources: string[];
  questions: number;
}

export interface VaultScan {
  root: string;
  /** 扫到的 .md 文件数 */
  filesSeen: number;
  /** 其中带题目标记的 */
  filesWithQuestions: number;
  notes: VaultNote[];
  questions: VaultQuestion[];
  skipped: { reason: string; count: number }[];
}

/** 一次扫描最多看这么多文件。超了说明多半指错了目录（比如指到了家目录） */
const MAX_FILES = 3000;
const SKIP_DIRS = new Set(['.git', '.obsidian', 'node_modules', '.trash', '.DS_Store']);

// ── 解析 ────────────────────────────────────────────────────────────────

/** 去掉 markdown 行内标记和 wikilink，留下人读的那部分 */
function plain(s: string): string {
  return s
    // [[slug|显示名]] → 显示名；[[slug]] → slug。不处理的话题干里会带着一串双方括号
    .replace(/\[\[([^\]|]*)\|([^\]]*)\]\]/g, '$2')
    .replace(/\[\[([^\]]*)\]\]/g, '$1')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/\*\*([^*]*)\*\*/g, '$1')
    .replace(/\*([^*]*)\*/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

/** 答案开头那些连接符（→ 、—— 、：、🔥）不是答案的一部分 */
function stripLead(s: string): string {
  return s
    .replace(/^[\s→—–\-:：)）]*/u, '')
    .replace(/^[\p{Extended_Pictographic}️]+\s*/u, '')
    .replace(/^[\s→—–\-:：]*/u, '')
    .trim();
}

function normalizeContent(s: string): string {
  return s.replace(/\s+/g, '').replace(/[？?。.，,、；;：:！!]/g, '').toLowerCase();
}

interface RawPair { q: string; a: string }

/**
 * 把一个面试标记块的正文切成若干「题 + 答」。
 *
 * 切法见文件头那三条判据。这里唯一的判断是「用哪种引号」，
 * 配对本身是纯结构的：右引号到下一个左引号之间就是答案。
 */
export function splitInterviewBlock(body: string): RawPair[] {
  const out: RawPair[] = [];
  const push = (q: string, a: string): void => {
    const qq = plain(q);
    if (qq) out.push({ q: qq, a: stripLead(plain(a)) });
  };

  const byQuote = (re: RegExp): void => {
    let m: RegExpExecArray | null;
    let prev: string | null = null;
    let prevEnd = 0;
    while ((m = re.exec(body))) {
      if (prev !== null) push(prev, body.slice(prevEnd, m.index));
      prev = m[1]!;
      prevEnd = re.lastIndex;
    }
    if (prev !== null) push(prev, body.slice(prevEnd));
  };

  // ① 有「」就只认「」—— 半角引号在这类块里全出现在答案内部
  if (body.includes('「')) {
    byQuote(/「([^」]*)」/g);
    return out;
  }
  // ② 整块以半角引号开头时，它才是题目的边界
  if (body.startsWith('"')) {
    byQuote(/"([^"]*)"/g);
    return out;
  }
  // ③ `问？（答）｜问？（答）`
  for (const seg of body.split('｜')) {
    // 认的是问号之后紧跟的那个括号。只找「（」会把题干里本来就有的
    // 括号（「中文 vs 英文谁费 token（tokenizer）？」）当成答案的开头
    const m = /[？?]\s*（/.exec(seg);
    if (m) {
      push(seg.slice(0, m.index + 1), seg.slice(m.index + m[0].length).replace(/）\s*$/, ''));
    } else {
      push(seg, '');
    }
  }
  return out;
}

interface Front {
  title: string | null;
  mastery: string | null;
  tags: string[];
  sources: string[];
}

function readFrontmatter(text: string): Front {
  const empty: Front = { title: null, mastery: null, tags: [], sources: [] };
  if (!text.startsWith('---')) return empty;
  const end = text.indexOf('\n---', 3);
  if (end < 0) return empty;
  let raw: unknown;
  try {
    raw = YAML.parse(text.slice(3, end));
  } catch {
    // frontmatter 坏了不该让整篇笔记读不进来 —— 正文里的题照样是题
    return empty;
  }
  if (!raw || typeof raw !== 'object') return empty;
  const o = raw as Record<string, unknown>;
  const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
  const list = (v: unknown): string[] =>
    Array.isArray(v) ? v.map((x) => String(x).trim()).filter(Boolean) : [];
  return {
    title: str(o['title']),
    mastery: str(o['mastery']),
    tags: list(o['tags']),
    sources: list(o['sources']),
  };
}

function walk(root: string, include: string[]): string[] {
  const roots = include.length
    ? include.map((d) => path.join(root, d)).filter((d) => fs.existsSync(d))
    : [root];
  const files: string[] = [];
  const visit = (dir: string): void => {
    if (files.length >= MAX_FILES) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (files.length >= MAX_FILES) return;
      if (e.name.startsWith('.') || SKIP_DIRS.has(e.name)) continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) visit(p);
      else if (e.name.toLowerCase().endsWith('.md')) files.push(p);
    }
  };
  for (const r of roots) visit(r);
  return files.sort();
}

export function scanVault(db: Db, cfg: VaultConfig): VaultScan {
  const root = expand(cfg.root);
  if (!fs.existsSync(root)) throw new BadVault(`知识库目录不在了：${root}`);

  const marker = new RegExp(
    `^>\\s*\\*\\*${cfg.marker.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\*\\*\\s*[：:]\\s*(.*)$`,
  );

  const existing = new Set(
    (db.prepare('SELECT content FROM questions').all() as { content: string }[])
      .map((q) => normalizeContent(q.content)),
  );

  const notes: VaultNote[] = [];
  const questions: VaultQuestion[] = [];
  const skip = new Map<string, number>();
  const bump = (why: string): void => { skip.set(why, (skip.get(why) ?? 0) + 1); };
  const seen = new Set<string>();

  const files = walk(root, cfg.include);
  let withQuestions = 0;

  for (const abs of files) {
    const rel = path.relative(root, abs);
    let text: string;
    try {
      text = fs.readFileSync(abs, 'utf8');
    } catch {
      bump('读不了这个文件');
      continue;
    }
    const front = readFrontmatter(text);
    const title = front.title ?? path.basename(rel, '.md');

    const mine: VaultQuestion[] = [];
    text.split('\n').forEach((rawLine, i) => {
      const m = marker.exec(rawLine.replace(/\r$/, ''));
      if (!m) return;
      splitInterviewBlock(m[1]!).forEach((pair, ord) => {
        if (pair.q.length < 4) { bump('太短，不像一道题'); return; }
        if (pair.q.length > 300) { bump('太长，像是一段正文而不是题'); return; }
        const n = normalizeContent(pair.q);
        if (seen.has(n)) { bump('知识库里本身就重复'); return; }
        seen.add(n);
        mine.push({
          id: `${rel}:${i + 1}:${ord}`,
          content: pair.q,
          answer: pair.a || null,
          topic: title,
          file: rel,
          line: i + 1,
          duplicate: existing.has(n),
        });
      });
    });

    if (mine.length) withQuestions += 1;
    questions.push(...mine);
    notes.push({
      file: rel,
      title,
      mastery: front.mastery,
      tags: front.tags,
      sources: front.sources,
      questions: mine.length,
    });
  }

  return {
    root,
    filesSeen: files.length,
    filesWithQuestions: withQuestions,
    notes,
    questions,
    skipped: [...skip.entries()].map(([reason, count]) => ({ reason, count })),
  };
}

// ── 导入 ────────────────────────────────────────────────────────────────

export interface ImportVaultInput {
  /** 只收这几个（扫描结果里的 id）。不传就全收 */
  ids?: string[];
}

export interface ImportVaultResult {
  added: number;
  skippedDuplicates: number;
  withAnswer: number;
}

/**
 * 把勾中的题收进题库。
 *
 * 和模型扩展同一条规矩：解析完给你看，你勾了才进。区别在于这里的来源
 * 是真实的（是你自己写的笔记），所以界面上默认全勾 —— 模型产出的默认一个不勾。
 *
 * 可信度一律 `unverified`：这些题是你从课程、归档、博客里整理出来的，
 * 不是「有人真的拿它筛过你」。真题那一档只留给面经吸收和你明说的那些
 * （§9.1：可信度决定你该在一道题上花多少时间，掺水了就再也分不清）。
 */
export function importVaultQuestions(
  db: Db,
  cfg: VaultConfig,
  input: ImportVaultInput = {},
): ImportVaultResult {
  const scan = scanVault(db, cfg);
  const byNote = new Map(scan.notes.map((n) => [n.file, n]));
  const pick = input.ids ? new Set(input.ids) : null;

  let added = 0;
  let dup = 0;
  let withAnswer = 0;
  for (const q of scan.questions) {
    if (pick && !pick.has(q.id)) continue;
    if (q.duplicate) { dup += 1; continue; }
    const note = byNote.get(q.file);
    const r = addQuestion(db, {
      content: q.content,
      topic: q.topic,
      // 这份 vault 里 `layer: algorithm` 指的是「大模型算法层」，
      // 不是「刷题算法」。照着映射成 kind='algorithm' 会把「LoRA 原理」
      // 排进 LeetCode 队列，按解题难度和它一起排序
      kind: 'concept',
      sourceType: 'manual',
      sourceRef: `知识库 ${q.file}:${q.line}`,
      credibility: 'unverified',
      answerStandard: q.answer ?? undefined,
      answerStandardRefs: note?.sources.length ? note.sources : undefined,
    });
    if (r.created) {
      added += 1;
      if (q.answer) withAnswer += 1;
    } else {
      dup += 1;
    }
  }
  return { added, skippedDuplicates: dup, withAnswer };
}
