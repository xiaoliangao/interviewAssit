import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  MIGRATIONS,
  NoKbNotes,
  acceptKbQuiz,
  addQuestion,
  chooseKbFolder,
  classifyNote,
  dailySet,
  extractCards,
  openDb,
  paths,
  practiceBoard,
  practiceSources,
  proposeKbQuiz,
  recordAttempt,
  setSourceRule,
  takeCardsFor,
  ucKb,
  type Db,
  type Provider,
} from '@assit/core';

/**
 * 按知识库出题的守门（DESIGN §9.7「从知识库出题」）。知识库是用户自己的文件夹，长什么样都有，所以要断言的是：
 *
 *   - 认题不挑排法：llm-wiki 的「面试」标记、JavaGuide 那种问句标题、问答对、`问题::答案` 卡片、英文笔记、
 *     力扣题单的链接、一题一个文件的题解，都认得出；纯散文一道都不认，代码块里的井号不算
 *   - 认主题不靠固定的文件夹名：路径从里往外、标签、文件名、标题依次对；认不出用文件夹名，不硬塞进提纲
 *   - 今日一组题库挑不够时，从笔记里写好的题补（不问模型）、各块轮着来、提纲里的先上；补进来的才收进题库
 *   - 「题源」的设置（不出题、改主题）只记在 App 自己的配置里、跟着文件夹走；设了不出题的哪条路都进不来
 *   - 模型出题可以按任何一份笔记（不只是 wiki/ 下的页面）
 *   - 整个过程知识库文件夹一个字节不动
 */

let dir: string;
let ext: string;
let db: Db;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cv-kbp-'));
  ext = fs.mkdtempSync(path.join(os.tmpdir(), 'cv-kbp-ext-'));
  process.env.ASSIT_DATA_DIR = dir;
  db = openDb();
});
afterEach(() => {
  db.close();
  delete process.env.ASSIT_DATA_DIR;
  fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(ext, { recursive: true, force: true });
});

function put(rel: string, body: string, root = ext): void {
  const p = path.join(root, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, body, 'utf8');
}

function snapshot(root: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const f of fs.readdirSync(root, { recursive: true }).map(String).sort()) {
    const abs = path.join(root, f);
    out[f] = fs.statSync(abs).isFile() ? fs.readFileSync(abs, 'utf8') : '/';
  }
  return out;
}

function scripted(reply: string) {
  const calls: { prompt: string }[] = [];
  const provider: Provider = {
    spec: { id: 'api:mine', kind: 'api', max_visibility: 'private', model: 'm' },
    isAvailable: () => true,
    async complete(req) {
      calls.push({ prompt: req.prompt });
      return { text: reply };
    },
  };
  const r = { provider: 'api:mine', fallback: [] };
  return { opts: { registry: new Map([['api:mine', provider]]), routes: { kb_quiz: r }, availability: () => true }, calls };
}

const LONG = '这一节的正文足够长，讲清楚了来龙去脉，有原理、有例子，也有面试时容易被追问的细节。';

const questions = (text: string, rel = 'note.md', opts: { algo?: boolean } = {}) =>
  extractCards(rel, text, opts).map((c) => [c.via, c.question]);

describe('认题：知识库长什么样都行', () => {
  it('JavaGuide 那种问句标题：答案是底下那一节；离开上下文读不懂的、正文太短的、代码块里的都不收', () => {
    const text = [
      '---', 'title: Redis 常见面试题', 'tag:', '  - Redis', '---',
      '# Redis 常见面试题', '', '## Redis 基础', '',
      '### 什么是 Redis？', '', `Redis 是基于内存的键值数据库。${LONG}`, '',
      '### ⭐️ 1. 为什么要用 Redis', '', `访问内存比磁盘快得多。${LONG}`, '',
      '```bash', '# 为什么这一行是注释不是标题？', `echo "${LONG}"`, '```', '',
      '### 这个问题怎么解决？', '', LONG, '',
      '### 缓存穿透是什么？', '', '太短。', '',
      '## 总结', '', LONG,
    ].join('\n');
    const cards = extractCards('database/redis.md', text);
    expect(cards.map((c) => c.question)).toEqual(['什么是 Redis？', '为什么要用 Redis']);
    expect(cards[0]).toMatchObject({ via: 'heading', section: 'Redis 基础', line: 10 });
    expect(cards[0]!.answer).toContain('基于内存的键值数据库');
    expect(cards[0]!.answer).not.toContain('访问内存比磁盘');
  });

  it('llm-wiki 页面里的「面试」标记、问答对、`问题::答案` 卡片', () => {
    expect(questions('# RAG\n\n> **面试**：「RAG 解决什么问题？」→ 让模型基于检索到的资料回答\n')).toEqual([['marker', 'RAG 解决什么问题？']]);
    expect(questions('Q: 进程和线程的区别？\nA: 进程是资源分配的单位，\n线程是调度的单位。\n\n问：什么是死锁？\n答：互相等待对方的资源。')).toEqual([
      ['qa', '进程和线程的区别？'], ['qa', '什么是死锁？'],
    ]);
    expect(extractCards('n.md', 'Q: 进程和线程的区别？\nA: 进程是资源分配的单位，\n线程是调度的单位。')[0]!.answer).toBe('进程是资源分配的单位，\n线程是调度的单位。');
    expect(questions('HTTP 和 HTTPS 的区别 :: HTTPS 多了 TLS\nString::valueOf 是静态方法\n| a::b | c |')).toEqual([['card', 'HTTP 和 HTTPS 的区别']]);
    // 转义的星号留着；疑问词开头、带副标题的是文章标题
    expect(questions(`## count(\\*) 执行过程是怎样的？\n\n${LONG}\n\n## 什么是 MCP——工具集成走向标准化\n\n${LONG}`)).toEqual([['heading', 'count(*) 执行过程是怎样的？']]);
    // 左边是半句话（带逗号）、或者没有汉字也没有问号的，不是卡片
    expect(questions('连接池满了，请求会排队 :: 这是正文里的写法\nfoo bar :: baz qux')).toEqual([]);
    // 正文里出现两个冒号的不是卡片（真实笔记里讲 IPv6 的一句）
    expect(questions('如果出现连续的 0 时还可以将这些 0 省略，并用两个冒号 「::」隔开。\n地址里连续的零可以写成 ::1 这种形式')).toEqual([]);
  });

  it('英文笔记照样认；纯散文一道都不认', () => {
    expect(questions(`# JavaScript\n\n## What is a closure?\n\n${'A closure is a function bundled with its lexical environment. '.repeat(2)}\n\n## How does the event loop work\n\n${'The loop picks tasks from the queue. '.repeat(3)}`))
      .toEqual([['heading', 'What is a closure?'], ['heading', 'How does the event loop work']]);
    expect(questions(`# 读书笔记\n\n## 第一章\n\n${LONG}\n\n## 第二章\n\n${LONG}`)).toEqual([]);
  });

  it('力扣题单：同一题的 .com 和 .cn 两个链接只算一道、取 .cn；一题一个文件的题解只在算法笔记里认', () => {
    const list = '| 题目 | 链接 |\n|---|---|\n| [1. 两数之和](https://leetcode.com/problems/two-sum/) | [1. 两数之和](https://leetcode.cn/problems/two-sum/) |\n| [206. 反转链表](https://leetcode.cn/problems/reverse-linked-list) | |';
    const cards = extractCards('algo/list.md', `# 题单\n\n${list}`);
    expect(cards.map((c) => [c.question, c.url])).toEqual([
      ['力扣 1. 两数之和', 'https://leetcode.cn/problems/two-sum'],
      ['力扣 206. 反转链表', 'https://leetcode.cn/problems/reverse-linked-list'],
    ]);
    const solution = `# 0003 无重复字符的最长子串\n\n滑动窗口：右指针扩张、左指针收缩，窗口里用哈希表记字符出现的位置。`;
    expect(questions(solution, 'leetcode/0003.md', { algo: true })).toEqual([['leetcode', '力扣 3. 无重复字符的最长子串']]);
    expect(questions(solution, 'notes/0003.md')).toEqual([]);
  });
});

describe('认主题：不靠固定的文件夹名', () => {
  it('路径从里往外、标签、文件名、标题依次对；认不出是 null，界面上用文件夹名', () => {
    // 里层的 redis 先于外层的 database，也先于标题里的「事务」
    expect(classifyNote('docs/database/redis/redis-transaction.md', 'Redis 事务')).toEqual({ topic: 'Redis', algo: false });
    expect(classifyNote('docs/database/mysql/x.md', '事务')).toEqual({ topic: 'MySQL', algo: false });
    // 标签先于文件名和标题：「Reranker（重排序）」的「重排」不能把它归进浏览器
    expect(classifyNote('wiki/concepts/reranker.md', 'Reranker（重排序 / 精排）', { tags: ['rag', 'reranker'] }).topic).toBe('大模型应用');
    expect(classifyNote('wiki/entities/sdk.md', '用 TypeScript 写一个 Agent', { tags: ['agent', 'typescript'] }).topic).toBe('大模型应用');
    // ReAct 和 React 只差大小写
    expect(classifyNote('wiki/concepts/react-framework.md', 'ReAct 框架').topic).toBe('大模型应用');
    expect(classifyNote('frontend/react-hooks.md', 'React Hooks 原理').topic).toBe('前端框架');
    // frontmatter 写了提纲里的一块就用它
    expect(classifyNote('misc/a.md', '随便', { category: '操作系统' }).topic).toBe('操作系统');
    // 算法文件夹里先对算法那张表；对不上归「算法与数据结构」
    expect(classifyNote('leetcode/dp/coin-change.md', '零钱兑换')).toEqual({ topic: '动态规划', algo: true });
    expect(classifyNote('algo/misc/0001.md', '两数之和')).toEqual({ topic: '算法与数据结构', algo: true });
    // 叫 algo 的文件夹不会被认成 Go；投资笔记认不出就是认不出
    expect(classifyNote('notes/investing/plan.md', '仓位计划')).toEqual({ topic: null, algo: false });
  });
});

/** 一个 JavaGuide 风格 + 力扣题单 + 一份投资笔记的知识库 */
function javaguideLike(): void {
  const doc = (title: string, qs: string[]) => [`# ${title}`, '', ...qs.flatMap((q) => [`## ${q}`, '', LONG, ''])].join('\n');
  put('docs/cs-basics/network/tcp.md', doc('TCP', ['TCP 三次握手的过程是怎样的？', '为什么不能两次握手？']));
  put('docs/cs-basics/os/process.md', doc('进程', ['进程和线程有什么区别？', '什么是虚拟内存？']));
  put('docs/database/mysql/innodb.md', doc('MySQL 索引', ['为什么 InnoDB 用 B+ 树？']));
  put('docs/database/redis/cache.md', doc('Redis 缓存', ['缓存穿透怎么解决？', '缓存和数据库怎么保持一致？']));
  put('docs/java/jvm.md', doc('JVM', ['类加载的过程是什么？']));
  put('docs/system-design/limit.md', doc('限流', ['限流有哪些算法？']));
  put('algo/list.md', '# 题单\n\n[1. 两数之和](https://leetcode.cn/problems/two-sum/)\n[206. 反转链表](https://leetcode.cn/problems/reverse-linked-list/)\n[104. 二叉树的最大深度](https://leetcode.cn/problems/maximum-depth-of-binary-tree/)\n');
  put('notes/investing.md', doc('仓位', ['现在应该加仓吗？']));
}

describe('今日一组：题库挑不够从笔记里写好的题补', () => {
  it('各块轮着来、提纲里的先上；补进来的才收进题库，来源和参考答案指回笔记；文件夹一个字节不动', () => {
    javaguideLike();
    const before = snapshot(ext);
    chooseKbFolder(db, ext);
    const s = dailySet(db);
    const concept = s.items.filter((i) => i.kind === 'concept');
    expect(concept.map((i) => i.reason)).toEqual(['kb_card', 'kb_card', 'kb_card', 'kb_card', 'kb_card']);
    // 五道是五块各一道，照提纲的顺序；投资笔记那一句问句排不上
    expect(concept.map((i) => i.topic)).toEqual(['计算机网络', '操作系统', 'MySQL', 'Redis', 'Java 与 JVM']);
    expect(concept[0]).toMatchObject({ content: 'TCP 三次握手的过程是怎样的？', kbFile: 'docs/cs-basics/network/tcp.md', kbTitle: 'TCP' });
    // 力扣题单里的题按题名再认一块；认不出的（两数之和）归「算法与数据结构」，排在提纲里那几块后面
    expect(s.items.filter((i) => i.kind === 'algorithm').map((i) => [i.content, i.topic])).toEqual([
      ['力扣 206. 反转链表', '链表'], ['力扣 104. 二叉树的最大深度', '二叉树'],
    ]);
    expect(s.short).toEqual({ concept: 0, algorithm: 0 });
    // 只收了这七道，不是整个知识库
    expect(db.prepare('SELECT COUNT(*) n FROM questions').get()).toEqual({ n: 7 });
    const row = db.prepare("SELECT source_ref, credibility, answer_standard, kb_file, kb_page FROM questions WHERE content = 'TCP 三次握手的过程是怎样的？'").get() as any;
    expect(row).toMatchObject({ credibility: 'unverified', kb_file: 'docs/cs-basics/network/tcp.md', kb_page: null });
    expect(row.source_ref).toBe('知识库「TCP」（docs/cs-basics/network/tcp.md），笔记里写好的题');
    expect(row.answer_standard).toContain(LONG);
    // 第二天：昨天的都练稳了（不到期），收过的不再收，题库里少的那几块先上
    for (const i of s.items) recordAttempt(db, { questionId: i.questionId, grade: 5 });
    db.prepare("UPDATE reviews SET next_review_at = '2099-01-01T00:00:00.000Z'").run();
    const next = dailySet(db, { now: new Date(Date.now() + 86_400_000) });
    const fresh = next.items.filter((i) => i.kind === 'concept');
    expect(fresh.map((i) => i.reason)).toEqual(['kb_card', 'kb_card', 'kb_card', 'kb_card', 'kb_card']);
    expect(fresh.map((i) => i.topic)).toEqual(['系统设计', '计算机网络', '操作系统', 'Redis', 'notes']);
    expect(snapshot(ext)).toEqual(before);
  });

  it('题库里的先上；和题库里已有的题重了不再收', () => {
    javaguideLike();
    chooseKbFolder(db, ext);
    const mine = addQuestion(db, { content: 'TCP 三次握手的过程是怎样的', kind: 'concept', sourceType: 'manual', sourceRef: 'test' }).id;
    const s = dailySet(db);
    expect(s.items[0]).toMatchObject({ questionId: mine, reason: 'fresh' });
    expect(s.items.filter((i) => i.kind === 'concept')).toHaveLength(5);
    expect(s.items.filter((i) => i.content.startsWith('TCP 三次握手'))).toHaveLength(1);
  });

  it('知识库整个认不出主题（别人的笔记不按八股分）：按文件夹名轮，照样补', () => {
    put('k8s/pods.md', `# Pods\n\n## What is a Pod?\n\n${'A Pod is the smallest deployable unit. '.repeat(3)}`);
    put('k8s/scheduling.md', `# Scheduling\n\n## How does the scheduler pick a node?\n\n${'Filtering then scoring. '.repeat(4)}`);
    put('terraform/state.md', `# State\n\n## Why does Terraform keep state?\n\n${'To map resources to config. '.repeat(3)}`);
    chooseKbFolder(db, ext);
    const s = dailySet(db);
    expect(s.items.map((i) => i.topic)).toEqual(['k8s', 'terraform', 'k8s']);
    expect(s.short).toEqual({ concept: 2, algorithm: 2 });
  });
});

describe('题源：按文件夹设，不写进知识库', () => {
  it('不出题的文件夹：今日一组、按块加入、按笔记收、模型出题、收模型的题，哪条路都进不来', async () => {
    javaguideLike();
    const before = snapshot(ext);
    chooseKbFolder(db, ext);
    const v = setSourceRule(db, { path: 'docs/database', exclude: true });
    expect(v.dirs.find((d) => d.path === 'docs/database')).toMatchObject({ excluded: true, ownExcluded: true });
    expect(v.dirs.find((d) => d.path === 'docs/database/redis')).toMatchObject({ excluded: true, ownExcluded: false, concept: 2 });
    expect(v.excludedCards).toBe(3);
    // 几块混着的总文件夹不报一个主题；大多是一块的报那一块
    expect(v.dirs.find((d) => d.path === 'docs')?.topic ?? null).toBeNull();
    expect(v.dirs.find((d) => d.path === 'docs/database/redis')?.topic).toBe('Redis');
    expect(dailySet(db).items.map((i) => i.topic)).not.toContain('Redis');
    expect(takeCardsFor(db, { kind: 'concept', topic: 'Redis', count: 5 }).added).toBe(0);
    expect(takeCardsFor(db, { file: 'docs/database/redis/cache.md', count: 5 }).added).toBe(0);
    await expect(proposeKbQuiz(db, { kind: 'concept', count: 1, files: ['docs/database/redis/cache.md'] }, scripted('{}').opts)).rejects.toBeInstanceOf(NoKbNotes);
    expect(acceptKbQuiz(db, { items: [{ file: 'docs/database/redis/cache.md', question: '缓存穿透？', quote: LONG.slice(0, 20), kind: 'concept' }] }).rejected).toBe(1);
    // 记在 App 的配置里
    expect(fs.readFileSync(path.join(dir, 'config', 'practice.yaml'), 'utf8')).toContain('docs/database');
    expect(snapshot(ext)).toEqual(before);
    // 取消
    expect(setSourceRule(db, { path: 'docs/database', exclude: false }).excludedCards).toBe(0);
  });

  it('改主题按最长的那层算；改回自动认的；换了知识库文件夹旧设置不套过去', () => {
    javaguideLike();
    chooseKbFolder(db, ext);
    // 先设里层、再设外层：按最长的那层算，不按设的先后
    setSourceRule(db, { path: 'docs/database/redis', topic: 'Redis' });
    setSourceRule(db, { path: 'docs', topic: '系统设计' });
    const topics = (): Record<string, number> => Object.fromEntries(practiceSources(db).topics.map((t) => [t.topic, t.cards]));
    expect(topics()).toMatchObject({ 系统设计: 7, Redis: 2 });
    setSourceRule(db, { path: 'docs', resetTopic: true });
    expect(topics()).toMatchObject({ 计算机网络: 2, 操作系统: 2, Redis: 2, 系统设计: 1 });
    const other = fs.mkdtempSync(path.join(os.tmpdir(), 'cv-kbp-other-'));
    try {
      put('docs/database/redis/x.md', `# X\n\n## Redis 为什么快？\n\n${LONG}`, other);
      setSourceRule(db, { path: 'docs', exclude: true });
      chooseKbFolder(db, other);
      expect(practiceSources(db)).toMatchObject({ excludedCards: 0, cards: { concept: 1 } });
    } finally {
      fs.rmSync(other, { recursive: true, force: true });
    }
  });

  it('看板：每块知识库里几篇、写好的题几道；只在知识库里有的块排在提纲外', () => {
    javaguideLike();
    put('django/views.md', `# 视图\n\n## 视图函数怎么写？\n\n${LONG}`);
    chooseKbFolder(db, ext);
    practiceSources(db);
    const b = practiceBoard(db, 'concept');
    expect(b.topics.find((t) => t.topic === '计算机网络')).toMatchObject({ total: 0, kbNotes: 1, kbCards: 2 });
    // 叫 django 的文件夹不算 Go
    expect(b.topics.find((t) => t.topic === 'Go')).toMatchObject({ kbNotes: 0, kbCards: 0 });
    expect(b.offSyllabus.map((t) => [t.topic, t.kbCards])).toEqual([['django', 1], ['notes', 1]]);
    expect(practiceBoard(db, 'algorithm').topics.find((t) => t.topic === '链表')).toMatchObject({ kbCards: 1 });
  });
});

describe('模型出题：任何一份笔记都行', () => {
  it('按资料（不是 wiki/ 页面）出题、收题：挂着那份资料；看资料时能看到这道题', async () => {
    put('raw/redis.md', '# Redis 笔记\n\nRedis 单线程为什么快：纯内存操作，IO 多路复用，避免线程切换。');
    chooseKbFolder(db, ext);
    const { opts, calls } = scripted(JSON.stringify({ questions: [{ note: 1, question: 'Redis 单线程为什么还这么快？', quote: '纯内存操作，IO 多路复用' }] }));
    const r = await proposeKbQuiz(db, { kind: 'concept', count: 1 }, opts);
    expect(calls[0]!.prompt).toContain('标题=Redis 笔记');
    expect(r.proposals[0]).toMatchObject({ file: 'raw/redis.md', title: 'Redis 笔记' });
    const a = acceptKbQuiz(db, { items: r.proposals.map((p) => ({ file: p.file, question: p.question, quote: p.quote, kind: p.kind })) });
    expect(a.added).toBe(1);
    expect(db.prepare('SELECT topic, kb_file, kb_page FROM questions').get()).toEqual({ topic: 'Redis', kb_file: 'raw/redis.md', kb_page: null });
    const raw = ucKb.raw(db, ucKb.overview(db).raws[0]!.id);
    expect(raw.questions.map((q) => q.content)).toEqual(['Redis 单线程为什么还这么快？']);
    expect(raw.practice).toMatchObject({ topic: 'Redis', excluded: false, cards: [] });
  });

  it('自己挑笔记时，认得出提纲主题的先挑：投资笔记不交给模型', async () => {
    put('notes/investing.md', `# 仓位\n\n${LONG}`);
    put('docs/os.md', `# 操作系统\n\n${LONG}`);
    chooseKbFolder(db, ext);
    const { opts, calls } = scripted(JSON.stringify({ questions: [] }));
    await proposeKbQuiz(db, { kind: 'concept', count: 1 }, opts);
    expect(calls[0]!.prompt).toContain('标题=操作系统');
    expect(calls[0]!.prompt).not.toContain('仓位');
  });
});

describe('迁移', () => {
  it('早先挂着页面的题补上 kb_file', () => {
    db.prepare("INSERT INTO questions (id, content, source_type, source_ref, kind, kb_page) VALUES ('q1', '旧题', 'manual', 't', 'concept', 'concepts/tcp')").run();
    const sql = MIGRATIONS.find((m) => m.name.startsWith('0032'))!.sql;
    db.exec(sql.split('\n').filter((l) => l.startsWith('UPDATE questions')).join('\n'));
    expect(db.prepare("SELECT kb_file FROM questions WHERE id = 'q1'").get()).toEqual({ kb_file: 'wiki/concepts/tcp.md' });
    expect(paths.kbConfig).toContain(dir);
  });
});
