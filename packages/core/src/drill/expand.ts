import type { Visibility } from '@assit/contract';
import { VIS_RANK } from '@assit/contract';
import type { Db } from '../db/index.js';
import { complete, type CompleteOptions } from '../models/complete.js';
import { addQuestion, type AddQuestionResult } from './index.js';
import type { QuestionKind } from './syllabus.js';

/**
 * 按招聘类型 + 难度扩展题库。
 *
 * ## 产出是提案，不是入库
 *
 * 这个库里每一道题都必须有来源 —— 没有来源的题进了库就再也分不清
 * 「大厂真题」和「不知哪抄来的」。而模型生成的题，它的来源就是模型。
 * 让它自己写进去等于凭空造出一个来源，那正是这条规矩要挡的事。
 *
 * 所以这一层只产出提案。你看过、认为「这题这一档确实会问」，
 * 再由你把它加进去 —— 那时 `source_ref` 记的是
 * 「模型扩展自 X（社招 / hard），我已确认」，这是一句真话。
 *
 * 提案不落盘：关掉就没了，重新生成也就一次模型调用。
 * 不为它单开一张表和一套状态机 —— 那会让「待确认」这个词在这个项目里
 * 有两种含义（主张的待确认是有后果的，题目的没有）。
 *
 * ## 模型只能加深，不能另起炉灶
 *
 * 每道产出必须指回一道基础题；指不回的直接丢掉。口径和代码地图的
 * 校验器一样：模型可以改写、可以加深、可以换一个追问角度，
 * 但不能凭空造出一个你题库里根本没有的主题 —— 那种东西你无从判断
 * 它是不是真的会被问到。
 *
 * ## 敏感级跟着基础题走
 *
 * 一道挂着 private 主张的题，题面里可能就带着内部系统名
 * （「你们那个 XX 调度平台怎么分片」）。所以载荷的敏感级取
 * 所有基础题所挂主张里最高的那一档，由路由层决定发不发得出去。
 */

export type Seeking = '实习' | '校招' | '社招';
export type Difficulty = 'easy' | 'medium' | 'hard';

const DIFF_LABEL: Record<Difficulty, string> = {
  easy: '基础（能说清概念和常见用法）',
  medium: '进阶（要讲得出取舍和边界）',
  hard: '深入（要能扛住连续追问，涉及权衡与失败场景）',
};

const SEEKING_LABEL: Record<Seeking, string> = {
  实习: '实习面试：面两到三轮，问的是基础是否扎实、学过的东西能不能讲清楚。不问线上规模和架构决策。',
  校招: '校招面试：问基础加一点深度，会问项目但不会追问到生产细节。常有笔试和算法。',
  社招: '社招面试：假定你有线上经验，会连续追问取舍、故障、以及「为什么不是另一种做法」。',
};

export interface ExpandInput {
  seeking: Seeking;
  difficulty: Difficulty;
  /** 从哪几道基础题扩展。不传就按 topic 挑 */
  from?: string[];
  topic?: string;
  kind?: QuestionKind;
  /** 最多产出几道。默认 6 —— 一次给二十道没人会逐条看 */
  max?: number;
  model?: CompleteOptions;
}

export interface ProposedQuestion {
  content: string;
  /** 从哪道基础题扩展来的 */
  fromId: string;
  fromContent: string;
  /** 为什么这一档会这么问。给人判断用的，不入库 */
  rationale: string;
  /** 和库里已有的题重了。重的仍然给你看，但默认不勾 */
  duplicate: boolean;
}

export interface ExpandResult {
  proposals: ProposedQuestion[];
  /** 拿去当种子的基础题 */
  basedOn: { id: string; content: string }[];
  /** 校验器丢掉的东西。说出来，别让人以为模型只产出了这么几条 */
  dropped: { reason: string; text: string }[];
  provider: string;
  visibility: Visibility;
}

export class NoBaseQuestions extends Error {
  constructor(msg: string) {
    super(msg);
    this.name = 'NoBaseQuestions';
  }
}

interface BaseRow {
  id: string;
  content: string;
  topic: string | null;
  kind: string | null;
  claimVisibility: Visibility | null;
}

function pickBase(db: Db, input: ExpandInput): BaseRow[] {
  const limit = 12;
  const sel = `SELECT q.id, q.content, q.topic, q.kind, c.visibility claimVisibility
                 FROM questions q LEFT JOIN claims c ON c.id = q.claim_id`;
  if (input.from?.length) {
    const marks = input.from.map(() => '?').join(',');
    return db.prepare(`${sel} WHERE q.id IN (${marks})`).all(...input.from) as BaseRow[];
  }
  const where: string[] = [];
  const args: unknown[] = [];
  if (input.topic) { where.push('q.topic = ?'); args.push(input.topic); }
  if (input.kind) { where.push('q.kind = ?'); args.push(input.kind); }
  // 真题排最前：拿它们当种子，长出来的东西离真实面试更近
  return db
    .prepare(
      `${sel}${where.length ? ` WHERE ${where.join(' AND ')}` : ''}
        ORDER BY CASE q.source_type WHEN 'real_interview' THEN 0 WHEN 'manual' THEN 1 ELSE 2 END,
                 q.collected_at DESC
        LIMIT ${limit}`,
    )
    .all(...args) as BaseRow[];
}

const SYSTEM = `你在帮一位求职者扩充他自己的面试题库。

规则：
1. 你只能基于给定的基础题往下扩展：改写、加深、换一个追问角度。
   不许引入基础题里没有出现过的新主题 —— 他无从判断那种题是不是真会被问到。
2. 每一条产出必须写明它来自哪一道基础题（用给定的编号）。
3. 只出题，不出答案。
4. 题面写成面试官会说出口的样子，不要「请论述」这种书面语。
5. 不要编造公司名、项目名、线上数据。

按这个格式输出，一条一行，没有别的内容：
FROM <编号> | <题目> | <为什么这一档会这么问，一句话>`;

/** 解析模型输出。认不出来的行整条丢掉，并说明原因。 */
function parseLines(
  text: string,
  base: BaseRow[],
): { ok: { fromId: string; content: string; rationale: string }[]; dropped: { reason: string; text: string }[] } {
  const ok: { fromId: string; content: string; rationale: string }[] = [];
  const dropped: { reason: string; text: string }[] = [];
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    const m = /^FROM\s+(\d+)\s*\|\s*(.+?)\s*\|\s*(.*)$/i.exec(line);
    if (!m) {
      if (line.length > 8) dropped.push({ reason: '格式认不出来', text: line.slice(0, 80) });
      continue;
    }
    const idx = Number(m[1]) - 1;
    const src = base[idx];
    if (!src) {
      // 指回一道不存在的基础题 = 它其实是凭空造的
      dropped.push({ reason: `指向不存在的基础题 ${m[1]}`, text: m[2]!.slice(0, 80) });
      continue;
    }
    const content = m[2]!.trim();
    if (content.length < 6) {
      dropped.push({ reason: '题目太短，不像一道题', text: content });
      continue;
    }
    ok.push({ fromId: src.id, content, rationale: m[3]!.trim() });
  }
  return { ok, dropped };
}

function normalize(s: string): string {
  return s.replace(/\s+/g, '').replace(/[？?。.，,、；;：:！!]/g, '').toLowerCase();
}

export async function expandQuestions(db: Db, input: ExpandInput): Promise<ExpandResult> {
  const base = pickBase(db, input);
  if (base.length === 0) {
    throw new NoBaseQuestions(
      '题库里还没有可以拿来扩展的题。\n' +
        '  先录几道你真面到的、或者看到的题 —— 扩展是从已有的题往下长，\n' +
        '  不是凭空生成一套题库。那种东西你没法判断它会不会真的被问到。',
    );
  }

  // 敏感级取所有基础题所挂主张里最高的一档。一道挂着 private 主张的题，
  // 题面里可能就带着内部系统名。
  const visibility = base.reduce<Visibility>(
    (acc, b) => (b.claimVisibility && VIS_RANK[b.claimVisibility] > VIS_RANK[acc] ? b.claimVisibility : acc),
    'public',
  );

  const listed = base.map((b, i) => `${i + 1}. ${b.content}`).join('\n');
  const prompt = [
    SEEKING_LABEL[input.seeking],
    `目标难度：${DIFF_LABEL[input.difficulty]}`,
    '',
    '基础题：',
    listed,
    '',
    `产出不超过 ${input.max ?? 6} 条。`,
  ].join('\n');

  const r = await complete(
    { task: 'question_answer', visibility, system: SYSTEM, prompt },
    { db, ...(input.model ?? {}) },
  );

  const { ok, dropped } = parseLines(r.text, base);
  const existing = (db.prepare('SELECT content FROM questions').all() as { content: string }[])
    .map((q) => normalize(q.content));
  const seen = new Set<string>();
  const byId = new Map(base.map((b) => [b.id, b.content]));

  const proposals: ProposedQuestion[] = [];
  for (const x of ok.slice(0, input.max ?? 6)) {
    const n = normalize(x.content);
    if (seen.has(n)) continue;
    seen.add(n);
    proposals.push({
      content: x.content,
      fromId: x.fromId,
      fromContent: byId.get(x.fromId) ?? '',
      rationale: x.rationale,
      duplicate: existing.includes(n),
    });
  }

  return {
    proposals,
    basedOn: base.map((b) => ({ id: b.id, content: b.content })),
    dropped,
    provider: r.provider,
    visibility,
  };
}

export interface AcceptInput {
  content: string;
  fromId: string;
  seeking: Seeking;
  difficulty: Difficulty;
  topic?: string | null;
  kind?: QuestionKind;
}

/**
 * 把一条提案收进题库。
 *
 * `source_type` 记成 `manual`，因为到这一步来源确实是你 ——
 * 你看过这道题并认为它会被问到。`source_ref` 把这个判断的依据写清楚：
 * 从哪道题扩展的、按哪一档生成的。三个月后你翻到这道题时，
 * 「它是怎么来的」和「谁说它会被问到」都还在。
 *
 * 可信度恒为 `unverified`，不接受调用方传入：它没有被任何一场真实面试验证过。
 */
export function acceptProposal(db: Db, input: AcceptInput): AddQuestionResult {
  const from = db
    .prepare('SELECT content, topic, kind FROM questions WHERE id = ?')
    .get(input.fromId) as { content: string; topic: string | null; kind: string | null } | undefined;
  if (!from) throw new NoBaseQuestions(`基础题 ${input.fromId} 不在题库里，这条提案没有来处`);

  return addQuestion(db, {
    content: input.content,
    topic: input.topic ?? from.topic ?? undefined,
    kind: (input.kind ?? from.kind ?? 'concept') as QuestionKind,
    difficulty: input.difficulty,
    sourceType: 'manual',
    sourceRef: `模型扩展自「${from.content.slice(0, 24)}」（${input.seeking} / ${input.difficulty}），我已确认`,
    credibility: 'unverified',
    appliesTo: [input.seeking],
    derivedFrom: input.fromId,
  });
}
