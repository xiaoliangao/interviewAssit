import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { SYLLABUS } from '../drill/syllabus.js';
import { paths } from '../util/paths.js';

/**
 * 知识库的目录布局（DESIGN §9.7）。
 *
 * **知识库是你自己在本地维护的一个文件夹，App 只读**（2026-10-07 用户：「这个知识库还是本地用户自己维护，
 * app 不负责维护只看内容，并根据知识库出练习题」）。你用 Claude Code / Codex / Obsidian 在那个文件夹里整理、提问、体检，
 * App 读它、按它出题、做完写小结（小结只进 App 自己的库）。**App 不往那个文件夹里写任何一个字节** ——
 * 不补骨架、不写页面、不写日志、不改目录。
 *
 * 认的是 Karpathy 的 llm-wiki 那种排法，但不强求：
 *
 *   wiki/       页面，`wiki/<路径>.md`，子文件夹、任意文件名都认
 *   其余文本    wiki/ 之外的 .md / .txt 都算资料（raw/ 只是常见的放法），原地读
 *   AGENTS.md / CLAUDE.md / RULES.md   规则文件。App 只从里面读「## 分类」一节（有的话），别的不看
 *   index.md / log.md                   目录和日志。文件树上能打开看，概览列 log.md 最近几条
 *
 * `kb_raw` / `kb_pages` 只是索引，换了文件夹整个重建。没选过时看数据目录里的 `kb/`（多半不存在：那就是还没有知识库）。
 * 你选的文件夹不进 App 的备份 —— 它是你自己的，用你自己的方式管。
 */

export const KB_FILES = {
  schema: 'AGENTS.md',
  claude: 'CLAUDE.md',
  /** 早一版的规则文件名 */
  legacyRules: 'RULES.md',
  index: 'index.md',
  log: 'log.md',
} as const;

/** 这几个是知识库自己的文件，不算资料（哪一层都不算：子文件夹里的 AGENTS.md 也是写给工具看的） */
export const KB_META_FILES = new Set<string>([KB_FILES.schema, KB_FILES.claude, KB_FILES.legacyRules, KB_FILES.index, KB_FILES.log]);

export class BadKbFolder extends Error {
  constructor(msg: string) {
    super(msg);
    this.name = 'BadKbFolder';
  }
}

let rootCache: { file: string; mtime: number; root: string | null } | null = null;

/** 你选过的文件夹；没选过是 null。按配置文件的修改时间缓存 —— 每拼一个页面路径都要问它一次 */
export function customKbRoot(): string | null {
  const file = paths.kbConfig;
  let mtime: number;
  try { mtime = fs.statSync(file).mtimeMs; } catch { return null; }
  if (rootCache && rootCache.file === file && rootCache.mtime === mtime) return rootCache.root;
  let root: string | null = null;
  try {
    const raw = YAML.parse(fs.readFileSync(file, 'utf8')) as { root?: unknown } | null;
    if (raw && typeof raw.root === 'string' && path.isAbsolute(raw.root)) root = path.resolve(raw.root);
  } catch { /* 坏了就当没选过：落回默认位置，界面上照样看得见用的是哪个 */ }
  rootCache = { file, mtime, root };
  return root;
}

export function kbRoot(): string {
  return customKbRoot() ?? paths.kb;
}

/** 规则文件：AGENTS.md → CLAUDE.md → RULES.md，取第一个在的。都没有时指向 AGENTS.md（读的时候当它是空的） */
function schemaPath(root: string): string {
  for (const f of [KB_FILES.schema, KB_FILES.claude, KB_FILES.legacyRules]) {
    const p = path.join(root, f);
    if (fs.existsSync(p)) return p;
  }
  return path.join(root, KB_FILES.schema);
}

export const kbPaths = {
  get root() { return kbRoot(); },
  get raw() { return path.join(kbRoot(), 'raw'); },
  get wiki() { return path.join(kbRoot(), 'wiki'); },
  get rules() { return schemaPath(kbRoot()); },
  get index() { return path.join(kbRoot(), KB_FILES.index); },
  get log() { return path.join(kbRoot(), KB_FILES.log); },
};

/** 算法类页面归一个分类：提纲里算法拆了 16 块，搬进文件树就是 16 个只有一两页的文件夹 */
export const ALGO_CATEGORY = '算法与数据结构';
export const OTHER_CATEGORY = '其它';

/**
 * 默认分类就是练习面板的提纲（§9.5）。
 *
 * 提纲原来只能告诉你「这块一道题都没有」，现在它多了一个用处：知识库的页面按它归类，
 * 练习面板的提纲对照于是能顺带说「这块知识库里有几页」。两边用同一张表，
 * 不然一个叫「MySQL」、一个叫「数据库」，对照就永远对不上
 */
export function defaultCategories(): string[] {
  return [...SYLLABUS.filter((t) => t.kind === 'concept').map((t) => t.topic), ALGO_CATEGORY, OTHER_CATEGORY];
}

/**
 * 页面里「面试怎么问」的写法和 drill/vault.ts 认的那种一致：
 * `> **面试**：「问」→ 答`。于是从页面收题不用再过一次模型 —— 结构已经把题和答案配好了
 */
export const INTERVIEW_MARKER = '面试';

/**
 * 知识库在不在：文件夹存在就算。不要求有规则文件、不要求有 wiki/ —— 你的文件夹怎么排是你的事，
 * 只有 wiki/ 下的才算页面，别的文本都算资料。你选过的文件夹不在了（改名、外接盘没插）就是 false，
 * 界面上靠 kbFolderInfo().missing 说清楚是哪一种
 */
export function kbExists(): boolean {
  const root = kbRoot();
  try { return fs.statSync(root).isDirectory(); } catch { return false; }
}

/**
 * 规则文件的正文。CLAUDE.md 只有一行 `@AGENTS.md` 这种引用时跟过去读一层 ——
 * 别的工具建的 llm-wiki 常把规则写在 CLAUDE.md、或者让它指向另一个文件
 */
export function readRules(): string {
  const file = kbPaths.rules;
  if (!fs.existsSync(file)) return '';
  const text = fs.readFileSync(file, 'utf8');
  const ref = /^\s*@([\w.\-一-鿿/]+\.md)\s*$/.exec(text.trim());
  if (ref && !ref[1]!.includes('..')) {
    const target = path.join(kbPaths.root, ref[1]!);
    if (fs.existsSync(target)) return fs.readFileSync(target, 'utf8');
  }
  return text;
}

/**
 * 从规则文件的「## 分类」一节读出分类表。读的是那一节底下的列表项，别的地方随便写；
 * 读不出来（没有这一节、写成了段落）就用默认分类 —— 出题时「算法与数据结构」要认得出来
 */
export function categoriesFrom(rules: string): string[] {
  const lines = rules.split('\n');
  const start = lines.findIndex((l) => /^##\s*分类\s*$/.test(l.trim()));
  if (start < 0) return defaultCategories();
  const out: string[] = [];
  for (const l of lines.slice(start + 1)) {
    if (/^#{1,2}\s/.test(l)) break;
    const m = /^\s*[-*]\s+(.+?)\s*$/.exec(l);
    if (m) out.push(m[1]!);
  }
  const uniq = [...new Set(out.filter(Boolean))];
  if (uniq.length === 0) return defaultCategories();
  return uniq.includes(OTHER_CATEGORY) ? uniq : [...uniq, OTHER_CATEGORY];
}

/**
 * 一个相对知识库根的路径能不能用：不出根、不碰隐藏目录。资料的相对路径、页面的 slug 都过它 ——
 * 它们来自磁盘、库和外壳，拼进路径之前收一遍
 */
export function isSafeRel(rel: string): boolean {
  if (!rel || rel.length > 400 || rel.includes('\\') || /[\u0000-\u001f]/.test(rel) || path.isAbsolute(rel)) return false;
  return rel.split('/').every((seg) => seg.length > 0 && seg !== '..' && !seg.startsWith('.'));
}


/** 页面标识：wiki/ 下的相对路径去掉 `.md`，可以带子文件夹、带空格大写（`concepts/TCP Handshake`） */
export function isPageRef(slug: string): boolean {
  return slug.length <= 200 && isSafeRel(slug);
}

export function pageRel(slug: string): string {
  return `wiki/${slug}.md`;
}

export function pageAbs(slug: string): string {
  if (!isPageRef(slug)) throw new BadKbFolder('页面标识无效');
  return path.join(kbPaths.wiki, `${slug}.md`);
}
