import { describe, expect, it } from 'vitest';
import { CLICKABLES_JS, CLICK_POINT_JS, ClickStale, ClickVetoed, HostBrowserBridge, clickVeto, type Clickable } from '@assit/core';
import { stubPage } from './dom-stub.js';
import { fakeWebHost } from './web-fakes.js';

/**
 * 助手的点击（2026-10-04）：点击只用来浏览，投递、沟通、登录、提交一概不点。
 *
 * 页面脚本跑在 DOM 桩上（方框写在 data-rect 里），外壳是假的 —— 要证的是 core 这一侧的闸门：
 * 不该点的不交出去、硬点也在送鼠标事件之前被拦下、落点压着别的控件或被弹层盖住时不点、
 * 列完之后页面变了不点。断言看的是「外壳收到过 host:web-click 没有」，不是函数有没有抛。
 */

const URL0 = 'https://careers.example.test/list';

/** 两张卡片（挂点击事件、没有链接）、一颗「立即沟通」、一张表单里的提交按钮、一个登录链接、翻页 */
const page = (extra = ''): string => `<html><head><title>岗位列表</title></head><body>
  <ul>
    <li class="card" style="cursor:pointer" data-rect="100,100,600,80" data-open="/detail?id=1">
      <div class="t">后台开发工程师 · 杭州</div><div class="m">技术 ｜ 实习生 ｜ 负责稳定安全的服务端开发</div>
    </li>
    <li class="card" style="cursor:pointer" data-rect="100,200,600,80" data-open="/detail?id=2">
      <div class="t">数据开发工程师 · 上海</div>
      <button type="button" data-rect="560,200,140,80">立即投递</button>
    </li>
  </ul>
  <button type="button" data-rect="100,300,120,30">立即沟通</button>
  <form><input name="q"><button data-rect="100,340,80,30">提交申请</button></form>
  <a href="/passport/login" data-rect="100,380,80,20">登录</a>
  <a href="/list?page=2" data-rect="100,420,80,20">下一页</a>
  ${extra}
</body></html>`;

function setup(html = page()) {
  const f = fakeWebHost((u) => (u.startsWith(URL0) ? html : u.includes('/detail') ? '<html><head><title>详情</title></head><body>详情</body></html>' : null));
  const bridge = new HostBrowserBridge(f.host);
  return { f, bridge };
}

const clicksSent = (f: { calls: string[] }): number => f.calls.filter((c) => c === 'host:web-click').length;

describe('能点的才交出去', () => {
  it('卡片（没有链接、cursor: pointer）、翻页链接交出去；沟通、投递、提交、登录不交；表单控件不算', async () => {
    const { f, bridge } = setup();
    const tab = await bridge.open(URL0);
    const raw = (await bridge.exec(tab.tabId, CLICKABLES_JS())) as { items: Clickable[] };
    expect(raw.items.map((i) => i.text)).toEqual(expect.arrayContaining(['立即沟通', '提交申请', '登录', '下一页']));
    expect(raw.items.find((i) => i.text === '提交申请')?.submit).toBe(true);
    expect(raw.items.some((i) => i.tag === 'input')).toBe(false);

    const page = await bridge.clickables(tab.tabId);
    const texts = page.items.map((i) => i.text);
    expect(texts.some((t) => t.startsWith('后台开发工程师'))).toBe(true);
    expect(texts.some((t) => t.startsWith('数据开发工程师'))).toBe(true);
    expect(texts).toContain('下一页');
    for (const no of ['立即沟通', '立即投递', '提交申请', '登录']) expect(texts).not.toContain(no);
    expect(clicksSent(f)).toBe(0);
  });

  it('组件库画的筛选标签（光标是 default、点击事件看不见）也交出去；组件库的「我已阅读并同意」勾选不交', async () => {
    const extra = `<div class="filters"><span class="ant-tag ant-tag-checkable" data-rect="100,460,60,24">工程类</span>
      <span class="ant-tag ant-tag-checkable ant-tag-checkable-checked" data-rect="170,460,60,24">杭州</span>
      <label class="el-checkbox" data-rect="100,500,300,24"><span>我已阅读并同意《隐私政策》</span></label>
      <span class="tag-label" data-rect="100,540,60,24">普通字</span></div>`;
    const { f, bridge } = setup(page(extra));
    const tab = await bridge.open(URL0);
    const texts = (await bridge.clickables(tab.tabId)).items.map((i) => i.text);
    expect(texts).toEqual(expect.arrayContaining(['工程类', '杭州']));
    expect(texts.some((t) => t.includes('我已阅读并同意'))).toBe(false);
    expect(texts).not.toContain('普通字');
    expect(clicksSent(f)).toBe(0);
  });

  it('卡片摘要里出现「提交」「投递」这种字不挡整张卡片：只看按钮、链接那种短字', () => {
    expect(clickVeto({ tag: 'li', text: '后台开发工程师 · 杭州 技术 ｜ 实习生 ｜ 负责代码提交流程与投递系统的服务端开发' })).toBeNull();
    expect(clickVeto({ tag: 'button', text: '投递简历' })).not.toBeNull();
    expect(clickVeto({ tag: 'a', text: '查看详情', href: '/apply?id=3' })).not.toBeNull();
    expect(clickVeto({ tag: 'button', text: '搜索', submit: true })).not.toBeNull();
  });
});

describe('被吸顶栏压着：往下挪', () => {
  it('页面里一个容器在滚（字节的申请表）：推那个容器，不推 window —— window.scrollBy 推不动它，格子一直压在页头底下', () => {
    const page = stubPage(`<html><body>
<div id="main" style="overflow-y:auto" data-sh="3000" data-ch="800" data-rect="0,0,1200,800">
  <input data-cv-ref="@e1" name="x" data-rect="10,20,300,30">
</div>
<div class="header" style="position:fixed" data-rect="0,0,1200,80">校招 首页 职位</div>
</body></html>`);
    const r = page.run<{ ok: boolean; scrolled?: boolean }>(CLICK_POINT_JS('@e1'));
    expect(r).toMatchObject({ ok: false, scrolled: true });
    expect(page.$('#main').scrolled.length).toBeGreaterThan(0);
    expect(page.$('#main').scrolled.every((y) => y < 0)).toBe(true);
    expect(page.windowScrollBy).toBe(0);
  });

  it('挪不开、还是被盖着：报出是谁盖着（吸顶的、写着什么字），不只说「被遮住」', () => {
    const page = stubPage(`<html><body data-rect="0,0,1200,4000">
<input data-cv-ref="@e1" name="x" data-rect="10,300,300,30">
<div class="mask" style="position:fixed" data-rect="0,0,1200,800">在线咨询</div>
</body></html>`);
    const r = page.run<{ ok: boolean; error?: string }>(CLICK_POINT_JS('@e1', true));
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/被其它元素遮住：div\.mask fixed「在线咨询」/);
  });
});

describe('点之前再核一遍：拦在送鼠标事件之前', () => {
  it('卡片：落点在卡片里，外壳收到一次点击，交过去的坐标是视口坐标和视口宽', async () => {
    const { f, bridge } = setup();
    const tab = await bridge.open(URL0);
    const page = await bridge.clickables(tab.tabId);
    const card = page.items.find((i) => i.text.startsWith('后台开发工程师'))!;
    await bridge.click(tab.tabId, card.ref, card.text);
    expect(clicksSent(f)).toBe(1);
    expect(f.clicks[0]).toContain('后台开发工程师');
    // 点完开出了详情页（页面自己的 window.open）
    expect([...f.pages.values()].some((p) => p.url.includes('/detail?id=1'))).toBe(true);
  });

  it('硬点「立即沟通」「登录」「提交申请」（页面上真有这个 ref，只是没交出去）：抛 ClickVetoed，外壳一次点击都没收到', async () => {
    const { f, bridge } = setup();
    const tab = await bridge.open(URL0);
    const raw = (await bridge.exec(tab.tabId, CLICKABLES_JS())) as { items: Clickable[] };
    for (const no of ['立即沟通', '登录', '提交申请']) {
      const it = raw.items.find((i) => i.text === no)!;
      await expect(bridge.click(tab.tabId, it.ref)).rejects.toBeInstanceOf(ClickVetoed);
    }
    expect(clicksSent(f)).toBe(0);
  });

  it('卡片上每个落点都压着「立即投递」：不点（点下去点到的是投递按钮）', async () => {
    // 投递按钮铺满整张卡片的可见部分：中心、左上、左边那几个落点全压在它上面
    const html = page().replace('data-rect="560,200,140,80">立即投递', 'data-rect="100,200,600,80">立即投递');
    const { f, bridge } = setup(html);
    const tab = await bridge.open(URL0);
    const card = (await bridge.clickables(tab.tabId)).items.find((i) => i.text.startsWith('数据开发工程师'))!;
    await expect(bridge.click(tab.tabId, card.ref, card.text)).rejects.toBeInstanceOf(ClickVetoed);
    expect(clicksSent(f)).toBe(0);
  });

  it('卡片右边压着「立即投递」、左边空着：换个落点点卡片本身，不点到按钮', async () => {
    const { f, bridge } = setup();
    const tab = await bridge.open(URL0);
    const card = (await bridge.clickables(tab.tabId)).items.find((i) => i.text.startsWith('数据开发工程师'))!;
    await bridge.click(tab.tabId, card.ref, card.text);
    expect(clicksSent(f)).toBe(1);
    // 落点处最里面的元素是卡片本身（字从职位名开始），不是那颗按钮（字就是「立即投递」）
    expect(f.clicks[0]).toMatch(/^数据开发工程师/);
  });

  it('被弹层整个盖住：不点', async () => {
    const { f, bridge } = setup(page('<div class="mask" data-rect="0,0,1200,800">请先登录后查看</div>'));
    const tab = await bridge.open(URL0);
    const raw = (await bridge.exec(tab.tabId, CLICKABLES_JS())) as { items: Clickable[] };
    const card = raw.items.find((i) => i.text.startsWith('后台开发工程师'))!;
    await expect(bridge.click(tab.tabId, card.ref, card.text)).rejects.toThrow(/遮住/);
    expect(clicksSent(f)).toBe(0);
  });

  it('列完之后页面重画过、那个编号上换成了别的卡片：抛 ClickStale，不点', async () => {
    const { f, bridge } = setup();
    const tab = await bridge.open(URL0);
    const card = (await bridge.clickables(tab.tabId)).items.find((i) => i.text.startsWith('后台开发工程师'))!;
    const node = f.pages.get(tab.tabId)!.$('li.card .t');
    (node.childNodes[0] as unknown as { data: string }).data = '算法工程师 · 北京';
    await expect(bridge.click(tab.tabId, card.ref, card.text)).rejects.toBeInstanceOf(ClickStale);
    expect(clicksSent(f)).toBe(0);
  });

  it('不是列出来的 ref 形状（拼进选择器之前就拦）', async () => {
    const { f, bridge } = setup();
    const tab = await bridge.open(URL0);
    await expect(bridge.click(tab.tabId, '"]; alert(1); //')).rejects.toThrow(/不是页面上列出的可点元素/);
    await expect(bridge.click(tab.tabId, '@e1')).rejects.toThrow(/不是页面上列出的可点元素/);
    expect(clicksSent(f)).toBe(0);
  });
});
