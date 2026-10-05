import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { LEVEL_FORBIDDEN_TERMS, type Claim, type Profile } from '@assit/contract';
import { putArtifact } from '../artifacts.js';
import type { BrowserBridge, ElementRef } from '../collectors/bridge/types.js';
import type { Db } from '../db/index.js';
import type { FactBase } from '../facts/load.js';
import { loadFactsOrThrow } from '../facts/validate.js';
import { withLocalFields } from '../facts/local-fields.js';
import { applyPlan, type FormFillResult } from '../forms/apply.js';
import { planForm, type FormPlan, type PlannedField } from '../forms/plan.js';
import { bossCopy, countChars } from '../resume/boss.js';
import { newId } from '../util/hash.js';
import { READ_LOCATION_JS } from '../web/scripts.js';
import { contextForTab, uploadDefault } from './web.js';

/**
 * 网申填表（DESIGN §7.2，plan S4.5）：读表 → 你看一遍、逐项勾 → 只填勾了的 → 存快照。
 *
 * 三类字段的规矩在 `forms/` 里，这一层把它们接到内置浏览器上，再补三件那里没有的事：
 *
 * 1. **叙事字段的建议不经模型。** 「个人优势」「项目经历」取自已确认的经历要点（和 BOSS 在线简历
 *    同一份 `bossCopy`：越级、无出处的数字、边界没写的整条剔除），记下用了哪几条（claim_ids）。
 *    你可以改，改出来的字比建议多了越级词（「参与」的那条写成「主导」）就不填 —— 红线二。
 *    没有建议的（「为什么选择我们」）是你自己的话，不查
 * 2. **计划只用一次，表一变就作废。** 填之前重读一遍表单，结构（控件、名字、标签、顺序）和读的时候
 *    不一样就不填：联动字段展开了一格、换了一页，照旧 ref 填下去会填错格子。填完计划也作废
 * 3. **填的那一下就是交出去了。** 网申页会自动保存，所以快照在填完当场存，不等「记录投递」；
 *    记录投递时按岗位并进去（`recordApplication`）
 *
 * 没有提交，也没有点任何按钮：这里只调 `snapshot` / `fill` / `uploadFile`。
 */

export interface FormReviewField {
  ref: string;
  label: string;
  /**
   * copy 照档案填 / upload 传简历 / write 要你确认的文字 / yours 留给你填（决策字段、页面上的选择框）/
   * unknown 认不出
   */
  kind: 'copy' | 'upload' | 'write' | 'yours' | 'unknown';
  /** copy：档案里的值；upload：文件名 */
  value: string | null;
  /** write：从经历要点拼出来的建议。null = 没有建议，要你自己写 */
  suggestion: { text: string; chars: number; claimIds: string[] } | null;
  /** 页面限的字数 */
  maxLength: number | null;
  /** yours / unknown 为什么留给你；决策字段带上档案里的默认值（只给你看，不填） */
  note: string | null;
  /** 页面上这一格现在的值 */
  current: string | null;
  required: boolean;
  /** 默认勾不勾。文字一律不勾 —— 逐项采用；页面上已经有值的不勾 */
  checked: boolean;
}

export interface FormReview {
  planId: string;
  url: string;
  domain: string;
  title: string;
  /** 这张表算在哪个岗位上。page = 当前页面认出来的；selected = 左边选中的那个 */
  job: { jobId: string; company: string; title: string; from: 'page' | 'selected' } | null;
  resume: { label: string; fileName: string; bytes: number } | null;
  fields: FormReviewField[];
  /** 没进计划的经历要点（待确认、越级…），给「为什么建议这么短」一个答案 */
  excludedClaims: number;
}

export interface FormFillOutcome {
  fillId: string | null;
  filled: { ref: string; label: string; value: string }[];
  uploaded: { ref: string; fileName: string }[];
  /** 留给你在页面上填的，按页面顺序 */
  left: { ref: string; label: string; why: string; required: boolean }[];
  failed: { ref: string; label: string; error: string }[];
  job: FormReview['job'];
  submitted: false;
}

export class FormNotFound extends Error {
  constructor() {
    super('当前页面上没有可填写的表单');
    this.name = 'FormNotFound';
  }
}

/** 外壳按「请重新读取。」结尾认出这一类（只能重读），改这句话要一起改 FormFill.swift */
export class FormChanged extends Error {
  constructor(why: string) {
    super(`${why}。请重新读取。`);
    this.name = 'FormChanged';
  }
}

export class NarrativeOverreach extends Error {
  constructor(readonly label: string, readonly term: string, readonly level: string) {
    super(`无法填写「${label}」：「${term}」超出了所用经历要点的参与程度（${level}）。请修改文字，或在「经历要点」中调整。`);
    this.name = 'NarrativeOverreach';
  }
}

interface StoredPlan {
  planId: string;
  tabId: string;
  url: string;
  title: string;
  fingerprint: string;
  plan: FormPlan;
  job: FormReview['job'];
  suggestions: Map<string, { text: string; claimIds: string[] }>;
  resume: { path: string; label: string; sha256: string; bytes: number } | null;
  claims: Claim[];
  at: number;
}

/** 读了没填的计划。最多留几份、半小时过期 —— 计划是那一刻的页面，不是长期的东西 */
const plans = new Map<string, StoredPlan>();
const PLAN_TTL_MS = 30 * 60_000;
const PLAN_MAX = 8;
/** 同一张表反复读只记一次「档案缺这一项」：记的是被几张表问过，不是读了几次 */
const missingRecorded = new Set<string>();

function remember(p: StoredPlan): void {
  const now = Date.now();
  for (const [k, v] of plans) if (now - v.at > PLAN_TTL_MS) plans.delete(k);
  while (plans.size >= PLAN_MAX) plans.delete(plans.keys().next().value!);
  plans.set(p.planId, p);
}

/** 测试用：清掉内存里的计划 */
export function resetFormPlans(): void {
  plans.clear();
  missingRecorded.clear();
}

/** 表单的结构指纹：控件的 ref、种类、名字、标签、选项。不含值 —— 你在页面上填了决策字段不算「表变了」 */
function fingerprint(els: ElementRef[]): string {
  const rows = els.map((e) => [e.ref, e.tag, e.type ?? '', e.name ?? '', e.id ?? '', e.label ?? '', e.placeholder ?? '',
    e.readonly ? 1 : 0, (e.options ?? []).join('|')].join('\u0001'));
  return crypto.createHash('sha256').update(rows.join('\n')).digest('hex');
}

const sameUrl = (a: string, b: string): boolean => a.split('#')[0] === b.split('#')[0];

const DEGREE_WORDS = ['博士', '硕士', '研究生', '本科', '学士', '大专', '专科'] as const;
const DEGREE_OF: Record<string, string> = { 研究生: '硕士', 学士: '本科', 专科: '大专' };

/**
 * 学校、学历、专业来自哪一段教育经历；公司、职位来自哪一段工作经历。
 *
 * 字段名说了是哪段（「本科院校」「硕士专业」）就取那段；只有一段就取它；
 * 有几段而字段名没说 —— 留给你，不替你挑（表单上常是「教育经历 1 / 2」两组同名的格子，
 * 两组填成同一所学校比空着更糟）。这不算档案缺值，所以不进「档案缺什么」
 */
export function profileResolver(profile: Profile): (key: string, el: ElementRef) => { value: string | null; note?: string } | undefined {
  const edu = profile.records.education;
  const job = [...profile.records.employment].sort((a, b) => Number(b.is_current) - Number(a.is_current) || b.start_at.localeCompare(a.start_at));
  return (key, el) => {
    const text = [el.label, el.placeholder, el.nearby].filter(Boolean).join(' ');
    if (key === 'school' || key === 'degree' || key === 'major') {
      if (edu.length === 0) return { value: null };
      const said = DEGREE_WORDS.find((w) => text.includes(w));
      const want = said ? (DEGREE_OF[said] ?? said) : null;
      const rec = want ? edu.find((e) => e.degree === want) : edu.length === 1 ? edu[0] : undefined;
      if (!rec) {
        return want
          ? { value: null, note: `个人资料里没有${want}阶段的教育经历` }
          : { value: null, note: `个人资料里有 ${edu.length} 段教育经历，请在页面上逐段填写` };
      }
      return { value: key === 'school' ? rec.school : key === 'degree' ? rec.degree : rec.major };
    }
    if (key === 'company' || key === 'title') {
      if (job.length === 0) return { value: null };
      if (job.length > 1) return { value: null, note: `个人资料里有 ${job.length} 段经历，请在页面上逐段填写` };
      return { value: key === 'company' ? job[0]!.company : job[0]!.title };
    }
    return undefined;
  };
}

/** 决策字段旁边给你看的默认值。只看，不填 */
function decisionHint(key: string | null, profile: Profile): string | null {
  const p = profile.preferences;
  const yes = (b: boolean | undefined): string | null => (b === undefined ? null : b ? '接受' : '不接受');
  const v: string | null = (() => {
    switch (key) {
      case 'expected_salary':
        return p.expected_salary_min || p.expected_salary_max
          ? [p.expected_salary_min, p.expected_salary_max].filter(Boolean).join('–')
          : null;
      case 'expected_city': return p.expected_cities.length ? p.expected_cities.join('、') : null;
      case 'available_from': return p.available_from ?? null;
      case 'relocate': return yes(p.willing_relocate);
      case 'intern_days': return p.intern_days_per_week ? `每周 ${p.intern_days_per_week} 天` : null;
      case 'intern_months': return p.intern_months ? `${p.intern_months} 个月` : null;
      case 'adjustment': return yes(p.accept_adjustment);
      default: return null;
    }
  })();
  return v ? `求职偏好：${v}` : null;
}

function jobRow(db: Db, jobId: string): { company: string; title: string } | null {
  return (db
    .prepare(
      `SELECT c.canonical_name company, j.title_raw title
         FROM jobs j JOIN companies c ON c.id = j.company_id WHERE j.id = ?`,
    )
    .get(jobId) as { company: string; title: string } | undefined) ?? null;
}

/**
 * 读当前标签页上的表单，出一份给人看的计划。不写页面、不发请求。
 *
 * `jobHint`：左边选中的岗位。申请表那一页的地址里多半没有岗位 id（腾讯、飞书招聘的投递页都是这样），
 * 当前页面认不出时，这张表算在你选中的那个岗位上 —— 界面上写明是哪个
 */
export async function formPlan(
  db: Db,
  bridge: BrowserBridge,
  tabId: string,
  opts: { jobHint?: string | null; facts?: FactBase } = {},
): Promise<FormReview> {
  const loc = (await bridge.exec(tabId, READ_LOCATION_JS)) as { url?: string; title?: string } | null;
  const url = loc?.url ?? '';
  if (!/^https?:/.test(url)) throw new FormNotFound();
  const domain = new URL(url).hostname;
  const elements = await bridge.snapshot(tabId, 300);
  const fillable = elements.filter((e) => e.tag !== 'button' && e.type !== 'submit' && e.type !== 'hidden');
  if (fillable.length === 0) throw new FormNotFound();

  // 证件号码、紧急联系人只在本机密钥文件里：并进来（见 facts/local-fields.ts）
  const loaded = opts.facts ? null : loadFactsOrThrow();
  const facts = opts.facts ?? { ...loaded!, profile: withLocalFields(loaded!.profile) };
  const ctx = await contextForTab(db, bridge, tabId);
  let job: FormReview['job'] = null;
  if (ctx.job) job = { jobId: ctx.job.jobId, company: ctx.job.company, title: ctx.job.title, from: 'page' };
  else if (opts.jobHint) {
    const r = jobRow(db, opts.jobHint);
    if (r) job = { jobId: opts.jobHint, company: r.company, title: r.title, from: 'selected' };
  }

  const pdf = uploadDefault(db, job?.jobId ?? null);
  let resume: StoredPlan['resume'] = null;
  if (pdf) {
    const buf = fs.readFileSync(pdf.path);
    resume = { path: pdf.path, label: pdf.label, sha256: crypto.createHash('sha256').update(buf).digest('hex'), bytes: buf.length };
  }

  const fp = fingerprint(elements);
  const memoKey = `${domain}\u0001${fp}`;
  const plan = planForm(db, domain, url, elements, {
    profileFields: facts.profile.fields,
    resumePath: resume?.path,
    recordMissing: !missingRecorded.has(memoKey),
    resolve: profileResolver(facts.profile),
  });
  missingRecorded.add(memoKey);

  // 叙事字段的建议：每一格按它自己的字数上限拼一份
  const suggestions = new Map<string, { text: string; claimIds: string[] }>();
  let excludedClaims = 0;
  const fields: FormReviewField[] = [];
  for (const f of plan.fields) {
    let suggestion: FormReviewField['suggestion'] = null;
    let note = f.note ?? null;
    if (f.action === 'rewrite') {
      const s = suggest(db, facts, f, job?.jobId ?? null);
      excludedClaims = Math.max(excludedClaims, s.excluded);
      if (s.text) {
        suggestion = { text: s.text, chars: countChars(s.text), claimIds: s.claimIds };
        suggestions.set(f.ref, { text: s.text, claimIds: s.claimIds });
      } else {
        note = s.note;
      }
    }
    if (f.fieldClass === 'decision') note = decisionHint(f.ruleKey ?? null, facts.profile);
    const kind: FormReviewField['kind'] =
      f.action === 'copy' ? 'copy'
      : f.action === 'upload' ? 'upload'
      : f.action === 'rewrite' ? 'write'
      : f.action === 'ask_user' ? 'yours'
      : 'unknown';
    const current = f.current?.trim() ? f.current : null;
    fields.push({
      ref: f.ref,
      label: f.label || (kind === 'upload' ? '简历' : '未命名'),
      kind,
      value: kind === 'upload' ? (resume ? path.basename(resume.path) : null) : f.value,
      suggestion,
      maxLength: f.maxLength ?? null,
      note,
      current,
      required: f.required,
      checked: (kind === 'copy' && current === null) || (kind === 'upload' && current === null),
    });
  }

  const planId = newId('fp_');
  remember({
    planId, tabId, url, title: loc?.title ?? '', fingerprint: fp, plan, job, suggestions, resume,
    claims: facts.claims, at: Date.now(),
  });
  return {
    planId, url, domain, title: loc?.title ?? '', job,
    resume: resume ? { label: resume.label, fileName: path.basename(resume.path), bytes: resume.bytes } : null,
    fields, excludedClaims,
  };
}

/** 叙事字段的建议。只有「个人优势 / 自我评价」和「项目经历」两类有材料，其余要你自己写 */
function suggest(
  db: Db, facts: FactBase, f: PlannedField, jobId: string | null,
): { text: string | null; claimIds: string[]; note: string | null; excluded: number } {
  const max = f.maxLength && f.maxLength > 0 ? f.maxLength : null;
  const which = f.ruleKey === 'self_intro' ? 'advantage' : f.ruleKey === 'project_desc' ? 'project' : null;
  if (!which) return { text: null, claimIds: [], note: '没有可用的建议，请自己填写', excluded: 0 };
  const copy = bossCopy(db, facts, {
    jobId: jobId ?? undefined,
    limits: which === 'advantage' ? { advantageMax: max ?? 300 } : { projectMax: max ?? 500 },
  });
  const hit = copy.fields.find((x) => x.key === which && x.text.trim());
  if (!hit) {
    return { text: null, claimIds: [], note: '没有已确认的经历要点可用，请自己填写', excluded: copy.excluded.length };
  }
  return { text: hit.text, claimIds: hit.claimIds, note: null, excluded: copy.excluded.length };
}

const occurrences = (text: string, term: string): number => {
  const latin = /[a-z]/i.test(term);
  const hay = latin ? text.toLowerCase() : text;
  const needle = latin ? term.toLowerCase() : term;
  return needle ? hay.split(needle).length - 1 : 0;
};

/**
 * 改过的文字不能比建议多出越级词。按次数比，不按有没有：建议里有一处「负责」（来自一条「负责模块」的要点），
 * 你再给「参与」的那条加一处「负责」，就是多了
 */
export function overreach(text: string, suggestion: string, claims: Claim[]): { term: string; level: string } | null {
  for (const c of claims) {
    for (const term of LEVEL_FORBIDDEN_TERMS[c.responsibility_level] ?? []) {
      if (occurrences(text, term) > occurrences(suggestion, term)) return { term: term.trim(), level: c.responsibility_level };
    }
  }
  return null;
}

/**
 * 只填你勾了的。`texts` 是你确认过的文字（ref → 文字）；勾了却没给文字的叙事字段整张表不填。
 * 计划不认、表变了、文字越级 —— 都在写任何一格之前拦下
 */
export async function formFill(
  db: Db,
  bridge: BrowserBridge,
  input: { planId: string; checked: string[]; texts?: Record<string, string> },
): Promise<FormFillOutcome> {
  const stored = plans.get(input.planId);
  if (!stored || Date.now() - stored.at > PLAN_TTL_MS) {
    plans.delete(input.planId);
    throw new FormChanged('读取结果已过期');
  }
  const { plan } = stored;
  const byRef = new Map(plan.fields.map((f) => [f.ref, f]));

  // 只认计划里能填的那三种：勾一个决策字段、或者给一格认不出的塞文字，都不会被填
  const checked = [...new Set(input.checked)].filter((r) => {
    const a = byRef.get(r)?.action;
    return a === 'copy' || a === 'upload' || a === 'rewrite';
  });
  const approved: Record<string, string> = {};
  const claimIds = new Set<string>();
  const sources = new Map<string, 'claims' | 'yours'>();
  for (const ref of checked) {
    const f = byRef.get(ref)!;
    if (f.action !== 'rewrite') continue;
    const text = input.texts?.[ref]?.trim() ?? '';
    if (!text) continue; // applyPlan 会报 NarrativeNotApproved
    const s = stored.suggestions.get(ref);
    if (s) {
      const used = stored.claims.filter((c) => s.claimIds.includes(c.id));
      const bad = overreach(text, s.text, used);
      if (bad) throw new NarrativeOverreach(f.label, bad.term, bad.level);
      for (const id of s.claimIds) claimIds.add(id);
      sources.set(ref, 'claims');
    } else {
      sources.set(ref, 'yours');
    }
    approved[ref] = text;
  }

  // 填之前重读一遍：同一页、同一张表才填
  const loc = (await bridge.exec(stored.tabId, READ_LOCATION_JS)) as { url?: string } | null;
  if (!sameUrl(loc?.url ?? '', stored.url)) {
    plans.delete(input.planId);
    throw new FormChanged('页面已切换');
  }
  const now = await bridge.snapshot(stored.tabId, 300);
  if (fingerprint(now) !== stored.fingerprint) {
    plans.delete(input.planId);
    throw new FormChanged('表单有变化');
  }

  const leftRefs = plan.fields.filter((f) => f.action === 'ask_user' || f.action === 'skip').map((f) => f.ref);
  const r: FormFillResult = await applyPlan(bridge, {
    tabId: stored.tabId, plan, approvedNarratives: approved, only: [...checked, ...leftRefs],
  });
  plans.delete(input.planId);

  let fillId: string | null = null;
  if (r.filled.length + r.uploaded.length > 0) {
    fillId = saveSnapshot(db, stored, r, sources, [...claimIds]);
  }
  return {
    fillId,
    filled: r.filled.map((x) => ({ ref: x.ref, label: x.label, value: x.value })),
    uploaded: r.uploaded.map((x) => ({ ref: x.ref, fileName: path.basename(x.path) })),
    left: r.leftToUser.map((x) => ({ ...x, required: byRef.get(x.ref)?.required ?? false })),
    failed: r.failed,
    job: stored.job,
    submitted: false,
  };
}

/**
 * 表单快照（DESIGN §7.1 的第四份）：填进去的每一格、出自哪里（档案 / 经历要点 / 你自己写的 / 简历）、
 * 传的是哪份文件（hash）、哪些留给了你。application_id 先空着，记录投递时按岗位并进去
 */
function saveSnapshot(
  db: Db, s: StoredPlan, r: FormFillResult, sources: Map<string, 'claims' | 'yours'>, claimIds: string[],
): string {
  const byRef = new Map(s.plan.fields.map((f) => [f.ref, f]));
  const filledAt = new Date().toISOString();
  const doc = {
    url: s.url,
    domain: s.plan.domain,
    title: s.title,
    filledAt,
    job: s.job ? { jobId: s.job.jobId, company: s.job.company, title: s.job.title } : null,
    fields: r.filled.map((x) => {
      const f = byRef.get(x.ref);
      const source = f?.action === 'copy' ? 'profile' : (sources.get(x.ref) ?? 'yours');
      const ids = source === 'claims' ? (s.suggestions.get(x.ref)?.claimIds ?? []) : undefined;
      return { label: x.label, value: x.value, source, ...(f?.ruleKey ? { key: f.ruleKey } : {}), ...(ids ? { claimIds: ids } : {}) };
    }),
    uploaded: r.uploaded.map((x) => ({
      label: byRef.get(x.ref)?.label ?? '',
      fileName: path.basename(x.path),
      sha256: s.resume?.path === x.path ? s.resume.sha256 : null,
      bytes: s.resume?.path === x.path ? s.resume.bytes : null,
      version: s.resume?.path === x.path ? s.resume.label : null,
    })),
    leftToUser: r.leftToUser.map((x) => ({ label: x.label, why: x.why })),
    failed: r.failed.map((x) => ({ label: x.label, error: x.error })),
    submitted: false,
  };
  const art = putArtifact(db, 'application_form', 'form.json', JSON.stringify(doc, null, 2));
  const id = newId('ff_');
  db.prepare(
    `INSERT INTO form_fills (id, application_id, domain, url, snapshot_sha256, claim_ids, job_id, filled_at)
     VALUES (?, NULL, ?, ?, ?, ?, ?, ?)`,
  ).run(id, s.plan.domain, s.url, art.sha256, claimIds.length ? JSON.stringify(claimIds) : null, s.job?.jobId ?? null, filledAt);
  return id;
}

