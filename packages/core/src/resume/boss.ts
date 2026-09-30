import type { Claim, ResponsibilityLevel } from '@assit/contract';
import type { Db } from '../db/index.js';
import type { FactBase } from '../facts/load.js';
import { canonTech } from '../jobs/parse.js';
import { rubricOrNull } from '../usecases/context.js';
import { NoArchivedJd, jdOfJob } from '../usecases/resume.js';
import { inspect, type Violation } from './guard.js';
import { baselineBullet, extractTokens, selectClaims } from './select.js';

/**
 * BOSS 在线简历（plan S1.5）。
 *
 * 口径和按 JD 出的 PDF 不一样，三条写死：
 *
 * 1. **不按岗位出。** BOSS 上的在线简历是所有 HR 看到的同一份，所以选哪些主张
 *    和 JD 无关 —— 传了岗位也只用来给关键词和主张排序，不增不减。
 * 2. **不调模型。** 材料全部来自你自己写过、核过的句子。改写那条路以后再接，
 *    先把确定性的这一版做对。
 * 3. **经历描述这一组不出。** 上限没人数过（不编数），而且主张没有雇主字段，
 *    分不出哪条经历属于哪家公司 —— 硬凑一段，就是把 A 公司做的事写到 B 公司名下。
 */

export interface BossLimits {
  advantageMax: number;
  /** 建议下限：太短的「个人优势」等于没写 */
  advantageMin: number;
  projectMax: number;
  /** 未确认，见文件头第 3 条 */
  experienceMax: number | null;
  source: string;
}

/**
 * BOSS 在线简历三个文本框的字数上限。
 * 2026-09-30 用户在 BOSS 网页版编辑页看到的计数器，不是猜的。
 * 页面改版后这里要跟着改；改了要在这条注释里记日期。
 */
export const BOSS_LIMITS: Readonly<BossLimits> = {
  advantageMax: 200,
  advantageMin: 100,
  projectMax: 500,
  experienceMax: null,
  source: '2026-09-30 用户在 BOSS 网页版确认',
};

export interface BossField {
  key: 'advantage' | 'project';
  /** 「个人优势」 / 「项目：<仓库名>」 */
  title: string;
  text: string;
  /** code point 数：一个汉字算 1，和 BOSS 页面的计数器一致 */
  chars: number;
  max: number;
  min: number | null;
  /** chars > max */
  over: boolean;
  /** min != null && chars < min */
  short: boolean;
  claimIds: string[];
  /** 为了塞进预算被丢掉的主张，从相关性最低的丢 */
  dropped: string[];
}

export interface BossCopy {
  jobId: string | null;
  fields: BossField[];
  /** skip = JD 提到但你没有证据的词。只展示，不写进任何一段 */
  keywords: { use: string[]; skip: string[] };
  /** 没进文案的主张：待确认 / 已过期 / 越级用词 / 数字无出处 / 边界没写 */
  excluded: { claimId: string; reason: string }[];
  limits: BossLimits;
  /** 传了岗位但没能用上它的 JD 时说为什么。null = 没什么要说的 */
  note: string | null;
}

export interface BossCopyOptions {
  jobId?: string;
  /** 直接给 JD 原文（测试用；界面走 jobId 读存档） */
  jdText?: string;
  limits?: Partial<BossLimits>;
}

/** 和 BOSS 页面一样按 code point 数，不是按 UTF-16 单元 */
export const countChars = (s: string): number => [...s].length;

const LEVEL_RANK: Record<ResponsibilityLevel, number> = {
  项目负责人: 4,
  主导方案或交付: 3,
  负责模块: 2,
  参与: 1,
};

/**
 * 这几类违规整条剔除。闸门只有一处（`inspect`），这里不另写词表 ——
 * 两份词表迟早漂移，漂移的那一天就是「参与」被写成「主导」发给所有 HR 的那一天。
 */
const FATAL: Violation['kind'][] = ['level_overreach', 'unsupported_number', 'unwritten_boundary'];

/** 个人优势是概述：只要句子本身，不带指标括号 */
function phrase(c: Claim): string {
  return (c.candidate_wording ?? c.source_fact).trim().replace(/[。.；;]+$/, '');
}

/** 主张文本里能当作「你有证据」的那部分。不含文件路径 —— 路径里的词不是你会的技术 */
function evidenceText(c: Claim): string {
  return [
    c.source_fact,
    c.candidate_wording ?? '',
    c.candidate_wording_en ?? '',
    c.tags.join(' '),
    Object.values(c.interview_details ?? {}).join(' '),
  ].join('\n');
}

const LATIN_TOKEN = /^[a-z][a-z0-9+#._-]*$/;

/** 拉丁 token 的出现次数，按技术词归一（golang → go、k8s → kubernetes） */
function latinFreq(text: string): Map<string, number> {
  const out = new Map<string, number>();
  for (const [t, w] of extractTokens(text)) {
    if (!LATIN_TOKEN.test(t)) continue;
    const k = canonTech(t);
    out.set(k, (out.get(k) ?? 0) + w);
  }
  return out;
}

/**
 * 一个技术词在 JD 里出现了几次。
 * `spring boot`、`阿里云` 这种不是一个拉丁 token，按原文数
 */
function jdCount(term: string, jdLower: string, freq: Map<string, number>): number {
  const t = canonTech(term);
  if (LATIN_TOKEN.test(t)) return freq.get(t) ?? 0;
  return jdLower.split(t).length - 1;
}

/**
 * rubric 里的技术栈是归一后的小写（go / mysql），直接印在简历上不像话。
 * 主张原文（其次 JD）里怎么写的就怎么印（Go / MySQL）；都没写过的原样
 */
function displayTerm(term: string, corpus: string): string {
  const esc = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = new RegExp(`(?<![A-Za-z0-9.+#])${esc}(?![A-Za-z0-9+#])`, 'i').exec(corpus);
  return m ? m[0] : term;
}

/** 逐条往预算里塞，塞不下就停：后面的相关性更低，不许越过一条长的去塞一条短的 */
function pack(
  items: { id: string; text: string }[],
  render: (texts: string[]) => string,
  max: number,
): { text: string; used: string[]; dropped: string[] } {
  const used: { id: string; text: string }[] = [];
  let i = 0;
  for (; i < items.length; i++) {
    const next = [...used, items[i]!];
    if (countChars(render(next.map((x) => x.text))) > max) break;
    used.push(items[i]!);
  }
  return {
    text: render(used.map((x) => x.text)),
    used: used.map((x) => x.id),
    dropped: items.slice(i).map((x) => x.id),
  };
}

function field(
  key: BossField['key'], title: string, text: string, max: number, min: number | null,
  claimIds: string[], dropped: string[],
): BossField {
  const chars = countChars(text);
  return {
    key, title, text, chars, max, min,
    over: chars > max,
    short: min !== null && chars < min,
    claimIds, dropped,
  };
}

export function bossCopy(db: Db, facts: FactBase, opts: BossCopyOptions = {}): BossCopy {
  const limits: BossLimits = { ...BOSS_LIMITS, ...opts.limits };

  let jdText = opts.jdText?.trim() ?? '';
  let jobId: string | null = null;
  let note: string | null = null;
  if (!jdText && opts.jobId) {
    try {
      jdText = jdOfJob(db, opts.jobId).jdText.trim();
      jobId = opts.jobId;
    } catch (e) {
      // 岗位只用来排序，没有 JD 存档不该让整份文案出不来
      if (!(e instanceof NoArchivedJd)) throw e;
      note = '这个岗位没有 JD 存档，没法按它排序；下面是按责任等级排的';
    }
  } else if (jdText) {
    jobId = opts.jobId ?? null;
  }

  // ── 1. 候选：只要已确认的。口径和 generate.ts 的 excludedClaims 一致 ──
  const excluded: BossCopy['excluded'] = [];
  const confirmed: Claim[] = [];
  for (const c of facts.claims) {
    if (c.verification_status === '已确认') confirmed.push(c);
    // 「不采用」是你已经做过的决定，不再报一遍
    else if (c.verification_status !== '不采用') {
      excluded.push({ claimId: c.id, reason: `仍是「${c.verification_status}」，先去核实` });
    }
  }

  // ── 2. 每条过闸门，越级 / 数字无出处 / 边界没写的整条剔除 ──
  const usable: Claim[] = [];
  const bullets = new Map<string, string>();
  for (const c of confirmed) {
    const text = baselineBullet(c, { includePlaceholders: false });
    const bad = inspect({ mode: 'final', claims: [c], bullets: [{ claimId: c.id, section: 'boss', text }] })
      .filter((v) => FATAL.includes(v.kind));
    if (bad.length > 0) {
      excluded.push({ claimId: c.id, reason: bad.map((v) => v.message).join('；') });
      continue;
    }
    usable.push(c);
    bullets.set(c.id, text);
  }

  // ── 3. 排序：有 JD 按相关性，没有就按责任等级。和 JD 没交集的照样留着，排在后面 ──
  const byLevel = (a: Claim, b: Claim) =>
    LEVEL_RANK[b.responsibility_level] - LEVEL_RANK[a.responsibility_level] || a.id.localeCompare(b.id);
  let ranked: Claim[];
  if (jdText) {
    const scored = selectClaims(usable, jdText, { max: 999 }).map((s) => s.claim);
    const seen = new Set(scored.map((c) => c.id));
    ranked = [...scored, ...usable.filter((c) => !seen.has(c.id)).sort(byLevel)];
  } else {
    ranked = [...usable].sort(byLevel);
  }

  // ── 关键词：你有证据的 vs JD 提到但你没有的 ──
  const stack = (rubricOrNull()?.rubric.profile.stack ?? []).map(canonTech);
  const proven = new Set<string>(stack);
  for (const c of confirmed) for (const t of latinFreq(evidenceText(c)).keys()) proven.add(t);
  const jdLower = jdText.toLowerCase();
  const jdFreq = latinFreq(jdText);

  let keywords: BossCopy['keywords'];
  let stackShown: string[];
  if (jdText) {
    const byFreq = (a: string, b: string) => (jdFreq.get(b) ?? 0) - (jdFreq.get(a) ?? 0) || a.localeCompare(b);
    const tokens = [...jdFreq.keys()];
    keywords = {
      use: tokens.filter((t) => proven.has(t)).sort(byFreq),
      // 只展示，不写进任何一段 —— 不为了凑 JD 的词去编一段经历
      skip: tokens.filter((t) => !proven.has(t)).sort(byFreq),
    };
    stackShown = stack
      .map((t) => ({ t, n: jdCount(t, jdLower, jdFreq) }))
      .filter((x) => x.n > 0)
      .sort((a, b) => b.n - a.n || a.t.localeCompare(b.t))
      .map((x) => x.t);
  } else {
    keywords = { use: [...stack], skip: [] };
    stackShown = [...stack];
  }

  if (usable.length === 0) {
    // 界面据此说「先去核实」，而不是给一段只有「熟悉 Go」的个人优势
    return { jobId, fields: [], keywords, excluded, limits, note };
  }

  // 主张原文优先，其次 JD —— 只决定大小写怎么印，不决定印哪些词
  const corpus = [...confirmed.map(evidenceText), jdText].join('\n');
  const fields: BossField[] = [];

  // ── 4. 个人优势：「熟悉 A、B、C」+ 各主张一句话，用「；」连 ──
  const terms: string[] = [];
  for (const t of stackShown.map((x) => displayTerm(x, corpus))) {
    // 技术栈本身也得在预算里：列二十个技术名会把主张全挤出去
    if (countChars(`熟悉 ${[...terms, t].join('、')}。`) > limits.advantageMax) break;
    terms.push(t);
  }
  const lead = terms.length > 0 ? [`熟悉 ${terms.join('、')}`] : [];
  const adv = pack(
    ranked.map((c) => ({ id: c.id, text: phrase(c) })),
    (texts) => {
      const parts = [...lead, ...texts];
      return parts.length > 0 ? `${parts.join('；')}。` : '';
    },
    limits.advantageMax,
  );
  fields.push(field('advantage', '个人优势', adv.text, limits.advantageMax, limits.advantageMin, adv.used, adv.dropped));

  // ── 5. 项目描述：按仓库分组，组内编号，每组 ≤ 上限 ──
  const OTHER = '其他项目';
  const groups = new Map<string, Claim[]>();
  for (const c of ranked) {
    const repo = c.code_evidence?.repo?.trim();
    const name = repo ? repo.split('/').pop() || repo : OTHER;
    groups.set(name, [...(groups.get(name) ?? []), c]);
  }
  // Map 保持插入顺序：哪组先出现取决于它最相关的那条排第几
  for (const [name, cs] of groups) {
    const p = pack(
      cs.map((c) => ({ id: c.id, text: bullets.get(c.id)! })),
      (texts) => texts.map((t, i) => `${i + 1}. ${t}`).join('\n'),
      limits.projectMax,
    );
    fields.push(field('project', `项目：${name}`, p.text, limits.projectMax, null, p.used, p.dropped));
  }

  return { jobId, fields, keywords, excluded, limits, note };
}
