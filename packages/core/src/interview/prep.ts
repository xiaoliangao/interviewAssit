import { putArtifact, readArtifact } from '../artifacts.js';
import type { Db } from '../db/index.js';
import { matchTopic } from '../drill/practice.js';
import { attr, type StoredAttrs } from '../jobs/parse.js';
import { extraTech } from '../usecases/context.js';
import { newId, sha256 } from '../util/hash.js';
import { allReadiness, readinessOf, type ClaimReadiness } from './readiness.js';

/**
 * 备战包（plan S2.3）：为某次投递的某一场面试，把「当时材料」拍成一个不可变 revision。
 *
 * 为什么要拍：模拟面试原来按「当前岗位 + 采用中的简历」出题，读的是 `jobs.attrs`、
 * 最新一次打分、`claims` 的当前行。你投完之后改 JD、改主张、重新打分，准备的对象
 * 就跟着变了 —— 和投递快照（R02 / R03）是同一类问题，只是发生在面试侧。
 *
 * 结构上分两栏，**不许混**：
 *
 *   frozen   投递当时的材料。只从 artifact 读，读不到就报错 —— 拿当前值凑一份，
 *            就是让现在的主张冒充当时的主张
 *   current  你现在的状态：准备度、生成之后的事实更正、错题。这些冻住就是
 *            让历史值冒充当前状态
 *
 * 已经冻住的东西（JD、PDF、简历版本、投递时的评分）只存指针，不再复制一份。
 * 这次要冻的是：主张本身（面试官追问的是边界和细节，不是 bullet 文案）、
 * JD 的解析属性（reparse 会改它）、选定的题和每道为什么选。
 */

export interface FrozenClaim {
  id: string;
  sourceFact: string;
  wording: string | null;
  level: string;
  status: string;
  boundary: string;
  visibility: string;
  metrics: { name: string; before: number | null; after: number | null; unit?: string; status: string }[];
  /** 复核清单四项：decision / difficulty / verification / result */
  details: Record<string, string>;
  modules: string[];
  repo: string | null;
}

export type PrepReason = 'claim' | 'stack' | 'weak';

export interface FrozenQuestion {
  questionId: string;
  content: string;
  topic: string | null;
  sourceType: string;
  credibility: string;
  claimId: string | null;
  /** 为什么进这个包。三种，不许空 */
  reason: PrepReason;
  because: string;
}

export interface FrozenScore {
  scoreId: string;
  finalScore: number;
  hardGaps: string[];
  unknownDims: string[];
  components: { dim: string; score: number; max: number; evidence: string }[];
}

/**
 * 冻结物本体（artifact 里的 JSON）。
 *
 * 没有 createdAt：内容寻址靠的就是「材料一点没变，字节就一模一样」，
 * 塞一个时间戳进来，每一版的 hash 都不同，「材料没变就不新建」就做不成了。
 * 生成时间在 `prep_packs.created_at`。
 */
export interface FrozenPrepPack {
  schema: 1;
  application: { id: string; company: string; title: string; channel: string; sentAt: string };
  /** 正文不复制，读 artifact（jd.md） */
  jdSha256: string;
  resume: { versionId: string | null; bullets: { claimId: string; section: string; text: string }[] };
  /** 那一版简历挂到的主张，生成这一刻的样子 */
  claims: FrozenClaim[];
  /** `jobs.attrs` 当时的值。只给出题用，不进协议 —— 界面要的在 view 的 `jd` 里 */
  attrs: StoredAttrs | null;
  /** 投递时那次打分。投的时候没打分就是 null，不拿后来的分数补 */
  score: FrozenScore | null;
  questions: FrozenQuestion[];
  /** 当时就缺的东西，人话 */
  missing: string[];
}

/** 给界面的冻结物：`attrs` 这个三态大对象换成收窄过的几项 */
export interface FrozenPrepPackView extends Omit<FrozenPrepPack, 'attrs'> {
  jd: { stack: string[]; education: string | null; expYearsMin: number | null; hireType: string | null };
  /** 当时那份 JD 的正文（内容寻址存档，投递时就冻住了）。存档丢了是 null */
  jdText: string | null;
}

export interface PrepCorrection {
  claimId: string;
  field: string;
  from: string | null;
  to: string | null;
  source: string;
  occurredAt: string;
  note: string | null;
}

export interface PrepPackView {
  id: string;
  applicationId: string;
  scheduleId: string | null;
  revision: number;
  /** 这次投递一共几版。界面上「第 N 版 / 共 M 版」 */
  revisions: number;
  createdAt: string;
  /** 你自己的备注。可改，不是冻结物 */
  note: string | null;
  /** 只有 createPrepPack 会填：材料没变、没新建时说一句 */
  notice: string | null;
  /** 当前排期（改期后是新时间 —— 这是「现在」） */
  schedule: { round: string; startAt: string; status: string } | null;
  frozen: FrozenPrepPackView;
  current: {
    /** 包里每条主张现在的准备度（interview/readiness.ts） */
    readiness: ClaimReadiness[];
    /** 生成之后的事实更正：claim_events 里水位之后、包里主张的那些 */
    corrections: PrepCorrection[];
    /** 现在的错题：包里的题里还没答上来的，加上生成之后新栽的真实面试题 */
    weakNow: { questionId: string; lastGrade: number; origin: string | null }[];
    /** 这个挂牌后来又采到了不同的 JD（不影响这个包，但要说） */
    jdChanged: boolean;
    staleReasons: string[];
  };
}

export interface PrepPackRow {
  id: string;
  applicationId: string;
  scheduleId: string | null;
  revision: number;
  createdAt: string;
  note: string | null;
  stale: boolean;
}

/** 一包最多几道题。超出按 真实错题 > 主张 > 技术栈 截 */
export const PREP_MAX_QUESTIONS = 40;

interface PackRow {
  id: string;
  application_id: string;
  schedule_id: string | null;
  revision: number;
  artifact_sha256: string;
  jd_sha256: string;
  resume_version_id: string | null;
  score_id: string | null;
  claim_event_watermark: number;
  readiness_event_watermark: number;
  note: string | null;
  created_at: string;
}

function parse<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== 'string' || !raw.trim()) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

const short = (s: string, n = 24) => (s.length > n ? `${s.slice(0, n)}…` : s);

// ── 生成 ───────────────────────────────────────────────────────────────────

interface AppRow {
  id: string;
  channel: string;
  sent_at: string;
  jd_sha256: string;
  score_id: string | null;
  resume_version_id: string | null;
  company: string;
  title: string;
  attrs: string | null;
}

/** 把冻结物拼出来。只在生成时调用 —— 这里读当前表是对的，因为「当时」就是现在这一刻 */
function freeze(db: Db, a: AppRow): FrozenPrepPack {
  const missing: string[] = [];

  const bullets = a.resume_version_id
    ? (db
        .prepare(
          `SELECT claim_id claimId, section, text FROM resume_bullets
            WHERE resume_version_id = ? ORDER BY sort_order, id`,
        )
        .all(a.resume_version_id) as { claimId: string; section: string; text: string }[])
    : [];
  if (!a.resume_version_id) missing.push('这次投递没记是哪一版简历，简历深挖没有材料');
  else if (bullets.length === 0) missing.push('那一版简历没挂主张，简历深挖没有材料');

  const claimIds = [...new Set(bullets.map((b) => b.claimId))];
  const claims: FrozenClaim[] = [];
  for (const id of claimIds) {
    const c = db
      .prepare(
        `SELECT id, source_fact, candidate_wording, responsibility_level, verification_status,
                boundary, visibility, metrics, interview_details, code_evidence
           FROM claims WHERE id = ?`,
      )
      .get(id) as Record<string, unknown> | undefined;
    if (!c) {
      missing.push(`主张 ${id} 已经不在库里，简历上那一条没有底稿`);
      continue;
    }
    const ev = parse<Record<string, any> | null>(c.code_evidence, null);
    const metrics = parse<Record<string, any>[]>(c.metrics, []);
    const details = parse<Record<string, unknown>>(c.interview_details, {});
    claims.push({
      id: String(c.id),
      sourceFact: String(c.source_fact),
      wording: (c.candidate_wording as string | null) ?? null,
      level: String(c.responsibility_level),
      status: String(c.verification_status),
      boundary: String(c.boundary ?? ''),
      visibility: String(c.visibility),
      metrics: metrics.map((m) => ({
        name: String(m?.name ?? ''),
        before: typeof m?.before === 'number' ? m.before : null,
        after: typeof m?.after === 'number' ? m.after : null,
        ...(m?.unit ? { unit: String(m.unit) } : {}),
        status: String(m?.status ?? ''),
      })),
      details: Object.fromEntries(
        Object.entries(details)
          .filter(([, v]) => typeof v === 'string' && v.trim())
          .map(([k, v]) => [k, String(v)]),
      ),
      modules: Array.isArray(ev?.modules) ? ev!.modules.map(String) : [],
      repo: typeof ev?.repo === 'string' ? ev.repo : null,
    });
  }

  // 主张只能拍「生成这一刻」的样子 —— 投递那一刻的主张没有单独存过。
  // 两者之间改过的要说出来，而不是假装这就是当时发出去的那一版
  if (a.resume_version_id && claims.length > 0) {
    const wm = (db.prepare('SELECT claim_event_watermark w FROM resume_versions WHERE id = ?')
      .get(a.resume_version_id) as { w: number | null } | undefined)?.w;
    if (wm !== null && wm !== undefined) {
      const changed = db
        .prepare(
          `SELECT DISTINCT claim_id FROM claim_events
            WHERE id > ? AND claim_id IN (${claims.map(() => '?').join(',')}) ORDER BY claim_id`,
        )
        .all(wm, ...claims.map((c) => c.id)) as { claim_id: string }[];
      if (changed.length > 0) {
        missing.push(
          `这几条主张在那版简历生成之后改过：${changed.map((r) => r.claim_id).join('、')}。` +
            '备战包拍的是生成这一刻的样子，不是投递那一刻的',
        );
      }
    }
  }

  const attrs = a.attrs ? parse<StoredAttrs | null>(a.attrs, null) : null;
  if (!attrs) missing.push('这个岗位的 JD 属性读不出来，「JD 要求的技术」那一类题没有依据');

  let score: FrozenScore | null = null;
  if (!a.score_id) {
    missing.push('投的时候没打分，「JD 要求但你没写」那一类没有依据');
  } else {
    const s = db.prepare('SELECT id, final_score, trace_json FROM job_scores WHERE id = ?').get(a.score_id) as
      | { id: string; final_score: number; trace_json: string }
      | undefined;
    if (!s) {
      missing.push('投递时那次打分的记录找不到了');
    } else {
      const t = parse<Record<string, any>>(s.trace_json, {});
      score = {
        scoreId: s.id,
        finalScore: s.final_score,
        hardGaps: Array.isArray(t.hard_gaps) ? t.hard_gaps.map(String) : [],
        unknownDims: Array.isArray(t.unknown_dims) ? t.unknown_dims.map(String) : [],
        components: Object.entries((t.components ?? {}) as Record<string, any>)
          .map(([dim, c]) => ({
            dim,
            score: Number(c?.score ?? 0),
            max: Number(c?.max_score ?? 0),
            evidence: String(c?.evidence ?? ''),
          }))
          .sort((x, y) => x.dim.localeCompare(y.dim)),
      };
    }
  }

  const questions = pickQuestions(db, claims, attrs, missing);

  return {
    schema: 1,
    application: { id: a.id, company: a.company, title: a.title, channel: a.channel, sentAt: a.sent_at },
    jdSha256: a.jd_sha256,
    resume: { versionId: a.resume_version_id, bullets },
    claims,
    attrs,
    score,
    questions,
    missing,
  };
}

interface QRow {
  id: string;
  content: string;
  topic: string | null;
  source_type: string;
  credibility: string;
  claim_id: string | null;
  last_grade?: number | null;
}

const SELECT_Q = 'SELECT q.id, q.content, q.topic, q.source_type, q.credibility, q.claim_id FROM questions q';

/**
 * 选题。每一道都要说得出为什么在这个包里 —— `questions.source_ref` 非空是硬约束，
 * 所以进来的题天然有出处；这里再补一句「为什么是它」。
 *
 * 三种来源，截断时按这个顺序保留：
 *   weak   真实面试里栽过的（口径同 mock.ts 的错题：最后一次评分 < 3、来自真实面试）
 *   claim  挂在包里某条主张上的
 *   stack  topic 对得上 JD 要求或你技术栈里的某个词
 */
function pickQuestions(db: Db, claims: FrozenClaim[], attrs: StoredAttrs | null, missing: string[]): FrozenQuestion[] {
  const inPack = new Map(claims.map((c) => [c.id, c]));
  const out: FrozenQuestion[] = [];
  const seen = new Set<string>();
  const add = (r: QRow, reason: PrepReason, because: string) => {
    if (seen.has(r.id)) return;
    seen.add(r.id);
    out.push({
      questionId: r.id, content: r.content, topic: r.topic, sourceType: r.source_type,
      credibility: r.credibility, claimId: r.claim_id, reason, because,
    });
  };

  const weak = db
    .prepare(
      `${SELECT_Q.replace('FROM questions q', ', r.last_grade FROM questions q')}
         JOIN reviews r ON r.question_id = q.id
        WHERE r.last_grade IS NOT NULL AND r.last_grade < 3 AND r.origin = 'real_interview'
        ORDER BY r.last_grade, r.next_review_at, q.id`,
    )
    .all() as QRow[];
  for (const r of weak) add(r, 'weak', `真实面试里栽过（上次自评 ${r.last_grade} 分）`);

  if (inPack.size > 0) {
    const rows = db
      .prepare(`${SELECT_Q} WHERE q.claim_id IN (${[...inPack.keys()].map(() => '?').join(',')}) ORDER BY q.collected_at, q.id`)
      .all(...inPack.keys()) as QRow[];
    for (const r of rows) add(r, 'claim', `挂在主张「${short(inPack.get(r.claim_id!)!.sourceFact)}」上`);
  }

  // 技术词：JD 要求的在前，你自己技术栈里的在后。对法用练习那一套（matchTopic），不另起一套
  const jdTech = (attr<string[]>(attrs ?? undefined, 'tech_stack').value ?? []).map((t) => t.toLowerCase());
  const mine = extraTech().map((t) => t.toLowerCase()).filter((t) => !jdTech.includes(t));
  const techs: { word: string; from: 'jd' | 'mine' }[] = [
    ...jdTech.map((word) => ({ word, from: 'jd' as const })),
    ...mine.map((word) => ({ word, from: 'mine' as const })),
  ];
  if (techs.length > 0) {
    const rows = db.prepare(`${SELECT_Q} WHERE q.topic IS NOT NULL ORDER BY q.collected_at, q.id`).all() as QRow[];
    for (const r of rows) {
      // 挂在包外主张上的题讲的是另一段经历，不因为 topic 碰巧对上就进来
      if (r.claim_id && !inPack.has(r.claim_id)) continue;
      const hit = techs.find((t) =>
        matchTopic(r.topic, { topic: t.word, kind: 'concept', roles: [], points: [] }));
      if (!hit) continue;
      add(r, 'stack', hit.from === 'jd' ? `JD 要求「${hit.word}」` : `你的技术栈里有「${hit.word}」`);
    }
  }

  if (out.length === 0) missing.push('题库里没有和这份材料对得上的题：没有挂在这些主张上的、对得上技术栈的、也没有真实面试错题');
  if (out.length > PREP_MAX_QUESTIONS) {
    missing.push(
      `对得上的题有 ${out.length} 道，按 真实错题 > 主张 > 技术栈 截到 ${PREP_MAX_QUESTIONS} 道，截掉 ${out.length - PREP_MAX_QUESTIONS} 道`,
    );
    return out.slice(0, PREP_MAX_QUESTIONS);
  }
  return out;
}

function appRow(db: Db, applicationId: string): AppRow {
  const a = db
    .prepare(
      `SELECT a.id, a.channel, a.sent_at, a.jd_sha256, a.score_id, a.resume_version_id,
              c.canonical_name company, j.title_raw title, j.attrs
         FROM applications a
         JOIN companies c ON c.id = a.company_id
         JOIN postings p ON p.id = a.posting_id
         JOIN jobs j ON j.id = p.job_id
        WHERE a.id = ?`,
    )
    .get(applicationId) as AppRow | undefined;
  if (!a) throw new Error(`找不到投递记录 ${applicationId}`);
  return a;
}

const maxId = (db: Db, table: 'claim_events' | 'claim_readiness_events'): number =>
  (db.prepare(`SELECT MAX(id) m FROM ${table}`).get() as { m: number | null }).m ?? 0;

/**
 * 生成一版备战包。**这是人的动作** —— 排期建好不会自动生成，
 * 「允许明确生成新版」（plan S2.3）说的就是这一下。
 *
 * 材料一点没变（冻结物的 hash 和最新一版相同）时不新建，直接返回那一版并说一句。
 * 旧版的行和 artifact 永远一个字节不动：改了主张再生成，就是下一版。
 */
export function createPrepPack(
  db: Db,
  input: { applicationId: string; scheduleId?: string | null },
): PrepPackView {
  const a = appRow(db, input.applicationId);
  if (input.scheduleId) {
    const s = db.prepare('SELECT application_id FROM interview_schedules WHERE id = ?').get(input.scheduleId) as
      | { application_id: string }
      | undefined;
    if (!s) throw new Error(`找不到这一场排期 ${input.scheduleId}`);
    if (s.application_id !== a.id) throw new Error('这一场排期不是这次投递的');
  }

  const result = db.transaction((): { id: string; notice: string | null } => {
    const frozen = freeze(db, a);
    const body = JSON.stringify(frozen, null, 2);
    const hash = sha256(Buffer.from(body, 'utf8'));
    const latest = db
      .prepare('SELECT id, revision, artifact_sha256 FROM prep_packs WHERE application_id = ? ORDER BY revision DESC LIMIT 1')
      .get(a.id) as { id: string; revision: number; artifact_sha256: string } | undefined;
    if (latest && latest.artifact_sha256 === hash) {
      return { id: latest.id, notice: `材料没变，还是第 ${latest.revision} 版` };
    }
    const stored = putArtifact(db, 'prep_pack', 'prep_pack.json', body);
    const id = newId('prep_');
    db.prepare(
      `INSERT INTO prep_packs
         (id, application_id, schedule_id, revision, artifact_sha256, jd_sha256, resume_version_id, score_id,
          claim_event_watermark, readiness_event_watermark)
       VALUES (?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      id, a.id, input.scheduleId ?? null, (latest?.revision ?? 0) + 1, stored.sha256, a.jd_sha256,
      a.resume_version_id, a.score_id, maxId(db, 'claim_events'), maxId(db, 'claim_readiness_events'),
    );
    return { id, notice: null };
  })();

  return { ...prepPackView(db, result.id), notice: result.notice };
}

// ── 读 ─────────────────────────────────────────────────────────────────────

function packRow(db: Db, id: string): PackRow {
  const p = db.prepare('SELECT * FROM prep_packs WHERE id = ?').get(id) as PackRow | undefined;
  if (!p) throw new Error(`找不到备战包 ${id}`);
  return p;
}

/**
 * 冻结物原样读回。**读不到就抛错**，不拿当前值凑 ——
 * 一个用现在的主张拼出来的「当时材料」比没有更糟，它会被当成真的
 */
function readFrozen(p: PackRow): FrozenPrepPack {
  let body: string;
  try {
    body = readArtifact(p.artifact_sha256, 'prep_pack.json').toString('utf8');
  } catch {
    throw new Error(
      `备战包第 ${p.revision} 版的冻结物丢了（数据目录里找不到那份存档）。` +
        '不会拿现在的主张拼一份冒充当时的材料 —— 要用就重新生成一版。',
    );
  }
  try {
    return JSON.parse(body) as FrozenPrepPack;
  } catch {
    throw new Error(`备战包第 ${p.revision} 版的冻结物读不懂（存档损坏）。重新生成一版。`);
  }
}

function narrow(f: FrozenPrepPack): FrozenPrepPackView {
  const { attrs, ...rest } = f;
  const a = attrs ?? undefined;
  let jdText: string | null = null;
  try {
    jdText = readArtifact(f.jdSha256, 'jd.md').toString('utf8');
  } catch {
    jdText = null;
  }
  return {
    ...rest,
    jdText,
    jd: {
      stack: attr<string[]>(a, 'tech_stack').value ?? [],
      education: attr<string>(a, 'education').value ?? null,
      expYearsMin: attr<number>(a, 'exp_years_min').value ?? null,
      hireType: attr<string>(a, 'hire_type').value ?? null,
    },
  };
}

/** 包里主张在水位之后的事实变更 */
function corrections(db: Db, p: PackRow, claimIds: string[]): PrepCorrection[] {
  if (claimIds.length === 0) return [];
  return (db
    .prepare(
      `SELECT claim_id claimId, field, old_value "from", new_value "to", source, occurred_at occurredAt, note
         FROM claim_events
        WHERE id > ? AND claim_id IN (${claimIds.map(() => '?').join(',')})
        ORDER BY id`,
    )
    .all(p.claim_event_watermark, ...claimIds) as PrepCorrection[]);
}

function jdChanged(db: Db, applicationId: string): boolean {
  const r = db
    .prepare(
      // 「最新采到的 JD」以 posting_jd_history 为准（投递时取的也是它），没有历史再看 postings
      `SELECT a.jd_sha256 sent,
              COALESCE((SELECT h.jd_sha256 FROM posting_jd_history h
                         WHERE h.posting_id = a.posting_id ORDER BY h.id DESC LIMIT 1), p.jd_sha256) now
         FROM applications a JOIN postings p ON p.id = a.posting_id
        WHERE a.id = ?`,
    )
    .get(applicationId) as { sent: string; now: string | null } | undefined;
  return Boolean(r?.now && r.now !== r.sent);
}

const FIELD_LABEL: Record<string, string> = {
  responsibility_level: '责任等级', verification_status: '核实状态',
  candidate_wording: '简历措辞', last_verified: '核验日期',
};

/**
 * 生成之后变了什么。**过时不禁止使用**，只是提示「要不要生成新版」 ——
 * 你可能就是想按当时那份准备（面试官手里拿的就是当时那份简历）
 */
export function prepStaleReasons(db: Db, id: string): string[] {
  const p = packRow(db, id);
  const claimIds = (db
    .prepare('SELECT DISTINCT claim_id FROM resume_bullets WHERE resume_version_id = ?')
    .all(p.resume_version_id ?? '') as { claim_id: string }[]).map((r) => r.claim_id);
  return staleOf(db, p, corrections(db, p, claimIds));
}

function staleOf(db: Db, p: PackRow, fixes: PrepCorrection[]): string[] {
  const out: string[] = [];
  const byClaim = new Map<string, Set<string>>();
  for (const f of fixes) {
    const set = byClaim.get(f.claimId) ?? new Set<string>();
    set.add(FIELD_LABEL[f.field] ?? f.field);
    byClaim.set(f.claimId, set);
  }
  for (const [claimId, fields] of byClaim) out.push(`主张 ${claimId} 的${[...fields].join('、')}在生成之后改过`);

  // 换简历：这个岗位现在采用的不是包里那一版
  const adopted = db
    .prepare(
      `SELECT rv.id FROM resume_versions rv
         JOIN postings p ON p.job_id = rv.job_id
         JOIN applications a ON a.posting_id = p.id
        WHERE a.id = ? AND rv.adopted_at IS NOT NULL
        ORDER BY rv.adopted_at DESC LIMIT 1`,
    )
    .get(p.application_id) as { id: string } | undefined;
  if (adopted && adopted.id !== p.resume_version_id) out.push('这个岗位现在采用的是另一版简历');
  if (jdChanged(db, p.application_id)) out.push('这个挂牌后来又采到了一份不同的 JD');
  return out;
}

/**
 * 读一版备战包：左栏原样读回冻结物，右栏现算。
 *
 * **左栏这里一行都不读 `claims` / `jobs`** —— 那两张表是现在的样子。
 * 右栏读的是事件、准备度、错题：它们回答「我现在怎么样」，本来就该是活的
 */
export function prepPackView(db: Db, id: string): PrepPackView {
  const p = packRow(db, id);
  const raw = readFrozen(p);
  const claimIds = raw.claims.map((c) => c.id);

  const ready = allReadiness(db);
  const fixes = corrections(db, p, claimIds);
  const packQ = raw.questions.map((q) => q.questionId);
  const weakNow = (db
    .prepare(
      `SELECT r.question_id questionId, r.last_grade lastGrade, r.origin
         FROM reviews r
        WHERE r.last_grade IS NOT NULL AND r.last_grade < 3
          AND (r.origin = 'real_interview' OR r.question_id IN (${packQ.map(() => '?').join(',') || "''"}))
        ORDER BY r.last_grade, r.question_id`,
    )
    .all(...packQ) as { questionId: string; lastGrade: number; origin: string | null }[]);

  const sched = p.schedule_id
    ? (db.prepare('SELECT round, start_at startAt, status FROM interview_schedules WHERE id = ?').get(p.schedule_id) as
        | { round: string; startAt: string; status: string }
        | undefined) ?? null
    : null;
  const revisions = (db.prepare('SELECT COUNT(*) n FROM prep_packs WHERE application_id = ?')
    .get(p.application_id) as { n: number }).n;

  return {
    id: p.id,
    applicationId: p.application_id,
    scheduleId: p.schedule_id,
    revision: p.revision,
    revisions,
    createdAt: p.created_at,
    note: p.note,
    notice: null,
    schedule: sched,
    frozen: narrow(raw),
    current: {
      readiness: claimIds.map((cid) => readinessOf(ready, cid)),
      corrections: fixes,
      weakNow,
      jdChanged: jdChanged(db, p.application_id),
      staleReasons: staleOf(db, p, fixes),
    },
  };
}

/** 模拟出题用：带着原样的 attrs（view 里收窄掉了） */
export function frozenPrepPack(db: Db, id: string): FrozenPrepPack & { packId: string; revision: number } {
  const p = packRow(db, id);
  return { ...readFrozen(p), packId: p.id, revision: p.revision };
}

export function prepPacksFor(db: Db, applicationId: string): PrepPackRow[] {
  const rows = db
    .prepare('SELECT * FROM prep_packs WHERE application_id = ? ORDER BY revision DESC')
    .all(applicationId) as PackRow[];
  return rows.map((p) => ({
    id: p.id,
    applicationId: p.application_id,
    scheduleId: p.schedule_id,
    revision: p.revision,
    createdAt: p.created_at,
    note: p.note,
    stale: prepStaleReasons(db, p.id).length > 0,
  }));
}

export function latestPrepPack(db: Db, applicationId: string): PrepPackView | null {
  const r = db
    .prepare('SELECT id FROM prep_packs WHERE application_id = ? ORDER BY revision DESC LIMIT 1')
    .get(applicationId) as { id: string } | undefined;
  return r ? prepPackView(db, r.id) : null;
}

/**
 * 这个岗位（任一次投递）最新的一版备战包。模拟面试页据此决定要不要给「按备战包出题」——
 * 界面上选中的是岗位，不是投递；按公司名 + 职位名去投递列表里认，会在同名岗位上认错
 */
export function latestPrepPackForJob(db: Db, jobId: string): PrepPackRow | null {
  const r = db
    .prepare(
      `SELECT pp.id FROM prep_packs pp
         JOIN applications a ON a.id = pp.application_id
         JOIN postings p ON p.id = a.posting_id
        WHERE p.job_id = ?
        ORDER BY pp.created_at DESC, pp.revision DESC LIMIT 1`,
    )
    .get(jobId) as { id: string } | undefined;
  if (!r) return null;
  return prepPacksFor(db, (db.prepare('SELECT application_id a FROM prep_packs WHERE id = ?').get(r.id) as { a: string }).a)
    .find((row) => row.id === r.id) ?? null;
}

/** 只改备注。冻结物、水位、指针一个都不碰 —— 分开存的意义就在这 */
export function setPrepNote(db: Db, id: string, note: string | null): void {
  packRow(db, id);
  const v = note?.trim() || null;
  db.prepare('UPDATE prep_packs SET note = ? WHERE id = ?').run(v, id);
}

/** 所有备战包里过时的有几个。--ui-check 和今日页用 */
export function prepPackStats(db: Db): { total: number; stale: number } {
  const ids = (db.prepare('SELECT id FROM prep_packs').all() as { id: string }[]).map((r) => r.id);
  return { total: ids.length, stale: ids.filter((i) => prepStaleReasons(db, i).length > 0).length };
}
