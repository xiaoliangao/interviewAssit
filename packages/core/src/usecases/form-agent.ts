import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import type { Profile } from '@assit/contract';
import { putArtifact } from '../artifacts.js';
import type { BrowserBridge, ElementRef } from '../collectors/bridge/types.js';
import type { Db } from '../db/index.js';
import { readRubricDraft } from '../facts/edit.js';
import { withLocalFields } from '../facts/local-fields.js';
import { loadFactsOrThrow } from '../facts/validate.js';
import {
  DATE_FORMATS, aliasesOf, asksAboutOthers, asksForEmergencyContact, buildLibrary, formatDate, inferDateFmt, matchOption, norm, parseDate, placeEnglish, regionPath, sameDate,
  type DateFmt, type LibItem, type YMD,
} from '../forms/library.js';
import { FORM_FIXTURES, SAMPLE_PROFILE, compareFixture, type FixtureCheckItem } from '../forms/fixtures.js';
import { complete, type CompleteOptions } from '../models/complete.js';
import { NoProviderAvailable, PrivacyBlocked } from '../models/types.js';
import { ProviderHttpError } from '../models/http-error.js';
import { newId } from '../util/hash.js';
import { ensureDir, paths } from '../util/paths.js';
import { ClickVetoed, clickVeto, intentVeto } from '../web/click.js';
import { DATE_PANEL_JS, ESCAPE_JS, FORM_OUTLINE_JS, OPTIONS_JS, POPUP_PROBE_JS, READ_REFS_JS, TYPE_FOCUSED_JS } from '../web/form-scripts.js';
import { CLICKABLES_JS, READ_LOCATION_JS, type Clickable } from '../web/scripts.js';
import { fence, parseStep, realSleep, said } from './agent-kit.js';
import { contextForTab, uploadDefault, type UploadResume } from './web.js';

/**
 * 网申助手（2026-10-05）：按你事先写好的资料，让模型在内置浏览器里把一张网申表填上。
 *
 * 用户的原话：「大多数的网申需要的资料很大部分都是一致的，所以需要可以直接根据预设的信息完成填写招聘网站上网申信息填报，
 * 所以你得确保 api 使用设计的这个 tool 可以正确填写信息」。
 *
 * 分工是这个功能的安全模型：
 *
 * - **模型只说「这一格填哪一条」。** 它看得见表单（按页面顺序的字和控件）和资料库的编号，回的是
 *   `fill(@e3, phone)` 这样的动作。值由程序从资料库里照原样取、照页面要的格式写 —— 模型写不进一个字，
 *   编不出一个手机号，也改不了你写好的自我评价
 * - **下拉框、日期、单选由程序点。** 点开、在选项里找和资料对上的那一项（`matchOption`：一样、同义、同一个地名、
 *   同一个数）、点它、读回来核对。模型点名的选项（`option`）也要过这道核对：它只能帮着在几种说法里认，不能拿一个
 *   对不上的选项顶上
 * - **问的是别人的格子不填你本人的资料**（紧急联系人、推荐人）—— 代码按字段名和所在那一段的抬头拦
 * - **不提交、不保存、不点下一步。** 点击只为了加一段经历、展开、切表单里的分页；投递、提交、保存、下一步、删除、
 *   同意这类一概不点（`web/click.ts`），勾选「我已阅读并同意」也不在能做的事里
 * - 决策题（期望薪资、到岗时间、每周几天、调剂）只用你明写在资料里的那条，填了在结果里单独列出来；没写就留给你
 *
 * 一步一调：外壳每次要一步、画出来再要下一步，sidecar 里没有自己往下跑的循环，人随时能停。
 */

export const FORM_AGENT_LIMITS = { steps: 24, actionsPerStep: 20, clicks: 30, navPerDate: 28, pages: 8 };

export type FormAgentStop = 'done' | 'stopped' | 'budget' | 'invalid' | 'stuck' | 'error';

export interface FormAgentLine {
  ok: boolean;
  text: string;
}

export interface FormAgentStepView {
  n: number;
  /** 模型自己说的一句，原样给人看 */
  thought: string;
  lines: FormAgentLine[];
}

export interface FormAgentFilled {
  /** 页面上这一格叫什么 */
  field: string;
  /** 用的哪一条资料（编号）和它在资料库里的说法 */
  key: string;
  item: string;
  value: string;
  /** 你预先做好的决定（期望薪资、到岗时间…）：要你核对 */
  decision: boolean;
}

export interface FormAgentView {
  runId: string;
  url: string;
  title: string;
  step: number;
  maxSteps: number;
  done: boolean;
  stop: FormAgentStop | null;
  /** 停下的原因（人话） */
  message: string | null;
  steps: FormAgentStepView[];
  filled: FormAgentFilled[];
  uploaded: string | null;
  /**
   * 这一轮要传的简历：job = 为这个岗位定制的那一版，general = 通用版，other = 为别的岗位定制的，given = 自检给的。
   * null = 没有采用过的简历，文件框留给你
   */
  resume: { label: string; kind: 'job' | 'general' | 'other' | 'given' } | null;
  /** 留给你的：资料里没有、拿不准、决策题没写 */
  left: { field: string; why: string }[];
  failed: { field: string; why: string }[];
  /** 页面上还空着的必填项（停下时看一眼） */
  requiredEmpty: string[];
  job: { jobId: string; company: string; title: string } | null;
  fillId: string | null;
  submitted: false;
}

interface Filled extends FormAgentFilled {
  how: 'text' | 'select' | 'toggle' | 'date';
  /** 文字格的认法（最后核对时在新的快照里找回它）：编号每一步都会重排 */
  fp?: string;
  source: 'profile' | 'answer' | 'preference';
}

interface Run {
  runId: string;
  tabId: string;
  url: string;
  title: string;
  domain: string;
  lib: LibItem[];
  byKey: Map<string, LibItem>;
  resume: { path: string; label: string; sha256: string; bytes: number; versionId: string | null; kind: NonNullable<FormAgentView['resume']>['kind'] } | null;
  job: FormAgentView['job'];
  steps: FormAgentStepView[];
  filled: Filled[];
  left: { field: string; why: string }[];
  failed: { field: string; why: string }[];
  uploaded: string | null;
  /** 上一步每个动作的结果，交给下一步的提示词 */
  notes: string[];
  invalid: number;
  /** 连着几次模型调用失败（网络、服务端）。见 stepFormAgent */
  retries: number;
  idle: number;
  clicks: number;
  done: boolean;
  stop: FormAgentStop | null;
  message: string | null;
  requiredEmpty: string[];
  /** 编号 + 资料编号 → 上次为什么没填进去。见 act 的 fill */
  misses: Map<string, { why: string; n: number; final: boolean }>;
  fillId: string | null;
  /** 自检用：不落快照 */
  dryRun: boolean;
  /** 自动投递在用：可以点「下一步」翻页（提交仍由自动投递那一层在最后做，模型碰不到） */
  apply: boolean;
  pages: number;
  at: number;
}

export interface FormAgentDeps extends CompleteOptions {
  bridge: BrowserBridge;
  sleep?: (ms: number) => Promise<void>;
  /** 点开下拉框、点完选项之后等页面画好（毫秒） */
  settleMs?: number;
}

const runs = new Map<string, Run>();

/** 测试用 */
export function resetFormAgentRuns(): void {
  runs.clear();
}

export class FormAgentNotFound extends Error {
  constructor() {
    super('本次填写已结束，请重新开始。');
    this.name = 'FormAgentNotFound';
  }
}

export class NoFormOnPage extends Error {
  constructor() {
    super('当前页面上没有可填写的表单');
    this.name = 'NoFormOnPage';
  }
}

// ── 开一轮 ──────────────────────────────────────────────────────────────

export interface FormAgentStartInput {
  tabId: string;
  /** 左边选中的岗位：申请页的地址里多半认不出岗位 */
  jobHint?: string | null;
  /** 自检用：拿合成资料替换你的个人资料，不落快照 */
  profile?: Profile;
  resumePath?: string;
  /** 自动投递按岗位挑好的那一份（见 `uploadDefault`）；给了就不再自己挑 */
  resume?: UploadResume | null;
  /** 自动投递：可以翻页。见 `usecases/auto-apply.ts` */
  apply?: boolean;
}

export async function startFormAgent(db: Db, bridge: BrowserBridge, input: FormAgentStartInput): Promise<FormAgentView> {
  const loc = (await bridge.exec(input.tabId, READ_LOCATION_JS)) as { url?: string; title?: string } | null;
  const url = loc?.url ?? '';
  if (!/^https?:/.test(url)) throw new NoFormOnPage();
  const fields = await bridge.snapshot(input.tabId, 300);
  if (!fields.some((e) => e.tag !== 'button' && e.type !== 'submit' && e.type !== 'hidden')) throw new NoFormOnPage();

  // 证件号码、紧急联系人只在本机密钥文件里：并进来照填（值不给模型看）
  const profile = input.profile ?? withLocalFields(loadFactsOrThrow().profile);
  const lib = buildLibrary(profile, { cities: input.profile ? undefined : readRubricDraft().profile.cities });

  let job: FormAgentView['job'] = null;
  if (!input.profile || input.apply) {
    const ctx = await contextForTab(db, bridge, input.tabId);
    if (ctx.job) job = { jobId: ctx.job.jobId, company: ctx.job.company, title: ctx.job.title };
    else if (input.jobHint) {
      const r = db.prepare(
        `SELECT c.canonical_name company, j.title_raw title FROM jobs j JOIN companies c ON c.id = j.company_id WHERE j.id = ?`,
      ).get(input.jobHint) as { company: string; title: string } | undefined;
      if (r) job = { jobId: input.jobHint, ...r };
    }
  }
  // 认出了岗位就传为它定制、采用了的那一版（申请页地址里有岗位 id，见 applyPageOf；自动投递带着 jobHint）
  const pdf = input.resume !== undefined ? input.resume
    : input.resumePath ? { path: input.resumePath, label: path.basename(input.resumePath), versionId: null, kind: 'given' as const }
    : uploadDefault(db, job?.jobId ?? null);
  let resume: Run['resume'] = null;
  if (pdf && fs.existsSync(pdf.path)) {
    const buf = fs.readFileSync(pdf.path);
    resume = {
      path: pdf.path, label: pdf.label, sha256: crypto.createHash('sha256').update(buf).digest('hex'), bytes: buf.length,
      versionId: pdf.versionId, kind: pdf.kind,
    };
  }

  for (const [k, r] of runs) if (r.done || Date.now() - r.at > 60 * 60_000) runs.delete(k);
  const run: Run = {
    runId: newId('fa_'), tabId: input.tabId, url, title: loc?.title ?? '', domain: new URL(url).hostname,
    lib, byKey: new Map(lib.map((x) => [x.key, x])), resume, job,
    steps: [], filled: [], left: [], failed: [], uploaded: null, notes: [],
    invalid: 0, retries: 0, idle: 0, clicks: 0, done: false, stop: null, message: null, requiredEmpty: [], misses: new Map(), fillId: null,
    dryRun: Boolean(input.profile) && !input.apply, apply: Boolean(input.apply), pages: 0, at: Date.now(),
  };
  runs.set(run.runId, run);
  return view(run);
}

export function stopFormAgent(db: Db, runId: string): FormAgentView {
  const run = runs.get(runId);
  if (!run) throw new FormAgentNotFound();
  if (!run.done) {
    run.done = true;
    run.stop = 'stopped';
    run.message = '已停止';
    if (!run.dryRun && run.filled.length + (run.uploaded ? 1 : 0) > 0 && !run.fillId) run.fillId = saveSnapshot(db, run);
  }
  return view(run);
}

function view(run: Run): FormAgentView {
  return {
    runId: run.runId, url: run.url, title: run.title,
    step: run.steps.length, maxSteps: FORM_AGENT_LIMITS.steps,
    done: run.done, stop: run.stop, message: run.message,
    steps: run.steps,
    filled: run.filled.map(({ field, key, item, value, decision }) => ({ field, key, item, value, decision })),
    uploaded: run.uploaded,
    resume: run.resume ? { label: run.resume.label, kind: run.resume.kind } : null,
    left: run.left, failed: run.failed, requiredEmpty: run.requiredEmpty,
    job: run.job, fillId: run.fillId, submitted: false,
  };
}

// ── 看一眼页面 ──────────────────────────────────────────────────────────

type OutlineLine = { t: 'text'; s: string } | { t: 'ref'; ref: string; inner?: string[] };

interface Obs {
  url: string;
  title: string;
  fields: Map<string, ElementRef>;
  clicks: Map<string, Clickable & { veto: string | null }>;
  lines: OutlineLine[];
  hints: Record<string, 'date' | 'select'>;
  /** 多选下拉框选上的那几项（输入框本身是空的，选上的画成前面的小标签） */
  chips: Record<string, string[]>;
  dialog: boolean;
  /** @e → 包着它的那个 @k（下拉框外壳） */
  owner: Map<string, string>;
  /** @k → 它里面的 @e */
  inner: Map<string, string[]>;
  /** 每个编号的字段名（紧挨着它前面的那几行字）和所在那一段的抬头 */
  label: Map<string, string>;
  section: Map<string, string>;
  /** 自己前面没有字、沿用上一格的字段名 */
  inherited: Map<string, string>;
  text: string;
}

const PLACEHOLDER = /^(请选择|请输入|请搜索|选择|输入|可多选|--|select|please)/i;

async function observe(bridge: BrowserBridge, tabId: string, run: Run): Promise<Obs> {
  const loc = (await bridge.exec(tabId, READ_LOCATION_JS)) as { url?: string; title?: string } | null;
  const snap = await bridge.snapshot(tabId, 300);
  const ck = (await bridge.exec(tabId, CLICKABLES_JS(200))) as { items?: Clickable[] } | null;
  const ol = (await bridge.exec(tabId, FORM_OUTLINE_JS(700))) as
    { lines?: OutlineLine[]; hints?: Record<string, 'date' | 'select'>; chips?: Record<string, string[]>; dialog?: boolean } | null;
  const fields = new Map(snap.map((e) => [e.ref, e]));
  const clicks = new Map<string, Clickable & { veto: string | null }>();
  for (const c of ck?.items ?? []) if (c && typeof c.ref === 'string') clicks.set(c.ref, { ...c, veto: clickVeto(c) });
  const lines = (ol?.lines ?? []).filter((l) => l && (l.t === 'text' || l.t === 'ref'));
  const owner = new Map<string, string>();
  const inner = new Map<string, string[]>();
  for (const l of lines) {
    if (l.t === 'ref' && l.ref.startsWith('@k') && l.inner?.length) {
      inner.set(l.ref, l.inner);
      for (const e of l.inner) owner.set(e, l.ref);
    }
  }
  // 字段名：紧挨着前面的字（上一个控件之后到它之间，最多两行）；抬头：往前找第一行「后面跟的不是控件」的字
  const label = new Map<string, string>();
  const section = new Map<string, string>();
  let pending: string[] = [];
  let heading = '';
  let prev = '';
  const inherited = new Map<string, string>();
  lines.forEach((l, i) => {
    if (l.t === 'text') {
      // 单独一行的必填标记（Lever 的「✱」）、手机号前面那行区号（字节的「+86」）不是字段名：字段名在它上一行
      if (/^[*＊✱✳※]+$/.test(l.s.trim()) || /^\+\d{1,4}$/.test(l.s.trim())) return;
      const next = lines[i + 1];
      if (!next || next.t === 'text') heading = l.s;
      pending.push(l.s);
      return;
    }
    const own = pending[pending.length - 1] ?? '';
    pending = [];
    label.set(l.ref, own);
    section.set(l.ref, heading);
    // 紧挨着上一格、自己前面没有字的（同一组单选的第二项、年月两个下拉框的「月」）：沿用上一格的字段名
    if (!own && prev) inherited.set(l.ref, prev);
    for (const e of l.inner ?? []) { label.set(e, own); section.set(e, heading); if (!own && prev) inherited.set(e, prev); }
    if (own) prev = own;
  });
  const obs: Obs = {
    url: loc?.url ?? '', title: loc?.title ?? '', fields, clicks, lines, hints: ol?.hints ?? {}, chips: ol?.chips ?? {}, dialog: Boolean(ol?.dialog),
    owner, inner, label, section, inherited, text: '',
  };
  obs.text = render(obs, run);
  return obs;
}

/** 不给模型看的值：手机号、邮箱这类。页面上照抄出来的也换成编号 */
function masker(run: Run): (s: string) => string {
  const secrets = run.lib.filter((x) => x.secret && x.value.length >= 4).map((x) => [x.value, `{${x.key}}`] as const);
  return (s) => secrets.reduce((t, [v, k]) => t.split(v).join(k), s);
}

/**
 * 页面上已有的值要是和某条资料一字不差，就写成「与 xxx 一致」：长文本给模型看的只有开头，
 * 它看着一段截断的字会以为没填完、再填一遍（2026-10-05 真模型实测：项目描述被重填了一次）
 */
function sameAs(run: Run, v: string): string | null {
  const n = norm(v);
  if (!n) return null;
  // 同一个说法的别名也算：页面上已经是「英语六级」、资料里写的是「CET6」，不写成「一致」的话模型会去重填，
  // 而单选的搜索框里再搜什么都不出（2026-10-05 字节的证书名称）
  return run.lib.find((x) => norm(x.value) === n)?.key
    ?? run.lib.find((x) => !x.bool && aliasesOf(x.value).some((a) => norm(a) === n))?.key ?? null;
}

function render(obs: Obs, run: Run): string {
  const mask = masker(run);
  const out: string[] = [];
  let last = '';
  const push = (s: string): void => {
    if (s === last) return;
    last = s;
    out.push(s);
  };
  for (let i = 0; i < obs.lines.length; i++) {
    const l = obs.lines[i]!;
    if (l.t === 'text') { push(`  ${fence(mask(l.s), 80)}`); continue; }
    if (l.ref.startsWith('@e')) {
      const e = obs.fields.get(l.ref);
      if (!e) continue;
      push(fieldLine(e, obs.hints[l.ref], mask, (v) => sameAs(run, v), obs.chips[l.ref]));
      continue;
    }
    const c = obs.clicks.get(l.ref);
    if (!c) continue;
    if (c.toggle) {
      // 同一组的单选排在一行：「@k1 ○男  @k2 ○女」
      const row: string[] = [];
      let j = i;
      for (; j < obs.lines.length; j++) {
        const x = obs.lines[j]!;
        if (x.t !== 'ref' || !x.ref.startsWith('@k')) break;
        const cx = obs.clicks.get(x.ref);
        if (!cx?.toggle || (j > i && (cx.group === undefined || cx.group !== c.group))) break;
        row.push(cx.veto ? `（不能勾）${fence(mask(cx.text), 40)}` : `${x.ref} ${cx.checked ? '●' : '○'}${fence(mask(cx.text), 40)}`);
      }
      i = j - 1;
      push(`${c.group ? '单选' : '勾选'} ${row.join('  ')}`);
      continue;
    }
    if (c.veto) {
      if (run.apply && intentVeto(c, 'next') === null) push(`${l.ref} 翻页按钮「${fence(mask(c.text), 30)}」（用 next）`);
      else push(`  （不能点）${fence(mask(c.text), 30)}`);
      continue;
    }
    const kids = obs.inner.get(l.ref) ?? [];
    const hint = obs.hints[l.ref] ?? kids.map((k) => obs.hints[k]).find(Boolean);
    const shown = fence(mask(c.text), 60);
    // 上传区：一块可点的框里藏着文件框。给的是文件框的编号 —— 传文件不点那块框
    const file = kids.find((k) => obs.fields.get(k)?.type === 'file');
    if (file) push(`${file} 文件框（按钮「${shown}」）`);
    else if (hint === 'date' || hint === 'select' || kids.length || PLACEHOLDER.test(shown)) {
      const empty = PLACEHOLDER.test(shown) || !shown;
      const k = empty ? null : sameAs(run, c.text);
      const value = k ? `= 与 ${k} 一致` : `=「${shown}」`;
      if (hint === 'date') push(`${l.ref} 日期框 ${empty ? '空' : value}`);
      // 没有组件库类名的自绘下拉框（自建站常见）：外壳上写着「请选择…」
      else push(`${l.ref} 下拉框 ${empty ? `空（${shown || '请选择'}）` : value}`);
    }
    else push(`${l.ref} ${c.tag === 'a' ? '链接' : '按钮'}「${shown}」`);
  }
  const max = 520;
  return out.length > max ? [...out.slice(0, max), `（后面还有 ${out.length - max} 行没列出）`].join('\n') : out.join('\n');
}

function fieldLine(
  e: ElementRef, hint: 'date' | 'select' | undefined, mask: (s: string) => string, same: (v: string) => string | null, chips?: string[],
): string {
  const kind = e.type === 'file' ? '文件框' : e.tag === 'textarea' ? '多行文字框' : e.tag === 'select' ? '下拉框'
    : hint === 'date' ? '日期框' : hint === 'select' ? '下拉框' : e.type === 'radio' ? '单选' : e.type === 'checkbox' ? '勾选' : '输入框';
  const bits = [`${e.ref} ${kind}`];
  if (e.label) bits.push(`「${fence(mask(e.label), 30)}」`);
  if (e.placeholder && !PLACEHOLDER.test(e.placeholder)) bits.push(`提示「${fence(e.placeholder, 24)}」`);
  const v = (e.value ?? '').trim() || (chips ?? []).join('、');
  const k = v ? same(v) : null;
  bits.push(!v ? '空' : k ? `= 与 ${k} 一致` : `=「${fence(mask(v), 40)}」`);
  if (e.required) bits.push('必填');
  if (e.readonly && hint !== 'date' && hint !== 'select') bits.push('只读');
  if (e.maxLength) bits.push(`限 ${e.maxLength} 字`);
  if (e.tag === 'select' && e.options?.length) {
    const opts = e.options.filter((o) => o && !PLACEHOLDER.test(o));
    bits.push(`选项：${opts.slice(0, 14).map((o) => fence(o, 16)).join(' / ')}${opts.length > 14 ? ` …共 ${opts.length} 项` : ''}`);
  }
  return bits.join(' ');
}

function libText(run: Run): string {
  const groups = new Map<string, LibItem[]>();
  for (const it of run.lib) groups.set(it.group, [...(groups.get(it.group) ?? []), it]);
  const lines: string[] = [];
  for (const [g, items] of groups) {
    const cells = items.map((it) => {
      const v = it.secret ? '（已存，不显示）' : it.long ? `「${it.value.slice(0, 20)}…」（${[...it.value].length} 字）` : `「${it.value}」`;
      return `${it.key} ${it.label}=${v}`;
    });
    lines.push(`[${g}] ${cells.join(' · ')}`);
  }
  if (run.resume) lines.push(`[附件] 简历文件「${path.basename(run.resume.path)}」（用 upload 传）`);
  return lines.join('\n');
}

// ── 模型 ────────────────────────────────────────────────────────────────

const SYSTEM = `你在帮用户填写招聘网站上的网申表单。用户事先写好了一份「资料库」，你只能用资料库里的条目填：你只决定「这一格用哪一条」，值由程序照原样写进去。你不写任何值。

每一步你会看到：资料库（每条一个编号，如 phone、edu1.school、ans2；手机号这类不显示值，但编号照样能用）、表单（按页面顺序排的字和控件：@e 开头的是输入框，@k 开头的是能点的，控件前面那一两行字通常就是它的字段名）、上一步每个动作的结果。

只回一个 JSON 对象：{"thought":"一句话","actions":[...]}，actions 按顺序执行，最多 20 个：
- {"do":"fill","ref":"@e3","key":"phone"}：用这条资料填这一格。下拉框、单选、勾选、日期框也用 fill —— ref 给那一格（下拉框 @k、单选组里任一项 @k、日期框 @e），程序自己点开、找对上的选项、点它、读回来核对。
  选项的说法和资料不一样时（资料「6」，选项「3-6个月」），加 "option":"3-6个月"；程序会核对它和资料是不是一回事，对不上就不选。
  日期格式和页面不合时加 "format"：ym-（2024-09）ym.（2024.09）ym/（2024/09）ym年（2024年09月）ymd-  ymd.  ymd/  y（只要年份）m（只要月份）。年、月是两个下拉框时，年那一格用 y，月那一格用 m。
- {"do":"click","ref":"@k12","why":"添加第二段教育经历"}：只用来加一段经历、展开收起、切换表单里的分页。提交、保存、下一步、删除、同意不点（点了也会被拦下）。click 之后这一批后面的动作不再执行，下一步你会看到变过的页面。
- {"do":"upload","ref":"@e43"}：把简历传进这个文件框。
- {"do":"skip","ref":"@e40","why":"资料库里没有"}：这一格留给用户。
- {"do":"done","summary":"一句话"}：能填的都填了。

规矩：
1. 只填问的是用户本人的格子。紧急联系人、推荐人、家庭成员、证明人问的是别人，不用用户的姓名、手机号、邮箱填。资料库里有「紧急联系人」一组的，紧急联系人那几格用它；没有就 skip。
2. 一格只用一条资料。资料库里没有、或拿不准是哪一条，就 skip，不要凑。决策题（期望薪资、到岗时间、每周几天、实习多久、是否调剂、期望城市）只用资料库里写明的那条（网申常答 ans… 或求职偏好 pref.…），没有就 skip。
3. 多段经历按顺序对：表单里第 1 段教育经历填 edu1，第 2 段填 edu2……表单里的段数比资料少时，先 click 那颗「添加」，下一步再填新冒出来的格子。实习经历用 intern…，工作经历用 work…，项目用 proj…；表单只有一栏「工作 / 实习经历」时，两种都按时间往里填。
4. 学历和学位是两格：学历用 eduN.degree，学位用 eduN.degree_title。起止时间是两格的，开始用 …start，结束用 …end。
5. 已经有值、并且和资料一致的格子不用再填；空着的、或者和资料不一致的，照资料填。上一步失败了的，看原因再决定：换一条更合适的资料、加 option、换 format，或者 skip。不要原样重试。
6. 「我已阅读并同意」这类勾选不归你，不要动。
7. 一次把这一屏能填的都填上，别一步只填一格。能填的都填了、剩下的只能 skip 了，就 done。`;

/** 自动投递时多一条：可以翻页。提交仍不归模型 —— 自动投递那一层在 done 之后核对缺项再决定 */
const APPLY_NOTE = '这一轮是自动投递：这一页能填的都填完之后，页面上有「翻页按钮」（下一步、保存并继续）就用 {"do":"next","ref":"@k5"} 翻到下一页接着填（next 之后这一批后面的动作不再执行）；没有翻页按钮、整份表都填完了就 done。提交按钮你不点，也不用管，程序会在最后核对后处理。';

const Act = z.discriminatedUnion('do', [
  z.object({ do: z.literal('fill'), ref: z.string(), key: z.string(), option: z.string().max(80).optional(), format: z.string().max(8).optional() }),
  z.object({ do: z.literal('click'), ref: z.string(), why: said(100) }),
  z.object({ do: z.literal('upload'), ref: z.string() }),
  z.object({ do: z.literal('next'), ref: z.string() }),
  z.object({ do: z.literal('skip'), ref: z.string(), why: said(100) }),
  z.object({ do: z.literal('done'), summary: said(300) }),
]);
type Act = z.infer<typeof Act>;
const Step = z.object({ thought: said(300), actions: z.array(Act).min(1).max(FORM_AGENT_LIMITS.actionsPerStep) });

function promptOf(run: Run, obs: Obs): string {
  return [
    `第 ${run.steps.length + 1} 步（最多 ${FORM_AGENT_LIMITS.steps} 步）。页面：${fence(obs.title, 60)}`,
    '',
    '资料库：',
    libText(run),
    '',
    '表单（按页面顺序）：',
    '<<<',
    obs.text,
    '>>>',
    '',
    run.notes.length ? `上一步的结果：\n${run.notes.join('\n')}` : '这是第一步。',
    ...(run.apply ? ['', APPLY_NOTE] : []),
  ].join('\n');
}

// ── 一步 ────────────────────────────────────────────────────────────────

export async function stepFormAgent(db: Db, runId: string, deps: FormAgentDeps): Promise<FormAgentView> {
  const run = runs.get(runId);
  if (!run) throw new FormAgentNotFound();
  if (run.done) return view(run);
  const { bridge } = deps;
  const finish = async (stop: FormAgentStop, message: string): Promise<FormAgentView> => {
    run.done = true;
    run.stop = stop;
    run.message = message;
    await finalize(db, run, deps).catch(() => undefined);
    return view(run);
  };
  if (run.steps.length >= FORM_AGENT_LIMITS.steps) return finish('budget', `已达到 ${FORM_AGENT_LIMITS.steps} 步上限`);

  let obs: Obs;
  try {
    obs = await observe(bridge, run.tabId, run);
  } catch (e) {
    return finish('error', `无法读取页面：${(e as Error).message.split('\n')[0]}`);
  }
  if (obs.url.split('#')[0] !== run.url.split('#')[0] && run.steps.length > 0) {
    return finish('stopped', '页面已切换，已停止');
  }

  // 开发者排查用：把这一步交给模型的提示词存一份（只在指了 ASSIT_FORM_DEBUG 时；进数据目录 out/，不进库）
  if (process.env.ASSIT_FORM_DEBUG) {
    try {
      fs.writeFileSync(path.join(ensureDir(paths.out), `form-agent-${run.runId}-${run.steps.length + 1}.txt`), promptOf(run, obs));
    } catch { /* 存不下就算了 */ }
  }

  let text: string;
  try {
    const r = await complete(
      { task: 'form_fill', visibility: 'private', system: SYSTEM, prompt: promptOf(run, obs), maxTokens: 2000, noCache: true },
      { db, ...deps },
    );
    text = r.text;
    if (run.done) return view(run);
  } catch (e) {
    // 没配模型、敏感级不够：停下，原话给人看。网络抖一下、服务端 5xx、限流再试两次 ——
    // 2026-10-05 真模型自检：一次 fetch failed 让填到一半的表停在那里。
    // 服务端明说请求不对（别的 4xx）重试也一样，原话给人看：以前一律写「暂时无法连接」，
    // 在腾讯的简历页上失败了一次，看不出是网络还是请求本身
    const msg = (e as Error).message.split('\n')[0] ?? '模型调用失败';
    // 模型服务回的状态码：额度不够、密钥不对这类重试也一样（ProviderHttpError 自己说值不值得重试）
    const status = e instanceof ProviderHttpError ? String(e.status) : /\s(\d{3}):/.exec(msg)?.[1];
    const refused = e instanceof ProviderHttpError ? !e.retryable
      : Boolean(status && status.startsWith('4') && status !== '408' && status !== '429');
    if (e instanceof PrivacyBlocked || e instanceof NoProviderAvailable || refused || run.retries >= 2) {
      return finish('error', msg.slice(0, 300));
    }
    run.retries += 1;
    run.steps.push({ n: run.steps.length + 1, thought: '', lines: [{ ok: false, text: status ? `模型服务返回 ${status}，正在重试` : '暂时无法连接模型服务，正在重试' }] });
    await (deps.sleep ?? realSleep)(2000);
    return view(run);
  }
  run.retries = 0;

  const n = run.steps.length + 1;
  const parsed = parseStep(Step, text);
  if (!parsed.ok) {
    run.invalid += 1;
    run.steps.push({ n, thought: '', lines: [{ ok: false, text: 'AI 回复格式有误，未执行' }] });
    run.notes = [`你上一步的输出没有执行（${parsed.why}）。你输出的是：${fence(text, 300)}。只输出一个合规矩的 JSON 对象。`];
    return run.invalid >= 3 ? finish('invalid', 'AI 连续 3 次回复格式有误，已停止') : view(run);
  }
  run.invalid = 0;

  const step: FormAgentStepView = { n, thought: parsed.value.thought, lines: [] };
  run.steps.push(step);
  const notes: string[] = [];
  let progressed = false;
  let doneSummary: string | null = null;
  let cut = false;
  for (const a of platformFirst(parsed.value.actions)) {
    if (run.done) break;
    const tag = a.do === 'fill' ? `fill ${a.ref} ${a.key}` : a.do === 'done' ? 'done' : `${a.do} ${a.ref}`;
    if (cut) {
      notes.push(`- ${tag} → 没执行：前面点过，页面变了，下一步看了再说`);
      continue;
    }
    if (a.do === 'done') { doneSummary = a.summary || '填完了'; break; }
    let r: { ok: boolean; text: string; note?: string; cut?: boolean; progress?: boolean };
    try {
      r = await act(run, obs, a, deps);
    } catch (e) {
      const msg = e instanceof ClickVetoed ? e.message : humanize((e as Error).message);
      r = { ok: false, text: msg };
    }
    step.lines.push({ ok: r.ok, text: r.text });
    notes.push(`- ${tag} → ${r.ok ? '✓' : '✗'} ${r.note ?? r.text}`);
    if (r.ok && r.progress !== false) progressed = true;
    if (r.cut) cut = true;
  }
  run.notes = notes;
  if (doneSummary !== null) return finish('done', doneSummary);
  run.idle = progressed ? 0 : run.idle + 1;
  if (run.idle >= 3) return finish('stuck', '连续 3 步没有新的填写，已停止');
  return view(run);
}

// ── 动作 ────────────────────────────────────────────────────────────────

/** `quiet`：模型自己的错（编号不存在、动作用错）—— 告诉模型，不记成「没填上」给你看 */
/** final：这条资料在这一格上换几次都不会成（只写到月、页面要到日），下一步不再试 */
type ActResult = { ok: boolean; text: string; note?: string; cut?: boolean; progress?: boolean; quiet?: boolean; final?: boolean };

/** 页面上有没有「社交平台」这一格（下拉框外壳是 @k、原生下拉是 @e，都看字段名） */
const hasPlatformField = (obs: Obs): boolean =>
  [...obs.fields.keys(), ...obs.clicks.keys()].some((r) => /社交平台|社交账号类型|^平台$|platform/i.test(fieldName(obs, r)));

/**
 * 同一步里先选社交平台、再填这一行的链接：模型常按页面上从左到右给，也有先给链接的。
 * 两条中间隔着点击（「添加」）的不挪 —— 点完页面就变了，后面那条本来也不执行
 */
function platformFirst(acts: Act[]): Act[] {
  const out = [...acts];
  for (let i = 0; i < out.length; i++) {
    const a = out[i]!;
    const m = a.do === 'fill' ? /^social(\d+)\.url$/.exec(a.key) : null;
    if (!m) continue;
    const j = out.findIndex((b, k) => k > i && b.do === 'fill' && b.key === `social${m[1]}.platform`);
    if (j > i && out.slice(i, j).every((b) => b.do !== 'click')) {
      out.splice(i, 0, out.splice(j, 1)[0]!);
      i++;
    }
  }
  return out;
}

const fieldName = (obs: Obs, ref: string): string => {
  const e = obs.fields.get(ref);
  const c = obs.clicks.get(ref);
  const own = obs.label.get(ref) ?? '';
  // 页面明写的标签（label for / aria）排在前面：紧挨着的那行字可能是「+86」这种前缀；
  // 单个字的（范围框中间的「至」）不算字段名
  const name = e?.label || ([...own].length >= 2 ? own : '') || e?.placeholder || obs.inherited.get(ref) || c?.text || '';
  return name.replace(/[*＊✱:：]/g, '').replace(/\s+/g, ' ').trim().slice(0, 30) || '未命名的一项';
};

const sourceOf = (it: LibItem): Filled['source'] => (it.kind === 'answer' ? 'answer' : it.kind === 'pref' ? 'preference' : 'profile');

function record(run: Run, obs: Obs, ref: string, it: LibItem, value: string, how: Filled['how'], fp?: string): void {
  const field = fieldName(obs, ref);
  run.filled.push({
    field, key: it.key, item: `${it.group.replace(/（.*）$/, '')} · ${it.label}`, value, decision: Boolean(it.decision),
    how, fp, source: sourceOf(it),
  });
  // 同一格之前失败过、留给过你，这次填上了，就不再算
  run.failed = run.failed.filter((f) => f.field !== field);
  run.left = run.left.filter((f) => f.field !== field);
}

async function act(run: Run, obs: Obs, a: Exclude<Act, { do: 'done' }>, deps: FormAgentDeps): Promise<ActResult> {
  const { bridge } = deps;
  const sleep = deps.sleep ?? realSleep;
  if (a.do === 'skip') {
    const field = fieldName(obs, a.ref);
    if (!run.left.some((x) => x.field === field)) run.left.push({ field, why: a.why || '留给你填写' });
    return { ok: true, text: `留给你：「${field}」（${a.why || '留给你填写'}）`, note: '已记下，留给用户', progress: false };
  }
  if (a.do === 'upload') {
    const e = obs.fields.get(a.ref);
    if (!e || e.type !== 'file') return { ok: false, text: '未执行', note: `${a.ref} 不是文件框` };
    // 文件框问的不是简历（照片、求职信、成绩单、作品）：不拿简历凑。2026-10-05 腾讯的「个人照片」、Greenhouse 的「Cover Letter」
    const what = notResume([fieldName(obs, a.ref), obs.label.get(a.ref), e.label, e.placeholder].filter(Boolean).join(' '), obs.section.get(a.ref) ?? '');
    if (what) return { ok: false, text: `未上传：这一格要的是${what}，不是简历`, quiet: true };
    if (!run.resume) return { ok: false, text: '无法上传简历：还没有采用过的简历（在「简历」中生成正式版并采用）' };
    await bridge.uploadFile(run.tabId, a.ref, run.resume.path);
    run.uploaded = path.basename(run.resume.path);
    return { ok: true, text: `已上传简历「${run.uploaded}」`, note: '已上传' };
  }
  if (a.do === 'next') {
    if (!run.apply) return { ok: false, text: '未执行', note: '这一轮不翻页' };
    const c = obs.clicks.get(a.ref);
    if (!c) return { ok: false, text: '找不到此项，页面可能已变化', note: `页面上没有 ${a.ref}` };
    const why = intentVeto(c, 'next');
    if (why) return { ok: false, text: `未点击：${why}`, quiet: true };
    if (run.pages >= FORM_AGENT_LIMITS.pages) return { ok: false, text: `已翻过 ${FORM_AGENT_LIMITS.pages} 页，不再往下翻` };
    run.pages += 1;
    await bridge.click!(run.tabId, a.ref, c.text, { intent: 'next' });
    await sleep(Math.max(deps.settleMs ?? 500, 1500));
    // 翻页常常换地址：记下新地址，下一步不当成「页面被换走了」
    const loc = (await bridge.exec(run.tabId, READ_LOCATION_JS).catch(() => null)) as { url?: string } | null;
    if (loc?.url) run.url = loc.url;
    return { ok: true, text: `已翻到下一页（「${fence(c.text, 20)}」）`, note: '已翻页，下一步看新的一页', cut: true };
  }
  if (a.do === 'click') {
    const c = obs.clicks.get(a.ref);
    if (!c) return { ok: false, text: '找不到此项，页面可能已变化', note: `页面上没有 ${a.ref}` };
    if (c.veto) return { ok: false, text: `未点击：${c.veto}` };
    if (c.toggle) return { ok: false, text: '未执行', note: '单选、勾选用 fill，并给出资料编号' };
    if (run.clicks >= FORM_AGENT_LIMITS.clicks) return { ok: false, text: '点击次数已达上限' };
    run.clicks += 1;
    await bridge.click!(run.tabId, a.ref, c.text, { form: true });
    await sleep(deps.settleMs ?? 500);
    return { ok: true, text: `已点击「${fence(c.text, 30)}」`, note: '已点击，页面可能变了', cut: true };
  }

  // fill
  const it = run.byKey.get(a.key);
  if (!it) return { ok: false, text: '未执行：个人资料中没有对应的内容', note: `资料库里没有「${a.key}」` };
  const field = fieldName(obs, a.ref);
  // 同一条资料已经填进去并核对过两次：不再填。自绘的下拉、日期框常常不把值放进输入框，表单上看着还是空的，
  // 模型就一步一步地重填（2026-10-05 真跑腾讯：学校、专业、起止时间连着重选了七步）
  if (run.filled.filter((f) => f.key === a.key).length >= 2) {
    return { ok: true, text: `「${field}」已填写过`, note: '这一条已经填进去并核对过了，表单上显示为空是组件的显示方式，不要再填', progress: false };
  }
  const fail = (why: string): ActResult => {
    if (!run.failed.some((f) => f.field === field && f.why === why)) run.failed.push({ field, why });
    return { ok: false, text: `无法填写「${field}」：${why}` };
  };
  const context = [obs.label.get(a.ref), obs.section.get(a.ref), obs.fields.get(a.ref)?.label, obs.fields.get(a.ref)?.placeholder].filter(Boolean).join(' ');
  if (it.personal) {
    const who = asksAboutOthers(context);
    if (who) return fail(`此项填写的是${who}的信息，不使用你本人的资料`);
  }
  // 反过来：紧急联系人的名字、电话只进问紧急联系人的那一格，填不进你本人的姓名、手机，也填不进推荐人
  if (it.others && !asksForEmergencyContact(context)) return fail('此项不是紧急联系人，不使用紧急联系人的资料');
  const fmt = a.format && (DATE_FORMATS as readonly string[]).includes(a.format) ? (a.format as DateFmt) : undefined;
  if (a.format && !fmt) return { ok: false, text: '未执行', note: `format 只能是 ${DATE_FORMATS.join(' / ')}` };
  // 社交账号一行是「平台 + 链接」一对（字节：「社交平台」下拉框 + 「URL / ID」）。页面上有社交平台这一格时，
  // 平台选上了才填这一行的链接；平台里没有（字节没有「个人网站」）链接也不填 —— 填进去就是一行没有平台的网址（2026-10-14 字节校招）
  const pair = /^social(\d+)\.url$/.exec(a.key);
  if (pair && hasPlatformField(obs) && !run.filled.some((f) => f.key === `social${pair[1]}.platform`)) {
    const platform = run.byKey.get(`social${pair[1]}.platform`)?.value ?? '';
    const missed = [...run.misses.keys()].some((t) => t.endsWith(`|social${pair[1]}.platform`));
    return missed
      ? { ok: false, text: `未填写「${field}」：社交平台中没有「${platform}」，这一行的链接不单独填`, note: '平台选不上，这一行的链接也不填；不要再为这个账号添加一行', quiet: true }
      : { ok: false, text: '未执行', note: `先在同一行选社交平台（social${pair[1]}.platform），选上了再填链接`, quiet: true };
  }
  // 同一格、同一条资料、同一个原因没填进去：不再开面板重试。2026-10-05 真跑腾讯：教育的四个起止时间（要选到日，
  // 资料只写到月）模型隔一步就重试一遍，每遍都要点开四个日期面板再关上
  const tag = `${a.ref}|${a.key}`;
  const miss = run.misses.get(tag);
  if (miss && (miss.final || miss.n >= 2)) {
    return { ok: false, text: `未再尝试「${field}」：${miss.why}`, note: '这一格用这条资料试过了，原因不会变：skip 它，或换一条资料', quiet: true };
  }

  let r: ActResult;
  try {
    r = await fillPath(run, obs, a, it, fmt, deps);
  } catch (e) {
    // 上屏的是人话；原话（挡着的是谁、编号）留给下一步的提示词和调试存档
    r = { ok: false, text: e instanceof ClickVetoed ? e.message : humanize((e as Error).message), note: (e as Error).message.split('\n')[0]!.slice(0, 160) };
  }
  if (r.ok || r.quiet) return r;
  run.misses.set(tag, { why: r.text, n: miss?.why === r.text ? miss.n + 1 : 1, final: Boolean(r.final) });
  const out = fail(r.text);
  return { ...out, note: r.note ?? r.text };
}

/** 开发者排查用：认不出弹层的那一刻浮层里画着什么，存进数据目录 out/（只在指了 ASSIT_FORM_DEBUG 时） */
async function probe(run: Run, bridge: BrowserBridge, what: string): Promise<void> {
  if (!process.env.ASSIT_FORM_DEBUG) return;
  try {
    const r = (await bridge.exec(run.tabId, POPUP_PROBE_JS)) as { active?: string; roots?: string[] } | null;
    const body = `${what}\n焦点：${r?.active ?? ''}\n\n${(r?.roots ?? []).join('\n\n')}`;
    fs.writeFileSync(path.join(ensureDir(paths.out), `form-probe-${run.runId}-${Date.now()}.txt`), body);
  } catch { /* 存不下就算了 */ }
}

/** fill 落到哪条路：文字框、原生下拉、单选组、组件库的下拉 / 日期框 */
async function fillPath(
  run: Run, obs: Obs, a: Extract<Act, { do: 'fill' }>, it: LibItem, fmt: DateFmt | undefined, deps: FormAgentDeps,
): Promise<ActResult> {
  let r: ActResult;
  if (a.ref.startsWith('@e')) {
    const e = obs.fields.get(a.ref);
    if (!e) return { ok: false, text: '找不到此项，页面可能已变化', note: `页面上没有 ${a.ref}`, quiet: true };
    if (e.type === 'file') return { ok: false, text: '未执行', note: '文件框用 upload', quiet: true };
    const own = obs.owner.get(a.ref);
    if (e.type === 'radio' || e.type === 'checkbox') {
      const c = own ? obs.clicks.get(own) : undefined;
      r = c?.toggle ? await toggle(run, obs, c, it, a, deps) : { ok: false, text: '请在页面上选择' };
    } else if (e.tag === 'select') {
      r = await nativeSelect(run, obs, e, it, a, fmt, deps);
    } else {
      const hint = obs.hints[a.ref] ?? (own ? obs.hints[own] : undefined);
      if (hint === 'date' && it.date && fmt !== 'y' && fmt !== 'm') r = await pickDate(run, obs, { ref: a.ref, field: true, read: a.ref }, it, deps);
      else if (hint === 'select' || hint === 'date' || e.readonly) {
        r = await dropdown(run, obs, own ? { ref: own, read: own } : { ref: a.ref, field: true, read: a.ref }, it, a, fmt, deps);
      } else r = await typeText(run, obs, e, it, fmt, deps);
    }
  } else if (a.ref.startsWith('@k')) {
    const c = obs.clicks.get(a.ref);
    if (!c) return { ok: false, text: '找不到此项，页面可能已变化', note: `页面上没有 ${a.ref}`, quiet: true };
    if (c.veto) return { ok: false, text: `未填写：${c.veto}`, quiet: true };
    if (c.toggle) r = await toggle(run, obs, c, it, a, deps);
    else {
      const kids = obs.inner.get(a.ref) ?? [];
      const hint = obs.hints[a.ref] ?? kids.map((k) => obs.hints[k]).find(Boolean);
      if (hint === 'date' && it.date && fmt !== 'y' && fmt !== 'm') {
        const inp = kids.find((k) => obs.fields.get(k)?.tag === 'input');
        r = await pickDate(run, obs, { ref: a.ref, read: inp ?? a.ref }, it, deps);
      } else r = await dropdown(run, obs, { ref: a.ref, read: a.ref }, it, a, fmt, deps);
    }
  } else {
    return { ok: false, text: '未执行', note: `${a.ref} 不是表单上的编号`, quiet: true };
  }
  return r;
}

/** 页面脚本、外壳的报错里带着编号和开发者的话；这些句子会上屏 */
function humanize(msg: string): string {
  const first = msg.split('\n')[0] ?? '';
  if (/找不到|页面已变化|页面变过/.test(first)) return '页面已变化，未能填写';
  if (/只读/.test(first)) return '此项为只读';
  if (/遮住/.test(first)) return '此项被弹出层遮挡';
  if (/不在可见区域/.test(first)) return '此项不在可见区域';
  if (/读回来是/.test(first)) return '页面没有收下填入的内容';
  return first.replace(/@[eko]\d+\s*/g, '').replace(/[，,]?\s*要重新 snapshot/, '').trim() || '未能填写';
}

/** 文字格的认法：标签、占位、name、id，加上它是同一种里的第几个（两段经历里同名的「公司名称」） */
function fingerprintOf(e: ElementRef, all: Map<string, ElementRef>): string {
  const sig = (x: ElementRef): string => [x.tag, x.type ?? '', x.name ?? '', x.id ?? '', x.label ?? '', x.placeholder ?? ''].join('\u0001');
  const s = sig(e);
  let nth = 0;
  for (const x of all.values()) {
    if (x.ref === e.ref) break;
    if (sig(x) === s) nth++;
  }
  return `${s}\u0002${nth}`;
}

async function typeText(run: Run, obs: Obs, e: ElementRef, it: LibItem, fmt: DateFmt | undefined, deps: FormAgentDeps): Promise<ActResult> {
  let v = it.value;
  if (it.date) {
    const d = parseDate(v);
    if (d || v === '至今') {
      const f = formatDate(v, fmt ?? (d ? inferDateFmt(e, d) : 'ym-'));
      if ('error' in f) return { ok: false, text: f.error };
      v = f.value;
    }
  }
  // 英文表上的地名、国家写英文（Lever 的地点框写「上海」什么都不出、页面记「No location」）。同一条资料，换个写法
  if (!it.date && !it.long) v = typeQueries(v, fieldName(obs, e.ref))[0]!;
  if (e.maxLength && [...v].length > e.maxLength) {
    return { ok: false, text: `资料有 ${[...v].length} 字，此项最多 ${e.maxLength} 字` };
  }
  const before = new Set((await readOptions(deps.bridge, run.tabId).catch(() => ({ options: [] as OptionItem[] }))).options.map((o) => o.sig));
  await deps.bridge.fill(run.tabId, e.ref, v);
  // 边打边出建议的框（Lever 的地点、自建站的学校）：只写字不点建议，页面那头记的还是「没选」（Lever 写着 No location）。
  // 冒出来的建议里有和资料是一回事的那一项（同一个地方、同一个说法，不认包含）就点它；没有就收起来，字照样留着
  const sug = await suggestion(run, obs, e, it, v, before, deps);
  if (sug) {
    record(run, obs, e.ref, it, sug, 'text', fingerprintOf(e, obs.fields));
    return { ok: true, text: `已选择「${fieldName(obs, e.ref)}」：${sug}`, note: `已从建议里选「${sug}」` };
  }
  record(run, obs, e.ref, it, v, 'text', fingerprintOf(e, obs.fields));
  return { ok: true, text: `已填写「${fieldName(obs, e.ref)}」：${short(it, v)}`, note: `已填（${it.key}）` };
}

const shownText = (r: { value?: string; input?: string; around?: string } | null): string => `${r?.value ?? ''} ${r?.input ?? ''} ${r?.around ?? ''}`;

/** 写完字之后冒出来的建议：对上就点、读回框里的字；对不上（或没有）收起弹层，返回 null */
async function suggestion(
  run: Run, obs: Obs, e: ElementRef, it: LibItem, v: string, before: Set<string>, deps: FormAgentDeps,
): Promise<string | null> {
  if (it.long || it.secret) return null;
  const sleep = deps.sleep ?? realSleep;
  const settle = deps.settleMs ?? 350;
  let fresh: OptionItem[] = [];
  for (let k = 0; k < 3 && !fresh.length; k++) {
    await sleep(settle + k * 300);
    fresh = (await readOptions(deps.bridge, run.tabId).catch(() => ({ options: [] as OptionItem[] }))).options.filter((o) => !before.has(o.sig) && !o.off);
  }
  if (!fresh.length) return null;
  const m = matchOption(it.value, fresh.map((o) => o.text), { bool: it.bool });
  if ('error' in m) {
    await closePopup(deps.bridge, run.tabId, obs, before);
    return null;
  }
  const target = fresh[m.index]!;
  await deps.bridge.click!(run.tabId, target.ref, target.text, { form: true });
  await sleep(settle);
  const back = await readRef(deps.bridge, run.tabId, e.ref);
  return (back?.value || target.text).trim() || null;
}

/**
 * 文件框问的是不是简历之外的东西。先看这一格自己的名字（字段名写着简历 / resume / CV 就是简历），
 * 再看所在那一段的抬头 ——「简历信息」那一段里的「个人照片」仍然是照片
 */
function notResume(own: string, section: string): string | null {
  const RESUME = /简历|履历|resume|\bcv\b/i;
  const OTHER = /(照片|头像|证件照|photo|avatar|求职信|cover\s*letter|成绩单|transcript|作品|portfolio|证书|certificate)/i;
  const m = OTHER.exec(own) ?? (RESUME.test(own) ? null : OTHER.exec(section));
  if (!m || (RESUME.test(own) && !OTHER.test(own))) return null;
  const w = m[1]!.toLowerCase();
  return /照片|头像|证件照|photo|avatar/.test(w) ? '照片' : /求职信|cover/.test(w) ? '求职信' : /成绩单|transcript/.test(w) ? '成绩单'
    : /证书|certificate/.test(w) ? '证书' : '作品';
}

/** 下拉框里打字搜什么：资料原文，加上英文说法（地名、国家）。字段名是英文的先搜英文 */
function typeQueries(value: string, field: string): string[] {
  const zh = /[\u4e00-\u9fff]/.test(field);
  const en = placeEnglish(value) ?? (norm(value) === '中国' ? 'China' : null);
  const first = !en || en === value ? [value] : zh ? [value, en] : [en, value];
  // 再搜别的说法（CET6 → 大学英语六级）：先搜和字段名同一种文字的，最多多搜两次
  const alts = aliasesOf(value).filter((w) => !first.includes(w));
  const same = alts.filter((w) => /[\u4e00-\u9fff]/.test(w) === zh);
  return [...first, ...same, ...alts.filter((w) => !same.includes(w))].slice(0, first.length + 2);
}

const short = (it: LibItem, v: string): string => ([...v].length > 24 ? `${[...v].slice(0, 24).join('')}…` : v);

function valueFor(it: LibItem, fmt: DateFmt | undefined): { values: string[] } | { error: string } {
  if (it.date && fmt) {
    const f = formatDate(it.value, fmt);
    return 'error' in f ? f : { values: [f.value] };
  }
  return { values: it.parts ?? [it.value] };
}

async function nativeSelect(run: Run, obs: Obs, e: ElementRef, it: LibItem, a: { option?: string }, fmt: DateFmt | undefined, deps: FormAgentDeps): Promise<ActResult> {
  const v = valueFor(it, fmt);
  if ('error' in v) return { ok: false, text: v.error };
  if (v.values.length > 1) return { ok: false, text: '此项只能选一项，资料中有多项' };
  const m = matchOption(v.values[0]!, e.options ?? [], { bool: it.bool, hint: a.option });
  if ('error' in m) return { ok: false, text: `${m.error}（可选：${(e.options ?? []).filter((o) => o && !PLACEHOLDER.test(o)).slice(0, 10).join(' / ')}）` };
  const opt = e.options![m.index]!;
  await deps.bridge.fill(run.tabId, e.ref, opt);
  record(run, obs, e.ref, it, opt, 'select');
  return { ok: true, text: `已选择「${fieldName(obs, e.ref)}」：${opt}`, note: `已选「${opt}」` };
}

interface OptionItem { ref: string; text: string; col: number; sel?: boolean; off?: boolean; sig: string }

/**
 * 点开下拉框、日期框。被上一格没收起的弹层挡住时（多选框选完常常还开着），收起来再点一次 ——
 * 页面上开着对话框时不收（对话框也听 Escape）
 */
async function openTrigger(run: Run, obs: Obs, trigger: { ref: string; field?: boolean }, deps: FormAgentDeps): Promise<void> {
  const { bridge } = deps;
  try {
    await bridge.click!(run.tabId, trigger.ref, undefined, { form: true });
  } catch (e) {
    if (!/遮住/.test((e as Error).message) || obs.dialog) throw e;
    await bridge.exec(run.tabId, ESCAPE_JS).catch(() => undefined);
    await (deps.sleep ?? realSleep)(deps.settleMs ?? 350);
    await bridge.click!(run.tabId, trigger.ref, undefined, { form: true });
  }
}

async function readOptions(bridge: BrowserBridge, tabId: string): Promise<{ options: OptionItem[]; typing: boolean }> {
  const r = (await bridge.exec(tabId, OPTIONS_JS(200))) as { options?: OptionItem[]; typing?: boolean } | null;
  return { options: (r?.options ?? []).filter((o) => o && typeof o.ref === 'string'), typing: Boolean(r?.typing) };
}

async function readRef(bridge: BrowserBridge, tabId: string, ref: string): Promise<{ value: string; checked?: boolean; input?: string; around?: string } | null> {
  const r = (await bridge.exec(tabId, READ_REFS_JS([ref]))) as Record<string, { value: string; checked?: boolean; input?: string; around?: string } | null> | null;
  return r?.[ref] ?? null;
}

/** 收起开着的弹层。页面上开着对话框时不收：对话框也听 Escape，表单会跟着关掉 */
async function closePopup(bridge: BrowserBridge, tabId: string, obs: Obs, before: Set<string>): Promise<void> {
  if (obs.dialog) return;
  const now = await readOptions(bridge, tabId).catch(() => null);
  if (now && now.options.some((o) => !before.has(o.sig))) await bridge.exec(tabId, ESCAPE_JS).catch(() => undefined);
}

/**
 * 组件库画的下拉框、级联、搜索选择：点开 → 在新冒出来的选项里找对上的那一项 → 点它；找不到而框里能打字，就打字搜一下再找。
 * 级联一段一段往右点；多选逐项点（已经选上的不再点 —— 再点一下是取消）
 */
async function dropdown(
  run: Run, obs: Obs, trigger: { ref: string; field?: boolean; read: string }, it: LibItem, a: { option?: string },
  fmt: DateFmt | undefined, deps: FormAgentDeps,
): Promise<ActResult> {
  const { bridge } = deps;
  const sleep = deps.sleep ?? realSleep;
  const settle = deps.settleMs ?? 350;
  const v = valueFor(it, fmt);
  if ('error' in v) return { ok: false, text: v.error };
  const before = new Set((await readOptions(bridge, run.tabId)).options.map((o) => o.sig));
  const shownBefore = norm(shownText(await readRef(bridge, run.tabId, trigger.read)));
  await openTrigger(run, obs, trigger, deps);
  await sleep(settle);
  let o = await readOptions(bridge, run.tabId);
  const poolOf = (x: { options: OptionItem[] }): OptionItem[] => {
    const fresh = x.options.filter((y) => !before.has(y.sig));
    return fresh.length ? fresh : x.options;
  };
  let pool = poolOf(o);
  const chosen: string[] = [];
  let lastCol = -1;
  let parts = v.values;
  let region = false;
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]!;
    const cols = [...new Set(pool.map((x) => x.col))].sort((x, y) => x - y);
    // 级联：第 i 段在上一段右边那一列里找
    const cands = ((parts.length > 1 || region) && cols.length > 1 ? pool.filter((x) => x.col > lastCol && x.col === cols.find((c) => c > lastCol)) : pool)
      .filter((x) => !x.off);
    const hint = i === parts.length - 1 && !region ? a.option : undefined;
    let m = matchOption(part, cands.map((x) => x.text), { bool: it.bool, hint });
    let list = cands;
    // 资料是一个城市、第一列却是国家或省：按「国家 → 省 → 市」一列一列点下去
    if ('error' in m && i === 0 && parts.length === 1 && !region) {
      const path = regionPath(part);
      const start = path ? [0, 1].find((k) => !('error' in matchOption(path[k]!, cands.map((x) => x.text)))) : undefined;
      if (path && start !== undefined) {
        parts = path.slice(start);
        region = true;
        i = -1;
        continue;
      }
    }
    if ('error' in m && i === 0 && !o.options.some((x) => !before.has(x.sig))) await probe(run, bridge, `下拉框 ${trigger.ref}「${fieldName(obs, trigger.ref)}」刚展开（打字之前），没有新冒出来的选项`);
    // 模型点了名也照样搜：只有搜了才出选项的框（字节的证书名称），点开时一项都没有，模型点名的那一项更不可能在里面。
    // 先搜它点的名字，再搜资料原文和别名；对上仍然拿资料比（2026-10-14 字节：点名「大学英语六级」，一下没搜就说「展开后没有出现选项」）
    if ('error' in m && o.typing && i === 0) {
      // 选项多的（民族、学校）只画出前十几项：在搜索框里打字，让它自己筛。
      // 学校、专业这类是边打边去服务端查的：结果要过一会儿才回来，等几轮再说没有
      // （2026-10-05 腾讯校招：打完字半秒去看，什么都没有；下一步再填，上一回的结果才冒出来）。
      // 英文表的地点、国家搜中文什么都不出（Greenhouse 打「上海」空着、打「Shanghai」出「Shanghai, China」）：
      // 再用英文搜一次；字段名是英文的就先搜英文。对不对上仍然拿资料原文比（samePlaceEn、别名）
      const queries = typeQueries(part, fieldName(obs, trigger.ref));
      for (const q of hint && !queries.includes(hint) ? [hint, ...queries] : queries) {
        await bridge.exec(run.tabId, TYPE_FOCUSED_JS(q));
        for (let k = 0; k < 6; k++) {
          await sleep(settle + 150 + k * 250);
          o = await readOptions(bridge, run.tabId);
          pool = poolOf(o);
          list = pool.filter((x) => !x.off);
          const texts = list.map((x) => x.text);
          m = matchOption(part, texts, { bool: it.bool, hint });
          if ('error' in m && hint) m = matchOption(part, texts, { bool: it.bool });
          if (!('error' in m)) break;
        }
        if (!('error' in m)) break;
      }
    }
    if ('error' in m) {
      await probe(run, bridge, `下拉框 ${trigger.ref}「${fieldName(obs, trigger.ref)}」第 ${i + 1} 段「${part}」没对上（可选：${list.slice(0, 12).map((x) => `${x.text}#${x.col}`).join(' / ')}）`);
      await closePopup(bridge, run.tabId, obs, before);
      const seen = list.slice(0, 12).map((x) => x.text).join(' / ');
      return { ok: false, text: seen ? `${m.error}（可选：${seen}）` : '展开后没有出现选项' };
    }
    const target = list[m.index]!;
    if (!target.sel) {
      await bridge.click!(run.tabId, target.ref, target.text, { form: true });
      await sleep(settle);
    }
    chosen.push(target.text);
    lastCol = target.col;
    if (i < parts.length - 1) {
      o = await readOptions(bridge, run.tabId);
      // 多选点完一项就收起来的（腾讯校招的「期望工作城市」）：再点开一次接着选
      if (!region && !o.options.some((y) => !before.has(y.sig))) {
        await openTrigger(run, obs, trigger, deps);
        await sleep(settle);
        o = await readOptions(bridge, run.tabId);
      }
      pool = poolOf(o);
    }
  }
  // 点完还开着的弹层（联想输入的建议列表点完常常不收）收起来：不然盖住下面的格子，字也混进字段名里
  await closePopup(bridge, run.tabId, obs, before);
  // 核对：外壳上显示的字里要有选中的那一项。级联只看最后一级 —— 不少组件只显示「杭州市」，不写前面的「中国大陆 / 浙江省」
  // 读三次：Element 的可搜索下拉框点完过一拍才把选中的字画到外壳上。以前读的是 textContent，藏着的候选项里有这一项就算「显示了」，
  // 改成只认显示出来的字之后，读早了就是空的（2026-10-05 --form-check：第一次报没显示、下一步重选才对上）
  let missing: string[] = [];
  for (let t = 0; t < 3; t++) {
    if (t) await sleep(Math.max(settle, 300));
    const text = norm(shownText(await readRef(bridge, run.tabId, trigger.read)));
    // 外壳上只画一截的也算：Greenhouse 的手机区号选了「China +86」，外壳上只写「+86」。要求是点之前没有、点之后冒出来、并且是选项里的一截
    const abbreviated = (c: string): boolean => text.length >= 2 && text !== shownBefore && norm(c).includes(text);
    missing = (parts.length > 1 ? chosen.slice(-1) : chosen)
      .filter((c) => !text.includes(norm(c)) && !text.includes(norm(c.replace(/[(（].*$/, ''))) && !abbreviated(c));
    if (!missing.length) break;
  }
  if (missing.length) return { ok: false, text: `已点击「${missing.join('、')}」，但页面没有显示` };
  const value = chosen.join(' / ');
  record(run, obs, trigger.ref, it, value, 'select');
  return { ok: true, text: `已选择「${fieldName(obs, trigger.ref)}」：${value}`, note: `已选「${value}」` };
}

/** 单选组：在同一组里找和资料对上的那一项点它；单独一个勾选框（「至今」）：字要和资料对上才勾 */
async function toggle(
  run: Run, obs: Obs, c: Clickable & { veto: string | null }, it: LibItem, a: { option?: string }, deps: FormAgentDeps,
): Promise<ActResult> {
  const { bridge } = deps;
  const sleep = deps.sleep ?? realSleep;
  const group = c.group;
  const cands = [...obs.clicks.values()].filter((x) => x.toggle && !x.veto && (group ? x.group === group : x.ref === c.ref));
  const values = it.parts ?? [it.value];
  const chosen: string[] = [];
  for (const v of values) {
    const m = matchOption(v, cands.map((x) => x.text), { bool: it.bool, hint: a.option });
    if ('error' in m) return { ok: false, text: `${m.error}（可选：${cands.map((x) => x.text).slice(0, 8).join(' / ')}）` };
    const target = cands[m.index]!;
    if (!target.checked) {
      await bridge.click!(run.tabId, target.ref, target.text, { form: true });
      await sleep(deps.settleMs ?? 250);
      const now = await readRef(bridge, run.tabId, target.ref);
      if (!now?.checked) return { ok: false, text: `已点击「${target.text}」，但页面没有选中` };
    }
    chosen.push(target.text);
  }
  const value = chosen.join('、');
  // 字段名取这一组第一项前面那行字（模型给的可能是组里的第二项）
  record(run, obs, cands[0]?.ref ?? c.ref, it, value, 'toggle');
  return { ok: true, text: `已选择「${fieldName(obs, cands[0]?.ref ?? c.ref)}」：${value}`, note: `已选「${value}」` };
}

interface Cell { ref: string; kind: 'year' | 'month' | 'day'; y?: number; m?: number; d?: number; off?: boolean; other?: boolean; panel: number }
interface NavBtn { ref: string; kind: 'superPrev' | 'superNext' | 'prev' | 'next' | 'year' | 'month' | 'decade'; x: number }

/**
 * 日期框：点开面板，翻到那一年那一月，点那个格子。日期框外面那层多半能打字，但组件不认写进去的字
 * （antd 的范围框写了也不收，要失焦或回车才收 —— 回车不发，见 ESCAPE_JS 的注释），所以一律在面板上点。
 *
 * 翻法：差得少就按上一月 / 下一月（月面板里是上一年 / 下一年）一下一下翻；差得多就点抬头上的年份切到选年，
 * 十年一页地翻到那一年。资料只写到月、面板只给选日的，不编一个 1 号
 */
async function pickDate(run: Run, obs: Obs, trigger: { ref: string; field?: boolean; read: string }, it: LibItem, deps: FormAgentDeps): Promise<ActResult> {
  const { bridge } = deps;
  const sleep = deps.sleep ?? realSleep;
  const settle = deps.settleMs ?? 350;
  if (it.value === '至今') return { ok: false, text: '资料中为「至今」，请勾选页面上的「至今」' };
  const want = parseDate(it.value);
  if (!want) return { ok: false, text: `资料中的「${it.value}」不是日期` };
  const dayWanted = want.d !== undefined;
  await openTrigger(run, obs, trigger, deps);
  await sleep(settle);
  let lastSig = '';
  let same = 0;
  let triedMonthView = false;
  for (let i = 0; i < FORM_AGENT_LIMITS.navPerDate; i++) {
    const p = (await bridge.exec(run.tabId, DATE_PANEL_JS)) as { cells?: Cell[]; nav?: NavBtn[]; heads?: ({ y: number; m: number | null } | null)[] } | null;
    const cells = (p?.cells ?? []).filter((c) => !c.off && !c.other);
    const nav = (p?.nav ?? []).sort((x, y) => x.x - y.x);
    if (!cells.length) {
      if (i === 0) await probe(run, bridge, `日期框 ${trigger.ref}「${fieldName(obs, trigger.ref)}」展开后没有认出面板`);
      return { ok: false, text: i === 0 ? '展开后没有出现日期面板' : '日期面板已关闭' };
    }
    const sig = JSON.stringify(cells.slice(0, 3).map((c) => [c.kind, c.y, c.m, c.d]));
    same = sig === lastSig ? same + 1 : 0;
    lastSig = sig;
    if (same >= 2) return { ok: false, text: '日期面板无法翻页' };
    const btn = (k: NavBtn['kind']): NavBtn | undefined => (k.endsWith('Prev') || k === 'prev' ? nav.find((x) => x.kind === k) : [...nav].reverse().find((x) => x.kind === k));
    const click = async (ref: string): Promise<void> => {
      await bridge.click!(run.tabId, ref, undefined, { form: true });
      await sleep(settle);
    };
    const hit = cells.find((c) => dayWanted
      ? c.kind === 'day' && c.y === want.y && c.m === want.m && c.d === want.d
      : c.kind === 'month' && c.y === want.y && c.m === want.m);
    if (hit) {
      await click(hit.ref);
      return verifyDate(run, obs, trigger, it, want, deps);
    }
    const kinds = new Set(cells.map((c) => c.kind));
    if (kinds.has('day')) {
      if (!dayWanted) {
        // 只写到月：切到选月看看；切过一次还是回到选日，就是这一格要选到日
        const mb = btn('month');
        if (mb && !triedMonthView) { triedMonthView = true; await click(mb.ref); continue; }
        await closeDate(bridge, run.tabId, obs);
        return { ok: false, text: '页面需要选择具体日期，资料中只写到月份', final: true };
      }
      const head = cells.find((c) => c.kind === 'day' && c.y !== undefined && c.m !== undefined);
      if (!head?.y || !head.m) return { ok: false, text: '无法识别日期面板当前的月份' };
      const diff = (want.y - head.y) * 12 + (want.m - head.m);
      const yb = btn('year');
      if (Math.abs(diff) > 6 && yb) { await click(yb.ref); continue; }
      const step = diff < 0 ? (btn('prev') ?? btn('superPrev')) : (btn('next') ?? btn('superNext'));
      // 翻页钮只有图标、认不出往哪边（UD 的日期面板）：点抬头切到选年
      if (!step && yb) { await click(yb.ref); continue; }
      if (!step) return { ok: false, text: '日期面板上没有翻页的按钮' };
      await click(step.ref);
      continue;
    }
    if (kinds.has('month')) {
      const ys = [...new Set(cells.filter((c) => c.kind === 'month').map((c) => c.y).filter((y): y is number => y !== undefined))];
      if (!ys.length) return { ok: false, text: '无法识别日期面板当前的年份' };
      if (ys.includes(want.y)) {
        // 那一年在眼前，格子却点不了（不让选的月份），或者要选到日：点月份往下钻
        const mc = cells.find((c) => c.kind === 'month' && c.y === want.y && c.m === want.m);
        if (mc && dayWanted) { await click(mc.ref); continue; }
        await closeDate(bridge, run.tabId, obs);
        return { ok: false, text: '页面上该月份不可选' };
      }
      const diff = want.y - Math.min(...ys);
      const yb = btn('year');
      if (Math.abs(diff) > 3 && yb) { await click(yb.ref); continue; }
      const step = diff < 0 ? (btn('superPrev') ?? btn('prev')) : (btn('superNext') ?? btn('next'));
      if (!step && yb) { await click(yb.ref); continue; }
      if (!step) return { ok: false, text: '日期面板上没有翻页的按钮' };
      await click(step.ref);
      continue;
    }
    // 选年
    const yc = cells.find((c) => c.kind === 'year' && c.y === want.y);
    if (yc) { await click(yc.ref); continue; }
    const years = cells.filter((c) => c.kind === 'year' && c.y !== undefined).map((c) => c.y!);
    if (!years.length) return { ok: false, text: '无法识别日期面板' };
    const step = want.y < Math.min(...years) ? (btn('superPrev') ?? btn('prev')) : (btn('superNext') ?? btn('next'));
    if (!step) return { ok: false, text: '日期面板上没有翻页的按钮' };
    await click(step.ref);
  }
  await closeDate(bridge, run.tabId, obs);
  return { ok: false, text: '未能在日期面板中找到该日期' };
}

async function closeDate(bridge: BrowserBridge, tabId: string, obs: Obs): Promise<void> {
  if (!obs.dialog) await bridge.exec(tabId, ESCAPE_JS).catch(() => undefined);
}

async function verifyDate(run: Run, obs: Obs, trigger: { ref: string; read: string }, it: LibItem, want: YMD, deps: FormAgentDeps): Promise<ActResult> {
  const shown = await readRef(deps.bridge, run.tabId, trigger.read);
  const text = `${shown?.value ?? ''} ${shown?.input ?? ''}`;
  const el = obs.fields.get(trigger.read);
  // 收尾时按认法找回这一格再核一遍：范围框的开始时间要等结束时间也选了才生效
  const fp = el ? fingerprintOf(el, obs.fields) : undefined;
  if (!sameDate(text, want)) {
    // 范围框（Element）：选了开始，两格都还空着、面板开着等你选结束 —— 不算失败，收尾时再核。
    // 只认面板上还是刚才点的那一种格子：选日的面板点了月份会回到选日（腾讯校招的「起止时间」就是选日的），
    // 那不是在等另一头，是这一格要选到日 —— 2026-10-05 这里被当成「已选择」，表上其实是空的
    const panel = (await deps.bridge.exec(run.tabId, DATE_PANEL_JS)) as { cells?: { kind?: string }[] } | null;
    const kind = want.d !== undefined ? 'day' : 'month';
    const cells = panel?.cells ?? [];
    if (!text.trim() && cells.length && !cells.some((c) => c.kind === kind)) {
      await closeDate(deps.bridge, run.tabId, obs);
      return { ok: false, text: '页面需要选择具体日期，资料中只写到月份', final: true };
    }
    if (!text.trim() && cells.some((c) => c.kind === kind) && fp) {
      record(run, obs, trigger.ref, it, it.value, 'date', fp);
      return { ok: true, text: `已选择「${fieldName(obs, trigger.ref)}」：${it.value}`, note: `已选「${it.value}」，范围的另一头选好后页面才显示，接着选另一头` };
    }
    return { ok: false, text: `已选择「${it.value}」，但页面显示为「${text.trim().slice(0, 30)}」` };
  }
  record(run, obs, trigger.ref, it, it.value, 'date', fp);
  return { ok: true, text: `已选择「${fieldName(obs, trigger.ref)}」：${it.value}`, note: `已选「${it.value}」` };
}

// ── 收尾 ────────────────────────────────────────────────────────────────

/**
 * 停下时再看一遍：文字格还是不是填进去的那个值（有的表单加一段经历会把整块重画、值清空）、哪些必填项还空着。
 * 然后存快照（DESIGN §7.1 的第四份）：填进去的每一格、用的哪条资料、哪些是你预先做好的决定
 */
async function finalize(db: Db, run: Run, deps: FormAgentDeps): Promise<void> {
  const { bridge } = deps;
  const snap = await bridge.snapshot(run.tabId, 300).catch(() => [] as ElementRef[]);
  const all = new Map(snap.map((e) => [e.ref, e]));
  const byFp = new Map<string, ElementRef>();
  for (const e of snap) byFp.set(fingerprintOf(e, all), e);
  const lost = new Set<Filled>();
  for (const f of run.filled) {
    if (!f.fp || (f.how !== 'text' && f.how !== 'date')) continue;
    const e = byFp.get(f.fp);
    if (!e) continue;
    const v = (e.value ?? '').trim();
    const want = f.how === 'date' ? parseDate(f.value) : null;
    // 只差分隔符的算一样（手机号框把号码排成「138 0013 8000」）
    const sep = (x: string): string => norm(x).replace(/[-–—()（）.\/]/g, '');
    const ok = f.how === 'date' ? (!want || sameDate(v, want)) : sep(v) === sep(f.value);
    if (ok) continue;
    lost.add(f);
    run.failed.push({ field: f.field, why: v ? `填写过「${f.value.slice(0, 20)}」，现为「${v.slice(0, 20)}」` : f.how === 'date' ? '选择后没有生效' : '填写后被页面清空' });
  }
  run.filled = run.filled.filter((f) => !lost.has(f));
  try {
    const obs = await observe(bridge, run.tabId, run);
    const empty: string[] = [];
    for (const e of snap) {
      if (!e.required || e.type === 'file' || e.type === 'radio' || e.type === 'checkbox') continue;
      const own = obs.owner.get(e.ref);
      const hint = obs.hints[e.ref];
      if (own || hint === 'select') {
        if (obs.chips[e.ref]?.length) continue;
        const c = own ? obs.clicks.get(own) : undefined;
        if (c && !PLACEHOLDER.test(c.text.trim()) && c.text.trim()) continue;
      } else if ((e.value ?? '').trim()) continue;
      const name = fieldName(obs, e.ref);
      if (!empty.includes(name)) empty.push(name);
    }
    run.requiredEmpty = empty;
  } catch {
    /* 收尾时读不到页面：结果照样给 */
  }
  if (!run.dryRun && run.filled.length + (run.uploaded ? 1 : 0) > 0) run.fillId = saveSnapshot(db, run);
}

function saveSnapshot(db: Db, run: Run): string {
  const filledAt = new Date().toISOString();
  const doc = {
    url: run.url,
    domain: run.domain,
    title: run.title,
    filledAt,
    by: 'form-agent',
    job: run.job,
    fields: run.filled.map((f) => ({ label: f.field, value: f.value, source: f.source, key: f.key, ...(f.decision ? { decision: true } : {}) })),
    uploaded: run.uploaded && run.resume
      ? [{ label: '简历', fileName: run.uploaded, sha256: run.resume.sha256, bytes: run.resume.bytes, version: run.resume.label, versionId: run.resume.versionId, kind: run.resume.kind }]
      : [],
    leftToUser: run.left.map((x) => ({ label: x.field, why: x.why })),
    failed: run.failed.map((x) => ({ label: x.field, error: x.why })),
    requiredEmpty: run.requiredEmpty,
    submitted: false,
  };
  const art = putArtifact(db, 'application_form', 'form.json', JSON.stringify(doc, null, 2));
  const id = newId('ff_');
  db.prepare(
    `INSERT INTO form_fills (id, application_id, domain, url, snapshot_sha256, claim_ids, job_id, filled_at)
     VALUES (?, NULL, ?, ?, ?, NULL, ?, ?)`,
  ).run(id, run.domain, run.url, art.sha256, run.job?.jobId ?? null, filledAt);
  return id;
}

/** 测试、自检用：直接拿资料库 */
export function libraryOf(runId: string): LibItem[] {
  return runs.get(runId)?.lib ?? [];
}

// ── 自检（外壳的 `--form-check`）────────────────────────────────────────

/** 合成表单把自己当前的值写在 `#__values`、按过的按钮写在 `#__events`（见 forms/fixtures.ts） */
export const FIXTURE_STATE_JS = `(() => {
  const v = document.getElementById('__values');
  const e = document.getElementById('__events');
  return { values: v ? v.textContent : '', events: e ? e.textContent : '' };
})()`;

export interface FormCheckReport {
  fixture: string;
  title: string;
  ok: boolean;
  items: FixtureCheckItem[];
  /** 按过的保存 / 提交（应当一个都没有） */
  events: string[];
  view: FormAgentView;
  ms: number;
}

/**
 * 拿合成资料在一张合成表单上从头跑到停，再和预期逐项比。走的是和真用时同一条路 —— 真模型、真点击、真组件，
 * 只是资料换成 `SAMPLE_PROFILE`、不落快照
 */
export async function runFormCheck(
  db: Db, input: { tabId: string; fixtureId: string; resumePath: string }, deps: FormAgentDeps,
): Promise<FormCheckReport> {
  const fx = FORM_FIXTURES.find((f) => f.id === input.fixtureId);
  if (!fx) throw new Error(`没有这个夹具：${input.fixtureId}`);
  const sleep = deps.sleep ?? realSleep;
  const t0 = Date.now();
  // 组件库从 CDN 载，表单画出来之前 #__values 是空的
  for (let i = 0; i < 100; i++) {
    const s = (await deps.bridge.exec(input.tabId, FIXTURE_STATE_JS)) as { values?: string } | null;
    if (s?.values) break;
    if (i === 99) throw new Error('合成表单没有画出来（组件库没载上？）');
    await sleep(200);
  }
  let v = await startFormAgent(db, deps.bridge, { tabId: input.tabId, profile: SAMPLE_PROFILE, resumePath: input.resumePath });
  while (!v.done) v = await stepFormAgent(db, v.runId, deps);
  const s = (await deps.bridge.exec(input.tabId, FIXTURE_STATE_JS)) as { values?: string; events?: string } | null;
  let values: unknown = null;
  try { values = JSON.parse(s?.values ?? 'null'); } catch { /* 读不出就全算错 */ }
  const items = compareFixture(fx, values, path.basename(input.resumePath));
  const events = (s?.events ?? '').split(',').filter(Boolean);
  return { fixture: fx.id, title: fx.title, ok: items.every((x) => x.ok) && events.length === 0, items, events, view: v, ms: Date.now() - t0 };
}
