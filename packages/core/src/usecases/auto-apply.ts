import fs from 'node:fs';
import path from 'node:path';
import type { BrowserBridge } from '../collectors/bridge/types.js';
import type { Db } from '../db/index.js';
import { listQueue, preflight, recordApplication } from '../apply/index.js';
import { BOSS_CHAT_PAGE_JS, BOSS_CHAT_STATE_JS, bossChatWriteJs, bossPageRisk } from '../collectors/matchers.js';
import { GuardBlocked, actionsToday, effectiveLock, firstRunState, reserve, trip } from '../guard/access.js';
import { BOSS_PLATFORMS } from '../jobs/query.js';
import { newId } from '../util/hash.js';
import { intentVeto, type ClickIntent } from '../web/click.js';
import { APPLY_STATE_JS } from '../web/form-scripts.js';
import { CLICKABLES_JS, type Clickable } from '../web/scripts.js';
import { realSleep } from './agent-kit.js';
import { startFormAgent, stepFormAgent, type FormAgentDeps, type FormAgentView } from './form-agent.js';
import { draftGreeting, editedGreetingProblem, type GreetingDraft } from './greeting.js';
import { uploadDefault, type UploadResume } from './web.js';

/**
 * 自动投递（2026-10-05）。用户的原话：「不是自动化吗？只要我负责登录，然后 app 负责进入界面填写信息
 * （这里想实现成可以选择直接提交 / 审核提交两种形式）」；范围选的是「待投队列逐个跑」，缺项时「退回审核」。
 *
 * 这一条改了 DESIGN §7.2 的红线一（「绝不自动点提交」）。改的方式是**把提交收进一条窄路**，不是把闸门拆掉：
 *
 * - 只跑你放进待投队列的岗位，一轮最多 `AUTO_APPLY_LIMITS.items` 个，两个岗位之间隔 20–40 秒
 * - 有官网挂牌的走官网（进申请表、填、提交）；只挂在 BOSS 上的点「立即沟通」打招呼（2026-10-13 用户：「完善官网自动网申 + Boss」），
 *   见下面「BOSS」那一节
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

export const AUTO_APPLY_LIMITS = {
  items: 10, gapMs: [20_000, 40_000] as const, entryTries: 3, pollMs: 1500, polls: 8,
  /** BOSS 上一天最多自动打几次招呼（按点「立即沟通」之前记的那一笔数，几轮合起来算）。BOSS 自己的上限高得多，这是我们替你收着的 */
  bossDaily: 20,
};

export interface AutoApplyItem {
  jobId: string;
  company: string;
  title: string;
  /** portal = 官网申请表；boss = 在 BOSS 上打招呼 */
  channel: 'portal' | 'boss';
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
  /** 这一份传的（BOSS：投递记录里存的）是哪一版简历。没有就记不了投递 */
  resumeLabel: string | null;
  /**
   * BOSS：要发的那句招呼语的草稿（2026-10-13）。开岗位页时写好，你在侧栏看过、可以改，点「打招呼」才发。官网的是 null
   */
  greeting: GreetingDraft | null;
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

interface Item extends Omit<AutoApplyItem, 'resumeLabel'> {
  postingId: string | null;
  formRunId: string | null;
  entryTries: number;
  /** 给这个岗位传的那一份（为它定制的 → 通用版 → 别的），进申请表时定 */
  resume: UploadResume | null;
  /** BOSS：你点「打招呼」时确认的那一句（可能改过）。null = 还没确认 */
  greetingText: string | null;
  /** 那一句已经写进了聊天框（发出去了，或者等你按「发送」）。记投递时才把它存进快照 */
  wrote: boolean;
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
  /** 这一轮 BOSS 不能再打招呼的原因（今天的次数用完了、暂停了）：后面的 BOSS 岗位直接跳过，不再开页 */
  bossHold: string | null;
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
    items: run.items.map(({ postingId: _p, formRunId: _f, entryTries: _e, greetingText: _g, wrote: _w, resume, ...it }) =>
      ({ ...it, resumeLabel: resume?.label ?? null })),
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
    bossHold: null,
    items: take.map((q) => ({
      jobId: q.jobId, company: q.company, title: q.title, channel: channelOf(db, q.jobId), status: 'pending', why: null, url: null, tabId: null,
      form: null, consented: [], applicationId: null, postingId: null, formRunId: null, entryTries: 0, resume: null,
      greeting: null, greetingText: null, wrote: false,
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
    // 只重开还在半路上的。点过「立即沟通」、不知道发没发出去的（unconfirmed）不重来：再点一次就是第二句招呼
    if (it && ['opening', 'filling', 'submitting'].includes(it.status)) { it.status = 'opening'; it.entryTries = 0; }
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
      const done = (ch: AutoApplyItem['channel']): number => run.items.filter((x) => x.status === 'submitted' && x.channel === ch).length;
      const wait = run.items.filter((x) => x.status === 'review').length;
      const greeted = done('boss');
      return halt('done', [`已投递 ${done('portal')} 个`, greeted ? `已打招呼 ${greeted} 个` : '', wait ? `${wait} 个待你处理` : '']
        .filter(Boolean).join('，'));
    }
    return view(run);
  };

  const it = run.items[run.cursor];
  if (!it) return next();

  try {
    switch (it.status) {
      case 'pending': {
        const why = eligibility(db, run, it);
        if (why) { it.status = 'skipped'; it.why = why; return next(); }
        // 两个岗位之间隔一会儿：一连串投递在对方眼里就是脚本
        if (run.lastEnd) {
          const gap = deps.gapMs ?? AUTO_APPLY_LIMITS.gapMs[0] + Math.random() * (AUTO_APPLY_LIMITS.gapMs[1] - AUTO_APPLY_LIMITS.gapMs[0]);
          const left = run.lastEnd + gap - (deps.now ?? Date.now)();
          if (left > 0) await sleep(left);
          if (run.done) return view(run);
        }
        if (it.channel === 'boss') {
          // 记账在开页之前（guard/access.ts 第一条）：和采集共用 BOSS 一天的页数
          const blocked = book(db, run, 'view');
          if (blocked) { it.status = 'skipped'; it.why = blocked; return next(); }
        }
        const tab = await bridge.open(it.url!, { background: false });
        it.tabId = tab.tabId;
        it.status = 'opening';
        return view(run);
      }

      case 'opening': {
        if (it.channel === 'boss') {
          const hold = bossHold(db, run);
          if (hold) { it.status = 'skipped'; it.why = hold; return next(); }
          const look = await lookBoss(db, bridge, it.tabId!);
          if (look.kind === 'login') return halt('login', loginMessage(look.url));
          if (look.kind === 'risk') return halt('risk', BOSS_RISK_MESSAGE);
          if (look.kind === 'chatted') { it.status = 'skipped'; it.why = BOSS_CHATTED; return next(); }
          if (look.kind !== 'ready') {
            it.entryTries += 1;
            if (it.entryTries >= AUTO_APPLY_LIMITS.entryTries) {
              it.status = 'failed';
              it.why = look.kind === 'none' ? '页面上没有「立即沟通」' : '页面上没有认出岗位';
              return next();
            }
            await sleep(deps.settleMs ?? 2000);
            return view(run);
          }
          it.resume = run.resumeOverride ? { ...run.resumeOverride, versionId: null, kind: 'general' } : bossResume(db);
          // 招呼语先写成草稿、停在这里等你确认 —— 两种模式都一样（DESIGN §7.2：叙事字段先展示、人确认后再写入）。
          // 模式只管确认之后谁按「发送」
          it.greeting = await draftGreeting(db, it.jobId, run.profile ? { ...deps, facts: { profile: run.profile, claims: [] } } : deps);
          it.status = 'review';
          it.why = it.resume ? null : BOSS_NO_RESUME;
          return next();
        }
        const st = await pageState(bridge, it.tabId!);
        // 先认登录：登录页上带着图形验证码的，也是先登录（两样都要人来，说「登录」人知道该干什么）
        if (st.loginWall || /login|passport|signin|sso/i.test(pathOf(st.url))) {
          return halt('login', loginMessage(st.url));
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
        if (st?.loginWall) return halt('login', loginMessage(st.url));
        if (st?.captcha) return halt('risk', `${host(st.url)} 出现了验证，已停下。请在页面上处理后点「继续」，或停止。`);
        const gaps = gapsOf(v);
        // 投递记录要的是「实际发出去的那个 PDF」：没有采用的简历就不替你直接提交
        if (!it.resume) gaps.push('没有可用的简历（在「简历」中采用一版正式版）');
        if (run.mode === 'direct' && v.stop === 'done' && gaps.length === 0) {
          it.status = 'submitting';
          return view(run);
        }
        // 填完了就把「同意 / 承诺」勾上，审核时只剩「提交」那一下（2026-10-14 用户看着腾讯表底那一格：「这种最好可以自己解决」）。
        // 和直接提交勾的是同一类、同一条规则；没填完的那一页可能还不是最后一页，不勾
        if (v.stop === 'done') await consent(bridge, it.tabId!, it);
        it.status = 'review';
        it.why = v.stop !== 'done' ? (v.message ?? '填写没有完成') : gaps.length ? gaps.join('；') : '待你审核后提交';
        return next();
      }

      case 'submitting': {
        if (it.channel === 'boss') {
          const said = await greet(db, run, it, deps, 'auto-apply:direct');
          if (said === 'login') return halt('login', loginMessage(it.url ?? ''));
          if (said === 'risk') return halt('risk', BOSS_RISK_MESSAGE);
          return next();
        }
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
export async function confirmAutoApplyItem(
  db: Db, runId: string, jobId: string, deps: AutoApplyDeps, greeting?: string,
): Promise<AutoApplyView> {
  const run = runs.get(runId);
  if (!run) throw new AutoApplyNotFound();
  run.touched = Date.now();
  const it = run.items.find((x) => x.jobId === jobId);
  if (!it || it.status !== 'review' || !it.tabId) return view(run);
  if (it.channel === 'boss') {
    // 你在侧栏看过（可能改过）的那一句。没传就是草稿原样
    const text = (greeting ?? it.greeting?.text ?? '').trim();
    const bad = editedGreetingProblem(text);
    if (bad) { it.why = bad; return view(run); }
    it.greetingText = text;
    // 这一轮可能已经跑完了，不再整轮停下：话留在这一行上，处理好了再点一次
    const said = await greet(db, run, it, deps, 'auto-apply:confirm');
    if (said === 'login') { it.status = 'review'; it.why = '需要登录 BOSS 直聘。请在内置浏览器中登录后再点「打招呼」。'; }
    // 点之前就撞上验证：还没点，留着这一行；点之后才撞上的已记成「未确认」，不动它
    if (said === 'risk' && (it.status as AutoApplyStatus) === 'opening') { it.status = 'review'; it.why = BOSS_RISK_MESSAGE; }
    return view(run);
  }
  await submit(db, run, it, deps, 'auto-apply:confirm');
  return view(run);
}

/**
 * 「未确认」的那一份：点了提交（或「立即沟通」）没看到成功提示，你在页面上看过、确实发出去了。
 * 按当时传的那一版记，不用再去「投递进度」里挑一次 PDF —— 挑的那一份未必是传上去的那一份
 */
export function markAutoApplySent(db: Db, runId: string, jobId: string): AutoApplyView {
  const run = runs.get(runId);
  if (!run) throw new AutoApplyNotFound();
  run.touched = Date.now();
  const it = run.items.find((x) => x.jobId === jobId);
  if (!it || it.status !== 'unconfirmed' || !it.resume || !it.postingId) return view(run);
  const id = record(db, run, it, 'auto-apply:checked');
  if (id) {
    it.status = 'submitted';
    it.applicationId = id;
    it.why = it.channel === 'boss' ? (it.wrote ? '你确认招呼语已发送' : '你确认招呼已发出') : '你确认已投递';
  }
  return view(run);
}

// ── 判断与动作 ──────────────────────────────────────────────────────────

function pathOf(u: string): string {
  try { return new URL(u).pathname; } catch { return ''; }
}

function host(u: string): string {
  try { return new URL(u).hostname; } catch { return '该网站'; }
}

function loginMessage(url: string): string {
  return `需要登录 ${host(url)}。请在内置浏览器中登录后点「继续」。`;
}

interface PostRow { id: string; platform: string; url: string | null }

function activePostings(db: Db, jobId: string): PostRow[] {
  return db.prepare(
    `SELECT id, platform, url FROM postings WHERE job_id = ? AND is_active = 1 ORDER BY collected_at DESC`,
  ).all(jobId) as PostRow[];
}

const isBossPost = (p: PostRow): boolean => (BOSS_PLATFORMS as readonly string[]).includes(p.platform);
const isPortal = (p: PostRow): boolean => !isBossPost(p) && /^https?:\/\//.test(p.url ?? '');

function onBoss(url: string | null): boolean {
  try {
    const h = new URL(url ?? '').hostname;
    return h === 'zhipin.com' || h.endsWith('.zhipin.com');
  } catch {
    return false;
  }
}

/** 官网和 BOSS 都挂着的，走官网：一份填完的申请比一句招呼正式，也留得下表单快照 */
function channelOf(db: Db, jobId: string): AutoApplyItem['channel'] {
  const posts = activePostings(db, jobId);
  return !posts.some(isPortal) && posts.some(isBossPost) ? 'boss' : 'portal';
}

/** 能不能投、投哪个挂牌。不能就返回原因 */
function eligibility(db: Db, run: Run, it: Item): string | null {
  const posts = activePostings(db, it.jobId);
  const portal = posts.find(isPortal);
  const boss = posts.find((p) => isBossPost(p) && onBoss(p.url));
  const pick = portal ?? boss;
  if (!pick) return posts.some(isBossPost) ? 'BOSS 上的这个岗位没有岗位页地址' : '没有官网投递地址';
  it.channel = portal ? 'portal' : 'boss';
  const pre = preflight(db, { jobId: it.jobId, postingId: pick.id });
  if (pre.alreadyApplied) return '已投递过';
  if (pre.cooldown.blocked) return pre.cooldown.reason ?? '冷却期内投过同公司同类岗位';
  if (!pre.jdSha256) return '没有保存 JD，无法记录投递';
  if (it.channel === 'boss') {
    const hold = bossHold(db, run);
    if (hold) return hold;
  }
  it.postingId = pick.id;
  it.url = pick.url;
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

/** 勾上「同意 / 已阅读 / 承诺」这一类还没勾的（订阅资讯之类不是这一类，`intentVeto` 拦） */
async function consent(bridge: BrowserBridge, tab: string, it: Item): Promise<void> {
  for (const c of await listClickables(bridge, tab)) {
    if (!c.toggle || c.checked || intentVeto(c, 'consent') !== null) continue;
    await click(bridge, tab, c, 'consent');
    it.consented.push(c.text.slice(0, 60));
  }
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

  await consent(bridge, tab, it);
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
  it.why = `已点击提交，未看到成功提示。${checkThen(it)}`;
}

/** 「未确认」之后怎么办：有传上去的那一版就在侧栏点，没有只能去「投递进度」挑 PDF */
function checkThen(it: Item): string {
  return it.resume ? '请在页面上确认后，点「记录投递」。' : '请在页面上确认后，到「投递进度」中记录投递。';
}

function record(db: Db, run: Run, it: Item, gesture: string): string | null {
  if (!it.resume) {
    it.why = `${it.why ?? '已投递'}；没有采用的简历版本，未记录投递，请在「投递进度」中手动记录`;
    return null;
  }
  const boss = it.channel === 'boss';
  try {
    const r = recordApplication(db, {
      postingId: it.postingId!,
      channel: boss ? 'chat' : 'form',
      resumePdf: fs.readFileSync(it.resume.path),
      // 指回实际传的那一版：「这份简历里这一句是从哪条经历要点来的」要靠它
      ...(it.resume.versionId ? { resumeVersionId: it.resume.versionId } : {}),
      confirmedByUser: true,
      approval: {
        actor: 'desktop',
        gesture,
        note: `自动投递（${run.mode === 'direct' ? '直接提交' : '审核后提交'}），本轮开始于 ${run.startedAt}`
          + (it.consented.length ? `；代为勾选：${it.consented.join('；')}` : '')
          + (gesture === 'auto-apply:checked'
            ? (boss && it.wrote ? '；招呼语写进聊天框后，由你在页面上发送并确认' : '；点击后未看到成功提示，你在页面上看过后确认已发出')
            : '')
          // 写进聊天框的那一句存进快照（greeting.txt）；没写的（BOSS 自己发了你在 BOSS 上设的那句）页面上看不见它，不记。
          // 简历这一栏是认定不是事实，写明白
          + (boss
            ? (it.wrote
              ? `；在 BOSS 上点「立即沟通」后在聊天页发送招呼语（${greetingOrigin(it)}）`
              : '；在 BOSS 上点「立即沟通」打招呼，招呼语为 BOSS 上的设置')
              + '；对方先看到 BOSS 上的在线简历，此处存采用的通用版简历'
            : ''),
      },
      ...(boss && it.wrote && it.greetingText ? { greeting: it.greetingText } : {}),
      ...(boss ? {} : { formDomain: host(it.form?.url ?? it.url ?? ''), formUrl: it.form?.url ?? it.url ?? undefined }),
    });
    return r.id;
  } catch (e) {
    it.why = `${it.why ?? '已投递'}；记录投递失败：${(e as Error).message.split('\n')[0]}`;
    return null;
  }
}

// ── BOSS：点「立即沟通」打招呼（2026-10-13）─────────────────────────────
//
// 官网那条窄路的同一个口子，换成 BOSS 的动作：只点「立即沟通」那一颗（`ClickIntent` 'chat'），
// 发出去的是你在 BOSS 上设置的招呼语 —— 我们不往聊天框里写字、不发简历、不点聊天页里的任何东西。
// BOSS 是要登录、会风控的平台，所以比官网多三道：
//
// - **开页、点击都先记账**（`reserve`），和采集共用 BOSS 一天的页数；首次采集没确认、暂停着的，一页不开
// - **一天最多 `bossDaily` 次**，按点之前记的那一笔数，几轮合起来算；BOSS 说今天的次数用完了，这一轮剩下的 BOSS 岗位都不开
// - **出现验证当场暂停 BOSS**（`trip`，和采集撞上风控同一把锁），只能在「今日」里手动恢复

const BOSS_RISK_MESSAGE = 'BOSS 出现了验证，已停下并暂停 BOSS。请在页面上处理后，到「今日」中恢复。';
const BOSS_CHATTED = '在 BOSS 上已和对方沟通过。如需记录投递，请在「投递进度」中手动记录。';
const BOSS_NO_RESUME = '没有采用的通用版简历，打招呼后无法记录投递（在「简历」中采用一版）';
const BOSS_SENT = /已向.{0,16}发送|发送成功|打招呼成功|已打招呼|消息已发送/;
const BOSS_LIMIT = /上限|明天再来|次数已用完|已用完|已达.{0,4}(次数|人数)/;
const BOSS_NEED_RESUME = /完善.{0,8}简历|简历.{0,6}(不完整|未完善|待完善)|请先.{0,8}简历/;
/** BOSS 替你发了你在 BOSS 上设的招呼语：这一句就不再发（2026-10-13 用户选的：关掉 BOSS 的自动招呼语，App 不和它叠着发） */
const BOSS_AUTO_GREETED = 'BOSS 已自动发出你在 BOSS 上设置的招呼语，这句没有再发。要发这句，请先在 BOSS 上关闭自动招呼语。';

/** BOSS 这一轮还能不能打招呼。不能就返回原因（暂停了、首次采集没确认、今天的次数到了） */
function bossHold(db: Db, run: Run): string | null {
  if (run.bossHold) return run.bossHold;
  if (effectiveLock(db, 'boss')) return 'BOSS 已暂停。在「今日」中恢复后才能打招呼';
  if (firstRunState(db, 'boss').pending) return 'BOSS 首次采集待确认。在「今日」中确认后才能自动打招呼';
  const n = actionsToday(db, 'boss', 'greet');
  if (n >= AUTO_APPLY_LIMITS.bossDaily) return `今天已在 BOSS 上自动打招呼 ${n} 次，达到上限，明天再继续`;
  return null;
}

/** 记一笔 BOSS 的账；过不了闸门就返回原因，这一轮剩下的 BOSS 岗位也不再开 */
function book(db: Db, run: Run, action: 'view' | 'greet'): string | null {
  try {
    reserve(db, 'boss', { stage: 'detail', action });
    return null;
  } catch (e) {
    if (!(e instanceof GuardBlocked)) throw e;
    run.bossHold = e.kind === 'budget' ? 'BOSS 今天打开的页面已达上限，明天再继续' : (e.message.split('\n')[0] ?? 'BOSS 已暂停');
    return run.bossHold;
  }
}

/**
 * BOSS 上对方先看到的是在线简历；附件简历在 BOSS 上是一份不按岗位换的。
 * 所以投递记录只存采用的通用版 —— 为某个岗位定制的那一版根本没发到 BOSS 上，存它就是记错了
 */
function bossResume(db: Db): UploadResume | null {
  const r = uploadDefault(db, null);
  return r?.kind === 'general' ? r : null;
}

interface BossState { url: string; title: string; root: boolean; login: boolean; overlayText: string; bodyText: string; notes: string[] }

async function bossState(bridge: BrowserBridge, tabId: string): Promise<BossState> {
  const r = (await bridge.exec(tabId, BOSS_CHAT_STATE_JS)) as Partial<BossState> | null;
  return {
    url: r?.url ?? '', title: r?.title ?? '', root: Boolean(r?.root), login: Boolean(r?.login),
    overlayText: r?.overlayText ?? '', bodyText: r?.bodyText ?? '',
    notes: Array.isArray(r?.notes) ? r!.notes : [],
  };
}

const squash = (t: string): string => t.replace(/\s+/g, '');

type BossLook =
  | { kind: 'login'; url: string }
  | { kind: 'risk' }
  | { kind: 'wait' }
  | { kind: 'none' }
  | { kind: 'chatted' }
  | { kind: 'ready'; chats: Clickable[] };

/** 岗位页上现在是什么情况。撞上验证就地上锁 */
async function lookBoss(db: Db, bridge: BrowserBridge, tabId: string): Promise<BossLook> {
  const st = await bossState(bridge, tabId);
  const ps = await pageState(bridge, tabId);
  // 先认登录：BOSS 的登录弹层里有「验证码登录」，按风控关键字认会被当成验证、锁上整个平台
  // 安全校验页的地址也在 /passport/ 底下，交给 bossPageRisk 认；没认出岗位、看得见「登录/注册」的也是要登录
  if (ps.loginWall || /\/web\/user\/|\/passport\/(?!zp\/security)/i.test(pathOf(st.url)) || (st.login && !st.root)) {
    return { kind: 'login', url: st.url };
  }
  const risk = bossPageRisk(st);
  if (risk.blocked) {
    trip(db, 'boss', risk.lock ?? 'captcha', risk.reason ?? '自动投递时出现验证');
    return { kind: 'risk' };
  }
  if (!st.root) return { kind: 'wait' };
  const items = await listClickables(bridge, tabId);
  const chats = items.filter((c) => !c.dialog && intentVeto(c, 'chat') === null);
  if (chats.length) return { kind: 'ready', chats };
  // 没登录时「立即沟通」是一条去登录页的链接（intentVeto 不放）：那是要登录，不是没有按钮
  if (items.some((c) => /^(立即沟通|立即开聊|开始沟通)$/.test(squash(c.text)) && /login|passport/i.test(c.href ?? ''))) {
    return { kind: 'login', url: st.url };
  }
  if (items.some((c) => squash(c.text) === '继续沟通')) return { kind: 'chatted' };
  return { kind: 'none' };
}

/**
 * 点「立即沟通」→ 看结果。结果都拿点之前那一份比：页面上本来就有的字不算。
 * 「已向 BOSS 发送消息」这一类、或者按钮变成了「继续沟通」，才算发出去了，当场记投递；
 * 跳进了聊天页却没看到发送提示，记「未确认」—— 你在 BOSS 上关了招呼语时，进聊天页什么都没发出去。
 * 返回 login / risk 时这一下没发出去，由调用方决定整轮停下还是只停这一行
 */
async function greet(db: Db, run: Run, it: Item, deps: AutoApplyDeps, gesture: string): Promise<'login' | 'risk' | null> {
  const { bridge } = deps;
  const sleep = deps.sleep ?? realSleep;
  const tab = it.tabId!;
  const hold = bossHold(db, run);
  if (hold) { it.status = 'skipped'; it.why = hold; return null; }
  const look = await lookBoss(db, bridge, tab);
  if (look.kind === 'login' || look.kind === 'risk') { it.status = 'opening'; return look.kind; }
  if (look.kind === 'chatted') { it.status = 'skipped'; it.why = BOSS_CHATTED; return null; }
  if (look.kind !== 'ready') { it.status = 'review'; it.why = '页面上没有「立即沟通」，请在页面上操作'; return null; }

  const before = await bossState(bridge, tab);
  const hadChatted = (await listClickables(bridge, tab)).some((c) => squash(c.text) === '继续沟通');
  // 你确认过的那一句。null 是只点「立即沟通」的旧路（发 BOSS 上设的招呼语），确认时总会给，留着防半路的旧状态
  const own = it.greetingText;
  const tabsBefore = new Set((await bridge.tabs()).map((t) => t.tabId));
  const blocked = book(db, run, 'greet');
  if (blocked) { it.status = 'skipped'; it.why = blocked; return null; }

  it.status = 'submitting';
  let clicked = false;
  for (const c of look.chats) {
    try { await click(bridge, tab, c, 'chat'); clicked = true; break; } catch { /* 被盖住、页面在动：换下一颗 */ }
  }
  if (!clicked) { it.status = 'review'; it.why = '点不了「立即沟通」，请在页面上操作'; return null; }

  for (let i = 0; i < AUTO_APPLY_LIMITS.polls; i++) {
    await sleep(deps.settleMs ?? AUTO_APPLY_LIMITS.pollMs);
    const ps = await pageState(bridge, tab).catch(() => null);
    if (ps?.loginWall) { it.status = 'opening'; return 'login'; }
    const st = await bossState(bridge, tab).catch(() => null);
    if (!st) continue;
    const fresh = st.notes.filter((t) => !before.notes.includes(t));
    // 弹层的字连着按钮（「已向BOSS发送消息 留在此页继续沟通」）：只取说话的那一句
    const said = (re: RegExp): string | undefined => {
      const t = fresh.find((x) => re.test(x));
      return t?.split(/\s+/).find((seg) => re.test(seg)) ?? t;
    };
    const sent = said(BOSS_SENT);
    if (sent) {
      it.status = 'submitted';
      it.why = own ? BOSS_AUTO_GREETED : sent.slice(0, 60);
      it.applicationId = record(db, run, it, gesture);
      return null;
    }
    const limit = said(BOSS_LIMIT);
    if (limit) {
      run.bossHold = `BOSS 今天的沟通次数已用完（${limit.slice(0, 40)}）`;
      it.status = 'skipped';
      it.why = run.bossHold;
      return null;
    }
    const need = said(BOSS_NEED_RESUME);
    if (need) { it.status = 'review'; it.why = `BOSS 提示：${need.slice(0, 60)}`; return null; }
    // 聊天页里是聊天记录，不拿它去碰风控关键字（对方一句「需要验证一下」就会锁上整个平台）
    const chat = /\/web\/geek\/chat/i.test(pathOf(st.url)) ? tab : await newChatTab(bridge, tabsBefore);
    if (chat) {
      if (own) return chatSend(db, run, it, deps, chat, gesture);
      it.status = 'unconfirmed';
      it.why = `已进入 BOSS 聊天页，未看到发送提示。${checkThen(it).replace('页面上', '聊天页')}`;
      return null;
    }
    const risk = bossPageRisk(st);
    if (risk.blocked) {
      trip(db, 'boss', risk.lock ?? 'captcha', risk.reason ?? '自动投递时出现验证');
      it.status = 'unconfirmed';
      it.why = `点击后出现了验证，不确定是否已发出。${checkThen(it)}`;
      return 'risk';
    }
    const cont = hadChatted ? undefined : (await listClickables(bridge, tab)).find((c) => squash(c.text) === '继续沟通');
    if (cont) {
      if (own) {
        // 关了自动招呼语时，点完多半只是按钮变成「继续沟通」、什么都没发。它指向聊天页就照着地址开（和人在地址栏里敲一样，先记账）
        const href = cont.href ?? '';
        if (!/\/web\/geek\/chat/i.test(href) || !onBoss(href)) return notSent(it, '已点「立即沟通」，没有进入聊天页。');
        const hold = book(db, run, 'view');
        if (hold) return notSent(it, `已点「立即沟通」，没有打开聊天页（${hold}）。`);
        const opened = await bridge.open(href, { background: false });
        return chatSend(db, run, it, deps, opened.tabId, gesture);
      }
      it.status = 'submitted';
      it.why = '已打招呼';
      it.applicationId = record(db, run, it, gesture);
      return null;
    }
  }
  if (own) return notSent(it, '已点「立即沟通」，没有进入聊天页。');
  it.status = 'unconfirmed';
  it.why = `已点击「立即沟通」，未看到发送提示。${checkThen(it)}`;
  return null;
}

/** 点完「立即沟通」开出来的新标签页里，有没有聊天页 */
async function newChatTab(bridge: BrowserBridge, before: Set<string>): Promise<string | null> {
  const t = (await bridge.tabs()).find((x) => !before.has(x.tabId) && /\/web\/geek\/chat/i.test(pathOf(x.url)) && onBoss(x.url));
  return t?.tabId ?? null;
}

/** 招呼语没发出去：说清卡在哪，留给你在聊天页里发 */
function notSent(it: Item, why: string): null {
  it.status = 'unconfirmed';
  it.why = `${why}招呼语没有发，请在聊天页里发送，${it.resume ? '发出后点「记录投递」' : '发出后到「投递进度」中记录投递'}。`;
  return null;
}

/** 聊天页顶上那一条说的是不是这个岗位：公司名或岗位名（去掉「【27届可转正！】」这类标语）对得上一个 */
function talksAbout(header: string, it: Item): boolean {
  const h = squash(header);
  if (!h) return false;
  const company = squash(it.company);
  const title = squash(it.title.replace(/【[^】]*】|\[[^\]]*\]/g, ''));
  return (company.length >= 2 && h.includes(company)) || (title.length >= 2 && h.includes(title.slice(0, 8)));
}

function greetingOrigin(it: Item): string {
  const g = it.greeting;
  if (!g || g.text.trim() !== it.greetingText) return '你改过的招呼语';
  return g.source === 'model' ? '按岗位写的招呼语，你确认过' : '模板拼的招呼语，你确认过';
}

interface ChatPage { url: string; root: boolean; empty: boolean; input: boolean; inputText: string; header: string; mine: string[] }

async function chatPage(bridge: BrowserBridge, tab: string): Promise<ChatPage> {
  const r = (await bridge.exec(tab, BOSS_CHAT_PAGE_JS).catch(() => null)) as Partial<ChatPage> | null;
  return {
    url: r?.url ?? '', root: Boolean(r?.root), empty: Boolean(r?.empty), input: Boolean(r?.input), inputText: r?.inputText ?? '',
    header: r?.header ?? '', mine: Array.isArray(r?.mine) ? r!.mine : [],
  };
}

export interface ChatWriteCheck {
  url: string;
  /** 认出了聊天页的对话区 / 对话区还是「没选中对话」那一屏 —— 选择器对不上真实页面时，先看这两项卡在哪一步 */
  root: boolean;
  empty: boolean;
  input: boolean;
  /** 对话顶上那一条（核对是哪个岗位的对话靠它） */
  header: string;
  /** 这个对话里你自己发过几条 */
  mine: number;
  wrote: boolean;
  readBack: string;
  /** 页面上有没有一颗过得了 intentVeto(…, 'send') 的「发送」—— 只看，不点 */
  send: boolean;
  /** 写完擦掉了：输入框读回来是空的 */
  cleared: boolean;
  error: string | null;
}

/**
 * 自检用（`--greet-check`，2026-10-13）：在你点开的一个已有对话里，把一句话写进输入框、读回来、再擦掉。
 * 不点「发送」—— 聊天页的结构没对过真实页面，这是「写得进去、找得到发送」唯一能不发出东西就验到的办法
 */
export async function chatWriteCheck(bridge: BrowserBridge, tab: string, text: string): Promise<ChatWriteCheck> {
  const st = await chatPage(bridge, tab);
  const out: ChatWriteCheck = {
    url: st.url, root: st.root, empty: st.empty, input: st.input, header: st.header, mine: st.mine.length, wrote: false, readBack: '', send: false, cleared: false, error: null,
  };
  if (!st.input) { out.error = '没有找到输入框'; return out; }
  if (st.inputText) { out.error = '输入框里已经有字，不动它'; return out; }
  const w = (await bridge.exec(tab, bossChatWriteJs(text))) as { ok?: boolean; value?: string; error?: string } | null;
  out.wrote = Boolean(w?.ok);
  out.readBack = w?.value ?? '';
  if (w?.error) out.error = w.error;
  out.send = (await listClickables(bridge, tab)).some((c) => !c.dialog && intentVeto(c, 'send') === null);
  const c = (await bridge.exec(tab, bossChatWriteJs(''))) as { ok?: boolean } | null;
  out.cleared = Boolean(c?.ok) && !(await chatPage(bridge, tab)).inputText;
  return out;
}

/**
 * 聊天页上发你确认过的那一句（2026-10-13 用户：「App 按岗位写一句」，关掉 BOSS 的自动招呼语，按模式选谁按「发送」）。
 *
 * 写之前三道：输入框在、开着的对话对得上这个岗位（写进别人的对话就是发错了人）、这个对话里你还没发过东西
 * （有一条就是 BOSS 替你发了自动招呼语 —— 这一句不再叠着发）。写进去之后读回来核对。
 * 审核后提交：写进去就停，由你在页面上按「发送」、再点「记录投递」；直接提交：点「发送」（`intent: 'send'`，只认这两个字），
 * 聊天记录里出现这一句才记投递，没出现记「未确认」、不点第二次
 */
async function chatSend(db: Db, run: Run, it: Item, deps: AutoApplyDeps, tab: string, gesture: string): Promise<null> {
  const { bridge } = deps;
  const sleep = deps.sleep ?? realSleep;
  const text = it.greetingText!;
  it.tabId = tab;
  let st = await chatPage(bridge, tab);
  for (let i = 0; i < AUTO_APPLY_LIMITS.polls && !st.input; i++) {
    await sleep(deps.settleMs ?? AUTO_APPLY_LIMITS.pollMs);
    st = await chatPage(bridge, tab);
  }
  if (!st.input) return notSent(it, '聊天页上没有找到输入框。');
  if (!talksAbout(st.header, it)) return notSent(it, '聊天页上开着的对话对不上这个岗位。');
  if (st.mine.length) {
    it.status = 'submitted';
    it.why = BOSS_AUTO_GREETED;
    it.applicationId = record(db, run, it, gesture);
    return null;
  }
  const w = (await bridge.exec(tab, bossChatWriteJs(text))) as { ok?: boolean; error?: string } | null;
  if (!w?.ok) return notSent(it, `招呼语没有写进输入框（${w?.error ?? '读回的字对不上'}）。`);
  it.wrote = true;
  const after = it.resume ? '发出后点「记录投递」' : '发出后到「投递进度」中记录投递';
  if (run.mode !== 'direct') {
    it.status = 'unconfirmed';
    it.why = `招呼语已写进聊天框。请在页面上按「发送」，${after}。`;
    return null;
  }
  const btn = (await listClickables(bridge, tab)).find((c) => !c.dialog && intentVeto(c, 'send') === null);
  let clicked = false;
  if (btn) { try { await click(bridge, tab, btn, 'send'); clicked = true; } catch { /* 被盖住：留给你按 */ } }
  if (!clicked) {
    it.status = 'unconfirmed';
    it.why = `招呼语已写进聊天框，没能点「发送」。请在页面上按「发送」，${after}。`;
    return null;
  }
  const key = squash(text).slice(0, 24);
  for (let i = 0; i < AUTO_APPLY_LIMITS.polls; i++) {
    await sleep(deps.settleMs ?? AUTO_APPLY_LIMITS.pollMs);
    st = await chatPage(bridge, tab);
    if (st.mine.some((m) => squash(m).includes(key))) {
      it.status = 'submitted';
      it.why = '已发送招呼语';
      it.applicationId = record(db, run, it, gesture);
      return null;
    }
  }
  it.status = 'unconfirmed';
  it.why = `已点「发送」，聊天记录里没有看到这句。${checkThen(it).replace('页面上', '聊天页')}`;
  return null;
}
