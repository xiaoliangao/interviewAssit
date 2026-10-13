import { Claim, ResponsibilityLevel, Visibility } from '@assit/contract';
import type { Db } from '../db/index.js';
import { setClaimField, setClaimFields, undoClaimEvent, type ClaimFieldChange } from '../facts/claims-write.js';
import { allocateClaimIds, writeNewClaims } from '../facts/claims-create.js';
import { readProfileDraft } from '../facts/edit.js';
import {
  extractFromResume,
  importFromResume,
  type ResumeExtract,
  type ResumeImportPick,
  type ResumeImportResult,
} from '../facts/resume-import.js';
import { allReadiness, readinessOf, type ClaimReadiness } from '../interview/readiness.js';
import type { RouterOptions } from '../models/router.js';
import { BOUNDARY_TODO_RE, overreachTerm } from '../resume/guard.js';
import { todayLocal } from '../util/paths.js';

/**
 * 主张确认工作台（DESIGN §5.2 / plan-v2 A1）。
 *
 * 「扫仓库 → 出候选 → 确认 → 进简历」的倒数第二步。
 *
 * 这一层的边界只有一条，但它是整个账本的地基：
 *
 *   责任等级只有一条改法，而且要写理由（`setLevel`）。
 *
 * 「参与 / 负责模块 / 主导方案或交付」是简历上最容易膨胀、也最容易在面试里
 * 被戳破的一栏。训练不改它（2026-09-30 起，DESIGN §8.2）—— 讲不清不等于没做过；
 * 要改只能是人看过证据之后，在这里写一句为什么。一个不要理由的下拉框，
 * 会让这一栏退化成一个随手调的标签。
 */

export interface ClaimRow {
  id: string;
  sourceFact: string;
  wording: string | null;
  level: string;
  status: string;
  boundary: string;
  /** 个人贡献还是待填模板（【…】）。正式版见到它就拦 */
  boundaryTodo: boolean;
  /** 归属：个人资料里的哪段工作 / 实习 / 项目。简历按它把这条挂到那段经历下面 */
  section: string | null;
  visibility: string;
  lastVerified: string | null;
  tags: string[];
  riskNotes: string | null;
  /** 代码证据里的模块与占比 —— 「团队成果 vs 我的贡献」就是这块算出来的 */
  evidence: {
    repo: string | null;
    modules: string[];
    prs: string[];
    commits: string[];
    filesTouched: string[];
    authorShare: number | null;
  } | null;
  /** 复核清单：决策 / 难点 / 验证 / 结果。空的那几项就是你面试前要补的 */
  details: { key: string; label: string; value: string | null }[];
  /** 指标里还标着「待补」的 */
  pendingMetrics: string[];
  sourcePath: string | null;
  /** 状态变更历史，最近在前 */
  events: ClaimEventRow[];
  /**
   * 备战状态：被追问时现在讲不讲得清。和上面四个事实维度正交 ——
   * 训练只改它，账本由人改（DESIGN §8.2）
   */
  readiness: ClaimReadiness;
}

export interface ClaimEventRow {
  id: number;
  field: string;
  from: string | null;
  to: string | null;
  source: string;
  note: string | null;
  occurredAt: string;
}

const DETAIL_LABELS: [string, string][] = [
  ['decision', '为什么这么做（决策）'],
  ['difficulty', '难点在哪'],
  ['verification', '怎么验证的'],
  ['result', '结果是什么'],
];

function parse<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== 'string' || !raw.trim()) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function listClaims(db: Db): ClaimRow[] {
  const rows = db
    .prepare(
      `SELECT id, source_fact, candidate_wording, responsibility_level, verification_status,
              boundary, visibility, last_verified, tags, risk_notes, code_evidence,
              interview_details, metrics, source_path
         FROM claims
        ORDER BY CASE verification_status
                   WHEN '待确认' THEN 0 WHEN '已过期' THEN 1
                   WHEN '已确认' THEN 2 ELSE 3 END, id`,
    )
    .all() as Record<string, unknown>[];

  const evs = db
    .prepare(
      `SELECT id, claim_id, field, old_value, new_value, source, note, occurred_at
         FROM claim_events ORDER BY occurred_at DESC, id DESC`,
    )
    .all() as Record<string, any>[];
  // 一次算完：每行查一次就是 N+1
  const ready = allReadiness(db);
  const sectionNames = profileSectionNames(db);

  return rows.map((r) => {
    const ev = parse<Record<string, any> | null>(r.code_evidence, null);
    const details = parse<Record<string, string>>(r.interview_details, {});
    const metrics = parse<Record<string, any>[]>(r.metrics, []);
    return {
      id: String(r.id),
      sourceFact: String(r.source_fact),
      wording: (r.candidate_wording as string) ?? null,
      level: String(r.responsibility_level),
      status: String(r.verification_status),
      boundary: String(r.boundary ?? ''),
      boundaryTodo: BOUNDARY_TODO_RE.test(String(r.boundary ?? '')),
      section: parse<string[]>(r.tags, []).find((t) => sectionNames.has(t)) ?? null,
      visibility: String(r.visibility),
      lastVerified: (r.last_verified as string) ?? null,
      tags: parse<string[]>(r.tags, []),
      riskNotes: (r.risk_notes as string) ?? null,
      evidence: ev
        ? {
            repo: ev.repo ?? null,
            modules: ev.modules ?? [],
            prs: ev.prs ?? [],
            commits: ev.commits ?? [],
            filesTouched: ev.files_touched ?? [],
            authorShare: typeof ev.author_share_in_pr === 'number' ? ev.author_share_in_pr : null,
          }
        : null,
      details: DETAIL_LABELS.map(([key, label]) => ({
        key,
        label,
        value: details[key]?.trim() ? details[key]! : null,
      })),
      pendingMetrics: metrics
        .filter((m) => m?.status === '待补')
        .map((m) => String(m.name ?? '(未命名指标)')),
      sourcePath: (r.source_path as string) ?? null,
      events: evs
        .filter((e) => e.claim_id === r.id)
        .map((e) => ({
          id: e.id,
          field: e.field,
          from: e.old_value,
          to: e.new_value,
          source: e.source,
          note: e.note,
          occurredAt: e.occurred_at,
        })),
      readiness: readinessOf(ready, String(r.id)),
    };
  });
}

export const CLAIM_STATUSES = ['已确认', '待确认', '已过期', '不采用'] as const;
export type ClaimStatus = (typeof CLAIM_STATUSES)[number];

/**
 * 改状态。走 `setClaimField`，所以库、事件、文件三者同生共死。
 *
 * `note` 不是可选的修饰：三个月后你看到一条「不采用」，
 * 唯一能救你的就是当时写下的那句为什么。
 */
export function setStatus(db: Db, claimId: string, status: ClaimStatus, note?: string): ClaimFieldChange | null {
  if (!(CLAIM_STATUSES as readonly string[]).includes(status)) {
    throw new Error(`状态只能是 ${CLAIM_STATUSES.join(' / ')}`);
  }
  // 「确认」就是一次核实，核实日期和状态一起写、同一次提交。
  // 2026-10-13 之前只改状态：「已确认却没有核实日期」是事实库校验错误，
  // 于是在界面里确认第一条要点之后，所有简历都生成不了 —— 报错还叫人去跑命令行
  const changes: Partial<Record<'verification_status' | 'last_verified', string>> = { verification_status: status };
  if (status === '已确认') changes.last_verified = todayLocal();
  const out = setClaimFields(db, claimId, changes, {
    source: 'manual',
    note: note?.trim() || `人工改为「${status}」`,
  });
  return out.find((c) => c.field === 'verification_status') ?? out[0] ?? null;
}

/**
 * 改简历措辞。
 *
 * 只能动措辞，动不了责任等级 —— 账本写「参与」，简历里就不许出现「主导」。
 * 这条约束在改写模型那一侧也有一份（§5.6），两边都要有：
 * 一个能被人手工绕开的约束，等于只在演示里成立。
 */
export function setWording(db: Db, claimId: string, wording: string): ClaimFieldChange | null {
  const text = wording.trim();
  if (!text) throw new Error('措辞不能为空。不想用这条就把状态改成「不采用」。');
  return setClaimField(db, claimId, 'candidate_wording', text, {
    source: 'manual',
    note: '改了简历措辞',
  });
}

/**
 * 改个人贡献：团队做了什么、你自己做了什么。
 *
 * propose 和旧简历导入写进去的是待填模板，正式版见到模板就拦 —— 这里是补上它的唯一一条路。
 * 不查越级用词：这一栏本来就要写「团队负责整体，我负责……」，不会印在简历上
 */
export function setBoundary(db: Db, claimId: string, text: string): ClaimFieldChange | null {
  const v = text.trim();
  if (!v) throw new Error('无法保存：个人贡献不能为空。');
  return setClaimField(db, claimId, 'boundary', v, { source: 'manual', note: '修改了个人贡献' });
}

export interface ClaimDetailsInput {
  decision?: string | null;
  difficulty?: string | null;
  verification?: string | null;
  result?: string | null;
}

/**
 * 改核对清单（决策 / 难点 / 验证 / 结果）。只有你知道的那四项，面试追问的正是它们。
 * 空的那几项不写进文件，和从没填过一样
 */
export function setDetails(db: Db, claimId: string, d: ClaimDetailsInput): ClaimFieldChange | null {
  const out: Record<string, string> = {};
  for (const [k] of DETAIL_LABELS) {
    const v = (d as Record<string, string | null | undefined>)[k]?.trim();
    if (v) out[k] = v;
  }
  return setClaimField(db, claimId, 'interview_details', JSON.stringify(out), {
    source: 'manual',
    note: '修改了核对清单',
  });
}

export interface ClaimSection {
  /** 写进要点标签里的名字：个人资料里的公司全称或项目名 */
  name: string;
  kind: 'work' | 'intern' | 'project';
}

/** 归属的候选。简历按工作 / 实习的公司名把要点挂到那段经历下面；项目和「其他」排进项目经历 */
export function claimSections(): ClaimSection[] {
  const r = readProfileDraft().records;
  const out: ClaimSection[] = [];
  for (const e of r.employment) {
    const name = String(e.company ?? '').trim();
    if (name && !out.some((o) => o.name === name)) {
      out.push({ name, kind: e.kind === '实习' ? 'intern' : 'work' });
    }
  }
  for (const p of r.project) {
    const name = String(p.name ?? '').trim();
    if (name && !out.some((o) => o.name === name)) out.push({ name, kind: 'project' });
  }
  return out;
}

/** 库里的个人资料：哪些名字算归属。listClaims 只读库，不为这一栏去读文件 */
function profileSectionNames(db: Db): Set<string> {
  const rows = db
    .prepare("SELECT payload FROM profile_records WHERE kind IN ('employment', 'project')")
    .all() as { payload: string }[];
  const out = new Set<string>();
  for (const r of rows) {
    const p = parse<Record<string, unknown>>(r.payload, {});
    const n = String(p.company ?? p.name ?? '').trim();
    if (n) out.add(n);
  }
  return out;
}

export interface ClaimDraftInput {
  /** 做了什么：原始事实，照实写 */
  sourceFact: string;
  /** 简历上怎么写；空着就用原始事实 */
  wording?: string | null;
  /** 个人贡献 */
  boundary: string;
  level: ResponsibilityLevel;
  /** 归属：`claimSections()` 里的一个名字；空 = 排进项目经历 */
  section?: string | null;
  /** 技术栈、关键词。按岗位挑要点时会用到 */
  tags?: string[];
  visibility?: Visibility;
}

/**
 * 手写一条要点。新建的一律「待确认」，确认是另一次动作 ——
 * 和从仓库、从旧简历来的要点走同一道门，不因为是你亲手写的就跳过。
 *
 * 越级用词在这里就拦：简历上的那句话写着「负责」，参与程度却选了「参与」，
 * 等到生成正式版时才报错，人早忘了这条是怎么写的
 */
export function createClaim(db: Db, d: ClaimDraftInput): { id: string } {
  const fact = d.sourceFact?.trim() ?? '';
  const wording = d.wording?.trim() || null;
  const boundary = d.boundary?.trim() ?? '';
  if (!fact) throw new Error('无法保存：请填写经历内容。');
  if (!boundary) throw new Error('无法保存：请填写个人贡献。');
  if (!LEVELS.includes(d.level)) throw new Error(`参与程度只能是 ${LEVELS.join(' / ')}`);
  const hit = overreachTerm(wording ?? fact, d.level);
  if (hit) {
    throw new Error(`无法保存：${wording ? '简历措辞' : '经历内容'}中的「${hit}」超出了参与程度「${d.level}」。请调高参与程度，或修改措辞。`);
  }
  const section = d.section?.trim() || null;
  if (section && !claimSections().some((s) => s.name === section)) {
    throw new Error('无法保存：归属不在个人资料中。请先在「个人资料」中添加这段经历。');
  }
  const tags = [...new Set([...(section ? [section] : []), ...(d.tags ?? []).map((t) => t.trim()).filter(Boolean)])]
    .filter((t) => t.length <= 40)
    .slice(0, 13);
  const vis = Visibility.safeParse(d.visibility ?? 'private');
  if (!vis.success) throw new Error('可见范围只能是公开、私有或保密。');

  const [id] = allocateClaimIds(db, 'manual', 1);
  const claim = Claim.parse({
    id,
    source_fact: fact,
    ...(wording ? { candidate_wording: wording } : {}),
    responsibility_level: d.level,
    verification_status: '待确认',
    boundary,
    visibility: vis.data,
    tags,
    last_verified: null,
  });
  writeNewClaims(db, [claim], '手动添加');
  return { id: claim.id };
}

/** 从旧简历识别经历。只读，不落盘 */
export function extractResume(db: Db, text: string, opts: RouterOptions = {}): Promise<ResumeExtract> {
  return extractFromResume(db, text, opts);
}

/** 把勾中的写成要点（待确认、个人贡献待填） */
export function importResume(db: Db, input: { text: string; items: ResumeImportPick[] }): ResumeImportResult {
  return importFromResume(db, input);
}

const LEVELS = ResponsibilityLevel.options;

/**
 * 改责任等级。**唯一的写路径，理由必填。**
 *
 * 训练不再改它（DESIGN §8.2）：真实面试答砸只会记准备不足、进复核清单，
 * 要不要降级由人看过之后在这里定。理由是这条改动唯一能在三个月后
 * 说清「当时为什么」的东西 —— 这一栏又恰恰是面试里最容易被戳破的一栏。
 */
export function setLevel(db: Db, claimId: string, level: ResponsibilityLevel, note: string): ClaimFieldChange | null {
  const why = note?.trim();
  if (!why) throw new Error('请填写修改原因');
  if (!LEVELS.includes(level)) throw new Error(`参与程度只能是 ${LEVELS.join(' / ')}`);
  return setClaimField(db, claimId, 'responsibility_level', level, { source: 'manual', note: why });
}

/** 撤销一条状态变更：新增反向事件，不删旧的。 */
export function undo(db: Db, eventId: number, note?: string): ClaimFieldChange | null {
  return undoClaimEvent(db, eventId, note?.trim() || '人工撤销');
}

export interface ClaimStats {
  total: number;
  byStatus: Record<string, number>;
  /** 能进简历的：已确认 */
  usable: number;
  /** 有代码证据的 */
  withEvidence: number;
  /** 复核清单四项全空的 —— 这些主张面试一追问就散 */
  noDetails: number;
}

export function claimStats(db: Db): ClaimStats {
  const rows = listClaims(db);
  const byStatus: Record<string, number> = {};
  for (const r of rows) byStatus[r.status] = (byStatus[r.status] ?? 0) + 1;
  return {
    total: rows.length,
    byStatus,
    usable: byStatus['已确认'] ?? 0,
    withEvidence: rows.filter((r) => r.evidence && (r.evidence.modules.length || r.evidence.commits.length)).length,
    noDetails: rows.filter((r) => r.details.every((d) => d.value === null)).length,
  };
}

// ── 训练过去自动改过的账本（2026-09-30 之前的 recordAnswer）───────────────

export interface AutoEditRow {
  eventId: number;
  claimId: string;
  sourceFact: string;
  field: 'responsibility_level' | 'verification_status';
  from: string | null;
  to: string | null;
  source: string;
  occurredAt: string;
  /** evidence_ref：那一轮问答 */
  turnId: string | null;
  review: { decision: 'kept' | 'reverted'; note: string | null; reviewedAt: string } | null;
}

const AUTO_WHERE = `e.source IN ('real_interview','mock_interview')
   AND e.field IN ('responsibility_level','verification_status')`;

/**
 * 训练曾经自动改过的账本记录，逐条列出来等人复核。
 *
 * **没有「全部撤销」。** 没有证据不能批量反推原责任等级（plan §2.2）：
 * 当年那次降级可能是对的 —— 你确实只做了一个模块。一条一条看，
 * 看过的留下处置（维持 / 撤销 + 理由），「看过并维持」和「没看过」分得开。
 */
export function autoEdits(db: Db): AutoEditRow[] {
  const rows = db
    .prepare(
      `SELECT e.id, e.claim_id, c.source_fact, e.field, e.old_value, e.new_value, e.source,
              e.occurred_at, e.evidence_ref, r.decision, r.note rnote, r.reviewed_at
         FROM claim_events e
         LEFT JOIN claims c ON c.id = e.claim_id
         LEFT JOIN claim_event_reviews r ON r.event_id = e.id
        WHERE ${AUTO_WHERE}
        ORDER BY e.id DESC`,
    )
    .all() as Record<string, any>[];
  return rows.map((r) => ({
    eventId: r.id,
    claimId: r.claim_id,
    sourceFact: r.source_fact ?? '（该经历要点已不存在）',
    field: r.field,
    from: r.old_value,
    to: r.new_value,
    source: r.source,
    occurredAt: r.occurred_at,
    turnId: r.evidence_ref ?? null,
    review: r.decision ? { decision: r.decision, note: r.rnote ?? null, reviewedAt: r.reviewed_at } : null,
  }));
}

/**
 * 复核一条训练自动改过的记录。
 *
 * - `reverted`：追加一条补偿事件把值改回去（`undoClaimEvent`，不删旧事件），再记处置
 * - `kept`：只记处置，账本不动
 *
 * 一条只复核一次：第二次报错，而不是悄悄覆盖第一次的决定
 */
export function reviewAutoEdit(db: Db, eventId: number, decision: 'kept' | 'reverted', note: string): void {
  // 理由必填，和 setLevel / reviseReadiness 同一条规矩：这三条都是人在改账本或补偿账本，
  // 「维持」也是一个判断 —— 说不清为什么维持，和没看过分不开
  const why = note?.trim();
  if (!why) throw new Error('请填写处理原因');
  if (decision !== 'kept' && decision !== 'reverted') throw new Error('处理方式只能是保留或撤销');
  const ev = db.prepare(`SELECT e.id FROM claim_events e WHERE e.id = ? AND ${AUTO_WHERE}`).get(eventId);
  if (!ev) throw new Error(`记录 #${eventId} 不是自动修改的记录`);
  const done = db
    .prepare('SELECT decision, reviewed_at FROM claim_event_reviews WHERE event_id = ?')
    .get(eventId) as { decision: string; reviewed_at: string } | undefined;
  if (done) {
    throw new Error(
      `记录 #${eventId} 已处理（${done.decision === 'kept' ? '保留' : '撤销'}，${done.reviewed_at.slice(0, 10)}）。` +
        '如需修改，请在「经历要点」中直接编辑并填写原因。',
    );
  }
  if (decision === 'reverted') {
    // 先改账本再记处置：撤销失败（文件写不进去等）就不留一条「已撤销」的假记录
    undoClaimEvent(db, eventId, why);
  }
  db.prepare('INSERT INTO claim_event_reviews (event_id, decision, note) VALUES (?,?,?)').run(eventId, decision, why);
}
