import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  BadMarkdown,
  BadTrackSource,
  addQuestion,
  customTracks,
  designTrackFromMarkdown,
  findTrack,
  importMarkdownQuestions,
  openDb,
  parseMarkdownQuestions,
  removeCustomTrack,
  trackBoard,
  tracksFor,
  type Db,
} from '../packages/core/src/index.js';

/**
 * 自定义导入 Markdown（用户提的第 7 条）。
 *
 * 两条链路，分工刻意不同：
 *   题库导入是搬运 —— 你笔记里的条目就是题，结构已经把答案写明白了，
 *     所以确定性解析，不让模型碰（它会漏条目，也会顺手改你的措辞）。
 *   路线设计是判断 —— 「该按什么顺序学」没写在文件里，要有人读完之后想，
 *     所以交给模型，但链接只能从原文里取。
 */

let dir: string;
let db: Db;

const NOTES = `# 我的 Redis 笔记

## 数据结构

- 五种基本类型分别用什么底层编码
- ziplist 什么时候会转成 skiplist
1. hash 的两种编码怎么切换

看看这个 https://redis.io/docs/data-types/

\`\`\`bash
redis-cli --bigkeys
\`\`\`

## 持久化

RDB 和 AOF 各自的取舍是什么？
- AOF 重写的触发条件
- 混合持久化解决了什么问题
- 短

### 主从

- 全量同步和增量同步的分界在哪
`;

function writeNotes(content = NOTES, name = 'redis.md'): string {
  const f = path.join(dir, name);
  fs.writeFileSync(f, content, 'utf8');
  return f;
}

/** 假模型：一次网络都不打 */
function modelSaying(text: string) {
  const spec = { id: 'local:fake', kind: 'local' as const, max_visibility: 'nda' as const, model: 'm' };
  return {
    registry: new Map([['local:fake', { spec, isAvailable: () => true, async complete() { return { text }; } }]]),
    routes: { question_answer: { provider: 'local:fake', fallback: [] } },
    availability: () => true,
  };
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'assit-md-'));
  process.env.ASSIT_DATA_DIR = dir;
  db = openDb();
});
afterEach(() => {
  db.close();
  delete process.env.ASSIT_DATA_DIR;
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('题库导入：确定性解析，不让模型碰', () => {
  it('列表项和问号结尾的整行都算一道题', () => {
    const r = parseMarkdownQuestions(db, writeNotes());
    const texts = r.questions.map((q) => q.content);
    expect(texts).toContain('五种基本类型分别用什么底层编码');
    expect(texts).toContain('hash 的两种编码怎么切换');
    // 很多人的笔记就是一行一句问句，没有列表符号
    expect(texts).toContain('RDB 和 AOF 各自的取舍是什么？');
  });

  it('二级标题变成主题，三级标题拼在后面', () => {
    const r = parseMarkdownQuestions(db, writeNotes());
    const byText = new Map(r.questions.map((q) => [q.content, q.topic]));
    expect(byText.get('五种基本类型分别用什么底层编码')).toBe('数据结构');
    expect(byText.get('全量同步和增量同步的分界在哪')).toBe('持久化 · 主从');
  });

  it('代码块整块跳过 —— 里面是示例代码不是题目', () => {
    const r = parseMarkdownQuestions(db, writeNotes());
    expect(r.questions.map((q) => q.content).join(' ')).not.toContain('bigkeys');
  });

  it('跳过了什么要说清楚，不然「我明明有 80 条」没法查', () => {
    const r = parseMarkdownQuestions(db, writeNotes());
    expect(r.skipped.some((s) => s.reason.includes('太短'))).toBe(true);
  });

  it('和库里已有的题重了会标出来', () => {
    addQuestion(db, {
      content: '五种基本类型分别用什么底层编码',
      sourceType: 'manual', sourceRef: '早就录过了',
    });
    const r = parseMarkdownQuestions(db, writeNotes());
    const dup = r.questions.find((q) => q.content === '五种基本类型分别用什么底层编码');
    expect(dup?.duplicate).toBe(true);
  });

  it('来源记着文件名和行号', () => {
    // 三个月后翻到一道题，「它从哪份笔记的哪一行来的」要还查得到
    const f = writeNotes();
    importMarkdownQuestions(db, { file: f });
    const q = db
      .prepare("SELECT source_ref FROM questions WHERE content = '五种基本类型分别用什么底层编码'")
      .get() as { source_ref: string };
    expect(q.source_ref).toMatch(/^导入自 redis\.md:\d+$/);
  });

  it('可信度默认未核实，除非你明确说这是真题', () => {
    const f = writeNotes();
    importMarkdownQuestions(db, { file: f });
    const a = db.prepare("SELECT credibility FROM questions LIMIT 1").get() as { credibility: string };
    expect(a.credibility).toBe('unverified');

    const f2 = writeNotes('## 某某一面\n\n- 讲讲你项目里的难点\n', 'real.md');
    importMarkdownQuestions(db, { file: f2, fromRealInterview: true });
    const b = db
      .prepare("SELECT credibility, source_type FROM questions WHERE content = '讲讲你项目里的难点'")
      .get() as { credibility: string; source_type: string };
    expect(b.credibility).toBe('verified');
    expect(b.source_type).toBe('real_interview');
  });

  it('只收选中的那几行', () => {
    const f = writeNotes();
    const parsed = parseMarkdownQuestions(db, f);
    const one = parsed.questions[0]!;
    const r = importMarkdownQuestions(db, { file: f, lines: [one.line] });
    expect(r.added).toBe(1);
    expect((db.prepare('SELECT COUNT(*) c FROM questions').get() as { c: number }).c).toBe(1);
  });

  it('认不出任何题时说清楚认的是什么写法', () => {
    const f = writeNotes('这就是一段普通的正文，没有列表也没有问号，就这样。', 'flat.md');
    expect(() => parseMarkdownQuestions(db, f)).toThrow(/列表项|问号/);
  });

  it('文件太大直接拒绝', () => {
    const f = path.join(dir, 'big.md');
    fs.writeFileSync(f, `- 题\n${'x'.repeat(3 * 1024 * 1024)}`);
    expect(() => parseMarkdownQuestions(db, f)).toThrow(BadMarkdown);
  });
});

describe('路线设计：模型定分段，链接只能从原文取', () => {
  const DESIGN = [
    'STAGE | 数据结构打底 | Redis · 数据结构',
    'POINT | 五种基本类型各自的底层编码',
    'POINT | ziplist 转 skiplist 的触发条件',
    'EX | 用 hash 存一个对象，并测出编码切换的那个阈值 | medium',
    'CHECK | 切换之后内存占用怎么变的',
    'CHECK | 为什么不一开始就用大编码',
    'STAGE | 持久化 | Redis · 持久化',
    'POINT | RDB 与 AOF 各自丢多少数据',
    'POINT | AOF 重写期间写入去了哪里',
    'EX | 配一个混合持久化并模拟一次宕机恢复 | hard',
    'CHECK | 恢复时先读哪个文件',
  ].join('\n');

  it('分段、知识点、练习和追问都落进去了', async () => {
    const f = writeNotes();
    const r = await designTrackFromMarkdown({
      file: f, id: 'myredis', label: '我的 Redis', model: modelSaying(DESIGN) as never,
    });
    expect(r.track.stages.length).toBe(2);
    expect(r.track.stages[0]!.points.length).toBe(2);
    expect(r.track.stages[0]!.exercises[0]!.checks.length).toBe(2);
    expect(r.track.stages[1]!.exercises[0]!.difficulty).toBe('hard');
  });

  it('链接只从原文里取，模型写的链接不会被采纳', async () => {
    // 编一个看起来很像的文档地址，是这类任务最常见也最难发现的错误
    const f = writeNotes();
    const r = await designTrackFromMarkdown({
      file: f, id: 'myredis', label: '我的 Redis',
      model: modelSaying(`${DESIGN}\nPOINT | 见 https://redis.io/docs/编的这个地址`) as never,
    });
    const urls = r.track.stages.flatMap((s) => s.reading.map((x) => x.url));
    expect(urls).toContain('https://redis.io/docs/data-types/');
    expect(urls.join(' ')).not.toContain('编的这个地址');
  });

  it('没有追问的练习不收 —— 练习的目的就是那几个追问', async () => {
    const f = writeNotes();
    const r = await designTrackFromMarkdown({
      file: f, id: 'myredis', label: '我的 Redis',
      model: modelSaying('STAGE | 一段 | 主题\nPOINT | 一个点\nEX | 没有追问的练习 | easy') as never,
    });
    expect(r.track.stages[0]!.exercises).toEqual([]);
    expect(r.dropped.some((d) => d.reason.includes('没有追问'))).toBe(true);
  });

  it('模型没产出可用分段时报错，并告诉你可以手写', async () => {
    const f = writeNotes();
    await expect(
      designTrackFromMarkdown({
        file: f, id: 'myredis', label: '我的 Redis', model: modelSaying('抱歉我做不到') as never,
      }),
    ).rejects.toThrow(/手写/);
  });

  it('id 不合法直接拒绝 —— 它会变成文件名', async () => {
    await expect(
      designTrackFromMarkdown({
        file: writeNotes(), id: '../逃逸', label: 'x', model: modelSaying(DESIGN) as never,
      }),
    ).rejects.toThrow(BadTrackSource);
  });

  it('太短的资料设计不出有顺序的路线', async () => {
    const f = writeNotes('# 短\n\n- 一条\n', 'tiny.md');
    await expect(
      designTrackFromMarkdown({ file: f, id: 'tiny', label: 'x', model: modelSaying(DESIGN) as never }),
    ).rejects.toThrow(/太短/);
  });
});

describe('自定义路线和内置路线并排', () => {
  it('导进来之后就能在路线列表里找到，而且排在内置前面', async () => {
    const before = tracksFor([]).length;
    await designTrackFromMarkdown({
      file: writeNotes(), id: 'myredis', label: '我的 Redis',
      model: modelSaying('STAGE | 一段 | 主题\nPOINT | 一个点') as never,
    });
    const after = tracksFor([]);
    expect(after.length).toBe(before + 1);
    expect(after[0]!.id).toBe('myredis');
    expect(findTrack('myredis')?.label).toBe('我的 Redis');
  });

  it('同 id 时自己的覆盖内置的 —— 那是改内置路线的唯一办法', async () => {
    expect(findTrack('redis')?.label).toBe('Redis');
    await designTrackFromMarkdown({
      file: writeNotes(), id: 'redis', label: '我改过的 Redis',
      model: modelSaying('STAGE | 一段 | 主题\nPOINT | 一个点') as never,
    });
    expect(findTrack('redis')?.label).toBe('我改过的 Redis');
    expect(tracksFor([]).filter((t) => t.id === 'redis').length).toBe(1);
  });

  it('删掉之后回到内置那一份', async () => {
    await designTrackFromMarkdown({
      file: writeNotes(), id: 'redis', label: '我改过的 Redis',
      model: modelSaying('STAGE | 一段 | 主题\nPOINT | 一个点') as never,
    });
    expect(removeCustomTrack('redis')).toBe(true);
    expect(findTrack('redis')?.label).toBe('Redis');
  });

  it('界面分得清哪条是自己的 —— 内置路线删不掉', async () => {
    // 「删掉这条路线」只该出现在自定义的那几条上。没有这个标记，
    // 界面要么给内置路线也画一个删不掉的按钮，要么干脆不给删的入口
    await designTrackFromMarkdown({
      file: writeNotes(), id: 'myredis', label: '我的 Redis',
      model: modelSaying('STAGE | 一段 | 主题\nPOINT | 一个点') as never,
    });
    const board = trackBoard(db, []);
    expect(board.find((t) => t.id === 'myredis')?.custom).toBe(true);
    expect(board.find((t) => t.id === 'go')?.custom).toBe(false);
  });

  it('一个坏文件不该让整个学习路线页打不开', () => {
    fs.mkdirSync(path.join(dir, 'tracks'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'tracks', 'broken.json'), '{ 这不是 JSON');
    expect(() => customTracks()).not.toThrow();
    expect(tracksFor([]).length).toBeGreaterThan(0);
  });
});

describe('内置多了一条 TypeScript 路线', () => {
  it('TS 在列表里，而且勾了 typescript 会排到前面', () => {
    expect(findTrack('ts')?.label).toBe('TypeScript');
    expect(tracksFor(['typescript'])[0]!.id).toBe('ts');
  });

  it('每一段都有要点、每个练习都有追问', () => {
    const ts = findTrack('ts')!;
    expect(ts.stages.length).toBeGreaterThanOrEqual(3);
    for (const st of ts.stages) {
      expect(st.points.length).toBeGreaterThan(3);
      for (const ex of st.exercises) expect(ex.checks.length).toBeGreaterThanOrEqual(2);
    }
  });
});
