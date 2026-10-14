import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  HostBrowserBridge, SAMPLE_PROFILE, actionsToday, applicationSnapshot, clickVeto, effectiveLock, intentVeto, openDb, putArtifact, queueJob,
  scaffold, trip, ucAutoApply, ucFormAgent, ucJobs, ucWeb,
  type Db, type HostCall, type Provider,
} from '@assit/core';
import { stubPage, type StubElement } from './dom-stub.js';
import { BOSS_LOGGED_OUT_HTML, BOSS_RISK_HTML, bossDetailHtml, fakeWebHost } from './web-fakes.js';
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
  // 合成官网按路径认；BOSS 按整个地址认（同一张岗位页点完之后换成另一份内容，靠查询串区分）
  const f = fakeWebHost((u) => {
    const p = new URL(u);
    return p.origin === HOSTNAME ? (routes[p.pathname] ?? null) : (routes[u] ?? routes[`${p.origin}${p.pathname}`] ?? null);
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

  it('直接提交但有必填项填不上：退回审核、只勾了「同意」不点提交；你点「提交」才提交，授权写明是你确认的', async () => {
    const extra = '<div class="item"><label for="idno">身份证号</label><input id="idno" name="idno" required></div>';
    addJob('1', '甲公司');
    const r = await runAll('direct', site({ '/apply/1': form('1', { extra }) }));
    const it = r.v.items[0]!;
    expect(it.status).toBe('review');
    expect(it.why).toContain('必填项未填：身份证号');
    expect(r.sh.clicked).toEqual(['投递简历', '我已阅读并同意《候选人隐私政策》']);
    expect(r.apps()).toHaveLength(0);
    const v2 = await ucAutoApply.confirmAutoApplyItem(db, r.v.runId, it.jobId, r.deps);
    expect(v2.items[0]!.status).toBe('submitted');
    // 已经勾上的不再点一次（再点就是取消勾选）
    expect(r.sh.clicked).toEqual(['投递简历', '我已阅读并同意《候选人隐私政策》', '提交申请']);
    expect(v2.items[0]!.consented).toEqual(['我已阅读并同意《候选人隐私政策》']);
    expect(r.apps()[0]!.gesture).toBe('auto-apply:confirm');
  });

  it('没填完（模型回的不成格式）：退回审核，「同意」也不勾 —— 停下的那一页不一定是最后一页', async () => {
    addJob('1', '甲公司');
    const sh = shell(site());
    const bad: Provider = {
      spec: { id: 'api:mine', kind: 'api', max_visibility: 'private', model: 'm' },
      isAvailable: () => true,
      async complete() { return { text: '不是 JSON' }; },
    };
    const deps: ucAutoApply.AutoApplyDeps = {
      bridge: new HostBrowserBridge(sh.host, 0), settleMs: 0, gapMs: 25_000, sleep: async () => {},
      registry: new Map([['api:mine', bad]]), routes: { form_fill: { provider: 'api:mine', fallback: [] } }, availability: () => true,
    };
    let v = ucAutoApply.startAutoApply(db, { mode: 'review', resumePath: resume, profile: SAMPLE_PROFILE });
    for (let i = 0; i < 80 && !v.done; i++) v = await ucAutoApply.stepAutoApply(db, v.runId, deps);
    expect(v.items[0]!.status).toBe('review');
    expect(v.items[0]!.form?.stop).toBe('invalid');
    expect(v.items[0]!.consented).toEqual([]);
    expect(sh.clicked).toEqual(['投递简历']);
  });

  it('审核后提交：填完整了也不点提交，只把「同意」勾上，等你确认', async () => {
    addJob('1', '甲公司');
    const r = await runAll('review', site());
    expect(r.v.items[0]!.status).toBe('review');
    expect(r.v.items[0]!.consented).toEqual(['我已阅读并同意《候选人隐私政策》']);
    expect(r.sh.clicked).toEqual(['投递简历', '我已阅读并同意《候选人隐私政策》']);
    expect(r.apps()).toHaveLength(0);
    // 「已投递」只给点过之后没看到结果的那一种：待审核的还没提交，记不了
    ucAutoApply.markAutoApplySent(db, r.v.runId, r.v.items[0]!.jobId);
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

  it('BOSS 首次采集没确认的跳过（一页不开）、投过的跳过；两个岗位之间隔一会儿', async () => {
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
    expect(byJob.get(boss)!.why).toContain('BOSS 首次采集待确认');
    expect(r.sh.f.opened.filter((u) => u.includes('zhipin.com'))).toEqual([]);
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
    // 你在页面上看过、确实投出去了：按当时传的那一份记，授权写明是你看过之后确认的；只对「未确认」的有效
    expect(it.resumeLabel).toBe('cv.pdf');
    const v = ucAutoApply.markAutoApplySent(db, r.v.runId, it.jobId);
    expect(v.items[0]).toMatchObject({ status: 'submitted', why: '你确认已投递' });
    expect(r.apps()).toEqual([expect.objectContaining({ gesture: 'auto-apply:checked' })]);
    expect(r.apps()[0]!.note).toContain('你在页面上看过后确认');
    ucAutoApply.markAutoApplySent(db, r.v.runId, it.jobId);
    expect(r.apps()).toHaveLength(1);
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
    expect(sh.clicked).toEqual(['投递简历', '我已阅读并同意《候选人隐私政策》']);
  });
});

// ── BOSS ────────────────────────────────────────────────────────────────

const BOSS = 'https://www.zhipin.com/job_detail/b0ss1.html';
const BOSS2 = 'https://www.zhipin.com/job_detail/b0ss2.html';
/** 「已向 BOSS 发送消息」的弹层一开始就在文档里、藏着：只按看得见比，才认得出它是点完才弹出来的 */
const greetDialog = (shown: boolean): string => `<div class="dialog-wrap greet-dialog" ${shown ? 'data-rect="300,200,300,150"' : 'style="display:none"'}>
  <p>已向BOSS发送消息</p><a class="btn" href="javascript:;" data-rect="320,300,80,24">留在此页</a><a class="btn" href="javascript:;" data-rect="420,300,80,24">继续沟通</a></div>`;
const HIDDEN_GREET = greetDialog(false);
const SHOWN_GREET = greetDialog(true);

/** 合成的 BOSS 岗位页（正文里有「身份验证」：认出岗位结构时不拿正文碰风控关键字） */
const bossPage = (o: { chat?: string; swap?: string; extra?: string; href?: string } = {}): string => bossDetailHtml()
  .replace('<a class="btn btn-startchat" href="javascript:;">立即沟通</a>',
    `<a class="btn btn-startchat" href="${o.href ?? 'javascript:;'}" data-rect="10,300,120,30"${o.swap ? ` data-swap="${o.swap}"` : ''}>${o.chat ?? '立即沟通'}</a>`)
  .replace('</body>', `${o.extra ?? HIDDEN_GREET}</body>`);

function bossSite(url = BOSS, after: string = bossPage({ extra: SHOWN_GREET })): Route {
  return { [url]: bossPage({ swap: `${url}?after` }), [`${url}?after`]: after };
}

function bossApps() {
  return db.prepare(
    `SELECT a.channel, a.greeting_sha256 greeting, a.resume_version_id v, ap.gesture, ap.note
       FROM applications a JOIN application_approvals ap ON ap.id = a.approval_id`,
  ).all() as { channel: string; greeting: string | null; v: string | null; gesture: string; note: string }[];
}

const greets = (): number => actionsToday(db, 'boss', 'greet');

const CHAT = 'https://www.zhipin.com/web/geek/chat?id=b1';
const GREETING = '您好，我是示例大学计算机专业的硕士研究生，对这个岗位很感兴趣，希望能进一步沟通。';
/**
 * 合成的 BOSS 聊天页：对话顶上写着对方、公司、岗位，下面是聊天记录（item-myself 是你发的）、输入框和「发送」。
 * 对方的话里有「验证」：聊天页不拿聊天记录碰风控关键字
 */
const chatHtml = (o: { header?: string; mine?: string[]; input?: string; sendTo?: string } = {}): string => `<html><head><title>BOSS直聘</title></head><body>
<div class="chat-conversation">
<div class="top-info" data-rect="300,10,600,40">王女士 · ${o.header ?? '丙公司 · 后端开发实习生'}</div>
<div class="im-list">${(o.mine ?? []).map((m) => `<div class="message-item item-myself" data-rect="300,100,600,30">${m}</div>`).join('')}
<div class="message-item item-friend" data-rect="300,140,600,30">入职前需要验证一下学历</div></div>
${o.input ?? '<textarea class="chat-input" data-rect="300,600,500,80"></textarea>'}
<button class="btn-v2 btn-send" data-rect="820,640,60,30"${o.sendTo ? ` data-swap="${o.sendTo}"` : ''}>发送</button>
</div></body></html>`;

/** 岗位页的「立即沟通」点完跳进聊天页（关掉了 BOSS 的自动招呼语时就是这样）；聊天页上按「发送」，记录里出现这一句 */
function chatSite(chat: string = chatHtml({ sendTo: `${CHAT}&sent` })): Route {
  return {
    [BOSS]: bossPage().replace('data-rect="10,300,120,30"', `data-rect="10,300,120,30" data-go="${CHAT}"`),
    [CHAT]: chat,
    [`${CHAT}&sent`]: chatHtml({ mine: [GREETING] }),
  };
}

/** 跑完一轮，再把停在「待你确认」的 BOSS 岗位按侧栏里那一句（或给定的那一句）点「打招呼」 */
async function runBoss(mode: 'review' | 'direct', routes: Route, greeting?: string) {
  const r = await runAll(mode, routes);
  let v = r.v;
  for (const it of r.v.items) {
    if (it.channel === 'boss' && it.status === 'review') v = await ucAutoApply.confirmAutoApplyItem(db, r.v.runId, it.jobId, r.deps, greeting);
  }
  return { ...r, v };
}

const inputOf = (r: { sh: ReturnType<typeof shell> }, tab: string): string =>
  ((r.sh.f.pages.get(tab)!.document as unknown as { querySelector(s: string): { value: string } | null }).querySelector('.chat-input')?.value ?? '');

describe('自动投递 · BOSS：写好一句招呼语等你确认，确认后点「立即沟通」、在聊天页写进去', () => {
  // 首次采集确认过（blessFirstRun 要先真采过一页，这里直接落那一行）
  const release = (): void => {
    db.prepare(`INSERT INTO platform_safety_state (platform, locked, hits, first_run_cleared_at) VALUES ('boss', 0, 0, datetime('now'))
      ON CONFLICT(platform) DO UPDATE SET first_run_cleared_at = datetime('now')`).run();
  };
  beforeEach(release);

  it('两种模式都停在岗位页、写好草稿，一下都不点；招呼语是空的不点「立即沟通」', async () => {
    const id = addJob('b1', '丙公司', BOSS);
    for (const mode of ['direct', 'review'] as const) {
      ucAutoApply.resetAutoApplyRuns();
      const r = await runAll(mode, chatSite());
      expect(r.v.items[0]).toMatchObject({ channel: 'boss', status: 'review', why: null });
      // 合成资料里的学校照抄进草稿（这一轮没有给 greeting 配模型：用的是模板）
      expect(r.v.items[0]!.greeting).toMatchObject({ source: 'template' });
      expect(r.v.items[0]!.greeting!.text).toContain(SAMPLE_PROFILE.records.education[0]!.school);
      expect(r.sh.clicked).toEqual([]);
      expect(greets()).toBe(0);
      const v = await ucAutoApply.confirmAutoApplyItem(db, r.v.runId, id, r.deps, '   ');
      expect(v.items[0]).toMatchObject({ status: 'review', why: '招呼语是空的' });
      expect(r.sh.clicked).toEqual([]);
    }
  });

  it('审核后提交：确认后进聊天页，把你改过的那一句写进输入框就停 —— 不按「发送」；你发完点「记录投递」，快照里存的是这一句', async () => {
    const id = addJob('b1', '丙公司', BOSS);
    const r = await runBoss('review', chatSite(), GREETING);
    const it = r.v.items[0]!;
    expect(it.status).toBe('unconfirmed');
    expect(it.why).toContain('招呼语已写进聊天框');
    expect(r.sh.clicked).toEqual(['立即沟通']);
    expect(inputOf(r, it.tabId!)).toBe(GREETING);
    expect(bossApps()).toHaveLength(0);
    const v = ucAutoApply.markAutoApplySent(db, r.v.runId, id);
    expect(v.items[0]).toMatchObject({ status: 'submitted', why: '你确认招呼语已发送' });
    const [a] = bossApps();
    expect(a).toMatchObject({ channel: 'chat', gesture: 'auto-apply:checked' });
    expect(a!.note).toContain('由你在页面上发送');
    expect(a!.note).toContain('你改过的招呼语');
    expect(applicationSnapshot(db, db.prepare('SELECT id FROM applications').pluck().get() as string).greeting).toBe(GREETING);
  });

  it('直接提交：确认过的那一句写进去、按「发送」，聊天记录里出现这一句才记投递；开页和打招呼各记一笔账', async () => {
    addJob('b1', '丙公司', BOSS);
    const r = await runBoss('direct', chatSite(), GREETING);
    expect(r.v.items[0]).toMatchObject({ status: 'submitted', why: '已发送招呼语' });
    // 只点了这两颗：「立即沟通」和「发送」
    expect(r.sh.clicked).toEqual(['立即沟通', '发送']);
    const [a] = bossApps();
    expect(a).toMatchObject({ channel: 'chat', gesture: 'auto-apply:confirm' });
    expect(a!.greeting).not.toBeNull();
    const ev = db.prepare(`SELECT stage, action FROM platform_access_events WHERE platform = 'boss' ORDER BY id`).all();
    expect(ev).toEqual([{ stage: 'detail', action: 'view' }, { stage: 'detail', action: 'greet' }]);
  });

  it('按了「发送」聊天记录里没出现这一句：记「未确认」，不按第二次', async () => {
    addJob('b1', '丙公司', BOSS);
    const r = await runBoss('direct', { ...chatSite(chatHtml({ sendTo: `${CHAT}&nothing` })), [`${CHAT}&nothing`]: chatHtml() }, GREETING);
    expect(r.v.items[0]!.why).toContain('聊天记录里没有看到这句');
    expect(r.v.items[0]!.status).toBe('unconfirmed');
    expect(r.sh.clicked).toEqual(['立即沟通', '发送']);
    expect(bossApps()).toHaveLength(0);
  });

  it('BOSS 已经替你发了（弹「已向 BOSS 发送消息」，或聊天页里已经有你发的一条）：这一句不写、不发，记投递并说要先关掉自动招呼语', async () => {
    addJob('b1', '丙公司', BOSS);
    let r = await runBoss('direct', bossSite(), GREETING);
    expect(r.v.items[0]).toMatchObject({ status: 'submitted' });
    expect(r.v.items[0]!.why).toContain('关闭自动招呼语');
    expect(r.sh.clicked).toEqual(['立即沟通']);
    expect(bossApps()[0]).toMatchObject({ greeting: null, gesture: 'auto-apply:confirm' });
    expect(bossApps()[0]!.note).toContain('招呼语为 BOSS 上的设置');

    db.prepare('DELETE FROM applications').run();
    ucAutoApply.resetAutoApplyRuns();
    r = await runBoss('direct', chatSite(chatHtml({ mine: ['你好，我对这个岗位很感兴趣'], sendTo: `${CHAT}&sent` })), GREETING);
    expect(r.v.items[0]!.why).toContain('关闭自动招呼语');
    expect(r.sh.clicked).toEqual(['立即沟通']);
    expect(inputOf(r, r.v.items[0]!.tabId!)).toBe('');
  });

  it('聊天页上开着的对话对不上这个岗位、或者找不到输入框：不写、不发', async () => {
    addJob('b1', '丙公司', BOSS);
    let r = await runBoss('direct', chatSite(chatHtml({ header: '戊公司 · 前端开发', sendTo: `${CHAT}&sent` })), GREETING);
    expect(r.v.items[0]!.status).toBe('unconfirmed');
    expect(r.v.items[0]!.why).toContain('对不上这个岗位');
    expect(r.sh.clicked).toEqual(['立即沟通']);
    expect(inputOf(r, r.v.items[0]!.tabId!)).toBe('');

    ucAutoApply.resetAutoApplyRuns();
    r = await runBoss('direct', chatSite(chatHtml({ input: '', sendTo: `${CHAT}&sent` })), GREETING);
    expect(r.v.items[0]!.why).toContain('没有找到输入框');
    expect(r.sh.clicked).toEqual(['立即沟通']);
    expect(bossApps()).toHaveLength(0);
  });

  it('写不进去（超过输入框的字数上限）：不按「发送」，说清没写进去', async () => {
    addJob('b1', '丙公司', BOSS);
    const short = '<textarea class="chat-input" maxlength="10" data-rect="300,600,500,80"></textarea>';
    const r = await runBoss('direct', chatSite(chatHtml({ input: short, sendTo: `${CHAT}&sent` })), GREETING);
    expect(r.v.items[0]!.status).toBe('unconfirmed');
    expect(r.v.items[0]!.why).toContain('没有写进输入框');
    expect(r.sh.clicked).toEqual(['立即沟通']);
  });

  it('输入框是可编辑区（不是 textarea）也写得进去、读得回来', async () => {
    addJob('b1', '丙公司', BOSS);
    const editable = '<div class="chat-input" contenteditable="true" data-rect="300,600,500,80"></div>';
    const r = await runBoss('review', chatSite(chatHtml({ input: editable })), GREETING);
    expect(r.v.items[0]!.why).toContain('招呼语已写进聊天框');
  });

  it('按钮变成「继续沟通」：指向聊天页就照着地址开（先记一笔开页的账）再写；没指向就说没进聊天页。已经是「继续沟通」的（聊过的）不点、不记', async () => {
    addJob('b1', '丙公司', BOSS);
    const cont = bossPage({ chat: '继续沟通', href: CHAT });
    let r = await runBoss('direct', { ...chatSite(), [BOSS]: bossPage({ swap: `${BOSS}?after` }), [`${BOSS}?after`]: cont }, GREETING);
    expect(r.v.items[0]).toMatchObject({ status: 'submitted', why: '已发送招呼语' });
    expect(r.sh.f.opened).toContain(CHAT);
    const ev = db.prepare(`SELECT action FROM platform_access_events WHERE platform = 'boss' ORDER BY id`).pluck().all();
    expect(ev).toEqual(['view', 'greet', 'view']);

    db.prepare('DELETE FROM applications').run();
    ucAutoApply.resetAutoApplyRuns();
    r = await runBoss('direct', bossSite(BOSS, bossPage({ chat: '继续沟通' })), GREETING);
    expect(r.v.items[0]!.status).toBe('unconfirmed');
    expect(r.v.items[0]!.why).toContain('没有进入聊天页');

    ucAutoApply.resetAutoApplyRuns();
    const r2 = await runAll('direct', { [BOSS]: bossPage({ chat: '继续沟通' }) });
    expect(r2.v.items[0]!.status).toBe('skipped');
    expect(r2.v.items[0]!.why).toContain('已和对方沟通过');
    expect(r2.sh.clicked).toEqual([]);
  });

  it('首次采集没确认、暂停着、今天的次数到了：一页不开、一下不点', async () => {
    addJob('b1', '丙公司', BOSS);
    db.prepare(`UPDATE platform_safety_state SET first_run_cleared_at = NULL WHERE platform = 'boss'`).run();
    let r = await runAll('direct', bossSite());
    expect(r.v.items[0]!.why).toContain('首次采集待确认');
    expect(r.sh.f.opened).toEqual([]);

    release();
    trip(db, 'boss', 'captcha', '测试上锁');
    ucAutoApply.resetAutoApplyRuns();
    r = await runAll('direct', bossSite());
    expect(r.v.items[0]!.why).toContain('BOSS 已暂停');
    expect(r.sh.f.opened).toEqual([]);

    db.prepare(`UPDATE platform_safety_state SET locked = 0 WHERE platform = 'boss'`).run();
    const ins = db.prepare(`INSERT INTO platform_access_events (platform, stage, action, occurred_at) VALUES ('boss', 'detail', 'greet', datetime('now'))`);
    for (let i = 0; i < ucAutoApply.AUTO_APPLY_LIMITS.bossDaily; i++) ins.run();
    ucAutoApply.resetAutoApplyRuns();
    r = await runAll('direct', bossSite());
    expect(r.v.items[0]!.why).toContain('达到上限');
    expect(r.sh.f.opened).toEqual([]);
    expect(r.sh.clicked).toEqual([]);
  });

  it('BOSS 说今天的沟通次数用完了：后面的 BOSS 岗位你再确认也不点，官网的照跑', async () => {
    addJob('b1', '丙公司', BOSS);
    addJob('b2', '丁公司', BOSS2);
    addJob('1', '甲公司');
    const full = bossPage({ extra: '<div class="boss-toast" data-rect="300,100,300,40">今日沟通人数已达上限，明天再来吧</div>' });
    const r = await runBoss('direct', { ...site(), ...bossSite(BOSS, full), ...bossSite(BOSS2) }, GREETING);
    const [a, b, c] = r.v.items;
    expect(a).toMatchObject({ status: 'skipped' });
    expect(a!.why).toContain('沟通次数已用完');
    expect(b!.status).toBe('skipped');
    expect(b!.why).toContain('沟通次数已用完');
    expect(r.sh.clicked.filter((t) => t === '立即沟通')).toHaveLength(1);
    expect(c).toMatchObject({ channel: 'portal', status: 'submitted' });
  });

  it('点了之后弹出登录：这一行等你登录，不上锁；登录好了再点「打招呼」', async () => {
    const id = addJob('b1', '丙公司', BOSS);
    const login = bossPage({ extra: '<div class="boss-popup__wrapper" data-rect="300,100,400,300"><div>扫码登录</div><div>验证码登录</div><div>密码登录</div></div>' });
    const r = await runBoss('direct', bossSite(BOSS, login), GREETING);
    expect(r.v.items[0]).toMatchObject({ status: 'review' });
    expect(r.v.items[0]!.why).toContain('需要登录 BOSS');
    expect(effectiveLock(db, 'boss')).toBeNull();
    // 你登录好了，网站把你送回岗位页；这回点完跳进聊天页
    const tab = r.v.items[0]!.tabId!;
    const routes = chatSite();
    r.sh.f.pages.set(tab, Object.assign(stubPage(routes[BOSS]!, BOSS), { url: BOSS }));
    const deps = { ...r.deps, bridge: new HostBrowserBridge(shellWith(r.sh, routes), 0) };
    const v = await ucAutoApply.confirmAutoApplyItem(db, r.v.runId, id, deps, GREETING);
    expect(r.sh.clicked).toEqual(['立即沟通', '立即沟通', '发送']);
    expect(v.items[0]!.status).toBe('submitted');
  });

  it('一开页就弹登录（登录弹层里有「验证码登录」）：是登录，不是验证，不上锁', async () => {
    addJob('b1', '丙公司', BOSS);
    const LOGIN = '<div class="boss-popup__wrapper" data-rect="300,100,400,300"><div>扫码登录</div><div>验证码登录</div><div>密码登录</div></div>';
    const r = await runAll('direct', { [BOSS]: bossPage({ extra: LOGIN }) });
    expect(r.v.stop).toBe('login');
    expect(effectiveLock(db, 'boss')).toBeNull();
    expect(r.sh.clicked).toEqual([]);
  });

  it('没登录时开到的岗位页（页头「登录/注册」、底部登录框写着「发送验证码」）：是登录，不是验证，不上锁', async () => {
    addJob('b1', '丙公司', BOSS);
    const r = await runAll('direct', { [BOSS]: BOSS_LOGGED_OUT_HTML });
    expect(r.v.stop).toBe('login');
    expect(effectiveLock(db, 'boss')).toBeNull();
    expect(r.sh.clicked).toEqual([]);
  });

  it('页面上本来就写着的字不算结果：一直挂着「超过上限明天再来」的提示条，点完不当成次数用完', async () => {
    addJob('b1', '丙公司', BOSS);
    const TIP = '<div class="chat-tip" data-rect="10,400,300,20">每天最多主动沟通 150 位，超过上限需明天再来</div>';
    const routes: Route = {
      ...chatSite(),
      [BOSS]: bossPage({ extra: TIP }).replace('data-rect="10,300,120,30"', `data-rect="10,300,120,30" data-go="${CHAT}"`),
    };
    const r = await runBoss('direct', routes, GREETING);
    expect(r.v.items[0]).toMatchObject({ status: 'submitted', why: '已发送招呼语' });
  });

  it('开页就是验证页：整轮停下、BOSS 上锁；「继续」之后 BOSS 的不再开，官网的照跑', async () => {
    addJob('b1', '丙公司', BOSS);
    addJob('1', '甲公司');
    const r = await runAll('direct', { ...site(), [BOSS]: BOSS_RISK_HTML });
    expect(r.v.stop).toBe('risk');
    expect(r.v.message).toContain('暂停 BOSS');
    expect(effectiveLock(db, 'boss')).not.toBeNull();
    expect(r.sh.clicked).toEqual([]);
    let v = ucAutoApply.resumeAutoApply(r.v.runId);
    for (let i = 0; i < 80 && !v.done; i++) v = await ucAutoApply.stepAutoApply(db, v.runId, r.deps);
    expect(v.items[0]).toMatchObject({ status: 'skipped' });
    expect(v.items[0]!.why).toContain('BOSS 已暂停');
    expect(v.items[1]).toMatchObject({ channel: 'portal', status: 'submitted' });
  });

  it('点完撞上验证：记「未确认」、上锁；再点「打招呼」也不会点第二次', async () => {
    const id = addJob('b1', '丙公司', BOSS);
    const verify = bossPage({ extra: '<div class="verify-wrap" data-rect="300,100,400,300">请完成安全验证，向右滑动滑块</div>' });
    const r = await runBoss('direct', bossSite(BOSS, verify), GREETING);
    expect(r.v.items[0]!.status).toBe('unconfirmed');
    expect(effectiveLock(db, 'boss')).not.toBeNull();
    db.prepare(`UPDATE platform_safety_state SET locked = 0 WHERE platform = 'boss'`).run();
    const v = await ucAutoApply.confirmAutoApplyItem(db, r.v.runId, id, r.deps, GREETING);
    expect(r.sh.clicked).toEqual(['立即沟通']);
    expect(v.items[0]!.status).toBe('unconfirmed');
    expect(bossApps()).toHaveLength(0);
  });

  it('跳进聊天页却认不出对话（没有输入框）：记「未确认」，不拿聊天记录碰风控关键字', async () => {
    addJob('b1', '丙公司', BOSS);
    const routes: Route = {
      [BOSS]: bossPage().replace('data-rect="10,300,120,30"', `data-rect="10,300,120,30" data-go="${CHAT}"`),
      [CHAT]: '<html><head><title>BOSS直聘</title></head><body><div class="chat-message">对方：入职前需要验证一下学历</div></body></html>',
    };
    const r = await runBoss('direct', routes, GREETING);
    expect(r.v.items[0]!.status).toBe('unconfirmed');
    expect(r.v.items[0]!.why).toContain('聊天页');
    expect(effectiveLock(db, 'boss')).toBeNull();
    expect(bossApps()).toHaveLength(0);
  });

  it('BOSS 的投递记录只存采用的通用版：只有为别的岗位定制的版本时照样停下等你，说清记不了投递', async () => {
    const id = addJob('b1', '丙公司', BOSS);
    const adopt = (vid: string, jobId: string | null, ago: number): void => {
      const art = putArtifact(db, 'resume_render', 'resume.pdf', Buffer.from(`%PDF-1.4 ${vid} ${'x'.repeat(40)}`));
      db.prepare(`INSERT INTO resume_versions (id, label, rendered_sha256, adopted_at, job_id, mode) VALUES (?, ?, ?, datetime('now', ?), ?, 'final')`)
        .run(vid, vid, art.sha256, `-${ago} minutes`, jobId);
    };
    adopt('rv_job', id, 5);
    const sh = shell(chatSite());
    const deps: ucAutoApply.AutoApplyDeps = { bridge: new HostBrowserBridge(sh.host, 0), ...filler().opts, settleMs: 0, gapMs: 0, sleep: async () => undefined };
    let v = ucAutoApply.startAutoApply(db, { mode: 'direct', profile: SAMPLE_PROFILE });
    for (let i = 0; i < 20 && !v.done; i++) v = await ucAutoApply.stepAutoApply(db, v.runId, deps);
    expect(v.items[0]!.status).toBe('review');
    expect(v.items[0]!.why).toContain('没有采用的通用版简历');
    expect(sh.clicked).toEqual([]);

    adopt('rv_general', null, 30);
    ucAutoApply.resetAutoApplyRuns();
    const sh2 = shell(chatSite());
    const deps2 = { ...deps, bridge: new HostBrowserBridge(sh2.host, 0) };
    v = ucAutoApply.startAutoApply(db, { mode: 'direct', profile: SAMPLE_PROFILE });
    for (let i = 0; i < 20 && !v.done; i++) v = await ucAutoApply.stepAutoApply(db, v.runId, deps2);
    v = await ucAutoApply.confirmAutoApplyItem(db, v.runId, id, deps2, GREETING);
    expect(v.items[0]!.status).toBe('submitted');
    expect(bossApps()[0]!.v).toBe('rv_general');
  });

  it('官网和 BOSS 都挂着的走官网', async () => {
    const id = addJob('1', '甲公司');
    ucJobs.addManualJobs(db, [{ title: '后端开发实习生', company: '甲公司', city: '杭州', url: BOSS, jd: JD }]);
    expect(db.prepare('SELECT COUNT(*) n FROM postings WHERE job_id = ?').get(id)).toEqual({ n: 2 });
    const r = await runAll('direct', { ...site(), ...bossSite() });
    expect(r.v.items[0]).toMatchObject({ channel: 'portal', status: 'submitted' });
    expect(r.sh.f.opened.some((u) => u.includes('zhipin'))).toBe(false);
  });
});

/** 换一份路由、接着用原来那几个标签页（登录之后网站把你送回岗位页） */
function shellWith(prev: ReturnType<typeof shell>, routes: Route): HostCall {
  const next = shell(routes);
  for (const [k, p] of prev.f.pages) next.f.pages.set(k, p);
  return (async (ch: string, args: unknown[]) => {
    const r = await (next.host as unknown as (c: string, a: unknown[]) => Promise<unknown>)(ch, args);
    if (ch === 'host:web-click') prev.clicked.push(...next.clicked.splice(0));
    return r;
  }) as unknown as HostCall;
}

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
  it('BOSS 只认「立即沟通」那一颗：聊过的、聊天里的动作、投递按钮都不是；浏览时照旧一颗都不点', () => {
    expect(intentVeto(b('立即沟通'), 'chat')).toBeNull();
    for (const t of ['继续沟通', '发送简历', '交换微信', '交换电话', '立即投递', '感兴趣', '举报']) expect(intentVeto(b(t), 'chat')).not.toBeNull();
    expect(intentVeto({ tag: 'a', text: '立即沟通', href: 'https://login.zhipin.com/?ka=header-login' }, 'chat')).not.toBeNull();
    expect(intentVeto(b('立即沟通'), 'submit')).not.toBeNull();
    expect(intentVeto(b('提交申请'), 'chat')).not.toBeNull();
    expect(clickVeto(b('立即沟通'))).not.toBeNull();
  });

  it('聊天页上只认「发送」两个字：发送简历、发送附件、交换微信都不是；浏览时不点', () => {
    expect(intentVeto(b('发送'), 'send')).toBeNull();
    for (const t of ['发送简历', '发送附件', '发送图片', '交换微信', '立即沟通', '提交', '确定']) expect(intentVeto(b(t), 'send')).not.toBeNull();
    expect(intentVeto(b('发送'), 'chat')).not.toBeNull();
    expect(intentVeto(b('发送'), 'submit')).not.toBeNull();
    expect(clickVeto(b('发送'))).not.toBeNull();
  });
});
