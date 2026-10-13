import type { Confidence, Tristate } from '@assit/contract';

/**
 * JD 的三态解析（DESIGN §6.1 / §6.2）。
 *
 * 贯穿这个文件的一条规则：推不出来就是 unknown，不填默认值。
 *
 * 最容易犯的错是「JD 没写学历要求 → 默认不限」。真实情况是国内 JD 大量回避
 * 大小周、加班、外包这些信息，而回避本身就是信号。把 unknown 当成「否」，
 * 等于系统性地给信息披露少的岗位加分 —— 那正好是你最该警惕的一批岗位。
 */

function t<T>(value: T | null, confidence: Confidence, source: string | null = null): Tristate<T> {
  return { value, confidence, source };
}

const UNKNOWN = <T>(): Tristate<T> => ({ value: null, confidence: 'unknown', source: null });

const BREAK = /[\n。；;.!?·、,，:：]/;

/**
 * 截取命中关键词周围的一小段原文作为 source —— 打分要能指回 JD 原文。
 *
 * 两边都往最近的断句处对齐。从词中间切开的引文（「ning on AWS · Help desi」）
 * 看着像 bug，而这是打分详情页上最多人读的一行字。
 */
function excerpt(text: string, index: number, len = 34): string {
  const half = Math.floor(len / 2);
  let start = Math.max(0, index - half);
  let end = Math.min(text.length, index + half);

  const leftWindow = text.slice(Math.max(0, start - 14), start);
  const leftBreak = leftWindow.split('').reverse().findIndex((c) => BREAK.test(c) || c === ' ');
  if (leftBreak >= 0) start -= leftBreak;

  const rightWindow = text.slice(end, Math.min(text.length, end + 14));
  const rightBreak = rightWindow.split('').findIndex((c) => BREAK.test(c) || c === ' ');
  if (rightBreak >= 0) end += rightBreak;

  return text.slice(start, end).replace(/\s+/g, ' ').trim();
}

// ── 薪资 ───────────────────────────────────────────────────────────────────

export interface SalaryParse {
  min: number | null;
  max: number | null;
  months: number | null;
  /** months 是从 JD 读到的还是按 12 推的 */
  monthsConfidence: Confidence;
  raw: string;
}

const WAN = 10_000;

/**
 * 法定月计薪天数（劳社部发〔2008〕3 号：(365−104) ÷ 12）。日薪 × 它 = 月薪。
 *
 * 实习岗几乎全写「200-300元/天」。以前这里没有「按天」这个概念：粘贴通道把 200
 * 当成 200K 月薪（年包三百万、薪资项满分），BOSS 通道又把它当成月薪 200 元
 * （薪资项 0 分）—— 同一个岗位两条路各错一边。月薪是打分的统一口径，
 * 所以按天、按时的都在入库前折成月薪，折算依据写进打分证据
 */
export const PAY_DAYS_PER_MONTH = 21.75;

/** 薪资写的是按什么周期给的 → 折成月薪要乘几。年薪另有一套（除以薪数），不走这里 */
export function perMonthFactor(raw: string): number {
  const s = raw.replace(/\s+/g, '');
  if (/(\/|每)(小?时|h\b)|时薪/i.test(s)) return 8 * PAY_DAYS_PER_MONTH;
  if (/(\/|每)(天|日)|日薪/.test(s)) return PAY_DAYS_PER_MONTH;
  if (/(\/|每)周|周薪/.test(s)) return 52 / 12;
  return 1;
}

/**
 * 薪资解析。这是全场最脏的一块 —— 每个平台写法都不一样，
 * 而它又直接决定你要不要点进去看。
 *
 * 解析不出来一律返回 null，绝不猜。「面议」就是面议，硬编一个中位数
 * 会让这个岗位混进你的高分列表里。
 */
export function parseSalary(raw: string): SalaryParse {
  const s = (raw ?? '').replace(/\s+/g, '').replace(/，/g, ',').replace(/[，,](?=\d{3}\b)/g, '');
  const base: SalaryParse = { min: null, max: null, months: null, monthsConfidence: 'unknown', raw };
  if (!s || /面议|待遇从优|薪资面谈|competitive|negotiable/i.test(s)) return base;

  // 数字后面跟的是人数、年限、年龄 —— 不是钱。
  // 采集到脏数据（或粘错字段）时，「3-5人团队」会被读成 ¥3000-5000，
  // 然后这个错数字一路参与打分。宁可 unknown。
  if (/\d\s*[-~–至到]?\s*\d*\s*(人|名|位|岁|年(?!薪)|个月(?!薪))/.test(s)) return base;

  // 没有任何金额单位时，只有数值本身已经是「元」的量级才敢认。
  const hasMoneyMarker = /[kK千wW万元¥￥$]|薪|月薪|年薪|salary|per\s*month|\/(天|日|小?时|周)/i.test(s);
  const bareNumbers = (s.match(/\d+(?:\.\d+)?/g) ?? []).map(Number);
  if (!hasMoneyMarker && !bareNumbers.every((n) => n >= 1000)) return base;

  // 薪数：15薪 / ·16薪 / 13-16薪
  const monthsM = s.match(/(\d{2})\s*薪/) ?? s.match(/(\d{2})\s*个?月/);
  if (monthsM) {
    base.months = Number(monthsM[1]);
    base.monthsConfidence = 'explicit_jd';
  }

  const annual = /年薪|\/年|per\s*year|annual/i.test(s);
  const factor = annual ? 1 : perMonthFactor(s);

  const toYuan = (n: number, unit: string): number => {
    let v = n;
    if (/[wW万]/.test(unit)) v = n * WAN;
    else if (/[kK千]/.test(unit)) v = n * 1000;
    // 按天、按时、写明了「元」的：数字本身就是元，不再猜 K
    else if (factor !== 1 || unit === '元') v = n;
    // 没单位的大数（30000）按元算；小数（30）在年薪语境下按万算
    else if (!annual && n < 1000) v = n * 1000;
    else if (annual && n < 500) v = n * WAN;
    if (annual) v = v / (base.months ?? 12);
    return Math.round(v * factor);
  };

  // 区间：25-40K / 2.5-4万 / 25000-40000 / 8k~12k
  const range = s.match(/(\d+(?:\.\d+)?)\s*([kK千wW万]?)\s*[-~–至到]\s*(\d+(?:\.\d+)?)\s*([kK千wW万]?)/);
  if (range) {
    const [, a, ua, b, ub] = range;
    const unit = ub || ua || '';
    base.min = toYuan(Number(a), ua || unit);
    base.max = toYuan(Number(b), unit);
  } else {
    // 单值：月薪 30K / 30万年薪 / 150元/天
    const single = s.match(/(\d+(?:\.\d+)?)\s*([kK千wW万元])/);
    if (single) {
      base.min = base.max = toYuan(Number(single[1]), single[2]!);
    }
  }

  if (base.min !== null && base.max !== null && base.min > base.max) {
    [base.min, base.max] = [base.max, base.min];
  }
  // 明显不合理的结果宁可丢掉：宁可 unknown，也不要一个错的数字参与打分
  if (base.min !== null && (base.min < 1000 || base.min > 2_000_000)) {
    base.min = base.max = null;
  }

  if (base.months === null && base.min !== null) {
    base.months = 12;
    base.monthsConfidence = 'inferred';
  }
  return base;
}

/** 年总包，用于跨「15薪 vs 12薪」比较。months 未知时按 12 算并标 inferred。 */
export function annualTotal(s: SalaryParse): number | null {
  if (s.min === null) return null;
  const mid = (s.min + (s.max ?? s.min)) / 2;
  return Math.round(mid * (s.months ?? 12));
}

// ── 学历 / 经验 ────────────────────────────────────────────────────────────

const DEGREE_ORDER = ['不限', '大专', '本科', '硕士', '博士'] as const;
export type Degree = (typeof DEGREE_ORDER)[number];

export function degreeRank(d: string | null): number {
  const i = DEGREE_ORDER.indexOf(d as Degree);
  return i === -1 ? 0 : i;
}

export function parseEducation(jd: string): Tristate<string> {
  const pats: [RegExp, Degree][] = [
    [/博士(?:及以上|以上|学历)?/, '博士'],
    [/硕士|研究生/, '硕士'],
    [/本科(?:及以上|以上|学历)?|学士/, '本科'],
    [/大专|专科/, '大专'],
    [/学历不限|不限学历|不限专业和学历/, '不限'],
  ];
  for (const [re, deg] of pats) {
    const m = jd.match(re);
    if (m?.index !== undefined) return t(deg, 'explicit_jd', excerpt(jd, m.index));
  }
  // 未写就是未知，不要默认「不限」。国内 JD 不写学历，
  // 既可能是真不限，也可能是 HR 在筛简历时才卡 —— 这两件事对你完全不同。
  return UNKNOWN<string>();
}

export function parseExperience(jd: string): Tristate<number> {
  const m1 = jd.match(/(\d+)\s*[-~到至]\s*(\d+)\s*年/);
  if (m1?.index !== undefined) return t(Number(m1[1]), 'explicit_jd', excerpt(jd, m1.index));
  const m2 = jd.match(/(\d+)\s*年(?:以上|及以上|\+)/);
  if (m2?.index !== undefined) return t(Number(m2[1]), 'explicit_jd', excerpt(jd, m2.index));
  const m3 = jd.match(/经验不限|不限经验|应届|实习/);
  if (m3?.index !== undefined) return t(0, 'explicit_jd', excerpt(jd, m3.index));
  return UNKNOWN<number>();
}

// ── 作息 ───────────────────────────────────────────────────────────────────

const SCHEDULE_PATS: [RegExp, string][] = [
  [/大小周/, '大小周'],
  [/单双休/, '大小周'],
  [/单休/, '单休'],
  [/9\s*9\s*6|996/, '996'],
  [/10\s*10\s*6|1[01]-?\d-?6/, '强制加班'],
  [/双休|周末双休|五天八小时|965|955/, '双休'],
  [/弹性工作|弹性上下班|flexible\s*hours/i, '弹性'],
];

export function parseSchedule(jd: string): Tristate<string> {
  for (const [re, v] of SCHEDULE_PATS) {
    const m = jd.match(re);
    if (m?.index !== undefined) return t(v, 'explicit_jd', excerpt(jd, m.index));
  }
  // 国内 JD 大量回避这一项。回避本身是信号，但不是「双休」的证据。
  return UNKNOWN<string>();
}

// ── 外包 ───────────────────────────────────────────────────────────────────

export interface OutsourcingSignal {
  signal: string;
  weight: number;
  source: string;
}

const COMPANY_SIGNALS: [RegExp, number, string][] = [
  [/信息技术服务|人力资源|外服|人才服务|劳务|技术服务有限公司/, 0.35, '公司名含服务类字样'],
  [/软件技术|系统集成|信息系统集成/, 0.15, '公司名含集成类字样'],
];

const JD_SIGNALS: [RegExp, number, string][] = [
  [/驻场|入驻甲方|客户现场办公/, 0.4, 'JD 提到驻场'],
  [/甲方|乙方/, 0.2, 'JD 出现甲乙方表述'],
  [/外包|人力外派|项目外派/, 0.5, 'JD 直接写了外包'],
  [/(银行|运营商|国网|电网|保险|证券)项目/, 0.25, 'JD 提到特定行业项目制'],
  [/长期项目|项目周期|按项目结算/, 0.15, 'JD 提到项目制'],
  [/合同工|派遣/, 0.35, 'JD 提到派遣'],
];

/**
 * 外包做成概率，不做布尔。
 *
 * 单信号误判率很高：很多正经公司名字里也有「信息技术」。给概率 + 命中的
 * 信号列表，让用户自己判断 —— 这比一个可能错的布尔值有用得多。
 */
export function parseOutsourcing(
  jd: string,
  companyName: string,
): { likelihood: number | null; signals: OutsourcingSignal[] } {
  const signals: OutsourcingSignal[] = [];
  for (const [re, weight, name] of COMPANY_SIGNALS) {
    const m = companyName.match(re);
    if (m) signals.push({ signal: name, weight, source: m[0] });
  }
  for (const [re, weight, name] of JD_SIGNALS) {
    const m = jd.match(re);
    if (m?.index !== undefined) signals.push({ signal: name, weight, source: excerpt(jd, m.index) });
  }
  if (signals.length === 0) return { likelihood: null, signals: [] }; // 无信号 = 未知，不是 0

  // 并联累积：多个弱信号叠加，但不会因为一个强信号就直接封顶
  const p = 1 - signals.reduce((acc, s) => acc * (1 - s.weight), 1);
  return { likelihood: Math.min(0.97, Number(p.toFixed(2))), signals };
}

// ── 技术栈 ─────────────────────────────────────────────────────────────────

/**
 * 技术词表。刻意只收「JD 里会当硬要求写」的词，不收泛概念（微服务、高并发）——
 * 后者谁都会写，放进匹配里只会让所有岗位看起来都命中。
 */
export const TECH_LEXICON = [
  'go', 'golang', 'java', 'python', 'rust', 'c++', 'c#', 'php', 'ruby', 'scala', 'kotlin', 'swift',
  'typescript', 'javascript', 'node.js', 'nodejs', 'deno',
  'react', 'vue', 'angular', 'svelte', 'next.js', 'nuxt', 'flutter', 'react native',
  'spring', 'spring boot', 'spring cloud', 'gin', 'echo', 'django', 'flask', 'fastapi',
  'laravel', 'rails', '.net', 'dubbo', 'grpc', 'thrift', 'graphql',
  'mysql', 'postgresql', 'postgres', 'oracle', 'sqlserver', 'mongodb', 'redis', 'memcached',
  'elasticsearch', 'clickhouse', 'hbase', 'cassandra', 'tidb', 'oceanbase', 'doris', 'starrocks',
  'kafka', 'rabbitmq', 'rocketmq', 'pulsar', 'nats',
  'kubernetes', 'k8s', 'docker', 'helm', 'istio', 'terraform', 'ansible', 'jenkins', 'gitlab ci',
  'argocd', 'prometheus', 'grafana', 'elk', 'skywalking', 'opentelemetry',
  'aws', 'gcp', 'azure', 'aliyun', '阿里云', '腾讯云', '华为云',
  'hadoop', 'spark', 'flink', 'hive', 'airflow', 'dbt',
  'pytorch', 'tensorflow', 'langchain', 'llm', 'rag', 'transformer',
  'nginx', 'linux', 'shell', 'git',
];

const ALIAS: Record<string, string> = {
  golang: 'go', k8s: 'kubernetes', nodejs: 'node.js', postgres: 'postgresql',
  // 云厂商的中英文写法是同一件事。JD 写「阿里云」而你勾了 aliyun
  // 就不该算没命中 —— 这类错配在界面上完全看不出来。
  aliyun: '阿里云', 'alibaba cloud': '阿里云',
  'tencent cloud': '腾讯云', 'huawei cloud': '华为云',
};

/** 归一技术词。JD 侧和用户侧必须都过这一道，只归一一边等于没归一。 */
export function canonTech(term: string): string {
  const k = term.toLowerCase();
  return ALIAS[k] ?? k;
}

const canon = canonTech;

/**
 * 这些技术名同时是普通英文词。词边界拦不住它们 ——
 * 「as you go」「a rust-proof process」「swift response」都会被当成技术命中。
 *
 * 后果比看起来严重：一个 HR 总监岗的 JD 里出现一次「go」，
 * core_stack 就会算成「要求 1 项、命中 1 项」= 满分，
 * 然后这个岗位带着 80 分排在你真正想投的后端岗前面。
 * 这类假阳性比漏检危险得多，因为它是系统性的，而且看起来完全合理。
 */
const AMBIGUOUS_TERMS = new Set([
  'go', 'rust', 'swift', 'ruby', 'dart', 'spark', 'hive', 'pulsar', 'nats',
  'echo', 'gin', 'rag', 'llm', 'r',
]);

/**
 * 出现这些词，说明附近在点名一项技术，而不是在用英文的日常义。
 *
 * 刻意不收 `experience` / `skills` / `knowledge` / `经验` / `开发` 这类裸词：
 * 每份 JD 都有它们，收进来等于这道检查恒真、等于没做。
 * 收的都是带介词或限定的形式（experience with / familiarity with / years of），
 * 它们后面跟的几乎必然是一项具体技术。
 */
const TECH_INTENT =
  /熟悉|精通|掌握|擅长|技术栈|编程语言|开发语言|语言|框架|proficient|expert\s+(in|with)|programming|languages?|framework|stack|codebase|written\s+in|built\s+(with|on)|experience\s+(with|in|using)|familiar(ity)?\s+with|years?\s+of/i;

/**
 * 连字符复合词里的技术后缀。`Go-based` 是技术义，`Go-To-Market` 不是。
 *
 * 这个区分是必须的：figma 的 JD 里有一句「Familiarity with a SaaS
 * Go-To-Market business model」，前后两道检查都放它过去了 ——
 * 词边界不排斥连字符，而 `Familiarity with` 又正好在意图词表里。
 * 结果一个 GTM 岗拿到 core_stack 满分，带着 80 分排在真正的后端岗前面。
 */
const HYPHEN_TECH_SUFFIX = /^(based|lang|routines?|native|style|first|like|powered|centric)\b/i;

function inNonTechCompound(text: string, pos: number, term: string): boolean {
  // 前面挂着连字符：no-go、all-in-one 之类，基本都是复合词
  if (text[pos - 1] === '-') return true;
  const after = text.slice(pos + term.length);
  const m = after.match(/^-([a-z]+)/i);
  if (!m) return false;
  return !HYPHEN_TECH_SUFFIX.test(m[1]!);
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function matchPositions(text: string, term: string): number[] {
  const pattern = /^[\x20-\x7e]+$/.test(term)
    ? new RegExp(`(?<![a-z0-9.+#])${escapeRe(term)}(?![a-z0-9+#])`, 'gi')
    : new RegExp(escapeRe(term), 'gi');
  return [...text.matchAll(pattern)].map((m) => m.index!);
}

/**
 * 从 JD 抽技术栈。extra 传入 rubric 里的 profile.stack，
 * 这样你用过但不在通用词表里的东西（内部框架、小众库）也能命中。
 */
export function parseTechStack(jd: string, extra: string[] = []): Tristate<string[]> {
  const lower = jd.toLowerCase();
  const vocab = [...new Set([...TECH_LEXICON, ...extra.map((e) => e.toLowerCase())])]
    // 长词优先，避免 "go" 抢在 "mongodb" 前面
    .sort((a, b) => b.length - a.length);

  // 第一轮：只收不会有歧义的词，顺便记下它们的位置
  const hits = new Set<string>();
  const anchorPositions: number[] = [];
  const ambiguousCandidates: { term: string; positions: number[] }[] = [];

  for (const term of vocab) {
    if (term.length < 1) continue;
    const positions = matchPositions(lower, term);
    if (positions.length === 0) continue;
    if (AMBIGUOUS_TERMS.has(term)) {
      ambiguousCandidates.push({ term, positions });
    } else {
      hits.add(canon(term));
      anchorPositions.push(...positions);
    }
  }

  // 第二轮：有歧义的词必须有上下文佐证 ——
  // 要么旁边就是一个确凿的技术词，要么附近有「熟悉 / experience with」这类点名式意图词。
  // 两道都过不了就当它是普通英文词，宁可漏检。
  for (const { term, positions } of ambiguousCandidates) {
    const grounded = positions.some((pos) => {
      // 落在非技术复合词里的直接否掉，后面两道检查都不给机会
      if (inNonTechCompound(lower, pos, term)) return false;
      if (anchorPositions.some((a) => Math.abs(a - pos) <= 60)) return true;
      const window = lower.slice(Math.max(0, pos - 25), pos + 25);
      return TECH_INTENT.test(window);
    });
    if (grounded) {
      hits.add(canon(term));
      anchorPositions.push(positions[0]!);
    }
  }

  if (hits.size === 0) return UNKNOWN<string[]>();
  const firstIdx = Math.min(...anchorPositions);
  return t([...hits].sort(), 'explicit_jd', excerpt(jd, firstIdx));
}

/**
 * 把 JD 里的技术要求拆成三类（DESIGN §6.1）。
 *
 * 扁平列表表达不了国内 JD 最常见的那种句式：
 *
 *   「熟悉 Java / Go / Python 中至少一门」
 *   「了解 Kafka、RocketMQ 之一」
 *   「有 K8s 经验者优先」
 *
 * 当成「三项全要」来算的结果是系统性压分：一个只写 Go 的人面对
 * 「Java/Go/Python 任一」会被判成命中 1/3，而事实是完全满足。
 * 分数被压到一半以下还会顺带触发 `core_stack_below_half` 封顶 ——
 * 于是一个本该排在最前面的岗位掉到了列表底部。
 *
 * 三类的语义：
 *   - `all`   必须都会。每项各占分母 1
 *   - `anyOf` 组内会一个就算满足。每组只占分母 1
 *   - `nice`  加分项。不进分母，只加封顶的一点点
 */
export interface TechRequirements {
  all: string[];
  anyOf: string[][];
  nice: string[];
}

/** 「任选其一」的句式。放在句子里任何位置都算 —— 中文里它可前可后。 */
const ANY_OF_RE =
  /(至少(掌握|会|熟悉|精通)?[一二三1-3]\s*(门|种|项|个)|任(选)?(一|其一)|其中之一|之一|任意一(门|种|项|个)|one of|either|any of|at least one)/i;

/** 加分项句式。注意「者优先」「优先考虑」在中文 JD 里几乎总在句尾。 */
const NICE_RE =
  /(优先|加分|更佳|是(个)?加分项|nice[- ]to[- ]have|a plus|preferred|bonus)/i;

/** 按句切分。中文 JD 的换行本身就是分隔符，比标点还可靠。 */
function sentences(jd: string): string[] {
  return jd
    .split(/[\n\r；;。]+|(?<=[)\]])\s*(?=[0-9]+[.、)])/)
    .map((x) => x.trim())
    .filter(Boolean);
}

export function parseTechRequirements(jd: string, extra: string[] = []): TechRequirements {
  const all = new Set<string>();
  const anyOf: string[][] = [];
  const nice = new Set<string>();

  for (const sent of sentences(jd)) {
    const hits = parseTechStack(sent, extra).value ?? [];
    if (hits.length === 0) continue;
    if (NICE_RE.test(sent)) {
      for (const h of hits) nice.add(h);
      continue;
    }
    // 一组「任选」至少要有两个候选才有意义 —— 「至少掌握一门 Java」就是必需。
    if (hits.length > 1 && ANY_OF_RE.test(sent)) {
      anyOf.push([...new Set(hits)].sort());
      continue;
    }
    for (const h of hits) all.add(h);
  }

  // 同一个词既进了必需又进了某个任选组时，必需赢 —— 它在别处被单独要求过。
  const inAll = (t2: string): boolean => all.has(t2);
  const groups = anyOf
    .map((g) => g.filter((t2) => !inAll(t2)))
    .filter((g) => g.length > 1);

  // 加分项里出现过的必需词不再算加分 —— 否则同一个词两头拿分。
  for (const a of all) nice.delete(a);
  for (const g of groups) for (const t2 of g) nice.delete(t2);

  return { all: [...all].sort(), anyOf: groups, nice: [...nice].sort() };
}

// ── 远程 / 城市 ────────────────────────────────────────────────────────────

export function parseRemote(jd: string): Tristate<string> {
  const m = jd.match(/全职远程|远程办公|remote[- ]?first|可远程/i);
  if (m?.index !== undefined) return t('remote', 'explicit_jd', excerpt(jd, m.index));
  const h = jd.match(/混合办公|hybrid/i);
  if (h?.index !== undefined) return t('hybrid', 'explicit_jd', excerpt(jd, h.index));
  return UNKNOWN<string>();
}

/**
 * 招聘类型：实习 / 校招 / 社招。
 *
 * 为什么要单独抽：一个在读学生看到的「3-5 年经验」岗位不是「差几年」，
 * 是根本不该出现在列表里；反过来一个工作五年的人翻到「2027 届毕业生」
 * 也一样。这两种错配靠「经验年限」那一维表达不出来 ——
 * 它算出来只是扣几分，而事实是直接出局。
 *
 * 判定顺序很重要：先看实习（「实习」二字最硬），再看校招，最后才是社招。
 * 一份校招 JD 里常常同时出现「应届」和「3 年以上经验优先」。
 */
// 「4天/周」是 BOSS 实习岗的写法，JD 里常和「2027 届」一起出现 —— 排在校招前面才不会认成校招
const INTERN_RE = /实习生?(岗位|机会|招聘)?|暑期实习|日常实习|\bintern(ship)?\b|每周.{0,4}天(到岗|实习)|\d+\s*天\s*\/\s*周|实习期/i;
const CAMPUS_RE = /校园招聘|校招|应届(毕业)?生|\d{4}\s*届|毕业生专场|管培生|新人培养生|campus\s+(hire|recruit)/i;
// 「3 年以上后端开发经验」和「3 年以上经验」中间隔着的词不固定，所以留一段窄窗口，
// 而不是要求「年以上」紧挨着「经验」——后者在真实 JD 里几乎不出现
const SOCIAL_RE = /社会招聘|社招|\d+\s*年以上[^。；，\n]{0,12}经验|\d+\s*年(及以上)?\s*(相关)?(工作|开发|从业)?经验|经验\s*\d+\s*年以上/;

export type HireType = '实习' | '校招' | '社招';

export function parseHireType(jd: string): Tristate<HireType> {
  for (const [re, kind] of [[INTERN_RE, '实习'], [CAMPUS_RE, '校招'], [SOCIAL_RE, '社招']] as const) {
    const m = re.exec(jd);
    if (m) return t(kind, 'explicit_jd', excerpt(jd, m.index));
  }
  return UNKNOWN<HireType>();
}

// ── 汇总 ───────────────────────────────────────────────────────────────────

export interface ParsedAttrs {
  education: Tristate<string>;
  exp_years_min: Tristate<number>;
  /** 实习 / 校招 / 社招。对不上就不是「差几分」，是直接出局 */
  hire_type: Tristate<HireType>;
  work_schedule: Tristate<string>;
  tech_stack: Tristate<string[]>;
  /** 拆成必需 / 任选 / 加分。扁平的 tech_stack 保留，兼容旧数据与去重 */
  tech_requirements: Tristate<TechRequirements>;
  remote: Tristate<string>;
  outsourcing: Tristate<number>;
}

export interface ParseJobInput {
  jdText: string;
  companyName: string;
  salaryRaw?: string | null;
  /** 你自己账本里的技术 tag，用来扩展词表 */
  extraTech?: string[];
}

export function parseJob(input: ParseJobInput): {
  attrs: ParsedAttrs;
  salary: SalaryParse;
  outsourcingSignals: OutsourcingSignal[];
} {
  const jd = input.jdText;
  const out = parseOutsourcing(jd, input.companyName);
  const flatTech = parseTechStack(jd, input.extraTech ?? []);
  return {
    salary: parseSalary(input.salaryRaw ?? ''),
    outsourcingSignals: out.signals,
    attrs: {
      education: parseEducation(jd),
      exp_years_min: parseExperience(jd),
      hire_type: parseHireType(jd),
      work_schedule: parseSchedule(jd),
      tech_stack: flatTech,
      tech_requirements: (() => {
        const r = parseTechRequirements(jd, input.extraTech ?? []);
        const n = r.all.length + r.anyOf.length + r.nice.length;
        // source 必须是 JD 原文的一段，不能是自己拼的摘要：
        // 打分层会做子串校验（§6.4 机制②），拼出来的句子会让整个维度作废。
        // 复用扁平解析的出处 —— 它指向第一个技术词出现的位置，是真的原文。
        return n === 0 || !flatTech.source
          ? UNKNOWN<TechRequirements>()
          : t(r, 'explicit_jd', flatTech.source);
      })(),
      remote: parseRemote(jd),
      outsourcing:
        out.likelihood === null
          ? UNKNOWN<number>()
          : t(out.likelihood, 'inferred', out.signals.map((s) => s.signal).join('；')),
    },
  };
}

export const ATTR_KEYS = [
  'education', 'exp_years_min', 'work_schedule', 'tech_stack', 'remote', 'outsourcing',
] as const;
// hire_type 刻意不在这里：coverage 数的是「可打分的维度披露了几个」，
// 而招聘类型是一道闸门（对不上直接沉底），不是一个会加减分的维度。
export type AttrKey = (typeof ATTR_KEYS)[number];

/**
 * 落库时的 attrs。除了六个可打分维度，还带一些跟着走的出处信息。
 * coverage 只数这六个维度 —— 附加字段不是「披露的信息」。
 */
export interface StoredAttrs extends Partial<ParsedAttrs> {
  salary_months_confidence?: Confidence;
  salary_conflict?: boolean;
}

const UNKNOWN_TRI: Tristate<never> = { value: null, confidence: 'unknown', source: null };

/**
 * 安全读取一个维度。
 *
 * 历史数据、只填了部分字段的采集器、schema 演进 —— 都会让 attrs 缺键。
 * 缺键时返回 unknown，而不是让打分在 `undefined.confidence` 上崩掉。
 */
/**
 * 读一个三态字段。
 *
 * key 的类型不限于 ATTR_KEYS：`tech_requirements` 这类派生字段也存在
 * attrs 里，但不进 ATTR_KEYS —— coverage 数的是「JD 披露了几个维度」，
 * 而它和 tech_stack 来自同一次披露，算两次就是虚报置信度。
 */
export function attr<T>(attrs: StoredAttrs | undefined, key: AttrKey | keyof StoredAttrs): Tristate<T> {
  const v = attrs?.[key as keyof StoredAttrs] as Tristate<T> | undefined;
  return v && typeof v === 'object' && 'confidence' in v ? v : (UNKNOWN_TRI as Tristate<T>);
}

/** 已披露的维度数 / 总维度数。UI 上的「置信度」就是这个。 */
export function coverage(attrs: StoredAttrs): { known: number; total: number; ratio: number } {
  const known = ATTR_KEYS.filter((k) => attr(attrs, k).confidence !== 'unknown').length;
  return { known, total: ATTR_KEYS.length, ratio: known / ATTR_KEYS.length };
}
