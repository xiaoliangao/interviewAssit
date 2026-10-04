import fs from 'node:fs';
import type { ElementRef } from '../collectors/bridge/types.js';
import type { HostBrowserBridge } from './host-bridge.js';
import { CLICKABLES_JS, READ_TEXT_JS, type Clickable } from './scripts.js';
import { ClickVetoed } from './click.js';
import type { WebCapabilities } from './types.js';

/**
 * 内置浏览器的自检（外壳的 `--web-check` 用）。
 *
 * 在一张已经打开的表单页上把桥的每一项都走一遍，**每一项都看读回值**：
 * 填进去之后重新 snapshot 读回来比，文件框读回名字和大小，最后再读一次页面正文 ——
 * 外壳那张合成页会把页面世界收到的 input / change 事件记在正文里，
 * 于是「事件从隔离世界派出去，页面自己的监听器收到了」也是一个读得回来的事实。
 *
 * 这里不断言页面长什么样：页面是外壳给的，断言也在外壳那边。
 * 这里只负责「做了什么、读回来是什么」，一项失败不拦后面几项。
 */

export interface WebCheckFill {
  ref: string;
  label: string;
  wrote: string;
  readBack: string | null;
  ok: boolean;
  error: string | null;
}

export interface WebCheckReport {
  capabilities: WebCapabilities;
  elements: ElementRef[];
  filled: WebCheckFill[];
  selected: WebCheckFill | null;
  uploaded: { ref: string; name: string | null; size: number | null; expectedSize: number; ok: boolean; error: string | null } | null;
  /** 做完这些之后页面的正文 */
  pageText: string;
  /** 再开一页 https 证明真能加载外部页面。没给地址就是 null */
  probe: { url: string; title: string; chars: number; error: string | null } | null;
  errors: string[];
}

const TEXTY = new Set(['text', 'tel', 'email', 'search', 'url', 'number', '']);

export async function webSelfCheck(
  bridge: HostBrowserBridge,
  tabId: string,
  opts: { file: string; probeUrl?: string | null },
): Promise<WebCheckReport> {
  const errors: string[] = [];
  const expectedSize = fs.statSync(opts.file).size;
  const capabilities = await bridge.capabilities();
  const elements = await bridge.snapshot(tabId);
  const key = (e: ElementRef): string => e.name ?? e.id ?? e.ref;
  const label = (e: ElementRef): string => e.label ?? e.nearby ?? e.placeholder ?? e.name ?? e.ref;

  const filled: WebCheckFill[] = [];
  const texty = elements.filter((e) => e.tag === 'textarea' || (e.tag === 'input' && TEXTY.has(e.type ?? '')));
  for (const [i, e] of texty.entries()) {
    const wrote = `cv-check-${i + 1}`;
    try {
      await bridge.fill(tabId, e.ref, wrote);
      filled.push({ ref: e.ref, label: label(e), wrote, readBack: null, ok: false, error: null });
    } catch (err) {
      filled.push({ ref: e.ref, label: label(e), wrote, readBack: null, ok: false, error: (err as Error).message });
    }
  }

  let selected: WebCheckFill | null = null;
  const sel = elements.find((e) => e.tag === 'select' && (e.options?.length ?? 0) > 1);
  if (sel) {
    const want = sel.options![sel.options!.length - 1]!;
    selected = { ref: sel.ref, label: label(sel), wrote: want, readBack: null, ok: false, error: null };
    try {
      await bridge.fill(tabId, sel.ref, want);
    } catch (err) {
      selected.error = (err as Error).message;
    }
  }

  // 独立再读一遍：不信 fill 自己的回执，重新 snapshot 按 name 对回去
  const again = new Map((await bridge.snapshot(tabId)).map((e) => [key(e), e]));
  for (const f of [...filled, ...(selected ? [selected] : [])]) {
    const before = elements.find((e) => e.ref === f.ref)!;
    f.readBack = again.get(key(before))?.value ?? null;
    f.ok = f.error === null && f.readBack === f.wrote;
    if (!f.ok) errors.push(`${f.label}：写「${f.wrote}」读回「${f.readBack ?? ''}」${f.error ? `（${f.error}）` : ''}`);
  }

  let uploaded: WebCheckReport['uploaded'] = null;
  const fileBox = elements.find((e) => e.tag === 'input' && e.type === 'file');
  if (fileBox) {
    try {
      const r = await bridge.upload(tabId, fileBox.ref, opts.file);
      uploaded = { ref: fileBox.ref, name: r.name, size: r.size, expectedSize, ok: r.size === expectedSize, error: null };
    } catch (err) {
      uploaded = { ref: fileBox.ref, name: null, size: null, expectedSize, ok: false, error: (err as Error).message };
    }
    if (!uploaded.ok) errors.push(`文件框：${uploaded.error ?? `读回 ${uploaded.size} 字节，应为 ${expectedSize}`}`);
  }

  const page = (await bridge.exec(tabId, READ_TEXT_JS)) as { text?: string } | null;

  let probe: WebCheckReport['probe'] = null;
  if (opts.probeUrl) {
    try {
      const tab = await bridge.open(opts.probeUrl, { background: true, timeoutMs: 20_000 });
      try {
        const p = (await bridge.exec(tab.tabId, READ_TEXT_JS)) as { url?: string; title?: string; text?: string };
        probe = { url: p.url ?? '', title: p.title ?? '', chars: (p.text ?? '').length, error: null };
      } finally {
        await bridge.close(tab.tabId);
      }
    } catch (err) {
      probe = { url: opts.probeUrl, title: '', chars: 0, error: (err as Error).message };
    }
  }

  return { capabilities, elements, filled, selected, uploaded, pageText: page?.text ?? '', probe, errors };
}

/** 点击自检的结果（外壳的 `--web-check` 用）：断言在外壳那边，这里只报做了什么、读回什么 */
export interface WebClickCheck {
  /** 交给模型看的可点元素的字 */
  listed: string[];
  /** 页面上能点、但不交出去的（投递、沟通、提交…） */
  hidden: string[];
  /** 点了哪一个；没点成是 null */
  clicked: string | null;
  /** 硬点一颗不该点的按钮时被拦下的原因；没拦下是 null */
  vetoed: string | null;
  /** 点完之后多出来的标签页数（页面在点击里 window.open —— 只有真的点击才开得出来）。数完就关掉 */
  opened: number;
  /** 多出来的那几页落到了哪 */
  openedUrls: string[];
  errors: string[];
  /** 点完之后页面的正文：合成页把页面世界收到的点击记在正文里 */
  pageText: string;
}

/**
 * 点击自检：列出可点元素 → 点那张「合成岗位卡片」→ 再硬点「立即沟通」看它被拦下。
 * 页面世界自己的监听器记下点击是不是 `isTrusted`、落点在不在卡片里 —— 那是页面的视角，比「调用没抛」可信
 */
export async function webClickCheck(bridge: HostBrowserBridge, tabId: string, target = '合成岗位卡片'): Promise<WebClickCheck> {
  const errors: string[] = [];
  const raw = ((await bridge.exec(tabId, CLICKABLES_JS(80))) as { items?: Clickable[] } | null)?.items ?? [];
  const page = await bridge.clickables(tabId);
  const listed = page.items.map((i) => i.text);
  const hidden = raw.filter((r) => !page.items.some((i) => i.ref === r.ref)).map((r) => r.text);
  const before = await bridge.tabs();
  let clicked: string | null = null;
  const card = page.items.find((i) => i.text.includes(target));
  if (!card) errors.push(`可点元素里没有「${target}」`);
  else {
    try {
      clicked = (await bridge.click(tabId, card.ref)).text;
    } catch (e) {
      errors.push(`点「${target}」：${(e as Error).message}`);
    }
  }
  // 新标签页要等它开始加载才有地址：最多等 5 秒
  let fresh: { tabId: string; url: string }[] = [];
  for (let i = 0; i < 25; i++) {
    await new Promise((r) => setTimeout(r, 200));
    fresh = (await bridge.tabs()).filter((t) => !before.some((b) => b.tabId === t.tabId));
    if (fresh.length && fresh.every((t) => t.url)) break;
  }
  const openedUrls = fresh.map((t) => t.url);
  for (const t of fresh) await bridge.close(t.tabId).catch(() => undefined);

  // 硬点一颗不该点的：ref 是页面上真有的（列出来时被藏起来了），点之前那一道核对要拦住它
  let vetoed: string | null = null;
  const chat = ((await bridge.exec(tabId, CLICKABLES_JS(80))) as { items?: Clickable[] } | null)?.items?.find((i) => i.text.includes('沟通'));
  if (chat) {
    try {
      await bridge.click(tabId, chat.ref);
      errors.push('「立即沟通」没被拦下');
    } catch (e) {
      if (e instanceof ClickVetoed) vetoed = e.reason;
      else errors.push(`点「立即沟通」：${(e as Error).message}`);
    }
  }
  const text = ((await bridge.exec(tabId, READ_TEXT_JS)) as { text?: string } | null)?.text ?? '';
  return { listed, hidden, clicked, vetoed, opened: fresh.length, openedUrls, errors, pageText: text };
}
