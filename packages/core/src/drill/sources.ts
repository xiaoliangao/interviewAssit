import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import type { Db } from '../db/index.js';
import { ALGO_CATEGORY, isSafeRel, kbRoot } from '../kb/layout.js';
import { writeFileAtomic } from '../util/atomic.js';
import { paths } from '../util/paths.js';
import { syncPractice, type CardVia } from './cards.js';
import { addQuestion, normalizeContent } from './index.js';
import { SYLLABUS, type QuestionKind } from './syllabus.js';
import { algoTopicOf, folderTopic, isAlgoTopic, isSyllabusTopic } from './topics.js';

/**
 * 题源：知识库里哪些笔记拿来出题、各算哪一块（DESIGN §9.7「从知识库出题」）。
 *
 * 别人的知识库和用户的不一样 —— 文件夹怎么分、哪些是学习笔记、哪些是投资计划和投递记录，App 猜不全。
 * 所以自动认（drill/topics.ts）之外留两个口子，**按文件夹**设：
 *
 *   - 不出题：这个文件夹（连同底下的）不进今日一组、不拿去请模型出题
 *   - 改主题：这个文件夹（连同底下的）归到提纲的哪一块
 *
 * 设的东西记在 App 自己的配置里（`config/practice.yaml`），**不写进知识库文件夹** —— 那是用户自己维护的。
 * 配置跟着文件夹走：换了知识库文件夹，旧的设置不套到新文件夹上
 */

interface RulesFile {
  root?: string;
  exclude?: string[];
  topics?: Record<string, string>;
}

export interface PracticeRules {
  exclude: string[];
  topics: Record<string, string>;
}

function rulesPath(): string {
  return path.join(path.dirname(paths.kbConfig), 'practice.yaml');
}

export function readPracticeRules(): PracticeRules {
  let raw: RulesFile | null = null;
  try { raw = YAML.parse(fs.readFileSync(rulesPath(), 'utf8')) as RulesFile | null; } catch { /* 没有、坏了都当没设过 */ }
  if (!raw || !raw.root || path.resolve(raw.root) !== path.resolve(kbRoot())) return { exclude: [], topics: {} };
  const ok = (p: unknown): p is string => typeof p === 'string' && (p === '' || isSafeRel(p));
  return {
    exclude: (raw.exclude ?? []).filter(ok),
    topics: Object.fromEntries(Object.entries(raw.topics ?? {}).filter(([k, v]) => ok(k) && typeof v === 'string' && v.trim()).map(([k, v]) => [k, v.trim()])),
  };
}

const under = (file: string, dir: string): boolean => dir === '' || file === dir || file.startsWith(`${dir}/`);

export class BadSourceRule extends Error {
  constructor(msg: string) {
    super(msg);
    this.name = 'BadSourceRule';
  }
}

/** 设一条：exclude true / false 打开或取消「不出题」；topic 改主题，resetTopic 改回自动认的；不给就不动 */
export function setSourceRule(db: Db, rule: { path: string; exclude?: boolean | null; topic?: string | null; resetTopic?: boolean | null }): PracticeSources {
  const p = rule.path.replace(/\/+$/, '');
  if (p !== '' && !isSafeRel(p)) throw new BadSourceRule('文件夹路径无效');
  const cur = readPracticeRules();
  const exclude = new Set(cur.exclude);
  const topics = { ...cur.topics };
  if (rule.exclude === true) exclude.add(p);
  if (rule.exclude === false) exclude.delete(p);
  if (rule.resetTopic) {
    delete topics[p];
  } else if (typeof rule.topic === 'string') {
    const t = rule.topic.trim();
    if (!t || t.length > 40) throw new BadSourceRule('主题名称无效');
    topics[p] = t;
  }
  const out: RulesFile = { root: path.resolve(kbRoot()), exclude: [...exclude].sort(), topics };
  writeFileAtomic(rulesPath(), YAML.stringify(out));
  return practiceSources(db);
}

// ── 套上设置之后的笔记和现成题 ─────────────────────────────────────────

export interface EffectiveNote {
  file: string;
  title: string;
  /** 套过设置的主题：手改的 → 自动认的 → 所在文件夹名 */
  topic: string;
  /** 主题是不是提纲里的一块 */
  syllabus: boolean;
  algo: boolean;
  chars: number;
  excluded: boolean;
}

export function effectiveNotes(db: Db, rules = readPracticeRules()): EffectiveNote[] {
  const overrideOf = (file: string): string | null => {
    let best: string | null = null;
    let len = -1;
    for (const [dir, t] of Object.entries(rules.topics)) {
      if (under(file, dir) && dir.length > len) { best = t; len = dir.length; }
    }
    return best;
  };
  return (db.prepare('SELECT file, title, topic, algo, chars FROM kb_notes ORDER BY file').all() as
    { file: string; title: string; topic: string | null; algo: number; chars: number }[]).map((r) => {
    const o = overrideOf(r.file);
    const topic = o ?? r.topic ?? folderTopic(r.file);
    return {
      file: r.file,
      title: r.title,
      topic,
      syllabus: isSyllabusTopic(topic),
      algo: o ? isAlgoTopic(o) : r.algo === 1,
      chars: r.chars,
      excluded: rules.exclude.some((d) => under(r.file, d)),
    };
  });
}

export interface EffectiveCard {
  id: string;
  file: string;
  title: string;
  line: number;
  via: CardVia;
  question: string;
  norm: string;
  answer: string | null;
  url: string | null;
  section: string | null;
  kind: QuestionKind;
  topic: string;
}

/** 参与出题的现成题（不出题的文件夹里的不算） */
export function effectiveCards(db: Db, notes = effectiveNotes(db)): EffectiveCard[] {
  const by = new Map(notes.map((n) => [n.file, n]));
  return (db.prepare('SELECT id, file, line, via, question, norm, answer, url, section FROM kb_cards ORDER BY file, line, seq').all() as
    Omit<EffectiveCard, 'title' | 'kind' | 'topic'>[]).flatMap((c) => {
    const n = by.get(c.file);
    if (!n || n.excluded) return [];
    const kind: QuestionKind = c.via === 'leetcode' || n.algo ? 'algorithm' : 'concept';
    // 力扣题出现在一篇八股笔记里（「手写 LRU」一节挂着 146 题）：题算算法题，主题不能跟着笔记叫「Redis」。
    // 笔记只认到笼统的「算法与数据结构」（一份题单）时按题名再认一次
    const topic = kind === 'algorithm' && (!isAlgoTopic(n.topic) || n.topic === ALGO_CATEGORY)
      ? (algoTopicOf(c.question) ?? ALGO_CATEGORY)
      : n.topic;
    return [{ ...c, title: n.title, kind, topic }];
  });
}

/** 题库里已有的题面（去空白标点）。现成题和它重了就不再收 */
export function bankNorms(db: Db): Set<string> {
  return new Set((db.prepare('SELECT content FROM questions').all() as { content: string }[]).map((q) => normalizeContent(q.content)));
}

const VIA_RANK: Record<CardVia, number> = { marker: 0, qa: 1, card: 1, heading: 2, leetcode: 2 };

/**
 * 从现成题里挑 n 道。
 *
 * 按主题轮着来：题库里这一块题越少越先上，同样少的照提纲的顺序 ——
 * 今天五道八股是五块各一道，不是 JavaGuide 第一篇的前五个标题。
 * 提纲里的几块轮完了才轮提纲外的（认不出主题、按文件夹名叫的）：那里常是投资计划、投递记录这类笔记，
 * 里面一句「现在该买入吗？」也是问句标题。整个知识库都认不出主题时（别人的笔记不按八股分），就只有它们，照样轮。
 * 一块里面：你自己在笔记里标了「面试」的、写成问答对的先上，问句标题和力扣题其次，再照笔记和行号的先后
 */
export function pickCards(db: Db, kind: QuestionKind, n: number, opts: { topic?: string | null; skip?: Set<string> } = {}): EffectiveCard[] {
  if (n <= 0) return [];
  const bank = bankNorms(db);
  const skip = opts.skip ?? new Set<string>();
  const pool = effectiveCards(db).filter((c) => c.kind === kind && !bank.has(c.norm) && !skip.has(c.norm) && (!opts.topic || c.topic === opts.topic));
  const byTopic = new Map<string, EffectiveCard[]>();
  for (const c of pool) byTopic.set(c.topic, [...(byTopic.get(c.topic) ?? []), c]);
  for (const list of byTopic.values()) list.sort((a, b) => VIA_RANK[a.via] - VIA_RANK[b.via] || (a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line));
  const inBank = new Map((db.prepare('SELECT topic, COUNT(*) n FROM questions WHERE kind = ? GROUP BY topic').all(kind) as { topic: string | null; n: number }[])
    .map((r) => [r.topic ?? '', r.n]));
  const order = SYLLABUS.map((t) => t.topic);
  const rank = (t: string): number => (order.includes(t) ? order.indexOf(t) : t === ALGO_CATEGORY ? order.length : order.length + 1);
  const topics = [...byTopic.keys()].sort((a, b) => (inBank.get(a) ?? 0) - (inBank.get(b) ?? 0) || rank(a) - rank(b) || a.localeCompare(b, 'zh'));
  const out: EffectiveCard[] = [];
  const taken = new Set<string>();
  for (const group of [topics.filter(isSyllabusTopic), topics.filter((t) => !isSyllabusTopic(t))]) {
    for (let round = 0; out.length < n; round++) {
      let any = false;
      for (const t of group) {
        const c = byTopic.get(t)![round];
        if (!c) continue;
        any = true;
        if (taken.has(c.norm)) continue;
        taken.add(c.norm);
        out.push(c);
        if (out.length >= n) break;
      }
      if (!any) break;
    }
  }
  return out;
}

/**
 * 把挑中的现成题收进题库。来源写一句真话：出自哪份笔记、哪一节、是笔记里本来就写好的题；
 * 参考答案是笔记原文（问句标题底下那一节），不是模型写的。可信度「未核实」—— 笔记是你从哪儿抄来的，App 不知道
 */
export function takeCards(db: Db, cards: EffectiveCard[]): string[] {
  return cards.map((c) => {
    const where = c.section ? `「${c.title}」› ${c.section}` : `「${c.title}」`;
    return addQuestion(db, {
      content: c.question,
      topic: c.topic,
      kind: c.kind,
      url: c.url,
      sourceType: 'manual',
      sourceRef: `知识库${where}（${c.file}），笔记里写好的题`,
      credibility: 'unverified',
      answerStandard: c.answer ? `摘自知识库${where}：\n${c.answer}` : undefined,
      answerStandardRefs: [c.file],
      kbPage: /^wiki\/.+\.md$/.test(c.file) ? c.file.slice(5, -3) : null,
      kbFile: c.file,
    }).id;
  });
}

/**
 * 提纲里点「加入 N 道」（这一块挑几道），或者看一份笔记时点「收进题库」（这一份写好的题全收）。
 * 不出题的文件夹里的题收不进来 —— 设了不出题就是不出
 */
export function takeCardsFor(db: Db, input: { kind?: QuestionKind | null; topic?: string | null; file?: string | null; count: number }): { added: number; ids: string[] } {
  syncPractice(db);
  const count = Math.max(1, Math.min(input.count, 50));
  let picked: EffectiveCard[];
  if (input.file) {
    const bank = bankNorms(db);
    const seen = new Set<string>();
    picked = effectiveCards(db).filter((c) => c.file === input.file && !bank.has(c.norm) && !seen.has(c.norm) && seen.add(c.norm)).slice(0, count);
  } else {
    picked = pickCards(db, input.kind ?? 'concept', count, { topic: input.topic ?? null });
  }
  const ids = takeCards(db, picked);
  return { added: ids.length, ids };
}

// ── 题源视图 ─────────────────────────────────────────────────────────

export interface PracticeSourceDir {
  path: string;
  name: string;
  depth: number;
  notes: number;
  /** 还没收进题库的现成题 */
  concept: number;
  algorithm: number;
  /** 底下的笔记大多（六成以上）归哪一块；几块混着的（raw/ 这种总文件夹）是 null，界面上说「按笔记」 */
  topic: string | null;
  /** 在这一层手改的主题；没改是 null */
  override: string | null;
  /** 这一层或上面哪一层设了不出题 */
  excluded: boolean;
  /** 不出题是不是设在这一层（是才能在这一层取消） */
  ownExcluded: boolean;
}

export interface PracticeSourceTopic {
  topic: string;
  kind: QuestionKind;
  syllabus: boolean;
  notes: number;
  /** 还没收进题库的现成题 */
  cards: number;
}

export interface PracticeSources {
  ready: boolean;
  notes: number;
  /** 参与出题的现成题（没收进题库的） */
  cards: { concept: number; algorithm: number };
  /** 现成题里已经收进题库的 */
  taken: number;
  /** 设成不出题的文件夹里的现成题 */
  excludedCards: number;
  dirs: PracticeSourceDir[];
  topics: PracticeSourceTopic[];
  /** 改主题时能选的：提纲里的每一块 */
  topicChoices: string[];
}

export function practiceSources(db: Db): PracticeSources {
  syncPractice(db);
  const rules = readPracticeRules();
  const notes = effectiveNotes(db, rules);
  const all = (db.prepare('SELECT file, via, norm FROM kb_cards').all() as { file: string; via: CardVia; norm: string }[]);
  const cards = effectiveCards(db, notes);
  const bank = bankNorms(db);
  const fresh = cards.filter((c) => !bank.has(c.norm));
  const noteBy = new Map(notes.map((n) => [n.file, n]));

  // 文件夹：每份笔记的每一层上级都算一个，先序排
  type Agg = { notes: number; concept: number; algorithm: number; topics: Map<string, number> };
  const agg = new Map<string, Agg>();
  const bump = (dir: string): Agg => {
    let a = agg.get(dir);
    if (!a) { a = { notes: 0, concept: 0, algorithm: 0, topics: new Map() }; agg.set(dir, a); }
    return a;
  };
  const dirsOf = (file: string): string[] => {
    const segs = file.split('/').slice(0, -1);
    return segs.map((_, i) => segs.slice(0, i + 1).join('/'));
  };
  for (const n of notes) for (const d of dirsOf(n.file)) { const a = bump(d); a.notes++; a.topics.set(n.topic, (a.topics.get(n.topic) ?? 0) + 1); }
  // 不出题的文件夹里的现成题也照样数出来 —— 不然取消「不出题」之前看不出那里有多少题
  for (const c of all) {
    const n = noteBy.get(c.file);
    if (!n || bank.has(c.norm)) continue;
    const kind = c.via === 'leetcode' || n.algo ? 'algorithm' : 'concept';
    for (const d of dirsOf(c.file)) bump(d)[kind]++;
  }
  const dirs: PracticeSourceDir[] = [...agg.entries()]
    .sort(([a], [b]) => {
      const pa = a.split('/');
      const pb = b.split('/');
      for (let i = 0; i < Math.min(pa.length, pb.length); i++) {
        if (pa[i] !== pb[i]) return pa[i]!.localeCompare(pb[i]!, 'zh');
      }
      return pa.length - pb.length;
    })
    .map(([dir, a]) => ({
      path: dir,
      name: dir.slice(dir.lastIndexOf('/') + 1),
      depth: dir.split('/').length - 1,
      notes: a.notes,
      concept: a.concept,
      algorithm: a.algorithm,
      topic: ((top) => (top && top[1] >= a.notes * 0.6 ? top[0] : null))([...a.topics.entries()].sort((x, y) => y[1] - x[1])[0]),
      override: rules.topics[dir] ?? null,
      excluded: rules.exclude.some((d) => under(dir, d)),
      ownExcluded: rules.exclude.includes(dir),
    }));

  const topicAgg = new Map<string, PracticeSourceTopic>();
  for (const n of notes) {
    if (n.excluded) continue;
    const t = topicAgg.get(n.topic) ?? { topic: n.topic, kind: n.algo ? 'algorithm' : 'concept', syllabus: n.syllabus, notes: 0, cards: 0 };
    t.notes++;
    topicAgg.set(n.topic, t);
  }
  for (const c of fresh) {
    const t = topicAgg.get(c.topic) ?? { topic: c.topic, kind: c.kind, syllabus: isSyllabusTopic(c.topic), notes: 0, cards: 0 };
    t.cards++;
    topicAgg.set(c.topic, t);
  }
  const order = SYLLABUS.map((t) => t.topic);
  const topics = [...topicAgg.values()].sort((a, b) =>
    Number(b.syllabus) - Number(a.syllabus)
    || (a.syllabus ? (order.indexOf(a.topic) < 0 ? 999 : order.indexOf(a.topic)) - (order.indexOf(b.topic) < 0 ? 999 : order.indexOf(b.topic)) : b.cards - a.cards));

  return {
    ready: notes.length > 0,
    notes: notes.filter((n) => !n.excluded).length,
    cards: { concept: fresh.filter((c) => c.kind === 'concept').length, algorithm: fresh.filter((c) => c.kind === 'algorithm').length },
    taken: cards.length - fresh.length,
    excludedCards: all.filter((c) => noteBy.get(c.file)?.excluded).length,
    dirs,
    topics,
    topicChoices: [...SYLLABUS.map((t) => t.topic), ALGO_CATEGORY],
  };
}
