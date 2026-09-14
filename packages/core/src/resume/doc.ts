import type { Profile } from '@assit/contract';
import { usableCertificates, type BulletDraft } from './guard.js';

/**
 * 简历的**内容模型**。模板拿到的就是这个。
 *
 * 在这之前，内容组装和外观焊在 `renderHtml` 一个函数里：它一边决定
 * 「工作经历排在项目经历前面」「一条 bullet 只出现在一个地方」，
 * 一边决定「小标题是 11pt 深蓝色带下划线」。
 *
 * 这两件事的变更频率差一个量级 —— 换模板是常事，改「哪些内容进简历、
 * 按什么顺序」则是改产品。焊在一起的后果是每加一个模板就把前一半抄一遍，
 * 而抄漏的那一次不会报错，只会让某个人的简历少一段工作经历。
 *
 * 所以这里只管内容。**它不含任何样式信息，也不含 HTML。**
 * 文本一律是纯文本 —— 转义由各引擎自己做，因为 HTML 和 LaTeX 要转义的
 * 东西完全不同（LaTeX 里一个没转义的 `%` 会把整行后半截吃掉）。
 */

export interface ResumeBullet {
  text: string;
  claimId: string;
  /**
   * 文本里待补占位符的位置（`【…】` 和 `__（需补充：…）__`）。
   *
   * 交给模板而不是让模板自己去正则：占位符的形态由闸门定义，
   * 模板各认各的话，某个模板漏认一种就会把「【请补充边界】」
   * 原样印进最终 PDF —— 而那一份是要发出去的。
   */
  placeholders: { start: number; end: number }[];
}

export interface ResumeEntry {
  /** 公司 / 学校 */
  what: string;
  /** 2021-03 – 至今 */
  when: string;
  /** 职位 · 部门 · 城市 */
  sub: string;
  bullets: ResumeBullet[];
}

export interface ResumeSection {
  title: string;
  /** 有标题行的条目（工作、教育） */
  entries: ResumeEntry[];
  /** 直接挂在小标题下的要点（项目、证书） */
  bullets: ResumeBullet[];
}

export interface ResumeDoc {
  name: string;
  targetRole: string | null;
  contacts: { key: string; value: string }[];
  summary: ResumeBullet | null;
  sections: ResumeSection[];
}

export interface BuildDocInput {
  profile: Profile;
  bullets: BulletDraft[];
  summary?: string;
  targetRole?: string;
  now?: Date;
}

/**
 * 待补占位符。两种形态都要认：
 *   - `【请写清楚…】`        候选主张里没改写的边界模板
 *   - `__（需补充：…）__`    最终稿里因为数字未确认被降级的指标
 *
 * 定义放在这里、位置随文本一起交给模板，是为了让「印出来要显眼」
 * 这件事只依赖一处判断。
 */
const PLACEHOLDER_RE = /【[^】]*】|__（需补充：[^）]*）__/g;

export function findPlaceholders(text: string): { start: number; end: number }[] {
  const out: { start: number; end: number }[] = [];
  PLACEHOLDER_RE.lastIndex = 0;
  for (const m of text.matchAll(PLACEHOLDER_RE)) {
    if (m.index === undefined) continue;
    out.push({ start: m.index, end: m.index + m[0].length });
  }
  return out;
}

function bullet(text: string, claimId: string): ResumeBullet {
  return { text, claimId, placeholders: findPlaceholders(text) };
}

const CONTACT_KEYS: [string, string][] = [
  ['phone', '电话'],
  ['email', '邮箱'],
  ['city', '城市'],
  ['github', 'GitHub'],
  ['website', '主页'],
];

export function buildDoc(input: BuildDocInput): ResumeDoc {
  const { profile } = input;
  const now = input.now ?? new Date();
  const f = profile.fields;

  const emp = profile.records.employment
    .slice()
    .sort((a, b) => (b.start_at ?? '').localeCompare(a.start_at ?? ''));
  const edu = profile.records.education
    .slice()
    .sort((a, b) => (b.start_at ?? '').localeCompare(a.start_at ?? ''));
  const certs = usableCertificates(profile, now);

  const bySection = new Map<string, BulletDraft[]>();
  for (const b of input.bullets) {
    const arr = bySection.get(b.section) ?? [];
    arr.push(b);
    bySection.set(b.section, arr);
  }

  const sections: ResumeSection[] = [];

  if (emp.length > 0) {
    sections.push({
      // 实习和正式工作在网申里是两张表，这里也分开 ——
      // 一段三个月的实习混进「工作经历」，是背调会查出来的事
      title: '工作经历',
      entries: emp
        .filter((e) => (e.kind ?? '工作') === '工作')
        .map((e) => entryOf(e, bySection)),
      bullets: [],
    });
    const interns = emp.filter((e) => (e.kind ?? '工作') === '实习');
    if (interns.length > 0) {
      sections.push({ title: '实习经历', entries: interns.map((e) => entryOf(e, bySection)), bullets: [] });
    }
  }

  // section 命中公司全称的已经挂到那段经历下了，其余一律进「项目经历」。
  // 一条 bullet 只出现在一个地方 —— 重复出现会让 HR 以为你在凑字数。
  const known = new Set(emp.map((e) => e.company));
  const projects = input.bullets.filter((b) => !known.has(b.section));
  if (projects.length > 0) {
    sections.push({
      title: '项目经历',
      entries: [],
      bullets: projects.map((b) => bullet(b.text, b.claimId)),
    });
  }

  if (edu.length > 0) {
    sections.push({
      title: '教育经历',
      entries: edu.map((e) => ({
        what: e.school,
        when: `${e.start_at} – ${e.end_at ?? ''}`,
        sub: [e.degree, e.major, e.is_statutory ? '统招' : ''].filter(Boolean).join(' · '),
        bullets: [],
      })),
      bullets: [],
    });
  }

  const certLines = [
    ...certs.map((c) =>
      [c.name, c.issuer, c.expires_at ? `有效期至 ${c.expires_at}` : ''].filter(Boolean).join(' · '),
    ),
    ...profile.records.language.map((l) =>
      [l.language, l.exam, l.score].filter(Boolean).join(' · '),
    ),
  ];
  if (certLines.length > 0) {
    sections.push({
      title: '证书与语言',
      entries: [],
      bullets: certLines.map((t) => bullet(t, '')),
    });
  }

  return {
    name: f['name.zh'] ?? f['name.en'] ?? '',
    targetRole: input.targetRole ?? null,
    contacts: CONTACT_KEYS.map(([k, label]) => ({ key: label, value: f[k] ?? '' })).filter(
      (c) => c.value,
    ),
    summary: input.summary ? bullet(input.summary, '') : null,
    sections: sections.filter((s) => s.entries.length > 0 || s.bullets.length > 0),
  };
}

function entryOf(
  e: Profile['records']['employment'][number],
  bySection: Map<string, BulletDraft[]>,
): ResumeEntry {
  return {
    what: e.company,
    when: `${e.start_at} – ${e.is_current ? '至今' : (e.end_at ?? '')}`,
    sub: [e.title, e.department, e.city].filter(Boolean).join(' · '),
    bullets: (bySection.get(e.company) ?? []).map((b) => bullet(b.text, b.claimId)),
  };
}

/**
 * 按占位符把一段文本切开，交给模板各自包裹。
 *
 * 模板要做的只是「把 placeholder 那几段标显眼」，而不是自己再解析一遍 ——
 * 漏认一种形态的后果是「【请补充边界】」原样印进要发出去的 PDF。
 */
export function splitPlaceholders(b: ResumeBullet): { text: string; placeholder: boolean }[] {
  if (b.placeholders.length === 0) return [{ text: b.text, placeholder: false }];
  const out: { text: string; placeholder: boolean }[] = [];
  let at = 0;
  for (const p of b.placeholders) {
    if (p.start > at) out.push({ text: b.text.slice(at, p.start), placeholder: false });
    out.push({ text: b.text.slice(p.start, p.end), placeholder: true });
    at = p.end;
  }
  if (at < b.text.length) out.push({ text: b.text.slice(at), placeholder: false });
  return out;
}
