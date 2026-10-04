import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  BadVault,
  addQuestion,
  importVaultQuestions,
  kbScanConfig,
  openDb,
  scanVault,
  splitInterviewBlock,
  type Db,
  type VaultConfig,
} from '@assit/core';

let dir: string;
let vault: string;
let db: Db;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cv-vault-'));
  vault = fs.mkdtempSync(path.join(os.tmpdir(), 'cv-kb-'));
  process.env.ASSIT_DATA_DIR = dir;
  db = openDb();
});
afterEach(() => {
  db.close();
  delete process.env.ASSIT_DATA_DIR;
  fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(vault, { recursive: true, force: true });
});

function note(rel: string, body: string): void {
  const p = path.join(vault, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, body, 'utf8');
}

const cfg = (over: Partial<VaultConfig> = {}): VaultConfig => ({
  version: 1, root: vault, include: ['wiki'], marker: '面试', ...over,
});

// ── 切块：三种写法都来自真实数据，比例是 42 / 6 / 6 ────────────────────

describe('面试块切分', () => {
  it('「」单题：题是引号里的，答案是引号之后那一段', () => {
    const [q] = splitInterviewBlock('「什么是 Agent？」→ 执行路径由模型动态决定。');
    expect(q?.q).toBe('什么是 Agent？');
    expect(q?.a).toBe('执行路径由模型动态决定。');
  });

  it('「」多题：每道题配到的是它自己后面那一段，不是整块', () => {
    const qs = splitInterviewBlock(
      '「记忆怎么设计？」→ 短期=消息历史。关键认知：**框架只给会话记忆**。' +
        '「多轮丢上下文怎么办？」→ 滚动摘要压缩而非硬截断。',
    );
    expect(qs.map((x) => x.q)).toEqual(['记忆怎么设计？', '多轮丢上下文怎么办？']);
    expect(qs[0]?.a).toBe('短期=消息历史。关键认知：框架只给会话记忆。');
    // 配错的表现就是第二道题的答案里混进第一道的尾巴
    expect(qs[1]?.a).toBe('滚动摘要压缩而非硬截断。');
  });

  it('块里有「」时半角引号不当边界 —— 它在这类块里只出现在答案内部', () => {
    const qs = splitInterviewBlock(
      '「embedding 模型怎么选？」必问。选型按"语言 + 合规 + 成本"决策。',
    );
    expect(qs).toHaveLength(1);
    expect(qs[0]?.a).toContain('"语言 + 合规 + 成本"');
  });

  it('整块以半角引号开头时，它才是题目边界', () => {
    const qs = splitInterviewBlock('"A2A 和 MCP 什么关系？"——上下两层，不竞争。');
    expect(qs).toHaveLength(1);
    expect(qs[0]?.q).toBe('A2A 和 MCP 什么关系？');
    expect(qs[0]?.a).toBe('上下两层，不竞争。');
  });

  it('没有引号时按 ｜ 切段，括号里是答案', () => {
    const qs = splitInterviewBlock(
      '幻觉的成因？（→ 自回归按概率续写）｜怎么缓解？（→ RAG 注入真实数据）',
    );
    expect(qs.map((x) => x.q)).toEqual(['幻觉的成因？', '怎么缓解？']);
    expect(qs.map((x) => x.a)).toEqual(['自回归按概率续写', 'RAG 注入真实数据']);
  });

  it('题干里本来就有的括号不会被当成答案的开头', () => {
    // 只有紧跟在问号后面的括号才算答案 —— 否则这道题会被切成
    // 「中文 vs 英文谁费 token」+ 答案「tokenizer）？」
    const qs = splitInterviewBlock('中文 vs 英文谁费 token（tokenizer 决定）？');
    expect(qs).toHaveLength(1);
    expect(qs[0]?.q).toBe('中文 vs 英文谁费 token（tokenizer 决定）？');
    expect(qs[0]?.a).toBe('');
  });

  it('wikilink 渲染成人读的那部分，不留双方括号', () => {
    const [q] = splitInterviewBlock('「[[rag|RAG]] 和 [[fine-tuning]] 怎么选？」→ 看知识还是行为。');
    expect(q?.q).toBe('RAG 和 fine-tuning 怎么选？');
  });

  it('没有内联答案就是 null，不编一个', () => {
    const qs = splitInterviewBlock('「A/B 怎么初始化？」');
    expect(qs[0]?.a).toBe('');
  });
});

// ── 扫描 ────────────────────────────────────────────────────────────────

describe('扫描知识库', () => {
  beforeEach(() => {
    note('wiki/concepts/agent.md', [
      '---',
      'title: Agent（智能体）',
      'type: concept',
      'layer: application',
      'mastery: applied',
      'tags: [agent, loop]',
      'sources: [2026-05-19-jichi-agent]',
      '---',
      '',
      '# Agent',
      '',
      '## 是什么',
      '',
      '> **面试**：「什么是 Agent？」→ 执行路径由模型动态决定。',
      '',
      '## 踩坑教训',
      '',
      '- **没有停止条件** —— 会死循环。**Why**：要有最大步数',
    ].join('\n'));
    note('wiki/concepts/rag.md', [
      '---', 'title: RAG', 'mastery: understood', 'tags: [rag]', '---', '',
      '> **面试**：「怎么评估 RAG？」——分检索端和生成端。「chunk 怎么切？」——按文档类型选。',
    ].join('\n'));
  });

  it('题目带上笔记标题当 topic、带上自己写的参考答案', () => {
    const s = scanVault(db, cfg());
    expect(s.filesSeen).toBe(2);
    expect(s.filesWithQuestions).toBe(2);
    expect(s.questions).toHaveLength(3);

    const a = s.questions.find((q) => q.content === '什么是 Agent？');
    expect(a?.topic).toBe('Agent（智能体）');
    expect(a?.answer).toBe('执行路径由模型动态决定。');
    expect(a?.file).toBe('wiki/concepts/agent.md');
    expect(a?.line).toBe(14);
  });

  it('同一行的多道题拿到不同的 id —— 行号本身不唯一', () => {
    const s = scanVault(db, cfg());
    const rag = s.questions.filter((q) => q.file === 'wiki/concepts/rag.md');
    expect(rag).toHaveLength(2);
    expect(rag[0]!.line).toBe(rag[1]!.line);
    expect(new Set(s.questions.map((q) => q.id)).size).toBe(3);
  });

  it('自评掌握度只挂在笔记上，不进题目、更不进复习排期', () => {
    const s = scanVault(db, cfg());
    expect(s.notes.find((n) => n.title === 'Agent（智能体）')?.mastery).toBe('applied');
    // 它说的是「这个概念我学到什么程度」，复习排期回答的是
    // 「被追问时我讲不讲得清」——拿它初始化 SM-2 等于造一段没发生过的历史
    expect(Object.keys(s.questions[0]!)).not.toContain('mastery');
  });

  it('踩坑条目不当题目 —— 它是陈述句，改成问句就得让模型改写你的措辞', () => {
    const s = scanVault(db, cfg());
    expect(s.questions.some((q) => q.content.includes('死循环'))).toBe(false);
  });

  it('库里已有同内容的题会被标成重复', () => {
    addQuestion(db, {
      content: '什么是 Agent？', sourceType: 'manual', sourceRef: '手录',
    });
    const s = scanVault(db, cfg());
    expect(s.questions.find((q) => q.content === '什么是 Agent？')?.duplicate).toBe(true);
    expect(s.questions.find((q) => q.content === '怎么评估 RAG？')?.duplicate).toBe(false);
  });

  it('include 之外的目录不扫 —— raw/ 是归档，不是题库', () => {
    note('raw/reading/javaguide.md', '> **面试**：「什么是 JVM？」→ 虚拟机。');
    expect(scanVault(db, cfg()).questions).toHaveLength(3);
    expect(scanVault(db, cfg({ include: [] })).questions).toHaveLength(4);
  });

  it('标记词可以换 —— 别人的知识库未必写「面试」', () => {
    note('wiki/x.md', '> **考点**：「布隆过滤器用在哪？」→ 缓存穿透。');
    expect(scanVault(db, cfg()).questions).toHaveLength(3);
    const s = scanVault(db, cfg({ marker: '考点' }));
    expect(s.questions.map((q) => q.content)).toEqual(['布隆过滤器用在哪？']);
  });

  it('一条都没扫到时报的是「看了几个文件」，不是一句空结果', () => {
    // 指错目录和「这个知识库用了别的写法」长得一样，
    // 只有把 filesSeen 说出来才分得开
    const s = scanVault(db, cfg({ marker: '不存在的词' }));
    expect(s.questions).toHaveLength(0);
    expect(s.filesSeen).toBe(2);
    expect(s.filesWithQuestions).toBe(0);
  });

  it('frontmatter 坏了不该让整篇笔记读不进来', () => {
    note('wiki/broken.md', '---\ntitle: [坏掉的\n---\n\n> **面试**：「这题还认得出吗？」→ 认得出。');
    const s = scanVault(db, cfg());
    const q = s.questions.find((x) => x.content === '这题还认得出吗？');
    expect(q).toBeTruthy();
    expect(q?.topic).toBe('broken');   // 退回文件名
  });
});

// ── 导入 ────────────────────────────────────────────────────────────────

describe('导进题库', () => {
  beforeEach(() => {
    note('wiki/a.md', [
      '---', 'title: Agent', 'sources: [jichi-05-19, javaguide]', '---', '',
      '> **面试**：「什么是 Agent？」→ 路径由模型定。「怎么停？」→ 最大步数。',
    ].join('\n'));
  });

  it('参考答案和来源一起进库，来源指得回文件和行号', () => {
    const r = importVaultQuestions(db, cfg());
    expect(r).toMatchObject({ added: 2, skippedDuplicates: 0, withAnswer: 2 });

    const row = db.prepare(
      'SELECT topic, source_type, source_ref, credibility, kind, answer_standard, answer_standard_refs' +
      ' FROM questions WHERE content = ?',
    ).get('什么是 Agent？') as Record<string, string>;
    expect(row.topic).toBe('Agent');
    expect(row.answer_standard).toBe('路径由模型定。');
    expect(JSON.parse(row.answer_standard_refs!)).toEqual(['jichi-05-19', 'javaguide']);
    expect(row.source_ref).toBe('知识库 wiki/a.md:6');
    expect(row.kind).toBe('concept');
  });

  it('可信度是未核实 —— 这不是有人拿它筛过你的真题', () => {
    importVaultQuestions(db, cfg());
    const rows = db.prepare('SELECT DISTINCT credibility FROM questions').all() as { credibility: string }[];
    expect(rows).toEqual([{ credibility: 'unverified' }]);
  });

  it('只收勾中的那几道', () => {
    const s = scanVault(db, cfg());
    const one = s.questions.find((q) => q.content === '怎么停？')!;
    const r = importVaultQuestions(db, cfg(), { ids: [one.id] });
    expect(r.added).toBe(1);
    expect(db.prepare('SELECT COUNT(*) n FROM questions').get()).toEqual({ n: 1 });
  });

  it('再导一遍不会长出第二份', () => {
    importVaultQuestions(db, cfg());
    const again = importVaultQuestions(db, cfg());
    expect(again.added).toBe(0);
    expect(again.skippedDuplicates).toBe(2);
    expect(db.prepare('SELECT COUNT(*) n FROM questions').get()).toEqual({ n: 2 });
  });

  it('一个字都不写回知识库', () => {
    const before = fs.readFileSync(path.join(vault, 'wiki/a.md'), 'utf8');
    const stat = fs.statSync(path.join(vault, 'wiki/a.md')).mtimeMs;
    importVaultQuestions(db, cfg());
    expect(fs.readFileSync(path.join(vault, 'wiki/a.md'), 'utf8')).toBe(before);
    expect(fs.statSync(path.join(vault, 'wiki/a.md')).mtimeMs).toBe(stat);
    // 也不在知识库里落任何新文件
    expect(fs.readdirSync(path.join(vault, 'wiki'))).toEqual(['a.md']);
  });
});

// ── 知识库那条路（2026-10-04：不再接外面的 Obsidian，扫 App 自己的 kb/wiki）──────

describe('知识库页面里写好的题', () => {
  function page(slug: string, body: string): void {
    const p = path.join(dir, 'kb', 'wiki', `${slug}.md`);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, body, 'utf8');
  }

  it('扫的是数据目录里的 kb/wiki；分类当 topic、题挂回页面 —— 练习面板才对得上提纲', () => {
    page('tcp-handshake', [
      '---', 'title: TCP 三次握手', 'category: 计算机网络', '---', '',
      '## 面试怎么问', '', '> **面试**：「为什么是三次握手？」→ 防止已失效的连接请求被服务端误收。',
    ].join('\n'));
    const s = scanVault(db, kbScanConfig());
    expect(s.questions).toHaveLength(1);
    expect(s.questions[0]).toMatchObject({ topic: '计算机网络', kbPage: 'tcp-handshake' });
    const r = importVaultQuestions(db, kbScanConfig(), { kbPage: 'tcp-handshake' });
    expect(r).toMatchObject({ added: 1, withAnswer: 1 });
    expect(db.prepare('SELECT topic, kb_page FROM questions').get())
      .toEqual({ topic: '计算机网络', kb_page: 'tcp-handshake' });
  });

  it('只收指定那一页的', () => {
    page('a', '> **面试**：「A 页的题是什么？」→ 甲');
    page('b', '> **面试**：「B 页的题是什么？」→ 乙');
    const r = importVaultQuestions(db, kbScanConfig(), { kbPage: 'b' });
    expect(r.added).toBe(1);
    expect(db.prepare('SELECT kb_page FROM questions').all()).toEqual([{ kb_page: 'b' }]);
  });

  it('知识库还没建起来时说清楚，不是一句空结果', () => {
    expect(() => scanVault(db, kbScanConfig())).toThrow(BadVault);
  });
});
