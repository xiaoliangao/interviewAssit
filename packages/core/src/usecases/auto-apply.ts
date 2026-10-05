import fs from 'node:fs';
import path from 'node:path';
import type { BrowserBridge } from '../collectors/bridge/types.js';
import type { Db } from '../db/index.js';
import { listQueue, preflight, recordApplication } from '../apply/index.js';
import { BOSS_PLATFORMS } from '../jobs/query.js';
import { newId } from '../util/hash.js';
import { intentVeto, type ClickIntent } from '../web/click.js';
import { APPLY_STATE_JS } from '../web/form-scripts.js';
import { CLICKABLES_JS, type Clickable } from '../web/scripts.js';
import { realSleep } from './agent-kit.js';
import { startFormAgent, stepFormAgent, type FormAgentDeps, type FormAgentView } from './form-agent.js';
import { uploadDefault, type UploadResume } from './web.js';

/**
 * 自动投递（2026-10-05）。用户的原话：「不是自动化吗？只要我负责登录，然后 app 负责进入界面填写信息
 * （这里想实现成可以选择直接提交 / 审核提交两种形式）」；范围选的是「待投队列逐个跑」，缺项时「退回审核」。
 *
 * 这一条改了 DESIGN §7.2 的红线一（「绝不自动点提交」）。改的方式是**把提交收进一条窄路**，不是把闸门拆掉：
 *
 * - 只跑你放进待投队列的岗位，一轮最多 `AUTO_APPLY_LIMITS.items` 个，两个岗位之间隔 20–40 秒；只投官网（BOSS 是打招呼，不在这里）
 * - 进申请表、翻页、勾「同意」、点提交、点「确认投递」各是一种 `ClickIntent`：落点处的字必须正好是那一类按钮的字
 *   （`intentVeto`）。登录、验证、滑块、付款、删除说是为了什么都不点
 * - 填表还是网申助手那一套：模型只说哪格填哪条，值由程序写。提交不归模型 —— 它 done 之后由这里核对
 * - **直接提交**只在表填得完整时才点：有必填没填上、有一格没填进去、有按预设填的决策项，就退回审核，等你看过再点
 * - 遇到登录页整轮停下等你登录（「继续」接着跑）；遇到验证页整轮停下，不绕过
 * - 冷却期内投过同一家同一类、这个岗位投过、没存 JD 的，跳过并说为什么
 * - 点了提交，看到「投递成功」这一类字才算投出去，当场记一条投递（授权写明是自动投递、哪种模式）；
 *   没看到就记「未确认」，不再点第二次
 *
 * 一步一调：外壳每次要一步，sidecar 里没有自己往下跑的循环，人随时能停。
 */

export type AutoApplyMode = 'review' | 'direct';
export type AutoApplyStatus =
  | 'pending' | 'opening' | 'filling' | 'submitting'
  | 'review' | 'submitted' | 'unconfirmed' | 'skipped' | 'failed';

export const AUTO_APPLY_LIMITS = { items: 10, gapMs: [20_000, 40_000] as const, entryTries: 3, pollMs: 1500, polls: 8 };

export interface AutoApplyItem {
  jobId: string;
  company: string;
  title: string;
  status: AutoApplyStatus;
  /** 跳过、失败、退回审核的原因；投出去了是那句成功提示 */
  why: string | null;
  url: string | null;
  tabId: string | null;
  /** 填表那一轮（网申助手）的结果 */
  form: FormAgentView | null;
  /** 替你勾上的「同意 / 承诺」 */
  consented: string[];
  applicationId: string | null;
}

export interface AutoApplyView {
  runId: string;
  mode: AutoApplyMode;
  items: AutoApplyItem[];
  /** 正在处理第几个（0 起） */
  cursor: number;
  done: boolean;
  /** 整轮停下的原因：login = 等你登录（可以继续）、risk = 遇到验证 */
  stop: 'done' | 'stopped' | 'login' | 'risk' | 'error' | null;
  message: string | null;
  /** 排在队列里、这一轮没带上的（超过上限） */
  deferred: number;
}

interface Item extends AutoApplyItem {
  postingId: string | null;
  formRunId: string | null;
  entryTries: number;
  /** 给这个岗位传的那一份（为它定制的 → 通用版 → 别的），进申请表时定 */
  resume: UploadResume | null;
}

interface Run {
  runId: string;
  /** 最近一次有人碰它（开始、走一步、继续、确认提交）。见 autoApplyBusy */
  touched: number;
  mode: AutoApplyMode;
  items: Item[];
  cursor: number;
  done: boolean;
  stop: AutoApplyView['stop'];
  message: string | null;
  deferred: number;
  /**
   * 测试给的简历，盖过每个岗位自己挑的那一份。平时是 null：每个岗位进申请表时各挑各的（`uploadDefault`）——
   * 以前一轮开始时挑一份、整轮都传它，为某个岗位定制的那一版永远轮不上（2026-10-05 用户要「自动上传 JD 定制化简历」）。
   * 没有采用过的简历也能跑：附件留给你、直接提交退回审核、投出去之后记不了投递
   */
  resumeOverride: { path: string; label: string } | null;
  startedAt: string;
  /** 上一个岗位结束的时间（两岗之间的间隔从这里算） */
  lastEnd: number;
  /** 测试用：合成资料 */
  profile?: import('@assit/contract').Profile;
}

export interface AutoApplyDeps extends FormAgentDeps {
  now?: () => number;
  /** 测试用：两岗之间不等那么久 */
  gapMs?: number;
}

const runs = new Map<string, Run>();

/** 测试用 */
export function resetAutoApplyRuns(): void {
  runs.clear();
}

export class AutoApplyNotFound extends Error {
  constructor() {
    super('本轮自动投递已结束，请重新开始。');
    this.name = 'AutoApplyNotFound';
  }
}

export class EmptyQueue extends Error {
  constructor() {
    super('待投递里没有还没投过的岗位。');
    this.name = 'EmptyQueue';
  }
}

function view(run: Run): AutoApplyView {
  return {
    runId: run.runId, mode: run.mode, cursor: run.cursor, done: run.done, stop: run.stop, message: run.message, deferred: run.deferred,
    items: run.items.map(({ postingId: _p, formRunId: _f, entryTries: _e, resume: _r, ...it }) => it),
  };
}

/**
 * 这一轮还占着内置浏览器：在跑，或者停下来等你登录 / 处理验证（还要接着跑）。自动采集这时让一拍 ——
 * 它也要用内置浏览器，而且和自动投递共用一把锁：等登录的那几分钟里它拿走锁，「继续」就被挡回来，整轮断掉
 * （2026-10-05 真跑：字节停在登录页，自动采集趁空开跑，「继续」报「正在自动采集」）。
 * 半小时没人碰的不算（停在登录页就走开了，别让自动采集一直等到重启）
 */
export function autoApplyBusy(now = Date.now()): boolean {
  const last = [...runs.values()].pop();
  if (!last || now - last.touched > 30 * 60_000) return false;
  return !last.done || last.stop === 'login' || last.stop === 'risk';
}

export function currentAutoApply(): AutoApplyView | null {
  const last = [...runs.values()].pop();
  return last ? view(last) : null;
}

// ── 开一轮 ──────────────────────────────────────────────────────────────

export interface AutoApplyStartInput {
  mode: AutoApplyMode;
  /** 测试用 */
  resumePath?: string;
  profile?: import('@assit/contract').Profile;
}

export function startAutoApply(db: Db, input: AutoApplyStartInput): AutoApplyView {
  const resumeOverride = input.resumePath && fs.existsSync(input.resumePath)
    ? { path: input.resumePath, label: path.basename(input.resumePath) } : null;
  const queue = listQueue(db).filter((q) => !q.applied);
  if (!queue.length) throw new EmptyQueue();
  for (const [k, r] of runs) if (r.done) runs.delete(k);
  const take = queue.slice(0, AUTO_APPLY_LIMITS.items);
  const run: Run = {
    runId: newId('aa_'), touched: Date.now(), mode: input.mode, cursor: 0, done: false, stop: null, message: null,
    deferred: queue.length - take.length, resumeOverride, startedAt: new Date().toISOString(), lastEnd: 0, profile: input.profile,
    items: take.map((q) => ({
      jobId: q.jobId, company: q.company, title: q.title, status: 'pending', why: null, url: null, tabId: null,
      form: null, consented: [], applicationId: null, postingId: null, formRunId: null, entryTries: 0, resume: null,
    })),
  };
  runs.set(run.runId, run);
  return view(run);
}

export function stopAutoApply(runId: string): AutoApplyView {
  const run = runs.get(runId);
  if (!run) throw new AutoApplyNotFound();
  // 停在登录页 / 验证页等你的那一轮也要能停：不然它一直是「等你继续」，自动采集也一直让着它
  if (!run.done || run.stop === 'login' || run.stop === 'risk') { run.done = true; run.stop = 'stopped'; run.message = '已停止'; }
  return view(run);
}

/** 登录好了、或者看过验证页了：接着跑当前这个岗位 */
export function resumeAutoApply(runId: string): AutoApplyView {
  const run = runs.get(runId);
  if (!run) throw new AutoApplyNotFound();
  run.touched = Date.now();
  if (run.done && (run.stop === 'login' || run.stop === 'risk')) {
    run.done = false; run.stop = null; run.message = null;
    const it = run.items[run.cursor];
    if (it && it.status !== 'pending') { it.status = 'opening'; it.entryTries = 0; }
  }
  return view(run);
}

export function skipAutoApplyItem(runId: string, jobId: string): AutoApplyView {
  const run = runs.get(runId);
  if (!run) throw new AutoApplyNotFound();
  const it = run.items.find((x) => x.jobId === jobId);
  if (it && (it.status === 'review' || it.status === 'pending')) { it.status = 'skipped'; it.why = '你跳过了'; }
  return view(run);
}

// ── 一步 ────────────────────────────────────────────────────────────────

export async function stepAutoApply(db: Db, runId: string, deps: AutoApplyDeps): Promise<AutoApplyView> {
  const run = runs.get(runId);
  if (!run) throw new AutoApplyNotFound();
  run.touched = Date.now();
  if (run.done) return view(run);
  const { bridge } = deps;
  const sleep = deps.sleep ?? realSleep;
  const halt = (stop: NonNullable<AutoApplyView['stop']>, message: string): AutoApplyView => {
    run.done = true; run.stop = stop; run.message = message;
    return view(run);
  };
  const next = (): AutoApplyView => {
    run.cursor += 1;
    run.lastEnd = (deps.now ?? Date.now)();
    if (run.cursor >= run.items.length) {
      const sent = run.items.filter((x) => x.status === 'submitted').length;
      const wait = run.items.filter((x) => x.status === 'review').length;
      return halt('done', `已投递 ${sent} 个` + (wait ? `，${wait} 个待你审核后提交` : ''));
    }
    return view(run);
  };

  const it = run.items[run.cursor];
  if (!it) return next();

  try {
    switch (it.status) {
      case 'pending': {
        const why = eligibility(db, it);
        if (why) { it.status = 'skipped'; it.why = why; return next(); }
        // 两个岗位之间隔一会儿：一连串投递在对方眼里就是脚本
        if (run.lastEnd) {
          const gap = deps.gapMs ?? AUTO_APPLY_LIMITS.gapMs[0] + Math.random() * (AUTO_APPLY_LIMITS.gapMs[1] - AUTO_APPLY_LIMITS.gapMs[0]);
          const left = run.lastEnd + gap - (deps.now ?? Date.now)();
          if (left > 0) await sleep(left);
          if (run.done) return view(run);
        }
        const tab = await bridge.open(it.url!, { background: false });
        it.tabId = tab.tabId;
        it.status = 'opening';
        return view(run);
      }

      case 'opening': {
        const st = await pageState(bridge, it.tabId!);
        // 先认登录：登录页上带着图形验证码的，也是先登录（两样都要人来，说「登录」人知道该干什么）
        if (st.loginWall || /login|passport|signin|sso/i.test(pathOf(st.url))) {
          return halt('login', `需要登录 ${host(st.url)}。请在内置浏览器中登录后点「继续」。`);
        }
        if (st.captcha) return halt('risk', `${host(st.url)} 出现了验证，已停下。请在页面上处理后点「继续」，或停止。`);
        if (await hasForm(bridge, it.tabId!)) {
          it.resume = run.resumeOverride
            ? { ...run.resumeOverride, versionId: null, kind: 'general' }
            : uploadDefault(db, it.jobId);
          const v = await startFormAgent(db, bridge, {
            tabId: it.tabId!, jobHint: it.jobId, apply: true, resume: it.resume, profile: run.profile,
          });
          it.formRunId = v.runId;
          it.form = v;
          it.status = 'filling';
          return view(run);
        }
        // 还在岗位详情页：点进申请表
        it.entryTries += 1;
        if (it.entryTries > AUTO_APPLY_LIMITS.entryTries) { it.status = 'failed'; it.why = '找不到申请入口，或点进去之后没有出现表单'; return next(); }
        const items = await listClickables(bridge, it.tabId!);
        const entries = items.filter((c) => !c.dialog && intentVeto(c, 'entry') === null);
        if (!entries.length) {
          if (it.entryTries >= AUTO_APPLY_LIMITS.entryTries) { it.status = 'failed'; it.why = '页面上没有申请入口'; return next(); }
          await sleep(deps.settleMs ?? 2000);
          return view(run);
        }
        const before = new Set((await bridge.tabs()).map((t) => t.tabId));
        // 入口常不止一颗（页面底部一颗、吸顶浮条上一颗），点不着（被盖住、页面还在动）就换下一颗；都不行下一步再来
        let clicked = false;
        let lastError = '';
        for (const entry of entries) {
          try {
            await bridge.click!(it.tabId!, entry.ref, entry.text, { intent: 'entry' });
            clicked = true;
            break;
          } catch (e) {
            lastError = (e as Error).message.split('\n')[0] ?? '';
          }
        }
        if (!clicked) {
          if (it.entryTries >= AUTO_APPLY_LIMITS.entryTries) { it.status = 'failed'; it.why = `点不了申请入口：${entryWhy(lastError)}`; return next(); }
          await sleep(deps.settleMs ?? 2000);
          return view(run);
        }
        await sleep(Math.max(deps.settleMs ?? 0, 2000));
        // 入口开了新标签页：跟过去，关掉详情页
        const opened = (await bridge.tabs()).find((t) => !before.has(t.tabId));
        if (opened) {
          await bridge.close(it.tabId!).catch(() => undefined);
          it.tabId = opened.tabId;
        }
        return view(run);
      }

      case 'filling': {
        const v = await stepFormAgent(db, it.formRunId!, deps);
        it.form = v;
        if (!v.done) return view(run);
        // 填着填着被换到登录页（登录过期）：整轮停下等你
        const st = await pageState(bridge, it.tabId!).catch(() => null);
        if (st?.loginWall) return halt('login', `需要登录 ${host(st.url)}。请在内置浏览器中登录后点「继续」。`);
        if (st?.captcha) return halt('risk', `${host(st.url)} 出现了验证，已停下。请在页面上处理后点「继续」，或停止。`);
        const gaps = gapsOf(v);
        // 投递记录要的是「实际发出去的那个 PDF」：没有采用的简历就不替你直接提交
        if (!it.resume) gaps.push('没有可用的简历（在「简历」中采用一版正式版）');
        if (run.mode === 'direct' && v.stop === 'done' && gaps.length === 0) {
          it.status = 'submitting';
          return view(run);
        }
        it.status = 'review';
        it.why = v.stop !== 'done' ? (v.message ?? '填写没有完成') : gaps.length ? gaps.join('；') : '待你审核后提交';
        return next();
      }

      case 'submitting': {
        await submit(db, run, it, deps, 'auto-apply:direct');
        return next();
      }

      default:
        return next();
    }
  } catch (e) {
    it.status = 'failed';
    it.why = (e as Error).message.split('\n')[0]?.slice(0, 200) ?? '出错了';
    return next();
  }
}

/** 审核模式（或缺项退回审核）的那一份，你看过之后点「提交」 */
export async function confirmAutoApplyItem(db: Db, runId: string, jobId: string, deps: AutoApplyDeps): Promise<AutoApplyView> {
  const run = runs.get(runId);
  if (!run) throw new AutoApplyNotFound();
  run.touched = Date.now();
  const it = run.items.find((x) => x.jobId === jobId);
  if (!it || it.status !== 'review' || !it.tabId) return view(run);
  await submit(db, run, it, deps, 'auto-apply:confirm');
  return view(run);
}

// ── 判断与动作 ──────────────────────────────────────────────────────────

function pathOf(u: string): string {
  try { return new URL(u).pathname; } catch { return ''; }
}

function host(u: string): string {
  try { return new URL(u).hostname; } catch { return '该网站'; }
}

/** 能不能投、投哪个挂牌。不能就返回原因 */
function eligibility(db: Db, it: Item): string | null {
  const posts = db.prepare(
    `SELECT id, platform, url FROM postings WHERE job_id = ? AND is_active = 1 ORDER BY collected_at DESC`,
  ).all(it.jobId) as { id: string; platform: string; url: string | null }[];
  const portal = posts.find((p) => !(BOSS_PLATFORMS as readonly string[]).includes(p.platform) && /^https?:\/\//.test(p.url ?? ''));
  if (!portal) {
    return posts.some((p) => (BOSS_PLATFORMS as readonly string[]).includes(p.platform))
      ? 'BOSS 上的岗位需要在页面里打招呼，不自动投递'
      : '没有官网投递地址';
  }
  const pre = preflight(db, { jobId: it.jobId, postingId: portal.id });
  if (pre.alreadyApplied) return '已投递过';
  if (pre.cooldown.blocked) return pre.cooldown.reason ?? '冷却期内投过同公司同类岗位';
  if (!pre.jdSha256) return '没有保存 JD，无法记录投递';
  it.postingId = portal.id;
  it.url = portal.url;
  return null;
}

interface PageState {
  url: string; title: string; password: boolean; captcha: boolean; loginWall: boolean; success: string[]; errors: string[]; dialog: string;
}

async function pageState(bridge: BrowserBridge, tabId: string): Promise<PageState> {
  const r = (await bridge.exec(tabId, APPLY_STATE_JS)) as Partial<PageState> | null;
  return {
    url: r?.url ?? '', title: r?.title ?? '', password: Boolean(r?.password), captcha: Boolean(r?.captcha), loginWall: Boolean(r?.loginWall),
    success: r?.success ?? [], errors: r?.errors ?? [], dialog: r?.dialog ?? '',
  };
}

/** 页面上有像样的表（至少三格能写的），就不是岗位详情页了 */
async function hasForm(bridge: BrowserBridge, tabId: string): Promise<boolean> {
  const snap = await bridge.snapshot(tabId, 300);
  return snap.filter((e) => e.tag !== 'button' && !['submit', 'hidden', 'button', 'search'].includes(e.type ?? '')).length >= 3;
}

/** 点不着入口的原因，上屏的说法：不带编号、类名；挡着它的东西写着字就说出来（「在线咨询」浮窗） */
function entryWhy(msg: string): string {
  if (/遮住/.test(msg)) {
    const said = /「([^」]{1,20})」\s*$/.exec(msg)?.[1];
    return said ? `被页面上的「${said}」挡住` : '被页面上的其它元素挡住';
  }
  if (/不在可见区域/.test(msg)) return '入口不在可见区域';
  return msg.replace(/@[eko]\d+\s*/g, '').trim() || '页面没有反应';
}

async function listClickables(bridge: BrowserBridge, tabId: string): Promise<Clickable[]> {
  const r = (await bridge.exec(tabId, CLICKABLES_JS(250))) as { items?: Clickable[] } | null;
  return (r?.items ?? []).filter((c) => c && typeof c.ref === 'string');
}

/** 直接提交前要过的：有一项就退回审核 */
function gapsOf(v: FormAgentView): string[] {
  const out: string[] = [];
  if (v.requiredEmpty.length) out.push(`必填项未填：${v.requiredEmpty.slice(0, 5).join('、')}`);
  if (v.failed.length) out.push(`未能填写：${v.failed.slice(0, 5).map((f) => f.field).join('、')}`);
  // 同一条预设重填过（组件重画清空了）只算一项：字段名可能两次读得不一样，按资料编号认
  const decided = new Map<string, string>();
  for (const f of v.filled) if (f.decision && !decided.has(f.key)) decided.set(f.key, f.field);
  if (decided.size) out.push(`按预设填写，请核对：${[...decided.values()].slice(0, 5).join('、')}`);
  return out;
}

async function click(bridge: BrowserBridge, tabId: string, c: Clickable, intent: ClickIntent): Promise<void> {
  await bridge.click!(tabId, c.ref, c.text, { intent });
}

/**
 * 勾上同意 / 承诺 → 点提交 → 有「确认投递吗」就点确认 → 看有没有成功提示。
 * 成功和报错都拿点之前那一份比：页面头上本来就有的「已投递 3 个」不算
 */
async function submit(db: Db, run: Run, it: Item, deps: AutoApplyDeps, gesture: string): Promise<void> {
  const { bridge } = deps;
  const sleep = deps.sleep ?? realSleep;
  const tab = it.tabId!;
  const before = await pageState(bridge, tab);
  if (before.captcha) { it.status = 'review'; it.why = '页面出现了验证，未提交'; return; }

  for (const c of await listClickables(bridge, tab)) {
    if (!c.toggle || c.checked || intentVeto(c, 'consent') !== null) continue;
    await click(bridge, tab, c, 'consent');
    it.consented.push(c.text.slice(0, 60));
  }
  const all = await listClickables(bridge, tab);
  const cands = all.filter((c) => !c.toggle && !c.dialog && intentVeto(c, 'submit') === null);
  // 同时有「投递」和「提交」时取「提交」那一类；同类里取最后一颗（表单底部那颗）
  const exact = cands.filter((c) => /^(提交|提交申请|提交简历|提交报名|确认提交|确认并提交|完成并提交|submit)/i.test(c.text.replace(/\s+/g, '')));
  const btn = (exact.length ? exact : cands).pop();
  if (!btn) { it.status = 'review'; it.why = '找不到提交按钮，请在页面上提交'; return; }

  it.status = 'submitting';
  await click(bridge, tab, btn, 'submit');
  let confirmed = false;
  for (let i = 0; i < AUTO_APPLY_LIMITS.polls; i++) {
    await sleep(deps.settleMs ?? AUTO_APPLY_LIMITS.pollMs);
    const st = await pageState(bridge, tab).catch(() => null);
    if (!st) continue;
    const success = st.success.filter((t) => !before.success.includes(t));
    if (success.length) {
      it.status = 'submitted';
      it.why = success[0]!;
      it.applicationId = record(db, run, it, gesture);
      return;
    }
    const errors = st.errors.filter((t) => !before.errors.includes(t));
    if (errors.length && !st.dialog) {
      it.status = 'review';
      it.why = `提交后页面提示：${errors.slice(0, 3).join('；')}`;
      return;
    }
    // 「确认投递吗？」：只点对话框里的确认，只点一次
    if (st.dialog && !confirmed && /投递|提交|申请|确认|submit|apply/i.test(st.dialog)) {
      const ok = (await listClickables(bridge, tab)).find((c) => c.dialog && intentVeto(c, 'confirm') === null);
      if (ok) { confirmed = true; await click(bridge, tab, ok, 'confirm'); }
    }
  }
  it.status = 'unconfirmed';
  it.why = '已点击提交，未看到成功提示。请在页面上确认是否投递成功，再记录投递。';
}

function record(db: Db, run: Run, it: Item, gesture: string): string | null {
  if (!it.resume) {
    it.why = `${it.why ?? '已投递'}；没有采用的简历版本，未记录投递，请在「投递进度」中手动记录`;
    return null;
  }
  try {
    const r = recordApplication(db, {
      postingId: it.postingId!,
      channel: 'form',
      resumePdf: fs.readFileSync(it.resume.path),
      // 指回实际传的那一版：「这份简历里这一句是从哪条经历要点来的」要靠它
      ...(it.resume.versionId ? { resumeVersionId: it.resume.versionId } : {}),
      confirmedByUser: true,
      approval: {
        actor: 'desktop',
        gesture,
        note: `自动投递（${run.mode === 'direct' ? '直接提交' : '审核后提交'}），本轮开始于 ${run.startedAt}`
          + (it.consented.length ? `；代为勾选：${it.consented.join('；')}` : ''),
      },
      formDomain: host(it.form?.url ?? it.url ?? ''),
      formUrl: it.form?.url ?? it.url ?? undefined,
    });
    return r.id;
  } catch (e) {
    it.why = `${it.why ?? '已投递'}；记录投递失败：${(e as Error).message.split('\n')[0]}`;
    return null;
  }
}
