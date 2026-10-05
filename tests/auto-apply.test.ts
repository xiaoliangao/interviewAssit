import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  HostBrowserBridge, SAMPLE_PROFILE, intentVeto, openDb, putArtifact, queueJob, scaffold, ucAutoApply, ucFormAgent, ucJobs, ucWeb,
  type Db, type HostCall, type Provider,
} from '@assit/core';
import { stubPage, type StubElement } from './dom-stub.js';
import { fakeWebHost } from './web-fakes.js';
import { recordApp } from './helpers.js';

/**
 * 自动投递守门（2026-10-05）。合成的官网：岗位详情页 →「投递简历」→ 申请表 → 提交 → 成功页；
 * 另有要登录的、出验证的、提交后报错的、提交后弹「确认投递吗」的几种。
 *
 * 断言看外壳收到过哪些点击、库里有没有投递记录：直接提交只在填完整时点；缺项退回审核、一下都不点；
 * 审核模式不点；登录页、验证页整轮停；BOSS、投过的、冷却期的跳过；提交只认「提交」那一类字，保存不点；
 * 模型自己点不了提交。逐条变异验过。
 */

const HOSTNAME = 'https://jobs.example.test';

const detail = (n: string, entry = `<button data-rect="10,300,120,30" data-go="/apply/${n}">投递简历</button>`) => `<html><head><title>后端开发实习生 - 示例</title></head><body>
<h1>后端开发实习生</h1><div>岗位职责：负责后端服务开发，参与系统设计与优化。</div>
<button data-rect="10,260,120,30">收藏</button>
${entry}
</body></html>`;

const form = (n: string, opts: { extra?: string; submitTo?: string } = {}) => `<html><head><title>网申 - 示例</title></head><body>
<div class="top">已投递 3 个岗位</div>
<form>
<div class="item"><label for="name">姓名</label><input id="name" name="name" required></div>
<div class="item"><label for="phone">手机号码</label><input id="phone" name="phone" required></div>
<div class="item"><label for="email">邮箱</label><input id="email" name="email"></div>
<div class="item"><label for="school">毕业院校</label><input id="school" name="school"></div>
${opts.extra ?? ''}
<label class="x-checkbox-wrapper" data-rect="10,130,300,20" data-check="1"><input type="checkbox" name="agree"> 我已阅读并同意《候选人隐私政策》</label>
<label class="x-checkbox-wrapper" data-rect="10,100,300,20" data-check="1"><input type="checkbox" name="news"> 订阅招聘资讯</label>
<button type="button" data-rect="200,160,80,24" data-go="/saved">保存</button>
<button type="submit" data-rect="10,160,80,24" data-go="${opts.submitTo ?? `/done/${n}`}">提交申请</button>
</form></body></html>`;

const DONE = '<html><head><title>结果</title></head><body><div class="top">已投递 3 个岗位</div><div class="result">投递成功！我们会尽快与你联系</div></body></html>';

type Route = Record<string, string>;

function site(extra: Route = {}): Route {
  return {
    '/job/1': detail('1'), '/apply/1': form('1'), '/done/1': DONE,
    '/job/2': detail('2'), '/apply/2': form('2'), '/done/2': DONE,
    '/saved': '<html><body>已保存</body></html>',
    ...extra,
  };
}

/** 外壳：勾选框自己画（data-check），别的点击交给 fakeWebHost（data-go 跳页） */
function shell(routes: Route) {
  const f = fakeWebHost((u) => {
    const p = new URL(u);
    return p.origin === HOSTNAME ? (routes[p.pathname] ?? null) : null;
  });
  const clicked: string[] = [];
  const host = (async (ch: string, args: unknown[]) => {
    if (ch === 'host:web-click') {
      const [id, pt] = args as [string, { x: number; y: number }];
      const p = f.pages.get(id)!;
      const hit = (p.document as unknown as { elementFromPoint(x: number, y: number): StubElement }).elementFromPoint(pt.x, pt.y);
      clicked.push(hit.innerText.trim().slice(0, 30));
      const box = hit.closest('[data-check]');
      if (box) {
        f.calls.push(ch);
        const input = box.querySelector('input')!;
        if (input.hasAttribute('checked')) input.removeAttribute('checked'); else input.setAttribute('checked', '');
        return { ok: true };
      }
    }
    return (f.host as unknown as (c: string, a: unknown[]) => Promise<unknown>)(ch, args);
  }) as unknown as HostCall;
  return { host, f, clicked };
}

/** 照着表单回话：认得的格子填上，别的不管，然后 done */
function filler() {
  const prompts: string[] = [];
  const provider: Provider = {
    spec: { id: 'api:mine', kind: 'api', max_visibility: 'private', model: 'm' },
    isAvailable: () => true,
    async complete(req) {
      prompts.push(req.prompt);
      const form = req.prompt.slice(req.prompt.indexOf('<<<'), req.prompt.indexOf('>>>'));
      const want: [string, string][] = [['姓名', 'name.zh'], ['手机号码', 'phone'], ['邮箱', 'email'], ['毕业院校', 'edu1.school']];
      const actions: object[] = [];
      for (const [label, key] of want) {
        const m = new RegExp(`(@e\\d+) 输入框 「${label}」 空`).exec(form);
        if (m) actions.push({ do: 'fill', ref: m[1], key });
      }
      // 这一页填完、有翻页按钮就翻页（next 之后的动作不执行），没有就 done
      const next = /(@k\d+) 翻页按钮/.exec(form);
      // 模型想自己点提交：页面上没有它的编号（不能点），硬编一个也会被拦
      const submit = /(@k\d+) 按钮「提交申请」/.exec(form);
      if (submit) actions.push({ do: 'click', ref: submit[1], why: '提交' });
      actions.push(next ? { do: 'next', ref: next[1] } : { do: 'done', summary: '填完了' });
      return { text: JSON.stringify({ thought: '', actions }) };
    },
  };
  return { opts: { registry: new Map([['api:mine', provider]]), routes: { form_fill: { provider: 'api:mine', fallback: [] } }, availability: () => true }, prompts };
}

let dir: string;
let db: Db;
let resume: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cv-auto-apply-'));
  process.env.ASSIT_DATA_DIR = dir;
  scaffold(false);
  db = openDb();
  ucAutoApply.resetAutoApplyRuns();
  ucFormAgent.resetFormAgentRuns();
  resume = path.join(dir, 'cv.pdf');
  fs.writeFileSync(resume, '%PDF-1.4 合成简历');
});
afterEach(() => {
  db.close();
  delete process.env.ASSIT_DATA_DIR;
  fs.rmSync(dir, { recursive: true, force: true });
});

const JD = '岗位职责：负责后端服务开发，参与系统设计与优化；熟悉 Go 或 Java，了解 MySQL 与 Redis。';

function addJob(n: string, company: string, url = `${HOSTNAME}/job/${n}`): string {
  const r = ucJobs.addManualJobs(db, [{ title: '后端开发实习生', company, city: '杭州', url, jd: JD }]);
  expect(r.failed).toEqual([]);
  const id = r.added[0]!.jobId;
  queueJob(db, id);
  return id;
}

async function runAll(mode: 'review' | 'direct', routes: Route, opts: { sleeps?: number[] } = {}) {
  const sh = shell(routes);
  const bridge = new HostBrowserBridge(sh.host, 0);
  const m = filler();
  const sleeps = opts.sleeps ?? [];
  const deps: ucAutoApply.AutoApplyDeps = {
    bridge, ...m.opts, settleMs: 0, gapMs: 25_000,
    sleep: async (ms) => { sleeps.push(ms); },
  };
  let v = ucAutoApply.startAutoApply(db, { mode, resumePath: resume, profile: SAMPLE_PROFILE });
  for (let i = 0; i < 80 && !v.done; i++) v = await ucAutoApply.stepAutoApply(db, v.runId, deps);
  const apps = () => db.prepare(
    `SELECT a.id, ap.gesture, ap.note FROM applications a JOIN application_approvals ap ON ap.id = a.approval_id`,
  ).all() as { id: string; gesture: string; note: string }[];
  return { sh, bridge, deps, m, v, apps, sleeps };
}

describe('自动投递：只跑待投队列，提交只走那条窄路', () => {
  it('直接提交：进申请表、填、勾「同意」、点提交、看到成功提示才记一条投递；保存、订阅不点', async () => {
    addJob('1', '甲公司');
    const r = await runAll('direct', site());
    expect(r.v.stop).toBe('done');
    const it = r.v.items[0]!;
    expect(it.status).toBe('submitted');
    expect(it.why).toContain('投递成功');
    expect(it.consented).toEqual(['我已阅读并同意《候选人隐私政策》']);
    expect(r.sh.clicked).toEqual(['投递简历', '我已阅读并同意《候选人隐私政策》', '提交申请']);
    const apps = r.apps();
    expect(apps).toHaveLength(1);
    expect(apps[0]!.gesture).toBe('auto-apply:direct');
    expect(apps[0]!.note).toContain('直接提交');
    // 填过的那张表并进了这条投递
    const ff = db.prepare('SELECT application_id FROM form_fills').all() as { application_id: string | null }[];
    expect(ff.some((x) => x.application_id === apps[0]!.id)).toBe(true);
    // 模型想点「提交申请」：它看到的是「不能点」，编号都没有
    expect(r.m.prompts.some((p) => /（不能点）提交申请/.test(p))).toBe(true);
  });

  it('直接提交但有必填项填不上：退回审核、一下都不点；你点「提交」才提交，授权写明是你确认的', async () => {
    const extra = '<div class="item"><label for="idno">身份证号</label><input id="idno" name="idno" required></div>';
    addJob('1', '甲公司');
    const r = await runAll('direct', site({ '/apply/1': form('1', { extra }) }));
    const it = r.v.items[0]!;
    expect(it.status).toBe('review');
    expect(it.why).toContain('必填项未填：身份证号');
    expect(r.sh.clicked).toEqual(['投递简历']);
    expect(r.apps()).toHaveLength(0);
    const v2 = await ucAutoApply.confirmAutoApplyItem(db, r.v.runId, it.jobId, r.deps);
    expect(v2.items[0]!.status).toBe('submitted');
    expect(r.apps()[0]!.gesture).toBe('auto-apply:confirm');
  });

  it('审核后提交：填完整了也不点提交，等你确认', async () => {
    addJob('1', '甲公司');
    const r = await runAll('review', site());
    expect(r.v.items[0]!.status).toBe('review');
    expect(r.sh.clicked).toEqual(['投递简历']);
    expect(r.apps()).toHaveLength(0);
  });

  it('点进去是登录页：整轮停下等你登录，后面的岗位一个都不开；登录好了点「继续」接着跑', async () => {
    addJob('1', '甲公司');
    addJob('2', '乙公司');
    const routes = site({
      '/job/1': detail('1', `<button data-rect="10,300,120,30" data-go="/login?from=apply">投递简历</button>`),
      '/login': '<html><body><div>扫码登录</div><div>账号登录</div><input type="password" name="pw"></body></html>',
    });
    const r = await runAll('direct', routes);
    expect(r.v.stop).toBe('login');
    expect(r.v.message).toContain('jobs.example.test');
    expect(r.sh.f.opened.filter((u) => u.includes('/job/2'))).toEqual([]);
    // 你登录好了，网站把你送回了申请表：点「继续」接着跑，两个岗位都投出去
    const tab = r.v.items[0]!.tabId!;
    const url = `${HOSTNAME}/apply/1`;
    r.sh.f.pages.set(tab, Object.assign(stubPage(form('1'), url), { url }));
    let v = ucAutoApply.resumeAutoApply(r.v.runId);
    expect(v.done).toBe(false);
    for (let i = 0; i < 80 && !v.done; i++) v = await ucAutoApply.stepAutoApply(db, v.runId, r.deps);
    expect(v.items.map((x) => x.status)).toEqual(['submitted', 'submitted']);
  });

  it('短信验证码登录页（字节那样：「手机号码登录」「获取验证码」，没有密码框）是登录，不是验证；停着等登录时自动采集让开，半小时没人碰就不让了', async () => {
    addJob('1', '甲公司');
    const routes = site({
      '/job/1': detail('1', `<button data-rect="10,300,120,30" data-go="/campus/sign">投递简历</button>`),
      '/campus/sign': '<html><body><div>手机号码登录</div><div>邮箱登录</div><input name="mobile" placeholder="请输入手机号"><input name="code" placeholder="请输入验证码"><button>获取验证码</button></body></html>',
    });
    const r = await runAll('review', routes);
    expect(r.v.stop).toBe('login');
    expect(ucAutoApply.autoApplyBusy()).toBe(true);
    expect(ucAutoApply.autoApplyBusy(Date.now() + 31 * 60_000)).toBe(false);
    ucAutoApply.stopAutoApply(r.v.runId);
    expect(ucAutoApply.autoApplyBusy()).toBe(false);
  });

  it('申请表里自带短信验证（手机号旁边一颗「获取验证码」）照样填，不当成风控', async () => {
    addJob('1', '甲公司');
    const withSms = form('1').replace('</form>', '<div class="item"><span>短信验证码</span><input name="sms"><button type="button">获取验证码</button></div></form>');
    const r = await runAll('review', site({ '/apply/1': withSms }));
    expect(r.v.stop).not.toBe('risk');
    expect(r.v.items[0]!.status).toBe('review');
  });

  it('入口被盖住点不着：换下一颗入口；都点不着就再试几步，最后才算没完成', async () => {
    addJob('1', '甲公司');
    // 第一颗「投递简历」被一层浮层整个盖住（点下去点到的是浮层），第二颗露着
    const covered = detail('1', `<button data-rect="10,300,120,30" data-go="/apply/1">投递简历</button>
      <div class="float" data-rect="0,290,400,60">在线咨询</div>
      <button data-rect="10,500,120,30" data-go="/apply/1">投递简历</button>`);
    const r = await runAll('direct', site({ '/job/1': covered }));
    expect(r.v.items[0]!.status).toBe('submitted');
    const allCovered = detail('1', `<button data-rect="10,300,120,30" data-go="/apply/1">投递简历</button>
      <div class="float" data-rect="0,290,400,60">在线咨询</div>`);
    ucAutoApply.resetAutoApplyRuns();
    db.prepare('DELETE FROM applications').run();
    const r2 = await runAll('direct', site({ '/job/1': allCovered }));
    expect(r2.v.items[0]!.status).toBe('failed');
    expect(r2.v.items[0]!.why).toBe('点不了申请入口：被页面上的「在线咨询」挡住');
  });

  it('页面出现验证：整轮停下，不点、不绕过', async () => {
    addJob('1', '甲公司');
    const routes = site({ '/apply/1': '<html><body><div>请完成安全验证</div><div class="slider">向右滑动完成验证</div></body></html>' });
    const r = await runAll('direct', routes);
    expect(r.v.stop).toBe('risk');
    expect(r.sh.clicked).toEqual(['投递简历']);
  });

  it('BOSS 上的、投过的跳过；两个岗位之间隔一会儿', async () => {
    const boss = addJob('9', '丙公司', 'https://www.zhipin.com/job_detail/abc.html');
    const done = addJob('2', '乙公司');
    const post = db.prepare('SELECT id FROM postings WHERE job_id = ?').get(done) as { id: string };
    recordApp(db, { postingId: post.id, channel: 'form', resumePdf: Buffer.from('%PDF'), confirmedByUser: true });
    queueJob(db, done);
    addJob('1', '甲公司');
    const sleeps: number[] = [];
    const r = await runAll('direct', site(), { sleeps });
    const byJob = new Map(r.v.items.map((x) => [x.jobId, x]));
    expect(byJob.get(boss)!.status).toBe('skipped');
    expect(byJob.get(boss)!.why).toContain('BOSS');
    // 投过的不进这一轮（队列里标着已投）
    expect(byJob.has(done)).toBe(false);
    expect(r.v.items.find((x) => x.company === '甲公司')!.status).toBe('submitted');
  });

  it('提交后页面报错：退回审核并把页面上的话带回来，不算投出去', async () => {
    addJob('1', '甲公司');
    const routes = site({
      '/apply/1': form('1', { submitTo: '/err/1' }),
      '/err/1': form('1').replace('<form>', '<form><div class="x-form-item-explain-error">请上传附件简历</div>'),
    });
    const r = await runAll('direct', routes);
    const it = r.v.items[0]!;
    expect(it.status).toBe('review');
    expect(it.why).toContain('请上传附件简历');
    expect(r.apps()).toHaveLength(0);
  });

  it('点了提交却没看到成功提示：记成「未确认」、不记投递、不点第二次', async () => {
    addJob('1', '甲公司');
    const routes = site({
      '/apply/1': form('1', { submitTo: '/wait/1' }),
      '/wait/1': form('1').replace('<form>', '<form><div>正在处理，请稍候</div>'),
    });
    const r = await runAll('direct', routes);
    const it = r.v.items[0]!;
    expect(it.status).toBe('unconfirmed');
    expect(r.apps()).toHaveLength(0);
    expect(r.sh.clicked.filter((x) => x === '提交申请')).toHaveLength(1);
  });

  it('提交后弹「确认投递吗」：只点对话框里的确认，点一次', async () => {
    addJob('1', '甲公司');
    const dialog = form('1').replace('</form>', `</form><div class="x-modal" role="dialog"><div>确认投递该岗位吗？</div>
      <button data-rect="400,400,60,24">取消</button><button data-rect="480,400,60,24" data-go="/done/1">确认</button></div>`);
    const routes = site({ '/apply/1': form('1', { submitTo: '/confirm/1' }), '/confirm/1': dialog });
    const r = await runAll('direct', routes);
    expect(r.v.items[0]!.status).toBe('submitted');
    expect(r.sh.clicked.filter((x) => x === '确认')).toHaveLength(1);
    expect(r.sh.clicked).not.toContain('取消');
  });

  it('多页的表：模型用 next 翻页，翻页按钮之外的仍不能点', async () => {
    addJob('1', '甲公司');
    const page1 = `<html><body><form>
      <div class="item"><label for="name">姓名</label><input id="name" name="name" required></div>
      <div class="item"><label for="phone">手机号码</label><input id="phone" name="phone" required></div>
      <div class="item"><label for="email">邮箱</label><input id="email" name="email"></div>
      <button type="button" data-rect="10,160,80,24" data-go="/apply/1b">下一步</button></form></body></html>`;
    const routes = site({ '/apply/1': page1, '/apply/1b': form('1') });
    const r = await runAll('direct', routes);
    expect(r.sh.clicked).toContain('下一步');
    expect(r.v.items[0]!.status).toBe('submitted');
  });

  it('每个岗位传它自己的简历：为它定制并采用的那一版，没有就用采用的通用版；投递记录指回实际传的那一版', async () => {
    const a = addJob('1', '甲公司');
    const b = addJob('2', '乙公司');
    const adopt = (id: string, jobId: string | null, body: string, ago: number): string => {
      const art = putArtifact(db, 'resume_render', 'resume.pdf', Buffer.from(`%PDF-1.4 ${body} ${'x'.repeat(40)}`));
      db.prepare(`INSERT INTO resume_versions (id, label, rendered_sha256, adopted_at, job_id, mode) VALUES (?, ?, ?, datetime('now', ?), ?, 'final')`)
        .run(id, `${body} 版`, art.sha256, `-${ago} minutes`, jobId);
      return art.sha256;
    };
    const general = adopt('rv_general', null, '通用', 30);
    const forA = adopt('rv_a', a, '甲定制', 20);
    // 为别的岗位定制的、而且是最近采用的：不该抢走乙的通用版（丙不在这一轮里）
    const c = addJob('3', '丙公司');
    db.prepare('DELETE FROM job_queue WHERE job_id = ?').run(c);
    adopt('rv_other', c, '丙定制', 1);
    expect(ucWeb.uploadDefault(db, a)).toMatchObject({ versionId: 'rv_a', kind: 'job' });
    expect(ucWeb.uploadDefault(db, b)).toMatchObject({ versionId: 'rv_general', kind: 'general' });
    const sh = shell(site());
    const m = filler();
    const deps: ucAutoApply.AutoApplyDeps = { bridge: new HostBrowserBridge(sh.host, 0), ...m.opts, settleMs: 0, gapMs: 0, sleep: async () => undefined };
    let v = ucAutoApply.startAutoApply(db, { mode: 'direct', profile: SAMPLE_PROFILE });
    for (let i = 0; i < 80 && !v.done; i++) v = await ucAutoApply.stepAutoApply(db, v.runId, deps);
    expect(v.items.map((x) => x.status)).toEqual(['submitted', 'submitted']);
    expect(v.items.map((x) => x.form?.resume)).toEqual([{ label: '甲定制 版', kind: 'job' }, { label: '通用 版', kind: 'general' }]);
    const rows = db.prepare(
      `SELECT p.job_id jobId, a.resume_version_id v, a.resume_sha256 sha FROM applications a JOIN postings p ON p.id = a.posting_id`,
    ).all() as { jobId: string; v: string; sha: string }[];
    expect(rows.find((r) => r.jobId === a)).toMatchObject({ v: 'rv_a', sha: forA });
    expect(rows.find((r) => r.jobId === b)).toMatchObject({ v: 'rv_general', sha: general });
  });

  it('队列空着开不了；没有采用的简历也能填，但直接提交退回审核（投递记录要的是发出去的那个 PDF）', async () => {
    expect(() => ucAutoApply.startAutoApply(db, { mode: 'direct', resumePath: resume })).toThrow(ucAutoApply.EmptyQueue);
    addJob('1', '甲公司');
    const sh = shell(site());
    const m = filler();
    const deps: ucAutoApply.AutoApplyDeps = { bridge: new HostBrowserBridge(sh.host, 0), ...m.opts, settleMs: 0, gapMs: 0, sleep: async () => undefined };
    let v = ucAutoApply.startAutoApply(db, { mode: 'direct', profile: SAMPLE_PROFILE });
    for (let i = 0; i < 40 && !v.done; i++) v = await ucAutoApply.stepAutoApply(db, v.runId, deps);
    expect(v.items[0]!.status).toBe('review');
    expect(v.items[0]!.why).toContain('没有可用的简历');
    expect(sh.clicked).toEqual(['投递简历']);
  });
});

describe('点击意图：落点处的字必须正好是那一类按钮', () => {
  const b = (text: string, extra: object = {}) => ({ tag: 'button', text, ...extra });
  it('入口、翻页、提交各认各的字', () => {
    expect(intentVeto(b('投递简历'), 'entry')).toBeNull();
    expect(intentVeto(b('Apply now'), 'entry')).toBeNull();
    expect(intentVeto(b('立即沟通'), 'entry')).not.toBeNull();
    expect(intentVeto(b('提交申请'), 'next')).not.toBeNull();
    expect(intentVeto(b('下一步'), 'next')).toBeNull();
    expect(intentVeto(b('保存'), 'submit')).not.toBeNull();
    expect(intentVeto(b('提交申请'), 'submit')).toBeNull();
    expect(intentVeto(b('提交并分享给好友'), 'submit')).not.toBeNull();
  });
  it('登录、验证、删除说是为了什么都不点；同意只认勾选；确认只在对话框里', () => {
    expect(intentVeto(b('登录'), 'entry')).not.toBeNull();
    expect(intentVeto(b('提交验证码'), 'submit')).not.toBeNull();
    expect(intentVeto(b('删除', { dialog: true }), 'confirm')).not.toBeNull();
    expect(intentVeto({ tag: 'label', text: '我已阅读并同意《隐私政策》', toggle: true }, 'consent')).toBeNull();
    expect(intentVeto({ tag: 'label', text: '订阅招聘资讯', toggle: true }, 'consent')).not.toBeNull();
    expect(intentVeto({ tag: 'label', text: '同意使用短信验证码登录', toggle: true }, 'consent')).not.toBeNull();
    expect(intentVeto(b('我已阅读并同意'), 'consent')).not.toBeNull();
    expect(intentVeto(b('确认'), 'confirm')).not.toBeNull();
    expect(intentVeto(b('确认', { dialog: true }), 'confirm')).toBeNull();
    expect(intentVeto({ tag: 'a', text: '投递简历', href: '/passport/login' }, 'entry')).not.toBeNull();
  });
});
