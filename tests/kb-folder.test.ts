import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  BadKbFolder,
  KbFolderMissing,
  addRawFile,
  applyIngest,
  askKb,
  chooseKbFolder,
  categoriesFrom,
  checkCitations,
  createBackup,
  kbPaths,
  lintKb,
  openDb,
  paths,
  proposeIngest,
  readKbAsset,
  buildKbTree,
  kbFileForOpen,
  renderBlocks,
  stripFrontmatter,
  readPage,
  readRules,
  saveAnswerToKb,
  syncKb,
  todayLocal,
  ucKb,
  withLogEntry,
  type Db,
  type Provider,
} from '@assit/core';

/**
 * 知识库文件夹守门（2026-10-05：知识库是你选的一个本机文件夹）。
 *
 * 要断言的是：
 *   - 选一个空文件夹 = 按 llm-wiki 模板补骨架；选一个有东西的文件夹，原有文件一个字节不动
 *   - 原有的笔记原地算资料，不拷进数据目录；别的工具建的子文件夹页面、大写文件名照样读
 *   - 你自己的 index.md 不被重算覆盖
 *   - 文件夹不见了：不在原地建空的，索引不清空
 *   - 换文件夹：索引重建、对着旧文件夹的整理建议作废
 *   - 提问：只能引交给它的页、引用必须是页面原文；没依据不让存；存了照旧走「人勾了才写」
 */

let dir: string;
let ext: string;
let db: Db;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cv-kbf-'));
  ext = fs.mkdtempSync(path.join(os.tmpdir(), 'cv-kbf-ext-'));
  process.env.ASSIT_DATA_DIR = dir;
  db = openDb();
});
afterEach(() => {
  db.close();
  delete process.env.ASSIT_DATA_DIR;
  fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(ext, { recursive: true, force: true });
});

function scripted(reply: string | ((prompt: string) => string)) {
  const calls: { task: string; prompt: string; visibility: string }[] = [];
  const provider: Provider = {
    spec: { id: 'api:mine', kind: 'api', max_visibility: 'private', model: 'm' },
    isAvailable: () => true,
    async complete(req) {
      calls.push({ task: (req as { task?: string }).task ?? '', prompt: req.prompt, visibility: '' });
      return { text: typeof reply === 'function' ? reply(req.prompt) : reply };
    },
  };
  const routes = {
    kb_ingest: { provider: 'api:mine', fallback: [] },
    kb_query: { provider: 'api:mine', fallback: [] },
  };
  return { opts: { registry: new Map([['api:mine', provider]]), routes, availability: () => true }, calls };
}

function put(rel: string, body: string): string {
  const p = path.join(ext, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, body, 'utf8');
  return p;
}

function snapshot(root: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const f of fs.readdirSync(root, { recursive: true }).map(String).sort()) {
    const abs = path.join(root, f);
    if (fs.statSync(abs).isFile()) out[f] = fs.readFileSync(abs, 'utf8');
  }
  return out;
}

const PAGE = (title: string, body: string) => `---\ntitle: ${title}\ncategory: 计算机网络\n---\n${body}\n`;

describe('选文件夹', () => {
  it('空文件夹按 llm-wiki 模板补骨架：资料、页面、规则（Claude Code 也读得到）、目录、日志；数据目录里不建 kb/', () => {
    const r = chooseKbFolder(db, ext);
    expect(r.folder).toMatchObject({ name: path.basename(ext), custom: true, missing: false, schema: 'AGENTS.md' });
    expect(r.created.sort()).toEqual(['AGENTS.md', 'CLAUDE.md', 'index.md', 'log.md', 'raw', 'wiki']);
    expect(fs.readFileSync(path.join(ext, 'CLAUDE.md'), 'utf8').trim()).toBe('@AGENTS.md');
    expect(kbPaths.root).toBe(path.resolve(ext));
    expect(fs.existsSync(paths.kb)).toBe(false);
    // 分类表照规则文件读（模板的「## 分类」节）
    expect(categoriesFrom(readRules())).toContain('计算机网络');
    // 上传的资料落在选的文件夹里
    const src = put('../up-' + path.basename(ext) + '.md', '# 上传\n\nTCP 三次握手防止失效请求被误收，这一句足够长。');
    const up = addRawFile(db, src);
    expect(fs.existsSync(path.join(ext, up.raw.file))).toBe(true);
    fs.rmSync(src);
  });

  it('有东西的文件夹：原有文件一个字节不动；笔记原地算资料；子文件夹和大写文件名的页面照读；隐藏目录不进', () => {
    put('CLAUDE.md', '# 我的 wiki 规则\n\n## 分类\n\n- 网络\n- 系统\n');
    put('index.md', '# 我手写的目录\n\n- [[TCP Handshake]]\n');
    put('笔记/网络/TCP 握手.md', '# TCP\n\n三次握手是为了防止已失效的连接请求报文突然又传到服务端。');
    put('.obsidian/workspace.md', '不该算资料');
    put('wiki/concepts/TCP Handshake.md', PAGE('TCP 握手', '握手三次。见 [[udp]]'));
    put('wiki/udp.md', PAGE('UDP', '不建立连接。见 [[TCP Handshake]]'));
    const before = snapshot(ext);

    const r = chooseKbFolder(db, ext);
    expect(r.folder.schema).toBe('CLAUDE.md');
    // 有规则文件就不再写一份；缺的骨架补上，原有的文件一字不差
    expect(r.created).not.toContain('AGENTS.md');
    const after = snapshot(ext);
    for (const [f, t] of Object.entries(before)) expect(after[f]).toBe(t);
    expect(categoriesFrom(readRules())).toEqual(['网络', '系统', '其它']);

    const ov = ucKb.overview(db);
    expect(ov.ready).toBe(true);
    expect(ov.raws.map((x) => x.file)).toEqual(['笔记/网络/TCP 握手.md']);
    expect(ov.pages.map((p) => p.slug).sort()).toEqual(['concepts/TCP Handshake', 'udp']);
    // [[TCP Handshake]] 按文件名认到子文件夹里那页，不算断链、不算孤页
    expect(ov.lint.brokenLinks).toEqual([]);
    expect(ov.lint.orphans).toEqual([]);
    const pv = ucKb.page(db, 'udp');
    expect(pv.blocks.map((b) => b.text).join('\n')).toContain('cvkb://page/concepts%2FTCP%20Handshake');
    expect(ucKb.page(db, 'concepts/TCP Handshake').backlinks.map((b) => b.slug)).toEqual(['udp']);
    // 数据目录里没有拷贝
    expect(fs.existsSync(paths.kb)).toBe(false);
  });

  it('别的工具建的 wiki：表格里转义过的 [[a\\|名字]] 认得出、没写 category 按子文件夹归、frontmatter 列了出处不算没出处', () => {
    put('CLAUDE.md', '# 规则\n');
    put('wiki/concepts/rag.md', '---\ntitle: RAG\nsources: [2026-05-19-jichi]\n---\n| 相关 | 说明 |\n|---|---|\n| [[agent\\|Agent]] | 见 |\n');
    put('wiki/concepts/agent.md', '---\ntitle: Agent\n---\n见 [[rag]]\n');
    chooseKbFolder(db, ext);
    const ov = ucKb.overview(db);
    expect(ov.lint.brokenLinks).toEqual([]);
    expect(ov.pages.map((p) => p.category)).toEqual(['concepts', 'concepts']);
    expect(ov.lint.noSources).toEqual(['concepts/agent']);
    expect(ucKb.page(db, 'concepts/rag').blocks.map((b) => b.text ?? '').join('')).not.toContain('cvkb://page/agent%5C');
  });

  it('体检照 llm-wiki 的写法认引用：frontmatter sources 点名的资料页不算孤页、反向链接里有它；带 source_url 的资料页不算没出处；标签、原件名撞上页名不算链接', () => {
    put('CLAUDE.md', '# 规则\n');
    // 概念页只在 frontmatter 里指向资料页，正文不再链一遍
    put('wiki/concepts/mcp.md', '---\ntitle: MCP\ntags: [lonely]\nsources: [2026-05-19-jichi-mcp]\n---\n协议。\n');
    put('wiki/sources/2026-05-19-jichi-mcp.md', '---\ntitle: 鸡翅课·MCP\nsource_url: https://example.com/mcp\n---\n课程摘要。见 [[mcp]]\n');
    put('wiki/concepts/lonely.md', '---\ntitle: 孤页\n---\n没人链我。\n');
    // 我们自己写的页：sources 是原件路径，那份原件的文件名恰好和 lonely 一样
    put('raw/lonely.md', '# 一份原件\n\n这一句足够长，算一份资料。');
    put('wiki/notes.md', '---\ntitle: 笔记\nsources:\n  - raw/lonely.md\n---\n见 [[mcp]]\n');
    chooseKbFolder(db, ext);
    const ov = ucKb.overview(db);
    expect(ov.lint.brokenLinks).toEqual([]);
    // notes 只往外链、没人链它；lonely 只被标签和原件名「撞上」
    expect([...ov.lint.orphans].sort()).toEqual(['concepts/lonely', 'notes']);
    expect(ov.lint.noSources).toEqual(['concepts/lonely']);
    expect(ucKb.page(db, 'sources/2026-05-19-jichi-mcp').backlinks.map((b) => b.slug)).toEqual(['concepts/mcp']);
    expect(ucKb.page(db, 'concepts/lonely').backlinks).toEqual([]);
  });

  it('从原地的笔记整理：出处指回那份笔记（带空格的写成 <…>，读回来是同一个路径）；你手写的 index.md 不被重算', async () => {
    put('index.md', '# 我手写的目录\n');
    put('笔记/TCP 握手.md', '# TCP\n\n三次握手是为了防止已失效的连接请求报文突然又传到服务端。\n');
    chooseKbFolder(db, ext);
    const raw = ucKb.overview(db).raws[0]!;
    const { opts } = scripted(JSON.stringify({
      summary: 's',
      ops: [{ action: 'create', slug: 'tcp', title: 'TCP 三次握手', category: '计算机网络', summary: 'x',
        body: '三次握手防止失效请求被误收。', quotes: ['三次握手是为了防止已失效的连接请求报文突然又传到服务端。'] }],
    }));
    const p = await proposeIngest(db, raw.id, opts);
    applyIngest(db, p.id, ['tcp']);
    const text = fs.readFileSync(path.join(ext, 'wiki', 'tcp.md'), 'utf8');
    expect(text).toContain('](<../笔记/TCP 握手.md>)');
    expect(readPage('tcp')!.quotes).toEqual([{ text: '三次握手是为了防止已失效的连接请求报文突然又传到服务端。', raw: '笔记/TCP 握手.md' }]);
    expect(fs.readFileSync(path.join(ext, 'index.md'), 'utf8')).toBe('# 我手写的目录\n');
    expect(fs.readFileSync(path.join(ext, 'log.md'), 'utf8')).toMatch(/ingest \| 笔记\/TCP 握手\.md/);
    // 笔记原件一字未动
    expect(fs.readFileSync(path.join(ext, '笔记/TCP 握手.md'), 'utf8')).toContain('突然又传到服务端');
  });

  it('日志是新的写在最上面的：概览取最近的几条（同一天照文件里的先后、被追加到末尾的新条目照样排前面）；整理写的那条插在最上面、表头不劈开', async () => {
    const HEADER = '# Log\n\n时间倒序，最新在最上方。条目格式：`## [YYYY-MM-DD] <op> | <摘要>`。\n\n';
    put('log.md', HEADER + '## [2020-03-07] note | 最新\n\n- a\n\n## [2020-03-07] lint | 同一天早一点\n\n## [2020-02-01] ingest | 中间\n\n## [2020-01-18] note | 最早\n\n'
      + '## [2020-04-01] practice | 以前被追加到末尾的\n\n');
    put('笔记/TCP 握手.md', '# TCP\n\n三次握手是为了防止已失效的连接请求报文突然又传到服务端。\n');
    chooseKbFolder(db, ext);
    expect(ucKb.overview(db).recentLog.slice(0, 4)).toEqual([
      '[2020-04-01] practice | 以前被追加到末尾的', '[2020-03-07] note | 最新', '[2020-03-07] lint | 同一天早一点', '[2020-02-01] ingest | 中间',
    ]);
    const raw = ucKb.overview(db).raws[0]!;
    const { opts } = scripted(JSON.stringify({
      summary: 's',
      ops: [{ action: 'create', slug: 'tcp', title: 'TCP 三次握手', category: '计算机网络', summary: 'x',
        body: '三次握手防止失效请求被误收。', quotes: ['三次握手是为了防止已失效的连接请求报文突然又传到服务端。'] }],
    }));
    applyIngest(db, (await proposeIngest(db, raw.id, opts)).id, ['tcp']);
    const log = fs.readFileSync(path.join(ext, 'log.md'), 'utf8');
    expect(log.startsWith(HEADER + '## [')).toBe(true);
    expect(log.split('\n').find((l) => l.startsWith('## ['))).toMatch(/^## \[\d{4}-\d{2}-\d{2}\] ingest \| 笔记\/TCP 握手\.md$/);
    expect(ucKb.overview(db).recentLog[0]).toMatch(/ingest \| 笔记\/TCP 握手\.md$/);
  });

  it('日志是往末尾追加的（我们自己的模板）：照旧追加；概览取最后几条、同一天越靠后越新', () => {
    const log = '# 知识库日志\n\n## [2020-01-01] ingest | 一\n\n## [2020-01-01] ingest | 二\n\n## [2020-02-01] practice | 三\n\n';
    expect(withLogEntry(log, '## [2020-03-01] ingest | 四\n\n')).toBe(log + '## [2020-03-01] ingest | 四\n\n');
    // 还没有条目、只有一条：都按追加
    expect(withLogEntry('# 知识库日志\n\n', 'x')).toBe('# 知识库日志\n\nx');
    const one = '# 知识库日志\n\n## [2020-01-01] ingest | 一\n\n';
    expect(withLogEntry(one, '## [2020-01-02] ingest | 二\n\n')).toBe(one + '## [2020-01-02] ingest | 二\n\n');
    put('log.md', log);
    chooseKbFolder(db, ext);
    expect(ucKb.overview(db).recentLog).toEqual(['[2020-02-01] practice | 三', '[2020-01-01] ingest | 二', '[2020-01-01] ingest | 一']);
  });

  it('子文件夹里的页面能被修改（目录里给的标识原样认）；新建页面的标识照旧收紧', async () => {
    put('wiki/concepts/TCP.md', PAGE('TCP', '面向连接。'));
    put('raw/n.md', '# n\n\nTCP 是面向连接的可靠传输协议，建立连接要经过三次握手。\n');
    chooseKbFolder(db, ext);
    const raw = ucKb.overview(db).raws[0]!;
    const { opts } = scripted(JSON.stringify({
      summary: 's',
      ops: [
        { action: 'update', slug: 'concepts/TCP', title: 'TCP', category: '计算机网络', summary: 'x',
          body: '面向连接，三次握手。', quotes: ['TCP 是面向连接的可靠传输协议'] },
        { action: 'create', slug: '../escape', title: '逃逸', category: '计算机网络', summary: 'x',
          body: '正文', quotes: ['TCP 是面向连接的可靠传输协议'] },
      ],
    }));
    const p = await proposeIngest(db, raw.id, opts);
    expect(p.ops.map((o) => o.slug)).toEqual(['concepts/TCP']);
    expect(p.dropped.map((d) => d.text)).toEqual(['逃逸']);
    applyIngest(db, p.id, ['concepts/TCP']);
    const t = fs.readFileSync(path.join(ext, 'wiki/concepts/TCP.md'), 'utf8');
    expect(t).toContain('面向连接，三次握手。');
    // 子文件夹里的页面，出处链接多一层 ../
    expect(t).toContain('](../../raw/n.md)');
    expect(readPage('concepts/TCP')!.quotes[0]!.raw).toBe('raw/n.md');
    expect(fs.existsSync(path.join(ext, 'escape.md'))).toBe(false);
  });

  it('文件夹不见了：不在原地建空的、索引一行不删；上传报「找不到」；面板说找不到', () => {
    put('raw/a.md', '# a\n\n一份足够长的资料，二十个字以上，用来建索引。');
    chooseKbFolder(db, ext);
    const n = (t: string) => (db.prepare(`SELECT COUNT(*) n FROM ${t}`).get() as { n: number }).n;
    expect(n('kb_raw')).toBe(1);
    const moved = `${ext}-moved`;
    fs.renameSync(ext, moved);
    try {
      const ov = ucKb.overview(db);
      expect(ov.ready).toBe(false);
      expect(ov.folder).toMatchObject({ custom: true, missing: true });
      syncKb(db);
      expect(n('kb_raw')).toBe(1);
      const src = path.join(dir, 'x.md');
      fs.writeFileSync(src, '# x\n\n又一份足够长的资料，二十个字以上。');
      expect(() => addRawFile(db, src)).toThrow(KbFolderMissing);
      expect(fs.existsSync(ext)).toBe(false);
    } finally {
      fs.renameSync(moved, ext);
    }
  });

  it('换文件夹：索引重建、待确认的整理建议作废；改回默认位置照样能用', async () => {
    put('raw/a.md', '# a\n\n三次握手是为了防止已失效的连接请求报文突然又传到服务端。');
    chooseKbFolder(db, ext);
    const raw = ucKb.overview(db).raws[0]!;
    const { opts } = scripted(JSON.stringify({ summary: 's', ops: [{ action: 'create', slug: 'a', title: 'A', category: '其它', summary: '', body: 'b', quotes: ['三次握手是为了防止已失效的连接请求报文'] }] }));
    const p = await proposeIngest(db, raw.id, opts);
    const back = chooseKbFolder(db, null);
    expect(back.folder).toMatchObject({ custom: false, name: 'kb' });
    expect((db.prepare('SELECT status FROM kb_proposals WHERE id = ?').get(p.id) as { status: string }).status).toBe('discarded');
    expect(ucKb.overview(db).raws).toEqual([]);
    expect(fs.existsSync(path.join(paths.kb, 'AGENTS.md'))).toBe(true);
    expect(fs.existsSync(paths.kbConfig)).toBe(false);
    // 原来那个文件夹原样留着
    expect(fs.readFileSync(path.join(ext, 'raw/a.md'), 'utf8')).toContain('三次握手');
  });

  it('选错了的文件夹拦下：根目录、家目录、数据目录和它的上级 / 里面', () => {
    expect(() => chooseKbFolder(db, '/')).toThrow(BadKbFolder);
    expect(() => chooseKbFolder(db, os.homedir())).toThrow(BadKbFolder);
    expect(() => chooseKbFolder(db, dir)).toThrow(BadKbFolder);
    expect(() => chooseKbFolder(db, path.dirname(dir))).toThrow(BadKbFolder);
    fs.mkdirSync(path.join(dir, 'facts'), { recursive: true });
    expect(() => chooseKbFolder(db, path.join(dir, 'facts'))).toThrow(BadKbFolder);
    expect(fs.existsSync(paths.kbConfig)).toBe(false);
  });

  it('选的文件夹不进 App 的备份', async () => {
    put('raw/secret-note.md', '# 只在我自己的文件夹里\n\n这份资料不该出现在备份包里。');
    chooseKbFolder(db, ext);
    const out = path.join(ext, '..', `${path.basename(ext)}-backup`);
    try {
      await createBackup(out);
      expect(fs.readdirSync(out, { recursive: true }).map(String).some((f) => f.includes('secret-note'))).toBe(false);
    } finally {
      fs.rmSync(out, { recursive: true, force: true });
    }
  });
});

describe('整理照 llm-wiki 自己建的库', () => {
  // 照用户的笔记拼的：规则在 CLAUDE.md、没有分类表，页面分在 concepts/ entities/ 底下，标题是「中文（English）」
  const RULES = '# 我的 wiki\n\n页面放在 wiki/concepts、wiki/entities 下，frontmatter 带 type / layer / mastery / tags。\n';
  const SKILLS = '---\ntitle: 技能渐进披露（Skills / Progressive Disclosure）\ntype: concept\nlayer: application\nmastery: applied\ntags: [agent, skills]\npractice:\nsources: []\ncreated: 2026-06-18\nupdated: 2026-06-18\n---\n\n# 技能渐进披露\n\n只放技能目录，用到再加载。见 [[tool-use]]\n';
  const RAW = '# Agent Skills\n\nSkills 的关键是 progressive disclosure：先给模型一份轻量目录，真正用到哪块，再去加载哪块。LangChain4j 也有类似的工具描述。\n';

  function setup(): void {
    put('CLAUDE.md', RULES);
    put('wiki/concepts/skills-progressive-disclosure.md', SKILLS);
    put('wiki/concepts/tool-use.md', '---\ntitle: 工具调用（Function Calling）\ntype: concept\n---\n调用工具。\n');
    put('wiki/entities/langchain4j.md', '---\ntitle: LangChain4j\ntype: entity\ncategory: framework\nhomepage: https://docs.langchain4j.dev/\ntags: [java]\n---\nJava 版 LangChain。\n');
    put('raw/skills.md', RAW);
    chooseKbFolder(db, ext);
  }

  it('改一页：长标题、子文件夹里的页也挑得中；frontmatter 在原来那份上改 —— 不认识的字段、列表写法、实体的 category 都原样留着', async () => {
    setup();
    const raw = ucKb.overview(db).raws.find((r) => r.file === 'raw/skills.md')!;
    const body = '# 技能渐进披露\n\n只放技能目录，用到再加载。见 [[tool-use]]\n\n先给目录、用到再加载。';
    const { opts, calls } = scripted(JSON.stringify({ summary: 's', ops: [
      { action: 'update', slug: 'concepts/skills-progressive-disclosure', title: '技能渐进披露（Skills / Progressive Disclosure）',
        category: '其它', summary: 'x', body, quotes: ['先给模型一份轻量目录，真正用到哪块，再去加载哪块。'] },
      { action: 'update', slug: 'entities/langchain4j', title: 'LangChain4j', category: '其它', body: 'Java 版 LangChain。也有工具描述。',
        quotes: ['LangChain4j 也有类似的工具描述。'] },
    ] }));
    const p = await proposeIngest(db, raw.id, opts);
    // 以前只拿完整标题和带子文件夹的整个标识去找：一页都挑不中，两条修改都会被丢掉
    expect(calls[0]!.prompt).toContain('<<<页面 slug=concepts/skills-progressive-disclosure>>>');
    expect(calls[0]!.prompt).toContain('wiki/ 下已有的子文件夹：concepts、entities');
    expect(p.dropped).toEqual([]);
    // 子文件夹里的 [[tool-use]] 认得出，不算断链；修改不改分类，照原来的显示
    expect(p.ops.map((o) => [o.slug, o.category, o.missingLinks])).toEqual([
      ['concepts/skills-progressive-disclosure', 'concepts', []],
      ['entities/langchain4j', 'framework', []],
    ]);
    applyIngest(db, p.id, p.ops.map((o) => o.slug));
    const after = fs.readFileSync(path.join(ext, 'wiki/concepts/skills-progressive-disclosure.md'), 'utf8');
    const head = after.slice(0, after.indexOf('\n---', 3) + 4);
    expect(head).toBe([
      '---', 'title: 技能渐进披露（Skills / Progressive Disclosure）', 'type: concept', 'layer: application', 'mastery: applied',
      'tags: [agent, skills]', 'practice:', 'sources: [raw/skills.md]', 'created: 2026-06-18', `updated: ${todayLocal()}`, '---',
    ].join('\n'));
    expect(after).toContain('## 出处\n\n- 「先给模型一份轻量目录，真正用到哪块，再去加载哪块。」 —— [skills.md](../../raw/skills.md)');
    const ent = fs.readFileSync(path.join(ext, 'wiki/entities/langchain4j.md'), 'utf8');
    expect(ent).toContain('category: framework\n');
    expect(ent).toContain('homepage: https://docs.langchain4j.dev/\n');
    expect(ent).not.toContain('summary:');
  });

  it('新建：放进已有的子文件夹、照规则补的字段写进 frontmatter；程序管的字段模型改不了；没有的子文件夹、越界的写法照旧拦下', async () => {
    setup();
    const raw = ucKb.overview(db).raws.find((r) => r.file === 'raw/skills.md')!;
    const op = (slug: string, extra: Record<string, unknown> = {}) => ({
      action: 'create', slug, title: `T ${slug}`, category: '随便写的', summary: 's', body: '先给目录。',
      quotes: ['先给模型一份轻量目录，真正用到哪块，再去加载哪块。'], ...extra,
    });
    const { opts } = scripted(JSON.stringify({ summary: 's', ops: [
      op('concepts/progressive-loading', { front: { type: 'concept', mastery: 'introduced', tags: ['agent', 'context'], visibility: 'public', Sources: ['x'], 'bad key': 'x', created: '2026-10-07' } }),
      op('drafts/x'),
      op('../escape'),
      op('concepts/../../x'),
    ] }));
    const p = await proposeIngest(db, raw.id, opts);
    expect(p.ops.map((o) => [o.slug, o.category])).toEqual([['concepts/progressive-loading', 'concepts']]);
    expect(p.ops[0]!.front).toEqual([
      { key: 'type', value: ['concept'], list: false },
      { key: 'mastery', value: ['introduced'], list: false },
      { key: 'tags', value: ['agent', 'context'], list: true },
      { key: 'created', value: ['2026-10-07'], list: false },
    ]);
    expect(p.dropped.map((d) => d.reason)).toEqual([
      expect.stringContaining('子文件夹「drafts」不存在'),
      expect.stringContaining('页面标识'),
      expect.stringContaining('页面标识'),
    ]);
    applyIngest(db, p.id, ['concepts/progressive-loading']);
    const t = fs.readFileSync(path.join(ext, 'wiki/concepts/progressive-loading.md'), 'utf8');
    expect(t.slice(0, t.indexOf('\n---', 3) + 4)).toBe([
      // 那个库的页面都不写 visibility（= private），新建的也不多这一行；created 和 updated 挨着
      '---', 'title: T concepts/progressive-loading', 'type: concept', 'mastery: introduced', 'tags: [agent, context]',
      'summary: s', 'sources: [raw/skills.md]', 'created: 2026-10-07', `updated: ${todayLocal()}`, '---',
    ].join('\n'));
    expect(fs.existsSync(path.join(ext, 'drafts'))).toBe(false);
    expect(readPage('concepts/progressive-loading')!.front.category).toBe('concepts');
  });

  it('体检：实体页的 homepage 算出处；根目录文档（规则、规划）里的链接算引用，index.md 和 log.md 里的不算', () => {
    setup();
    put('wiki/practice/proj.md', '---\ntitle: 我的项目\ntype: practice\n---\n做了个项目。\n');
    put('wiki/concepts/only-in-index.md', '---\ntitle: 只在目录里\n---\n没人链我。\n');
    put('learning-paths.md', '# 规划\n\n主线是 [[proj]]。\n');
    put('index.md', '# 目录\n\n- [[only-in-index]]\n- [[proj]]\n');
    fs.appendFileSync(path.join(ext, 'log.md'), '\n## [2026-10-07] note | 动过 [[only-in-index]]\n');
    syncKb(db);
    const l = lintKb(db);
    expect(l.orphans).toContain('concepts/only-in-index');
    expect(l.orphans).not.toContain('practice/proj');
    expect(l.noSources).not.toContain('entities/langchain4j');
    expect(l.noSources).toContain('practice/proj');
  });
});

describe('提问', () => {
  function seed(): void {
    put('raw/n.md', '# n\n\n资料原文。');
    put('wiki/tcp.md', PAGE('TCP 三次握手', '三次握手是为了防止已失效的连接请求报文突然又传到服务端。\n\n握手需要三个报文段。'));
    put('wiki/udp.md', PAGE('UDP', 'UDP 不建立连接，开销小，适合音视频。'));
    put('wiki/redis.md', '---\ntitle: Redis 持久化\ncategory: 数据库\n---\nRDB 是快照，AOF 记录写命令。\n');
    chooseKbFolder(db, ext);
  }

  it('只交相关的页；引用对得上原文才算数，引了没交的页、编的原文都丢掉', async () => {
    seed();
    const { opts, calls } = scripted(JSON.stringify({
      found: true,
      answer: '为了防止已失效的请求被误收。见 [[tcp]]。',
      citations: [
        { page: 'tcp', quote: '三次握手是为了防止已失效的连接请求报文突然又传到服务端。' },
        { page: 'tcp', quote: '三次握手能提升吞吐量' },
        { page: 'redis', quote: 'RDB 是快照' },
      ],
    }));
    const a = await askKb(db, 'TCP 为什么要三次握手？', opts);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.prompt).toContain('标识=tcp');
    expect(calls[0]!.prompt).not.toContain('RDB');
    expect(a.grounded).toBe(true);
    expect(a.citations).toEqual([{ slug: 'tcp', title: 'TCP 三次握手', quote: '三次握手是为了防止已失效的连接请求报文突然又传到服务端。' }]);
    expect(a.dropped).toBe(2);
    expect(a.blocks[0]!.text).toContain('cvkb://page/tcp');
    // 只给人看，不落盘
    expect(fs.readdirSync(path.join(ext, 'raw'))).toEqual(['n.md']);
  });

  it('一条引用都对不上、或模型说没有 → 没有依据，不让存；一页都不相关时不问模型', async () => {
    seed();
    const bad = scripted(JSON.stringify({ found: true, answer: '三次握手为了安全。', citations: [{ page: 'tcp', quote: '为了安全' }] }));
    const a = await askKb(db, 'TCP 三次握手为什么', bad.opts);
    expect(a.grounded).toBe(false);
    expect(() => saveAnswerToKb(db, a)).toThrow(/没有核对得上的出处/);
    const no = scripted(JSON.stringify({ found: false, answer: '知识库里没有写到。', citations: [{ page: 'tcp', quote: '握手需要三个报文段。' }] }));
    expect((await askKb(db, 'TCP 握手', no.opts)).grounded).toBe(false);
    const none = scripted('{}');
    const z = await askKb(db, 'Kubernetes 调度器', none.opts);
    expect(none.calls).toHaveLength(0);
    expect(z.grounded).toBe(false);
  });

  it('存进知识库：回答存成一份资料、出一份新建一页的建议；人勾了才写，出处指回那份资料', async () => {
    seed();
    const { opts } = scripted(JSON.stringify({
      found: true, answer: '为了防止已失效的请求被误收。',
      citations: [{ page: 'tcp', quote: '三次握手是为了防止已失效的连接请求报文突然又传到服务端。' }],
    }));
    const a = await askKb(db, 'TCP 为什么要三次握手？', opts);
    const p = saveAnswerToKb(db, a);
    expect(p.status).toBe('pending');
    expect(p.ops).toHaveLength(1);
    expect(p.ops[0]).toMatchObject({ action: 'create', title: 'TCP 为什么要三次握手', category: '计算机网络' });
    expect(p.ops[0]!.body).toContain('[[tcp]]');
    const rawFile = (db.prepare('SELECT file FROM kb_raw WHERE id = ?').get(p.rawId) as { file: string }).file;
    expect(rawFile).toMatch(/^raw\/.*问答-TCP-为什么要三次握手\.md$/);
    // 还没写页面
    const slug = p.ops[0]!.slug;
    expect(readPage(slug)).toBeNull();
    applyIngest(db, p.id, [slug]);
    expect(readPage(slug)!.quotes[0]!.raw).toBe(rawFile);
  });

  it('存的时候重新核引用：外壳传回来的回答被改过（引用不是页面原文）就不存', async () => {
    seed();
    const { opts } = scripted(JSON.stringify({
      found: true, answer: '答', citations: [{ page: 'tcp', quote: '握手需要三个报文段。' }],
    }));
    const a = await askKb(db, 'TCP 握手', opts);
    const forged = { ...a, citations: [{ slug: 'tcp', title: 'x', quote: '握手需要五个报文段。' }] };
    expect(() => saveAnswerToKb(db, forged)).toThrow(/原文对不上/);
    expect(fs.readdirSync(path.join(ext, 'raw'))).toEqual(['n.md']);
  });

  it('引用核对：去空白比、太短不算、同一句只记一次', () => {
    const pages = new Map([['p', { title: 'P', body: '一句 很长 的原文，用来核对。' }]]);
    const r = checkCitations([
      { page: 'p', quote: '一句很长的原文' },
      { page: 'p', quote: '一句 很长的原文' },
      { page: 'p', quote: '一句' },
      { page: 'q', quote: '一句很长的原文' },
    ], pages);
    expect(r.citations).toHaveLength(1);
    expect(r.dropped).toBe(2);
  });

  it('提问也走隐私路由：页面是 private，只收公开内容的接入点不行', async () => {
    seed();
    const provider: Provider = {
      spec: { id: 'api:pub', kind: 'api', max_visibility: 'public', model: 'm' },
      isAvailable: () => true,
      async complete() { return { text: '{}' }; },
    };
    const opts = { registry: new Map([['api:pub', provider]]), routes: { kb_query: { provider: 'api:pub', fallback: [] } }, availability: () => true };
    await expect(askKb(db, 'TCP 三次握手', opts)).rejects.toThrow(/私|敏感|private|保密/);
    expect(lintKb(db).brokenLinks).toEqual([]);
  });
});

describe('预览', () => {
  it('表格：表头、各行、对齐；格子里转义的竖线不切、[[a\\|名字]] 照样是链接', () => {
    const b = renderBlocks('| 命令 | 说明 | 数 |\n|:---|:---:|---:|\n| SET | 设置 [[a\\|甲]] | 1 |\n| a \\| b | 短 |\n\n下一段', () => '甲');
    expect(b[0]).toEqual({
      kind: 'table',
      header: ['命令', '说明', '数'],
      rows: [['SET', '设置 [甲](cvkb://page/a)', '1'], ['a \\| b', '短', '']],
      align: ['left', 'center', 'right'],
    });
    expect(b[1]).toEqual({ kind: 'para', text: '下一段' });
  });

  it('图片：网络图片只认 https；本地的按所在目录解析、出不了根；一行里有字有图按先后切开', () => {
    const b = renderBlocks([
      '![TCP 头部](https://cdn.example.com/tcp.png)',
      '![](http://insecure.example.com/a.png)',
      '前面的字 ![图](../assets/a.png "标题") 后面的字',
      '![逃出去](../../../etc/passwd.png)',
      '![[b.png|300]]',
    ].join('\n'), undefined, { dir: 'raw/reading' });
    expect(b).toEqual([
      { kind: 'image', src: 'https://cdn.example.com/tcp.png', text: 'TCP 头部' },
      { kind: 'para', text: '前面的字' },
      { kind: 'image', src: 'cvkb://file/raw%2Fassets%2Fa.png', text: '图' },
      { kind: 'para', text: '后面的字' },
      { kind: 'para', text: '逃出去' },
      { kind: 'image', src: 'cvkb://file/raw%2Freading%2Fb.png', text: 'b.png' },
    ]);
  });

  it('列表：几级缩进按先后算（两格、四格都行）、勾选框、编号照原文（空一行接着编不从 1 重来）；平铺的无序列表不带附加信息', () => {
    const b = renderBlocks('- 甲\n    - 甲一\n        - 甲一a\n    - 甲二\n- [x] 做完\n- [ ] 没做\n\n1. 一\n\n2. 二\n   1. 二之一\n\n- 平\n- 铺');
    expect(b[0]).toEqual({
      kind: 'list', ordered: false, items: ['甲', '甲一', '甲一a', '甲二', '做完', '没做'],
      marks: [{ depth: 0 }, { depth: 1 }, { depth: 2 }, { depth: 1 }, { depth: 0, checked: true }, { depth: 0, checked: false }],
    });
    expect(b[1]).toMatchObject({ ordered: true, items: ['一'], marks: [{ depth: 0, n: 1 }] });
    expect(b[2]).toMatchObject({ ordered: true, items: ['二', '二之一'], marks: [{ depth: 0, n: 2 }, { depth: 1, n: 1 }] });
    expect(b[3]).toEqual({ kind: 'list', ordered: false, items: ['平', '铺'] });
  });

  it('frontmatter 不进预览；没有 frontmatter 原样；~~~ 也是代码块', () => {
    expect(stripFrontmatter('---\ntitle: x\ntags: [a]\n---\n# 正文\n')).toBe('# 正文\n');
    expect(stripFrontmatter('# 没有\n---\n')).toBe('# 没有\n---\n');
    expect(renderBlocks('~~~\n| 不是表格 |\n~~~')).toEqual([{ kind: 'code', text: '| 不是表格 |' }]);
  });

  it('Markdown 资料带预览（图片按资料自己的目录解析）、纯文本没有；原文照旧一字不差', () => {
    put('笔记/网络/TCP.md', '---\ntags: [net]\n---\n# TCP\n\n![握手](../img/hs.png)\n\n| a | b |\n|---|---|\n| 1 | 2 |\n');
    put('笔记/纯文本.txt', '# 不渲染\n- 原样');
    chooseKbFolder(db, ext);
    const raws = ucKb.overview(db).raws;
    const md = ucKb.raw(db, raws.find((r) => r.file.endsWith('.md'))!.id);
    expect(md.text.startsWith('---\ntags')).toBe(true);
    expect(md.blocks!.map((x) => x.kind)).toEqual(['heading', 'image', 'table']);
    expect(md.blocks![1]!.src).toBe('cvkb://file/%E7%AC%94%E8%AE%B0%2Fimg%2Fhs.png');
    expect(ucKb.raw(db, raws.find((r) => r.file.endsWith('.txt'))!.id).blocks).toBeNull();
  });

  it('本地图片只给知识库文件夹里的图片文件：出根的、指出去的软链接、不是图片的、文件夹外的都拿不到', () => {
    put('assets/a.png', 'PNGDATA');
    put('notes/secret.md', '不是图片');
    const outside = path.join(dir, 'outside.png');
    fs.writeFileSync(outside, 'OUT');
    fs.symlinkSync(outside, path.join(ext, 'assets', 'link.png'));
    chooseKbFolder(db, ext);
    expect(readKbAsset('assets/a.png')).toEqual({ mime: 'image/png', base64: Buffer.from('PNGDATA').toString('base64') });
    expect(readKbAsset('assets/link.png')).toBeNull();
    expect(readKbAsset('notes/secret.md')).toBeNull();
    expect(readKbAsset('../outside.png')).toBeNull();
    expect(readKbAsset(outside)).toBeNull();
    expect(readKbAsset('assets/none.png')).toBeNull();
  });
});

describe('文件树', () => {
  it('摊平成先序 + 深度：页面那一支在最前、资料原件第二；文件夹在文件前；英文开头的排在汉字前；知识库自己的文件排在根的最后', () => {
    put('CLAUDE.md', '# 规则\n');
    put('index.md', '# 目录\n');
    put('wiki/concepts/rag.md', PAGE('RAG 检索增强', '正文'));
    put('wiki/concepts/agent.md', PAGE('智能体', '正文'));
    put('wiki/udp.md', PAGE('UDP', '正文'));
    put('raw/2026/10-b.md', '# b\n\n一份足够长的资料，二十个字以上，用来建索引。');
    put('raw/2026/2-a.md', '# a\n\n另一份足够长的资料，二十个字以上，用来建索引。');
    put('daily/周总结.md', '# 周\n\n第三份足够长的资料，二十个字以上，用来建索引。');
    put('学习路线.md', '# 路线\n\n根上的一篇笔记，二十个字以上，用来建索引。');
    chooseKbFolder(db, ext);
    const tree = ucKb.overview(db).tree;
    expect(tree.map((r) => `${'  '.repeat(r.depth)}${r.kind === 'dir' ? `${r.name}/ ${r.count}` : r.name}`)).toEqual([
      'wiki/ 3',
      '  concepts/ 2',
      '    RAG 检索增强',
      '    智能体',
      '  UDP',
      'raw/ 2',
      '  2026/ 2',
      '    2-a',
      '    10-b',
      'daily/ 1',
      '  周总结',
      '学习路线',
      // 有 CLAUDE.md 当规则，就不再补一份 AGENTS.md
      'CLAUDE.md',
      'index.md',
      'log.md',
    ]);
    expect(tree.find((r) => r.name === 'RAG 检索增强')).toMatchObject({ kind: 'page', slug: 'concepts/rag', path: 'wiki/concepts/rag.md' });
    expect(tree.find((r) => r.name === '2-a')).toMatchObject({ kind: 'raw', path: 'raw/2026/2-a.md' });
  });

  it('照磁盘上的样子：空文件夹也列（wiki/ 还没页面时不消失）、图片和别的文件也列、隐藏目录和工具目录不列', () => {
    put('raw/note.md', '# 笔记\n\n一份足够长的资料，二十个字以上，用来建索引。');
    put('raw/assets/fig.png', 'PNG');
    put('raw/img/flow.drawio', '<mxfile/>');
    put('.obsidian/workspace.json', '{}');
    put('.claude/settings.json', '{}');
    chooseKbFolder(db, ext);
    fs.mkdirSync(path.join(ext, 'wiki', 'concepts'), { recursive: true });
    const tree = ucKb.overview(db).tree;
    expect(tree.map((r) => `${'  '.repeat(r.depth)}${r.kind}:${r.name}${r.kind === 'dir' ? ` ${r.count}` : ''}`)).toEqual([
      'dir:wiki 0',
      '  dir:concepts 0',
      'dir:raw 3',
      '  dir:assets 1',
      '    image:fig.png',
      '  dir:img 1',
      '    file:flow.drawio',
      '  raw:note',
      'meta:AGENTS.md',
      'meta:CLAUDE.md',
      'meta:index.md',
      'meta:log.md',
    ]);
  });

  it('App 不显示的文件交给系统打开：只给知识库文件夹里的普通文件，出根的、软链接指出去的、文件夹本身都不给', () => {
    put('raw/img/flow.drawio', '<mxfile/>');
    const outside = path.join(dir, 'outside.drawio');
    fs.writeFileSync(outside, 'x');
    fs.symlinkSync(outside, path.join(ext, 'raw', 'link.drawio'));
    chooseKbFolder(db, ext);
    expect(kbFileForOpen('raw/img/flow.drawio')).toBe(fs.realpathSync(path.join(ext, 'raw/img/flow.drawio')));
    expect(kbFileForOpen('raw/link.drawio')).toBeNull();
    expect(kbFileForOpen('../outside.drawio')).toBeNull();
    expect(kbFileForOpen(outside)).toBeNull();
    expect(kbFileForOpen('raw/img')).toBeNull();
  });

  it('有待确认的整理建议的资料带标记', () => {
    const t = buildKbTree([], [
      { id: 'r1', file: 'raw/a.md', name: 'a.md', sha256: 'x', bytes: 1, visibility: 'private', addedAt: '', ingestedAt: null, pendingProposal: 'kbp_1' },
      { id: 'r2', file: 'raw/b.md', name: 'b.md', sha256: 'y', bytes: 1, visibility: 'private', addedAt: '', ingestedAt: null, pendingProposal: null },
    ], []);
    expect(t.filter((r) => r.kind === 'raw').map((r) => [r.name, r.pending ?? false])).toEqual([['a', true], ['b', false]]);
  });

  it('根上的规则、目录、日志能打开（带预览、链接认得出页面）；别的名字一概不给', () => {
    put('wiki/tcp.md', PAGE('TCP', '正文'));
    chooseKbFolder(db, ext);
    fs.writeFileSync(path.join(ext, 'index.md'), '# 目录\n\n- [[tcp]]\n');
    const m = ucKb.metaFile(db, 'index.md');
    expect(m.blocks.map((b) => b.text ?? (b.items ?? []).join())).toEqual(['目录', '[TCP](cvkb://page/tcp)']);
    expect(ucKb.metaFile(db, 'AGENTS.md').text).toContain('## 分类');
    put('wiki/secret.md', PAGE('秘', '不该经这条路读'));
    expect(() => ucKb.metaFile(db, 'wiki/secret.md')).toThrow();
    expect(() => ucKb.metaFile(db, '../index.md')).toThrow();
    fs.writeFileSync(path.join(dir, 'facts.md'), 'x');
    expect(() => ucKb.metaFile(db, '../../facts.md')).toThrow();
  });
});
