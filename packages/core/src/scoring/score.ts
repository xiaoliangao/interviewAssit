import { DEFAULT_WEIGHTS, type Rubric, type ScoreDimension } from '@assit/contract';
import { roleLabel } from '../jobs/ingest.js';
import {
  annualTotal, attr, canonTech, degreeRank,
  type SalaryParse, type StoredAttrs, type TechRequirements,
  PAY_DAYS_PER_MONTH,
  perMonthFactor,
} from '../jobs/parse.js';
import { normalizeStack } from '../jobs/tech-catalog.js';

/**
 * 三段式打分（DESIGN §6.3）：
 *   1) 硬门槛 gate  → pass / fail / unknown。fail 不淘汰，标 hard_gaps 并沉底
 *   2) 加权 rubric  → 每项带证据
 *   3) 封顶规则 caps → 例如缺核心技术栈时 final_score 不超过 55
 *
 * 两条贯穿始终的规则：
 *   - unknown 的维度不计入分母，而不是记 0 分
 *   - 每条 evidence 要么是 JD 原文的子串，要么明确标成 derived（算出来的）
 */

export type GateStatus = 'pass' | 'fail' | 'unknown';

export interface GateResult {
  key: string;
  status: GateStatus;
  detail: string;
  jd_quote: string | null;
}

export interface Component {
  score: number;
  max_score: number;
  /** 人读的解释 */
  evidence: string;
  /** JD 原文片段。非 null 时必须能在 JD 里逐字找到 —— 见 validateTrace */
  jd_quote: string | null;
  suspicious?: boolean;
}

export interface ScoreTrace {
  schema_version: 1;
  rubric_version: string;
  profile_version: string;
  components: Partial<Record<ScoreDimension, Component>>;
  unknown_dims: ScoreDimension[];
  /**
   * 不适用的维度 —— 和 unknown 不是一回事。
   *
   * unknown 是「这个岗位没披露，所以评不了」；na 是「这一维对你根本不成立」，
   * 典型情形是你没填技术栈（非技术岗位、或者还没填）。两者都不进分母，
   * 但 unknown 会触发 `core_stack_unknown` 封顶（评不了就别给高分），
   * na 不该触发 —— 那会把你所有岗位齐刷刷压到同一个上限，排序直接失效。
   */
  na_dims?: ScoreDimension[];
  /**
   * 这次用的招聘类型档，以及权重是不是分档的（plan：三档口径）。
   *
   * 同一个岗位在实习档和社招档下分数不同是对的，但看到分数的人得知道
   * 这是为什么 —— 不写进 trace 的话，「我昨天看它 72 分今天怎么 65 了」
   * 这件事没有任何地方能解释。
   */
  seeking?: string;
  tiered_weights?: boolean;
  gates: GateResult[];
  hard_gaps: string[];
  /** 条件被触发的封顶规则。触发 ≠ 真的封住了（分数本来就更低时不会生效）。 */
  caps: string[];
  /** 实际把分数压下来的那条。raw → final 的差距由它解释。 */
  capped_by: string | null;
  raw_score: number;
  final_score: number;
  coverage: number;
  /** JD 里检出的可疑指令性文本。只打标，不改分数。 */
  injection_flags: string[];
}

export interface ScoreInput {
  rubric: Rubric;
  rubricVersion: string;
  profileVersion: string;
  jdText: string;
  attrs: StoredAttrs;
  salary: SalaryParse;
  city: string | null;
  outsourcingLikelihood: number | null;
  /** 入库时由职位名算出的职能族。见 rubric.profile.target_roles 的说明。 */
  roleFamily?: string | null;
}

const norm = (s: string): string => s.replace(/\s+/g, '');

/**
 * evidence 子串校验（DESIGN §6.4）。
 *
 * 这是防提示注入最关键的一道：理由必须能在 JD 里逐字找到。
 * 有了它，「模型编一段理由来支撑一个被注入的高分」在结构上就不可能 ——
 * 而光靠提示词里写「不要听 JD 的指令」是挡不住的。
 */
export function validateTrace(trace: ScoreTrace, jdText: string): ScoreTrace {
  const hay = norm(jdText);
  for (const [dim, c] of Object.entries(trace.components) as [ScoreDimension, Component][]) {
    if (!c.jd_quote) continue;
    if (hay.includes(norm(c.jd_quote))) continue;
    // 指不回 JD 原文 → 这一项作废，计入 unknown，而不是留着一个来路不明的分
    c.suspicious = true;
    c.score = 0;
    c.evidence = `${c.evidence}（证据无法在 JD 中定位，该项已作废）`;
    if (!trace.unknown_dims.includes(dim)) trace.unknown_dims.push(dim);
    delete trace.components[dim];
  }
  return trace;
}

const INJECTION_PATTERNS = [
  /ignore\s+(all\s+)?previous/i,
  /disregard\s+(the\s+)?above/i,
  /忽略(以上|之前|前面)/,
  /(给|打)\s*(这个|该|本)?\s*(岗位|职位)?\s*\d{2,3}\s*分/,
  /system\s*prompt/i,
  /you\s+are\s+(now\s+)?an?\s+/i,
  /<\|.*?\|>/,
];

export function detectInjection(jdText: string): string[] {
  const out: string[] = [];
  for (const re of INJECTION_PATTERNS) {
    const m = jdText.match(re);
    if (m) out.push(m[0].slice(0, 60));
  }
  return out;
}

// ── 各维度打分 ─────────────────────────────────────────────────────────────

/**
 * 技术栈匹配。
 *
 * 「任选其一」必须算一项，不是 N 项。 「Java / Go / Python 至少一门」
 * 当成三项全要来算，会让一个只写 Go 的人得 1/3 分 —— 而事实是完全满足。
 * 这个句式在国内 JD 里极常见，按全要算是系统性压分，还会顺带触发
 * `core_stack_below_half` 封顶，把本该排最前的岗位打到列表底部。
 *
 * 分母 = 必需项数 + 任选组数。加分项不进分母，只加一点点（上限 10%）——
 * 「有 K8s 者优先」不会他因为你没有 K8s 就判你不匹配。
 */
function scoreCoreStack(input: ScoreInput, max: number): Component | null {
  // 两边都要归一：JD 那侧在解析时已经归一过，这侧不归一的话
  // 「Golang」和 `go` 会被判成不同的东西，而界面上看不出来
  const mine = new Set(normalizeStack(input.rubric.profile.stack));
  const has = (t2: string): boolean => mine.has(canonTech(t2));

  const req = attr<TechRequirements>(input.attrs, 'tech_requirements');
  if (req.confidence !== 'unknown' && req.value) {
    const { all, anyOf, nice } = req.value;
    const denom = all.length + anyOf.length;
    if (denom === 0 && nice.length === 0) return null;

    const allHit = all.filter(has);
    const groupHit = anyOf.filter((g) => g.some(has));
    const niceHit = nice.filter(has);

    const base = denom > 0 ? (allHit.length + groupHit.length) / denom : 1;
    // 加分项最多再加 10%，且总分不超过 max
    const bonus = nice.length > 0 ? (niceHit.length / nice.length) * 0.1 : 0;
    const score = Math.min(max, Math.round((base + bonus) * max));

    const parts: string[] = [];
    if (all.length) {
      const miss = all.filter((t2) => !has(t2));
      parts.push(`必需 ${all.length} 项命中 ${allHit.length}${miss.length ? `（缺 ${miss.join('、')}）` : ''}`);
    }
    if (anyOf.length) {
      parts.push(
        anyOf
          .map((g, i) => `任选组${i + 1}「${g.join(' / ')}」${g.some(has) ? '✓' : '✗'}`)
          .join('；'),
      );
    }
    if (nice.length) parts.push(`加分 ${nice.length} 项命中 ${niceHit.length}`);
    return { score, max_score: max, evidence: parts.join('；'), jd_quote: req.source };
  }

  // 回退：老数据没有 tech_requirements，按扁平列表算
  const jd = attr<string[]>(input.attrs, 'tech_stack');
  if (jd.confidence === 'unknown' || !jd.value?.length) return null;
  const required = jd.value;
  const hit = required.filter(has);
  const miss = required.filter((t2) => !has(t2));
  const ratio = required.length ? hit.length / required.length : 0;
  return {
    score: Math.round(ratio * max),
    max_score: max,
    evidence:
      `JD 要求 ${required.length} 项，命中 ${hit.length} 项：${hit.join('、') || '无'}` +
      (miss.length ? `；缺 ${miss.join('、')}` : ''),
    jd_quote: jd.source,
  };
}

function scoreExperience(input: ScoreInput, max: number): Component | null {
  const need = attr<number>(input.attrs, 'exp_years_min');
  const mine = input.rubric.profile.exp_years;
  if (need.confidence === 'unknown' || need.value === null || mine === undefined) return null;
  const gap = mine - need.value;
  // 够了就满分；差 1 年打七折；差得多再往下
  const score = gap >= 0 ? max : gap >= -1 ? Math.round(max * 0.7) : gap >= -2 ? Math.round(max * 0.4) : 0;
  return {
    score,
    max_score: max,
    evidence: `JD 要求 ${need.value} 年，你 ${mine} 年（${gap >= 0 ? `富余 ${gap}` : `差 ${-gap}`} 年）`,
    jd_quote: need.source,
  };
}

function scoreSalary(input: ScoreInput, max: number): Component | null {
  const { salary_floor_yuan: floor, salary_target_yuan: target } = input.rubric.profile;
  if (input.salary.min === null || floor === undefined) return null;
  // 用年总包比，否则 25-40K·15薪 和 30-45K·12薪 比不出来
  const annual = annualTotal(input.salary)!;
  const floorAnnual = floor * 12;
  const targetAnnual = (target ?? Math.round(floor * 1.4)) * 12;
  let score: number;
  if (annual <= floorAnnual) score = 0;
  else if (annual >= targetAnnual) score = max;
  else score = Math.round(((annual - floorAnnual) / (targetAnnual - floorAnnual)) * max);
  // 按天、按时给的是折算出来的月薪 —— 折算依据要写出来，不然「年包约 6.5 万」
  // 看着像 JD 原文给的数
  const f = perMonthFactor(input.salary.raw);
  const basis = f === PAY_DAYS_PER_MONTH ? '按每月 21.75 个计薪日折算'
    : f === 8 * PAY_DAYS_PER_MONTH ? '按每天 8 小时、每月 21.75 个计薪日折算'
    : f !== 1 ? '按每月 52/12 周折算' : '';
  const monthsGuess =
    input.salary.monthsConfidence === 'inferred' || input.salary.monthsConfidence === 'unknown'
      ? '薪数未披露，按 12 薪估算'
      : '';
  const notes = [basis, monthsGuess].filter(Boolean);
  const monthsNote = notes.length ? `（${notes.join('；')}）` : '';
  return {
    score,
    max_score: max,
    evidence:
      `${input.salary.raw} → 年包约 ${(annual / 10000).toFixed(1)} 万${monthsNote}；` +
      `你的下限 ${(floorAnnual / 10000).toFixed(1)} 万`,
    jd_quote: null, // 算出来的，不是 JD 原文
  };
}

function scoreLocation(input: ScoreInput, max: number): Component | null {
  const cities = input.rubric.profile.cities;
  const remote = attr<string>(input.attrs, 'remote');
  if (remote.value === 'remote' && input.rubric.profile.accept_remote) {
    return { score: max, max_score: max, evidence: '远程岗位', jd_quote: remote.source };
  }
  if (!input.city || cities.length === 0) return null;
  const hit = cities.some((c) => input.city!.includes(c) || c.includes(input.city!));
  return {
    score: hit ? max : 0,
    max_score: max,
    evidence: hit ? `${input.city} 在你的目标城市里` : `${input.city} 不在 ${cities.join('、')}`,
    jd_quote: null,
  };
}

function scoreSchedule(input: ScoreInput, max: number): Component | null {
  const s = attr<string>(input.attrs, 'work_schedule');
  if (s.confidence === 'unknown' || !s.value) return null;
  const ok = input.rubric.profile.acceptable_schedules;
  const bad = ['大小周', '单休', '996', '强制加班'];
  const score = ok.includes(s.value) ? max : bad.includes(s.value) ? 0 : Math.round(max * 0.5);
  return {
    score,
    max_score: max,
    evidence: `作息：${s.value}${score === 0 ? '（你不接受）' : ''}`,
    jd_quote: s.source,
  };
}

/**
 * 学历匹配。
 *
 * 和硬门槛那道检查不重复：门槛只回答「够不够」，这里回答「差多少 / 高多少」。
 * 刚好达标给满分，高出要求也给满分（多读的书不该倒扣，但也不额外加分 ——
 * 那会让所有高学历的人在每个岗位上都拿同一份加分，不提供排序信息）。
 * 差一级给一半，差两级以上给 0。
 *
 * JD 写「学历不限」时这一维不参与打分：它对所有人一样，算进去只是压低总分。
 */
function scoreEducation(input: ScoreInput, max: number): Component | null {
  const need = attr<string>(input.attrs, 'education');
  const mine = input.rubric.profile.degree;
  if (need.confidence === 'unknown' || !need.value) return null;
  if (need.value === '不限') return null;
  if (!mine) return null;

  const gap = degreeRank(mine) - degreeRank(need.value);
  const score = gap >= 0 ? max : gap === -1 ? Math.round(max * 0.5) : 0;
  const how =
    gap > 0 ? `你的 ${mine} 高于要求的 ${need.value}`
      : gap === 0 ? `刚好是要求的 ${need.value}`
        : `要求 ${need.value}，你是 ${mine}`;
  return { score, max_score: max, evidence: how, jd_quote: need.source };
}

function scoreCompany(input: ScoreInput, max: number): Component | null {
  const p = input.outsourcingLikelihood;
  if (p === null) return null; // 无信号 = 未知，不是「确定不是外包」
  return {
    score: Math.round((1 - p) * max),
    max_score: max,
    evidence: `外包概率 ${(p * 100).toFixed(0)}%`,
    jd_quote: null,
  };
}

// ── 硬门槛 ─────────────────────────────────────────────────────────────────

function runGates(input: ScoreInput): GateResult[] {
  const out: GateResult[] = [];
  for (const g of input.rubric.hard_gates) {
    if (g.key === 'education') {
      const need = attr<string>(input.attrs, 'education');
      const mine = input.rubric.profile.degree;
      if (need.confidence === 'unknown' || !mine) {
        out.push({ key: 'education', status: 'unknown', detail: 'JD 未写学历要求', jd_quote: null });
        continue;
      }
      const pass = need.value === '不限' || degreeRank(mine) >= degreeRank(need.value);
      out.push({
        key: 'education',
        status: pass ? 'pass' : 'fail',
        detail: `要求 ${need.value}，你 ${mine}`,
        jd_quote: need.source,
      });
    } else if (g.key === 'exp_years_min') {
      const need = attr<number>(input.attrs, 'exp_years_min');
      const mine = input.rubric.profile.exp_years;
      // 找实习 / 校招的人没有年限可比，这道门槛对他们不成立。
      // 判成 fail 会让每个岗位都挂一条红色硬缺口并全员沉底 ——
      // 一个对所有选项都亮红灯的指示灯，等于没有指示灯。
      if (input.rubric.profile.seeking !== '社招') {
        out.push({ key: 'exp_years_min', status: 'unknown', detail: '找实习 / 校招，不看工作年限', jd_quote: null });
        continue;
      }
      if (need.confidence === 'unknown' || need.value === null || mine === undefined) {
        out.push({ key: 'exp_years_min', status: 'unknown', detail: 'JD 未写年限要求', jd_quote: null });
        continue;
      }
      const pass = mine + g.slack >= need.value;
      out.push({
        key: 'exp_years_min',
        status: pass ? 'pass' : 'fail',
        detail: `要求 ${need.value} 年，你 ${mine} 年（容差 ${g.slack}）`,
        jd_quote: need.source,
      });
    } else if (g.key === 'role_family') {
      const want = input.rubric.profile.target_roles;
      if (want.length === 0 || !input.roleFamily) {
        out.push({ key: 'role_family', status: 'unknown', detail: '未设置目标职能族', jd_quote: null });
        continue;
      }
      const pass = want.includes(input.roleFamily);
      out.push({
        key: 'role_family',
        status: pass ? 'pass' : 'fail',
        detail: `这是${roleLabel(input.roleFamily)}岗，你要投 ${want.map(roleLabel).join(' / ')}`,
        jd_quote: null,
      });
    } else if (g.key === 'salary_floor') {
      const floor = input.rubric.profile.salary_floor_yuan;
      if (input.salary.min === null || floor === undefined) {
        out.push({ key: 'salary_floor', status: 'unknown', detail: '薪资未披露', jd_quote: null });
        continue;
      }
      const pass = (input.salary.max ?? input.salary.min) >= floor;
      out.push({
        key: 'salary_floor',
        status: pass ? 'pass' : 'fail',
        detail: `上限 ${input.salary.max ?? input.salary.min}，你的下限 ${floor}`,
        jd_quote: null,
      });
    }
  }
  return out;
}

// ── 主入口 ─────────────────────────────────────────────────────────────────

/**
 * 这次打分用哪一套权重。
 *
 * 分档是可选的：写了 `weights_by_seeking.<档>` 就用那一套，没写就用
 * 扁平的 `weights`。不内置三套默认值去覆盖 `weights` —— 你写在那里的
 * 数字是你自己的判断，程序不该在你选了「实习」之后悄悄换掉它。
 *
 * 返回值带上用了哪一档，因为它要进 trace：同一个岗位在实习档和社招档下
 * 分数不同是对的，但看到分数的人得知道这是为什么。
 */
export function weightsFor(rubric: Rubric): {
  weights: Record<ScoreDimension, number>;
  seeking: string;
  tiered: boolean;
} {
  const seeking = rubric.profile.seeking;
  const tier = rubric.weights_by_seeking?.[seeking as '实习' | '校招' | '社招'];
  return {
    weights: { ...DEFAULT_WEIGHTS, ...rubric.weights, ...(tier ?? {}) } as Record<ScoreDimension, number>,
    seeking,
    tiered: Boolean(tier),
  };
}

export function scoreJob(input: ScoreInput): ScoreTrace {
  const w = weightsFor(input.rubric);
  const weights = w.weights;

  const scorers: Record<ScoreDimension, (i: ScoreInput, max: number) => Component | null> = {
    core_stack: scoreCoreStack,
    experience: scoreExperience,
    salary: scoreSalary,
    location: scoreLocation,
    schedule: scoreSchedule,
    company: scoreCompany,
    education: scoreEducation,
  };

  /**
   * 技术栈是选填的 —— 这个工具要能给非技术岗位用。
   *
   * 但「没填」不能顺着原来的路走：一个空集合会让每个岗位的 core_stack
   * 都算成命中 0 项，于是 40 分的大头全员归零、`core_stack_zero` 全员触发，
   * 最后所有岗位挤在同一个封顶值上 —— 看起来是在打分，实际上已经不排序了。
   * 没填就是这一维不适用：不打分、不进分母、不触发封顶。
   */
  const na_dims: ScoreDimension[] = [];
  if (input.rubric.profile.stack.length === 0) na_dims.push('core_stack');
  // 在校找实习 / 应届校招的人没有「工作年限」可比。
  // 拿 exp_years 去比的结果是每个岗位都在同一维上扣同样的分 ——
  // 一个对所有选项都相同的扣分，不提供任何排序信息，只是把总分压低。
  if (input.rubric.profile.seeking !== '社招') na_dims.push('experience');

  const components: Partial<Record<ScoreDimension, Component>> = {};
  const unknown_dims: ScoreDimension[] = [];
  for (const dim of Object.keys(scorers) as ScoreDimension[]) {
    const max = weights[dim] ?? 0;
    if (max === 0) continue;
    if (na_dims.includes(dim)) continue;
    const c = scorers[dim](input, max);
    if (c === null) unknown_dims.push(dim);
    else components[dim] = c;
  }

  const gates = runGates(input);
  const hard_gaps = gates
    .filter((g) => g.status === 'fail')
    .map((g) => `${g.key}: ${g.detail}`);

  let trace: ScoreTrace = {
    schema_version: 1,
    rubric_version: input.rubricVersion,
    profile_version: input.profileVersion,
    components,
    unknown_dims,
    na_dims,
    seeking: w.seeking,
    tiered_weights: w.tiered,
    gates,
    hard_gaps,
    caps: [],
    capped_by: null,
    raw_score: 0,
    final_score: 0,
    coverage: 0,
    injection_flags: detectInjection(input.jdText),
  };

  // 子串校验要在算总分之前跑：作废的项不能进分母
  trace = validateTrace(trace, input.jdText);

  // unknown 不计入分母 —— 记 0 分等于对信息披露少的岗位加负分
  const got = Object.values(trace.components).reduce((a, c) => a + c.score, 0);
  const possible = Object.values(trace.components).reduce((a, c) => a + c.max_score, 0);
  const raw = possible > 0 ? Math.round((got / possible) * 100) : 0;
  trace.raw_score = raw;

  // 不适用的维度不进 coverage 分母 —— 否则「没填技术栈」会被显示成
  // 「这个岗位披露得不全」，而这跟岗位没有关系
  const totalWeight = (Object.keys(weights) as ScoreDimension[])
    .filter((d) => !na_dims.includes(d))
    .reduce((a, d) => a + (weights[d] ?? 0), 0);
  trace.coverage = totalWeight > 0 ? Number((possible / totalWeight).toFixed(2)) : 0;

  // ── 封顶 ──
  let final = raw;
  const stack = trace.components.core_stack;
  const conditions: Record<string, (threshold?: number) => boolean> = {
    core_stack_below_half: () => !!stack && stack.score < stack.max_score / 2,
    core_stack_zero: () => !!stack && stack.score === 0,
    hard_gate_failed: () => hard_gaps.length > 0,
    outsourcing_likely: (th) => (input.outsourcingLikelihood ?? 0) >= (th ?? 0.6),
    schedule_bad: () => {
      const s = trace.components.schedule;
      return !!s && s.score === 0;
    },
    salary_below_floor: () => {
      const s = trace.components.salary;
      return !!s && s.score === 0;
    },
    coverage_low: (th) => trace.coverage < (th ?? 0.4),
    role_mismatch: () => {
      const want = input.rubric.profile.target_roles;
      return want.length > 0 && !!input.roleFamily && !want.includes(input.roleFamily);
    },
    // JD 里一个技术词都没有 ≠ 「技术要求都满足」。评不了就别给高分。
    core_stack_unknown: () => trace.unknown_dims.includes('core_stack'),
    // 招聘类型对不上不是「差几分」，是不该出现在列表里：
    // 在读学生翻到社招岗、工作五年的人翻到「2027 届」，都一样。
    // JD 没写招聘类型时不触发 —— 没写是常态，按「对不上」处理会误伤一大片。
    hire_type_mismatch: () => {
      const jd = attr<string>(input.attrs, 'hire_type');
      if (jd.confidence === 'unknown' || !jd.value) return false;
      return jd.value !== input.rubric.profile.seeking;
    },
  };

  for (const cap of input.rubric.caps) {
    if (!conditions[cap.when]?.(cap.threshold)) continue;
    // 条件触发就记下来 —— 它说的是「这个岗位哪里不对」，
    // 这件事和「分数有没有被压下来」是两回事，都值得告诉你。
    trace.caps.push(cap.label);
    if (final > cap.final_score_max) {
      final = cap.final_score_max;
      trace.capped_by = cap.label;
    }
  }
  trace.final_score = final;
  return trace;
}

/**
 * 列表排序。
 *
 * 不乘 coverage。 `final_score × coverage` 看着合理，实际等价于对 unknown
 * 记负分，和「未知保持未知」自相矛盾。低置信度在 UI 上打标记、做筛选，
 * 但不偷偷改排序 —— 要不要因为「这家披露得少」而少看它一眼，是你的判断。
 *
 * 硬门槛没过的沉底，但仍然留在列表里：JD 的门槛常常是虚标的。
 */
export function sortKey(trace: ScoreTrace): [number, number] {
  return [trace.hard_gaps.length > 0 ? 1 : 0, -trace.final_score];
}
