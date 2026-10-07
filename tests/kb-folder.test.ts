import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  BadKbFolder,
  acceptKbQuiz,
  chooseKbFolder,
  categoriesFrom,
  createBackup,
  dailySet,
  kbPaths,
  openDb,
  paths,
  practiceSources,
  proposeDigest,
  proposeKbQuiz,
  readKbAsset,
  kbFileForOpen,
  recordAttempt,
  renderBlocks,
  stripFrontmatter,
  readRules,
  saveDigest,
  setSourceRule,
  syncKb,
  takeCardsFor,
  todayLocal,
  ucKb,
  type Db,
  type Provider,
} from '@assit/core';

/**
 * 知识库文件夹守门。2026-10-07 起知识库是你在本地自己维护的文件夹，App 只读、只按它出题。
 *
 * 要断言的是：
 *   - **App 不往那个文件夹里写任何一个字节**：选文件夹、看页面 / 资料 / 规则 / 图片、收题、出题、存小结之后，
 *     文件夹里的文件和目录和之前一模一样（空文件夹也不补骨架）
 *   - 原有的笔记原地算资料，不拷进数据目录；别的工具建的子文件夹页面、大写文件名照样读
 *   - 文件夹不见了：不在原地建空的，索引不清空
 *   - 换文件夹：索引重建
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
  const calls: { prompt: string }[] = [];
  const provider: Provider = {
    spec: { id: 'api:mine', kind: 'api', max_visibility: 'private', model: 'm' },
    isAvailable: () => true,
    async complete(req) {
      calls.push({ prompt: req.prompt });
      return { text: typeof reply === 'function' ? reply(req.prompt) : reply };
    },
  };
  const r = { provider: 'api:mine', fallback: [] };
  return { opts: { registry: new Map([['api:mine', provider]]), routes: { kb_quiz: r, practice_digest: r }, availability: () => true }, calls };
}

function put(rel: string, body: string): string {
  const p = path.join(ext, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, body, 'utf8');
  return p;
}

/** 文件夹里的每个文件（内容）和每个目录（`/`）。多一个空目录、多一个字节都看得出来 */
function snapshot(root: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const f of fs.readdirSync(root, { recursive: true }).map(String).sort()) {
    const abs = path.join(root, f);
    const st = fs.lstatSync(abs);
    out[f] = st.isFile() ? fs.readFileSync(abs, 'utf8') : st.isDirectory() ? '/' : `-> ${fs.readlinkSync(abs)}`;
  }
  return out;
}

const PAGE = (title: string, body: string) => `---\ntitle: ${title}\ncategory: 计算机网络\n---\n${body}\n`;

describe('只读', () => {
  it('空文件夹：一个字节都不写（不补骨架），数据目录里也不建 kb/；面板照样打开，0 页', () => {
    const r = chooseKbFolder(db, ext);
    expect(r.folder).toMatchObject({ name: path.basename(ext), custom: true, missing: false, schema: null });
    expect(fs.readdirSync(ext)).toEqual([]);
    expect(kbPaths.root).toBe(path.resolve(ext));
    expect(fs.existsSync(paths.kb)).toBe(false);
    const ov = ucKb.overview(db);
    expect(ov.ready).toBe(true);
    expect(ov.pages).toEqual([]);
    expect(ov.tree).toEqual([]);
    expect(ov.recentLog).toEqual([]);
    // 没有规则文件：分类用默认表（出题要认得出「算法与数据结构」）
    expect(categoriesFrom(readRules())).toContain('算法与数据结构');
    expect(fs.readdirSync(ext)).toEqual([]);
  });

  it('看、收题、设题源、出题、存小结：知识库文件夹里的文件和目录一个都没变', async () => {
    put('CLAUDE.md', '# 我的 wiki 规则\n\n## 分类\n\n- 网络\n- 算法与数据结构\n');
    put('index.md', '# 我手写的目录\n\n- [[TCP Handshake]]\n');
    put('log.md', '# Log\n\n## [2020-03-01] note | 新\n\n## [2020-01-01] note | 旧\n\n');
    put('raw/net.md', '# 网络\n\n三次握手是为了防止已失效的连接请求报文突然又传到服务端。');
    put('raw/fig.png', 'PNG');
    put('wiki/concepts/TCP Handshake.md', '---\ntitle: TCP 握手\ncategory: 网络\n---\n三次握手是为了防止已失效的连接请求报文突然又传到服务端。\n\n'
      + '> **面试**：「为什么要三次握手？」→ 防止失效的连接请求被误收\n\n见 [[udp]]\n');
    put('wiki/udp.md', PAGE('UDP', 'UDP 不建立连接，开销小。见 [[TCP Handshake]]'));
    const before = snapshot(ext);

    chooseKbFolder(db, ext);
    const ov = ucKb.overview(db);
    ucKb.page(db, 'concepts/TCP Handshake');
    ucKb.raw(db, ov.raws[0]!.id);
    ucKb.metaFile(db, 'index.md');
    ucKb.metaFile(db, 'log.md');
    readKbAsset('raw/fig.png');
    // 页面里写好的题收进题库；题源设置（不出题、改主题）记在 App 的配置里
    expect(takeCardsFor(db, { file: 'wiki/concepts/TCP Handshake.md', count: 10 }).added).toBe(1);
    setSourceRule(db, { path: 'raw', exclude: true });
    setSourceRule(db, { path: 'wiki', topic: '计算机网络' });
    expect(practiceSources(db).dirs.find((d) => d.path === 'raw')?.excluded).toBe(true);
    dailySet(db);
    // 按笔记出题、收题
    const { opts } = scripted((prompt) => (prompt.includes('卡点') || prompt.includes('自评')
      ? JSON.stringify({ summary: '握手讲不清。', weak: [{ topic: '网络', why: '失效请求', note: 1 }], next: ['重读握手'] })
      : JSON.stringify({ questions: [{ note: 1, question: '握手为什么不是两次？', quote: '防止已失效的连接请求报文突然又传到服务端' }] })));
    const quiz = await proposeKbQuiz(db, { kind: 'concept', count: 1, files: ['wiki/concepts/TCP Handshake.md'] }, opts);
    expect(quiz.proposals).toHaveLength(1);
    const accepted = acceptKbQuiz(db, { day: todayLocal(), items: quiz.proposals.map((p) => ({ file: p.file, question: p.question, quote: p.quote, kind: p.kind })) });
    expect(accepted.added).toBe(1);
    // 做一道、写小结、存下
    const qid = (db.prepare("SELECT id FROM questions WHERE kb_page IS NOT NULL ORDER BY collected_at DESC LIMIT 1").get() as { id: string }).id;
    recordAttempt(db, { questionId: qid, grade: 2, note: '说不清失效请求' });
    saveDigest(db, await proposeDigest(db, todayLocal(), opts));
    expect(ucKb.overview(db).recentLog).toEqual(['[2020-03-01] note | 新', '[2020-01-01] note | 旧']);

    expect(snapshot(ext)).toEqual(before);
  });

  it('有东西的文件夹：笔记原地算资料、不拷进数据目录；子文件夹和大写文件名的页面照读；隐藏目录不进', () => {
    put('CLAUDE.md', '# 我的 wiki 规则\n\n## 分类\n\n- 网络\n- 系统\n');
    put('笔记/网络/TCP 握手.md', '# TCP\n\n三次握手是为了防止已失效的连接请求报文突然又传到服务端。');
    put('.obsidian/workspace.md', '不该算资料');
    put('wiki/concepts/TCP Handshake.md', PAGE('TCP 握手', '握手三次。见 [[udp]]'));
    put('wiki/udp.md', PAGE('UDP', '不建立连接。见 [[TCP Handshake]]'));

    const r = chooseKbFolder(db, ext);
    expect(r.folder.schema).toBe('CLAUDE.md');
    expect(categoriesFrom(readRules())).toEqual(['网络', '系统', '其它']);

    const ov = ucKb.overview(db);
    expect(ov.ready).toBe(true);
    expect(ov.raws.map((x) => x.file)).toEqual(['笔记/网络/TCP 握手.md']);
    expect(ov.pages.map((p) => p.slug).sort()).toEqual(['concepts/TCP Handshake', 'udp']);
    // [[TCP Handshake]] 按文件名认到子文件夹里那页
    const pv = ucKb.page(db, 'udp');
    expect(pv.blocks.map((b) => b.text).join('\n')).toContain('cvkb://page/concepts%2FTCP%20Handshake');
    expect(ucKb.page(db, 'concepts/TCP Handshake').backlinks.map((b) => b.slug)).toEqual(['udp']);
    expect(fs.existsSync(paths.kb)).toBe(false);
  });

  it('别的工具建的 wiki：表格里转义过的 [[a\\|名字]] 认得出、没写 category 按子文件夹归；frontmatter sources 点名的资料页反向链接里有它，标签、资料名撞上页名不算', () => {
    put('wiki/concepts/rag.md', '---\ntitle: RAG\nsources: [2026-05-19-jichi]\n---\n| 相关 | 说明 |\n|---|---|\n| [[agent\\|Agent]] | 见 |\n');
    put('wiki/concepts/agent.md', '---\ntitle: Agent\n---\n见 [[rag]]\n');
    put('wiki/concepts/mcp.md', '---\ntitle: MCP\ntags: [lonely]\nsources: [2026-05-19-jichi-mcp]\n---\n协议。\n');
    put('wiki/sources/2026-05-19-jichi-mcp.md', '---\ntitle: 鸡翅课·MCP\nsource_url: https://example.com/mcp\n---\n课程摘要。\n');
    put('wiki/concepts/lonely.md', '---\ntitle: 孤页\n---\n没人链我。\n');
    put('raw/lonely.md', '# 一份资料\n\n这一句足够长，算一份资料。');
    put('wiki/notes.md', '---\ntitle: 笔记\nsources:\n  - raw/lonely.md\n---\n见 [[mcp]]\n');
    chooseKbFolder(db, ext);
    const ov = ucKb.overview(db);
    expect(ov.pages.filter((p) => p.slug.startsWith('concepts/')).map((p) => p.category)).toEqual(['concepts', 'concepts', 'concepts', 'concepts']);
    expect(JSON.stringify(ucKb.page(db, 'concepts/rag').blocks)).toContain('cvkb://page/concepts%2Fagent');
    expect(ucKb.page(db, 'concepts/rag').blocks.map((b) => b.text ?? '').join('')).not.toContain('cvkb://page/agent%5C');
    expect(ucKb.page(db, 'sources/2026-05-19-jichi-mcp').backlinks.map((b) => b.slug)).toEqual(['concepts/mcp']);
    expect(ucKb.page(db, 'concepts/lonely').backlinks).toEqual([]);
  });

  it('日志：新的写在最上面的取最近的几条（同一天照文件里的先后、被追加到末尾的新条目照样排前面）；往末尾追加的取最后几条', () => {
    const HEADER = '# Log\n\n时间倒序，最新在最上方。条目格式：`## [YYYY-MM-DD] <op> | <摘要>`。\n\n';
    put('log.md', HEADER + '## [2020-03-07] note | 最新\n\n- a\n\n## [2020-03-07] lint | 同一天早一点\n\n## [2020-02-01] ingest | 中间\n\n## [2020-01-18] note | 最早\n\n'
      + '## [2020-04-01] practice | 以前被追加到末尾的\n\n');
    chooseKbFolder(db, ext);
    expect(ucKb.overview(db).recentLog.slice(0, 4)).toEqual([
      '[2020-04-01] practice | 以前被追加到末尾的', '[2020-03-07] note | 最新', '[2020-03-07] lint | 同一天早一点', '[2020-02-01] ingest | 中间',
    ]);
    fs.writeFileSync(path.join(ext, 'log.md'), '# 知识库日志\n\n## [2020-01-01] ingest | 一\n\n## [2020-01-01] ingest | 二\n\n## [2020-02-01] practice | 三\n\n');
    expect(ucKb.overview(db).recentLog).toEqual(['[2020-02-01] practice | 三', '[2020-01-01] ingest | 二', '[2020-01-01] ingest | 一']);
  });

  it('文件夹不见了：不在原地建空的、索引一行不删；面板说找不到', () => {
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
      expect(fs.existsSync(ext)).toBe(false);
    } finally {
      fs.renameSync(moved, ext);
    }
  });

  it('换文件夹：索引整个重建；原来那个文件夹原样留着', () => {
    put('raw/a.md', '# a\n\n三次握手是为了防止已失效的连接请求报文突然又传到服务端。');
    chooseKbFolder(db, ext);
    expect(ucKb.overview(db).raws.map((r) => r.file)).toEqual(['raw/a.md']);
    const other = fs.mkdtempSync(path.join(os.tmpdir(), 'cv-kbf-other-'));
    try {
      fs.writeFileSync(path.join(other, 'b.md'), '# b\n\n另一个文件夹里的一份资料，二十个字以上。');
      const r = chooseKbFolder(db, other);
      expect(r.folder).toMatchObject({ custom: true, name: path.basename(other) });
      expect(ucKb.overview(db).raws.map((x) => x.file)).toEqual(['b.md']);
      expect(fs.readdirSync(other)).toEqual(['b.md']);
    } finally {
      fs.rmSync(other, { recursive: true, force: true });
    }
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
      'CLAUDE.md',
      'index.md',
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

  it('根上的规则、目录、日志能打开（带预览、链接认得出页面）；别的名字一概不给', () => {
    put('wiki/tcp.md', PAGE('TCP', '正文'));
    put('AGENTS.md', '# 规则\n\n## 分类\n\n- 网络\n');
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
