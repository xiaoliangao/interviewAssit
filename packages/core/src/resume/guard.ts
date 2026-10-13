import {
  LEVEL_FORBIDDEN_TERMS,
  ResponsibilityLevel,
  type Claim,
  type Metric,
  type Profile,
} from '@assit/contract';

/**
 * 诚实性闸门（DESIGN §13.7）。
 *
 * 设计文档声称这些规则「在代码层强制」。声称没有用 —— 所以它们在这里，
 * 是渲染路径上绕不过去的一个函数，并且 §7.2 的守门测试会证明它真的拦得住。
 *
 * 最容易出事的不是模型胡编一个项目，而是把「参与」写成「主导」、
 * 给一个没测过的数字补个「提升 30%」。面试第二轮就会被问穿。
 */

export type RenderMode = 'draft' | 'final';

export interface Violation {
  kind:
    | 'unconfirmed_claim'
    | 'expired_claim'
    | 'dropped_claim'
    | 'level_overreach'
    | 'unfilled_metric'
    | 'unsupported_number'
    | 'unwritten_boundary'
    | 'expired_certificate';
  claimId?: string;
  message: string;
  detail?: string;
}

export class GuardViolation extends Error {
  constructor(readonly violations: Violation[]) {
    super(
      `简历未通过检查（${violations.length} 处）：\n` +
        violations.map((v) => `  ${v.message}`).join('\n'),
    );
    this.name = 'GuardViolation';
  }
}

export const PLACEHOLDER_RE = /__（需补充[^）]*）__/;

/**
 * 候选主张里还没被人改写的边界模板（`【请…】`）。
 *
 * `propose` 产出的 boundary 是一段给你看的提示，不是能出现在简历上的话。
 * 压缩包导入的仓库尤其重要：那里归因不可用，边界是「哪部分是我做的」
 * 唯一的来源 —— 没补就进最终简历，等于默认整块都是你的。
 */
export const BOUNDARY_TODO_RE = /【[^】]*】/;

/** 待补的数字渲染成占位符，永不由模型代填。 */
export function renderMetric(m: Metric): string {
  if (m.status === '待补' || m.after === null) {
    return `__（需补充：${m.name}${m.unit ? ` / ${m.unit}` : ''}）__`;
  }
  const unit = m.unit ?? '';
  if (m.before === null) return `${m.name} ${m.after}${unit}`;
  return `${m.name} ${m.before}${unit} → ${m.after}${unit}`;
}

/**
 * 数字溯源（code-review R01）。
 *
 * 改写模型最危险的产物不是编一个项目 —— 那一眼能看出来 ——
 * 而是给一条真实经历补一个看起来很合理的数字：
 * 「重构库存扣减链路」变成「重构库存扣减链路，延迟降低 80%」。
 * 提示词里写「不得新增数字」挡不住它：提示词是请求，不是约束。
 *
 * 规则只有一条，但它足够硬：
 *
 *   bullet 里出现的每一个数，都必须能在这条主张自己的材料里找到。
 *
 * 不需要为「技术版本号」开白名单：如果这条主张根本没提过 HTTP/2，
 * 那么简历上出现 HTTP/2 同样是编的。跨主张借数字也不行 ——
 * A 项目的 P99 不能安到 B 项目头上，那正是最难被发现的一类假话。
 */

const CN_DIGITS: Record<string, string> = {
  〇: '0', 零: '0', 一: '1', 二: '2', 两: '2', 三: '3', 四: '4',
  五: '5', 六: '6', 七: '7', 八: '8', 九: '9',
};

/**
 * 中文数字 → 数值，只覆盖 0–99。
 *
 * 「八十」必须能算成 80：算成 8 会要求材料里出现 8，
 * 于是一条写着 80% 的合法 bullet 被判成编造 —— 误杀比漏网更糟，
 * 它会在 final 模式直接抛错，把人挡在生成简历之外。
 *
 * 超出两位数（百 / 千 / 万的组合）返回 null，让上层保持原样：
 * 一个写错的进位规则会把该拦的数悄悄放行，而那是这道闸门存在的理由。
 */
function cnToNum(text: string): number | null {
  if (/^[〇零一二两三四五六七八九]$/.test(text)) return Number(CN_DIGITS[text]);
  const m = /^([一二两三四五六七八九])?十([一二两三四五六七八九])?$/.exec(text);
  if (!m) return null;
  const tens = m[1] ? Number(CN_DIGITS[m[1]]) : 1;
  const ones = m[2] ? Number(CN_DIGITS[m[2]]) : 0;
  return tens * 10 + ones;
}

/**
 * 把中文数字换成阿拉伯数字，好和材料里的写法对上。
 *
 * 只处理「三倍」「百分之八十」这类逐字替换能覆盖的写法，
 * 不做十进制组合（「二十三」不会变成 23）：组合规则一旦写错，
 * 会把一个本该拦下的数悄悄放行，而那比漏掉一种写法危险得多。
 * 组合写法在这里会退化成若干单字数字，仍然要求逐个在材料里出现。
 */
function normalizeNumbers(text: string): string {
  let out = text;
  // 只在真正表量的上下文里把中文数字换成阿拉伯数字。
  // 无差别替换会把「做了一些事」变成「做了1些事」，于是一条完全正常的
  // bullet 被判成「用了没出处的数字 1」—— 误杀比漏网更糟：
  // 它会在 final 模式直接抛错，把人挡在生成简历之外。
  out = out.replace(/百分之\s*([〇零一二两三四五六七八九十]+)/g, (m, n: string) => {
    const v = cnToNum(n);
    return v === null ? m : `百分之${v}`;
  });
  out = out.replace(/([〇零一二两三四五六七八九十]+)(?=[倍成万亿])/g, (m, n: string) => {
    const v = cnToNum(n);
    return v === null ? m : String(v);
  });
  out = out.replace(/百分之\s*(\d+(?:\.\d+)?)/g, '$1%');
  // 千分位、全角数字、数字中间的空格
  out = out.replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0));
  out = out.replace(/(\d),(?=\d{3}\b)/g, '$1');
  return out;
}

/** 文本里出现的全部数值 token（归一化之后）。 */
export function numericTokens(text: string): string[] {
  const norm = normalizeNumbers(text);
  return [...norm.matchAll(/\d+(?:\.\d+)?/g)].map((m) => m[0].replace(/^0+(?=\d)/, ''));
}

/**
 * 一条主张里允许出现在简历上的数字来自哪里：
 * 它自己的叙述、边界、追问素材，以及已确认的指标。
 *
 * 「待补」的指标刻意不算数：它的值就是还没核实的那个数。
 */
export function claimNumberSources(c: Claim): string[] {
  const out: string[] = [
    c.source_fact,
    c.candidate_wording ?? '',
    c.boundary,
    ...Object.values(c.interview_details ?? {}).map((v) => String(v ?? '')),
    ...(c.tags ?? []),
  ];
  for (const m of c.metrics ?? []) {
    if (m.status === '待补') continue;
    out.push(`${m.name} ${m.before ?? ''} ${m.after ?? ''} ${m.unit ?? ''}`);
  }
  return out;
}

/** bullet 里找不到出处的那些数。空数组 = 每个数都能指回材料。 */
export function unsupportedNumbers(text: string, sources: string[]): string[] {
  const have = new Set(sources.flatMap(numericTokens));
  return [...new Set(numericTokens(text))].filter((n) => !have.has(n));
}

/**
 * 越级用词检查。
 *
 * 判断口径和 career-pivot skill 里的「重述红线」一致：
 * 如果 HR 打电话给前雇主核实，这个说法还站得住吗。
 */
export function checkLevelOverreach(text: string, claim: Claim): Violation | null {
  const hit = overreachTerm(text, claim.responsibility_level);
  if (!hit) return null;
  return {
    kind: 'level_overreach',
    claimId: claim.id,
    message: `「${hit}」超出了该经历要点的参与程度（${claim.responsibility_level}）`,
    detail: text,
  };
}

/** 这段文字里第一个超出该参与程度的词；没有就是 null */
export function overreachTerm(text: string, level: ResponsibilityLevel): string | null {
  const forbidden = LEVEL_FORBIDDEN_TERMS[level] ?? [];
  const lower = text.toLowerCase();
  return (
    forbidden.find((term) => (/[a-z]/.test(term) ? lower.includes(term.toLowerCase()) : text.includes(term))) ??
    null
  );
}

/**
 * 一段文字自己声称的参与程度：从「参与」往上找，第一档不越级的就是它。
 * 「负责订单系统」声称的是「负责模块」，「主导重构」声称的是「主导方案或交付」。
 *
 * 从旧简历导入时用它定默认值和上限：沿用原文说过的，不往上抬。
 * `word` 是把它推上去的那个词，界面上照着说「原文写的是『负责』」
 */
export function impliedLevel(text: string): { level: ResponsibilityLevel; word: string | null } {
  let word: string | null = null;
  for (const level of ResponsibilityLevel.options) {
    const hit = overreachTerm(text, level);
    if (!hit) return { level, word };
    word = hit;
  }
  return { level: '项目负责人', word };
}

export interface BulletDraft {
  claimId: string;
  section: string;
  text: string;
}

export interface GuardInput {
  mode: RenderMode;
  claims: Claim[];
  bullets: BulletDraft[];
  profile?: Profile;
  now?: Date;
}

function isExpired(iso: string | null | undefined, now: Date): boolean {
  if (!iso) return false;
  const d = new Date(iso.length === 7 ? `${iso}-01` : iso);
  return !Number.isNaN(d.getTime()) && d.getTime() < now.getTime();
}

/**
 * 返回全部违规，而不是遇到第一条就抛。
 * 一次把该修的都告诉你，比修一条跑一次高效得多。
 */
export function inspect(input: GuardInput): Violation[] {
  const now = input.now ?? new Date();
  const violations: Violation[] = [];
  const byId = new Map(input.claims.map((c) => [c.id, c]));

  for (const c of input.claims) {
    if (c.verification_status === '不采用') {
      violations.push({
        kind: 'dropped_claim',
        claimId: c.id,
        message: `经历要点 ${c.id} 已标记为「不采用」，不能出现在简历中`,
      });
      continue;
    }
    // draft 允许待确认/已过期进来（带占位标记），final 一律拦下
    if (input.mode === 'final' && c.verification_status === '待确认') {
      violations.push({
        kind: 'unconfirmed_claim',
        claimId: c.id,
        message: `经历要点 ${c.id} 仍为「待确认」，不能用于正式版`,
        detail: '请先确认，或从这份简历中移除',
      });
    }
    if (input.mode === 'final' && c.verification_status === '已过期') {
      violations.push({
        kind: 'expired_claim',
        claimId: c.id,
        message: `经历要点 ${c.id} 已过期（最近核实：${c.last_verified ?? '从未'}）`,
        detail: '请重新核实并更新核实日期',
      });
    }
  }

  for (const b of input.bullets) {
    const claim = byId.get(b.claimId);
    if (!claim) {
      violations.push({
        kind: 'dropped_claim',
        claimId: b.claimId,
        message: `简历条目引用的经历要点 ${b.claimId} 不存在`,
      });
      continue;
    }
    const over = checkLevelOverreach(b.text, claim);
    if (over) violations.push(over);

    // 数字必须能指回这条主张自己的材料。放在 inspect 里而不是只在
    // 改写的接收逻辑里：这样任何产出 bullet 的路径都被同一道闸门覆盖，
    // 而不是只有「我记得加了检查」的那一条。
    const bad = unsupportedNumbers(b.text, claimNumberSources(claim));
    if (bad.length > 0) {
      violations.push({
        kind: 'unsupported_number',
        claimId: claim.id,
        message: `简历条目中的数字没有出处：${bad.join('、')}`,
        detail:
          `${b.text}\n  该经历要点的材料中没有这些数字。如需使用，请先写入经历要点` +
          '（原始事实、指标或追问素材），核实后再用于简历。',
      });
    }

    if (input.mode === 'final' && BOUNDARY_TODO_RE.test(claim.boundary ?? '')) {
      violations.push({
        kind: 'unwritten_boundary',
        claimId: claim.id,
        message: `经历要点 ${claim.id} 的「个人贡献」尚未填写，不能用于正式版`,
        detail:
          `${claim.boundary}\n  请说明哪些部分是你做的。` +
          '未填写时，整块工作会被视为都由你完成。',
      });
    }

    if (input.mode === 'final' && PLACEHOLDER_RE.test(b.text)) {
      violations.push({
        kind: 'unfilled_metric',
        claimId: claim.id,
        message: `简历条目中仍有待补充的占位符，不能用于正式版`,
        detail: b.text,
      });
    }
  }

  if (input.profile) {
    for (const cert of input.profile.records.certificate) {
      if (isExpired(cert.expires_at, now)) {
        violations.push({
          kind: 'expired_certificate',
          message: `证书「${cert.name}」已于 ${cert.expires_at} 过期，不会输出到简历`,
        });
      }
    }
  }

  return violations;
}

/** final 模式下有任何违规即抛错。draft 模式只把 level_overreach 当致命。 */
export function assertRenderable(input: GuardInput): Violation[] {
  const all = inspect(input);
  const fatal =
    input.mode === 'final' ? all.filter((v) => v.kind !== 'expired_certificate') : all.filter((v) => v.kind === 'level_overreach' || v.kind === 'dropped_claim');
  if (fatal.length > 0) throw new GuardViolation(fatal);
  return all;
}

/** 过期证书直接从输出里剔除，不是警告一下还照样渲染。 */
export function usableCertificates(profile: Profile, now = new Date()) {
  return profile.records.certificate.filter((c) => !isExpired(c.expires_at, now));
}
