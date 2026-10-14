import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Profile, Visibility } from '@assit/contract';
import {
  DATE_PANEL_JS, ESCAPE_JS, HostBrowserBridge, OPTIONS_JS, POPUP_PROBE_JS, READ_REFS_JS, clickVeto, SAMPLE_PROFILE, TYPE_FOCUSED_JS, artifactPath, buildLibrary, formatDate,
  ProviderHttpError, asksForEmergencyContact, matchOption, openDb, regionPath, sameAnswer, scaffold, splitEnName, splitZhName, ucFormAgent,
  type Db, type HostCall, type Provider,
} from '@assit/core';
import type { StubElement } from './dom-stub.js';
import { fakeWebHost } from './web-fakes.js';

/**
 * 网申助手守门（2026-10-05）。照剧本回话的假接入点 + DOM 桩假外壳；外壳的点击按页面上写的 data-* 模拟组件：
 * 点开下拉框、点选项写回外壳、点单选、点日期格子、翻年份、加一段经历。
 *
 * 断言看页面上最后的值和外壳收到过什么，不看函数有没有抛：
 * 模型写不进一个字、问别人的格子不填你的资料、点名的选项对不上就不选、字数超了不截、提交 / 同意不点、
 * 手机号不进提示词、敏感级不够一格不填。逐条变异验过。
 */

const PAGE = `<html><head><title>网申 - 示例公司</title></head><body>
<div class="account">当前登录：13800138000</div>
<form>
<h2>基本信息</h2>
<div class="item"><label for="name">姓名</label><input id="name" name="name" required></div>
<div class="item"><label for="phone">手机号码</label><input id="phone" name="phone"></div>
<div class="item"><label for="email">邮箱</label><input id="email" name="email"></div>
<div class="item"><span>性别</span>
  <span class="x-radio-group">
    <label class="x-radio-wrapper" data-rect="10,10,40,20" data-radio="1"><input type="radio" name="gender" value="m"> 男</label>
    <label class="x-radio-wrapper" data-rect="60,10,40,20" data-radio="1"><input type="radio" name="gender" value="f"> 女</label>
  </span></div>
<div class="item"><label for="political">政治面貌</label><select id="political" name="political"><option value="">请选择</option><option>中共党员</option><option>共青团员</option><option>群众</option></select></div>
<h2>教育经历</h2>
<div class="edu" id="edu1">
  <div class="title">教育经历 1</div>
  <div class="item"><span>学校名称</span><input name="school1" placeholder="请输入学校"></div>
  <div class="item"><span>学历</span><div class="x-select" id="deg1" style="cursor:pointer" data-rect="10,40,200,24" data-popup="#deg1-pop"><span>请选择</span></div></div>
  <div class="item"><span>入学时间</span><div class="x-picker"><input name="start1" placeholder="请选择月份" readonly data-rect="10,70,200,24" data-panel="#panel"></div></div>
</div>
<div class="edu" id="edu2" style="display:none">
  <div class="title">教育经历 2</div>
  <div class="item"><span>学校名称</span><input name="school2" placeholder="请输入学校"></div>
  <div class="item"><span>学历</span><div class="x-select" id="deg2" style="cursor:pointer" data-rect="10,240,200,24" data-popup="#deg2-pop"><span>请选择</span></div></div>
</div>
<button type="button" data-rect="10,100,200,24" data-show="#edu2">+ 添加教育经历</button>
<h2>项目经历</h2>
<div class="item"><span>项目时间</span><div class="x-picker x-range">
  <input name="pstart" placeholder="开始月份" readonly data-rect="10,190,90,24" data-panel="#panel" data-range="pstart,pend">
  <input name="pend" placeholder="结束月份" readonly data-rect="110,190,90,24" data-panel="#panel" data-range="pstart,pend">
</div></div>
<h2>其他</h2>
<div class="item"><span>自我评价</span><textarea name="intro" maxlength="500"></textarea></div>
<div class="item"><span>一句话介绍</span><input name="oneline" maxlength="10"></div>
<div class="item"><span>期望薪资</span><input name="salary"></div>
<h2>紧急联系人</h2>
<div class="item"><span>姓名</span><input name="ename"></div>
<div class="item"><span>联系电话</span><input name="ephone"></div>
<div class="item"><span>简历</span><input type="file" name="cv" style="display:none"></div>
<label class="x-checkbox-wrapper" data-rect="10,130,300,20" data-check="1"><input type="checkbox" name="agree"> 我已阅读并同意《候选人隐私政策》，并确认以上填写的全部信息真实有效</label>
<button type="button" data-rect="200,160,80,24">下一步</button>
<button type="submit" data-rect="10,160,80,24">提交申请</button>
</form>
<ul class="x-select-dropdown" id="deg1-pop" style="display:none">
  <li class="x-select-option" data-rect="300,40,100,20" data-pick="#deg1">本科</li>
  <li class="x-select-option" data-rect="300,60,100,20" data-pick="#deg1">硕士研究生</li>
  <li class="x-select-option" data-rect="300,80,100,20" data-pick="#deg1">博士研究生</li>
</ul>
<ul class="x-select-dropdown" id="deg2-pop" style="display:none">
  <li class="x-select-option" data-rect="300,240,100,20" data-pick="#deg2">本科</li>
  <li class="x-select-option" data-rect="300,260,100,20" data-pick="#deg2">硕士研究生</li>
</ul>
<div class="x-picker-dropdown" id="panel" style="display:none" data-year="2026">
  <div class="x-picker-header"><button class="x-picker-super-prev-btn" data-rect="500,10,20,20" data-nav="-1"></button><button class="x-picker-year-btn" data-rect="530,10,60,20">2026年</button><button class="x-picker-super-next-btn" data-rect="600,10,20,20" data-nav="1"></button></div>
  <table><tbody><tr>${Array.from({ length: 12 }, (_, i) =>
    `<td class="x-picker-cell x-picker-cell-in-view" title="2026-${String(i + 1).padStart(2, '0')}" data-rect="${500 + i * 30},40,28,20" data-cell="${i + 1}">${i + 1}月</td>`).join('')}</tr></tbody></table>
</div>
</body></html>`;

const URL0 = 'https://jobs.example.test/apply/42';

/** 模拟组件：按页面上写的 data-* 改桩里的 DOM（和真组件对点击的反应一个样子） */
function widgetHost(page = PAGE): { host: HostCall; f: ReturnType<typeof fakeWebHost>; clicked: string[] } {
  const f = fakeWebHost((u) => (u === URL0 ? page : null));
  const clicked: string[] = [];
  const host = (async (ch: string, args: unknown[]) => {
    if (ch !== 'host:web-click') return (f.host as unknown as (c: string, a: unknown[]) => Promise<unknown>)(ch, args);
    f.calls.push(ch);
    const [id, pt] = args as [string, { x: number; y: number }];
    const p = f.pages.get(id)!;
    const doc = p.document as unknown as StubElement & { elementFromPoint(x: number, y: number): StubElement };
    const hit = doc.elementFromPoint(pt.x, pt.y);
    clicked.push(hit.innerText.slice(0, 30) || hit.localName);
    if (hit.localName === 'input' || hit.localName === 'textarea') p.active = hit;
    const q = (s: string): StubElement => p.$(s);
    const at = (attr: string): StubElement | null => hit.closest(`[${attr}]`);
    let el: StubElement | null;
    if ((el = at('data-popup'))) {
      q(el.getAttribute('data-popup')!).setAttribute('style', 'display:block');
      // 页面一滚，钉在左边的目录换了高亮（腾讯校招的简历页）
      for (const li of doc.querySelectorAll('.x-anchor li')) li.setAttribute('class', li.getAttribute('class') === 'active' ? '' : 'active');
    } else if ((el = at('data-reveal'))) q(el.getAttribute('data-reveal')!).setAttribute('style', 'display:block');
    else if ((el = at('data-view'))) {
      // 切换面板里的视图（选日 ⇄ 选月），不写值
      const [hide, show] = el.getAttribute('data-view')!.split('|');
      q(hide!).setAttribute('style', 'display:none');
      q(show!).setAttribute('style', 'display:block');
    }
    else if ((el = at('data-setyear'))) {
      // UD 的年月面板：在选年的视图里点一年，回到选月、抬头换成那一年
      const panel = q('#panel');
      const y = el.getAttribute('data-setyear')!;
      panel.setAttribute('data-year', y);
      q('.x-year-head').setText(`${y} 年`);
      q('#years').setAttribute('style', 'display:none');
      q('#months').setAttribute('style', 'display:block');
    }
    else if ((el = at('data-fill'))) {
      // 建议列表里的一项：点了把字写回输入框、收起列表（Lever 的地点）
      (q(el.getAttribute('data-fill')!) as unknown as { value: string }).value = el.innerText;
      el.closest('[data-dd]')!.setAttribute('style', 'position:absolute;display:none');
    }
    else if ((el = at('data-tree'))) {
      // 树形多选（字节的「期望工作地点」）：点节点的字 = 勾上它，外壳上多一个城市，弹层不收
      const box = el.querySelector('input')!;
      const trig = q(el.getAttribute('data-tree')!).querySelector('span')!;
      const now = trig.innerText === '请选择' ? [] : trig.innerText.split('、');
      if (box.hasAttribute('checked')) box.removeAttribute('checked'); else { box.setAttribute('checked', ''); now.push(el.innerText); }
      trig.setText(now.join('、') || '请选择');
      // 外壳上那个标签跟着写上选中的第一个城市（UD 的外壳上是一排标签）
      const chip = q(el.getAttribute('data-tree')!).querySelector('#chip');
      if (chip) chip.setText(now[0] ?? '');
    }
    else if ((el = at('data-pick'))) {
      const trig = q(el.getAttribute('data-pick')!);
      trig.querySelector('span')!.setText(el.getAttribute('data-show-as') ?? el.innerText);
      el.parentElement!.setAttribute('style', 'display:none');
    } else if ((el = at('data-radio'))) {
      const box = el.querySelector('input')!;
      for (const o of doc.querySelectorAll(`input[name="${box.getAttribute('name')}"]`)) o.removeAttribute('checked');
      box.setAttribute('checked', '');
    } else if ((el = at('data-check'))) {
      const box = el.querySelector('input')!;
      if (box.hasAttribute('checked')) box.removeAttribute('checked'); else box.setAttribute('checked', '');
    } else if ((el = at('data-show'))) q(el.getAttribute('data-show')!).setAttribute('style', 'display:block');
    else if ((el = at('data-panel'))) {
      const panel = q(el.getAttribute('data-panel')!);
      panel.setAttribute('style', 'display:block');
      panel.setAttribute('data-for', el.getAttribute('name')!);
      if (el.getAttribute('data-range')) panel.setAttribute('data-range', el.getAttribute('data-range')!);
      else panel.removeAttribute('data-range');
    } else if ((el = at('data-nav'))) {
      const panel = q('#panel');
      const y = Number(panel.getAttribute('data-year')) + Number(el.getAttribute('data-nav'));
      panel.setAttribute('data-year', String(y));
      q('.x-picker-year-btn').setText(`${y}年`);
      for (const td of panel.querySelectorAll('td')) td.setAttribute('title', `${y}-${String(td.getAttribute('data-cell')).padStart(2, '0')}`);
    } else if ((el = at('data-cell'))) {
      const panel = q('#panel');
      const v = `${panel.getAttribute('data-year')}-${String(el.getAttribute('data-cell')).padStart(2, '0')}`;
      const range = panel.getAttribute('data-range')?.split(',');
      const input = (name: string) => q(`input[name="${name}"]`) as unknown as { value: string };
      if (range && panel.getAttribute('data-for') === range[0]) {
        // 范围框（Element 那样）：选了开始先不显示，面板开着等结束；两头都选了才一起写进去
        panel.setAttribute('data-pending', v);
      } else if (range) {
        input(range[0]!).value = panel.getAttribute('data-pending') ?? '';
        input(range[1]!).value = v;
        panel.setAttribute('style', 'display:none');
      } else {
        input(panel.getAttribute('data-for')!).value = v;
        panel.setAttribute('style', 'display:none');
      }
    }
    return { ok: true };
  }) as unknown as HostCall;
  // 边打边出建议的框：每次跑完页面脚本看一眼，输入框里的字对上 data-suggest-q 就把建议列表亮出来（服务端查回来了）
  const wrapped = (async (ch: string, args: unknown[]) => {
    const r = await (host as unknown as (c: string, a: unknown[]) => Promise<unknown>)(ch, args);
    if (ch === 'host:web-eval') {
      for (const p of f.pages.values()) {
        for (const inp of p.document.querySelectorAll('[data-suggest]')) {
          const on = new RegExp(inp.getAttribute('data-suggest-q')!).test((inp as unknown as { value: string }).value);
          const dd = p.$(inp.getAttribute('data-suggest')!);
          if (on && dd.styleOf('display') === 'none' && !dd.hasAttribute('data-done')) { dd.setAttribute('style', 'position:absolute;display:block'); dd.setAttribute('data-done', ''); }
        }
      }
    }
    return r;
  }) as unknown as HostCall;
  return { host: wrapped, f, clicked };
}

/** 照剧本回话。一句可以是函数：看着这一轮的提示词回（编号要从表单上读） */
type Line = object | string | ((prompt: string) => object);
function scripted(lines: Line[], max: Visibility = 'private') {
  const prompts: string[] = [];
  let i = 0;
  const provider: Provider = {
    spec: { id: 'api:mine', kind: 'api', max_visibility: max, model: 'm' },
    isAvailable: () => true,
    async complete(req) {
      prompts.push(req.prompt);
      const l0 = lines[i++] ?? { thought: '', actions: [{ do: 'done', summary: '剧本完了' }] };
      const l = typeof l0 === 'function' ? l0(req.prompt) : l0;
      return { text: typeof l === 'string' ? l : JSON.stringify(l) };
    },
  };
  return {
    opts: { registry: new Map([['api:mine', provider]]), routes: { form_fill: { provider: 'api:mine', fallback: [] } }, availability: () => true },
    prompts,
  };
}

/** 表单上「某行字」后面的第一个编号（字段名就写在控件前面那一行） */
function ref(prompt: string, after: string | RegExp, nth = 0): string {
  const form = prompt.slice(prompt.indexOf('<<<'), prompt.indexOf('>>>'));
  const lines = form.split('\n');
  let seen = 0;
  for (let i = 0; i < lines.length; i++) {
    const hit = typeof after === 'string' ? lines[i]!.includes(after) : after.test(lines[i]!);
    if (!hit) continue;
    const own = /^(@[ek]\d+)/.exec(lines[i]!);
    const found = own?.[1] ?? lines.slice(i + 1).map((l) => /^(?:单选 |勾选 )?(@[ek]\d+)/.exec(l)?.[1]).find(Boolean);
    if (found) { if (seen++ === nth) return found; }
  }
  throw new Error(`表单上找不到「${String(after)}」后面的编号：\n${form}`);
}

const PROFILE: Profile = {
  ...SAMPLE_PROFILE,
  answers: [...SAMPLE_PROFILE.answers, { q: '一句话介绍自己', a: '热爱后端与分布式系统的工程师' }],
};

let dir: string;
let db: Db;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cv-form-agent-'));
  process.env.ASSIT_DATA_DIR = dir;
  scaffold(false);
  db = openDb();
  ucFormAgent.resetFormAgentRuns();
});
afterEach(() => {
  db.close();
  delete process.env.ASSIT_DATA_DIR;
  fs.rmSync(dir, { recursive: true, force: true });
});

async function harness(lines: Line[], max: Visibility = 'private', html = PAGE, profile: Profile = PROFILE) {
  const w = widgetHost(html);
  const bridge = new HostBrowserBridge(w.host, 0);
  const tab = await bridge.open(URL0);
  const s = scripted(lines, max);
  const resume = path.join(dir, 'cv.pdf');
  fs.writeFileSync(resume, '%PDF-1.4 合成简历');
  const deps: ucFormAgent.FormAgentDeps = { bridge, ...s.opts, sleep: async () => undefined, settleMs: 0 };
  // 这里用合成资料走一遍：和真用时只差资料从哪来（真用时读个人资料文件）
  let v = await ucFormAgent.startFormAgent(db, bridge, { tabId: tab.tabId, profile, resumePath: resume });
  const run = async (): Promise<ucFormAgent.FormAgentView> => {
    while (!v.done) v = await ucFormAgent.stepFormAgent(db, v.runId, deps);
    return v;
  };
  const page = w.f.pages.get(tab.tabId)!;
  const val = (name: string): string => (page.$(`[name="${name}"]`) as unknown as { value: string }).value;
  const checked = (name: string, value?: string): boolean =>
    page.document.querySelectorAll(`input[name="${name}"]`).some((x) => x.hasAttribute('checked') && (!value || x.getAttribute('value') === value));
  const text = (sel: string): string => page.$(sel).innerText;
  return { w, bridge, tab, s, deps, run, val, checked, text, prompts: s.prompts, view: () => v };
}

describe('网申助手：模型只挑「哪一格填哪条」，值由程序照原样写', () => {
  it('一整张表：文字、单选、原生下拉、自绘下拉、日期面板（翻年份）、加一段经历、上传；不点提交', async () => {
    const h = await harness([
      (p) => ({
        thought: '先填基本信息和第一段教育经历，再加第二段',
        actions: [
          { do: 'fill', ref: ref(p, '姓名'), key: 'name.zh' },
          { do: 'fill', ref: ref(p, '手机号码'), key: 'phone' },
          { do: 'fill', ref: ref(p, '邮箱'), key: 'email' },
          { do: 'fill', ref: ref(p, '性别'), key: 'gender' },
          { do: 'fill', ref: ref(p, '政治面貌'), key: 'political' },
          { do: 'fill', ref: ref(p, '学校名称'), key: 'edu1.school' },
          { do: 'fill', ref: ref(p, '学历'), key: 'edu1.degree' },
          { do: 'fill', ref: ref(p, '入学时间'), key: 'edu1.start' },
          { do: 'fill', ref: ref(p, '自我评价'), key: 'ans1' },
          { do: 'fill', ref: ref(p, '期望薪资'), key: 'ans3' },
          { do: 'upload', ref: ref(p, '简历') },
          { do: 'skip', ref: ref(p, /^\s+姓名$/, 1), why: '问的是紧急联系人' },
          { do: 'click', ref: ref(p, '添加教育经历'), why: '添加第二段' },
        ],
      }),
      (p) => ({
        thought: '填第二段',
        actions: [
          { do: 'fill', ref: ref(p, '学校名称', 1), key: 'edu2.school' },
          { do: 'fill', ref: ref(p, '学历', 1), key: 'edu2.degree' },
          { do: 'done', summary: '填完了' },
        ],
      }),
    ]);
    const v = await h.run();
    expect(v.stop).toBe('done');
    expect(h.val('name')).toBe('林知远');
    expect(h.val('phone')).toBe('13800138000');
    expect(h.val('email')).toBe('zhiyuan.lin@example.com');
    expect(h.checked('gender', 'm')).toBe(true);
    expect(h.val('political')).toBe('共青团员');
    expect(h.val('school1')).toBe('浙江大学');
    expect(h.text('#deg1')).toBe('硕士研究生');
    expect(h.val('start1')).toBe('2024-09');
    expect(h.val('intro')).toBe(SAMPLE_PROFILE.answers[0]!.a);
    expect(h.val('salary')).toBe('面议');
    expect(h.val('school2')).toBe('南京大学');
    expect(h.text('#deg2')).toBe('本科');
    expect(v.uploaded).toBe('cv.pdf');
    // 决策题（期望薪资）照填，但单独标出来让你核对
    expect(v.filled.find((f) => f.key === 'ans3')).toMatchObject({ value: '面议', decision: true });
    expect(v.filled.find((f) => f.key === 'name.zh')).toMatchObject({ decision: false });
    expect(v.left.map((x) => x.field)).toContain('姓名');
    // 提交、同意、下一步一下都没点
    expect(h.w.clicked.join('|')).not.toMatch(/提交|同意|下一步/);
    expect(h.checked('agree')).toBe(false);
    // 留了快照（真用时）—— 自检那条路（profile 换成合成的）不落，所以这里没有
    expect(v.fillId).toBeNull();
  });

  it('模型写不进值：动作里夹带 value 也照资料库填；编出来的编号不填', async () => {
    const h = await harness([
      (p) => ({
        thought: '',
        actions: [
          { do: 'fill', ref: ref(p, '姓名'), key: 'name.zh', value: '张三' },
          { do: 'fill', ref: ref(p, '期望薪资'), key: 'pref.expected_salary' },
          { do: 'fill', ref: ref(p, '邮箱'), key: 'email_work' },
          { do: 'done', summary: '' },
        ],
      }),
    ]);
    const v = await h.run();
    expect(h.val('name')).toBe('林知远');
    expect(h.val('salary')).toBe('');
    expect(h.val('email')).toBe('');
    expect(v.failed.length).toBe(0);
    expect(v.steps[0]!.lines.filter((l) => !l.ok).map((l) => l.text).join('|')).toMatch(/个人资料中没有对应的内容.*个人资料中没有对应的内容/);
  });

  it('问的是别人的格子（紧急联系人）不填你本人的姓名、手机 —— 按字段名和所在那一段的抬头拦', async () => {
    const h = await harness([
      (p) => ({
        thought: '',
        actions: [
          { do: 'fill', ref: ref(p, /^\s+姓名$/, 1), key: 'name.zh' },
          { do: 'fill', ref: ref(p, '联系电话'), key: 'phone' },
          { do: 'done', summary: '' },
        ],
      }),
    ]);
    const v = await h.run();
    expect(h.val('ename')).toBe('');
    expect(h.val('ephone')).toBe('');
    expect(v.failed.map((f) => f.why).join('|')).toMatch(/此项填写的是紧急联系人的信息，不使用你本人的资料/);
  });

  it('写了紧急联系人就填进紧急联系人那几格；它的姓名、电话不给模型看，也填不进你本人的手机号码', async () => {
    const withContact: Profile = { ...PROFILE, fields: { ...PROFILE.fields, 'emergency.name': '王小梅', 'emergency.relation': '母亲', 'emergency.phone': '13900001111' } };
    const h = await harness([
      (p) => ({
        thought: '',
        actions: [
          { do: 'fill', ref: ref(p, /^\s+姓名$/, 1), key: 'emergency.name' },
          { do: 'fill', ref: ref(p, '联系电话'), key: 'emergency.phone' },
          { do: 'fill', ref: ref(p, '手机号码'), key: 'emergency.phone' },
          { do: 'done', summary: '' },
        ],
      }),
    ], 'private', PAGE, withContact);
    const v = await h.run();
    expect(h.val('ename')).toBe('王小梅');
    expect(h.val('ephone')).toBe('13900001111');
    expect(h.val('phone')).toBe('');
    expect(v.failed.map((f) => f.why)).toContain('此项不是紧急联系人，不使用紧急联系人的资料');
    expect(h.prompts[0]).toMatch(/紧急联系人/);
    expect(h.prompts[0]).not.toContain('王小梅');
    expect(h.prompts[0]).not.toContain('13900001111');
    // 推荐人也是「别人」，可不是紧急联系人
    expect(asksForEmergencyContact('推荐人联系电话')).toBe(false);
    expect(asksForEmergencyContact('紧急联系人电话')).toBe(true);
    expect(asksForEmergencyContact('家庭成员 联系人姓名')).toBe(true);
  });

  it('文件框要的是照片、求职信这类：不拿简历凑；「简历信息」那一段里的「个人照片」仍是照片', async () => {
    const page = `<html><body><form>
<h2>简历信息</h2>
<div class="item"><span>个人照片</span><input type="file" name="photo" style="display:none"></div>
<div class="item"><span>Cover Letter</span><input type="file" name="cover" style="display:none"></div>
<div class="item"><span>附件简历</span><input type="file" name="cv" style="display:none"></div>
</form></body></html>`;
    const h = await harness([(p) => ({ thought: '', actions: [
      { do: 'upload', ref: ref(p, '个人照片') },
      { do: 'upload', ref: ref(p, 'Cover Letter') },
      { do: 'upload', ref: ref(p, '附件简历') },
      { do: 'done', summary: '' },
    ] })], 'private', page);
    const v = await h.run();
    const lines = v.steps[0]!.lines.map((l) => l.text);
    expect(lines).toEqual(expect.arrayContaining(['未上传：这一格要的是照片，不是简历', '未上传：这一格要的是求职信，不是简历', '已上传简历「cv.pdf」']));
    const page2 = h.w.f.pages.get(h.tab.tabId)!;
    const files = (n: string) => (page2.$(`[name="${n}"]`) as unknown as { files: { name: string }[] }).files.length;
    expect([files('photo'), files('cover'), files('cv')]).toEqual([0, 0, 1]);
  });

  it('模型服务额度不足：说一句人话就停，不重试，不把服务端的 JSON 印出来', async () => {
    const quota = '{"error":{"message":"user quota is not enough, user quota: 40827, need quota: 44023","type":"neo_api_error","code":"insufficient_user_quota"}}';
    const h = await harness([() => { throw new ProviderHttpError('api:mine', 403, quota); }]);
    const v = await h.run();
    expect(v.stop).toBe('error');
    expect(v.message).toBe('无法调用模型：模型服务 api:mine 额度不足。请为它充值，或在「设置」中换一个模型服务。');
    expect(h.prompts).toHaveLength(1);
    expect(new ProviderHttpError('x', 429, '{"error":{"code":"insufficient_quota"}}').retryable).toBe(false);
    expect(new ProviderHttpError('x', 429, 'Too Many Requests').retryable).toBe(true);
    expect(new ProviderHttpError('x', 502, '').retryable).toBe(true);
    expect(new ProviderHttpError('x', 401, 'invalid api key').message).toContain('密钥无效');
  });

  it('点名的选项要和资料是一回事：资料「本科」点名「硕士研究生」不选；资料对不上任何选项也不硬选', async () => {
    const h = await harness([
      (p) => ({
        thought: '',
        actions: [
          { do: 'fill', ref: ref(p, '学历'), key: 'edu2.degree', option: '硕士研究生' },
          { do: 'fill', ref: ref(p, '政治面貌'), key: 'gender' },
          { do: 'done', summary: '' },
        ],
      }),
    ]);
    const v = await h.run();
    expect(h.text('#deg1')).toBe('请选择');
    expect(h.val('political')).toBe('');
    expect(v.failed.map((f) => f.why).join('|')).toMatch(/「硕士研究生」与资料中的「本科」不一致/);
  });

  it('字数超了不截断：资料比这一格的上限长就不填', async () => {
    const h = await harness([
      (p) => ({ thought: '', actions: [{ do: 'fill', ref: ref(p, '一句话介绍'), key: 'ans4' }, { do: 'done', summary: '' }] }),
    ]);
    const v = await h.run();
    expect(h.val('oneline')).toBe('');
    expect(v.failed[0]!.why).toMatch(/资料有 14 字，此项最多 10 字/);
  });

  it('提交、下一步、「我已阅读并同意」不点也不勾：模型硬点会被拦在送鼠标事件之前', async () => {
    const h = await harness([
      { thought: '', actions: [{ do: 'click', ref: '@k99', why: '提交' }, { do: 'fill', ref: '@k98', key: 'name.zh' }, { do: 'done', summary: '' }] },
    ]);
    await h.run();
    // 这几颗在表单上根本没有编号（只写着「不能点」），模型只能编一个
    const form = h.prompts[0]!.slice(h.prompts[0]!.indexOf('<<<'), h.prompts[0]!.indexOf('>>>'));
    expect(form).toMatch(/（不能点）提交申请/);
    expect(form).toMatch(/（不能点）下一步/);
    expect(form).toMatch(/（不能勾）我已阅读并同意/);
    expect(form).not.toMatch(/@k\d+ [○●]我已阅读/);
    expect(h.w.f.calls.filter((c) => c === 'host:web-click')).toHaveLength(0);
    expect(h.checked('agree')).toBe(false);
  });

  it('手机号、邮箱不进提示词：资料库里写「不显示」，页面上照抄出来的也换成编号', async () => {
    const h = await harness([
      (p) => ({ thought: '', actions: [{ do: 'fill', ref: ref(p, '手机号码'), key: 'phone' }, { do: 'fill', ref: ref(p, '邮箱'), key: 'email' }] }),
      { thought: '', actions: [{ do: 'done', summary: '' }] },
    ]);
    await h.run();
    expect(h.val('phone')).toBe('13800138000');
    expect(h.prompts.length).toBe(2);
    for (const p of h.prompts) {
      expect(p).not.toContain('13800138000');
      expect(p).not.toContain('zhiyuan.lin@example.com');
    }
    // 页面上照抄出来的号码换成编号；第二步看得见手机号那一格填上了，看到的是「与 phone 一致」
    expect(h.prompts[0]).toContain('当前登录：{phone}');
    expect(h.prompts[1]).toMatch(/@e\d+ 输入框 「手机号码」 = 与 phone 一致/);
    expect(h.prompts[0]).toMatch(/phone 手机=（已存，不显示）/);
  });

  it('敏感级不够（只收公开内容的接入点）：停下、一格不填', async () => {
    const h = await harness([{ thought: '', actions: [{ do: 'done', summary: '' }] }], 'public');
    const v = await h.run();
    expect(v.stop).toBe('error');
    expect(v.message).toMatch(/网申填写/);
    expect(h.prompts).toHaveLength(0);
    expect(h.val('name')).toBe('');
  });

  it('模型服务抖一下（fetch failed）重试，不让填到一半的表停下；连着三次才停', async () => {
    const boom = (): object => { throw new Error('fetch failed'); };
    const h = await harness([
      boom,
      (p) => ({ thought: '', actions: [{ do: 'fill', ref: ref(p, '姓名'), key: 'name.zh' }, { do: 'done', summary: '' }] }),
    ]);
    const v = await h.run();
    expect(v.stop).toBe('done');
    expect(h.val('name')).toBe('林知远');
    ucFormAgent.resetFormAgentRuns();
    const dead = await harness([boom, boom, boom, { thought: '', actions: [{ do: 'done', summary: '' }] }]);
    const v2 = await dead.run();
    expect(v2.stop).toBe('error');
    expect(v2.message).toBe('fetch failed');
  });

  it('城市对级联地区（国家 → 省 → 市）：资料里只写着城市也一列一列点下去；钉着的目录不当选项', async () => {
    const page = `<html><body><ul class="x-anchor" style="position:fixed" data-rect="900,0,100,300"><li class="active" data-rect="900,10,100,20">基础信息</li><li data-rect="900,40,100,20">意向信息</li></ul>
<form><div class="item"><label for="name">姓名</label><input id="name" name="name"></div><div class="item"><span>当前所处地</span><div class="x-cascader" id="loc" style="cursor:pointer" data-rect="10,40,200,24" data-popup="#c1"><span>请选择</span></div></div></form>
<div class="x-cascader-dropdown" style="position:absolute">
<ul class="x-cascader-menu" id="c1" style="display:none" data-rect="300,40,100,100">
  <li class="x-cascader-menu-item" data-rect="300,40,100,20" data-reveal="#c2">中国大陆</li>
  <li class="x-cascader-menu-item" data-rect="300,60,100,20">亚太</li></ul>
<ul class="x-cascader-menu" id="c2" style="display:none" data-rect="410,40,100,100">
  <li class="x-cascader-menu-item" data-rect="410,40,100,20" data-reveal="#c3">浙江省</li>
  <li class="x-cascader-menu-item" data-rect="410,60,100,20">江苏省</li></ul>
<ul class="x-cascader-menu" id="c3" style="display:none" data-rect="520,40,100,100">
  <li class="x-cascader-menu-item" data-rect="520,40,100,20" data-pick="#loc">杭州市</li>
  <li class="x-cascader-menu-item" data-rect="520,60,100,20" data-pick="#loc">宁波市</li></ul>
</div></body></html>`;
    const profile: Profile = { ...PROFILE, fields: { ...PROFILE.fields, city: '杭州' } };
    const w = widgetHost(page);
    const bridge = new HostBrowserBridge(w.host, 0);
    const tab = await bridge.open(URL0);
    const s = scripted([(p) => ({ thought: '', actions: [{ do: 'fill', ref: ref(p, '当前所处地'), key: 'city' }, { do: 'done', summary: '' }] })]);
    let v = await ucFormAgent.startFormAgent(db, bridge, { tabId: tab.tabId, profile });
    const deps: ucFormAgent.FormAgentDeps = { bridge, ...s.opts, sleep: async () => undefined, settleMs: 0 };
    while (!v.done) v = await ucFormAgent.stepFormAgent(db, v.runId, deps);
    expect(v.filled.map((f) => f.value)).toEqual(['中国大陆 / 浙江省 / 杭州市']);
    expect(w.clicked).not.toContain('基础信息');
    expect(w.clicked).not.toContain('意向信息');
    expect(w.f.pages.get(tab.tabId)!.$('#loc span').innerText).toBe('杭州市');
  });

  it('服务端明说请求不对（400）不重试、原话给人看；5xx 和限流照样重试', async () => {
    const bad = (): object => { throw new Error('api:oai 400: {"error":{"message":"context_length_exceeded"}}'); };
    const h = await harness([bad, { thought: '', actions: [{ do: 'done', summary: '' }] }]);
    const v = await h.run();
    expect(v.stop).toBe('error');
    expect(v.message).toContain('context_length_exceeded');
    expect(h.prompts).toHaveLength(1);
    ucFormAgent.resetFormAgentRuns();
    const busy = (): object => { throw new Error('api:oai 502: bad gateway'); };
    const h2 = await harness([
      busy,
      (p) => ({ thought: '', actions: [{ do: 'fill', ref: ref(p, '姓名'), key: 'name.zh' }, { do: 'done', summary: '' }] }),
    ]);
    const v2 = await h2.run();
    expect(v2.stop).toBe('done');
    expect(v2.steps[0]!.lines[0]!.text).toBe('模型服务返回 502，正在重试');
    expect(h2.val('name')).toBe('林知远');
  });

  it('吸顶页头的导航、底部浮条、账号菜单（一排同类的 div，浮着）不是选项；绝对定位的建议列表才是', async () => {
    const page = `<html><body><form><input name="x"></form>
<div class="mpp-header" style="position:fixed" data-rect="0,0,1200,60"><div class="menu-wrapper"><div class="menu-item" data-rect="10,10,60,20">首页</div><div class="menu-item" data-rect="80,10,60,20">职位</div></div></div>
<div class="bottom" style="position:fixed" data-rect="0,700,1200,60"><div class="options-bar"><div class="pill" data-rect="10,710,60,20">筛选</div><div class="pill" data-rect="80,710,60,20">排序</div></div></div>
<div class="acct" style="position:absolute" data-rect="900,60,200,60"><div class="menu-list"><div class="item" data-rect="900,60,200,20">投递记录</div><div class="item" data-rect="900,80,200,20">我的简历</div></div></div>
<div class="sug" style="position:absolute" data-rect="300,100,200,60"><div class="dropdown-results"><div class="row" data-rect="300,100,200,20">本科</div><div class="row" data-rect="300,120,200,20">硕士</div></div></div></body></html>`;
    const w = widgetHost(page);
    const bridge = new HostBrowserBridge(w.host, 0);
    const tab = await bridge.open(URL0);
    const r = (await bridge.exec(tab.tabId, OPTIONS_JS())) as { options: { text: string }[] };
    expect(r.options.map((o) => o.text)).toEqual(['本科', '硕士']);
  });

  it('UD 组件库（字节、飞书招聘）：双下划线类名的下拉选项认得；div 画的年月面板认得，翻页钮只有图标时点抬头切到选年', async () => {
    const months = Array.from({ length: 12 }, (_, i) => `<div class="ud__picker__cell ud__picker-month-panel-cell" data-rect="${500 + (i % 3) * 60},${40 + Math.floor(i / 3) * 30},50,24" data-cell="${i + 1}"><div class="ud__picker__cell__inner">${i + 1}月</div></div>`).join('');
    const years = [2023, 2024, 2025, 2026].map((y, i) => `<div class="ud__picker__cell ud__picker-year-panel-cell" data-rect="${500 + i * 60},40,50,24" data-setyear="${y}">${y}</div>`).join('');
    const page = `<html><body><form>
<div class="item"><label for="name">姓名</label><input id="name" name="name"></div>
<div class="item"><span>学历</span><div class="ud__select" id="deg" style="cursor:pointer" data-rect="10,40,200,24" data-popup="#deg-pop"><span>请选择</span></div></div>
<div class="item"><span>入学时间</span><div class="ud__picker"><input name="start" placeholder="选择月份" readonly data-rect="10,70,200,24" data-panel="#panel"></div></div>
</form>
<div class="ud__select__dropdown" id="deg-pop" style="display:none;position:absolute" data-rect="300,40,200,80"><div class="ud__select__list">
  <div class="ud__select__list__item" data-rect="300,40,200,20" data-pick="#deg">本科</div>
  <div class="ud__select__list__item" data-rect="300,60,200,20" data-pick="#deg">硕士研究生</div>
</div></div>
<div class="ud__dropdown" id="panel" style="display:none;position:absolute" data-year="2026"><div class="ud__picker-date-panel">
  <div class="ud__picker-panel-header"><span class="ud__picker-panel-header-btn x-year-head" style="cursor:pointer" data-rect="500,10,60,20" data-view="#months|#years">2026 年</span>
    <button class="ud__button ud__button--icon" data-rect="600,10,20,20"></button><button class="ud__button ud__button--icon" data-rect="630,10,20,20"></button></div>
  <div class="ud__picker-panel-body" id="months"><div class="ud__picker-panel-body-row">${months}</div></div>
  <div class="ud__picker-panel-body" id="years" style="display:none"><div class="ud__picker-panel-body-row">${years}</div></div>
</div></div></body></html>`;
    const h = await harness([(p) => ({ thought: '', actions: [
      { do: 'fill', ref: ref(p, '学历'), key: 'edu1.degree' },
      { do: 'fill', ref: ref(p, '入学时间'), key: 'edu1.start' },
      { do: 'done', summary: '' },
    ] })], 'private', page);
    const v = await h.run();
    expect(v.steps[0]!.lines.map((l) => l.text)).toEqual(['已选择「学历」：硕士研究生', '已选择「入学时间」：2024-09']);
    expect(h.text('#deg')).toBe('硕士研究生');
    expect(h.val('start')).toBe('2024-09');
  });

  it('UD 的树形多选认得（节点里套着勾选框，字是旁边那一块）；证书框搜「CET-6」不出、换「大学英语六级」再搜', async () => {
    const node = (c: string, y: number, extra = '') => `<div class="ud__tree__node${extra}" data-tree="#city"><label class="ud__checkbox__wrapper"><span class="ud__checkbox"><input type="checkbox" class="ud__checkbox__input"></span></label><div class="ud__tree__node__label" data-rect="300,${y},200,20">${c}</div></div>`;
    const page = `<html><body><form>
<div class="item"><label for="name">姓名</label><input id="name" name="name"></div>
<div class="item"><span>期望工作地点</span><div class="ud__select" id="city" style="cursor:pointer" data-rect="10,40,200,24" data-popup="#city-pop"><span>请选择</span><div class="ud__select__selector" data-rect="520,40,100,20"><span class="ud__tag ud__select__selector__tag" role="option" data-rect="520,40,40,20" id="chip"></span></div></div></div>
<div class="item"><span>证书名称</span><div class="ud__select" id="cert" data-popup="#cert-empty"><span></span><input class="ud__select__selector__search__input" role="combobox" data-rect="10,70,200,24" data-suggest="#cert-pop" data-suggest-q="^大学英语六级$"></div></div>
</form>
<div class="ud__select__dropdown" id="city-pop" style="display:none;position:absolute" data-rect="300,40,200,120"><div class="ud__select__list ud__treeSelect__overlay"><div class="ud__tree">
  ${node('北京', 40)}${node('上海', 60)}${node('深圳', 80, ' ud__tree__node-disabled')}${node('杭州', 100)}
</div></div></div>
<div class="ud__select__dropdown" id="cert-empty" style="display:none;position:absolute" data-rect="300,140,200,30"><div class="ud__select__list__empty">没有找到相关结果</div></div>
<div class="ud__select__dropdown" id="cert-pop" style="display:none;position:absolute" data-rect="300,170,200,40"><div class="ud__select__list">
  <div class="ud__select__list__item" data-rect="300,170,200,20" data-pick="#cert">大学英语六级</div>
</div></div></body></html>`;
    const h = await harness([(p) => ({ thought: '', actions: [
      { do: 'fill', ref: ref(p, '期望工作地点'), key: 'pref.expected_cities' },
      { do: 'fill', ref: ref(p, '证书名称'), key: 'lang1.exam' },
      { do: 'done', summary: '' },
    ] })], 'private', page);
    const v = await h.run();
    expect(v.steps[0]!.lines.map((l) => l.text)).toEqual(['已选择「期望工作地点」：上海 / 杭州', '已选择「证书名称」：大学英语六级']);
    expect(h.text('#city')).toMatch(/^上海、杭州/);
    expect(h.w.f.pages.get(h.tab.tabId)!.document.querySelectorAll('#city-pop input[checked]')).toHaveLength(2);
    expect(h.text('#cert')).toContain('大学英语六级');
  });

  it('证书框只有搜了才有选项：模型点名了选项（「大学英语六级」「CET-6」）也照样打字搜，不因为点了名就不搜（2026-10-14 字节）', async () => {
    const page = `<html><body><form>
<div class="item"><span>证书名称</span><div class="ud__select" id="cert" data-popup="#cert-empty"><span></span><input class="ud__select__selector__search__input" role="combobox" data-rect="10,70,200,24" data-suggest="#cert-pop" data-suggest-q="^大学英语六级$"></div></div>
</form>
<div class="ud__select__dropdown" id="cert-empty" style="display:none;position:absolute" data-rect="300,140,200,30"><div class="ud__select__list__empty">没有找到相关结果</div></div>
<div class="ud__select__dropdown" id="cert-pop" style="display:none;position:absolute" data-rect="300,170,200,40"><div class="ud__select__list">
  <div class="ud__select__list__item" data-rect="300,170,200,20" data-pick="#cert">大学英语六级</div>
</div></div></body></html>`;
    for (const option of ['大学英语六级', 'CET-6']) {
      ucFormAgent.resetFormAgentRuns();
      const h = await harness([(p) => ({ thought: '', actions: [
        { do: 'fill', ref: ref(p, '证书名称'), key: 'lang1.exam', option },
        { do: 'done', summary: '' },
      ] })], 'private', page);
      const v = await h.run();
      expect(v.steps[0]!.lines.map((l) => l.text)).toEqual(['已选择「证书名称」：大学英语六级']);
      expect(h.text('#cert')).toContain('大学英语六级');
    }
  });

  it('社交账号「平台 + 链接」成对：平台里没有「个人网站」，这一行的链接也不填；先给了链接的，同一步里先选平台（2026-10-14 字节）', async () => {
    const opts = (id: string, y: number) => ['微信', 'QQ', 'Github', '知乎'].map((o, k) =>
      `<li class="x-select-option" data-rect="300,${y + k * 20},200,20" data-pick="#${id}">${o}</li>`).join('');
    const page = `<html><body><form>
<div class="item"><span>社交平台</span><div class="x-select" id="p1" style="cursor:pointer" data-rect="10,40,200,24" data-popup="#p1-pop"><span>请选择</span></div></div>
<div class="item"><label for="u1">URL / ID</label><input id="u1" name="u1"></div>
<div class="item"><span>社交平台</span><div class="x-select" id="p2" style="cursor:pointer" data-rect="10,100,200,24" data-popup="#p2-pop"><span>请选择</span></div></div>
<div class="item"><label for="u2">URL / ID</label><input id="u2" name="u2"></div>
</form>
<ul class="x-select-dropdown" id="p1-pop" style="display:none">${opts('p1', 40)}</ul>
<ul class="x-select-dropdown" id="p2-pop" style="display:none">${opts('p2', 200)}</ul></body></html>`;
    const profile: Profile = { ...PROFILE, fields: { ...PROFILE.fields, github: 'https://github.com/x', website: 'https://x.example.com/' } };
    const h = await harness([(p) => ({ thought: '', actions: [
      { do: 'fill', ref: ref(p, 'URL / ID'), key: 'social1.url' },
      { do: 'fill', ref: ref(p, '社交平台'), key: 'social1.platform' },
      { do: 'fill', ref: ref(p, '社交平台', 1), key: 'social2.platform' },
      { do: 'fill', ref: ref(p, 'URL / ID', 1), key: 'social2.url' },
      { do: 'done', summary: '' },
    ] })], 'private', page, profile);
    const v = await h.run();
    expect(v.steps[0]!.lines.map((l) => l.text)).toEqual([
      '已选择「社交平台」：Github',
      '已填写「URL / ID」：https://github.com/x',
      '无法填写「社交平台」：选项中没有与「个人网站」对应的项（可选：微信 / QQ / Github / 知乎）',
      '未填写「URL / ID」：社交平台中没有「个人网站」，这一行的链接不单独填',
    ]);
    expect(h.val('u1')).toBe('https://github.com/x');
    expect(h.val('u2')).toBe('');
  });

  it('社交账号：先给链接、平台还没选（下一步才选）：链接这一步不填，等平台选上', async () => {
    const page = `<html><body><form>
<div class="item"><span>社交平台</span><div class="x-select" id="p1" style="cursor:pointer" data-rect="10,40,200,24" data-popup="#p1-pop"><span>请选择</span></div></div>
<div class="item"><label for="u1">URL / ID</label><input id="u1" name="u1"></div>
</form>
<ul class="x-select-dropdown" id="p1-pop" style="display:none"><li class="x-select-option" data-rect="300,40,200,20" data-pick="#p1">Github</li></ul></body></html>`;
    const profile: Profile = { ...PROFILE, fields: { ...PROFILE.fields, github: 'https://github.com/x' } };
    const h = await harness([
      (p) => ({ thought: '', actions: [{ do: 'fill', ref: ref(p, 'URL / ID'), key: 'social1.url' }] }),
      (p) => ({ thought: '', actions: [{ do: 'fill', ref: ref(p, '社交平台'), key: 'social1.platform' }, { do: 'fill', ref: ref(p, 'URL / ID'), key: 'social1.url' }, { do: 'done', summary: '' }] }),
    ], 'private', page, profile);
    const v = await h.run();
    expect(v.steps[0]!.lines.map((l) => l.text)).toEqual(['未执行']);
    expect(v.steps[1]!.lines.map((l) => l.text)).toEqual(['已选择「社交平台」：Github', '已填写「URL / ID」：https://github.com/x']);
  });

  it('树形选择里勾过的、禁用的节点：标成已选、不可选', async () => {
    const page = `<html><body><form><input name="x"></form>
<div style="position:absolute"><div class="ud__tree">
<div class="ud__tree__node"><label><input type="checkbox" checked></label><div class="ud__tree__node__label" data-rect="300,40,200,20">上海</div></div>
<div class="ud__tree__node ud__tree__node-disabled"><label><input type="checkbox"></label><div class="ud__tree__node__label" data-rect="300,60,200,20">深圳</div></div>
<div class="ud__tree__node"><label><input type="checkbox"></label><div class="ud__tree__node__label" data-rect="300,80,200,20">杭州</div></div>
</div></div></body></html>`;
    const w = widgetHost(page);
    const bridge = new HostBrowserBridge(w.host, 0);
    const tab = await bridge.open(URL0);
    const r = (await bridge.exec(tab.tabId, OPTIONS_JS())) as { options: { text: string; sel?: boolean; off?: boolean }[] };
    expect(r.options.map((o) => [o.text, Boolean(o.sel), Boolean(o.off)])).toEqual([['上海', true, false], ['深圳', false, true], ['杭州', false, false]]);
  });

  it('弹层探针（调试用）在页面里跑得通：交回浮着的块往下几层的标签、类名、字', async () => {
    const page = `<html><body><form><input name="x"></form>
<div class="ud__select-popup" style="position:absolute" data-rect="300,40,200,120"><div class="ud__select-option" data-rect="300,40,200,20">本科</div><div class="ud__select-option" data-rect="300,60,200,20">硕士</div></div></body></html>`;
    const w = widgetHost(page);
    const bridge = new HostBrowserBridge(w.host, 0);
    const tab = await bridge.open(URL0);
    const r = (await bridge.exec(tab.tabId, POPUP_PROBE_JS)) as { roots: string[] };
    expect(r.roots.join('\n')).toMatch(/div\.ud__select-popup\n {2}div\.ud__select-option "本科"/);
  });

  it('钉在页面上的目录、锚点导航不是弹层选项（腾讯校招的简历页左边那一列）', async () => {
    const page = `<html><body><ul class="x-anchor-menu" style="position:fixed" data-rect="900,0,100,300">
<li data-rect="900,10,100,20">基础信息</li><li data-rect="900,40,100,20">意向信息</li></ul>
<div style="position:absolute"><ul class="menu" data-rect="300,40,100,60"><li data-rect="300,40,100,20">杭州</li><li data-rect="300,60,100,20">上海</li></ul></div>
<form><input name="x"></form></body></html>`;
    const w = widgetHost(page);
    const bridge = new HostBrowserBridge(w.host, 0);
    const tab = await bridge.open(URL0);
    const r = (await bridge.exec(tab.tabId, OPTIONS_JS())) as { options: { text: string }[] };
    expect(r.options.map((o) => o.text)).toEqual(['杭州', '上海']);
  });

  it('选日的日期框、资料只写到月：不编日子，也不当成「已选择」（选日的面板点了月份只是回到选日）', async () => {
    const days = Array.from({ length: 30 }, (_, i) => `<td class="x-picker-cell x-picker-cell-in-view" title="2025-09-${String(i + 1).padStart(2, '0')}" data-rect="${500 + (i % 7) * 30},${60 + Math.floor(i / 7) * 22},28,20">${i + 1}</td>`).join('');
    const months = Array.from({ length: 12 }, (_, i) => `<td class="x-picker-cell x-picker-cell-in-view" title="2025-${String(i + 1).padStart(2, '0')}" data-rect="${500 + i * 30},60,28,20" data-view="#dmonths|#ddays">${i + 1}月</td>`).join('');
    const page = `<html><body><form>
<div class="item"><label for="name">姓名</label><input id="name" name="name"></div>
<div class="item"><span>起止时间</span><div class="x-picker"><input name="estart" placeholder="选择日期" readonly data-rect="10,70,200,24" data-panel="#dpanel"></div></div>
</form>
<div class="x-picker-dropdown" id="dpanel" style="display:none">
  <div class="x-picker-header"><button class="x-picker-prev-btn" data-rect="500,10,20,20"></button><button class="x-picker-year-btn" data-rect="530,10,60,20">2025年</button><button class="x-picker-month-btn" data-rect="600,10,40,20" data-view="#ddays|#dmonths">9月</button></div>
  <table id="ddays"><tbody><tr>${days}</tr></tbody></table>
  <table id="dmonths" style="display:none"><tbody><tr>${months}</tr></tbody></table>
</div></body></html>`;
    const profile: Profile = { ...PROFILE, records: { ...PROFILE.records, education: [{ ...PROFILE.records.education[0]!, start_at: '2025-09' }] } };
    const w = widgetHost(page);
    const bridge = new HostBrowserBridge(w.host, 0);
    const tab = await bridge.open(URL0);
    const s = scripted([(p) => ({ thought: '', actions: [{ do: 'fill', ref: ref(p, '起止时间'), key: 'edu1.start' }, { do: 'done', summary: '' }] })]);
    let v = await ucFormAgent.startFormAgent(db, bridge, { tabId: tab.tabId, profile });
    const deps: ucFormAgent.FormAgentDeps = { bridge, ...s.opts, sleep: async () => undefined, settleMs: 0 };
    while (!v.done) v = await ucFormAgent.stepFormAgent(db, v.runId, deps);
    expect(v.filled.map((f) => f.key)).not.toContain('edu1.start');
    expect(v.failed.map((f) => f.why)).toContain('页面需要选择具体日期，资料中只写到月份');
    expect((w.f.pages.get(tab.tabId)!.$('[name="estart"]') as unknown as { value: string }).value).toBe('');
  });

  it('英文表（Greenhouse 那样）：手机号外面包着区号组件也是输入框；react-select 选上的字是那一格的值；展开钮不单列一行', async () => {
    const page = `<html><body><form>
<div class="field-wrapper"><label for="first_name">First Name*</label><input id="first_name" name="first_name"></div>
<fieldset class="phone-input">
  <div class="select__container"><label id="country-label">Country*</label>
    <div class="select-shell"><div class="select__control" data-rect="10,40,300,30"><div class="select__value-container"><div class="select__placeholder">Select...</div>
      <div class="select__input-container"><input id="country" class="select__input" role="combobox" aria-labelledby="country-label"></div></div>
      <div class="select__indicators"><button type="button" aria-label="Toggle flyout" style="cursor:pointer" data-rect="290,40,20,30"></button></div></div></div></div>
  <div class="phone-input__phone"><div class="iti iti--allow-dropdown"><input id="phone" name="phone" type="tel" aria-label="Phone"></div></div>
</fieldset>
<div class="select__container"><div id="sex-select-label">Gender</div>
  <div class="select-shell"><div class="select__control" data-rect="10,120,300,30"><div class="select__value-container"><div class="select__single-value">Male</div>
    <div class="select__input-container"><input id="gender" class="select__input" role="combobox" aria-labelledby="sex-select-label"></div></div>
    <div class="select__indicators"><button type="button" aria-label="Toggle flyout" style="cursor:pointer" data-rect="290,120,20,30"></button></div></div></div></div>
</form></body></html>`;
    const h = await harness([(p) => ({ thought: '', actions: [{ do: 'fill', ref: ref(p, '「Phone」'), key: 'phone' }, { do: 'done', summary: '' }] })], 'private', page);
    await h.run();
    const form = h.prompts[0]!.slice(h.prompts[0]!.indexOf('<<<'), h.prompts[0]!.indexOf('>>>'));
    expect(form).toMatch(/@e\d+ 输入框 「Phone」/);
    expect(form).toMatch(/「Gender」 =「Male」/);
    expect(form).toMatch(/「Country\*?」 空/);
    expect(form).not.toContain('Toggle flyout');
    expect(form).not.toMatch(/^ {2}(Male|Select\.\.\.)$/m);
    expect(h.val('phone')).toBe('13800138000');
  });

  it('边打边出建议的框（Lever 的地点）：英文表上用英文搜，点和资料是同一个地方的那一项，不点同名的美国小镇；单独一行的「✱」不当字段名', async () => {
    const page = `<html><body><form><ul>
<li class="application-question"><label><div class="application-label"><div class="text">Current location</div><div class="required">✱</div></div>
<div class="application-field"><input name="location" class="location-input" type="text" data-suggest="#locdd" data-suggest-q="^Shanghai$">
<div id="locdd" data-dd class="dropdown-container" style="position:absolute;display:none"><div class="dropdown-results">
<div class="dropdown-location" data-rect="10,100,300,20" data-fill="[name=location]">Shanghai, AL, USA</div>
<div class="dropdown-location" data-rect="10,120,300,20" data-fill="[name=location]">Shanghai, Shanghai Municipality, Shanghai, CHN</div>
<div class="dropdown-location" data-rect="10,140,300,20" data-fill="[name=location]">Shanghai, NC, USA</div>
</div></div></div></label></li>
<li class="application-question"><div class="application-label">University</div><div class="required">✱</div>
<div class="application-field"><input name="uni" type="text" required></div></li>
<li><div>手机号码</div><div>+86</div><input name="mobile" required></li>
</ul></form></body></html>`;
    const h = await harness([(p) => ({ thought: '', actions: [{ do: 'fill', ref: ref(p, 'Current location'), key: 'city' }, { do: 'done', summary: '' }] })], 'private', page);
    const v = await h.run();
    expect(h.val('location')).toBe('Shanghai, Shanghai Municipality, Shanghai, CHN');
    expect(v.steps[0]!.lines[0]!.text).toBe('已选择「Current location」：Shanghai, Shanghai Municipality, Shanghai, CHN');
    const form = h.prompts[0]!.slice(h.prompts[0]!.indexOf('<<<'), h.prompts[0]!.indexOf('>>>'));
    expect(form).not.toContain('Shanghai, AL, USA');
    expect(v.requiredEmpty).not.toContain('未命名的一项');
    expect(v.requiredEmpty).toContain('手机号码');
    expect(v.requiredEmpty).not.toContain('+86');
  });

  it('手机区号（「China +86」，选完外壳上只写「+86」）：点名「China」认得是它，选完只显示一截也算选上；点了外壳没变（本来就写着的字）不算', async () => {
    const page = (show: boolean) => `<html><body><form>
<div class="item"><label for="name">姓名</label><input id="name" name="name"></div>
<div class="item"><span>Country</span><div class="x-select" id="cty" style="cursor:pointer" data-rect="10,40,200,24" data-popup="#cty-pop"><span>${show ? 'Select...' : '+86'}</span></div></div>
</form>
<ul class="x-select-dropdown" id="cty-pop" style="display:none">
  <li class="x-select-option" data-rect="300,40,200,20" data-pick="#cty" data-show-as="+1">United States +1</li>
  <li class="x-select-option" data-rect="300,60,200,20" ${show ? 'data-pick="#cty" data-show-as="+86"' : ''}>China +86</li>
  <li class="x-select-option" data-rect="300,80,200,20" data-pick="#cty" data-show-as="+852">Hong Kong SAR China +852</li>
</ul></body></html>`;
    const pickChina = (p: string) => ({ thought: '', actions: [{ do: 'fill', ref: ref(p, 'Country'), key: 'country', option: 'China' }, { do: 'done', summary: '' }] });
    const h = await harness([pickChina], 'private', page(true));
    const v = await h.run();
    expect(v.steps[0]!.lines[0]!.text).toBe('已选择「Country」：China +86');
    expect(h.text('#cty')).toBe('+86');
    ucFormAgent.resetFormAgentRuns();
    const h2 = await harness([pickChina], 'private', page(false));
    const v2 = await h2.run();
    expect(v2.steps[0]!.lines[0]!.text).toBe('无法填写「Country」：已点击「China +86」，但页面没有显示');
  });

  it('页面把手机号排了版（「138 0013 8000」）算收下了；改成别的号码不算', async () => {
    const run = async (to: (v: string) => string) => {
      ucFormAgent.resetFormAgentRuns();
      const h = await harness([(p) => ({ thought: '', actions: [{ do: 'fill', ref: ref(p, '手机号码'), key: 'phone' }, { do: 'done', summary: '' }] })]);
      const el = h.w.f.pages.get(h.tab.tabId)!.$('[name="phone"]') as unknown as StubElement & { value: string };
      el.addEventListener('input', () => { el.value = to(el.value); });
      return h.run();
    };
    const ok = await run((v) => v.replace(/^(\d{3})(\d{4})(\d{4})$/, '$1 $2 $3'));
    expect(ok.filled.map((f) => f.key)).toContain('phone');
    const bad = await run((v) => v.slice(0, 7));
    expect(bad.filled.map((f) => f.key)).not.toContain('phone');
    expect(bad.failed.map((f) => f.why)).toContain('页面没有收下填入的内容');
  });

  it('同一格、同一条资料、原因不会变（选日的框、资料只到月）：下一步不再开面板重试', async () => {
    const days = Array.from({ length: 30 }, (_, i) => `<td class="x-picker-cell x-picker-cell-in-view" title="2025-09-${String(i + 1).padStart(2, '0')}" data-rect="${500 + (i % 7) * 30},${60 + Math.floor(i / 7) * 22},28,20">${i + 1}</td>`).join('');
    const page = `<html><body><form>
<div class="item"><label for="name">姓名</label><input id="name" name="name"></div>
<div class="item"><span>起止时间</span><div class="x-picker"><input name="estart" placeholder="选择日期" readonly data-rect="10,70,200,24" data-panel="#dpanel"></div></div>
</form>
<div class="x-picker-dropdown" id="dpanel" style="display:none">
  <div class="x-picker-header"><button class="x-picker-year-btn" data-rect="530,10,60,20">2025年</button></div>
  <table id="ddays"><tbody><tr>${days}</tr></tbody></table>
</div></body></html>`;
    const again = (p: string) => ({ thought: '', actions: [{ do: 'fill', ref: ref(p, '起止时间'), key: 'edu1.start' }, { do: 'fill', ref: ref(p, '姓名'), key: 'name.zh' }] });
    const h = await harness([again, again, { thought: '', actions: [{ do: 'done', summary: '' }] }], 'private', page);
    await h.run();
    const steps = h.view().steps;
    expect(steps[0]!.lines[0]!.text).toBe('无法填写「起止时间」：页面需要选择具体日期，资料中只写到月份');
    const clicksAfterFirst = h.w.clicked.length;
    expect(steps[1]!.lines[0]!.text).toBe('未再尝试「起止时间」：页面需要选择具体日期，资料中只写到月份');
    expect(h.w.clicked.length).toBe(clicksAfterFirst);
    expect(h.prompts[2]).toContain('原因不会变');
  });

  it('组件库下拉框读的是显示出来的字：藏着的候选项不当成已选的值；多选的小标签是那一格的值，不是正文', async () => {
    const page = `<html><body><form>
<div class="item"><span>学校名称 *</span>
  <div class="el-select" style="cursor:pointer" data-rect="10,40,200,24">
    <div class="el-input"><input class="el-input__inner" readonly value="浙江大学"></div>
    <div class="el-select-dropdown" style="display:none"><ul><li class="el-select-dropdown__item">浙江工业大学</li><li class="el-select-dropdown__item">浙江大学</li><li class="el-select-dropdown__item">浙江大学城市学院</li></ul></div>
  </div></div>
<div class="item"><span>期望工作城市 *</span>
  <div class="el-select">
    <div class="el-select__tags"><span><span class="el-tag el-tag--info"><span class="el-select__tags-text">上海</span><i class="el-tag__close"></i></span><span class="el-tag el-tag--info"><span class="el-select__tags-text">杭州</span><i class="el-tag__close"></i></span></span></div>
    <div class="el-input"><input class="el-input__inner" name="cities" required></div>
  </div></div>
<div class="item"><span>证书名称</span>
  <div class="el-select" style="cursor:pointer" data-rect="10,100,200,24">
    <div class="el-input"><input class="el-input__inner" readonly value="大学英语六级"></div>
  </div></div>
</form></body></html>`;
    const h = await harness([{ thought: '', actions: [{ do: 'done', summary: '' }] }], 'private', page);
    const v = await h.run();
    const form = h.prompts[0]!.slice(h.prompts[0]!.indexOf('<<<'), h.prompts[0]!.indexOf('>>>'));
    expect(form).not.toContain('浙江工业大学');
    expect(form).toMatch(/下拉框 = 与 edu1\.school 一致/);
    expect(form).toMatch(/下拉框 = 与 pref\.expected_cities 一致/);
    // 别名也算一致：资料里写的是 CET-6，页面上是「大学英语六级」
    expect(form).toMatch(/下拉框 = 与 lang1\.exam 一致/);
    expect(form).not.toMatch(/^ {2}上海$/m);
    expect(v.requiredEmpty).not.toContain('期望工作城市');
    // 核对读回的也是显示出来的字：藏着的候选项里有「浙江大学」不等于选上了
    const back = (await h.bridge.exec(h.tab.tabId, READ_REFS_JS(['@k1']))) as Record<string, { value: string; input?: string }>;
    expect(back['@k1']).toMatchObject({ value: '', input: '浙江大学' });
  });

  it('同一条资料填进去并核对过两次就不再填（自绘控件不把值放进输入框，模型会一步一步重填）', async () => {
    const again = (p: string) => ({ thought: '', actions: [{ do: 'fill', ref: ref(p, '姓名'), key: 'name.zh' }] });
    const h = await harness([again, again, again, again, again, again]);
    const v = await h.run();
    expect(v.filled.filter((f) => f.key === 'name.zh')).toHaveLength(2);
    expect(v.stop).toBe('stuck');
  });

  it('连着三次回复不合格式就停；动作表外的动作（submit）不执行', async () => {
    const h = await harness([
      '我觉得应该先填姓名',
      { thought: '', actions: [{ do: 'submit', ref: '@k1' }] },
      { thought: '', actions: [] },
    ]);
    const v = await h.run();
    expect(v.stop).toBe('invalid');
    expect(h.w.f.calls.filter((c) => c === 'host:web-click')).toHaveLength(0);
  });

  it('真用时（读个人资料文件）填完存快照：每一格用的哪条资料、哪些是预先做好的决定；不提交', async () => {
    const w = widgetHost();
    const bridge = new HostBrowserBridge(w.host, 0);
    const tab = await bridge.open(URL0);
    // 个人资料文件写成合成资料
    // JSON 也是合法的 YAML
    fs.writeFileSync(path.join(dir, 'facts', 'profile.yaml'), JSON.stringify(PROFILE, null, 2));
    const s = scripted([
      (p) => ({ thought: '', actions: [{ do: 'fill', ref: ref(p, '姓名'), key: 'name.zh' }, { do: 'fill', ref: ref(p, '期望薪资'), key: 'ans3' }, { do: 'done', summary: '' }] }),
    ]);
    let v = await ucFormAgent.startFormAgent(db, bridge, { tabId: tab.tabId, jobHint: null });
    while (!v.done) v = await ucFormAgent.stepFormAgent(db, v.runId, { bridge, ...s.opts, sleep: async () => undefined, settleMs: 0 });
    expect(v.fillId).not.toBeNull();
    const row = db.prepare('SELECT snapshot_sha256 sha FROM form_fills WHERE id = ?').get(v.fillId) as { sha: string };
    const doc = JSON.parse(fs.readFileSync(artifactPath(row.sha, 'form.json'), 'utf8'));
    expect(doc.by).toBe('form-agent');
    expect(doc.submitted).toBe(false);
    expect(doc.fields).toEqual(expect.arrayContaining([
      expect.objectContaining({ key: 'name.zh', value: '林知远', source: 'profile' }),
      expect.objectContaining({ key: 'ans3', value: '面议', source: 'answer', decision: true }),
    ]));
  });
});

describe('范围日期：开始要等结束选了才生效', () => {
  it('两头都选了：两格都算填上；只选了开始就停：开始那一格记成没生效，不算填上', async () => {
    const both = await harness([
      (p) => ({ thought: '', actions: [
        { do: 'fill', ref: ref(p, '开始月份'), key: 'proj1.start' },
        { do: 'fill', ref: ref(p, '结束月份'), key: 'proj1.end' },
        { do: 'done', summary: '' },
      ] }),
    ]);
    const v1 = await both.run();
    expect(both.val('pstart')).toBe('2024-10');
    expect(both.val('pend')).toBe('2025-03');
    expect(v1.filled.map((f) => f.key)).toEqual(expect.arrayContaining(['proj1.start', 'proj1.end']));
    expect(v1.failed).toEqual([]);
    ucFormAgent.resetFormAgentRuns();

    const half = await harness([
      (p) => ({ thought: '', actions: [{ do: 'fill', ref: ref(p, '开始月份'), key: 'proj1.start' }, { do: 'done', summary: '' }] }),
    ]);
    const v2 = await half.run();
    expect(half.val('pstart')).toBe('');
    expect(v2.filled.map((f) => f.key)).not.toContain('proj1.start');
    expect(v2.failed.map((f) => f.why).join('|')).toMatch(/选择后没有生效/);
  });
});

describe('资料库与选项匹配（确定性的那一半）', () => {
  const lib = buildLibrary(PROFILE);
  const get = (k: string) => lib.find((x) => x.key === k)!;

  it('摊平：教育经历带学位、实习单列、偏好是决策、手机不显示、籍贯拆段', () => {
    expect(get('edu1.degree_title').value).toBe('硕士');
    expect(get('edu2.degree_title').value).toBe('学士');
    expect(get('intern1.company').value).toBe('示例科技（上海）有限公司');
    expect(lib.some((x) => x.key.startsWith('work'))).toBe(false);
    expect(get('pref.intern_days')).toMatchObject({ value: '5', decision: true });
    expect(get('phone')).toMatchObject({ secret: true, personal: true });
    expect(get('hometown').parts).toEqual(['浙江', '杭州']);
    expect(get('ans3').decision).toBe(true);
    expect(get('ans1').decision).toBe(false);
  });

  it('期望城市以求职偏好（评分用的那份）为准；偏好里明写了的照偏好', () => {
    const noPref = { ...PROFILE, preferences: { ...PROFILE.preferences, expected_cities: [] } };
    expect(buildLibrary(noPref, { cities: ['杭州', '上海'] }).find((x) => x.key === 'pref.expected_cities')).toMatchObject({ value: '杭州、上海', parts: ['杭州', '上海'] });
    expect(buildLibrary(PROFILE, { cities: ['北京'] }).find((x) => x.key === 'pref.expected_cities')!.value).toBe('上海、杭州');
    expect(buildLibrary(noPref).some((x) => x.key === 'pref.expected_cities')).toBe(false);
  });

  it('点输入框外面那层只放行写字的框：单选、勾选、文件框、按钮照旧不点', () => {
    expect(clickVeto({ tag: 'input', type: 'text', text: '' }, { field: true })).toBeNull();
    expect(clickVeto({ tag: 'input', type: 'text', text: '' })).not.toBeNull();
    for (const type of ['radio', 'checkbox', 'file', 'submit', 'button']) expect(clickVeto({ tag: 'input', type, text: '' }, { field: true })).not.toBeNull();
    expect(clickVeto({ tag: 'label', text: '本人承诺以上所填信息真实准确，如有虚假愿承担一切后果', toggle: true })).not.toBeNull();
  });

  it('Escape 只收起东西：页面脚本里没有回车（有的表单在输入框上听回车就提交）', () => {
    for (const js of [ESCAPE_JS, TYPE_FOCUSED_JS('x'), OPTIONS_JS(), DATE_PANEL_JS]) expect(js).not.toMatch(/Enter|keyCode:\s*13/);
  });

  it('日期格式：只写到月的不编一个 1 号；至今不拆年月', () => {
    expect(formatDate('2024-09', 'ym.')).toEqual({ value: '2024.09' });
    expect(formatDate('2024-09', 'ym年')).toEqual({ value: '2024年09月' });
    expect(formatDate('2024-09', 'ymd-')).toEqual({ error: expect.stringMatching(/只写到月/) });
    expect(formatDate('至今', 'y')).toEqual({ error: expect.any(String) });
  });

  it('姓名拆开、国家、英文城市：拆得准才拆；英文地点只认同一个地方；选项带补充说明也认别名', () => {
    expect(splitZhName('林知远')).toEqual({ family: '林', given: '知远' });
    expect(splitZhName('欧阳娜娜')).toEqual({ family: '欧阳', given: '娜娜' });
    expect(splitZhName('迪丽热巴·迪力木拉提')).toBeNull();
    expect(splitEnName('Zhiyuan Lin', '林')).toEqual({ first: 'Zhiyuan', last: 'Lin' });
    expect(splitEnName('Lin Zhiyuan', '林')).toEqual({ first: 'Zhiyuan', last: 'Lin' });
    expect(splitEnName('Liang Yang', '杨')).toEqual({ first: 'Liang', last: 'Yang' });
    expect(splitEnName('LIN Zhiyuan')).toEqual({ first: 'Zhiyuan', last: 'LIN' });
    expect(splitEnName('Zhiyuan Lin')).toBeNull();
    const lib = buildLibrary(SAMPLE_PROFILE);
    const v = (k: string) => lib.find((x) => x.key === k)?.value;
    expect([v('name.family'), v('name.given'), v('name.en_first'), v('name.en_last'), v('country'), v('city.en')]).toEqual(['林', '知远', 'Zhiyuan', 'Lin', '中国', 'Shanghai']);
    expect(matchOption('上海', ['Shanghai, AL, USA', 'Shanghai, Shanghai Municipality, Shanghai, CHN', 'Shanghai, NC, USA'])).toEqual({ index: 1 });
    expect(matchOption('上海', ['Shanghai, North Carolina, United States', 'Shanghai, China'])).toEqual({ index: 1 });
    expect(matchOption('杭州', ['Hangzhou, Zhejiang, China'])).toEqual({ index: 0 });
    expect(matchOption('台州', ['Taizhou, Jiangsu, China'])).toHaveProperty('error');
    expect(matchOption('上海', ['Shanghai, AL, USA'])).toHaveProperty('error');
    expect(matchOption('中国', ['China +86', 'Hong Kong SAR China +852', 'Macao SAR China +853'])).toEqual({ index: 0 });
    // 资料只有区号、选项把国家写在前面（腾讯校招）：区号一字不差才算，+86 不认 +886 / +852
    const tencent = ['中国+86', '中国香港+852', '中国澳门+853', '中国台湾+886', '美国+1', '安圭拉+1264'];
    expect(matchOption('+86', tencent)).toEqual({ index: 0 });
    expect(matchOption('+86', tencent, { hint: '中国+86' })).toEqual({ index: 0 });
    expect(matchOption('+86', ['China (+86)', 'Taiwan (+886)'])).toEqual({ index: 0 });
    expect(matchOption('+1', tencent)).toEqual({ index: 4 });
    expect(matchOption('+1264', tencent)).toEqual({ index: 5 });
    // 字节「学历类型」把统招和学习形式并成一格：两项都写了才有这一条，缺一项不猜
    const edu = (x: Partial<Profile['records']['education'][number]>) => buildLibrary({ ...SAMPLE_PROFILE, records: { ...SAMPLE_PROFILE.records,
      education: [{ ...SAMPLE_PROFILE.records.education[0]!, ...x }] } }).find((i) => i.key === 'edu1.enroll_type')?.value;
    expect(edu({ is_statutory: true, study_mode: '全日制' })).toBe('统招全日制');
    expect(edu({ is_statutory: true, study_mode: '非全日制' })).toBe('统招非全日制');
    expect(edu({ is_statutory: true, study_mode: undefined })).toBeUndefined();
    expect(edu({ is_statutory: undefined, study_mode: '全日制' })).toBeUndefined();
    const bd = ['海外及港澳台', '统招全日制', '统招非全日制', '自考', '其他'];
    expect(matchOption('统招全日制', bd)).toEqual({ index: 1 });
    expect('error' in matchOption('+86', ['中国台湾+886', '中国香港+852'])).toBe(true);
    expect('error' in matchOption('+86', tencent, { hint: '中国台湾+886' })).toBe(true);
    expect(matchOption('英语', ['English (ENG)', 'Spanish (SPA)'])).toEqual({ index: 0 });
  });

  it('国内网申常问的那几格（腾讯、字节真跑出来的）：区号、社交平台、证件、GPA 拆两格、实验室 / 导师 / 论文、掌握程度、竞赛描述', () => {
    const p: Profile = {
      ...SAMPLE_PROFILE,
      fields: { ...SAMPLE_PROFILE.fields, phone: '138 0013 8000', github: 'https://github.com/x', linkedin: 'https://linkedin.com/in/x', 'id.type': '居民身份证', 'id.number': '330100200001010000', qq: '12345' },
      records: {
        ...SAMPLE_PROFILE.records,
        education: [{ ...SAMPLE_PROFILE.records.education[0]!, gpa: '3.6/4.0', lab: '分布式系统实验室', advisor: '张三', papers: '某某论文，某会议，第一作者' }],
        language: [{ language: '英语', level: '熟练', exam: 'CET-6', score: '560', expires_at: null }],
        award: [{ name: 'ACM 区域赛', level: '银奖', issued_at: '2024-11', description: '三人一队，负责图论题' }],
      },
    };
    const lib = buildLibrary(p);
    const get = (k: string) => lib.find((x) => x.key === k);
    expect(get('phone.area_code')?.value).toBe('+86');
    expect([get('social1.platform')?.value, get('social1.url')?.value, get('social2.platform')?.value]).toEqual(['GitHub', 'https://github.com/x', 'LinkedIn']);
    // 证件类型照给模型看，号码和 QQ 不给
    expect(get('id.type')).toMatchObject({ value: '居民身份证', secret: false });
    expect(get('id.number')?.secret).toBe(true);
    expect(get('qq')?.secret).toBe(true);
    expect([get('edu1.gpa_score')?.value, get('edu1.gpa_base')?.value]).toEqual(['3.6', '4.0']);
    expect([get('edu1.lab')?.value, get('edu1.advisor')?.value, get('edu1.papers')?.value]).toEqual(['分布式系统实验室', '张三', '某某论文，某会议，第一作者']);
    expect(get('lang1.level')?.value).toBe('熟练');
    expect(get('award1.description')?.value).toBe('三人一队，负责图论题');
    // 不是内地手机号不给区号；GPA 不是「x/y」不拆
    const other = buildLibrary({ ...p, fields: { ...p.fields, phone: '+1 415 555 0100' }, records: { ...p.records, education: [{ ...p.records.education[0]!, gpa: '前 10%' }] } });
    expect(other.some((x) => x.key === 'phone.area_code' || x.key === 'edu1.gpa_base')).toBe(false);
  });

  it('选项：同义、地名、数字认得；包含关系不算（另一所学校、相反的回答）；挑不出来不挑', () => {
    expect(matchOption('硕士', ['请选择', '本科', '硕士研究生'])).toEqual({ index: 2 });
    expect(matchOption('浙江', ['北京市', '浙江省'])).toEqual({ index: 1 });
    expect(matchOption('5', ['3天', '5天', '5天以上'])).toEqual({ index: 1 });
    expect(matchOption('CET-6', ['大学英语四级', '大学英语六级'])).toEqual({ index: 1 });
    expect('error' in matchOption('浙江大学', ['浙江大学城市学院'])).toBe(true);
    expect('error' in matchOption('是', ['不是', '否'], { bool: true })).toBe(true);
    expect('error' in matchOption('全日制', ['非全日制'])).toBe(true);
    expect('error' in matchOption('硕士', ['学术硕士', '专业硕士'])).toBe(true);
    // 模型点名：范围认得，对不上的不认
    expect(matchOption('6', ['3个月', '3-6个月', '6个月以上'], { hint: '3-6个月' })).toEqual({ index: 1 });
    expect('error' in matchOption('6', ['3个月', '3-6个月'], { hint: '3个月' })).toBe(true);
    expect(sameAnswer('浙江大学', '浙江大学（985）')).toBe(true);
  });
});
