import type { Db } from '../db/index.js';
import { readArtifact } from '../artifacts.js';
import { parseJob, canonTech, type TechRequirements } from '../jobs/parse.js';
import { complete, type CompleteOptions } from '../models/complete.js';
import { newId, sha256 } from '../util/hash.js';
import { versionBullets } from './versions.js';

/**
 * 简历初筛：这一版简历投这个岗，第一印象几分（DESIGN §6 的另一半）。
 *
 * ## 和岗位打分是两件事
 *
 *   `job_scores`     回答「我该不该投」。输入是 JD × 你的 rubric 参数。
 *   `resume_screens` 回答「他们会不会给我面试机会」。输入是这一版简历 × 这份 JD。
 *
 * 一个岗位可以对你适配度 90 分，而你投过去的那版简历在初筛眼里只有 55 分 ——
 * 这两个数字都对，它们说的不是同一件事。把它们合成一个分数，你就再也
 * 分不清「这个岗不适合我」和「我这份简历没讲清楚」。
 *
 * ## 确定性骨架 + 受约束的解读
 *
 * 和代码地图同一套办法。能数的东西一律自己数，不问模型：
 * JD 的必需项命中了几个、哪几个一个字都没提、有几条带数字的成果。
 * 这部分可复算、可核对，而且模型改不动。
 *
 * 模型只做它真正擅长的那一件事：以初筛的身份读一遍，说出最可能被追问的
 * 几处、以及最容易被一眼跳过的一处。它的产出是措辞建议，不是分数 ——
 * 分数由确定性部分算出来，模型碰不到。
 *
 * ## 这个分数不改变任何事实
 *
 * 它不进岗位池排序，也永远不回写主张账本。一条经历的责任等级只能由
 * 真实面试的结果改（DESIGN §5.3），一个模型的印象不算。
 */

export const SCREEN_ALGO_VERSION = 'screen-1';

export interface ScreenComponent {
  score: number;
  max: number;
  /** 算出来的依据，要能自己核对 */
  detail: string;
}

export interface ScreenTrace {
  schema_version: 1;
  algo: string;
  /** JD 里要求、简历里一个字都没提的必需项。初筛最致命的就是这个 */
  missing_must: string[];
  hit_must: string[];
  hit_any_of: string[];
  hit_nice: string[];
  components: {
    must_coverage: ScreenComponent;
    any_of_coverage: ScreenComponent;
    quantified: ScreenComponent;
    nice_bonus: ScreenComponent;
  };
  score: number;
  /** 模型那一层。没有可用模型时是 null，分数照样出得来 */
  impression: Impression | null;
  bullet_count: number;
}

export interface Impression {
  /** 最可能被追问的几处，指回具体的 bullet 序号 */
  probes: { bullet: number; question: string }[];
  /** 最容易被一眼跳过的一处 */
  skimmed: string | null;
  /** 一句话的整体印象。不是分数 */
  note: string;
  model: string;
}

/** 把一段文本里出现的技术词归一成集合。命中判定只认归一后的形态 */
function techIn(text: string, lexicon: string[]): Set<string> {
  const hay = text.toLowerCase();
  const out = new Set<string>();
  for (const t of lexicon) {
    const c = canonTech(t);
    if (!c) continue;
    // 用归一前的原词去文本里找：JD 写「Golang」而词表归一成 go，
    // 简历里写的也可能是 Golang
    if (hay.includes(t.toLowerCase()) || hay.includes(c)) out.add(c);
  }
  return out;
}

/**
 * 「带可量化成果」的判定。初筛扫一眼简历，先看见的就是数字。
 *
 * 认两种形态：
 *   - 数字 + 单位（「12 单」「800ms」「40%」）
 *   - 从 X 到 Y 的变化（「从每周 12 单降到 0」—— 结尾那个 0 没有单位，
 *     但这句话显然是个量化结果）
 *
 * 刻意不认光秃秃的数字：「参与了 3 个项目」里的 3 是背景不是成果，
 * 而年份和版本号（2024、Go 1.21）更是纯噪声。这是个代理指标，
 * 不追求精确 —— 它回答的是「一眼扫过去有没有东西抓住视线」。
 */
const UNITS =
  '%|％|倍|万|千|亿|ms|us|毫秒|微秒|秒|分钟|小时|天|周|月|人|台|次|个|条|单|笔|行|种|页|' +
  'QPS|TPS|RPS|GB|MB|KB|TB|PV|UV|DAU|MAU';
const NUM_UNIT = new RegExp(`\\d+(\\.\\d+)?\\s*(${UNITS})`, 'i');
/** 「从 X 降到 Y」「由 X 提升至 Y」。结尾的 Y 可以没有单位 */
const DELTA = /(从|由)[^，。；\s]{0,12}?\d[^，。；]{0,12}?(降|减|缩短|下降|压缩|提升|提高|增长|涨|优化)(到|至)\s*[\d.]+/;

function isQuantified(b: string): boolean {
  // 先摘掉年份和版本号，免得「2024 年重构」被当成量化成果
  const cleaned = b.replace(/(19|20)\d{2}\s*年?/g, '').replace(/\bv?\d+\.\d+(\.\d+)?\b/g, '');
  return NUM_UNIT.test(cleaned) || DELTA.test(b);
}

function countQuantified(bullets: string[]): number {
  return bullets.filter(isQuantified).length;
}

export interface ScreenInput {
  resumeVersionId: string;
  /** 不传就用这一版生成时针对的那份 JD */
  jdText?: string;
  extraTech?: string[];
  model?: CompleteOptions;
  /** 跳过模型那一层，只要确定性部分 */
  skeletonOnly?: boolean;
}

export class NothingToScreen extends Error {
  constructor(msg: string) {
    super(msg);
    this.name = 'NothingToScreen';
  }
}

const SYSTEM = `你在做简历初筛。给你一份 JD 和一份简历的要点列表。

你要做的只有一件事：以一个每份简历看 20 秒的筛选者的身份读一遍，指出
  1. 哪几条最可能被面试官抓住追问（指出是第几条，以及他会问什么）
  2. 哪一条最可能被一眼跳过（写不清楚、太抽象、或者和这个岗没关系）

不要给分数 —— 分数已经算好了，不归你。
不要夸奖，不要建议「可以加上」某个他没做过的事。
不要复述简历内容。

按这个格式输出，没有别的内容：
PROBE <第几条> | <面试官会问什么>
PROBE <第几条> | <面试官会问什么>
SKIM | <最容易被跳过的那条，以及为什么>
NOTE | <一句话整体印象>`;

function parseImpression(text: string, model: string, n: number): Impression {
  const probes: { bullet: number; question: string }[] = [];
  let skimmed: string | null = null;
  let note = '';
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    const p = /^PROBE\s+(\d+)\s*\|\s*(.+)$/i.exec(line);
    if (p) {
      const i = Number(p[1]);
      // 指向一条不存在的要点 = 它没在读给它的那份简历
      if (i >= 1 && i <= n) probes.push({ bullet: i, question: p[2]!.trim() });
      continue;
    }
    const s = /^SKIM\s*\|\s*(.+)$/i.exec(line);
    if (s) { skimmed = s[1]!.trim(); continue; }
    const t = /^NOTE\s*\|\s*(.+)$/i.exec(line);
    if (t) note = t[1]!.trim();
  }
  return { probes: probes.slice(0, 3), skimmed, note, model };
}

function jdOfVersion(db: Db, versionId: string): string {
  const v = db
    .prepare('SELECT jd_sha256 FROM resume_versions WHERE id = ?')
    .get(versionId) as { jd_sha256: string | null } | undefined;
  if (!v) throw new NothingToScreen(`没有这一版简历：${versionId}`);
  if (!v.jd_sha256) {
    throw new NothingToScreen(
      '这一版简历没有记着它针对的是哪份 JD，没法做初筛。\n' +
        '  初筛问的是「这份简历投这个岗合不合适」——  没有岗位就没有这个问题。',
    );
  }
  try {
    return readArtifact(v.jd_sha256, 'jd.md').toString('utf8');
  } catch {
    throw new NothingToScreen('这一版针对的 JD 存档读不到了（文件被删或路径变了）。');
  }
}

export interface ScreenResult {
  id: string;
  score: number;
  trace: ScreenTrace;
  cached: boolean;
}

export async function screenResume(db: Db, input: ScreenInput): Promise<ScreenResult> {
  const bullets = versionBullets(db, input.resumeVersionId);
  if (bullets.length === 0) {
    throw new NothingToScreen('这一版简历里一条要点都没有，初筛无从谈起。');
  }
  const jdText = input.jdText ?? jdOfVersion(db, input.resumeVersionId);
  const jdSha = sha256(Buffer.from(jdText, 'utf8'));

  const parsed = parseJob({ jdText, companyName: '', extraTech: input.extraTech ?? [] });
  const req: TechRequirements =
    parsed.attrs.tech_requirements.value ?? { all: [], anyOf: [], nice: [] };
  const resumeText = bullets.map((b) => b.text).join('\n');

  // ── 确定性部分。能数的一律自己数，模型改不动 ──────────────────────────
  const mustHit: string[] = [];
  const mustMiss: string[] = [];
  for (const t of req.all) {
    (techIn(resumeText, [t]).size > 0 ? mustHit : mustMiss).push(t);
  }
  const anyHit: string[] = [];
  for (const group of req.anyOf) {
    const hit = group.find((t) => techIn(resumeText, [t]).size > 0);
    if (hit) anyHit.push(hit);
  }
  const niceHit = req.nice.filter((t) => techIn(resumeText, [t]).size > 0);
  const quantified = countQuantified(bullets.map((b) => b.text));

  const mustMax = 50;
  const anyMax = 20;
  const quantMax = 20;
  const niceMax = 10;

  const mustScore = req.all.length === 0 ? mustMax : Math.round((mustHit.length / req.all.length) * mustMax);
  const anyScore = req.anyOf.length === 0 ? anyMax : Math.round((anyHit.length / req.anyOf.length) * anyMax);
  // 一半以上的要点带数字就满分。全带数字反而不像真的
  const quantTarget = Math.max(1, Math.ceil(bullets.length / 2));
  const quantScore = Math.min(quantMax, Math.round((quantified / quantTarget) * quantMax));
  const niceScore = req.nice.length === 0 ? 0 : Math.min(niceMax, niceHit.length * 5);

  const score = Math.max(0, Math.min(100, mustScore + anyScore + quantScore + niceScore));

  const trace: ScreenTrace = {
    schema_version: 1,
    algo: SCREEN_ALGO_VERSION,
    missing_must: mustMiss,
    hit_must: mustHit,
    hit_any_of: anyHit,
    hit_nice: niceHit,
    components: {
      must_coverage: {
        score: mustScore, max: mustMax,
        detail: req.all.length === 0
          ? 'JD 没写死要求哪些技术，这一项不扣分'
          : `JD 的 ${req.all.length} 项必需里命中 ${mustHit.length}`,
      },
      any_of_coverage: {
        score: anyScore, max: anyMax,
        detail: req.anyOf.length === 0
          ? 'JD 没有「任选其一」的要求'
          : `${req.anyOf.length} 组任选里满足 ${anyHit.length} 组`,
      },
      quantified: {
        score: quantScore, max: quantMax,
        detail: `${bullets.length} 条要点里 ${quantified} 条带数字（看到 ${quantTarget} 条算满）`,
      },
      nice_bonus: {
        score: niceScore, max: niceMax,
        detail: niceHit.length > 0 ? `命中加分项：${niceHit.join('、')}` : '没有命中加分项',
      },
    },
    score,
    impression: null,
    bullet_count: bullets.length,
  };

  // ── 模型那一层。挂了就只是没有这一段，分数照样出得来 ──────────────────
  let model: string | null = null;
  if (!input.skeletonOnly) {
    // 敏感级取所有引用主张里最高的一档：简历要点里带着你的项目细节
    const vis = db
      .prepare(
        `SELECT MAX(CASE c.visibility WHEN 'nda' THEN 3 WHEN 'private' THEN 2 ELSE 1 END) v
           FROM resume_bullets b LEFT JOIN claims c ON c.id = b.claim_id
          WHERE b.resume_version_id = ?`,
      )
      .get(input.resumeVersionId) as { v: number | null };
    const visibility = vis.v === 3 ? 'nda' : vis.v === 2 ? 'private' : 'public';

    const prompt = [
      'JD：', jdText.slice(0, 4000), '',
      '简历要点：',
      ...bullets.map((b, i) => `${i + 1}. ${b.text}`),
    ].join('\n');
    try {
      const r = await complete(
        { task: 'resume_rewrite', visibility, system: SYSTEM, prompt },
        { db, ...(input.model ?? {}) },
      );
      trace.impression = parseImpression(r.text, r.provider, bullets.length);
      model = r.provider;
    } catch {
      // 没有可用模型、或者私有载荷走不了云端：确定性部分本来就够用，
      // 不该因为拿不到一段点评就让整次初筛失败
      trace.impression = null;
    }
  }

  const fingerprint = sha256(
    JSON.stringify({
      algo: SCREEN_ALGO_VERSION,
      jd: jdSha,
      bullets: bullets.map((b) => b.text),
      skeleton: Boolean(input.skeletonOnly),
    }),
  );

  const hit = db
    .prepare(
      'SELECT id, score, trace_json FROM resume_screens WHERE resume_version_id = ? AND jd_sha256 = ? AND input_sha256 = ?',
    )
    .get(input.resumeVersionId, jdSha, fingerprint) as
    | { id: string; score: number; trace_json: string }
    | undefined;
  if (hit) {
    return { id: hit.id, score: hit.score, trace: JSON.parse(hit.trace_json) as ScreenTrace, cached: true };
  }

  const id = newId('screen_');
  db.prepare(
    `INSERT INTO resume_screens (id, resume_version_id, jd_sha256, input_sha256, score, trace_json, model)
     VALUES (?,?,?,?,?,?,?)`,
  ).run(id, input.resumeVersionId, jdSha, fingerprint, score, JSON.stringify(trace), model);

  return { id, score, trace, cached: false };
}

export interface ScreenRow {
  id: string;
  resumeVersionId: string;
  score: number;
  model: string | null;
  createdAt: string;
  trace: ScreenTrace;
}

/** 这一版简历做过的初筛。只追加不覆盖，所以可能有好几条 */
export function screensFor(db: Db, resumeVersionId: string): ScreenRow[] {
  return (
    db
      .prepare(
        `SELECT id, resume_version_id resumeVersionId, score, model, created_at createdAt, trace_json
           FROM resume_screens WHERE resume_version_id = ? ORDER BY created_at DESC`,
      )
      .all(resumeVersionId) as (Omit<ScreenRow, 'trace'> & { trace_json: string })[]
  ).map((r) => ({ ...r, trace: JSON.parse(r.trace_json) as ScreenTrace }));
}
