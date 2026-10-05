import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Posting, Profile } from '@assit/contract';
import {
  HostBrowserBridge,
  NarrativeNotApproved,
  applicationSnapshot,
  deleteJobs,
  ingestPosting,
  openDb,
  putArtifact,
  readArtifact,
  ucForm,
  ucWeb,
  type Db,
  type FactBase,
} from '@assit/core';

type FormReview = ucForm.FormReview;
import { makeClaim, recordApp } from './helpers.js';
import { stubPage } from './dom-stub.js';
import { fakeWebHost } from './web-fakes.js';

/**
 * 网申填表（plan S4.5）：读表 → 人逐项勾 → 只填勾了的 → 存快照 → 记录投递时并进去。
 *
 * 页面脚本跑在 DOM 桩上（SNAPSHOT / FILL / UPLOAD 都是真代码），外壳是假的。
 * 断言看页面上的值和事件：「调用没抛」不算填进去了，「没调 fill」也要看页面上真的没变。
 */

const FORM_URL = 'https://jobs.example-tech.cn/campus/position/7300001/apply';

const formHtml = (extra = ''): string => `<!doctype html><html><head><title>投递申请</title></head><body>
<form class="apply">
  ${extra}
  <div class="row"><label for="n">姓名</label><input id="n" name="name" required></div>
  <div class="row"><label for="p">手机号码</label><input id="p" name="mobile" required></div>
  <div class="row"><label for="m">邮箱</label><input id="m" name="email" value="old@example.org"></div>
  <div class="row"><label for="s">毕业院校</label><input id="s" name="school"></div>
  <div class="row"><label for="bs">本科院校</label><input id="bs" name="bschool"></div>
  <div class="row"><label for="dg">学历</label><select id="dg" name="degree"><option value="">请选择</option><option>本科</option><option>硕士</option></select></div>
  <div class="row"><label for="mj">硕士专业</label><input id="mj" name="mmajor"></div>
  <div class="row"><label for="ec">期望城市</label><input id="ec" name="ecity"></div>
  <div class="row"><label for="sal">期望薪资</label><input id="sal" name="salary"></div>
  <div class="row"><label for="days">每周可实习天数</label><select id="days" name="days"><option value="">请选择</option><option>3</option><option>4</option><option>5</option></select></div>
  <div class="row"><label for="bd">出生日期</label><input id="bd" name="birth" readonly placeholder="请选择日期"></div>
  <div class="row"><label for="in">自我评价</label><textarea id="in" name="intro" maxlength="200"></textarea></div>
  <div class="row"><label for="why">为什么选择我们</label><textarea id="why" name="why"></textarea></div>
  <div class="row"><label for="cv">附件简历</label><input type="file" id="cv" name="resume"></div>
  <div class="row"><span>性别</span><input type="radio" name="gender" value="男"><input type="radio" name="gender" value="女"></div>
  <div class="row"><label><input type="checkbox" name="agree">我已阅读并同意《隐私政策》</label></div>
  <div class="row"><label for="sh">身高</label><input id="sh" name="sg"></div>
  <button type="submit">提交申请</button>
</form></body></html>`;

/** 「参与」的一条和「负责模块」的一条：建议里会出现「负责」（来自后一条），改的时候不能再多 */
const CLAIMS = [
  makeClaim({
    id: 'claim-join-001', responsibility_level: '参与', source_fact: '参与搜索服务的召回优化',
    candidate_wording: '参与搜索服务召回优化，补齐离线评测', boundary: '召回策略由组长定；我写评测脚本',
  }),
  makeClaim({
    id: 'claim-module-002', responsibility_level: '负责模块', source_fact: '负责支付对账模块',
    candidate_wording: '负责支付对账模块的设计与实现', boundary: '对账模块是我；清结算由财务系统组',
  }),
];

const PROFILE = Profile.parse({
  fields: { 'name.zh': '林同学', phone: '13800002222', email: 'lin@example.net', birth: '2003-05' },
  records: {
    education: [
      { school: '浙江工业大学', degree: '本科', major: '软件工程', start_at: '2021-09', end_at: '2025-06' },
      { school: '浙江大学', degree: '硕士', major: '计算机技术', start_at: '2025-09', end_at: null },
    ],
  },
  preferences: { expected_cities: ['杭州', '上海'], intern_days_per_week: 4 },
});

const FACTS: FactBase = { profile: PROFILE, claims: CLAIMS, claimSource: new Map(), repos: { repos: [] } };

let dir: string;
let db: Db;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'assit-form-'));
  process.env.ASSIT_DATA_DIR = dir;
  db = openDb();
  ucForm.resetFormPlans();
});
afterEach(() => {
  db.close();
  delete process.env.ASSIT_DATA_DIR;
  fs.rmSync(dir, { recursive: true, force: true });
});

function seedJob(): { jobId: string; postingId: string } {
  return ingestPosting(db, Posting.parse({
    platform: 'jsonld', platform_job_id: '7300001', url: 'https://jobs.example-tech.cn/campus/position/7300001/detail',
    company_name: '示例科技', title: '后端开发实习生', city: '杭州',
    jd_text: '岗位职责\n负责搜索与支付相关服务的开发\n任职要求\n熟悉 Go，了解离线评测',
    apply_channel: 'form', collected_by: 'feishu@1', collected_at: new Date().toISOString(),
  }));
}

function adoptResume(): { sha256: string; bytes: number } {
  const pdf = Buffer.from('%PDF-1.4 合成简历 ' + 'x'.repeat(64));
  const a = putArtifact(db, 'resume_render', 'resume.pdf', pdf);
  db.prepare(`INSERT INTO resume_versions (id, label, rendered_sha256, adopted_at) VALUES ('rv1', '后端实习 · 第 2 版', ?, datetime('now'))`)
    .run(a.sha256);
  return { sha256: a.sha256, bytes: pdf.length };
}

async function onForm(html = formHtml()) {
  let page = html;
  const f = fakeWebHost((u) => (u.startsWith(FORM_URL) ? page : null));
  const bridge = new HostBrowserBridge(f.host);
  const tab = await bridge.open(FORM_URL);
  const el = (name: string) => f.pages.get(tab.tabId)!.$(`[name="${name}"]`) as unknown as {
    value: string; checked: boolean; files: { name: string; size: number }[]; fired: string[];
  };
  const swap = (h: string): void => {
    page = h;
    const p = f.pages.get(tab.tabId)!;
    f.pages.set(tab.tabId, Object.assign(stubPage(h, p.url), { url: p.url }));
  };
  return { f, bridge, tabId: tab.tabId, el, swap };
}

const field = (r: FormReview, label: string) => {
  const x = r.fields.find((f) => f.label === label);
  if (!x) throw new Error(`计划里没有「${label}」：${r.fields.map((f) => f.label).join(' / ')}`);
  return x;
};

describe('读表：三类字段分得开，读的时候页面一个字不动', () => {
  it('登记照抄、两段经历不替你挑、决策只给默认值不填、文字逐项采用、单选复选不碰、提交按钮不进计划', async () => {
    const { bridge, tabId, el } = await onForm();
    const job = seedJob();
    const r = await ucForm.formPlan(db, bridge, tabId, { jobHint: job.jobId, facts: FACTS });

    expect(r.job).toMatchObject({ jobId: job.jobId, company: '示例科技', title: '后端开发实习生', from: 'selected' });
    expect(field(r, '姓名')).toMatchObject({ kind: 'copy', value: '林同学', checked: true, required: true });
    expect(field(r, '手机号码')).toMatchObject({ kind: 'copy', value: '13800002222', checked: true });
    // 页面上已经有值（网站从上一次申请带出来的）：照样列出来，默认不勾
    expect(field(r, '邮箱')).toMatchObject({ kind: 'copy', value: 'lin@example.net', current: 'old@example.org', checked: false });
    // 两段教育经历，字段名没说是哪段：留给你
    expect(field(r, '毕业院校')).toMatchObject({ kind: 'yours', value: null });
    expect(field(r, '毕业院校').note).toContain('2 段教育经历');
    expect(field(r, '学历')).toMatchObject({ kind: 'yours' });
    // 字段名说了是哪段：取那段
    expect(field(r, '本科院校')).toMatchObject({ kind: 'copy', value: '浙江工业大学' });
    expect(field(r, '硕士专业')).toMatchObject({ kind: 'copy', value: '计算机技术' });
    // 决策字段：给默认值看，不填、不能勾
    expect(field(r, '期望城市')).toMatchObject({ kind: 'yours', value: null, checked: false, note: '求职偏好：杭州、上海' });
    expect(field(r, '每周可实习天数')).toMatchObject({ kind: 'yours', note: '求职偏好：每周 4 天' });
    expect(field(r, '期望薪资')).toMatchObject({ kind: 'yours', checked: false });
    // 只读的日期框（自绘日期选择器）：档案里有值也写不进去，告诉你选什么
    expect(field(r, '出生日期')).toMatchObject({ kind: 'yours', value: null });
    expect(field(r, '出生日期').note).toContain('2003-05');
    // 文字：有建议（出自经历要点、按页面字数限），默认不勾
    const intro = field(r, '自我评价');
    expect(intro).toMatchObject({ kind: 'write', checked: false, maxLength: 200 });
    expect(intro.suggestion!.claimIds.sort()).toEqual(['claim-join-001', 'claim-module-002']);
    expect(intro.suggestion!.chars).toBeLessThanOrEqual(200);
    expect(intro.suggestion!.text).toContain('负责支付对账模块');
    // 「为什么选择我们」没有材料：要你自己写
    expect(field(r, '为什么选择我们')).toMatchObject({ kind: 'write', suggestion: null, checked: false });
    // 单选一组一行；「我已阅读并同意」不勾
    expect(r.fields.filter((f) => f.note === '单选项，请在页面上选择')).toHaveLength(1);
    expect(r.fields.find((f) => f.label.includes('我已阅读并同意'))).toMatchObject({ kind: 'yours', checked: false });
    expect(field(r, '身高')).toMatchObject({ kind: 'unknown', checked: false });
    expect(r.fields.some((f) => f.label.includes('提交'))).toBe(false);

    // 读表不写页面：没有值、没有事件
    for (const n of ['name', 'mobile', 'bschool', 'intro', 'salary']) {
      expect(el(n).value).toBe('');
      expect(el(n).fired).toEqual([]);
    }
    expect(el('email').value).toBe('old@example.org');
  });

  it('没有简历时文件框跳过；有采用中的简历就传它，界面只给文件名和大小', async () => {
    const { bridge, tabId } = await onForm();
    expect(field(await ucForm.formPlan(db, bridge, tabId, { facts: FACTS }), '附件简历')).toMatchObject({ kind: 'unknown', checked: false });
    const pdf = adoptResume();
    const r = await ucForm.formPlan(db, bridge, tabId, { facts: FACTS });
    expect(field(r, '附件简历')).toMatchObject({ kind: 'upload', checked: true, value: 'resume.pdf' });
    expect(r.resume).toMatchObject({ label: '后端实习 · 第 2 版', fileName: 'resume.pdf', bytes: pdf.bytes });
  });

  it('页面上没有表单：说没有，不出一份空计划', async () => {
    const f = fakeWebHost(() => '<html><head><title>岗位详情</title></head><body><h1>后端开发</h1><button>投递</button></body></html>');
    const bridge = new HostBrowserBridge(f.host);
    const tab = await bridge.open('https://jobs.example-tech.cn/detail');
    await expect(ucForm.formPlan(db, bridge, tab.tabId, { facts: FACTS })).rejects.toBeInstanceOf(ucForm.FormNotFound);
  });

  it('档案缺的项同一张表读几次只记一次', async () => {
    const { bridge, tabId } = await onForm();
    await ucForm.formPlan(db, bridge, tabId, { facts: FACTS });
    await ucForm.formPlan(db, bridge, tabId, { facts: FACTS });
    const row = db.prepare("SELECT seen_count n FROM profile_field_requests WHERE label = '身高'").get() as { n: number };
    expect(row.n).toBe(1);
    // 有值、只是填不进去（两段经历、只读日期框）不算档案缺
    expect(db.prepare("SELECT 1 FROM profile_field_requests WHERE key IN ('school', 'degree', 'birth')").all()).toEqual([]);
  });
});

describe('填写：只填勾了的，拦在写任何一格之前', () => {
  it('勾了的照档案填、文字照你确认的填；决策字段、复选框、没勾的一格不动；快照当场存', async () => {
    const { bridge, tabId, el } = await onForm();
    const job = seedJob();
    const r = await ucForm.formPlan(db, bridge, tabId, { jobHint: job.jobId, facts: FACTS });
    const intro = field(r, '自我评价');
    const out = await ucForm.formFill(db, bridge, {
      planId: r.planId,
      checked: [field(r, '姓名').ref, field(r, '手机号码').ref, field(r, '本科院校').ref, intro.ref],
      texts: { [intro.ref]: intro.suggestion!.text },
    });

    expect(out.submitted).toBe(false);
    expect(out.filled.map((x) => x.label)).toEqual(['姓名', '手机号码', '本科院校', '自我评价']);
    expect(el('name').value).toBe('林同学');
    expect(el('mobile').value).toBe('13800002222');
    expect(el('bschool').value).toBe('浙江工业大学');
    expect(el('intro').value).toBe(intro.suggestion!.text);
    // 页面自己的监听器收到了 input / change
    expect(el('name').fired).toEqual(expect.arrayContaining(['input:name', 'change:name']));
    // 没勾的、决策的、复选框：一个都没动
    expect(el('email').value).toBe('old@example.org');
    expect(el('salary').value).toBe('');
    expect(el('ecity').value).toBe('');
    expect(el('agree').checked).toBe(false);
    expect(el('why').value).toBe('');
    // 留给你的：决策字段都在里面
    expect(out.left.map((x) => x.label)).toEqual(expect.arrayContaining(['期望城市', '期望薪资', '每周可实习天数', '毕业院校']));

    const row = db.prepare('SELECT * FROM form_fills WHERE id = ?').get(out.fillId) as Record<string, string | null>;
    expect(row).toMatchObject({ job_id: job.jobId, application_id: null, domain: 'jobs.example-tech.cn', url: FORM_URL });
    expect(JSON.parse(row.claim_ids!).sort()).toEqual(['claim-join-001', 'claim-module-002']);
    const doc = JSON.parse(readArtifact(row.snapshot_sha256!, 'form.json').toString('utf8'));
    expect(doc.submitted).toBe(false);
    expect(doc.fields).toEqual([
      { label: '姓名', value: '林同学', source: 'profile', key: 'name.zh' },
      { label: '手机号码', value: '13800002222', source: 'profile', key: 'phone' },
      { label: '本科院校', value: '浙江工业大学', source: 'profile', key: 'school' },
      { label: '自我评价', value: intro.suggestion!.text, source: 'claims', key: 'self_intro', claimIds: intro.suggestion!.claimIds },
    ]);
    expect(doc.leftToUser.map((x: { label: string }) => x.label)).toContain('期望薪资');
  });

  it('勾一个决策字段、给认不出的格子塞文字、给照抄的格子换个值：都不会写进页面', async () => {
    const { bridge, tabId, el } = await onForm();
    const r = await ucForm.formPlan(db, bridge, tabId, { facts: FACTS });
    const out = await ucForm.formFill(db, bridge, {
      planId: r.planId,
      checked: [field(r, '期望薪资').ref, field(r, '身高').ref, field(r, '姓名').ref, field(r, '期望城市').ref],
      texts: { [field(r, '期望薪资').ref]: '30k', [field(r, '身高').ref]: '180', [field(r, '姓名').ref]: '别人的名字' },
    });
    expect(el('salary').value).toBe('');
    expect(el('sg').value).toBe('');
    expect(el('ecity').value).toBe('');
    expect(el('name').value).toBe('林同学');
    expect(out.filled.map((x) => x.label)).toEqual(['姓名']);
  });

  it('改过的文字比建议多了越级词（「参与」的那条写成「主导」）：整张表不填', async () => {
    const { bridge, tabId, el } = await onForm();
    const r = await ucForm.formPlan(db, bridge, tabId, { facts: FACTS });
    const intro = field(r, '自我评价');
    await expect(ucForm.formFill(db, bridge, {
      planId: r.planId,
      checked: [field(r, '姓名').ref, intro.ref],
      texts: { [intro.ref]: intro.suggestion!.text.replace('参与搜索服务', '主导搜索服务') },
    })).rejects.toBeInstanceOf(ucForm.NarrativeOverreach);
    expect(el('name').value).toBe('');
    expect(el('intro').value).toBe('');
    expect(db.prepare('SELECT COUNT(*) n FROM form_fills').get()).toEqual({ n: 0 });
  });

  it('多一处「负责」也算多（建议里那一处来自「负责模块」的要点，不能拿来给「参与」的那条用）', () => {
    const sugg = '负责支付对账模块的设计与实现；参与搜索服务召回优化';
    expect(ucForm.overreach(sugg, sugg, CLAIMS)).toBeNull();
    expect(ucForm.overreach(`${sugg}；润色：重写措辞`, sugg, CLAIMS)).toBeNull();
    expect(ucForm.overreach(sugg.replace('参与搜索', '负责搜索'), sugg, CLAIMS)).toMatchObject({ term: '负责', level: '参与' });
  });

  it('没有建议的文字是你自己的话：不查越级，照填，快照里记成你写的', async () => {
    const { bridge, tabId, el } = await onForm();
    const r = await ucForm.formPlan(db, bridge, tabId, { facts: FACTS });
    const why = field(r, '为什么选择我们');
    const out = await ucForm.formFill(db, bridge, { planId: r.planId, checked: [why.ref], texts: { [why.ref]: '想做搜索相关的工作' } });
    expect(el('why').value).toBe('想做搜索相关的工作');
    const sha = (db.prepare('SELECT snapshot_sha256 s, claim_ids c FROM form_fills WHERE id = ?').get(out.fillId) as { s: string; c: string | null });
    expect(sha.c).toBeNull();
    expect(JSON.parse(readArtifact(sha.s, 'form.json').toString('utf8')).fields[0]).toMatchObject({ source: 'yours' });
  });

  it('勾了文字却没给内容：一格都不填', async () => {
    const { bridge, tabId, el } = await onForm();
    const r = await ucForm.formPlan(db, bridge, tabId, { facts: FACTS });
    await expect(ucForm.formFill(db, bridge, {
      planId: r.planId, checked: [field(r, '姓名').ref, field(r, '自我评价').ref], texts: {},
    })).rejects.toBeInstanceOf(NarrativeNotApproved);
    expect(el('name').value).toBe('');
  });

  it('读完之后表变了（联动展开了一格）：不填，要重读', async () => {
    const { bridge, tabId, el, swap } = await onForm();
    const r = await ucForm.formPlan(db, bridge, tabId, { facts: FACTS });
    swap(formHtml('<div class="row"><label for="x">紧急联系人</label><input id="x" name="contact"></div>'));
    await expect(ucForm.formFill(db, bridge, { planId: r.planId, checked: [field(r, '姓名').ref], texts: {} }))
      .rejects.toBeInstanceOf(ucForm.FormChanged);
    expect(el('name').value).toBe('');
    expect(el('contact').value).toBe('');
    // 作废了：同一份计划不能再拿来填
    await expect(ucForm.formFill(db, bridge, { planId: r.planId, checked: [], texts: {} })).rejects.toBeInstanceOf(ucForm.FormChanged);
  });

  it('读完之后换了一页（另一个岗位的申请表，长得一模一样）：不填', async () => {
    const { f, bridge, tabId, el } = await onForm();
    const r = await ucForm.formPlan(db, bridge, tabId, { facts: FACTS });
    const other = FORM_URL.replace('7300001', '7300002');
    f.pages.set(tabId, Object.assign(stubPage(formHtml(), other), { url: other }));
    await expect(ucForm.formFill(db, bridge, { planId: r.planId, checked: [field(r, '姓名').ref], texts: {} }))
      .rejects.toBeInstanceOf(ucForm.FormChanged);
    expect(el('name').value).toBe('');
  });

  it('你在页面上填了决策字段不算表变了；计划只用一次', async () => {
    const { bridge, tabId, el } = await onForm();
    const r = await ucForm.formPlan(db, bridge, tabId, { facts: FACTS });
    el('salary').value = '200/天';
    await ucForm.formFill(db, bridge, { planId: r.planId, checked: [field(r, '姓名').ref], texts: {} });
    expect(el('name').value).toBe('林同学');
    expect(el('salary').value).toBe('200/天');
    await expect(ucForm.formFill(db, bridge, { planId: r.planId, checked: [field(r, '姓名').ref], texts: {} }))
      .rejects.toBeInstanceOf(ucForm.FormChanged);
  });

  it('传简历：页面读回文件名和大小，快照记 hash 和是哪一版', async () => {
    const { bridge, tabId, el } = await onForm();
    const pdf = adoptResume();
    const r = await ucForm.formPlan(db, bridge, tabId, { facts: FACTS });
    const out = await ucForm.formFill(db, bridge, { planId: r.planId, checked: [field(r, '附件简历').ref], texts: {} });
    expect(out.uploaded).toEqual([{ ref: field(r, '附件简历').ref, fileName: 'resume.pdf' }]);
    expect(el('resume').files[0]).toMatchObject({ name: 'resume.pdf', size: pdf.bytes });
    const s = (db.prepare('SELECT snapshot_sha256 s FROM form_fills WHERE id = ?').get(out.fillId) as { s: string }).s;
    expect(JSON.parse(readArtifact(s, 'form.json').toString('utf8')).uploaded[0]).toMatchObject({
      fileName: 'resume.pdf', sha256: pdf.sha256, bytes: pdf.bytes, version: '后端实习 · 第 2 版',
    });
  });

  it('一格写不进去（页面把它改成了只读）：别的照填，快照只记填进去的', async () => {
    const { f, bridge, tabId, el } = await onForm();
    const r = await ucForm.formPlan(db, bridge, tabId, { facts: FACTS });
    // 指纹比的是读表时的结构；只读是在那之后、填写当中才变的
    const page = f.pages.get(tabId)!;
    const realRun = page.run.bind(page);
    page.run = (js: string) => {
      if (js.includes('"@e2"') && js.includes('getOwnPropertyDescriptor')) (page.$('[name="mobile"]') as any).setAttribute('readonly', '');
      return realRun(js);
    };
    const out = await ucForm.formFill(db, bridge, {
      planId: r.planId, checked: [field(r, '姓名').ref, field(r, '手机号码').ref, field(r, '本科院校').ref], texts: {},
    });
    expect(out.filled.map((x) => x.label)).toEqual(['姓名', '本科院校']);
    expect(out.failed).toEqual([{ ref: field(r, '手机号码').ref, label: '手机号码', error: '该项为只读，请在页面上填写' }]);
    expect(el('mobile').value).toBe('');
    const s = (db.prepare('SELECT snapshot_sha256 s FROM form_fills WHERE id = ?').get(out.fillId) as { s: string }).s;
    expect(JSON.parse(readArtifact(s, 'form.json').toString('utf8')).fields.map((x: { label: string }) => x.label)).toEqual(['姓名', '本科院校']);
  });
});

describe('快照归属：记录投递时按岗位并进去', () => {
  it('填过的表在侧栏里数得出来；记录投递时并进那一条，投递存档里能还原；岗位删不掉', async () => {
    const { bridge, tabId } = await onForm();
    const job = seedJob();
    const r = await ucForm.formPlan(db, bridge, tabId, { jobHint: job.jobId, facts: FACTS });
    await ucForm.formFill(db, bridge, { planId: r.planId, checked: [field(r, '姓名').ref], texts: {} });

    expect(ucWeb.context(db, 'https://jobs.example-tech.cn/campus/position/7300001/detail').forms).toBe(1);
    expect(deleteJobs(db, [job.jobId], { forget: false }).kept[0]).toMatchObject({ why: '填过网申表' });

    const app = recordApp(db, { postingId: job.postingId, channel: 'form', resumePdf: Buffer.from('%PDF'), confirmedByUser: true });
    expect(app.snapshots.filter((s) => s.kind === 'form')).toHaveLength(1);
    const snap = applicationSnapshot(db, app.id);
    expect(snap.forms).toHaveLength(1);
    expect((snap.forms[0]!.data as { fields: { label: string; value: string }[] }).fields[0]).toMatchObject({ label: '姓名', value: '林同学' });
    expect(ucWeb.context(db, 'https://jobs.example-tech.cn/campus/position/7300001/detail').forms).toBe(0);
  });

  it('别的岗位填的表不会并进来', async () => {
    const { bridge, tabId } = await onForm();
    const job = seedJob();
    const other = ingestPosting(db, Posting.parse({
      platform: 'jsonld', platform_job_id: '999', url: 'https://jobs.example-tech.cn/x/999', company_name: '另一家', title: '前端实习生', city: '上海',
      jd_text: '岗位职责\n写页面\n任职要求\n熟悉 React', apply_channel: 'form', collected_by: 'feishu@1', collected_at: new Date().toISOString(),
    }));
    const r = await ucForm.formPlan(db, bridge, tabId, { jobHint: other.jobId, facts: FACTS });
    await ucForm.formFill(db, bridge, { planId: r.planId, checked: [field(r, '姓名').ref], texts: {} });
    const app = recordApp(db, { postingId: job.postingId, channel: 'form', resumePdf: Buffer.from('%PDF'), confirmedByUser: true });
    expect(applicationSnapshot(db, app.id).forms).toEqual([]);
  });
});
