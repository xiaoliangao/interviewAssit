import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  HostBrowserBridge,
  NetListenUnsupported,
  UPLOAD_BODY,
  webSelfCheck,
  type HostCall,
} from '@assit/core';
import { FORM_HTML, fakeWebHost } from './web-fakes.js';

/**
 * 内置浏览器那座桥（web/host-bridge.ts）。
 *
 * 它只是把 BrowserBridge 翻成外壳的 `host:web-*`。要锁住的是三件「不假装」：
 * 旁听不了就明说、写进去要看读回值、文件交过去要看页面读回来的名字和大小。
 */

let dir: string;
let pdf: string;
const bytes = Buffer.from('%PDF-1.4\n合成简历，只给测试用\n%%EOF\n', 'utf8');
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'assit-webbridge-'));
  pdf = path.join(dir, '简历.pdf');
  fs.writeFileSync(pdf, bytes);
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

/** 只回固定值的外壳，用来造「页面说了假话」的情形 */
const lyingHost = (answers: Record<string, unknown>): { host: HostCall; seen: { ch: string; args: unknown[] }[] } => {
  const seen: { ch: string; args: unknown[] }[] = [];
  const host = (async (ch: string, args: unknown[]) => {
    seen.push({ ch, args });
    if (ch === 'host:web-capabilities') return { netListen: false, engine: '假外壳', channels: [] };
    return answers[ch];
  }) as unknown as HostCall;
  return { host, seen };
};

describe('旁听：能力探测，不假装', () => {
  it('netListen 为 false 时三条旁听都抛一句说得清的错，不返回空数组', async () => {
    const b = new HostBrowserBridge(fakeWebHost(() => FORM_HTML).host);
    await expect(b.startCapture()).rejects.toThrow(NetListenUnsupported);
    await expect(b.capturedResponses()).rejects.toThrow(/读页面模式/);
    await expect(b.stopCapture()).rejects.toThrow(/没有旁听网络的通道/);
  });

  it('能力只问一次；health 报引擎名', async () => {
    const f = fakeWebHost(() => FORM_HTML);
    const b = new HostBrowserBridge(f.host);
    expect(await b.health()).toEqual({ ok: true, detail: '内置浏览器（DOM 桩）' });
    await b.capabilities();
    expect(f.calls.filter((c) => c === 'host:web-capabilities')).toHaveLength(1);
  });

  it('外壳没有内置浏览器时 health 不抛，给出一句话', async () => {
    const b = new HostBrowserBridge((async () => { throw new Error('外壳没有实现 host:web-capabilities'); }) as unknown as HostCall);
    expect(await b.health()).toMatchObject({ ok: false });
  });
});

describe('open：默认不抢焦点', () => {
  it('background 默认 true，显式 false 才抢', async () => {
    const { host, seen } = lyingHost({ 'host:web-open': { tabId: 't1', url: 'u', title: '' } });
    const b = new HostBrowserBridge(host);
    await b.open('https://example.com');
    await b.open('https://example.com', { background: false });
    expect(seen.map((s) => (s.args[1] as { background: boolean }).background)).toEqual([true, false]);
  });
});

describe('填写：写成功看读回值', () => {
  it('真页面上写进去、读回来', async () => {
    const f = fakeWebHost(() => FORM_HTML);
    const b = new HostBrowserBridge(f.host);
    const tab = await b.open('https://jobs.example.test/apply');
    const els = await b.snapshot(tab.tabId);
    await b.fill(tab.tabId, els.find((e) => e.name === 'name')!.ref, '张三');
    expect((await b.snapshot(tab.tabId)).find((e) => e.name === 'name')!.value).toBe('张三');
  });

  it('页面说「写好了」但读回来不是那个值：抛', async () => {
    const { host } = lyingHost({ 'host:web-eval': { ok: true, value: '张' } });
    await expect(new HostBrowserBridge(host).fill('t1', '@e1', '张三')).rejects.toThrow(/读回来是「张」/);
  });

  it('页面说没写进去：把原因带出来', async () => {
    const { host } = lyingHost({ 'host:web-eval': { ok: false, error: '页面上找不到 @e1' } });
    await expect(new HostBrowserBridge(host).fill('t1', '@e1', 'x')).rejects.toThrow(/找不到 @e1/);
  });
});

describe('上传：看页面读回来的名字和大小', () => {
  it('交过去的是 base64 和 core 那一份 UPLOAD_BODY；读回对得上才算数', async () => {
    const f = fakeWebHost(() => FORM_HTML);
    const b = new HostBrowserBridge(f.host);
    const tab = await b.open('https://jobs.example.test/apply');
    const ref = (await b.snapshot(tab.tabId)).find((e) => e.type === 'file')!.ref;
    expect(await b.upload(tab.tabId, ref, pdf)).toEqual({ name: '简历.pdf', size: bytes.length });
  });

  it('参数形状：文件名、MIME、base64、脚本', async () => {
    const { host, seen } = lyingHost({ 'host:web-upload': { ok: true, name: '简历.pdf', size: bytes.length } });
    await new HostBrowserBridge(host).uploadFile('t1', '@e3', pdf);
    const [, ref, file, script] = seen.find((s) => s.ch === 'host:web-upload')!.args as [string, string, any, string];
    expect(ref).toBe('@e3');
    expect(file).toEqual({ name: '简历.pdf', mime: 'application/pdf', base64: bytes.toString('base64') });
    expect(script).toBe(UPLOAD_BODY);
  });

  it('页面收下的不是这个文件（大小不对）：抛，「调用没抛」不等于传上去了', async () => {
    const { host } = lyingHost({ 'host:web-upload': { ok: true, name: '简历.pdf', size: 3 } });
    await expect(new HostBrowserBridge(host).uploadFile('t1', '@e3', pdf)).rejects.toThrow(/收下的不是这个文件/);
  });

  it('ref 形状不对就不发出去', async () => {
    const { host, seen } = lyingHost({});
    await expect(new HostBrowserBridge(host).uploadFile('t1', 'input[type=file]', pdf)).rejects.toThrow(/不是 snapshot/);
    expect(seen.some((s) => s.ch === 'host:web-upload')).toBe(false);
  });
});

describe('自检（--web-check 在 sidecar 这一侧做的事）', () => {
  it('一张合成表单上：snapshot、写入读回、下拉选中、文件读回、正文、能力', async () => {
    const f = fakeWebHost(() => FORM_HTML);
    const b = new HostBrowserBridge(f.host);
    const tab = await b.open('https://jobs.example.test/apply');
    const r = await webSelfCheck(b, tab.tabId, { file: pdf });
    expect(r.errors).toEqual([]);
    expect(r.capabilities.netListen).toBe(false);
    expect(r.elements.map((e) => e.label ?? e.name)).toEqual(['姓名', '学历', 'resume']);
    expect(r.filled).toEqual([expect.objectContaining({ label: '姓名', wrote: 'cv-check-1', readBack: 'cv-check-1', ok: true })]);
    expect(r.selected).toMatchObject({ wrote: '硕士', readBack: '硕士', ok: true });
    expect(r.uploaded).toMatchObject({ name: '简历.pdf', size: bytes.length, expectedSize: bytes.length, ok: true });
    expect(r.probe).toBeNull();
  });
});
