import fs from 'node:fs';
import path from 'node:path';
import type { Db } from '../db/index.js';
import { addQuestion, type AddQuestionResult, type QuestionKind } from './index.js';

/**
 * 从一份 Markdown 笔记导进题库（用户提的「自定义导入 md 更新题库」）。
 *
 * ## 为什么是确定性解析，不是丢给模型
 *
 * 你导进来的是自己整理的笔记：标题分了块，条目就是一道道题。这个结构
 * 本身已经把答案写明白了，让模型再读一遍只会多两种失败 —— 它可能漏掉
 * 一些条目，也可能顺手「改进」你的措辞。而你导入的时候想要的是
 * 「把我写的东西放进去」，不是「让 AI 重写我的笔记」。
 *
 * 模型在这条链路上只有一个位置：把 md 设计成学习路线（见 `md-track.ts`），
 * 那件事确实需要判断。
 *
 * ## 结构约定
 *
 *   # 一级标题        → 忽略（通常是文件名）
 *   ## 主题           → questions.topic
 *   ### 更细的主题     → 覆盖上一级，拼成「主题 · 子主题」
 *   - 条目 / 1. 条目   → 一道题
 *   以 ? 或 ？结尾的整行 → 一道题（很多人的笔记就是一行一句问句）
 *
 * 代码块整块跳过：里面是示例代码，不是题目。
 *
 * ## 提案，不是直接入库
 *
 * 和模型扩展同一条规矩：解析完给你看，你勾了才进。区别在于这里的来源
 * 是真实的（是你自己的文件），所以默认全勾上 —— 模型产出的默认一个不勾。
 */

export interface MdQuestion {
  content: string;
  topic: string | null;
  /** 在文件里的第几行。核对用 */
  line: number;
  /** 和库里已有的题重了 */
  duplicate: boolean;
}

export interface MdParseResult {
  file: string;
  questions: MdQuestion[];
  /** 跳过了什么，逐类说清 —— 否则「我文件里明明有 80 条，怎么只认出 30 条」没法查 */
  skipped: { reason: string; count: number }[];
}

export class BadMarkdown extends Error {
  constructor(msg: string) {
    super(msg);
    this.name = 'BadMarkdown';
  }
}

/** 2MB。一份面试笔记不该有这么大，超了多半是选错了文件 */
const MAX_BYTES = 2 * 1024 * 1024;

const BULLET = /^\s*(?:[-*+]|\d+[.、)])\s+(.*)$/;
const HEADING = /^(#{1,6})\s+(.*)$/;

function normalize(s: string): string {
  return s.replace(/\s+/g, '').replace(/[？?。.，,、；;：:！!]/g, '').toLowerCase();
}

/** 去掉 markdown 的行内标记，留下人读的那部分 */
function plain(s: string): string {
  return s
    .replace(/`([^`]*)`/g, '$1')
    .replace(/\*\*([^*]*)\*\*/g, '$1')
    .replace(/\*([^*]*)\*/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s*\[[ xX]\]\s*/, '')
    .trim();
}

export function parseMarkdownQuestions(db: Db, file: string): MdParseResult {
  if (!fs.existsSync(file)) throw new BadMarkdown(`找不到文件：${file}`);
  const st = fs.statSync(file);
  if (st.size > MAX_BYTES) {
    throw new BadMarkdown(
      `${(st.size / 1024 / 1024).toFixed(1)}MB，超过 2MB 上限。一份面试笔记不该这么大，确认一下选对了文件。`,
    );
  }
  const raw = fs.readFileSync(file, 'utf8');

  const existing = new Set(
    (db.prepare('SELECT content FROM questions').all() as { content: string }[])
      .map((q) => normalize(q.content)),
  );

  const questions: MdQuestion[] = [];
  const skip = new Map<string, number>();
  const bump = (why: string): void => { skip.set(why, (skip.get(why) ?? 0) + 1); };

  let h2: string | null = null;
  let h3: string | null = null;
  let inCode = false;
  const seen = new Set<string>();

  raw.split('\n').forEach((rawLine, i) => {
    const line = rawLine.replace(/\r$/, '');
    if (/^\s*```/.test(line)) { inCode = !inCode; return; }
    // 代码块里是示例代码，不是题目
    if (inCode) return;

    const h = HEADING.exec(line);
    if (h) {
      const level = h[1]!.length;
      const title = plain(h[2]!);
      if (level <= 1) { h2 = null; h3 = null; return; }
      if (level === 2) { h2 = title; h3 = null; return; }
      h3 = title;
      return;
    }

    const b = BULLET.exec(line);
    const text = plain(b ? b[1]! : line);
    const isQuestion = Boolean(b) || /[?？]\s*$/.test(text);
    if (!text || !isQuestion) return;

    if (text.length < 4) { bump('太短，不像一道题'); return; }
    if (text.length > 300) { bump('太长，像是一段正文而不是题'); return; }
    if (/^https?:\/\//.test(text)) { bump('整条是个链接'); return; }

    const n = normalize(text);
    if (seen.has(n)) { bump('文件里本身就重复'); return; }
    seen.add(n);

    questions.push({
      content: text,
      topic: h2 ? (h3 ? `${h2} · ${h3}` : h2) : h3,
      line: i + 1,
      duplicate: existing.has(n),
    });
  });

  if (questions.length === 0) {
    throw new BadMarkdown(
      '这份文件里没认出任何题目。\n' +
        '  认的是两种写法：列表项（- 开头或 1. 开头），以及以问号结尾的整行。\n' +
        '  二级标题会被当成所属主题。',
    );
  }

  return {
    file,
    questions,
    skipped: [...skip.entries()].map(([reason, count]) => ({ reason, count })),
  };
}

export interface ImportMdInput {
  file: string;
  /** 只收这几行（parse 结果里的 line）。不传就全收 */
  lines?: number[];
  kind?: QuestionKind;
  /** 这份笔记是不是你自己面到的真题。默认不是 */
  fromRealInterview?: boolean;
  appliesTo?: ('实习' | '校招' | '社招')[] | null;
}

export interface ImportMdResult {
  added: number;
  skippedDuplicates: number;
  sourceRef: string;
}

/**
 * 把选中的条目收进题库。
 *
 * `source_ref` 记的是文件名加行号：三个月后你翻到一道题，
 * 「它是从哪份笔记的哪一行来的」还查得到。
 *
 * 可信度默认 `unverified`。只有你明确说「这是我面到的真题」时才升到
 * `verified` —— 而那句话是你说的，不是文件格式里推出来的。
 */
export function importMarkdownQuestions(db: Db, input: ImportMdInput): ImportMdResult {
  const parsed = parseMarkdownQuestions(db, input.file);
  const base = path.basename(input.file);
  const pick = input.lines ? new Set(input.lines) : null;

  let added = 0;
  let dup = 0;
  for (const q of parsed.questions) {
    if (pick && !pick.has(q.line)) continue;
    if (q.duplicate) { dup += 1; continue; }
    const r = addQuestion(db, {
      content: q.content,
      topic: q.topic ?? undefined,
      kind: input.kind ?? 'concept',
      sourceType: input.fromRealInterview ? 'real_interview' : 'manual',
      sourceRef: `导入自 ${base}:${q.line}`,
      credibility: input.fromRealInterview ? 'verified' : 'unverified',
      appliesTo: input.appliesTo ?? null,
    });
    if (r.created) added += 1;
    else dup += 1;
  }
  return { added, skippedDuplicates: dup, sourceRef: `导入自 ${base}` };
}
