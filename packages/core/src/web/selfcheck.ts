import fs from 'node:fs';
import type { ElementRef } from '../collectors/bridge/types.js';
import type { HostBrowserBridge } from './host-bridge.js';
import { READ_TEXT_JS } from './scripts.js';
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
