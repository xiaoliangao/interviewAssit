import { describe, expect, it } from 'vitest';
import {
  FILL_JS,
  OUTLINE_JS,
  READ_LOCATION_JS,
  READ_TEXT_JS,
  SCROLL_JS,
  SNAPSHOT_JS,
  UPLOAD_JS,
  assertRef,
  type ElementRef,
} from '@assit/core';
import { HTMLInputElement as StubInput, stubPage } from './dom-stub.js';

/**
 * 内置浏览器在页面里跑的那几段 JS（packages/core/src/web/scripts.ts）。
 *
 * 用 Node vm + 手写 DOM 桩跑，不起浏览器：这几段脚本的正确性是「选对节点、
 * 写对值、派对事件、读回来」，和渲染引擎无关。macOS 上真跑一遍在外壳的 `--web-check`。
 */

const FORM = `<!doctype html><html><head><title>合成网申表</title></head><body>
<form>
  <label for="name">姓名</label><input id="name" name="name" required>
  <label>手机号码 <input name="phone" type="tel" placeholder="请输入手机号"></label>
  <div class="row"><span>邮箱地址</span><input name="email" aria-label="电子邮箱"></div>
  <div class="row"><span>毕业院校</span><input name="school"></div>
  <label for="degree">学历</label>
  <select id="degree" name="degree"><option value="">请选择</option><option value="bk">本科</option><option value="ss">硕士</option></select>
  <p>自我评价</p><textarea name="intro" placeholder="不超过 500 字"></textarea>
  <input type="file" name="resume" accept=".pdf">
  <input type="hidden" name="csrf" value="x">
  <input type="checkbox" name="agree">
  <label>到岗时间 <select name="start"><option value="">请选择</option><option>一周内</option><option>一个月内</option></select></label>
  <div class="row"><span>出生年月</span><select name="year"><option>2003</option><option>2004</option></select><select name="month"><option>1</option><option>2</option></select></div>
  <button type="submit">提交</button>
</form></body></html>`;

describe('SNAPSHOT_JS：可填的控件、ref、label 的三种取法', () => {
  it('只收 input / textarea / select；隐藏框和按钮不给 ref', () => {
    const page = stubPage(FORM);
    const els = page.run<ElementRef[]>(SNAPSHOT_JS());
    expect(els.map((e) => e.name)).toEqual(
      ['name', 'phone', 'email', 'school', 'degree', 'intro', 'resume', 'agree', 'start', 'year', 'month']);
    expect(els.map((e) => e.ref).slice(0, 3)).toEqual(['@e1', '@e2', '@e3']);
    expect(els.at(-1)!.ref).toBe('@e11');
    // 拿不到 ref 就点不了 —— 「不点页面按钮」在这里就落了地
    expect(els.some((e) => e.tag === 'button')).toBe(false);
  });

  it('label：<label for> / 包裹的 label（不含控件自己的字）/ aria-label', () => {
    const els = stubPage(FORM).run<ElementRef[]>(SNAPSHOT_JS());
    const by = (n: string): ElementRef => els.find((e) => e.name === n)!;
    expect(by('name').label).toBe('姓名');
    expect(by('phone').label).toBe('手机号码');
    expect(by('email').label).toBe('电子邮箱');
    expect(by('degree').label).toBe('学历');
    expect(by('degree').options).toEqual(['请选择', '本科', '硕士']);
    // 包裹 label 的 textContent 里带着全部选项；label 不该把它们算进去
    expect(by('start').label).toBe('到岗时间');
  });

  it('nearby：前一个兄弟里的短文本；必填、占位符、类型都带上', () => {
    const els = stubPage(FORM).run<ElementRef[]>(SNAPSHOT_JS());
    const by = (n: string): ElementRef => els.find((e) => e.name === n)!;
    expect(by('school').label).toBeUndefined();
    expect(by('school').nearby).toBe('毕业院校');
    expect(by('intro').nearby).toBe('自我评价');
    // 旁边是另一个下拉框时，字段名在父节点里；另一个框的选项不算
    expect(by('year').nearby).toBe('出生年月');
    expect(by('month').nearby).toBe('出生年月');
    expect(by('name').required).toBe(true);
    expect(by('phone')).toMatchObject({ type: 'tel', placeholder: '请输入手机号' });
    expect(by('resume').type).toBe('file');
  });

  it('元素上记 data-cv-ref；再 snapshot 一次，旧 ref 先全部摘掉', () => {
    const page = stubPage(FORM);
    page.run(SNAPSHOT_JS());
    expect(page.$('[name="phone"]').getAttribute('data-cv-ref')).toBe('@e2');
    // 页面变了：前面多出一个框。旧的 @e2 不能还挂在手机号上
    page.$('[name="name"]').setAttribute('disabled', '');
    page.run(SNAPSHOT_JS());
    expect(page.$('[name="name"]').getAttribute('data-cv-ref')).toBeNull();
    expect(page.$('[name="phone"]').getAttribute('data-cv-ref')).toBe('@e1');
    expect(page.document.querySelectorAll('[data-cv-ref="@e2"]')).toHaveLength(1);
  });

  it('limit 截断', () => {
    expect(stubPage(FORM).run<ElementRef[]>(SNAPSHOT_JS(3))).toHaveLength(3);
  });
});

describe('FILL_JS：写进去、派事件、读回来', () => {
  it('input 走原生 setter 再派 input + change —— React 那层 value 追踪认这个', () => {
    const page = stubPage(FORM);
    page.run(SNAPSHOT_JS());
    // 模拟 React 的 inputValueTracking：节点实例上盖一层 value，记下「上次设过的值」，
    // input 事件里拿真实值和它比，不一样才算用户改了。直接 el.value = x 会先更新追踪值，
    // 于是事件来了也被当成「没变」—— 受控组件不认
    const el = page.$('[name="name"]');
    const native = Object.getOwnPropertyDescriptor(StubInput.prototype, 'value')!;
    let tracked = native.get!.call(el) as string;
    const seen: string[] = [];
    Object.defineProperty(el, 'value', {
      configurable: true,
      get() { return native.get!.call(this); },
      set(v: string) { tracked = v; native.set!.call(this, v); },
    });
    el.addEventListener('input', () => {
      const now = native.get!.call(el) as string;
      if (now !== tracked) { seen.push(now); tracked = now; }
    });

    const r = page.run<{ ok: boolean; value: string }>(FILL_JS('@e1', '张三'));
    expect(r).toEqual({ ok: true, value: '张三' });
    expect(seen).toEqual(['张三']);
    // 补的那对按键是最后一个字，不是回车（Lever 的地点框只听按键）
    expect(el.fired).toEqual(['input:name', 'change:name', 'keydown:name:三', 'keyup:name:三']);
  });

  it('textarea 同样', () => {
    const page = stubPage(FORM);
    page.run(SNAPSHOT_JS());
    expect(page.run(FILL_JS('@e6', '三行字'))).toEqual({ ok: true, value: '三行字' });
    expect(page.$('[name="intro"]').fired).toContain('change:intro');
  });

  it('<select> 按选项文字选中，也认 value；派 change', () => {
    const page = stubPage(FORM);
    page.run(SNAPSHOT_JS());
    expect(page.run(FILL_JS('@e5', '硕士'))).toEqual({ ok: true, value: '硕士' });
    expect(page.$('#degree').fired).toContain('change:degree');
    expect(page.run(FILL_JS('@e5', 'bk'))).toEqual({ ok: true, value: '本科' });
    // 再 snapshot 读回来的也是它
    expect(page.run<ElementRef[]>(SNAPSHOT_JS()).find((e) => e.name === 'degree')!.value).toBe('本科');
  });

  it('没有这个选项 / 找不到 ref / 文件框和勾选框都明说，不假装写进去了', () => {
    const page = stubPage(FORM);
    page.run(SNAPSHOT_JS());
    expect(page.run(FILL_JS('@e5', '博士'))).toMatchObject({ ok: false, options: ['请选择', '本科', '硕士'] });
    expect(page.run(FILL_JS('@e99', 'x'))).toMatchObject({ ok: false });
    expect(page.run(FILL_JS('@e7', 'x'))).toMatchObject({ ok: false });
    expect(page.run(FILL_JS('@e8', 'x'))).toMatchObject({ ok: false });
  });

  it('ref 不是 snapshot 给的形状就不拼进脚本', () => {
    expect(() => FILL_JS('"]; alert(1); //', 'x')).toThrow(/不是 snapshot 给出的 ref/);
    expect(() => assertRef('@e1')).not.toThrow();
  });
});

describe('UPLOAD_JS：DataTransfer 交给文件框，读回名字和大小', () => {
  const pdf = Buffer.from('%PDF-1.4\n合成简历\n%%EOF\n', 'utf8');

  it('读回来的就是交过去的那个文件', () => {
    const page = stubPage(FORM);
    page.run(SNAPSHOT_JS());
    const r = page.run(UPLOAD_JS('@e7', 'resume.pdf', 'application/pdf', pdf.toString('base64')));
    expect(r).toEqual({ ok: true, name: 'resume.pdf', size: pdf.length });
    expect(page.$('[name="resume"]').fired).toEqual(['input:resume', 'change:resume']);
    // snapshot 也读得到
    expect(page.run<ElementRef[]>(SNAPSHOT_JS()).find((e) => e.name === 'resume')!.value).toBe('resume.pdf');
  });

  it('不是文件框就拒绝', () => {
    const page = stubPage(FORM);
    page.run(SNAPSHOT_JS());
    expect(page.run(UPLOAD_JS('@e1', 'a.pdf', 'application/pdf', pdf.toString('base64')))).toMatchObject({ ok: false });
  });
});

describe('读与滚', () => {
  it('READ_TEXT / READ_LOCATION / SCROLL', () => {
    const page = stubPage(FORM, 'https://jobs.example.test/apply?id=1');
    expect(page.run(READ_LOCATION_JS)).toEqual({ url: 'https://jobs.example.test/apply?id=1', title: '合成网申表' });
    const t = page.run<{ text: string }>(READ_TEXT_JS);
    expect(t.text).toContain('自我评价');
    expect(page.run(SCROLL_JS)).toBe(4000);
    expect(page.scrolls).toBe(1);
  });
});

describe('OUTLINE_JS：页面结构大纲，给人对着写选择器', () => {
  it('记标签 / id / class / 短文本，不带长正文；同级超过 12 个只记前 12 个', () => {
    const many = Array.from({ length: 20 }, (_, i) => `<li class="job-card"><span class="job-name">岗位 ${i}</span></li>`).join('');
    const html = `<!doctype html><html><head><title>大纲</title></head><body>
      <div id="main" class="wrap  list" data-v-1 data-jobid="x"><ul class="job-list-box">${many}</ul>
      <p class="desc">${'很长的职位描述'.repeat(20)}</p><a class="job-name" href="/job_detail/abc.html?lid=token&securityId=s">看详情</a></div>
      <script>var secret = 1</script></body></html>`;
    const r = stubPage(html).run<{ url: string; title: string; lines: string[] }>(OUTLINE_JS());
    expect(r.title).toBe('大纲');
    const text = r.lines.join('\n');
    expect(text).toContain('div#main.wrap.list [data-v-1 data-jobid]');
    expect(text).toContain('ul.job-list-box');
    // 20 张卡片只记 12 张，剩下的说一句
    expect(r.lines.filter((l) => l.includes('li.job-card')).length).toBe(12);
    expect(text).toContain('… 同级还有 8 个');
    // 正文只留 24 字；链接只留路径，查询串（会话令牌）不留；script 不进来
    const desc = r.lines.find((l) => l.includes('p.desc'))!;
    expect(desc.length).toBeLessThan(60);
    expect(text).toContain('→ /job_detail/abc.html');
    expect(text).not.toContain('lid=');
    expect(text).not.toContain('secret');
  });

  it('连续 7 位以上的数字打成 #：手机号、工号不该出现在给开发者看的文件里', () => {
    const r = stubPage('<html><head><title>t</title></head><body><p>联系 13800138000 或 12345</p></body></html>')
      .run<{ lines: string[] }>(OUTLINE_JS());
    const text = r.lines.join('\n');
    expect(text).toContain('#');
    expect(text).not.toContain('13800138000');
    expect(text).toContain('12345');
  });
});
