import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  kbPaths,
  modelGate,
  openDb,
  parsePage,
  renderBlocks,
  syncKb,
  ucKb,
  type Db,
  type Provider,
} from '@assit/core';
import type { Visibility } from '@assit/contract';

/**
 * 知识库读取守门（DESIGN §9.7）。知识库是你在本地自己维护的文件夹，App 只读。
 * 「App 不往文件夹里写」那一条在 tests/kb-folder.test.ts；这里是读：页面怎么解析、索引怎么跟上、敏感级怎么算、怎么渲染。
 */

let dir: string;
let db: Db;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cv-kb-'));
  process.env.ASSIT_DATA_DIR = dir;
  db = openDb();
});
afterEach(() => {
  db.close();
  delete process.env.ASSIT_DATA_DIR;
  fs.rmSync(dir, { recursive: true, force: true });
});

/** 没选过文件夹时看数据目录里的 kb/：测试直接往里放文件，当作「你自己维护的那个文件夹」 */
function put(rel: string, body: string): void {
  const p = path.join(kbPaths.root, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, body, 'utf8');
}

const NOTE = '# 网络笔记\n\nTCP 是面向连接的可靠传输协议，建立连接要经过三次握手。\n';

describe('读', () => {
  it('还没有知识库（没选过、默认位置也没有）：面板只说去选文件夹，不建任何东西', () => {
    const o = ucKb.overview(db);
    expect(o.ready).toBe(false);
    expect(o.pages).toEqual([]);
    expect(fs.existsSync(kbPaths.root)).toBe(false);
  });

  it('没模型照样能浏览：概览、页面、资料都读得出来', () => {
    put('raw/net.md', NOTE);
    put('wiki/hand.md', '---\ntitle: 手写的一页\ncategory: 操作系统\n---\n正文，链到 [[nowhere]]。\n');
    const o = ucKb.overview(db);
    expect(o.ready).toBe(true);
    expect(o.pages.map((p) => p.slug)).toEqual(['hand']);
    expect(o.raws.map((r) => r.file)).toEqual(['raw/net.md']);
    const v = ucKb.page(db, 'hand');
    expect(v.blocks[0]).toEqual({ kind: 'para', text: '正文，链到 [nowhere（未建）](cvkb://page/nowhere)。' });
    expect(ucKb.raw(db, o.raws[0]!.id).text).toBe(NOTE);
  });

  it('页面：frontmatter、正文；末尾「出处」一节认成逐句出处，认不出的行留在正文里', () => {
    const p = parsePage('t', '---\ntitle: T\ncategory: 计算机网络\nsources: [raw/a.md]\nupdated: 2026-10-04\n---\n# T\n\n正文\n\n## 出处\n\n- 「原文 一句」 —— [a.md](../raw/a.md)\n- 随手写的一行\n');
    expect(p.front).toMatchObject({ title: 'T', category: '计算机网络', sources: ['raw/a.md'], updated: '2026-10-04', visibility: 'private' });
    expect(p.body).toBe('# T\n\n正文\n\n- 随手写的一行');
    expect(p.quotes).toEqual([{ text: '原文 一句', raw: 'raw/a.md' }]);
  });

  it('在外面手改、手删的页面，索引跟上', () => {
    put('wiki/a.md', '---\ntitle: 甲\n---\n链到 [[b]]');
    put('wiki/b.md', '---\ntitle: 乙\n---\n');
    expect(syncKb(db).pages).toBe(2);
    expect(ucKb.page(db, 'b').backlinks.map((b) => b.slug)).toEqual(['a']);
    fs.rmSync(path.join(kbPaths.wiki, 'b.md'));
    const r = syncKb(db);
    expect(r.pages).toBe(1);
    expect(r.removed).toEqual(['wiki/b.md']);
  });

  it('敏感级：frontmatter 没写的按 private；写了 nda 就是 nda（出题时照它走路由）', () => {
    put('wiki/a.md', '---\ntitle: 甲\n---\n正文');
    put('wiki/b.md', '---\ntitle: 乙\nvisibility: nda\n---\n正文');
    put('wiki/c.md', '---\ntitle: 丙\nvisibility: public\n---\n正文');
    syncKb(db);
    expect(['a', 'b', 'c'].map((s) => ucKb.page(db, s).visibility)).toEqual(['private', 'nda', 'public']);
  });

  it('渲染：页面链接和原件链接改写成面板里能跳的地址，外链不动', () => {
    const b = renderBlocks('## 标题\n\n见 [[tcp|握手]] 和 [原件](../raw/a-b.md)，[外链](https://example.com)。\n\n- [[tcp]]\n- [[nope]]\n\n```\ncode\n```', (s) => (s === 'tcp' ? 'TCP 三次握手' : null));
    expect(b).toEqual([
      { kind: 'heading', level: 2, text: '标题' },
      { kind: 'para', text: '见 [握手](cvkb://page/tcp) 和 [原件](cvkb://raw/raw%2Fa-b.md)，[外链](https://example.com)。' },
      // 没写显示名的读出来是标题，不是 slug；还没有的那页标出来
      { kind: 'list', ordered: false, items: ['[TCP 三次握手](cvkb://page/tcp)', '[nope（未建）](cvkb://page/nope)'] },
      { kind: 'code', text: 'code' },
    ]);
  });
});

describe('出题要模型', () => {
  it('敏感级不够和压根没有，是两种分得开的错误 —— 在点之前就能问出来', async () => {
    const provider = (max: Visibility): Provider => ({
      spec: { id: 'api:mine', kind: 'api', max_visibility: max, model: 'm' },
      isAvailable: () => true,
      async complete() { return { text: '{}' }; },
    });
    const route = { kb_quiz: { provider: 'api:mine', fallback: [] } };
    const publicOnly = { registry: new Map([['api:mine', provider('public')]]), routes: route, availability: () => true };
    const gateP = await modelGate('kb_quiz', 'private', publicOnly);
    expect(gateP).toMatchObject({ ok: false, reason: 'privacy' });
    const none = { registry: new Map(), routes: route, availability: () => true };
    const gateN = await modelGate('kb_quiz', 'private', none);
    expect(gateN).toMatchObject({ ok: false, reason: 'none' });
    expect(gateN.message).not.toBe(gateP.message);
    expect(await modelGate('kb_quiz', 'public', publicOnly)).toMatchObject({ ok: true, provider: 'api:mine' });
  });
});
