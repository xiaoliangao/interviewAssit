import type { Metric } from '@assit/contract';
import type { Db } from '../db/index.js';
import { attr, type StoredAttrs } from '../jobs/parse.js';
import { renderMetric } from '../resume/guard.js';
import { frozenPrepPack, type FrozenClaim } from './prep.js';
import { allReadiness } from './readiness.js';
import { addTurn, startSession } from './session.js';

/**
 * 模拟面试的出题（DESIGN §2.2 复盘 · 模拟面试 / plan S3.2）。
 *
 * ## 为什么是「挑」不是「生成」
 *
 * 一场面试之所以像面试，是因为面试官手里拿着**你的简历**和**这个岗位的 JD**，
 * 而不是因为他会随机造题。所以这一层是确定性选题：题目的来源全都是库里
 * 已经存在的东西 —— 你采用的那版简历上的主张、这个岗位 JD 解析出的技术要求、
 * 你答错过的题、你自己录进去的题库。
 *
 * 让模型来「生成一套面试题」的坏处不是它做不到，是你没法回答
 * 「它为什么问我这道」。而那恰恰是模拟面试唯一的价值 ——
 * 一道问到你简历软肋上的题，和一道从八股册子里抽的题，练的不是一件事。
 *
 * 追问（听完你的回答再决定下一句问什么）确实需要模型，那是这条链路的
 * 第二步，接在这一层之上，不替换它。
 *
 * ## 顺序照着真实面试来
 *
 * 自我介绍 → 简历深挖 → JD 要求的技术 → JD 要求但你没有的 → 你答错过的 → 反问。
 * 这个顺序不是装饰：真实面试里前三题决定了后面往哪问，而「JD 要求你没有」
 * 那一类几乎一定会被问到，很多人恰恰没准备过。
 */

export type MockSource = 'opener' | 'claim' | 'stack' | 'gap' | 'weak' | 'library' | 'closer';

export const MOCK_SOURCE_LABEL: Record<MockSource, string> = {
  opener: '开场',
  claim: '简历深挖',
  stack: 'JD 要求的技术',
  gap: 'JD 要求但你没写',
  weak: '你答错过的',
  library: '题库',
  closer: '反问',
};

export interface MockQuestion {
  source: MockSource;
  content: string;
  /** 面试官为什么问你这道。指回它的依据，不是一句套话 */
  why: string;
  claimId: string | null;
  /** 题库里的那道题。答完可以直接更新它的复习排期 */
  questionId: string | null;
  difficulty: 'easy' | 'medium' | 'hard' | null;
}

export interface MockPlan {
  jobId: string | null;
  company: string | null;
  title: string | null;
  resumeVersionId: string | null;
  seeking: string;
  questions: MockQuestion[];
  /** 按哪一版备战包出的题。null = 按当前岗位与采用中的简历 */
  prepPackId: string | null;
  /** 这套题是按哪份材料出的 —— 界面要说清楚 */
  basedOn: 'prep_pack' | 'live';
  /** 备战包是第几版（basedOn = prep_pack 时才有） */
  prepRevision: number | null;
  /**
   * 没凑够题时缺的是什么。
   *
   * 一场只有三道题的模拟必须有解释 —— 否则你会以为是这个功能坏了，
   * 而真实原因通常是「这个岗位还没打分」或者「题库是空的」，都是能修的。
   */
  shortfall: string[];
}

export interface PlanMockInput {
  /** 按这个岗位出题。不传就是通用场，只能从题库和错题里挑 */
  jobId?: string | null;
  /** 按这一版简历出题。不传就用这个岗位已采用的那一版 */
  resumeVersionId?: string | null;
  seeking?: string;
  /** 总题量。不传按招聘类型定 */
  rounds?: number;
  /**
   * 按这一版备战包出题（plan S2.3）。给了就**不读**当前的岗位、打分、主张、JD 属性，
   * 全部从冻结物取 —— 准备的对象是投递当时那份材料，不是之后改过的。
   * 题库那几类（错题、补题）照旧读当前：错题是关于你现在的
   */
  prepPackId?: string | null;
}

/** 冻结的主张换成出题用的那一行。指标写成人读的一句，没有就是 null（不出那道「这个数怎么测的」） */
function claimRowOf(c: FrozenClaim): ClaimRow {
  const metrics = c.metrics
    .filter((m) => m.name)
    .map((m) => `${m.name} ${m.before ?? ''}${m.before !== null ? ' → ' : ''}${m.after ?? ''}${m.unit ?? ''}`.trim());
  return {
    id: c.id,
    source_fact: c.sourceFact,
    candidate_wording: c.wording,
    responsibility_level: c.level,
    boundary: c.boundary,
    metrics: metrics.length > 0 ? metrics.join('；') : null,
    interview_details: Object.keys(c.details).length > 0 ? JSON.stringify(c.details) : null,
  };
}

/**
 * 题量按招聘类型分档。
 *
 * 实习面两轮、每轮半小时，社招四轮、每轮一小时 —— 用同一个题量模拟，
 * 一头练不完一头不够练（和 rubric 权重、SM-2 节奏同一个口径）。
 */
const ROUNDS: Record<string, number> = { 实习: 8, 校招: 10, 社招: 12 };

/** 这一档最该练的难度。社招不问「什么是索引」，实习不问「怎么设计分库分表」 */
const TIER_DIFFICULTY: Record<string, ('easy' | 'medium' | 'hard')[]> = {
  实习: ['easy', 'medium'],
  校招: ['easy', 'medium', 'hard'],
  社招: ['medium', 'hard'],
};

interface ClaimRow {
  id: string;
  source_fact: string;
  candidate_wording: string | null;
  responsibility_level: string;
  boundary: string;
  metrics: string | null;
  interview_details: string | null;
}

/**
 * 从一条主张长出追问。
 *
 * 全部是模板套真实字段，不调模型：问题的依据必须能指回账本里的某一行，
 * 否则「它为什么问我这道」就没有答案了（§8.2）。
 */
/**
 * 指标列写成一句能念出来的话，没有可问的就 null。
 *
 * 库里 `claims.metrics` 是 sync 写进去的 JSON 数组（和 `listClaims` 读它的口径一致）。
 * 以前这里把原文直接塞进题面，于是一条没有指标的主张会被问
 * 「你提到「[]」，这个数是怎么测出来的」—— 面试官不会念 JSON。
 * 「待补」的指标也不问：那个数还没核实，简历上也不会出现它，追问它的口径没有意义。
 * 冻结包那一支（claimRowOf）传进来的已经是拼好的人话，不是 JSON，原样用。
 */
function metricsPhrase(raw: string | null): string | null {
  const t = raw?.trim();
  if (!t) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(t);
  } catch {
    return t.slice(0, 60);
  }
  if (!Array.isArray(parsed)) return t.slice(0, 60);
  const confirmed = (parsed as Metric[]).filter(
    (m) => m && typeof m.name === 'string' && m.status !== '待补' && m.after !== null && m.after !== undefined,
  );
  if (confirmed.length === 0) return null;
  return confirmed.slice(0, 2).map(renderMetric).join('；').slice(0, 60);
}

function claimProbes(c: ClaimRow, notReady = false): MockQuestion[] {
  const what = c.candidate_wording ?? c.source_fact;
  const short = what.length > 40 ? `${what.slice(0, 40)}…` : what;
  const out: MockQuestion[] = [];
  // 上次没讲清的主张先问，并且说出来为什么先问它 —— 不是随机，是你欠着的那一道
  const again = notReady ? '你上次没讲清这条。' : '';

  out.push({
    source: 'claim',
    content: `简历上写着「${short}」。这件事你具体做了哪一部分？`,
    why: `${again}这条主张在账本里记的责任是「${c.responsibility_level}」，面试官会先确认边界`,
    claimId: c.id,
    questionId: null,
    difficulty: 'medium',
  });

  const metric = metricsPhrase(c.metrics);
  if (metric) {
    out.push({
      source: 'claim',
      // 数字是简历上最容易被追的东西 —— 说不清怎么测的，整条主张都会被打折
      content: `你提到「${metric}」，这个数是怎么测出来的？基线是什么？`,
      why: '带数字的主张一定会被追问口径，这是简历上最容易塌的一处',
      claimId: c.id,
      questionId: null,
      difficulty: 'hard',
    });
  }

  if (c.boundary.trim()) {
    out.push({
      source: 'claim',
      content: `这个项目里，哪些部分不是你做的？当时是谁在负责？`,
      why: `账本里写的边界是「${c.boundary.trim().slice(0, 40)}」，答得含糊会被当成夸大`,
      claimId: c.id,
      questionId: null,
      difficulty: 'medium',
    });
  }

  return out;
}

interface LibRow {
  id: string;
  content: string;
  topic: string | null;
  difficulty: string | null;
  source_ref: string;
}

function libQuestion(r: LibRow, source: MockSource, why: string): MockQuestion {
  return {
    source,
    content: r.content,
    why,
    claimId: null,
    questionId: r.id,
    difficulty: (r.difficulty as 'easy' | 'medium' | 'hard' | null) ?? null,
  };
}

export function planMock(db: Db, input: PlanMockInput = {}): MockPlan {
  const seeking = input.seeking ?? '社招';
  const rounds = input.rounds ?? ROUNDS[seeking] ?? 10;
  const wantDiff = TIER_DIFFICULTY[seeking] ?? ['medium'];
  const shortfall: string[] = [];

  let company: string | null = null;
  let title: string | null = null;
  let attrs: StoredAttrs | undefined;
  let hardGaps: string[] = [];
  let jobId: string | null = input.jobId ?? null;

  // 按备战包出题：岗位、打分、主张、JD 属性全从冻结物来，这一支不碰那几张表
  const pack = input.prepPackId ? frozenPrepPack(db, input.prepPackId) : null;
  if (pack) {
    company = pack.application.company;
    title = pack.application.title;
    attrs = pack.attrs ?? undefined;
    hardGaps = pack.score?.hardGaps ?? [];
    if (!pack.score) shortfall.push('投的时候没打分，所以「JD 要求但你没写」那一类题出不来。');
    // 会话要挂回岗位，从挂牌上取 —— postings 不会变，和 jobs 当前的属性无关
    jobId = (db
      .prepare('SELECT p.job_id FROM applications a JOIN postings p ON p.id = a.posting_id WHERE a.id = ?')
      .get(pack.application.id) as { job_id: string } | undefined)?.job_id ?? null;
  } else if (input.jobId) {
    const j = db
      .prepare(
        `SELECT c.canonical_name company, j.title_raw title, j.attrs
           FROM jobs j JOIN companies c ON c.id = j.company_id WHERE j.id = ?`,
      )
      .get(input.jobId) as { company: string; title: string; attrs: string } | undefined;
    if (!j) throw new Error(`找不到岗位 ${input.jobId}`);
    company = j.company;
    title = j.title;
    try {
      attrs = JSON.parse(j.attrs) as StoredAttrs;
    } catch {
      // attrs 坏了不该让整场模拟开不起来 —— 少一类题而已
      attrs = undefined;
    }
    const sc = db
      .prepare(
        `SELECT trace_json trace FROM job_scores WHERE job_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1`,
      )
      .get(input.jobId) as { trace: string } | undefined;
    if (!sc) shortfall.push('这个岗位还没打分，所以「JD 要求但你没写」那一类题出不来。去岗位池点一下「打分」。');
    else {
      try {
        hardGaps = (JSON.parse(sc.trace) as { hard_gaps?: string[] }).hard_gaps ?? [];
      } catch {
        hardGaps = [];
      }
    }
  }

  // 用哪一版简历：备战包里那一版 > 显式指定 > 这个岗位已采用的那一版
  let versionId = pack ? pack.resume.versionId : (input.resumeVersionId ?? null);
  if (!pack && !versionId && input.jobId) {
    const v = db
      .prepare(
        `SELECT id FROM resume_versions WHERE job_id = ? AND adopted_at IS NOT NULL
          ORDER BY adopted_at DESC LIMIT 1`,
      )
      .get(input.jobId) as { id: string } | undefined;
    versionId = v?.id ?? null;
  }

  const questions: MockQuestion[] = [];

  // ① 开场。带上岗位名 —— 一句「介绍一下自己」和「我们这次招的是 X，
  //    你介绍一下自己」，你会准备的内容完全不同
  questions.push({
    source: 'opener',
    content: title
      ? `我们这次招的是「${title}」。先花两分钟做个自我介绍吧。`
      : '先花两分钟做个自我介绍吧。',
    why: '几乎每一场都以它开头，而它是唯一一道你能完全准备好的题',
    claimId: null,
    questionId: null,
    difficulty: null,
  });

  // ② 简历深挖。只问这一版简历上真的写了的主张 ——
  //    问一条你没写进去的经历，那不是模拟，是抽查
  if (versionId || pack) {
    const claims = pack
      // 材料是当时的：主张用冻结的那一份，不回头读 claims 表
      ? pack.claims.map(claimRowOf)
      : (db
          .prepare(
            `SELECT DISTINCT c.id, c.source_fact, c.candidate_wording, c.responsibility_level,
                    c.boundary, c.metrics, c.interview_details
               FROM resume_bullets b JOIN claims c ON c.id = b.claim_id
              WHERE b.resume_version_id = ?
              ORDER BY b.sort_order`,
          )
          .all(versionId) as ClaimRow[]);
    if (claims.length === 0) shortfall.push('这一版简历上没有挂主张，简历深挖那一类题出不来。');
    // 准备度 failed / shaky 的排前面，其余保持简历上的顺序（sort 是稳定的）。
    // 按备战包出题时也用**当前**准备度：材料是当时的，「你现在哪条讲不清」是现在的
    const ready = allReadiness(db);
    const notReady = (id: string) => {
      const st = ready.get(id)?.state;
      return st === 'failed' || st === 'shaky';
    };
    const ordered = [...claims].sort((a, b) => Number(notReady(b.id)) - Number(notReady(a.id)));
    for (const c of ordered) questions.push(...claimProbes(c, notReady(c.id)));
  } else {
    shortfall.push(
      input.jobId
        ? '这个岗位还没采用任何一版简历，所以不会问你简历上的东西。去岗位抽屉里生成并采用一版。'
        : '没指定简历版本，所以不会问你简历上的东西。',
    );
  }

  const used = new Set<string>();

  // ③ JD 要求的技术 × 你题库里有的题。
  //    这是「根据岗位不同，面试内容不同」最直接的那一层
  const techs = (attr<string[]>(attrs, 'tech_stack' as never).value ?? []).filter(Boolean);
  for (const t of techs) {
    const rows = db
      .prepare(
        `SELECT q.id, q.content, q.topic, q.difficulty, q.source_ref
           FROM questions q
          WHERE (q.topic LIKE ? OR q.content LIKE ?)
            AND (q.difficulty IS NULL OR q.difficulty IN (${wantDiff.map(() => '?').join(',')}))
          ORDER BY (q.source_type = 'real_interview') DESC, q.collected_at DESC
          LIMIT 2`,
      )
      .all(`%${t}%`, `%${t}%`, ...wantDiff) as LibRow[];
    for (const r of rows) {
      if (used.has(r.id)) continue;
      used.add(r.id);
      questions.push(libQuestion(r, 'stack', `JD 里要求「${t}」`));
    }
  }

  // ④ JD 要求、你简历上没有的。真实面试里这一类几乎一定会被问，
  //    而很多人恰恰没准备过 —— 因为准备的时候只会看自己会什么
  for (const g of hardGaps) {
    questions.push({
      source: 'gap',
      content: `这个岗位要求「${g}」，你简历上没有体现。这块你接触过吗？`,
      why: '打分时它是一条硬缺口。面试官看同一份 JD，也会看到同一个缺口',
      claimId: null,
      questionId: null,
      difficulty: 'medium',
    });
  }

  // ⑤ 你答错过的题。连续答错 ≥2 次的那些 ——
  //    在模拟里再被问一次，比在真实面试里第一次被问到好
  // 「答错过」的口径和错题本一致（drillBoard.weakest）：最后一次评分 < 3。
  // 真实面试来源的排最前 —— 那些题有人真的拿它筛过你
  const weak = db
    .prepare(
      `SELECT q.id, q.content, q.topic, q.difficulty, q.source_ref
         FROM questions q JOIN reviews r ON r.question_id = q.id
        WHERE r.last_grade IS NOT NULL AND r.last_grade < 3
        ORDER BY CASE r.origin WHEN 'real_interview' THEN 0 WHEN 'claim_derived' THEN 1 ELSE 2 END,
                 r.last_grade, r.next_review_at
        LIMIT 20`,
    )
    .all() as LibRow[];
  for (const r of weak) {
    if (used.has(r.id)) continue;
    used.add(r.id);
    questions.push(libQuestion(r, 'weak', '你在这道题上栽过，模拟里再栽一次比在真面试里强'));
  }

  // ⑥ 不够就拿题库补。真实面试考过的排前面
  if (questions.length < rounds) {
    const fill = db
      .prepare(
        `SELECT q.id, q.content, q.topic, q.difficulty, q.source_ref
           FROM questions q
          WHERE (q.difficulty IS NULL OR q.difficulty IN (${wantDiff.map(() => '?').join(',')}))
          ORDER BY (q.source_type = 'real_interview') DESC, RANDOM()
          LIMIT ?`,
      )
      .all(...wantDiff, rounds * 2) as LibRow[];
    for (const r of fill) {
      if (questions.length >= rounds) break;
      if (used.has(r.id)) continue;
      used.add(r.id);
      questions.push(libQuestion(r, 'library', `题库里${seeking}这一档的题`));
    }
  }

  // 截到题量，但开场永远留着，反问永远在最后
  const body = questions.slice(1, rounds);
  const out = [questions[0]!, ...body];

  if (out.length < rounds) {
    shortfall.push(
      `只凑出 ${out.length} 道，目标是 ${rounds} 道。题库里${seeking}这一档的题不够 —— ` +
        '去练习页加题，或者从 Markdown 笔记导一批。',
    );
  }

  out.push({
    source: 'closer',
    content: '你有什么想问我的吗？',
    why: '这一题答成「没有」会直接减分，而它是少数几道能提前准备好的题',
    claimId: null,
    questionId: null,
    difficulty: null,
  });

  return {
    jobId, company, title, resumeVersionId: versionId, seeking, questions: out, shortfall,
    prepPackId: pack?.packId ?? null,
    basedOn: pack ? 'prep_pack' : 'live',
    prepRevision: pack?.revision ?? null,
  };
}

export interface StartedMock {
  sessionId: string;
  plan: MockPlan;
}

/**
 * 开一场模拟。
 *
 * 用的是和真实面试同一张 `interview_sessions` 表，只是 `kind='mock'` ——
 * 复盘、逐答分析、收进练习那几条路因此全都直接可用。收进练习时模拟的题
 * 会降到「未核实」，那是 absorb 那边的事，不在这里判断。
 */
export function startMock(db: Db, input: PlanMockInput = {}): StartedMock {
  const plan = planMock(db, input);
  const label = plan.company && plan.title
    ? `模拟 · ${plan.company} ${plan.title}`
    : `模拟 · ${new Date().toISOString().slice(0, 10)}`;
  // 出题和落库必须一起成或一起不成。只开了会话没写题，界面上是
  // 「进行中　第 1 / 0 题」紧接着「这一场答完了」—— 一场开场即结束的面试
  return db.transaction(() => {
    const sessionId = startSession(db, { kind: 'mock', label, jobId: plan.jobId ?? undefined });
    // 用哪一版备战包开的，记在会话上：复盘时「我练的是不是当时那份材料」要答得出来
    if (plan.prepPackId) {
      db.prepare('UPDATE interview_sessions SET prep_pack_id = ? WHERE id = ?').run(plan.prepPackId, sessionId);
    }
    // 计划里的题**就是这一场的题**。不落库的话它只活在这一次调用的返回值里，
    // 刷新一下就没了 —— 而答题、复盘、错题回流读的全是 interview_turns
    for (const q of plan.questions) {
      addTurn(db, {
        sessionId,
        question: q.content,
        claimId: q.claimId,
        // 「为什么问你这道」要跟着题一起存。它是这套题唯一的价值，
        // 而它只在出题的那一刻算得出来
        questionBasis: q.why,
      });
    }
    return { sessionId, plan };
  })();
}
