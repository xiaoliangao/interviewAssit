import type { Db } from '../db/index.js';
import { newId } from '../util/hash.js';
import { gradeQuestion } from './index.js';
import { bankNorms, effectiveCards, effectiveNotes } from './sources.js';
import type { Grade } from './sm2.js';
import { SYLLABUS, syllabusFor, type QuestionKind, type SyllabusTopic } from './syllabus.js';

/**
 * 专项练习（DESIGN §9.4）。
 *
 * 和「今天该复习什么」是两个入口，回答两个不同的问题：
 *   复习 = 系统说了算（到期驱动）
 *   练习 = 你说了算（「今天就练 DP」，不管到不到期）
 *
 * 但结果回流到同一张 reviews 表。两套互不知情的记录会让
 * 「我到底会不会这道题」有两个答案，那比没有记录更糟。
 */

// ── 提纲与题库怎么对上 ────────────────────────────────────────────────

function norm(s: string): string {
  return s.replace(/\s+/g, '').toLowerCase();
}

/**
 * 一个提纲条目认哪些 topic 字符串。
 *
 * 人手填 topic 时会写「MySQL索引」「JVM」「动态规划/背包」，
 * 而提纲里写的是「MySQL」「Java 与 JVM」「动态规划」。要求完全相等的话，
 * 覆盖度会永远显示 0 —— 一个永远显示 0 的指标等于没有这个指标。
 *
 * 所以按「关键词包含」匹配，但长度小于 2 的键只认全等：
 * 提纲里有个条目就叫「图」，不做这个限制的话「图片上传优化」会被算进图论。
 */
function keysOf(t: SyllabusTopic): string[] {
  const parts = t.topic.split(/[与/、]/).map((s) => norm(s)).filter((s) => s.length > 0);
  return [...new Set([norm(t.topic), ...parts])];
}

export function matchTopic(questionTopic: string | null, t: SyllabusTopic): boolean {
  if (!questionTopic) return false;
  const q = norm(questionTopic);
  return keysOf(t).some((k) => (k.length < 2 ? q === k : q.includes(k)));
}

/** 这道题属于提纲里的哪一条；都不属于就是 null（会进「提纲外」那一组）。 */
export function topicOf(questionTopic: string | null, kind: QuestionKind): string | null {
  const hit = SYLLABUS.filter((t) => t.kind === kind).find((t) => matchTopic(questionTopic, t));
  return hit?.topic ?? null;
}

// ── 覆盖看板 ──────────────────────────────────────────────────────────

export interface TopicCoverage {
  topic: string;
  points: string[];
  /** 库里落在这一块的题数。0 就是「这块你一道题都没有」 */
  total: number;
  due: number;
  /** 连续答对、间隔已经拉开的 */
  solid: number;
  /** 上次没答上来的 */
  weak: number;
  /** 其中来自真实面试的 —— 这一块被真的考过几次 */
  real: number;
  lastPracticedAt: string | null;
  /**
   * 知识库里归在这一块的笔记数（DESIGN §9.7，页面和资料都算，不出题的文件夹不算）。
   * 「一道题都没有，但知识库里有 3 篇」是能立刻行动的 —— 从那几篇出题
   */
  kbNotes: number;
  /** 这一块知识库笔记里写好、还没收进题库的题 —— 「加入」一下就进题库 */
  kbCards: number;
}

export interface PracticeBoard {
  kind: QuestionKind;
  topics: TopicCoverage[];
  /** 不在提纲里的 topic。不并进「未分类」是因为它们往往是你自己的主线 */
  offSyllabus: TopicCoverage[];
  total: number;
  due: number;
  /** 一道题都没有的提纲条目数 —— 库空时唯一有信息量的数字 */
  emptyTopics: number;
}

interface QRow {
  id: string;
  topic: string | null;
  kind: string;
  origin: string | null;
  repetitions: number;
  interval_days: number;
  last_grade: number | null;
  next_review_at: string;
  source_type: string;
  last_attempt: string | null;
}

function loadRows(db: Db, kind: QuestionKind): QRow[] {
  return db
    .prepare(
      `SELECT q.id, q.topic, q.kind, q.source_type,
              r.origin, r.repetitions, r.interval_days, r.last_grade, r.next_review_at,
              (SELECT MAX(created_at) FROM practice_attempts a WHERE a.question_id = q.id) last_attempt
         FROM questions q JOIN reviews r ON r.question_id = q.id
        WHERE q.kind = ?`,
    )
    .all(kind) as QRow[];
}

function summarize(topic: string, points: string[], rows: QRow[], now: string, kb = { notes: 0, cards: 0 }): TopicCoverage {
  return {
    kbNotes: kb.notes,
    kbCards: kb.cards,
    topic,
    points,
    total: rows.length,
    due: rows.filter((r) => r.next_review_at <= now).length,
    solid: rows.filter((r) => r.repetitions >= 2 && (r.last_grade ?? 0) >= 4).length,
    weak: rows.filter((r) => r.last_grade !== null && r.last_grade < 3).length,
    real: rows.filter((r) => r.origin === 'real_interview' || r.source_type === 'real_interview').length,
    lastPracticedAt: rows.map((r) => r.last_attempt).filter(Boolean).sort().pop() ?? null,
  };
}

export function practiceBoard(
  db: Db,
  kind: QuestionKind,
  roles: string[] = [],
  now = new Date(),
): PracticeBoard {
  const iso = now.toISOString();
  const rows = loadRows(db, kind);
  const outline = syllabusFor(kind, roles);

  // 知识库那一侧按套过「题源」设置的主题数（索引由每日一组、题源那几处同步，这里只读）
  const notes = effectiveNotes(db).filter((n) => !n.excluded && n.algo === (kind === 'algorithm'));
  const bank = bankNorms(db);
  const cards = effectiveCards(db).filter((c) => c.kind === kind && !bank.has(c.norm));
  const kbOf = (match: (topic: string) => boolean) => ({
    notes: notes.filter((n) => match(n.topic)).length,
    cards: cards.filter((c) => match(c.topic)).length,
  });
  const claimed = new Set<string>();
  const kbClaimed = new Set<string>();
  const topics = outline.map((t) => {
    const mine = rows.filter((r) => matchTopic(r.topic, t));
    for (const m of mine) claimed.add(m.id);
    // 知识库的主题是按提纲的名字认出来的（或者在「题源」里从提纲里选的），对名字就够；
    // 用 matchTopic 的包含关系的话，叫 algo 的文件夹会被认成 Go
    const hit = (topic: string): boolean => topic === t.topic;
    for (const c of cards) if (hit(c.topic)) kbClaimed.add(c.topic);
    for (const n of notes) if (hit(n.topic)) kbClaimed.add(n.topic);
    return summarize(t.topic, t.points, mine, iso, kbOf(hit));
  });

  // 提纲外的按原样分组，绝不并成一个「其它」——
  // 那里面常常是你简历上的主线技术，合并掉就再也看不见了。
  const rest = rows.filter((r) => !claimed.has(r.id));
  const byTopic = new Map<string, QRow[]>();
  for (const r of rest) {
    const k = r.topic?.trim() || '(未分类)';
    byTopic.set(k, [...(byTopic.get(k) ?? []), r]);
  }
  const offSyllabus = [...byTopic.entries()]
    .map(([k, v]) => summarize(k, [], v, iso, kbOf((t) => t === k)))
    .sort((a, b) => b.total - a.total);
  // 只在知识库里有写好的题、题库里一道都没有的那几块（文件夹名、「算法与数据结构」）也列出来，排在最后
  const kbOnly = [...new Set(cards.map((c) => c.topic))].filter((t) => !kbClaimed.has(t) && !byTopic.has(t));
  for (const t of kbOnly.sort((a, b) => a.localeCompare(b, 'zh'))) offSyllabus.push(summarize(t, [], [], iso, kbOf((x) => x === t)));

  return {
    kind,
    topics,
    offSyllabus,
    total: rows.length,
    due: rows.filter((r) => r.next_review_at <= iso).length,
    emptyTopics: topics.filter((t) => t.total === 0).length,
  };
}

// ── 练习队列 ──────────────────────────────────────────────────────────

export interface PracticeItem {
  id: string;
  content: string;
  topic: string | null;
  kind: string;
  difficulty: string | null;
  url: string | null;
  sourceType: string;
  sourceRef: string;
  credibility: string;
  answerStandard: string | null;
  answerMine: string | null;
  origin: string | null;
  repetitions: number;
  nextReviewAt: string;
  /** 今天到不到期。没到期也能练，但记分方式不同 —— 见 recordAttempt */
  due: boolean;
  attempts: number;
  lastGrade: number | null;
  /** 出自知识库的哪一页。练的时候能点回去看 */
  kbPage: string | null;
  /** 出自知识库的哪份笔记（页面是 wiki/…） */
  kbFile: string | null;
}

export interface PracticeQuery {
  kind: QuestionKind;
  /** 提纲条目名或自定义 topic；不传 = 这一类全部 */
  topic?: string | null;
  difficulty?: string | null;
  /** 只练没答上来过的 */
  weakOnly?: boolean;
  limit?: number;
  /**
   * 只练这几道，按给的顺序（每日一组）。给了就不看 kind / topic —— 每日一组里八股和算法混在一起，
   * 顺序是组卷时定的，这里再排一遍就把「到期的先上」那条规则打乱了
   */
  ids?: string[] | null;
}

/**
 * 练习队列的排序。
 *
 * 到期的排前面（否则「练习」会把复习计划晾着），
 * 同为到期时真实面试的优先 —— 那是有人真的拿它筛过你。
 * 都没到期时，挑最久没练过的，而不是随机 —— 随机会让你反复撞见同几道。
 */
export function practiceQueue(db: Db, q: PracticeQuery, now = new Date()): PracticeItem[] {
  const iso = now.toISOString();
  if (q.ids?.length) {
    const marks = q.ids.map(() => '?').join(',');
    const byId = new Map((db.prepare(
      `SELECT q.*, r.origin, r.repetitions, r.last_grade, r.next_review_at,
              (SELECT COUNT(*) FROM practice_attempts a WHERE a.question_id = q.id) attempts
         FROM questions q JOIN reviews r ON r.question_id = q.id WHERE q.id IN (${marks})`,
    ).all(...q.ids) as any[]).map((r) => [r.id, r]));
    return q.ids.map((id) => byId.get(id)).filter(Boolean).map((r) => toItem(r, iso));
  }
  const rows = db
    .prepare(
      `SELECT q.*, r.origin, r.repetitions, r.last_grade, r.next_review_at,
              (SELECT COUNT(*) FROM practice_attempts a WHERE a.question_id = q.id) attempts,
              (SELECT MAX(created_at) FROM practice_attempts a WHERE a.question_id = q.id) last_attempt
         FROM questions q JOIN reviews r ON r.question_id = q.id
        WHERE q.kind = ?`,
    )
    .all(q.kind) as any[];

  const outline = SYLLABUS.filter((t) => t.kind === q.kind);
  let list = rows;
  if (q.topic) {
    const t = outline.find((x) => x.topic === q.topic);
    list = t
      ? list.filter((r) => matchTopic(r.topic, t))
      : list.filter((r) => (r.topic?.trim() || '(未分类)') === q.topic);
  }
  if (q.difficulty) list = list.filter((r) => r.difficulty === q.difficulty);
  if (q.weakOnly) list = list.filter((r) => r.last_grade !== null && r.last_grade < 3);

  list.sort((a, b) => {
    const ad = a.next_review_at <= iso ? 0 : 1;
    const bd = b.next_review_at <= iso ? 0 : 1;
    if (ad !== bd) return ad - bd;
    if (ad === 0) {
      const w = (o: string | null): number =>
        o === 'real_interview' ? 0 : o === 'claim_derived' ? 1 : 2;
      if (w(a.origin) !== w(b.origin)) return w(a.origin) - w(b.origin);
      return a.next_review_at < b.next_review_at ? -1 : 1;
    }
    return (a.last_attempt ?? '') < (b.last_attempt ?? '') ? -1 : 1;
  });

  return list.slice(0, q.limit ?? 30).map((r) => toItem(r, iso));
}

function toItem(r: any, iso: string): PracticeItem {
  return {
    id: r.id,
    content: r.content,
    topic: r.topic,
    kind: r.kind,
    difficulty: r.difficulty,
    url: r.url,
    sourceType: r.source_type,
    sourceRef: r.source_ref,
    credibility: r.credibility,
    answerStandard: r.answer_standard,
    answerMine: r.answer_mine,
    origin: r.origin,
    repetitions: r.repetitions,
    nextReviewAt: r.next_review_at,
    due: r.next_review_at <= iso,
    attempts: r.attempts,
    lastGrade: r.last_grade,
    kbPage: r.kb_page ?? null,
    kbFile: r.kb_file ?? null,
  };
}

// ── 记一次练习 ────────────────────────────────────────────────────────

export interface AttemptInput {
  questionId: string;
  grade: Grade;
  /** 算法题才填。八股题计时没有意义 —— 想久一点不等于答得差 */
  seconds?: number | null;
  note?: string;
}

export interface AttemptResult {
  /** 这次是否改动了复习计划 */
  counted: boolean;
  reason: string;
  dueInDays?: number;
  nextReviewAt?: string;
}

/**
 * 记一次练习。
 *
 * 核心规则：提前练对了不算数，提前练错了算数。
 *
 * 没到期就把题翻出来练，答得好很可能只是因为刚看过 —— 这种「对」拿去
 * 延长间隔，等于用刚背下来的印象换掉真正的记忆检验，SM-2 会被你自己刷爆。
 * 但答不上来是实打实的证据：说明你以为记住的其实没记住，那必须立刻
 * 反映到复习计划里。
 *
 * 两边都记一条 attempt —— 历史是完整的，只是不都影响下次什么时候再来。
 */
export function recordAttempt(db: Db, input: AttemptInput, now = new Date()): AttemptResult {
  const row = db
    .prepare('SELECT next_review_at FROM reviews WHERE question_id = ?')
    .get(input.questionId) as { next_review_at: string } | undefined;
  if (!row) throw new Error(`题目 ${input.questionId} 没有复习记录`);

  const isDue = row.next_review_at <= now.toISOString();
  const failed = input.grade < 3;
  const counted = isDue || failed;

  db.prepare(
    `INSERT INTO practice_attempts (id, question_id, grade, seconds, note, counted, created_at)
     VALUES (?,?,?,?,?,?,?)`,
  ).run(
    newId('at_'),
    input.questionId,
    input.grade,
    input.seconds ?? null,
    input.note?.trim() || null,
    counted ? 1 : 0,
    now.toISOString(),
  );

  if (!counted) {
    return {
      counted: false,
      reason: '该题尚未到复习日，提前答对不会改变下次复习时间。',
    };
  }
  const g = gradeQuestion(db, input.questionId, input.grade, now);
  return {
    counted: true,
    reason: isDue ? '已计入复习计划' : '提前练习未答出，复习时间已提前',
    dueInDays: g.dueInDays,
    nextReviewAt: g.nextReviewAt,
  };
}

export interface AttemptRow {
  id: string;
  grade: number;
  seconds: number | null;
  note: string | null;
  counted: boolean;
  createdAt: string;
}

/** 一道题的练习史。回答「我是不是每次都栽在同一个地方」。 */
export function attemptHistory(db: Db, questionId: string, limit = 20): AttemptRow[] {
  return (
    db
      .prepare(
        // rowid 兜底不是形式：同一分钟内连着练两次，created_at 会完全相等，
        // 只按它排序的话「最近一次」是插入顺序里的第一条 —— 正好是最旧的那条。
        `SELECT id, grade, seconds, note, counted, created_at
           FROM practice_attempts WHERE question_id = ?
          ORDER BY created_at DESC, rowid DESC LIMIT ?`,
      )
      .all(questionId, limit) as any[]
  ).map((r) => ({
    id: r.id,
    grade: r.grade,
    seconds: r.seconds,
    note: r.note,
    counted: r.counted === 1,
    createdAt: r.created_at,
  }));
}
